import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { createApp, type AppOptions } from '../src/app.ts';
import { verify } from '../src/audit.ts';
import { clientKey, createUser, findSession, login, setPassword, updateUser } from '../src/auth.ts';
import * as cases from '../src/cases.ts';
import { all, one, openDb, type Db } from '../src/db.ts';

const N = 16; // The cheapest scrypt cost: these tests are about behaviour, not strength.
const PASSWORD = 'correct horse battery';
const NOW = new Date('2026-03-02T12:00:00Z');
const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((fn) => fn()));

type Role = 'admin' | 'handler' | 'viewer';
type Form = Record<string, string>;

async function start(options: Partial<AppOptions> = {}, withUsers = true) {
  const db = options.db ?? openDb(':memory:');
  if (withUsers) {
    for (const role of ['admin', 'handler', 'viewer']) {
      await createUser(
        db,
        NOW,
        'setup',
        { name: `${role}1`, role, password: PASSWORD },
        { scryptN: N },
      );
    }
  }
  const app = createApp({ db, setupCode: 'let-me-in', now: () => NOW, scryptN: N, ...options });
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done));
  cleanup.push(() => app.server.close());
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const get = (path: string, cookie = '') =>
    fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  const post = (path: string, form: Form, cookie = '', headers: Form = {}) =>
    fetch(base + path, {
      method: 'POST',
      body: new URLSearchParams(form),
      headers: { cookie, ...headers },
      redirect: 'manual',
    });
  const signIn = async (role: Role) => {
    const token = (await login(db, NOW, `${role}1`, PASSWORD, N))!;
    return { cookie: `dsar=${token}`, csrf: findSession(db, NOW, token)!.csrf };
  };
  return { ...app, db, base, get, post, signIn };
}

const REQUEST = {
  regulation: 'gdpr',
  type: 'access',
  requester: 'Zebulon Quist',
  contact: 'z@example.org',
  details: '',
};
const newCase = (db: Db) =>
  cases.createCase({ db, now: NOW, actor: 'test' }, 'form', {
    ...REQUEST,
    receivedOn: '2026-03-02',
  });

/** Written out by hand, not derived from the code: this is the decision, the code must match. */
const PERMISSIONS: Record<string, 'public' | Role[]> = {
  'GET /': 'public',
  'POST /request': 'public',
  'GET /login': 'public',
  'POST /login': 'public',
  'GET /setup': 'public',
  'POST /setup': 'public',
  'GET /style.css': 'public',
  'GET /icon.svg': 'public',
  'POST /logout': ['admin', 'handler', 'viewer'],
  'GET /account': ['admin', 'handler', 'viewer'],
  'POST /account': ['admin', 'handler', 'viewer'],
  'GET /cases': ['admin', 'handler', 'viewer'],
  'GET /cases/:ref': ['admin', 'handler', 'viewer'],
  'GET /cases/new': ['admin', 'handler'],
  'POST /cases': ['admin', 'handler'],
  'POST /cases/:ref/intake': ['admin', 'handler'],
  'POST /cases/:ref/assign': ['admin', 'handler'],
  'POST /cases/:ref/verify-identity': ['admin', 'handler'],
  'POST /cases/:ref/start': ['admin', 'handler'],
  'POST /cases/:ref/close': ['admin', 'handler'],
  'POST /cases/:ref/extend': ['admin', 'handler'],
  'POST /cases/:ref/checklist': ['admin', 'handler'],
  'POST /cases/:ref/tasks/:id': ['admin', 'handler'],
  'POST /cases/:ref/notes': ['admin', 'handler'],
  'GET /cases/:ref/respond': ['admin', 'handler'],
  'POST /cases/:ref/respond': ['admin', 'handler'],
  'POST /cases/:ref/export.json': ['admin', 'handler'],
  'POST /cases/:ref/export.zip': ['admin', 'handler'],
  'POST /cases/:ref/reopen': ['admin'],
  'GET /systems': ['admin'],
  'POST /systems': ['admin'],
  'POST /systems/:id': ['admin'],
  'GET /templates': ['admin'],
  'POST /templates': ['admin'],
  'POST /templates/:id': ['admin'],
  'GET /users': ['admin'],
  'POST /users': ['admin'],
  'POST /users/:id': ['admin'],
  'POST /users/:id/password': ['admin'],
  'GET /settings': ['admin'],
  'POST /settings': ['admin'],
  'GET /retention': ['admin'],
  'POST /retention': ['admin'],
  'GET /audit': ['admin'],
};

