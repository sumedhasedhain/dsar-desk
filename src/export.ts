import { append, entriesFor, verify } from './audit.ts';
import {
  dueOn,
  getCase,
  IDENTITY,
  KINDS,
  listNotes,
  listResponses,
  listTasks,
  OUTCOMES,
  REGULATIONS,
  STATES,
  TASK_STATUS,
  TYPES,
  type Desk,
} from './cases.ts';
import { tx } from './db.ts';
import { oneLine } from './text.ts';
import { zip } from './zip.ts';

/** The case file: everything recorded, for a regulator or for the archive. Not for the requester. */
export function collect(d: Desk, ref: string, format: 'json' | 'zip') {
  return tx(d.db, () => {
    const c = getCase(d.db, ref);
    append(d.db, d.now, d.actor, 'case.exported', ref, { format });
    const chain = verify(d.db);
    const internal = ['id', 'case_id', 'system_id', 'assignee_id', 'reopened_after'];
    const plain = <T extends object>(rows: T[]) =>
      rows.map((row) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => !internal.includes(key))),
      );
    return {
      format: 'dsar-desk case export 1', // Raise the number when a field changes its meaning.,
      exported_at: d.now.toISOString(),
      exported_by: d.actor,
      case: { ...plain([c])[0], extended: c.extended === 1, due_on: dueOn(c) },
      tasks: plain(listTasks(d.db, c.id)),
      notes: plain(listNotes(d.db, c.id)),
      responses: plain(listResponses(d.db, c.id)),
      audit: entriesFor(d.db, ref),
      audit_head: chain.head,
      // A broken chain does not block the export: the file says so instead.
      audit_problem: chain.problem,
    };
  });
}

type CaseExport = ReturnType<typeof collect>;

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const exportJson = (d: Desk, ref: string) => json(collect(d, ref, 'json'));

export function exportZip(d: Desk, ref: string): Buffer {
  const data = collect(d, ref, 'zip');
  return zip(
    [
      { name: `${ref}/summary.txt`, data: summary(d, data, ref) },
      { name: `${ref}/case.json`, data: json(data) },
    ],
    d.now,
  );
}

function summary(d: Desk, data: CaseExport, ref: string): string {
  const c = getCase(d.db, ref);
  const lines = [
    `Case ${c.ref}`,
    '',
    `Law:            ${REGULATIONS[c.regulation]}`,
    `Request:        ${TYPES[c.type]}`,
    `Requester:      ${c.requester ?? '(purged)'}`,
    `Contact:        ${c.contact ?? '(purged)'}`,
    `Received:       ${c.received_on}`,
    `Due:            ${dueOn(c)}${c.extended ? ` (extended from ${c.first_due_on})` : ''}`,
    `Identity:       ${c.identity ? IDENTITY[c.identity] : 'Not confirmed'}`,
    `State:          ${STATES[c.state]}`,
    `Answer sent:    ${c.answered_on ?? 'None recorded'}`,
    `Outcome:        ${c.outcome ? `${OUTCOMES[c.outcome]}, ${c.closed_on}` : '-'}`,
    '',
    'Systems checked',
    ...listTasks(d.db, c.id).map(
      (t) => `- ${t.system_name}: ${TASK_STATUS[t.status]}${t.note ? ` (${t.note})` : ''}`,
    ),
    '',
    'Messages sent',
    ...listResponses(d.db, c.id).map((r) => `- ${r.sent_on}: ${r.subject} [${KINDS[r.kind]}]`),
    '',
    'Audit log of this case',
    ...data.audit.map((a) => `${a.seq} ${a.at} ${a.actor} ${a.action} ${a.detail}`),
    '',
    data.audit_problem
      ? `THE AUDIT LOG FAILED VERIFICATION: ${data.audit_problem}`
      : 'Audit log verified.',
    `Audit head at export: ${data.audit_head}`,
    'Check it later with: npm run verify -- --anchor <audit head>',
    '',
  ];
  // Names, contacts, notes and subjects were typed by people. None may start a line of its own.
  return lines.map(oneLine).join('\n');
}
