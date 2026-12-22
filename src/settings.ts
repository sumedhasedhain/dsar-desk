import { append } from './audit.ts';
import { all, run, tx, UserError, type Db } from './db.ts';
import { line } from './text.ts';
import { dateIn, DEFAULT_RULES, isIsoDate, type Rules } from './deadlines.ts';

export interface Settings {
  organisation: string;
  timeZone: string;
  retentionMonths: number;
  rules: Rules;
}

export const DEFAULTS: Settings = {
  organisation: 'Our organisation',
  timeZone: 'UTC',
  retentionMonths: 24,
  rules: DEFAULT_RULES,
};

/** Form fields that hold whole numbers. Statutory limits can be made stricter, never longer. */
export const NUMBER_FIELDS = [
  { key: 'gdprExtensionMonths', label: 'GDPR extension, in months', min: 0, max: 2 },
  { key: 'ccpaDays', label: 'CCPA response, in calendar days', min: 1, max: 45 },
  { key: 'ccpaExtensionDays', label: 'CCPA extension, in calendar days', min: 0, max: 45 },
  {
    key: 'ccpaAckDays',
    label: 'CCPA confirmation of receipt, in business days',
    min: 1,
    max: 10,
  },
  { key: 'retentionMonths', label: 'Keep closed cases for, in months', min: 0, max: 120 },
] as const;

export function loadSettings(db: Db): Settings {
  const rows = all<{ key: string; value: string }>(db, 'SELECT key, value FROM settings');
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const days = (key: string) => new Set((map.get(key) ?? '').split('\n').filter(Boolean));
  const num = (key: string, fallback: number) => Number(map.get(key) ?? fallback);
  return {
    organisation: map.get('organisation') ?? DEFAULTS.organisation,
    timeZone: map.get('timeZone') ?? DEFAULTS.timeZone,
    retentionMonths: num('retentionMonths', DEFAULTS.retentionMonths),
    rules: {
      gdprExtensionMonths: num('gdprExtensionMonths', DEFAULT_RULES.gdprExtensionMonths),
      gdprRoll: (map.get('gdprRoll') ?? '1') === '1',
      ccpaDays: num('ccpaDays', DEFAULT_RULES.ccpaDays),
      ccpaExtensionDays: num('ccpaExtensionDays', DEFAULT_RULES.ccpaExtensionDays),
      ccpaAckDays: num('ccpaAckDays', DEFAULT_RULES.ccpaAckDays),
      ccpaSaturdays: (map.get('ccpaSaturdays') ?? '1') === '1',
      holidays: days('holidays'),
      ccpaHolidays: days('ccpaHolidays'),
    },
  };
}

export type SettingsInput = Record<string, string>;

export function saveSettings(db: Db, now: Date, actor: string, input: SettingsInput): void {
  const values: Record<string, string> = {};

  values.organisation = line(input.organisation, 'Name of your organisation', 120);

  const timeZone = line(input.timeZone, 'Time zone', 60);
  try {
    dateIn(timeZone, now);
  } catch {
    throw new UserError('Enter a time zone such as Europe/Dublin or America/Los_Angeles.');
  }
  values.timeZone = timeZone;

  for (const { key, label, min, max } of NUMBER_FIELDS) {
    const raw = (input[key] ?? '').slice(0, 10).trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < min || Number(raw) > max) {
      throw new UserError(`${label}: enter a whole number from ${min} to ${max}.`);
    }
    values[key] = String(Number(raw));
  }
  values.gdprRoll = input.gdprRoll === '1' ? '1' : '0';
  values.ccpaSaturdays = input.ccpaSaturdays === '1' ? '1' : '0';
  values.holidays = holidayList(input.holidays, 'Public holidays for the GDPR');
  values.ccpaHolidays = holidayList(input.ccpaHolidays, 'Holidays for the CCPA');

  tx(db, () => {
    const before = new Map(
      all<{ key: string; value: string }>(db, 'SELECT key, value FROM settings').map((r) => [
        r.key,
        r.value,
      ]),
    );
    const changed = Object.keys(values).filter((key) => before.get(key) !== values[key]);
    for (const key of changed) {
      run(
        db,
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        key,
        values[key]!,
      );
    }
    if (changed.length) {
      append(
        db,
        now,
        actor,
        'settings.changed',
        null,
        Object.fromEntries(changed.map((key) => [key, values[key]!])),
      );
    }
  });
}

function holidayList(typed: string | undefined, label: string): string {
  const value = typed ?? '';
  const tooMany = () => new UserError(`${label}: enter at most 400 days.`);
  if (value.length > 10_000) throw tooMany();
  const days = value.split(/\s+/).filter(Boolean);
  if (days.length > 400) throw tooMany();
  const wrong = days.find((day) => !isIsoDate(day));
  if (wrong) {
    throw new UserError(
      `${label}: “${wrong.slice(0, 20)}” is not a date. Write each one as 2026-12-25.`,
    );
  }
  return [...new Set(days)].sort().join('\n');
}

/** The current settings in the shape of the form. */
export function settingsForm({ rules, ...s }: Settings): SettingsInput {
  return {
    organisation: s.organisation,
    timeZone: s.timeZone,
    ...Object.fromEntries(
      NUMBER_FIELDS.map(({ key }) => [
        key,
        String(key === 'retentionMonths' ? s.retentionMonths : rules[key]),
      ]),
    ),
    gdprRoll: rules.gdprRoll ? '1' : '0',
    ccpaSaturdays: rules.ccpaSaturdays ? '1' : '0',
    holidays: [...rules.holidays].join('\n'),
    ccpaHolidays: [...rules.ccpaHolidays].join('\n'),
  };
}
