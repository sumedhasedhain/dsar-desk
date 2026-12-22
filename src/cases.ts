import { randomInt } from 'node:crypto';
import { append, type AuditDetail } from './audit.ts';
import { all, one, run, tx, UserError, type Db } from './db.ts';
import { addMonths, dateIn, deadlines, isIsoDate, type Regulation } from './deadlines.ts';
import { loadSettings } from './settings.ts';

export const REGULATIONS: Record<Regulation, string> = { gdpr: 'GDPR', ccpa: 'CCPA/CPRA' };

export const TYPES = {
  access: 'Get a copy of my data',
  delete: 'Delete my data',
  correct: 'Correct my data',
  restrict: 'Restrict how my data is used',
  port: 'Move my data to another provider',
  object: 'Object to the use of my data',
} as const;
export type RequestType = keyof typeof TYPES;

/** CCPA opt-out and limit requests run on a different clock (11 CCR 7026, 7027): not handled. */
export const CCPA_TYPES: readonly RequestType[] = ['access', 'delete', 'correct'];

export const STATES = {
  new: 'New',
  verifying: 'Checking identity',
  in_progress: 'In progress',
  closed: 'Closed',
} as const;
export type State = keyof typeof STATES;

/** `closed` to `in_progress` is a reopening, which has its own admin-only route. */
export const TRANSITIONS: Record<State, readonly State[]> = {
  new: ['verifying', 'in_progress', 'closed'],
  verifying: ['in_progress', 'closed'],
  in_progress: ['verifying', 'closed'],
  closed: ['in_progress'],
};

export const IDENTITY = {
  known_contact: 'Known contact, no reasonable doubt',
  records_matched: 'Details matched to our records',
  document_checked: 'Document checked',
} as const;
export type Identity = keyof typeof IDENTITY;

export const OUTCOMES = {
  fulfilled: 'Fulfilled',
  partial: 'Partly fulfilled',
  refused: 'Refused',
  unverified: 'Identity not confirmed',
  withdrawn: 'Withdrawn by the requester',
} as const;
export type Outcome = keyof typeof OUTCOMES;

export const TASK_STATUS = { open: 'To do', done: 'Done', no_data: 'No data held' } as const;
export type TaskStatus = keyof typeof TASK_STATUS;

export interface Case {
  id: number;
  ref: string;
  regulation: Regulation;
  type: RequestType;
  state: State;
  source: 'form' | 'staff';
  received_on: string;
  first_due_on: string;
  extended_due_on: string;
  ack_due_on: string | null;
  extended: number;
  extension_notified_on: string | null;
  identity: Identity | null;
  assignee_id: number | null;
  outcome: Outcome | null;
  closed_on: string | null;
  purged_on: string | null;
  requester: string | null;
  contact: string | null;
  details: string | null;
  extension_reason: string | null;
  closing_note: string | null;
}

export interface Task {
  id: number;
  system_name: string;
  instructions: string;
  status: TaskStatus;
  note: string;
  updated_by: string | null;
  updated_at: string | null;
}

export interface Note {
  id: number;
  author: string;
  at: string;
  body: string;
}

export interface Response extends Note {
  sent_on: string;
  subject: string;
}

/** Who acts, when, on which database. Routes decide whether they may. */
export interface Desk {
  db: Db;
  now: Date;
  actor: string;
}

export const dueOn = (c: Case) => (c.extended ? c.extended_due_on : c.first_due_on);
export const today = (d: Desk) => dateIn(loadSettings(d.db).timeZone, d.now);

const log = (d: Desk, action: string, ref: string | null, detail?: AuditDetail) =>
  append(d.db, d.now, d.actor, action, ref, detail);

export function text(value: string | undefined, label: string, max: number, required = true) {
  const clean = (value ?? '').replace(/\r\n?/g, '\n').trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(clean)) {
    throw new UserError(`${label} contains characters that cannot be stored. Type it again.`);
  }
  if (required && !clean) throw new UserError(`${label} is empty. Fill it in.`);
  if (clean.length > max) {
    throw new UserError(`${label} is too long: use at most ${max} characters.`);
  }
  return clean;
}

function choice<K extends string>(
  options: Record<K, string>,
  value: string | undefined,
  ask: string,
) {
  if (value === undefined || !Object.hasOwn(options, value)) throw new UserError(ask);
  return value as K;
}

