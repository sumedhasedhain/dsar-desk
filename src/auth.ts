import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { isIPv6 } from 'node:net';
import { promisify } from 'node:util';
import { append } from './audit.ts';
import { all, one, run, tx, UserError, type Db } from './db.ts';

export const ROLES = ['admin', 'handler', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export interface User {
  id: number;
  name: string;
  role: Role;
  active: number;
}

export interface Session extends User {
  csrf: string;
}

const scrypt = promisify<string, Buffer, number, ScryptOptions, Buffer>(scryptCallback);
const COST = { r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
/** OWASP Password Storage Cheat Sheet: scrypt with N = 2^17, r = 8, p = 1. */
export const SCRYPT_N = 2 ** 17;

const MINUTE = 60_000;
export const SESSION_IDLE_MS = 60 * MINUTE;
export const SESSION_MAX_MS = 12 * 60 * MINUTE;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Compares digests, so neither the content nor the length of `expected` shows in the timing. */
export const sameSecret = (given: string, expected: string) =>
  timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(expected)));

export async function hashPassword(password: string, N = SCRYPT_N): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { N, ...COST });
  return `scrypt$${N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [, n, salt, key] = stored.split('$');
  const expected = Buffer.from(key!, 'base64');
  const actual = await scrypt(password, Buffer.from(salt!, 'base64'), expected.length, {
    N: Number(n),
    ...COST,
  });
  return timingSafeEqual(actual, expected);
}

export function requireStrongPassword(password: string): void {
  if (password.length < 12 || password.length > 200) {
    throw new UserError('Choose a password of 12 to 200 characters.');
  }
}

let decoy: Promise<string> | undefined;

/** Does the same hashing work whether or not the name exists. */
export async function login(
  db: Db,
  now: Date,
  name: string,
  password: string,
  scryptN: number,
): Promise<string | null> {
  const user = one<User & { password_hash: string }>(
    db,
    'SELECT * FROM users WHERE name = ?',
    name,
  );
  const fallback = await (decoy ??= hashPassword(randomBytes(16).toString('hex'), scryptN));
  const matches = await checkPassword(password, user?.password_hash ?? fallback);
  if (!user || !matches || user.active !== 1) {
    // The typed name is not logged: people type passwords into the wrong field.
    tx(db, () => append(db, now, user?.name ?? 'unknown', 'login.failed'));
    return null;
  }
  const token = randomBytes(32).toString('base64url');
  tx(db, () => {
    run(db, 'DELETE FROM sessions WHERE created_ms < ?', now.getTime() - SESSION_MAX_MS);
    run(
      db,
      'INSERT INTO sessions (token_hash, user_id, csrf, created_ms, seen_ms) VALUES (?, ?, ?, ?, ?)',
      sha256(token),
      user.id,
      randomBytes(32).toString('base64url'),
      now.getTime(),
      now.getTime(),
    );
    append(db, now, user.name, 'login.succeeded');
  });
  return token;
}

/** Reads role and active flag from the database each time, so a revoked right ends at once. */
export function findSession(db: Db, now: Date, token: string): Session | null {
  const ms = now.getTime();
  const session = one<Session & { seen_ms: number }>(
    db,
    `SELECT u.id, u.name, u.role, u.active, s.csrf, s.seen_ms
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND u.active = 1 AND s.created_ms > ? AND s.seen_ms > ?`,
    sha256(token),
    ms - SESSION_MAX_MS,
    ms - SESSION_IDLE_MS,
  );
  if (!session) return null;
  if (ms - session.seen_ms > MINUTE) {
    run(db, 'UPDATE sessions SET seen_ms = ? WHERE token_hash = ?', ms, sha256(token));
  }
  return session;
}

export const endSession = (db: Db, token: string) =>
  run(db, 'DELETE FROM sessions WHERE token_hash = ?', sha256(token));

export const listUsers = (db: Db) =>
  all<User>(db, 'SELECT id, name, role, active FROM users ORDER BY name');

export const hasUsers = (db: Db) => one(db, 'SELECT 1 FROM users LIMIT 1') !== undefined;

export function requireUserName(name: string): void {
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/i.test(name)) {
    throw new UserError(
      'A user name has 2 to 40 letters, digits, dots, dashes or underscores, and starts with a letter or digit.',
    );
  }
}

function requireRole(role: string): asserts role is Role {
  if (!(ROLES as readonly string[]).includes(role)) throw new UserError('Choose a role.');
}

export interface NewUser {
  name: string;
  role: string;
  password: string;
}

export async function createUser(
  db: Db,
  now: Date,
  actor: string,
  input: NewUser,
  options: { scryptN?: number; first?: boolean } = {},
): Promise<void> {
  const { name, role, password } = input;
  requireUserName(name);
  requireRole(role);
  requireStrongPassword(password);
  const hash = await hashPassword(password, options.scryptN);
  tx(db, () => {
    // Checked in the transaction: two people racing through first-run setup make one admin.
    if (options.first && hasUsers(db))
      throw new UserError('Setup has already been completed.', 403);
    if (one(db, 'SELECT 1 FROM users WHERE name = ?', name)) {
      throw new UserError(`There is already a user named ${name}. Choose another name.`);
    }
    run(db, 'INSERT INTO users (name, role, password_hash) VALUES (?, ?, ?)', name, role, hash);
    append(db, now, actor, 'user.created', null, { user: name, role });
  });
}

export function updateUser(
  db: Db,
  now: Date,
  actor: string,
  id: number,
  role: string,
  active: boolean,
): void {
  requireRole(role);
  tx(db, () => {
    const user = one<User>(db, 'SELECT id, name, role, active FROM users WHERE id = ?', id);
    if (!user) throw new UserError('That user does not exist.', 404);
    run(db, 'UPDATE users SET role = ?, active = ? WHERE id = ?', role, active ? 1 : 0, id);
    if (!one(db, "SELECT 1 FROM users WHERE role = 'admin' AND active = 1")) {
      throw new UserError('This is the last active admin. Make someone else an admin first.');
    }
    run(db, 'DELETE FROM sessions WHERE user_id = ?', id);
    append(db, now, actor, 'user.updated', null, { user: user.name, role, active });
  });
}

/** Ends every session of that user, including the one that made the change. */
export async function setPassword(
  db: Db,
  now: Date,
  actor: string,
  id: number,
  password: string,
  scryptN?: number,
): Promise<void> {
  requireStrongPassword(password);
  const hash = await hashPassword(password, scryptN);
  tx(db, () => {
    const user = one<User>(db, 'SELECT id, name, role, active FROM users WHERE id = ?', id);
    if (!user) throw new UserError('That user does not exist.', 404);
    run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', hash, id);
    run(db, 'DELETE FROM sessions WHERE user_id = ?', id);
    append(db, now, actor, 'user.password_changed', null, { user: user.name });
  });
}

/** The /64 of an IPv6 address, because one subscriber usually controls all of it. */
export function clientKey(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  const groups = ip.includes('::') ? [...left, ...zeros, ...right] : left;
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':');
}

/**
 * Fixed-window counter per client.
 * ponytail: in memory, so a restart clears it; move to the database if there is ever a second process.
 */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; until: number }>();
  readonly #max: number;
  readonly #windowMs: number;

  constructor(max: number, windowMs: number) {
    this.#max = max;
    this.#windowMs = windowMs;
  }

  /** Counts one attempt. Returns the seconds to wait, or 0 if the attempt is allowed. */
  take(key: string, now: Date): number {
    const ms = now.getTime();
    const hit = this.#hits.get(key);
    if (hit && hit.until > ms) {
      hit.count++;
      return hit.count > this.#max ? Math.ceil((hit.until - ms) / 1000) : 0;
    }
    this.#hits.delete(key);
    if (this.#hits.size >= 10_000) this.#hits.delete(this.#hits.keys().next().value!);
    this.#hits.set(key, { count: 1, until: ms + this.#windowMs });
    return 0;
  }
}
