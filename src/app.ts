import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { all, one, UserError, type Db } from './db.ts';
import { entriesFor, verify, type AuditRow } from './audit.ts';
import * as auth from './auth.ts';
import * as cases from './cases.ts';
import { exportJson, exportZip } from './export.ts';
import type { Markup } from './html.ts';
import { loadSettings, saveSettings, settingsForm } from './settings.ts';
import { line } from './text.ts';
import * as views from './views.ts';

export interface AppOptions {
  db: Db;
  /** Printed in the terminal. Whoever reaches a fresh install first must also know this. */
  setupCode: string;
  /** Served over HTTPS: Secure cookie with the __Host- prefix, and HSTS. */
  secure?: boolean;
  /** Take the client address from the last X-Forwarded-For entry, set by your own proxy. */
  trustProxy?: boolean;
  now?: () => Date;
  scryptN?: number;
  logError?: (error: unknown) => void;
}

interface Context extends cases.Desk {
  viewer: views.Viewer;
  userId: number;
  token: string;
  ip: string;
  /** `:ref` and `:id` of the matched path. */
  ref: string;
  id: number;
  path: string;
  query: URLSearchParams;
  form: views.Values;
  organisation: string;
}

interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

type Access = 'public' | readonly auth.Role[];

interface Route {
  method: 'GET' | 'POST';
  path: string;
  /** Required for every route, so forgetting it does not compile. */
  access: Access;
  /** Counted before the body is read, so that even a rejected form costs an attempt. */
  limit?: { by: auth.RateLimiter; what: string };
  run: (c: Context) => Reply | Promise<Reply>;
}

const ANYONE = 'public' as const;
const STAFF = ['admin', 'handler', 'viewer'] as const;
const WORKERS = ['admin', 'handler'] as const;
const ADMIN = ['admin'] as const;

const KB = 1024;
const BODY_LIMIT_PUBLIC = 96 * KB;
const BODY_LIMIT_STAFF = 256 * KB;
const MINUTE = 60_000;

const DONE: Record<string, string> = {
  saved: 'Saved.',
  registered: 'Request registered. The deadline is running.',
  verifying: 'The case is waiting for proof of identity.',
  started: 'Identity recorded. Work can start.',
  closed: 'Case closed.',
  reopened: 'Case reopened.',
  extended: 'Deadline extended.',
  checklist: 'The checklist matches the systems in use.',
  recorded: 'Message recorded.',
  purged: 'Personal data erased.',
  password: 'Password changed. Sign in again.',
};

const page = (c: Context, title: string, body: Markup, status = 200): Reply => {
  const done = c.query.get('done') ?? '';
  return {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: views.layout(title, body, {
      organisation: c.organisation,
      ...(c.viewer.role !== 'public' && { viewer: c.viewer }),
      path: c.path,
      done: Object.hasOwn(DONE, done) ? DONE[done] : undefined,
    }),
  };
};

const redirect = (to: string, headers: Record<string, string> = {}): Reply => ({
  status: 303,
  headers: { location: to, ...headers },
  body: '',
});

const toCase = (c: Context, done: string) => redirect(`/cases/${c.ref}?done=${done}`);

const download = (name: string, type: string, body: string | Buffer): Reply => ({
  status: 200,
  headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"` },
  body,
});

const pageNumber = (c: Context) => {
  const n = Number(c.query.get('page') ?? 1);
  return Number.isSafeInteger(n) && n > 0 && n < 1_000_000 ? n : 1;
};

/** Runs `action`; if the person can correct the mistake, shows their form again with the reason. */
async function orAgain(
  c: Context,
  title: string,
  again: (message: string) => Markup,
  action: () => Reply | Promise<Reply>,
): Promise<Reply> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return page(c, title, again(error.message), error.status);
  }
}

