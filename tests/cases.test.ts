import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { entriesFor, verify } from '../src/audit.ts';
import { createUser } from '../src/auth.ts';
import * as cases from '../src/cases.ts';
import { all, migrate, one, openDb, run, UserError, type Db } from '../src/db.ts';
import { seedDemo } from '../src/demo.ts';
import { exportJson } from '../src/export.ts';

const at = (iso: string, db: Db): cases.Desk => ({
  db,
  now: new Date(`${iso}T12:00:00Z`),
  actor: 'ash',
});

const INTAKE = {
  regulation: 'gdpr',
  type: 'delete',
  requester: 'Zebulon Quist',
  contact: 'zebulon@example.org',
  details: 'Account zq-77',
  receivedOn: '2026-03-02',
};

function desk(systems = ['CRM', 'Mail']) {
  const db = openDb(':memory:');
  const d = at('2026-03-02', db);
  for (const name of systems) {
    cases.saveSystem(d, null, { name, owner: 'IT', instructions: 'Search by email.' });
  }
  return { db, d };
}

const refuses = (fn: () => unknown, message: RegExp) =>
  assert.throws(fn, (error) => error instanceof UserError && message.test(error.message));

const say = (d: cases.Desk, ref: string) =>
  cases.recordResponse(d, ref, { subject: 'Done', body: 'We did it.', sentOn: cases.today(d) });

function finishTasks(d: cases.Desk, ref: string) {
  for (const t of cases.listTasks(d.db, cases.getCase(d.db, ref).id)) {
    cases.setTask(d, ref, t.id, 'done', 'Erased Zebulon');
  }
}

test('migrations build the schema from an empty file and run only once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsar-'));
  try {
    const path = join(dir, 'a.db');
    openDb(path).close();
    const db = openDb(path);
    assert.equal(one<{ user_version: number }>(db, 'PRAGMA user_version')!.user_version, 1);
    assert.equal(cases.listTemplates(db).length, 5);
    db.exec('PRAGMA user_version = 99');
    refuses(() => migrate(db), /newer than this program/);
    db.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('from intake to closure', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  assert.match(ref, /^DR-2026-[0-9A-Z]{6}$/);
  assert.equal(cases.getCase(db, ref).first_due_on, '2026-04-02');
  refuses(() => cases.closeCase(d, ref, 'fulfilled'), /Confirm the identity/);
  cases.startVerifying(d, ref);
  const [task] = cases.listTasks(db, cases.getCase(db, ref).id);
  refuses(() => cases.setTask(d, ref, task!.id, 'done', ''), /Confirm the identity/);
  refuses(() => cases.startWork(d, ref, undefined), /identity/);
  cases.startWork(d, ref, 'records_matched');
  refuses(() => cases.closeCase(d, ref, 'fulfilled'), /2 of 2 systems/);
  finishTasks(d, ref);
  refuses(() => cases.closeCase(d, ref, 'fulfilled'), /No message/);
  say(d, ref);
  cases.closeCase(at('2026-04-01', db), ref, 'fulfilled', 'ok');
  assert.equal(cases.getCase(db, ref).closed_on, '2026-04-01');
  const last = entriesFor(db, ref).at(-1)!;
  assert.equal(JSON.parse(last.detail).closed_by_due, true);
  for (const change of [
    () => cases.startWork(d, ref, 'known_contact'),
    () => cases.assign(d, ref, null),
    () => cases.correctIntake(d, ref, INTAKE),
    () => cases.updateChecklist(d, ref),
    () => cases.setTask(d, ref, task!.id, 'open', ''),
    () => cases.closeCase(d, ref, 'withdrawn'),
    () => say(d, ref),
  ]) {
    refuses(change, /closed/);
  }
  assert.ok(verify(db).ok);
});

test('only the listed transitions are possible', () => {
  const states = Object.keys(cases.STATES) as cases.State[];
  for (const from of states) {
    for (const to of ['verifying', 'in_progress', 'closed'] as const) {
      const { db, d } = desk();
      const { ref } = cases.createCase(d, 'form', INTAKE);
      if (from === 'verifying') cases.startVerifying(d, ref);
      if (from === 'in_progress') cases.startWork(d, ref, 'known_contact');
      if (from === 'closed') cases.closeCase(d, ref, 'withdrawn');
      const go = {
        verifying: () => cases.startVerifying(d, ref),
        in_progress: () =>
          from === 'closed' ? cases.reopenCase(d, ref) : cases.startWork(d, ref, 'known_contact'),
        closed: () => cases.closeCase(d, ref, 'withdrawn'),
      }[to];
      if (from === 'closed' && to === 'in_progress') {
        go();
        // Closed before any identity was confirmed, so it returns to the check.
        assert.equal(cases.getCase(db, ref).state, 'verifying');
      } else if (cases.TRANSITIONS[from].includes(to)) {
        go();
        assert.equal(cases.getCase(db, ref).state, to);
      } else {
        refuses(go, /cannot change|is closed/);
        assert.equal(cases.getCase(db, ref).state, from);
      }
    }
  }
});

