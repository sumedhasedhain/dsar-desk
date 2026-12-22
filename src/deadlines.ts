/**
 * Statutory deadline rules. Pure functions over ISO dates (YYYY-MM-DD).
 * Every rule is quoted with its source in docs/deadline-rules.md.
 */
export type Regulation = 'gdpr' | 'ccpa';

export interface Rules {
  /** Further months an extension adds. GDPR Art. 12(3) allows at most two. */
  gdprExtensionMonths: number;
  /** Regulation 1182/71 Art. 3(4): a period ending on a day off runs to the next working day. */
  gdprRoll: boolean;
  /** Calendar days to respond. Civ. Code 1798.130(a)(2)(A) allows at most 45. */
  ccpaDays: number;
  /** Further calendar days an extension adds. At most 45. */
  ccpaExtensionDays: number;
  /** Business days to confirm receipt. 11 CCR 7021(a) allows at most 10. */
  ccpaAckDays: number;
  /** Civ. Code 7 and 9 exclude Sundays and holidays, not Saturdays, from business days. */
  ccpaSaturdays: boolean;
  /** Public holidays for GDPR deadlines. */
  holidays: ReadonlySet<string>;
  /** Holidays for the CCPA. Apart, or a holiday of one law would lengthen a limit of the other. */
  ccpaHolidays: ReadonlySet<string>;
}

export const DEFAULT_RULES: Rules = {
  gdprExtensionMonths: 2,
  gdprRoll: true,
  ccpaDays: 45,
  ccpaExtensionDays: 45,
  ccpaAckDays: 10,
  ccpaSaturdays: true,
  holidays: new Set(),
  ccpaHolidays: new Set(),
};

export interface Deadlines {
  due: string;
  extendedDue: string;
  ackDue: string | null;
}

const DAY = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = toMs(value);
  return !Number.isNaN(ms) && toIso(ms) === value;
}

export const addDays = (iso: string, days: number) => toIso(toMs(iso) + days * DAY);

export const daysBetween = (from: string, to: string) => Math.round((toMs(to) - toMs(from)) / DAY);

/** Same date `months` later, or the last day of that month if the date does not exist in it. */
export function addMonths(iso: string, months: number): string {
  const d = new Date(toMs(iso));
  const target = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), target + 1, 0)).getUTCDate();
  return toIso(Date.UTC(d.getUTCFullYear(), target, Math.min(d.getUTCDate(), lastDay)));
}

export function isWorkingDay(
  iso: string,
  holidays: ReadonlySet<string>,
  saturdays = false,
): boolean {
  const weekday = new Date(toMs(iso)).getUTCDay();
  return weekday !== 0 && (saturdays || weekday !== 6) && !holidays.has(iso);
}

function rollForward(iso: string, holidays: ReadonlySet<string>): string {
  let day = iso;
  while (!isWorkingDay(day, holidays)) day = addDays(day, 1);
  return day;
}

export function addWorkingDays(
  iso: string,
  count: number,
  holidays: ReadonlySet<string>,
  saturdays = false,
): string {
  let day = iso;
  for (let left = count; left > 0;) {
    day = addDays(day, 1);
    if (isWorkingDay(day, holidays, saturdays)) left--;
  }
  return day;
}

/**
 * Both limits count from the day of receipt. The extended date is never built on top of the
 * first one: a weekend or short month in the first period must not leak into the second.
 */
export function deadlines(regulation: Regulation, receivedOn: string, rules: Rules): Deadlines {
  if (regulation === 'gdpr') {
    const end = (months: number) => {
      const day = addMonths(receivedOn, months);
      return rules.gdprRoll ? rollForward(day, rules.holidays) : day;
    };
    return { due: end(1), extendedDue: end(1 + rules.gdprExtensionMonths), ackDue: null };
  }
  return {
    due: addDays(receivedOn, rules.ccpaDays),
    extendedDue: addDays(receivedOn, rules.ccpaDays + rules.ccpaExtensionDays),
    ackDue: addWorkingDays(receivedOn, rules.ccpaAckDays, rules.ccpaHolidays, rules.ccpaSaturdays),
  };
}

/** Today's date on the wall calendar of the organisation, not of the server. */
export function dateIn(timeZone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