export function createApp(options: AppOptions) {
  const { db, secure = false } = options;
  const clockNow = options.now ?? (() => new Date());
  const scryptN = options.scryptN ?? auth.SCRYPT_N;
  const logError = options.logError ?? ((error) => console.error(error));
  const cookieName = secure ? '__Host-dsar' : 'dsar';
  const cookie = (value: string, maxAge: number) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const signedOut = { 'set-cookie': cookie('', 0) };

  const loginLimit = { by: new auth.RateLimiter(20, 15 * MINUTE), what: 'attempts' };
  const formLimit = { by: new auth.RateLimiter(20, 60 * MINUTE), what: 'attempts' };
  const requestLimit = { by: new auth.RateLimiter(5, 60 * MINUTE), what: 'requests' };
  const count = ({ by, what }: NonNullable<Route['limit']>, c: Context) => {
    const wait = by.take(auth.clientKey(c.ip), c.now);
    if (wait) {
      const minutes = Math.ceil(wait / 60);
      throw new UserError(
        `Too many ${what} from your network. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        429,
      );
    }
  };

  const tooShort = () => cases.retentionTooShort(db, loadSettings(db));

  const routes: Route[] = [
    /* ----- public ----- */
    {
      method: 'GET',
      path: '/',
      access: ANYONE,
      run: (c) => page(c, 'Privacy request', views.intakePage(c.organisation)),
    },
    {
      method: 'POST',
      path: '/request',
      access: ANYONE,
      limit: formLimit,
      run: (c) =>
        orAgain(
          c,
          'Privacy request',
          (message) => views.intakePage(c.organisation, c.form, message),
          () => {
            // The parts between the dots cannot contain a dot, so there is one way to match only.
            const address = line(c.form.contact, 'Email address', 254);
            if (!/^[^\s@<>"]+@[^\s@<>".]+(?:\.[^\s@<>".]+)+$/.test(address)) {
              throw new UserError('Enter an email address such as name@example.org.');
            }
            const { regulation, type, requester, contact, details } = c.form;
            const input = { regulation, type, requester, contact, details };
            const desk = { db, now: c.now, actor: 'public form' };
            const created = cases.createCase(
              desk,
              'form',
              { ...input, receivedOn: cases.today(c) },
              () => count(requestLimit, c),
            );
            return page(c, 'Request received', views.receivedPage(created), 201);
          },
        ),
    },
    {
      method: 'GET',
      path: '/login',
      access: ANYONE,
      run: (c) =>
        c.viewer.role === 'public' ? page(c, 'Sign in', views.loginPage()) : redirect('/cases'),
    },
    {
      method: 'POST',
      path: '/login',
      access: ANYONE,
      limit: loginLimit,
      run: (c) =>
        orAgain(
          c,
          'Sign in',
          (message) => views.loginPage((c.form.name ?? '').slice(0, 40), message),
          async () => {
            const { name = '', password = '' } = c.form;
            const known = name.length <= 40 && password.length <= 200;
            const token = await auth.login(
              db,
              c.now,
              known ? name.trim() : '',
              known ? password : '',
              scryptN,
            );
            if (!token) throw new UserError('User name or password is wrong.', 401);
            return redirect('/cases', {
              'set-cookie': cookie(token, auth.SESSION_MAX_MS / 1000),
            });
          },
        ),
    },
    {
      method: 'GET',
      path: '/setup',
      access: ANYONE,
      run: (c) => (auth.hasUsers(db) ? redirect('/login') : page(c, 'Set up', views.setupPage())),
    },
    {
      method: 'POST',
      path: '/setup',
      access: ANYONE,
      limit: loginLimit,
      run: (c) =>
        orAgain(
          c,
          'Set up',
          (message) => views.setupPage(c.form, message),
          async () => {
            if (auth.hasUsers(db)) throw new UserError('Setup has already been completed.', 403);
            if (!auth.sameSecret((c.form.code ?? '').trim(), options.setupCode)) {
              throw new UserError('The setup code is wrong. Copy it from the terminal.', 403);
            }
            const { name = '', password = '', organisation = '', timeZone = '' } = c.form;
            auth.requireUserName(name.trim());
            auth.requireStrongPassword(password);
            saveSettings(db, c.now, 'setup', {
              ...settingsForm(loadSettings(db)),
              organisation,
              timeZone,
            });
            await auth.createUser(
              db,
              c.now,
              'setup',
              { name: name.trim(), role: 'admin', password },
              { scryptN, first: true },
            );
            return redirect('/login');
          },
        ),
    },
    asset('/style.css', 'text/css; charset=utf-8'),
    asset('/icon.svg', 'image/svg+xml'),

    /* ----- everyone who is signed in ----- */
    {
      method: 'POST',
      path: '/logout',
      access: STAFF,
      run: (c) => {
        auth.endSession(db, c.token);
        return redirect('/login', signedOut);
      },
    },
    {
      method: 'GET',
      path: '/account',
      access: STAFF,
      run: (c) => page(c, 'Your account', views.accountPage(c.viewer)),
    },
    {
      method: 'POST',
      path: '/account',
      access: STAFF,
      limit: loginLimit,
      run: (c) =>
        orAgain(
          c,
          'Your account',
          (message) => views.accountPage(c.viewer, message),
          async () => {
            const { current = '', password = '' } = c.form;
            const { password_hash: stored } = one<{ password_hash: string }>(
              db,
              'SELECT password_hash FROM users WHERE id = ?',
              c.userId,
            )!;
            if (current.length > 200 || !(await auth.checkPassword(current, stored))) {
              throw new UserError('The current password is wrong.', 403);
            }
            await auth.setPassword(db, c.now, c.actor, c.userId, password, scryptN);
            return redirect('/login?done=password', signedOut);
          },
        ),
    },
    {
      method: 'GET',
      path: '/cases',
      access: STAFF,
      run: (c) => {
        const show = c.query.get('show') ?? 'open';
        const filter = views.isFilter(show) ? show : 'open';
        const n = pageNumber(c);
        const list = cases.listCases(c, filter, c.userId, n);
        return page(c, 'Register', views.registerPage(c.viewer, filter, n, cases.today(c), list));
      },
    },
    {
      method: 'GET',
      path: '/cases/:ref',
      access: STAFF,
      run: (c) => {
        const found = cases.getCase(db, c.ref);
        const view = {
          c: found,
          today: cases.today(c),
          tasks: cases.listTasks(db, found.id),
          notes: cases.listNotes(db, found.id),
          responses: cases.listResponses(db, found.id),
          templates: cases.listTemplates(db),
          audit: entriesFor(db, c.ref),
          assignees: auth.listUsers(db).filter((u) => u.active && u.role !== 'viewer'),
        };
        return page(c, c.ref, views.casePage(c.viewer, view));
      },
    },

    /* ----- case work ----- */
    {
      method: 'GET',
      path: '/cases/new',
      access: WORKERS,
      run: (c) =>
        page(c, 'Register a request', views.newCasePage(c.viewer, { receivedOn: cases.today(c) })),
    },
    {
      method: 'POST',
      path: '/cases',
      access: WORKERS,
      run: (c) =>
        orAgain(
          c,
          'Register a request',
          (message) => views.newCasePage(c.viewer, c.form, message),
          () => redirect(`/cases/${cases.createCase(c, 'staff', c.form).ref}?done=registered`),
        ),
    },
    {
      method: 'POST',
      path: '/cases/:ref/intake',
      access: WORKERS,
      run: (c) => {
        cases.correctIntake(c, c.ref, c.form);
        return toCase(c, 'saved');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/assign',
      access: WORKERS,
      run: (c) => {
        cases.assign(c, c.ref, c.form.user ? Number(c.form.user) : null);
        return toCase(c, 'saved');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/verify-identity',
      access: WORKERS,
      run: (c) => {
        cases.startVerifying(c, c.ref);
        return toCase(c, 'verifying');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/start',
      access: WORKERS,
      run: (c) => {
        cases.startWork(c, c.ref, c.form.identity);
        return toCase(c, 'started');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/close',
      access: WORKERS,
      run: (c) => {
        cases.closeCase(c, c.ref, c.form.outcome, c.form.note);
        return toCase(c, 'closed');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/extend',
      access: WORKERS,
      run: (c) => {
        cases.extendDeadline(c, c.ref, c.form.reason);
        return toCase(c, 'extended');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/checklist',
      access: WORKERS,
      run: (c) => {
        cases.updateChecklist(c, c.ref);
        return toCase(c, 'checklist');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/tasks/:id',
      access: WORKERS,
      run: (c) => {
        cases.setTask(c, c.ref, c.id, c.form.status, c.form.note);
        return toCase(c, 'saved');
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/notes',
      access: WORKERS,
      run: (c) => {
        cases.addNote(c, c.ref, c.form.body);
        return toCase(c, 'saved');
      },
    },
    {
      method: 'GET',
      path: '/cases/:ref/respond',
      access: WORKERS,
      run: (c) => {
        const found = cases.getCase(db, c.ref);
        if (found.state === 'closed') {
          throw new UserError('This case is closed. Reopen it first.', 409);
        }
        const wanted = c.query.get('template');
        const template = cases.listTemplates(db).find((t) => String(t.id) === wanted);
        const values = {
          kind: template?.kind,
          subject: template && cases.fillTemplate(db, found, template.subject),
          body: template && cases.fillTemplate(db, found, template.body),
          sentOn: cases.today(c),
        };
        return page(c, 'Message', views.respondPage(c.viewer, found, values));
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/respond',
      access: WORKERS,
      run: (c) => {
        const found = cases.getCase(db, c.ref);
        return orAgain(
          c,
          'Message',
          (message) => views.respondPage(c.viewer, found, c.form, message),
          () => {
            cases.recordResponse(c, c.ref, c.form);
            return toCase(c, 'recorded');
          },
        );
      },
    },
    {
      method: 'POST',
      path: '/cases/:ref/export.json',
      access: WORKERS,
      run: (c) => download(`${c.ref}.json`, 'application/json', exportJson(c, c.ref)),
    },
    {
      method: 'POST',
      path: '/cases/:ref/export.zip',
      access: WORKERS,
      run: (c) => download(`${c.ref}.zip`, 'application/zip', exportZip(c, c.ref)),
    },

    /* ----- administration ----- */
    {
      method: 'POST',
      path: '/cases/:ref/reopen',
      access: ADMIN,
      run: (c) => {
        cases.reopenCase(c, c.ref);
        return toCase(c, 'reopened');
      },
    },
    {
      method: 'GET',
      path: '/systems',
      access: ADMIN,
      run: (c) => page(c, 'Systems', views.systemsPage(c.viewer, cases.listSystems(db))),
    },
    {
      method: 'POST',
      path: '/systems',
      access: ADMIN,
      run: (c) => {
        cases.saveSystem(c, null, c.form);
        return redirect('/systems?done=saved');
      },
    },
    {
      method: 'POST',
      path: '/systems/:id',
      access: ADMIN,
      run: (c) => {
        cases.saveSystem(c, c.id, c.form);
        return redirect('/systems?done=saved');
      },
    },
    {
      method: 'GET',
      path: '/templates',
      access: ADMIN,
      run: (c) => page(c, 'Templates', views.templatesPage(c.viewer, cases.listTemplates(db))),
    },
    {
      method: 'POST',
      path: '/templates',
      access: ADMIN,
      run: (c) => {
        cases.saveTemplate(c, null, c.form);
        return redirect('/templates?done=saved');
      },
    },
    {
      method: 'POST',
      path: '/templates/:id',
      access: ADMIN,
      run: (c) => {
        cases.saveTemplate(c, c.id, c.form);
        return redirect('/templates?done=saved');
      },
    },
    {
      method: 'GET',
      path: '/users',
      access: ADMIN,
      run: (c) => page(c, 'People', views.usersPage(c.viewer, auth.listUsers(db))),
    },
    {
      method: 'POST',
      path: '/users',
      access: ADMIN,
      run: async (c) => {
        const { name = '', role = '', password = '' } = c.form;
        const user = { name: name.trim(), role, password };
        await auth.createUser(db, c.now, c.actor, user, { scryptN });
        return redirect('/users?done=saved');
      },
    },
    {
      method: 'POST',
      path: '/users/:id',
      access: ADMIN,
      run: (c) => {
        auth.updateUser(db, c.now, c.actor, c.id, c.form.role ?? '', c.form.active === '1');
        return redirect('/users?done=saved');
      },
    },
    {
      method: 'POST',
      path: '/users/:id/password',
      access: ADMIN,
      run: async (c) => {
        await auth.setPassword(db, c.now, c.actor, c.id, c.form.password ?? '', scryptN);
        return redirect('/users?done=saved');
      },
    },
    {
      method: 'GET',
      path: '/settings',
      access: ADMIN,
      run: (c) => page(c, 'Settings', views.settingsPage(c.viewer, loadSettings(db), tooShort())),
    },
    {
      method: 'POST',
      path: '/settings',
      access: ADMIN,
      run: (c) =>
        orAgain(
          c,
          'Settings',
          (message) => views.settingsPage(c.viewer, loadSettings(db), tooShort(), c.form, message),
          () => {
            saveSettings(db, c.now, c.actor, c.form as Record<string, string>);
            return redirect('/settings?done=saved');
          },
        ),
    },
    {
      method: 'GET',
      path: '/retention',
      access: ADMIN,
      run: (c) => {
        const state = {
          months: loadSettings(db).retentionMonths,
          tooShort: tooShort(),
          unfinished: cases.purgeUnfinished(db),
          due: cases.purgeable(c),
        };
        return page(c, 'Retention', views.retentionPage(c.viewer, state));
      },
    },
    {
      method: 'POST',
      path: '/retention',
      access: ADMIN,
      run: (c) => {
        if (c.form.confirm !== '1') throw new UserError('Tick the box to confirm the purge.');
        cases.purge(c);
        return redirect('/retention?done=purged');
      },
    },
    {
      method: 'GET',
      path: '/audit',
      access: ADMIN,
      run: (c) => {
        // ponytail: re-hashes the whole log on each view; cache by head if it reaches 100,000s of rows.
        const check = verify(db);
        const size = 100;
        const total = one<{ n: number }>(db, 'SELECT count(*) AS n FROM audit')!.n;
        const pages = Math.max(1, Math.ceil(total / size));
        const n = Math.min(pageNumber(c), pages);
        const rows = all<AuditRow>(
          db,
          'SELECT * FROM audit ORDER BY seq DESC LIMIT ? OFFSET ?',
          size,
          (n - 1) * size,
        );
        return page(c, 'Audit log', views.auditPage(check, rows, n, pages));
      },
    },
  ];

  const compiled = routes.map((route) => ({
    ...route,
    pattern: new RegExp(
      `^${route.path
        .replaceAll('.', '\\.')
        .replace(':ref', '(?<ref>DR-\\d{4}-[0-9A-Z]{6})')
        .replace(':id', '(?<id>\\d{1,15})')}$`,
    ),
  }));

  async function handle(req: IncomingMessage): Promise<Reply> {
    if (!URL.canParse(req.url ?? '/', 'http://localhost')) {
      throw new HttpError(400, 'That address is not valid.');
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const now = clockNow();
    const token = readCookie(req, cookieName);
    const session = token ? auth.findSession(db, now, token) : null;
    const viewer: views.Viewer = session
      ? { name: session.name, role: session.role, csrf: session.csrf }
      : { name: '', role: 'public', csrf: '' };
    const c: Context = {
      db,
      now,
      actor: session?.name ?? '',
      viewer,
      userId: session?.id ?? 0,
      token,
      ip: clientIp(req, options.trustProxy ?? false),
      ref: '',
      id: 0,
      path: url.pathname,
      query: url.searchParams,
      form: {},
      organisation: loadSettings(db).organisation,
    };
    const problem = (heading: string, message: string, status: number, back?: string) =>
      page(c, heading, views.errorPage(heading, message, back), status);

    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const matches = compiled.filter((r) => r.pattern.test(url.pathname));
    const route = matches.find((r) => r.method === method);
    if (!route) {
      if (matches.length) return problem('Not possible', 'This address does not accept that.', 405);
      return problem('Page not found', 'There is nothing at this address.', 404);
    }
    if (!auth.hasUsers(db) && !['/setup', '/style.css', '/icon.svg'].includes(route.path)) {
      return redirect('/setup');
    }

    if (route.access !== ANYONE) {
      if (!session) return redirect('/login');
      if (!route.access.includes(session.role)) {
        return problem(
          'Not allowed',
          `Your role, ${session.role}, does not allow this.`,
          403,
          '/cases',
        );
      }
    }

    if (method === 'POST') {
      if (!sameOrigin(req)) {
        return problem(
          'Not accepted',
          'This form was sent from another site, or a proxy changed the Host header.',
          403,
        );
      }
      if (route.limit) {
        try {
          count(route.limit, c);
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          return problem('Too many attempts', error.message, error.status);
        }
      }
      c.form = await readForm(req, session ? BODY_LIMIT_STAFF : BODY_LIMIT_PUBLIC);
      if (route.access !== ANYONE && !auth.sameSecret(c.form.csrf ?? '', viewer.csrf)) {
        return problem(
          'Form expired',
          'Go back, reload the page and send the form again.',
          403,
          '/cases',
        );
      }
    }

    const groups = route.pattern.exec(url.pathname)!.groups ?? {};
    c.ref = groups.ref ?? '';
    c.id = Number(groups.id ?? 0);
    try {
      return await route.run(c);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      const parent = url.pathname.replace(/^(\/cases\/[^/]+|\/[a-z]+)\/.*$/, '$1');
      const missing = error.status === 404;
      return problem(
        missing ? 'Not found' : 'Not saved',
        error.message,
        error.status,
        session ? (missing ? '/cases' : parent) : undefined,
      );
    }
  }

  async function listener(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let reply: Reply;
    try {
      reply = await handle(req);
    } catch (error) {
      if (error instanceof HttpError) {
        reply = plain(error.status, error.message);
      } else {
        logError(error);
        reply = plain(500, 'Something went wrong on the server. Nothing was saved. Try again.');
      }
    }
    if (res.destroyed) return;
    res.writeHead(reply.status, {
      'cache-control': 'no-store',
      'content-security-policy':
        "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'same-origin',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'permissions-policy': 'camera=(), geolocation=(), microphone=()',
      ...(secure && { 'strict-transport-security': 'max-age=31536000' }),
      // Do not go on reading a body that was refused.
      ...(req.method === 'POST' && !req.complete && { connection: 'close' }),
      ...reply.headers,
      'content-length': Buffer.byteLength(reply.body),
    });
    res.end(req.method === 'HEAD' ? undefined : reply.body);
  }

  const start = (): Server => {
    const server = createServer({ maxHeaderSize: 16 * KB }, (req, res) => void listener(req, res));
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    return server;
  };

  return {
    server: start(),
    /** For the authorisation tests, which must cover every route there is. */
    routes: routes.map(({ method, path, access }) => ({ method, path, access })),
  };
}

function asset(path: string, type: string): Route {
  const body = readFileSync(new URL(`../public${path}`, import.meta.url));
  return {
    method: 'GET',
    path,
    access: ANYONE,
    run: () => ({
      status: 200,
      headers: { 'content-type': type, 'cache-control': 'max-age=300' },
      body,
    }),
  };
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const plain = (status: number, body: string): Reply => ({
  status,
  headers: { 'content-type': 'text/plain; charset=utf-8' },
  body: `${body}\n`,
});

function readCookie(req: IncomingMessage, name: string): string {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, value] = part.trim().split('=', 2);
    if (key === name) return value ?? '';
  }
  return '';
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const direct = req.socket.remoteAddress ?? '';
  if (!trustProxy) return direct;
  // The last entry is the one your own proxy added. Earlier ones are whatever the client claims.
  const last = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .at(-1)!
    .trim();
  return isIP(last) ? last : direct;
}

/** Second barrier next to the CSRF token, and the only one for sign-in and the public form. */
function sameOrigin(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  if (origin === undefined) return true;
  return URL.canParse(origin) && new URL(origin).host === host;
}

async function readForm(req: IncomingMessage, max: number): Promise<views.Values> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Send the form as application/x-www-form-urlencoded.');
  }
  const tooLarge = () => new HttpError(413, `The form is too large: the limit is ${max / KB} KB.`);
  if (Number(req.headers['content-length'] ?? 0) > max) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw tooLarge();
    chunks.push(chunk);
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  // A null prototype, so a field called __proto__ is only a field.
  const form = Object.create(null) as views.Values;
  for (const [key, value] of fields) form[key] ??= value;
  return form;
}