test('an empty checklist cannot be closed as fulfilled', () => {
  const { d } = desk([]);
  const { ref } = cases.createCase(d, 'form', INTAKE);
  cases.startWork(d, ref, 'known_contact');
  say(d, ref);
  refuses(() => cases.closeCase(d, ref, 'fulfilled'), /checklist is empty/);
  cases.saveSystem(d, null, { name: 'CRM', owner: 'IT', instructions: 'Search.' });
  assert.equal(cases.updateChecklist(d, ref), 1);
  assert.equal(cases.updateChecklist(d, ref), 0);
});

test('the deadline is extended once, with a reason, only if the requester was told in time', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  const later = at('2026-04-20', db);
  refuses(() => cases.extendDeadline(later, ref, '', '2026-03-20'), /Reason is empty/);
  refuses(
    () => cases.extendDeadline(later, ref, 'Many systems', '2026-04-03'),
    /told by 2026-04-02/,
  );
  refuses(
    () => cases.extendDeadline(later, ref, 'Many systems', '2026-03-01'),
    /before the request/,
  );
  refuses(() => cases.extendDeadline(later, ref, 'Many systems', '2026-05-01'), /future/);
  cases.extendDeadline(later, ref, 'Many systems', '2026-04-02');
  assert.equal(cases.dueOn(cases.getCase(db, ref)), '2026-06-02');
  refuses(() => cases.extendDeadline(later, ref, 'Again', '2026-04-02'), /already extended/);
  refuses(
    () => cases.correctIntake(later, ref, { ...INTAKE, receivedOn: '2026-03-01' }),
    /already extended/,
  );
});

test('correcting the law or the date received recalculates the deadline', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  cases.correctIntake(d, ref, { ...INTAKE, regulation: 'ccpa', receivedOn: '2026-02-27' });
  const c = cases.getCase(db, ref);
  assert.deepEqual(
    [c.first_due_on, c.extended_due_on, c.ack_due_on],
    ['2026-04-13', '2026-05-28', '2026-03-13'],
  );
  assert.match(entriesFor(db, ref).at(-1)!.detail, /"previous_due_on":"2026-04-02"/);
});

test('input that breaks a rule is refused with a reason', () => {
  const { db, d } = desk();
  const bad: [Partial<typeof INTAKE>, RegExp][] = [
    [{ regulation: 'constructor' }, /which law/],
    [{ type: 'toString' }, /what the request/],
    [{ regulation: 'ccpa', type: 'object' }, /Under the CCPA/],
    [{ requester: '   ' }, /Name is empty/],
    [{ requester: 'x'.repeat(201) }, /too long/],
    [{ details: 'bell\u0007' }, /cannot be stored/],
    [{ receivedOn: '2026-03-03' }, /future/],
    [{ receivedOn: '2026-02-30' }, /year-month-day/],
  ];
  for (const [change, message] of bad) {
    refuses(() => cases.createCase(d, 'staff', { ...INTAKE, ...change }), message);
  }
  assert.equal(all(db, 'SELECT 1 FROM cases').length, 0);
});

test('a failed step leaves neither a change nor an audit entry', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  const before = verify(db).head;
  db.exec("CREATE TRIGGER full BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.throws(() => cases.startVerifying(d, ref), /disk full/);
  assert.equal(cases.getCase(db, ref).state, 'new');
  assert.equal(verify(db).head, before);
});

test('a task can only be reached through its own case', () => {
  const { db, d } = desk();
  const a = cases.createCase(d, 'form', INTAKE);
  const b = cases.createCase(d, 'form', INTAKE);
  cases.startWork(d, a.ref, 'known_contact');
  const foreign = cases.listTasks(db, b.id)[0]!;
  refuses(() => cases.setTask(d, a.ref, foreign.id, 'done', ''), /not part of this case/);
});

test('templates are filled once, so a name that looks like a placeholder stays a name', () => {
  const { db, d } = desk();
  const c = cases.createCase(d, 'form', { ...INTAKE, requester: '{{due}} $& {{organisation}}' });
  assert.equal(
    cases.fillTemplate(db, c, 'Dear {{name}}, {{due}}, {{nope}}'),
    'Dear {{due}} $& {{organisation}}, 2 Apr 2026, {{nope}}',
  );
  refuses(
    () => cases.saveTemplate(d, null, { name: 'x', subject: 's', body: '{{secret}}' }),
    /not a placeholder/,
  );
  refuses(
    () => cases.recordResponse(d, c.ref, { subject: 's', body: '{{due}}', sentOn: '2026-03-02' }),
    /still contains/,
  );
});