function pastDate(d: Desk, value: string | undefined, label: string): string {
  if (!value || !isIsoDate(value) || value < '2000-01-01') {
    throw new UserError(`${label}: enter a date as year-month-day, for example 2026-03-05.`);
  }
  if (value > today(d)) throw new UserError(`${label} cannot be in the future.`);
  return value;
}

export function getCase(db: Db, ref: string): Case {
  const found = one<Case>(db, 'SELECT * FROM cases WHERE ref = ?', ref);
  if (!found) throw new UserError('There is no case with that reference.', 404);
  return found;
}

function openCase(d: Desk, ref: string): Case {
  const c = getCase(d.db, ref);
  if (c.state === 'closed') throw new UserError('This case is closed. Reopen it first.', 409);
  return c;
}

export type Filter = 'open' | 'mine' | 'overdue' | 'closed';
export const PAGE_SIZE = 50;

export type CaseRow = Case & { assignee: string | null; tasks: number; tasks_open: number };

export function listCases(d: Desk, filter: Filter, userId: number, page: number) {
  const due = 'CASE c.extended WHEN 1 THEN c.extended_due_on ELSE c.first_due_on END';
  const where = {
    open: "c.state <> 'closed'",
    mine: "c.state <> 'closed' AND c.assignee_id = :user",
    overdue: `c.state <> 'closed' AND ${due} < :today`,
    closed: "c.state = 'closed'",
  };
  const params = { user: userId, today: today(d) };
  const bind = (sql: string) => {
    const statement = d.db.prepare(sql);
    statement.setAllowUnknownNamedParameters(true);
    return statement;
  };
  const counts = Object.fromEntries(
    Object.entries(where).map(([key, sql]) => [
      key,
      (bind(`SELECT count(*) AS n FROM cases c WHERE ${sql}`).get(params) as { n: number }).n,
    ]),
  ) as Record<Filter, number>;
  const order = filter === 'closed' ? 'c.closed_on DESC, c.id DESC' : `${due}, c.id`;
  const rows = bind(
    `SELECT c.*, u.name AS assignee,
       (SELECT count(*) FROM tasks t WHERE t.case_id = c.id) AS tasks,
       (SELECT count(*) FROM tasks t WHERE t.case_id = c.id AND t.status = 'open') AS tasks_open
     FROM cases c LEFT JOIN users u ON u.id = c.assignee_id
     WHERE ${where[filter]} ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET :offset`,
  ).all({ ...params, offset: (page - 1) * PAGE_SIZE }) as unknown as CaseRow[];
  return { rows, counts };
}

export interface Intake {
  regulation?: string;
  type?: string;
  requester?: string;
  contact?: string;
  details?: string;
  receivedOn?: string;
}

function checkIntake(d: Desk, input: Intake) {
  const regulation = choice(REGULATIONS, input.regulation, 'Choose which law applies.');
  const type = choice(TYPES, input.type, 'Choose what the request asks for.');
  if (regulation === 'ccpa' && !CCPA_TYPES.includes(type)) {
    throw new UserError(
      'Under the CCPA this desk handles requests for a copy, deletion or correction. Choose one of those.',
    );
  }
  const receivedOn = pastDate(d, input.receivedOn, 'Date received');
  const limits = deadlines(regulation, receivedOn, loadSettings(d.db).rules);
  return {
    regulation,
    type,
    requester: text(input.requester, 'Name', 200),
    contact: text(input.contact, 'Contact', 300),
    details: text(input.details, 'Details', 5000, false),
    receivedOn,
    limits,
  };
}

// No I, L, O or U: references are read out over the telephone.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Random rather than sequential, so a reference does not reveal how many requests arrive. */
function newRef(d: Desk): string {
  for (;;) {
    const tail = Array.from({ length: 6 }, () => ALPHABET[randomInt(32)]).join('');
    const ref = `DR-${today(d).slice(0, 4)}-${tail}`;
    if (!one(d.db, 'SELECT 1 FROM cases WHERE ref = ?', ref)) return ref;
  }
}

