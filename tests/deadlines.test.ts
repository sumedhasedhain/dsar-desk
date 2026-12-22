import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMonths,
  addWorkingDays,
  dateIn,
  daysBetween,
  deadlines,
  DEFAULT_RULES,
  isIsoDate,
} from '../src/deadlines.ts';

const strict = { ...DEFAULT_RULES, gdprRoll: false };
const gdpr = (received: string, rules = DEFAULT_RULES) => deadlines('gdpr', received, rules);

test('GDPR: worked examples 32 and 33 of EDPB Guidelines 01/2022', () => {
  assert.equal(gdpr('2025-03-05', strict).due, '2025-04-05');
  assert.equal(gdpr('2026-08-31', strict).due, '2026-09-30');
  assert.equal(gdpr('2026-08-31').due, '2026-09-30'); // A Wednesday: nothing to move.
});

test('GDPR: month ends and leap years', () => {
  assert.equal(gdpr('2027-01-31', strict).due, '2027-02-28');
  assert.equal(gdpr('2028-01-31', strict).due, '2028-02-29');
  assert.equal(gdpr('2028-01-29', strict).due, '2028-02-29');
  assert.equal(gdpr('2027-01-29', strict).due, '2027-02-28');
  assert.equal(gdpr('2028-02-29', strict).due, '2028-03-29');
  assert.equal(gdpr('2100-01-30', strict).due, '2100-02-28'); // 2100 is not a leap year.
  assert.equal(gdpr('2026-12-31', strict).due, '2027-01-31');
});

test('GDPR: an extension counts three months from receipt, not two from the first deadline', () => {
  assert.equal(gdpr('2027-01-31', strict).extendedDue, '2027-04-30');
  assert.equal(gdpr('2026-12-31', strict).extendedDue, '2027-03-31');
  assert.equal(gdpr('2027-11-30', strict).extendedDue, '2028-02-29');
  // First deadline rolls from Saturday 5 to Monday 7 December; the extended one ignores that.
  const rolled = gdpr('2026-11-05');
  assert.deepEqual([rolled.due, rolled.extendedDue], ['2026-12-07', '2027-02-05']);
});

test('GDPR: a last day on a weekend or public holiday moves to the next working day', () => {
  assert.equal(gdpr('2025-03-05').due, '2025-04-07'); // 5 April 2025 is a Saturday.
  assert.equal(gdpr('2026-11-25').due, '2026-12-25'); // Friday, holiday not configured.
  const rules = { ...DEFAULT_RULES, holidays: new Set(['2026-12-25', '2026-12-28']) };
  assert.equal(gdpr('2026-11-25', rules).due, '2026-12-29');
});

test('CCPA: 45 calendar days, 90 with the extension, never moved', () => {
  const d = deadlines('ccpa', '2026-01-01', DEFAULT_RULES);
  assert.deepEqual([d.due, d.extendedDue], ['2026-02-15', '2026-04-01']); // 15 Feb is a Sunday.
  assert.equal(deadlines('ccpa', '2028-01-31', DEFAULT_RULES).due, '2028-03-16'); // Leap year.
  assert.equal(deadlines('ccpa', '2027-01-31', DEFAULT_RULES).due, '2027-03-17');
});

test('CCPA: receipt is confirmed within 10 business days', () => {
  assert.equal(deadlines('ccpa', '2026-03-06', DEFAULT_RULES).ackDue, '2026-03-18');
  assert.equal(addWorkingDays('2026-03-07', 10, new Set()), '2026-03-20'); // Received on Saturday.
  assert.equal(
    addWorkingDays('2026-12-18', 10, new Set(['2026-12-25', '2027-01-01'])),
    '2027-01-05',
  );
  assert.equal(gdpr('2026-03-06').ackDue, null);
});

test('every deadline from 2024 to 2032 stays inside the legal period', () => {
  for (let ms = Date.UTC(2024, 0, 1); ms < Date.UTC(2032, 0, 1); ms += 86_400_000) {
    const day = new Date(ms).toISOString().slice(0, 10);
    const g = gdpr(day, strict);
    assert.ok(daysBetween(day, g.due) >= 28 && daysBetween(day, g.due) <= 31, day);
    assert.ok(daysBetween(g.due, gdpr(day).due) <= 2, day);
    assert.ok(gdpr(day).extendedDue > gdpr(day).due, day);
    assert.equal(daysBetween(day, deadlines('ccpa', day, DEFAULT_RULES).due), 45);
  }
});

test('dates are validated and read on the calendar of the organisation', () => {
  assert.ok(isIsoDate('2028-02-29'));
  for (const bad of ['2027-02-29', '2026-13-01', '2026-2-1', '', 'tomorrow', '2026-04-31']) {
    assert.ok(!isIsoDate(bad), bad);
  }
  assert.equal(addMonths('2026-10-31', 13), '2027-11-30');
  const at = new Date('2026-03-05T23:30:00Z');
  assert.equal(dateIn('Europe/Berlin', at), '2026-03-06');
  assert.equal(dateIn('America/Los_Angeles', at), '2026-03-05');
});

test('CCPA: Saturdays are business days under Civil Code sections 7 and 9, unless switched off', () => {
  assert.equal(deadlines('ccpa', '2024-01-16', DEFAULT_RULES).ackDue, '2024-01-27');
  const rules = { ...DEFAULT_RULES, ccpaSaturdays: false };
  assert.equal(deadlines('ccpa', '2024-01-16', rules).ackDue, '2024-01-30');
});

test('holidays of one law do not move the dates of the other', () => {
  const european = { ...DEFAULT_RULES, holidays: new Set(['2024-01-18']) };
  assert.equal(deadlines('ccpa', '2024-01-16', european).ackDue, '2024-01-27');
  const californian = { ...DEFAULT_RULES, ccpaHolidays: new Set(['2024-01-18', '2026-09-30']) };
  assert.equal(deadlines('ccpa', '2024-01-16', californian).ackDue, '2024-01-29');
  assert.equal(deadlines('gdpr', '2026-08-31', californian).due, '2026-09-30');
});
