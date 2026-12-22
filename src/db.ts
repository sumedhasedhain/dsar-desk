import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type Db = DatabaseSync;

/** Applied in order; the index + 1 of the last one is stored in PRAGMA user_version. */
const MIGRATIONS = ['001-initial.sql', '002-message-kinds.sql'];

/** A mistake the person at the keyboard can correct. The message is shown to them. */
export class UserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function openDb(path: string): Db {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
  // One file and no lasting side files, also if another tool had switched the database to WAL.
  // VACUUM works in a temporary database, which is kept in memory instead of a temporary file.
  // secure_delete overwrites deleted rows at once. The purge needs VACUUM as well: see there.
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA temp_store = MEMORY; PRAGMA secure_delete = ON');
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  tx(db, () => {
    const { user_version: version } = one<{ user_version: number }>(db, 'PRAGMA user_version')!;
    if (version > MIGRATIONS.length) {
      throw new UserError(
        `This database is at schema version ${version}, newer than this program understands ` +
          `(${MIGRATIONS.length}). Upgrade dsar-desk or restore an older copy of the file.`,
      );
    }
    for (const name of MIGRATIONS.slice(version)) {
      db.exec(readFileSync(new URL(`./migrations/${name}`, import.meta.url), 'utf8'));
    }
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

/** Runs `fn` atomically: a change and its audit entry are stored together or not at all. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export const one = <T>(db: Db, sql: string, ...args: SQLInputValue[]) =>
  db.prepare(sql).get(...args) as T | undefined;

export const all = <T>(db: Db, sql: string, ...args: SQLInputValue[]) =>
  db.prepare(sql).all(...args) as T[];

export const run = (db: Db, sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
