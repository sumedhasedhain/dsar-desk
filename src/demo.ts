import { randomBytes } from 'node:crypto';
import { createUser } from './auth.ts';
import * as cases from './cases.ts';
import { one, type Db } from './db.ts';
import { loadSettings, NUMBER_FIELDS, saveSettings } from './settings.ts';

const DAY = 86_400_000;

/** Fills an empty database with invented people and cases, spread over the last 70 days. */
export async function seedDemo(db: Db, now: Date, password?: string): Promise<string> {
  const secret = password ?? randomBytes(12).toString('base64url');
  const start = new Date(now.getTime() - 70 * DAY);
  const { rules, retentionMonths } = loadSettings(db);
  saveSettings(db, start, 'setup', {
    organisation: 'Fernbank Cycles (demo)',
    timeZone: 'UTC',
    gdprRoll: '1',
    ...Object.fromEntries(
      NUMBER_FIELDS.map(({ key }) => [
        key,
        String(key === 'retentionMonths' ? retentionMonths : rules[key]),
      ]),
    ),
  });
  for (const [name, role] of [
    ['morgan', 'admin'],
    ['ash', 'handler'],
    ['robin', 'viewer'],
  ] as const) {
    await createUser(db, start, 'setup', { name, role, password: secret });
  }
  const userId = (name: string) =>
    one<{ id: number }>(db, 'SELECT id FROM users WHERE name = ?', name)!.id;
  const ash = userId('ash');
  const morgan = userId('morgan');

  // Collected first and run in order of time, so the audit log reads like a real one.
  const events: { ago: number; actor: string; run: (d: cases.Desk) => void }[] = [];
  const at = (ago: number, actor: string, run: (d: cases.Desk) => void) =>
    events.push({ ago, actor, run });

  at(69.9, 'morgan', (d) => {
    for (const [name, owner, instructions] of [
      ['Web shop', 'Shop team', 'Search orders and accounts by email address.'],
      ['Newsletter list', 'Marketing', 'Search by email address. Check the unsubscribe list too.'],
      ['Workshop bookings', 'Front desk', 'Search the booking calendar by name and phone number.'],
    ] as const) {
      cases.saveSystem(d, null, { name, owner, instructions });
    }
  });

  const open = (
    ago: number,
    regulation: string,
    type: string,
    requester: string,
    details: string,
    steps: (ref: () => string) => void = () => {},
    source: 'form' | 'staff' = 'form',
  ) => {
    let ref = '';
    at(ago, source === 'form' ? 'public form' : 'ash', (d) => {
      ref = cases.createCase(d, source, {
        regulation,
        type,
        requester,
        contact: `${requester.split(' ')[0]!.toLowerCase()}@example.org`,
        details,
        receivedOn: cases.today(d),
      }).ref;
    });
    steps(() => ref);
  };
  const send = (d: cases.Desk, ref: string, name: string) => {
    const c = cases.getCase(db, ref);
    const t = cases.listTemplates(db).find((x) => x.name === name)!;
    cases.recordResponse(d, ref, {
      subject: cases.fillTemplate(db, c, t.subject),
      body: cases
        .fillTemplate(db, c, t.body)
        .replaceAll('[reason]', 'the workshop archive is on paper and has to be read by hand')
        .replace(/\[What was[^\]]*\]/, 'A copy of your orders and bookings is attached.'),
      sentOn: cases.today(d),
    });
  };
  const finish = (d: cases.Desk, ref: string, notes: string[]) =>
    cases.listTasks(db, cases.getCase(db, ref).id).forEach((t, i) => {
      const note = notes[i];
      if (note !== undefined) cases.setTask(d, ref, t.id, note ? 'done' : 'no_data', note);
    });

  open(64, 'gdpr', 'access', 'Imogen Vale', 'Customer since 2021.', (ref) => {
    at(63, 'ash', (d) => cases.assign(d, ref(), ash));
    at(62.9, 'ash', (d) => cases.startWork(d, ref(), 'records_matched'));
    at(50, 'ash', (d) =>
      finish(d, ref(), [
        'Subscription record exported.',
        'Exported to CSV.',
        '4 bookings, exported.',
      ]),
    );
    at(48, 'ash', (d) => {
      send(d, ref(), 'Request completed');
      cases.closeCase(d, ref(), 'fulfilled', 'Copy sent by secure link.');
    });
  });
  open(41, 'gdpr', 'delete', 'Casper Lund', 'Please delete my old account.', (ref) => {
    at(40, 'morgan', (d) => cases.assign(d, ref(), morgan));
    at(39.9, 'morgan', (d) => cases.startVerifying(d, ref()));
  });
  open(27, 'gdpr', 'access', 'Tobias Renn', 'Workshop visits from 2019 to today.', (ref) => {
    at(26, 'ash', (d) => cases.assign(d, ref(), ash));
    at(25.9, 'ash', (d) => cases.startWork(d, ref(), 'document_checked'));
    at(20, 'ash', (d) => finish(d, ref(), ['', '2 guest orders exported.']));
    at(12, 'ash', (d) => {
      send(d, ref(), 'Extend the deadline');
      cases.extendDeadline(d, ref(), 'Paper archive has to be searched by hand.', cases.today(d));
    });
  });
  open(26, 'gdpr', 'correct', 'Noor Halabi', 'My surname changed.', (ref) => {
    at(24, 'ash', (d) => cases.assign(d, ref(), ash));
  });
  open(9, 'ccpa', 'delete', 'Dale Whitcomb', 'Order 20418, shipped to Oakland.', (ref) => {
    at(8, 'ash', (d) => {
      send(d, ref(), 'Confirm receipt');
      cases.assign(d, ref(), ash);
    });
    at(7, 'ash', (d) => cases.startWork(d, ref(), 'records_matched'));
    at(3, 'ash', (d) => finish(d, ref(), ['', 'Account anonymised, invoice kept.']));
    at(2.9, 'ash', (d) =>
      cases.addNote(
        d,
        ref(),
        'Invoice 20418 stays: the tax rules require it. Say so in the reply.',
      ),
    );
  });
  open(2, 'gdpr', 'object', 'Freya Lindqvist', 'Stop sending me the newsletter.');
  open(0.2, 'ccpa', 'access', 'Marcus Teale', '', undefined, 'staff');

  events.sort((a, b) => b.ago - a.ago);
  for (const e of events) {
    e.run({ db, now: new Date(now.getTime() - e.ago * DAY), actor: e.actor });
  }

  return secret;
}