test('the purge erases personal data from the file and keeps the minimal record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsar-'));
  const path = join(dir, 'purge.db');
  const db = openDb(path);
  try {
    const d = at('2026-01-31', db);
    await createUser(
      db,
      d.now,
      'setup',
      { name: 'ash', role: 'handler', password: 'long enough password' },
      { scryptN: 16 },
    );
    cases.saveSystem(d, null, { name: 'CRM', owner: 'IT', instructions: 'Search.' });
    const intake = { ...INTAKE, receivedOn: '2026-01-31' };
    const { ref } = cases.createCase(d, 'form', intake);
    const open = cases.createCase(d, 'form', {
      ...intake,
      requester: 'Still Open',
      contact: 'open@example.org',
      details: '',
    });
    cases.assign(d, ref, 1);
    cases.startWork(d, ref, 'known_contact');
    cases.extendDeadline(d, ref, 'Zebulon has many records', '2026-01-31');
    cases.addNote(d, ref, 'Zebulon called');
    finishTasks(d, ref);
    cases.recordResponse(d, ref, {
      subject: 'Zebulon',
      body: 'Dear Zebulon',
      sentOn: '2026-01-31',
    });
    cases.closeCase(d, ref, 'fulfilled', 'Zebulon is happy');
    assert.ok(readFileSync(path).includes('Zebulon'));

    // 24 months after 31 January 2026 is 31 January 2028.
    assert.deepEqual(cases.purge(at('2028-01-30', db)), []);
    assert.deepEqual(cases.purge(at('2028-01-31', db)), [ref]);
    assert.deepEqual(cases.purge(at('2028-01-31', db)), []);

    const bytes = readFileSync(path);
    for (const trace of ['Zebulon', 'zebulon@example.org', 'zq-77']) {
      assert.ok(!bytes.includes(trace), `${trace} is still in the file`);
    }
    const c = cases.getCase(db, ref);
    assert.deepEqual(
      [c.regulation, c.type, c.received_on, c.outcome, c.closed_on, c.purged_on, c.requester],
      ['gdpr', 'delete', '2026-01-31', 'fulfilled', '2026-01-31', '2028-01-31', null],
    );
    assert.equal(cases.getCase(db, open.ref).requester, 'Still Open');
    assert.ok(verify(db).ok);
    refuses(() => cases.addNote(d, ref, 'Zebulon again'), /purged/);
    refuses(() => cases.reopenCase(d, ref), /purged/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});

test('the audit log never holds what a requester or handler typed', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  cases.correctIntake(d, ref, { ...INTAKE, requester: 'Zebulon Quist-Lee', details: 'zq-78' });
  cases.startWork(d, ref, 'known_contact');
  cases.addNote(d, ref, 'Zebulon called');
  cases.extendDeadline(d, ref, 'Zebulon has many records', '2026-03-02');
  finishTasks(d, ref);
  say(d, ref);
  cases.closeCase(d, ref, 'fulfilled', 'Zebulon is happy');
  cases.reopenCase(d, ref);
  assert.doesNotMatch(JSON.stringify(all(db, 'SELECT * FROM audit')), /zebulon|quist|zq-7/i);
});

test('an export carries the whole case and a head that verifies later', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  cases.addNote(d, ref, 'A note');
  const data = JSON.parse(exportJson(d, ref));
  assert.equal(data.case.requester, 'Zebulon Quist');
  assert.equal(data.case.id, undefined);
  assert.equal(data.tasks.length, 2);
  assert.equal(data.notes[0].body, 'A note');
  assert.equal(data.audit.at(-1).action, 'case.exported');
  assert.equal(data.audit_problem, null);
  cases.addNote(d, ref, 'Another');
  assert.ok(verify(db, data.audit_head).ok);
  run(db, 'DROP TRIGGER audit_no_update');
  run(db, "UPDATE audit SET actor = 'x' WHERE seq = 1");
  assert.match(JSON.parse(exportJson(d, ref)).audit_problem, /Entry 1 was changed/);
});

test('the demo data is accepted by every rule', async () => {
  const db = openDb(':memory:');
  await seedDemo(db, new Date('2026-06-15T09:00:00Z'), 'a password for tests');
  assert.equal(all(db, 'SELECT 1 FROM cases').length, 7);
  assert.ok(verify(db).ok);
  const d = at('2026-06-15', db);
  assert.equal(cases.listCases(d, 'overdue', 0, 1).rows.length, 1);
});
