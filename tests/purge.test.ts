import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { verify } from '../src/audit.ts';
import * as cases from '../src/cases.ts';
import { all, migrate, openDb, run } from '../src/db.ts';

/** Small deterministic generator, so that a failure can be repeated. */
function random(seed: number) {
  let s = seed;
  return (max: number) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((s / 0x7fffffff) * max);
  };
}

const MARK = /GONE_\d+|KEEP_\d+/g;

/** Every marker found in the raw bytes of every file SQLite left in the folder. */
function markers(dir: string): Set<string> {
  const found = new Set<string>();
  for (const name of readdirSync(dir)) {
    for (const [mark] of readFileSync(join(dir, name), 'latin1').matchAll(MARK)) found.add(mark);
  }
  return found;
}

/** 300 cases of very different size, edited while they grow, so that SQLite has to split pages. */
function fill(path: string, seed: number) {
  const next = random(seed);
  const db = openDb(path);
  db.exec('PRAGMA synchronous = OFF'); // Only for speed: nothing here has to survive a power cut.
  const at = (iso: string): cases.Desk => ({ db, now: new Date(iso), actor: 'ash' });
  const old = at('2020-01-10T12:00:00Z');
  for (const name of ['CRM', 'Mail', 'Shop']) {
    cases.saveSystem(old, null, { name, owner: 'IT', instructions: 'Search.' });
  }
  for (let i = 0; i < 300; i++) {
    const keep = i % 5 === 0;
    const mark = `${keep ? 'KEEP' : 'GONE'}_${i}`;
    const words = (max: number) => `${mark} ${'lorem '.repeat(next(max / 6))}${mark}`;
    const d = keep ? at('2026-01-10T12:00:00Z') : old;
    const intake = {
      regulation: 'gdpr',
      type: 'access',
      requester: `${mark} name`,
      contact: `${mark}@example.org`,
      details: words(4500),
      receivedOn: '2020-01-10',
    };
    const { ref, id } = cases.createCase(d, 'staff', intake);
    cases.correctIntake(d, ref, { ...intake, details: words(4500) });
    cases.startWork(d, ref, 'known_contact');
    for (const t of cases.listTasks(db, id)) cases.setTask(d, ref, t.id, 'done', words(700));
    cases.addNote(d, ref, words(3000));
    const message = { kind: 'answer', subject: mark, body: words(3300), sentOn: '2020-01-10' };
    cases.recordResponse(d, ref, message);
    cases.closeCase(d, ref, 'fulfilled', words(1500));
  }
  return { db, at };
}

for (const seed of [1, 2, 4, 6]) {
  test(`300 cases, seed ${seed}: no purged text is left in any database file`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsar-purge-'));
    const { db, at } = fill(join(dir, 'desk.db'), seed);
    try {
      assert.equal(cases.purge(at('2024-01-10T12:00:00Z')).length, 240);
      const whileOpen = [...markers(dir)].filter((m) => m.startsWith('GONE'));
      assert.deepEqual(whileOpen, [], 'while the desk is running');
      db.close();
      const left = markers(dir);
      assert.deepEqual(
        [...left].filter((m) => m.startsWith('GONE')),
        [],
      );
      const kept = Array.from({ length: 60 }, (_, i) => `KEEP_${i * 5}`);
      assert.ok(
        kept.every((mark) => left.has(mark)),
        'cases inside their retention are untouched',
      );
      const again = openDb(join(dir, 'desk.db'));
      assert.ok(verify(again).ok);
      again.close();
    } finally {
      if (db.isOpen) db.close();
      rmSync(dir, { recursive: true });
    }
  });
}

test('a clean-up that fails is reported, remembered and finished by the next purge', () => {
  const db = openDb(':memory:');
  const d: cases.Desk = { db, now: new Date('2020-01-10T12:00:00Z'), actor: 'ash' };
  const intake = {
    regulation: 'gdpr',
    type: 'access',
    requester: 'a',
    contact: 'b',
    receivedOn: '2020-01-10',
  };
  cases.closeCase(d, cases.createCase(d, 'staff', intake).ref, 'withdrawn');
  const later = { ...d, now: new Date('2024-01-10T12:00:00Z') };

  const exec = db.exec.bind(db);
  const vacuums: string[] = [];
  let broken = true;
  db.exec = (sql: string) => {
    if (sql === 'VACUUM') {
      vacuums.push(sql);
      if (broken) throw new Error('database or disk is full');
    }
    exec(sql);
  };
  assert.throws(() => cases.purge(later), /could not be rewritten.*disk is full/);
  assert.ok(cases.purgeUnfinished(db));
  broken = false;
  assert.deepEqual(cases.purge(later), []);
  assert.ok(!cases.purgeUnfinished(db));
  cases.purge(later); // Nothing left to do, so the file is not rewritten a third time.
  assert.equal(vacuums.length, 2);
});

test('a database purged by the first version is cleaned after the upgrade', () => {
  const db = new DatabaseSync(':memory:');
  const sql = new URL('../src/migrations/001-initial.sql', import.meta.url);
  db.exec(`${readFileSync(sql, 'utf8')}; PRAGMA user_version = 1`);
  db.exec(`INSERT INTO cases (ref, regulation, type, state, source, received_on, first_due_on,
      extended_due_on, outcome, closed_on, purged_on)
    VALUES ('DR-2020-AAAAAA', 'gdpr', 'access', 'closed', 'form', '2020-01-10', '2020-02-10',
      '2020-04-10', 'fulfilled', '2020-01-20', '2022-01-20')`);
  migrate(db);
  assert.ok(cases.purgeUnfinished(db));
  assert.deepEqual(
    cases.listTemplates(db).map((t) => t.kind),
    ['question', 'acknowledgement', 'extension', 'answer', 'answer'],
  );
});

test('a database that another tool switched to WAL is switched back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsar-purge-'));
  const path = join(dir, 'desk.db');
  try {
    const first = openDb(path);
    first.exec('PRAGMA journal_mode = WAL');
    run(first, "INSERT INTO settings VALUES ('x', 'y')");
    first.close();
    const db = openDb(path);
    assert.deepEqual({ ...all<object>(db, 'PRAGMA journal_mode')[0] }, { journal_mode: 'delete' });
    db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
