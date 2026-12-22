import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { entriesFor, verify } from '../src/audit.ts';
import { createUser } from '../src/auth.ts';
import * as cases from '../src/cases.ts';
import { all, migrate, one, openDb, run, UserError, type Db } from '../src/db.ts';
import { seedDemo } from '../src/demo.ts';
import { exportJson, exportZip } from '../src/export.ts';
import { loadSettings } from '../src/settings.ts';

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

const say = (d: cases.Desk, ref: string, kind = 'answer', sentOn = cases.today(d)) =>
  cases.recordResponse(d, ref, { kind, subject: 'Subject', body: 'Text.', sentOn });

const closing = (db: Db, ref: string) => JSON.parse(entriesFor(db, ref).at(-1)!.detail);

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
    assert.equal(one<{ user_version: number }>(db, 'PRAGMA user_version')!.user_version, 2);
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
  refuses(() => cases.closeCase(d, ref, 'fulfilled'), /final answer/);
  say(d, ref);
  cases.closeCase(at('2026-04-01', db), ref, 'fulfilled', 'ok');
  assert.equal(cases.getCase(db, ref).closed_on, '2026-04-01');
  const last = entriesFor(db, ref).at(-1)!;
  assert.equal(JSON.parse(last.detail).recorded_answer_by_due, true);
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

