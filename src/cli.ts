import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createApp } from './app.ts';
import { verify } from './audit.ts';
import { hasUsers } from './auth.ts';
import { finishPurge, purge, purgeable } from './cases.ts';
import { openDb, UserError, type Db } from './db.ts';
import { seedDemo } from './demo.ts';

const HELP = `dsar-desk: a desk for data-access and deletion requests

  npm start                          serve the desk
  npm run demo                       serve invented cases from data/demo.db (made anew each time)
  npm run verify                     check the audit log; exit code 1 if it was altered
  npm run verify -- --anchor HEAD    also check that it still contains a head you noted earlier
  npm run purge                      erase personal data of closed cases past their retention
  npm run purge -- --dry-run         only list those cases

Settings come from environment variables, described in .env.example.`;

const env = process.env;
const file = env.DSAR_DB || 'data/dsar-desk.db';

function existing(): string {
  if (!existsSync(file)) {
    throw new UserError(`There is no database at ${file}. Set DSAR_DB or run npm start first.`);
  }
  return file;
}

function serve(db: Db): void {
  const host = env.HOST || '127.0.0.1';
  const port = Number(env.PORT || 4105);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new UserError(`PORT must be a number from 1 to 65535, not “${env.PORT}”.`);
  }
  const setupCode = env.DSAR_SETUP_CODE || randomBytes(9).toString('base64url');
  const { server } = createApp({
    db,
    setupCode,
    secure: env.DSAR_HTTPS === '1',
    trustProxy: env.DSAR_TRUST_PROXY === '1',
  });
  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `Port ${port} is already in use. Choose another one with PORT.`
        : error.message,
    );
    process.exit(1);
  });
  server.listen(port, host, () => {
    const shown = host.includes(':') ? `[${host}]` : host;
    console.log(`dsar-desk is running at http://${shown}:${port}`);
    if (!hasUsers(db)) {
      console.log(`Open http://${shown}:${port}/setup and enter this setup code: ${setupCode}`);
    }
  });
  const stop = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { anchor: { type: 'string' }, 'dry-run': { type: 'boolean' } },
  });
  // The database and its journal hold personal data: readable by this account only (not on Windows).
  process.umask(0o077);
  switch (positionals[0]) {
    case 'serve': {
      mkdirSync(dirname(file), { recursive: true });
      const db = openDb(file);
      finishPurge(db);
      return serve(db);
    }
    case 'demo': {
      const path = 'data/demo.db';
      mkdirSync('data', { recursive: true });
      rmSync(path, { force: true });
      const db = openDb(path);
      const password = await seedDemo(db, new Date());
      console.log(`Demo with invented data. Sign in at /login as morgan (admin), ash (handler)`);
      console.log(`or robin (viewer). Password for this run: ${password}`);
      return serve(db);
    }
    case 'verify': {
      if (values.anchor !== undefined && !/^\d+:[0-9a-f]{64}$/.test(values.anchor)) {
        throw new UserError(
          '--anchor takes a head as printed by verify: a number, a colon, a hash.',
        );
      }
      const result = verify(new DatabaseSync(existing(), { readOnly: true }), values.anchor);
      console.log(result.ok ? 'OK' : `BROKEN: ${result.problem}`);
      console.log(`${result.entries} entries checked`);
      console.log(`head ${result.head}`);
      process.exitCode = result.ok ? 0 : 1;
      return;
    }
    case 'purge': {
      const desk = { db: openDb(existing()), now: new Date(), actor: 'command line' };
      const dry = values['dry-run'] ?? false;
      const refs = dry ? purgeable(desk).map((c) => c.ref) : purge(desk);
      for (const ref of refs) console.log(ref);
      console.log(`${refs.length} ${dry ? 'would be purged' : 'purged'}`);
      return;
    }
    default:
      console.log(HELP);
      process.exitCode = positionals.length || Object.keys(values).length ? 2 : 0;
  }
}

try {
  await main();
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  if (!(error instanceof UserError) && !code.startsWith('ERR_')) throw error;
  console.error((error as Error).message);
  process.exitCode = 2;
}