test('every route is in the permission table', async () => {
  const { routes } = await start();
  assert.deepEqual(
    routes.map((r) => `${r.method} ${r.path}`).sort(),
    Object.keys(PERMISSIONS).sort(),
  );
});

test('every route, for nobody and for each role, over HTTP', async () => {
  const app = await start();
  const { ref } = newCase(app.db);
  const state = () =>
    JSON.stringify(
      [
        'cases',
        'tasks',
        'notes',
        'responses',
        'systems',
        'templates',
        'users',
        'settings',
        'audit',
      ].map((table) => all(app.db, `SELECT * FROM ${table}`)),
    );
  for (const [key, allowed] of Object.entries(PERMISSIONS)) {
    if (allowed === 'public') continue;
    const [method, pattern] = key.split(' ') as [string, string];
    const path = pattern.replace(':ref', ref).replace(':id', '1');
    const send = (cookie: string, csrf: string) =>
      method === 'GET' ? app.get(path, cookie) : app.post(path, { csrf }, cookie);

    const before = state();
    for (const cookie of ['', 'dsar=forged']) {
      const res = await send(cookie, '');
      assert.equal(res.status, 303, `${key} without a session`);
      assert.equal(res.headers.get('location'), '/login', key);
    }
    assert.equal(state(), before, `${key} changed something without a session`);

    for (const role of ['admin', 'handler', 'viewer'] as const) {
      const s = await app.signIn(role);
      const start = state();
      if (!allowed.includes(role)) {
        const res = await send(s.cookie, s.csrf);
        assert.equal(res.status, 403, `${key} as ${role}`);
        assert.match(await res.text(), /does not allow this/, `${key} as ${role}`);
        assert.equal(state(), start, `${key} as ${role} changed something`);
        continue;
      }
      if (method === 'POST') {
        for (const csrf of ['', 'wrong', (await app.signIn(role)).csrf]) {
          const now = state();
          const res = await send(s.cookie, csrf);
          assert.equal(res.status, 403, `${key} as ${role} with a bad token`);
          assert.match(await res.text(), /Form expired/);
          assert.equal(state(), now, `${key} accepted a bad token`);
        }
      }
      // Allowed: with an empty form the answer may be "fill it in", but not "you may not".
      const text = await (await send(s.cookie, s.csrf)).text();
      assert.doesNotMatch(
        text,
        /does not allow this|Form expired|Something went wrong/,
        `${key} as ${role}`,
      );
    }
  }
});

