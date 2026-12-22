import { createHash } from 'node:crypto';
import { all, one, run, type Db } from './db.ts';

export interface AuditRow {
  seq: number;
  at: string;
  actor: string;
  action: string;
  case_ref: string | null;
  detail: string;
  prev_hash: string;
  hash: string;
}

/** Only codes, dates and names of systems or staff. Never requester data: this log is not purged. */
export type AuditDetail = Record<string, string | number | boolean | null | string[]>;

export const GENESIS = '0'.repeat(64);

export const hashRow = (row: Omit<AuditRow, 'hash'>) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        row.seq,
        row.at,
        row.actor,
        row.action,
        row.case_ref,
        row.detail,
        row.prev_hash,
      ]),
    )
    .digest('hex');

/** Call inside the transaction that makes the change being recorded. */
export function append(
  db: Db,
  at: Date,
  actor: string,
  action: string,
  caseRef: string | null = null,
  detail: AuditDetail = {},
): void {
  if (!db.isTransaction) throw new Error('audit entries must be written inside a transaction');
  const last = one<{ seq: number; hash: string }>(
    db,
    'SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1',
  );
  const row = {
    // Continues from the counter, so an entry added after a truncation leaves a visible gap.
    seq: highestSeq(db) + 1,
    at: at.toISOString(),
    actor,
    action,
    case_ref: caseRef,
    detail: JSON.stringify(detail),
    prev_hash: last?.hash ?? GENESIS,
  };
  run(
    db,
    'INSERT INTO audit (seq, at, actor, action, case_ref, detail, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    row.seq,
    row.at,
    row.actor,
    row.action,
    row.case_ref,
    row.detail,
    row.prev_hash,
    hashRow(row),
  );
}

const highestSeq = (db: Db) =>
  one<{ seq: number }>(db, "SELECT seq FROM sqlite_sequence WHERE name = 'audit'")?.seq ?? 0;

export interface Verification {
  ok: boolean;
  entries: number;
  /** `seq:hash` of the newest entry. Kept elsewhere, it proves later that nothing was rewritten. */
  head: string;
  problem: string | null;
}

/** `anchor` is a head noted earlier. The chain must still contain it. */
export function verify(db: Db, anchor?: string): Verification {
  let entries = 0;
  let head = `0:${GENESIS}`;
  let prev = GENESIS;
  let anchorSeen = anchor === undefined || anchor === head;
  const fail = (problem: string) => ({ ok: false, entries, head, problem });

  const rows = db.prepare('SELECT * FROM audit ORDER BY seq').iterate();
  for (const row of rows as Iterable<unknown> as Iterable<AuditRow>) {
    if (row.seq !== entries + 1) {
      return fail(`Entry ${entries + 1} is missing: the next one found is ${row.seq}.`);
    }
    if (row.prev_hash !== prev) return fail(`Entry ${row.seq} does not follow the one before it.`);
    if (hashRow(row) !== row.hash)
      return fail(`Entry ${row.seq} was changed after it was written.`);
    entries++;
    prev = row.hash;
    head = `${row.seq}:${row.hash}`;
    if (head === anchor) anchorSeen = true;
  }
  if (highestSeq(db) !== entries) {
    return fail(`Entries after ${entries} were removed: ${highestSeq(db)} had been written.`);
  }
  if (!anchorSeen) return fail('The chain is consistent but does not contain the noted head.');
  return { ok: true, entries, head, problem: null };
}

export const entriesFor = (db: Db, ref: string) =>
  all<AuditRow>(db, 'SELECT * FROM audit WHERE case_ref = ? ORDER BY seq', ref);
