import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { append, GENESIS, hashRow, verify, type AuditRow } from '../src/audit.ts';
import { all, openDb, run, tx, type Db } from '../src/db.ts';

function logOf(count: number): Db {
  const db = openDb(':memory:');
  for (let i = 1; i <= count; i++) {
    tx(db, () =>
      append(db, new Date(Date.UTC(2026, 0, i)), 'ash', 'note.added', 'DR-2026-AAAAAA', { i }),
    );
  }
  return db;
}

/** What someone with write access to the file can do: the triggers do not stop them. */
const unlock = (db: Db) => db.exec('DROP TRIGGER audit_no_update; DROP TRIGGER audit_no_delete');

test('the hash of an entry is SHA-256 over the documented JSON array', () => {
  const row = {
    seq: 1,
    at: 'a',
    actor: 'b',
    action: 'c',
    case_ref: null,
    detail: '{}',
    prev_hash: GENESIS,
  };
  const expected = createHash('sha256')
    .update(`[1,"a","b","c",null,"{}","${GENESIS}"]`)
    .digest('hex');
  assert.equal(hashRow(row), expected);
});

test('an untouched log verifies, also when it is empty', () => {
  assert.deepEqual(verify(logOf(0)), { ok: true, entries: 0, head: `0:${GENESIS}`, problem: null });
  const result = verify(logOf(5));
  assert.ok(result.ok);
  assert.equal(result.entries, 5);
});

test('changing any one column of any one entry is detected', () => {
  const changes = [
    "at = 'x'",
    "actor = 'x'",
    "action = 'x'",
    'case_ref = NULL',
    "detail = '{}'",
    "hash = 'x'",
    "prev_hash = 'x'",
    'seq = 99',
  ];
  for (const change of changes) {
    for (const seq of [1, 3, 5]) {
      const db = logOf(5);
      unlock(db);
      run(db, `UPDATE audit SET ${change} WHERE seq = ?`, seq);
      assert.equal(verify(db).ok, false, `${change} at ${seq}`);
    }
  }
});

test('a removed entry is detected at the start, in the middle and at the end', () => {
  for (const seq of [1, 3, 5]) {
    const db = logOf(5);
    unlock(db);
    run(db, 'DELETE FROM audit WHERE seq = ?', seq);
    assert.equal(verify(db).ok, false, String(seq));
    // And it stays visible after the program goes on writing.
    tx(db, () => append(db, new Date(), 'ash', 'note.added'));
    assert.equal(verify(db).ok, false, `${seq}, then appended`);
  }
});

test('two swapped entries are detected', () => {
  const db = logOf(3);
  unlock(db);
  db.exec(
    'UPDATE audit SET seq = 9 WHERE seq = 2; UPDATE audit SET seq = 2 WHERE seq = 3; UPDATE audit SET seq = 3 WHERE seq = 9',
  );
  assert.equal(verify(db).ok, false);
});

test('a log rebuilt from scratch passes alone but not against a head noted earlier', () => {
  const db = logOf(4);
  const noted = verify(db).head;
  tx(db, () => append(db, new Date(), 'ash', 'note.added'));
  assert.ok(verify(db, noted).ok, 'the head stays in the chain when the log grows');

  unlock(db);
  let prev = GENESIS;
  for (const row of all<AuditRow>(db, 'SELECT * FROM audit ORDER BY seq')) {
    const forged = { ...row, actor: 'someone else', prev_hash: prev };
    prev = hashRow(forged);
    run(
      db,
      'UPDATE audit SET actor = ?, prev_hash = ?, hash = ? WHERE seq = ?',
      forged.actor,
      forged.prev_hash,
      prev,
      row.seq,
    );
  }
  assert.ok(verify(db).ok);
  assert.match(verify(db, noted).problem!, /noted head/);
});

test('the program cannot change or delete entries, or write one outside a transaction', () => {
  const db = logOf(1);
  assert.throws(() => run(db, "UPDATE audit SET actor = 'x'"), /append-only/);
  assert.throws(() => run(db, 'DELETE FROM audit'), /append-only/);
  assert.throws(() => append(db, new Date(), 'ash', 'note.added'), /transaction/);
});