test('a request with an unknown path or method gets 404 or 405', async () => {
  const { get, base } = await start();
  assert.equal((await get('/nothing')).status, 404);
  assert.equal((await get('/cases/../../etc/passwd')).status, 404);
  assert.equal((await get('/logout')).status, 405);
  const { port } = new URL(base);
  const odd = await new Promise<number>((done) =>
    request({ host: '127.0.0.1', port, path: '//' }, (res) => done(res.resume().statusCode!)).end(),
  );
  assert.equal(odd, 400);
  assert.doesNotMatch(await (await get('/login?done=constructor')).text(), /role="status"/);
  assert.equal((await fetch(`${base}/cases`, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${base}/`, { method: 'HEAD' })).status, 200);
});

test('first-run setup needs the code, works once, and nothing else is reachable before it', async () => {
  const { db, get, post } = await start({}, false);
  assert.equal((await get('/')).headers.get('location'), '/setup');
  assert.equal((await post('/request', REQUEST)).headers.get('location'), '/setup');
  const form = {
    code: 'let-me-in',
    organisation: 'Fernbank',
    timeZone: 'Europe/Dublin',
    name: 'morgan',
    password: PASSWORD,
  };
  assert.equal((await post('/setup', { ...form, code: 'guess' })).status, 403);
  assert.equal((await post('/setup', { ...form, password: 'short' })).status, 400);
  assert.equal((await post('/setup', { ...form, timeZone: 'Mars/Base' })).status, 400);
  assert.equal(all(db, 'SELECT 1 FROM users').length, 0);
  assert.equal((await post('/setup', form)).status, 303);
  assert.equal((await post('/setup', { ...form, name: 'intruder' })).status, 403);
  assert.deepEqual(
    all(db, 'SELECT name, role FROM users').map((u) => ({ ...(u as object) })),
    [{ name: 'morgan', role: 'admin' }],
  );
  await assert.rejects(
    createUser(
      db,
      NOW,
      'setup',
      { name: 'racer', role: 'admin', password: PASSWORD },
      { scryptN: N, first: true },
    ),
    /already been completed/,
  );
});

test('sign-in: same answer for a wrong name and a wrong password, and a hardened cookie', async () => {
  const { db, post } = await start();
  const wrongName = await post('/login', { name: 'nobody', password: PASSWORD });
  const wrongPassword = await post('/login', { name: 'admin1', password: 'not the password' });
  assert.deepEqual([wrongName.status, wrongPassword.status], [401, 401]);
  assert.equal((await wrongName.text()).replace('nobody', 'admin1'), await wrongPassword.text());

  const ok = await post('/login', { name: 'ADMIN1', password: PASSWORD });
  const cookie = ok.headers.get('set-cookie')!;
  assert.match(cookie, /^dsar=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  const token = /=([\w-]+);/.exec(cookie)![1]!;
  assert.ok(
    !JSON.stringify(all(db, 'SELECT * FROM sessions')).includes(token),
    'token stored in clear',
  );
  assert.ok(
    !JSON.stringify(all(db, 'SELECT * FROM audit')).includes('nobody'),
    'typed name was logged',
  );
  updateUser(db, NOW, 'x', 3, 'viewer', false);
  assert.equal((await post('/login', { name: 'viewer1', password: PASSWORD })).status, 401);
});

test('over HTTPS the cookie is Secure with the __Host- prefix and HSTS is sent', async () => {
  const { post } = await start({ secure: true });
  const res = await post('/login', { name: 'admin1', password: PASSWORD });
  assert.match(res.headers.get('set-cookie')!, /^__Host-dsar=.*; Secure$/);
  assert.match(res.headers.get('strict-transport-security')!, /max-age/);
});

test('sessions end on sign-out, idleness, age, changed role, new password and lost access', async () => {
  let now = NOW;
  const { db, get, post, signIn } = await start({ now: () => now });
  const works = async (cookie: string) => (await get('/account', cookie)).status === 200;

  const out = await signIn('admin');
  assert.ok(await works(out.cookie));
  await post('/logout', { csrf: out.csrf }, out.cookie);
  assert.ok(!(await works(out.cookie)));

  const s = await signIn('admin');
  for (let i = 0; i < 14; i++) {
    now = new Date(now.getTime() + 50 * 60_000);
    assert.ok(await works(s.cookie), `active after ${i}`);
  }
  now = new Date(now.getTime() + 50 * 60_000); // More than 12 hours in all.
  assert.ok(!(await works(s.cookie)), 'too old');
  now = NOW;
  const idle = await signIn('admin');
  now = new Date(NOW.getTime() + 61 * 60_000);
  assert.ok(!(await works(idle.cookie)), 'idle');
  now = NOW;

  for (const end of [
    () => updateUser(db, NOW, 'x', 2, 'viewer', true),
    () => updateUser(db, NOW, 'x', 2, 'handler', true),
    () => setPassword(db, NOW, 'x', 2, PASSWORD, N),
  ]) {
    const h = await signIn('handler');
    assert.ok(await works(h.cookie));
    await end();
    assert.ok(!(await works(h.cookie)));
  }
});

test('the last active admin cannot be removed', async () => {
  const { db } = await start();
  assert.throws(() => updateUser(db, NOW, 'x', 1, 'viewer', true), /last active admin/);
  assert.throws(() => updateUser(db, NOW, 'x', 1, 'admin', false), /last active admin/);
  assert.equal(one<{ role: string }>(db, 'SELECT role FROM users WHERE id = 1')!.role, 'admin');
});

test('changing the own password needs the current one', async () => {
  const { post, signIn } = await start();
  const { cookie, csrf } = await signIn('viewer');
  const next = 'another long password';
  assert.equal(
    (await post('/account', { csrf, current: 'wrong', password: next }, cookie)).status,
    403,
  );
  assert.equal(
    (await post('/account', { csrf, current: PASSWORD, password: next }, cookie)).status,
    303,
  );
  assert.equal((await post('/login', { name: 'viewer1', password: PASSWORD })).status, 401);
  assert.equal((await post('/login', { name: 'viewer1', password: next })).status, 303);
});

test('forms from other sites are refused, also where there is no session', async () => {
  const { db, post } = await start();
  const foreign: Form[] = [
    { origin: 'https://evil.example' },
    { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
  ];
  for (const headers of foreign) {
    assert.equal((await post('/request', REQUEST, '', headers)).status, 403);
    assert.equal(
      (await post('/login', { name: 'admin1', password: PASSWORD }, '', headers)).status,
      403,
    );
  }
  assert.equal(all(db, 'SELECT 1 FROM cases').length, 0);
});

test('the public form is limited per network, and mistakes do not count', async () => {
  const { db, post } = await start();
  for (let i = 0; i < 8; i++) {
    const res = await post('/request', { ...REQUEST, contact: 'not an address' });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /value="Zebulon Quist"/, 'the form keeps what was typed');
  }
  for (let i = 0; i < 5; i++) assert.equal((await post('/request', REQUEST)).status, 201);
  // The header is not trusted unless the operator says there is a proxy.
  const spoofed = await post('/request', REQUEST, '', { 'x-forwarded-for': '203.0.113.9' });
  assert.equal(spoofed.status, 429);
  assert.match(await spoofed.text(), /Try again in 60 minutes/);
  assert.equal(all(db, 'SELECT 1 FROM cases').length, 5);
});

test('behind a proxy only the address it added counts', async () => {
  const { post } = await start({ trustProxy: true });
  const from = (list: string) => post('/request', REQUEST, '', { 'x-forwarded-for': list });
  for (let i = 0; i < 5; i++)
    assert.equal((await from(`198.51.100.${i}, 203.0.113.9`)).status, 201);
  assert.equal((await from('198.51.100.99, 203.0.113.9')).status, 429);
  assert.equal((await from('203.0.113.10')).status, 201);
});

test('sign-in attempts are limited, for the right password too', async () => {
  const { post } = await start();
  for (let i = 0; i < 20; i++) {
    assert.equal((await post('/login', { name: 'admin1', password: 'wrong' })).status, 401);
  }
  assert.equal((await post('/login', { name: 'admin1', password: PASSWORD })).status, 429);
});

test('client addresses are grouped by subscriber', () => {
  assert.equal(clientKey('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(clientKey('2001:db8::1'), clientKey('2001:db8:0:0:ffff::2'));
  assert.notEqual(clientKey('2001:db8::1'), clientKey('2001:db8:0:1::1'));
  assert.equal(clientKey('::1'), '0:0:0:0');
});

test('what a requester types is shown as text and never as markup', async () => {
  const { db, get, post, signIn } = await start();
  const attack = `"><script>alert(1)</script><img src=x onerror='x'>`;
  const sent = await post('/request', { ...REQUEST, requester: attack, details: attack });
  assert.equal(sent.status, 201);
  const { cookie } = await signIn('admin');
  const { ref } = one<{ ref: string }>(db, 'SELECT ref FROM cases')!;
  const again = await post('/request', {
    ...REQUEST,
    requester: attack,
    contact: attack,
    details: `</textarea>${attack}`,
  });
  const pages = [
    await again.text(),
    ...(await Promise.all(
      ['/cases', `/cases/${ref}`, `/cases/${ref}/respond?template=1`].map(async (p) =>
        (await get(p, cookie)).text(),
      ),
    )),
  ];
  for (const page of pages) {
    assert.doesNotMatch(page, /<script|<img/);
    assert.match(page, /&lt;script&gt;/);
  }
});

test('security headers are on every answer', async () => {
  const { get } = await start();
  for (const path of ['/', '/login', '/nothing', '/cases', '/style.css']) {
    const { headers } = await get(path);
    const csp = headers.get('content-security-policy')!;
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe/);
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    if (path !== '/style.css') assert.equal(headers.get('cache-control'), 'no-store');
  }
});

test('oversized, streamed, wrongly typed and malformed bodies are refused', async () => {
  const { base, post } = await start();
  assert.equal((await post('/request', { ...REQUEST, details: 'x'.repeat(100_000) })).status, 413);
  const json = await fetch(`${base}/request`, {
    method: 'POST',
    body: '{}',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(json.status, 415);
  assert.equal(
    (await post('/request', { ...REQUEST, __proto__x: 'y', constructor: 'z' })).status,
    201,
  );
  assert.equal(
    (await post('/login', { name: 'x'.repeat(5000), password: 'y'.repeat(5000) })).status,
    401,
  );

  const chunked = await new Promise<number>((resolve, reject) => {
    const req = request(`${base}/request`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'transfer-encoding': 'chunked',
      },
    });
    let answered = false;
    req.on('response', (res) => {
      answered = true;
      resolve(res.statusCode!);
      res.resume();
    });
    req.on('error', (error) => answered || reject(error));
    for (let i = 0; i < 3; i++) req.write('d='.padEnd(50_000, 'x'));
  });
  assert.equal(chunked, 413);
});

test('an unexpected error is logged and tells the visitor nothing', async () => {
  const logged: unknown[] = [];
  const { db, post } = await start({ logError: (e) => logged.push(e) });
  db.exec(
    "CREATE TRIGGER broken BEFORE INSERT ON cases BEGIN SELECT RAISE(ABORT, 'secret detail'); END",
  );
  const res = await post('/request', REQUEST);
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /secret detail/);
  assert.equal(logged.length, 1);
});

test('export: a ZIP with the case, readable by a standard reader', async () => {
  const { db, post, signIn } = await start();
  const { ref } = newCase(db);
  const { cookie, csrf } = await signIn('handler');
  const res = await post(`/cases/${ref}/export.zip`, { csrf }, cookie);
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="${ref}.zip"`);
  const files = unzip(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual([...files.keys()], [`${ref}/summary.txt`, `${ref}/case.json`]);
  assert.match(files.get(`${ref}/summary.txt`)!, /Requester:\s+Zebulon Quist/);
  const data = JSON.parse(files.get(`${ref}/case.json`)!);
  assert.ok(verify(db, data.audit_head).ok);
});

/** Reads by the central directory, as real tools do. */
function unzip(buffer: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  const end = buffer.lastIndexOf('PK\x05\x06');
  let at = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    const [crc, packed, size] = [16, 20, 24].map((o) => buffer.readUInt32LE(at + o)) as [
      number,
      number,
      number,
    ];
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('ascii', at + 46, at + 46 + nameLength);
    assert.equal(buffer.toString('ascii', local + 30, local + 30 + nameLength), name);
    const from = local + 30 + nameLength + buffer.readUInt16LE(local + 28);
    const data = inflateRawSync(buffer.subarray(from, from + packed));
    assert.equal(data.length, size);
    assert.equal(crc32(data), crc);
    files.set(name, data.toString('utf8'));
    at += 46 + nameLength;
  }
  return files;
}

test('B1: hostile text of the largest accepted size is refused quickly', async () => {
  const { post } = await start();
  const dots = '.'.repeat(94_000);
  for (const form of [
    { ...REQUEST, contact: `a@${dots}@` },
    { ...REQUEST, contact: `a@a${'.a'.repeat(47_000)}@` },
    { ...REQUEST, contact: `${'a'.repeat(94_000)}` },
    { ...REQUEST, contact: `${' '.repeat(30_000)}x` },
    { ...REQUEST, requester: `${'\u000b'.repeat(30_000)}x` },
    { ...REQUEST, details: `${'\r'.repeat(30_000)}x` },
    { ...REQUEST, type: `x${'\t'.repeat(30_000)}x` },
  ]) {
    const before = performance.now();
    const res = await post('/request', form);
    const ms = performance.now() - before;
    assert.equal(res.status, 400);
    assert.ok(ms < 250, `${Math.round(ms)} ms`);
  }
});

test('B1: rejected submissions count, before the body is read', async () => {
  const { base, post } = await start();
  const bad = { ...REQUEST, contact: 'no address' };
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) statuses.push((await post('/request', bad)).status);
  assert.deepEqual([statuses.indexOf(429), statuses.at(-1)], [20, 429]);
  // Neither the type nor the size of the body is looked at any more.
  const json = await fetch(`${base}/request`, {
    method: 'POST',
    body: '{}',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(json.status, 429);
});

test('M2: a visitor cannot put a line break into a single-line field', async () => {
  const { db, post } = await start();
  for (const separator of ['\n', '\r', '\r\n', '\u0085', '\u2028', '\u2029']) {
    const res = await post('/request', {
      ...REQUEST,
      requester: `Eve${separator}Outcome: Fulfilled`,
    });
    assert.equal(res.status, 400, JSON.stringify(separator));
  }
  assert.equal(all(db, 'SELECT 1 FROM cases').length, 0);
});