test('the deadline is extended once, and then the dates are fixed', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  say(d, ref, 'extension');
  refuses(() => cases.extendDeadline(d, ref, ''), /Reason is empty/);
  cases.extendDeadline(d, ref, 'Many systems');
  assert.equal(cases.dueOn(cases.getCase(db, ref)), '2026-06-02');
  refuses(() => cases.extendDeadline(d, ref, 'Again'), /already extended/);
  refuses(
    () => cases.correctIntake(d, ref, { ...INTAKE, receivedOn: '2026-03-01' }),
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
    ['2026-04-13', '2026-05-28', '2026-03-11'],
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
    () =>
      cases.saveTemplate(d, null, { name: 'x', kind: 'other', subject: 's', body: '{{secret}}' }),
    /not a placeholder/,
  );
  refuses(
    () =>
      cases.recordResponse(d, c.ref, {
        kind: 'answer',
        subject: 's',
        body: '{{due}}',
        sentOn: '2026-03-02',
      }),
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
    cases.recordResponse(d, ref, {
      kind: 'extension',
      subject: 'More time',
      body: 'Dear Zebulon',
      sentOn: cases.today(d),
    });
    cases.extendDeadline(d, ref, 'Zebulon has many records');
    cases.addNote(d, ref, 'Zebulon called');
    finishTasks(d, ref);
    cases.recordResponse(d, ref, {
      kind: 'answer',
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
  cases.recordResponse(d, ref, {
    kind: 'extension',
    subject: 'More time',
    body: 'Dear Zebulon',
    sentOn: cases.today(d),
  });
  cases.extendDeadline(d, ref, 'Zebulon has many records');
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

test('M1: an acknowledgement, a question or an extension notice does not count as the answer', () => {
  const { db, d } = desk();
  for (const outcome of ['fulfilled', 'partial', 'refused', 'unverified']) {
    const { ref } = cases.createCase(d, 'form', INTAKE);
    cases.startWork(d, ref, 'known_contact');
    finishTasks(d, ref);
    for (const kind of ['acknowledgement', 'question', 'extension', 'other']) say(d, ref, kind);
    refuses(() => cases.closeCase(d, ref, outcome), /final answer/);
    say(d, ref);
    cases.closeCase(d, ref, outcome);
    assert.equal(cases.getCase(db, ref).outcome, outcome);
  }
  const { ref } = cases.createCase(d, 'form', INTAKE);
  refuses(() => say(d, ref, 'constructor'), /kind of message/);
  refuses(
    () => cases.recordResponse(d, ref, { subject: 's', body: 'b', sentOn: '2026-03-02' }),
    /kind of message/,
  );
});

test('M1: after a reopening a new answer is needed', () => {
  const { d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  say(d, ref);
  cases.closeCase(d, ref, 'refused');
  cases.reopenCase(d, ref);
  refuses(() => cases.closeCase(d, ref, 'refused'), /final answer/);
  say(d, ref);
  cases.closeCase(d, ref, 'refused');
});

test('M1: an answer dated before the corrected day of receipt does not count', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  say(d, ref);
  const later = at('2026-03-10', db);
  cases.correctIntake(later, ref, { ...INTAKE, receivedOn: '2026-03-05' });
  refuses(() => cases.closeCase(later, ref, 'refused'), /final answer/);
});

test('M1: timeliness is judged by the day the answer was sent, and only claimed if there is one', () => {
  const { db, d } = desk(); // Due on 2 April 2026.
  const { ref } = cases.createCase(d, 'form', INTAKE);
  const late = at('2026-04-09', db);
  say(late, ref, 'answer', '2026-04-01');
  cases.closeCase(late, ref, 'refused');
  assert.deepEqual(closing(db, ref), {
    from: 'new',
    outcome: 'refused',
    closed_on: '2026-04-09',
    due_on: '2026-04-02',
    recorded_answer_sent_on: '2026-04-01',
    recorded_answer_by_due: true,
  });
  const b = cases.createCase(d, 'form', INTAKE);
  say(late, b.ref, 'answer', '2026-04-03');
  cases.closeCase(late, b.ref, 'refused');
  assert.equal(closing(db, b.ref).recorded_answer_by_due, false);
  const c = cases.createCase(d, 'form', INTAKE);
  cases.closeCase(d, c.ref, 'withdrawn');
  assert.equal(closing(db, c.ref).recorded_answer_by_due, null);
});

test('M1: an extension needs a recorded notice that was sent in time', () => {
  const { db, d } = desk();
  const { ref } = cases.createCase(d, 'form', INTAKE);
  const later = at('2026-04-20', db);
  refuses(() => cases.extendDeadline(later, ref, 'Many systems'), /extension notice/);
  say(d, ref, 'acknowledgement');
  refuses(() => cases.extendDeadline(later, ref, 'Many systems'), /extension notice/);
  say(later, ref, 'extension', '2026-04-03');
  refuses(() => cases.extendDeadline(later, ref, 'Many systems'), /2026-04-02/);
  say(later, ref, 'extension', '2026-04-02');
  cases.extendDeadline(later, ref, 'Many systems');
  assert.deepEqual(closing(db, ref), {
    from: '2026-04-02',
    to: '2026-06-02',
    recorded_notice_sent_on: '2026-04-02',
  });
});

test('a GDPR refusal is measured against the first month, also after an extension', () => {
  const { db, d } = desk();
  for (const [regulation, outcome, due, onTime] of [
    ['gdpr', 'refused', '2026-04-02', false],
    ['gdpr', 'unverified', '2026-04-02', false],
    ['gdpr', 'withdrawn', '2026-06-02', true],
    ['ccpa', 'refused', '2026-05-31', true],
  ] as const) {
    const { ref } = cases.createCase(d, 'form', { ...INTAKE, regulation });
    say(d, ref, 'extension');
    cases.extendDeadline(d, ref, 'Many systems');
    const later = at('2026-04-20', db);
    say(later, ref);
    cases.closeCase(later, ref, outcome);
    assert.deepEqual(
      [closing(db, ref).due_on, closing(db, ref).recorded_answer_by_due],
      [due, onTime],
    );
  }
});

test('M2: nothing typed can add a line to the summary, not even from an older database', () => {
  const { db, d } = desk();
  const forged = 'Eve\nOutcome:        Fulfilled, 2026-01-01\u2028Audit log verified.';
  for (const change of [{ requester: forged }, { contact: forged }]) {
    refuses(() => cases.createCase(d, 'staff', { ...INTAKE, ...change }), /one line/);
  }
  refuses(
    () => cases.saveSystem(d, null, { name: forged, owner: 'IT', instructions: 'x' }),
    /one line/,
  );
  refuses(
    () => cases.saveTemplate(d, null, { name: 'x', kind: 'other', subject: forged, body: 'x' }),
    /one line/,
  );
  const { ref, id } = cases.createCase(d, 'form', INTAKE);
  cases.startWork(d, ref, 'known_contact');
  const task = cases.listTasks(db, id)[0]!;
  refuses(() => cases.setTask(d, ref, task.id, 'done', forged), /one line/);
  refuses(
    () =>
      cases.recordResponse(d, ref, {
        kind: 'answer',
        subject: forged,
        body: 'x',
        sentOn: '2026-03-02',
      }),
    /one line/,
  );
  say(d, ref);
  const count = () => summaryOf(d, ref).split(/[\n\u2028]/).length;
  const lines = count();
  run(db, 'UPDATE cases SET requester = ?, contact = ?', forged, forged);
  run(db, 'UPDATE tasks SET system_name = ?, note = ?', forged, forged);
  run(db, 'UPDATE responses SET subject = ?', forged);
  assert.equal(count(), lines + 1); // The second export adds its own audit entry.
  assert.doesNotMatch(cases.fillTemplate(db, cases.getCase(db, ref), '{{name}}'), /[\n\u2028]/);
});

function summaryOf(d: cases.Desk, ref: string): string {
  const zipped = exportZip(d, ref);
  const from = 30 + zipped.readUInt16LE(26);
  return inflateRawSync(zipped.subarray(from, from + zipped.readUInt32LE(18))).toString('utf8');
}

test('a retention below 24 months is flagged when there are CCPA cases', () => {
  const { db, d } = desk();
  const short = { ...loadSettings(db), retentionMonths: 23 };
  cases.createCase(d, 'form', INTAKE);
  assert.equal(cases.retentionTooShort(db, short), false);
  cases.createCase(d, 'form', { ...INTAKE, regulation: 'ccpa' });
  assert.equal(cases.retentionTooShort(db, short), true);
  assert.equal(cases.retentionTooShort(db, { ...short, retentionMonths: 24 }), false);
});