/** `admit` runs once the input is valid, so that typing mistakes do not use up a rate limit. */
export function createCase(
  d: Desk,
  source: 'form' | 'staff',
  input: Intake,
  admit?: () => void,
): Case {
  const v = checkIntake(d, input);
  admit?.();
  return tx(d.db, () => {
    const ref = newRef(d);
    run(
      d.db,
      `INSERT INTO cases (ref, regulation, type, source, received_on, first_due_on, extended_due_on,
         ack_due_on, requester, contact, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ref,
      v.regulation,
      v.type,
      source,
      v.receivedOn,
      v.limits.due,
      v.limits.extendedDue,
      v.limits.ackDue,
      v.requester,
      v.contact,
      v.details,
    );
    const c = getCase(d.db, ref);
    log(d, 'case.received', ref, {
      source,
      regulation: v.regulation,
      type: v.type,
      received_on: v.receivedOn,
      due_on: v.limits.due,
    });
    addMissingTasks(d, c);
    return c;
  });
}

/** People pick the wrong law, and an email read on Monday may have arrived on Friday. */
export function correctIntake(d: Desk, ref: string, input: Intake): void {
  const v = checkIntake(d, input);
  tx(d.db, () => {
    const c = openCase(d, ref);
    const moves = c.regulation !== v.regulation || c.received_on !== v.receivedOn;
    if (c.extended && moves) {
      throw new UserError(
        'The deadline was already extended, so the law and the date received can no longer change.',
        409,
      );
    }
    const changed: string[] = [];
    if (c.requester !== v.requester) changed.push('name');
    if (c.contact !== v.contact) changed.push('contact');
    if (c.details !== v.details) changed.push('details');
    if (c.type !== v.type) changed.push('type');
    if (c.regulation !== v.regulation) changed.push('regulation');
    if (c.received_on !== v.receivedOn) changed.push('received_on');
    if (!changed.length) return;
    run(
      d.db,
      'UPDATE cases SET regulation = ?, type = ?, received_on = ?, requester = ?, contact = ?, details = ? WHERE id = ?',
      v.regulation,
      v.type,
      v.receivedOn,
      v.requester,
      v.contact,
      v.details,
      c.id,
    );
    if (moves) {
      run(
        d.db,
        'UPDATE cases SET first_due_on = ?, extended_due_on = ?, ack_due_on = ? WHERE id = ?',
        v.limits.due,
        v.limits.extendedDue,
        v.limits.ackDue,
        c.id,
      );
    }
    log(d, 'case.corrected', ref, {
      changed,
      regulation: v.regulation,
      type: v.type,
      received_on: v.receivedOn,
      previous_received_on: c.received_on,
      previous_due_on: c.first_due_on,
      due_on: moves ? v.limits.due : c.first_due_on,
    });
  });
}

export function assign(d: Desk, ref: string, userId: number | null): void {
  tx(d.db, () => {
    const c = openCase(d, ref);
    const user =
      userId === null
        ? null
        : one<{ name: string }>(
            d.db,
            "SELECT name FROM users WHERE id = ? AND active = 1 AND role IN ('admin', 'handler')",
            userId,
          );
    if (user === undefined) throw new UserError('Choose an active admin or handler.');
    if (c.assignee_id === userId) return;
    run(d.db, 'UPDATE cases SET assignee_id = ? WHERE id = ?', userId, c.id);
    log(d, 'case.assigned', ref, { to: user?.name ?? null });
  });
}

function requireMove(c: Case, to: State): void {
  if (!TRANSITIONS[c.state].includes(to)) {
    throw new UserError(
      `This case is “${STATES[c.state]}” and cannot change to “${STATES[to]}”. Reload the page to see its current state.`,
      409,
    );
  }
}

export function startVerifying(d: Desk, ref: string): void {
  tx(d.db, () => {
    const c = openCase(d, ref);
    requireMove(c, 'verifying');
    run(d.db, "UPDATE cases SET state = 'verifying', identity = NULL WHERE id = ?", c.id);
    log(d, 'case.state', ref, { from: c.state, to: 'verifying' });
  });
}

export function startWork(d: Desk, ref: string, identity: string | undefined): void {
  const basis = choice(IDENTITY, identity, 'Choose how the identity was confirmed.');
  tx(d.db, () => {
    const c = openCase(d, ref);
    requireMove(c, 'in_progress');
    run(d.db, "UPDATE cases SET state = 'in_progress', identity = ? WHERE id = ?", basis, c.id);
    log(d, 'case.state', ref, { from: c.state, to: 'in_progress', identity: basis });
  });
}

export function closeCase(d: Desk, ref: string, outcomeInput: string | undefined, note?: string) {
  const outcome = choice(OUTCOMES, outcomeInput, 'Choose an outcome.');
  const closingNote = text(note, 'Closing note', 2000, false);
  tx(d.db, () => {
    const c = openCase(d, ref);
    requireMove(c, 'closed');
    if (outcome === 'fulfilled' || outcome === 'partial') {
      if (c.state !== 'in_progress') {
        throw new UserError('Confirm the identity and start work before you close as fulfilled.');
      }
      const tasks = listTasks(d.db, c.id);
      if (!tasks.length) {
        throw new UserError(
          'The checklist is empty, so nothing shows which systems were checked. An admin can add systems to the inventory; then update the checklist here.',
        );
      }
      const open = tasks.filter((t) => t.status === 'open').length;
      if (open) {
        throw new UserError(
          `${open} of ${tasks.length} systems are still to do. Finish them first.`,
        );
      }
    }
    if (outcome !== 'withdrawn' && !lastAnswer(d.db, c.id)) {
      throw new UserError(
        'No message to the requester is recorded. The requester must be told the result: record what you sent, then close the case.',
      );
    }
    const closedOn = today(d);
    run(
      d.db,
      "UPDATE cases SET state = 'closed', outcome = ?, closed_on = ?, closing_note = ? WHERE id = ?",
      outcome,
      closedOn,
      closingNote,
      c.id,
    );
    log(d, 'case.closed', ref, {
      from: c.state,
      outcome,
      closed_on: closedOn,
      due_on: dueOn(c),
      closed_by_due: closedOn <= dueOn(c),
    });
  });
}

const lastAnswer = (db: Db, caseId: number) =>
  one(db, 'SELECT 1 FROM responses WHERE case_id = ? LIMIT 1', caseId);

export function reopenCase(d: Desk, ref: string): void {
  tx(d.db, () => {
    const c = getCase(d.db, ref);
    if (c.state !== 'closed') throw new UserError('This case is not closed.', 409);
    if (c.purged_on) {
      throw new UserError(
        'The personal data of this case was purged, so it cannot be reopened.',
        409,
      );
    }
    // Without a confirmed identity the case goes back to the check, not past it.
    const to: State = c.identity ? 'in_progress' : 'verifying';
    run(
      d.db,
      'UPDATE cases SET state = ?, outcome = NULL, closed_on = NULL WHERE id = ?',
      to,
      c.id,
    );
    log(d, 'case.reopened', ref, { from: 'closed', to, previous_outcome: c.outcome });
  });
}

export function extendDeadline(
  d: Desk,
  ref: string,
  reasonInput: string | undefined,
  notifiedOn: string | undefined,
): void {
  const reason = text(reasonInput, 'Reason', 1000);
  const notified = pastDate(d, notifiedOn, 'Date the requester was told');
  tx(d.db, () => {
    const c = openCase(d, ref);
    if (c.extended) throw new UserError('This deadline was already extended once.', 409);
    if (c.extended_due_on <= c.first_due_on) {
      throw new UserError('Extensions are switched off in the settings that applied to this case.');
    }
    if (notified < c.received_on) {
      throw new UserError('The requester cannot have been told before the request was received.');
    }
    if (notified > c.first_due_on) {
      throw new UserError(
        `The requester had to be told by ${c.first_due_on}. After that date the deadline cannot be extended.`,
      );
    }
    run(
      d.db,
      'UPDATE cases SET extended = 1, extension_reason = ?, extension_notified_on = ? WHERE id = ?',
      reason,
      notified,
      c.id,
    );
    log(d, 'case.extended', ref, {
      from: c.first_due_on,
      to: c.extended_due_on,
      notified_on: notified,
    });
  });
}

export const listTasks = (db: Db, caseId: number) =>
  all<Task>(
    db,
    'SELECT * FROM tasks WHERE case_id = ? ORDER BY system_name COLLATE NOCASE',
    caseId,
  );

function addMissingTasks(d: Desk, c: Case): number {
  const { changes } = run(
    d.db,
    `INSERT INTO tasks (case_id, system_id, system_name, instructions)
     SELECT ?, s.id, s.name, s.instructions FROM systems s
     WHERE s.active = 1 AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.case_id = ? AND t.system_id = s.id)`,
    c.id,
    c.id,
  );
  return Number(changes);
}

export function updateChecklist(d: Desk, ref: string): number {
  return tx(d.db, () => {
    const added = addMissingTasks(d, openCase(d, ref));
    if (added) log(d, 'case.checklist_updated', ref, { added });
    return added;
  });
}

export function setTask(
  d: Desk,
  ref: string,
  taskId: number,
  statusInput: string | undefined,
  noteInput: string | undefined,
): void {
  const status = choice(TASK_STATUS, statusInput, 'Choose a status for the task.');
  const note = text(noteInput, 'Task note', 1000, false);
  tx(d.db, () => {
    const c = openCase(d, ref);
    const task = one<Task>(d.db, 'SELECT * FROM tasks WHERE id = ? AND case_id = ?', taskId, c.id);
    if (!task) throw new UserError('That task is not part of this case.', 404);
    if (task.status === status && task.note === note) return;
    // Searching or erasing data for someone who may be an impostor is itself a breach.
    if (status !== 'open' && c.state !== 'in_progress') {
      throw new UserError('Confirm the identity and start work before you complete tasks.', 409);
    }
    run(
      d.db,
      'UPDATE tasks SET status = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      status,
      note,
      d.actor,
      d.now.toISOString(),
      taskId,
    );
    log(d, 'task.updated', ref, { system: task.system_name, from: task.status, to: status });
  });
}

export const listNotes = (db: Db, caseId: number) =>
  all<Note>(db, 'SELECT * FROM notes WHERE case_id = ? ORDER BY id', caseId);

export function addNote(d: Desk, ref: string, bodyInput: string | undefined): void {
  const body = text(bodyInput, 'Note', 5000);
  tx(d.db, () => {
    const c = getCase(d.db, ref);
    if (c.purged_on) throw new UserError('This case was purged and takes no new notes.', 409);
    const at = d.now.toISOString();
    run(
      d.db,
      'INSERT INTO notes (case_id, author, at, body) VALUES (?, ?, ?, ?)',
      c.id,
      d.actor,
      at,
      body,
    );
    log(d, 'note.added', ref);
  });
}

export const listResponses = (db: Db, caseId: number) =>
  all<Response>(db, 'SELECT * FROM responses WHERE case_id = ? ORDER BY id', caseId);

export function recordResponse(
  d: Desk,
  ref: string,
  input: { subject?: string; body?: string; sentOn?: string },
): void {
  const subject = text(input.subject, 'Subject', 200);
  const body = text(input.body, 'Message', 20_000);
  const sentOn = pastDate(d, input.sentOn, 'Date sent');
  const blank = /\{\{\w+\}\}/.exec(body + subject);
  if (blank) throw new UserError(`The message still contains ${blank[0]}. Replace it first.`);
  tx(d.db, () => {
    const c = openCase(d, ref);
    if (sentOn < c.received_on) {
      throw new UserError('The message cannot have been sent before the request was received.');
    }
    run(
      d.db,
      'INSERT INTO responses (case_id, author, at, sent_on, subject, body) VALUES (?, ?, ?, ?, ?, ?)',
      c.id,
      d.actor,
      d.now.toISOString(),
      sentOn,
      subject,
      body,
    );
    log(d, 'response.recorded', ref, { sent_on: sentOn });
  });
}

export interface System {
  id: number;
  name: string;
  owner: string;
  instructions: string;
  active: number;
}

export const listSystems = (db: Db) =>
  all<System>(db, 'SELECT * FROM systems ORDER BY active DESC, name COLLATE NOCASE');

export function saveSystem(
  d: Desk,
  id: number | null,
  input: { name?: string; owner?: string; instructions?: string; active?: string },
): void {
  const name = text(input.name, 'System name', 100);
  const owner = text(input.owner, 'Contact person or team', 100);
  const instructions = text(input.instructions, 'Instructions', 1000);
  const active = id === null || input.active === '1' ? 1 : 0;
  tx(d.db, () => {
    if (one(d.db, 'SELECT 1 FROM systems WHERE name = ? AND id IS NOT ?', name, id)) {
      throw new UserError(`There is already a system named “${name}”. Edit that one.`);
    }
    if (id === null) {
      run(
        d.db,
        'INSERT INTO systems (name, owner, instructions) VALUES (?, ?, ?)',
        name,
        owner,
        instructions,
      );
    } else {
      const { changes } = run(
        d.db,
        'UPDATE systems SET name = ?, owner = ?, instructions = ?, active = ? WHERE id = ?',
        name,
        owner,
        instructions,
        active,
        id,
      );
      if (!changes) throw new UserError('That system does not exist.', 404);
    }
    log(d, id === null ? 'system.added' : 'system.updated', null, {
      system: name,
      active: active === 1,
    });
  });
}

export interface Template {
  id: number;
  name: string;
  subject: string;
  body: string;
}

export const listTemplates = (db: Db) =>
  all<Template>(db, 'SELECT * FROM templates ORDER BY name COLLATE NOCASE');

export function saveTemplate(
  d: Desk,
  id: number | null,
  input: { name?: string; subject?: string; body?: string },
): void {
  const name = text(input.name, 'Template name', 100);
  const subject = text(input.subject, 'Subject', 200);
  const body = text(input.body, 'Text', 10_000);
  const unknown = [...`${subject}\n${body}`.matchAll(/\{\{(\w+)\}\}/g)].find(
    ([, key]) => !(PLACEHOLDERS as readonly string[]).includes(key!),
  );
  if (unknown) {
    throw new UserError(`${unknown[0]} is not a placeholder. Use one of those listed on the page.`);
  }
  tx(d.db, () => {
    if (one(d.db, 'SELECT 1 FROM templates WHERE name = ? AND id IS NOT ?', name, id)) {
      throw new UserError(`There is already a template named “${name}”. Edit that one.`);
    }
    if (id === null) {
      run(
        d.db,
        'INSERT INTO templates (name, subject, body) VALUES (?, ?, ?)',
        name,
        subject,
        body,
      );
    } else {
      const { changes } = run(
        d.db,
        'UPDATE templates SET name = ?, subject = ?, body = ? WHERE id = ?',
        name,
        subject,
        body,
        id,
      );
      if (!changes) throw new UserError('That template does not exist.', 404);
    }
    log(d, id === null ? 'template.added' : 'template.updated', null, { template: name });
  });
}

export const PLACEHOLDERS = [
  'name',
  'ref',
  'type',
  'received',
  'due',
  'first_due',
  'extended_due',
  'organisation',
] as const;

/** One pass, so a requester called “{{due}}” is printed as typed and not expanded. */
export function fillTemplate(db: Db, c: Case, source: string): string {
  const values: Record<(typeof PLACEHOLDERS)[number], string> = {
    name: c.requester ?? '',
    ref: c.ref,
    type: TYPES[c.type].replace(/\bmy\b/g, 'your').toLowerCase(),
    received: humanDate(c.received_on),
    due: humanDate(dueOn(c)),
    first_due: humanDate(c.first_due_on),
    extended_due: humanDate(c.extended_due_on),
    organisation: loadSettings(db).organisation,
  };
  return source.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? values[key as keyof typeof values] : match,
  );
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
export const humanDate = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export type Purgeable = Pick<Case, 'id' | 'ref' | 'closed_on'>;

export function purgeable(d: Desk): Purgeable[] {
  const { retentionMonths } = loadSettings(d.db);
  // Counted forward from each closing date: 31 Jan + 1 month is 28 Feb, so subtracting would differ.
  return all<Purgeable & { closed_on: string }>(
    d.db,
    'SELECT id, ref, closed_on FROM cases WHERE closed_on IS NOT NULL AND purged_on IS NULL ORDER BY closed_on, id',
  ).filter((c) => addMonths(c.closed_on, retentionMonths) <= today(d));
}

/** Erases who asked and everything typed about them. Keeps what was asked, when, and the result. */
export function purge(d: Desk): string[] {
  return tx(d.db, () => {
    const due = purgeable(d);
    for (const c of due) {
      for (const table of ['tasks', 'notes', 'responses']) {
        run(d.db, `DELETE FROM ${table} WHERE case_id = ?`, c.id);
      }
      run(
        d.db,
        `UPDATE cases SET purged_on = ?, requester = NULL, contact = NULL, details = NULL,
           extension_reason = NULL, closing_note = NULL, assignee_id = NULL WHERE id = ?`,
        today(d),
        c.id,
      );
      log(d, 'case.purged', c.ref, { closed_on: c.closed_on });
    }
    return due.map((c) => c.ref);
  });
}
