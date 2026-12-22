import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as cases from '../src/cases.ts';
import { openDb } from '../src/db.ts';

const dir = mkdtempSync(join(tmpdir(), 'dsar-cli-'));
after(() => rmSync(dir, { recursive: true }));
const file = join(dir, 'desk.db');

function cli(args: string[], db = file) {
  const script = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', script, ...args],
    { env: { ...process.env, DSAR_DB: db }, encoding: 'utf8' },
  );
  return { status, stdout, stderr };
}

test('verify and purge on the command line, with their exit codes', () => {
  const db = openDb(file);
  const desk = { db, now: new Date('2020-01-10T12:00:00Z'), actor: 'ash' };
  const { ref } = cases.createCase(desk, 'staff', {
    regulation: 'gdpr',
    type: 'access',
    requester: 'Zebulon Quist',
    contact: 'z@example.org',
    receivedOn: '2020-01-10',
  });
  cases.closeCase(desk, ref, 'withdrawn');
  db.close();

  const first = cli(['verify']);
  assert.equal(first.status, 0, first.stderr);
  const head = /^head (.+)$/m.exec(first.stdout)![1]!;

  assert.match(cli(['purge', '--dry-run']).stdout, new RegExp(`${ref}\\s+1 would be purged`));
  assert.match(cli(['purge']).stdout, /1 purged/);
  assert.match(cli(['purge']).stdout, /0 purged/);
  assert.equal(cli(['verify', '--anchor', head]).status, 0);
  assert.equal(cli(['verify', '--anchor', `1:${'0'.repeat(64)}`]).status, 1);

  const again = openDb(file);
  again.exec("DROP TRIGGER audit_no_update; UPDATE audit SET actor = 'robin' WHERE seq = 2");
  again.close();
  const broken = cli(['verify']);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /BROKEN: Entry 2 was changed/);
});

test('wrong use is explained and exits with 2', () => {
  assert.match(cli(['verify', '--anchor', 'abc']).stderr, /--anchor takes a head/);
  assert.match(cli(['verify'], join(dir, 'none.db')).stderr, /There is no database/);
  assert.match(cli(['verify', '--nope']).stderr, /nope/);
  assert.equal(cli(['dance']).status, 2);
  assert.equal(cli(['verify'], fileURLToPath(import.meta.url)).status, 2);
});
