import { UserError } from './db.ts';

/** Everything that some program shows as a line break, not only \n. */
const BREAKS = /[\n\r\v\f\u0085\u2028\u2029]+/g;

/** Checks typed text. The length comes first, so that no pattern ever runs on a huge value. */
export function text(value: string | undefined, label: string, max: number, required = true) {
  const raw = value ?? '';
  const tooLong = () => new UserError(`${label} is too long: use at most ${max} characters.`);
  // A browser sends each line break as two characters.
  if (raw.length > 2 * max) throw tooLong();
  const clean = raw.replace(/\r\n?/g, '\n').trim();
  if (clean.length > max) throw tooLong();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(clean)) {
    throw new UserError(`${label} contains characters that cannot be stored. Type it again.`);
  }
  if (required && !clean) throw new UserError(`${label} is empty. Fill it in.`);
  return clean;
}

/** For single-line fields: a line break would let someone forge lines in an export. */
export function line(value: string | undefined, label: string, max: number, required = true) {
  const clean = text(value, label, max, required);
  if (clean !== oneLine(clean)) throw new UserError(`${label} must fit on one line.`);
  return clean;
}

/** For output made of lines: whatever is stored, it stays on its own line. */
export const oneLine = (value: string) => value.replace(BREAKS, ' ');
