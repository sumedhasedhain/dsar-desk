import type { Server } from 'node:http';
import { createApp } from '../src/app.ts';
import { openDb, type Db } from '../src/db.ts';

export const SETUP_CODE = 'e2e-setup-code';
export const PASSWORD = 'e2e only password';

/** The real program on a database in memory, on the port reserved for tests. */
export async function serve(db: Db = openDb(':memory:')): Promise<{ db: Db; stop: () => void }> {
  const server: Server = createApp({ db, setupCode: SETUP_CODE }).server;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(4205, '127.0.0.1', resolve);
  });
  return {
    db,
    stop: () => {
      server.close();
      server.closeAllConnections();
      db.close();
    },
  };
}
