# dsar-desk

A self-hosted desk for data-access and deletion requests, with deadlines and an evidence trail.

People ask for a copy of their data, or for its deletion. Small organisations often track these requests in a mailbox and a spreadsheet, then miss the legal deadline or cannot show later what they did. dsar-desk takes a request from the public form to closure and records every step.

It is for the person in a small organisation who answers these requests, and for whoever runs a server for them. It is one Node process and one database file, with no runtime dependencies.

![The register: open requests sorted by deadline, each with a ruler that shows how much time is used](docs/screenshots/register.png)

## Quick start

You need Node 24 or newer.

```sh
git clone https://github.com/sumedhasedhain/dsar-desk.git
cd dsar-desk
npm run demo
```

This serves invented cases at <http://127.0.0.1:4105>. The terminal prints the user names and a password for `/login`.

To start your own empty desk:

```sh
npm start
```

The terminal prints an address and a setup code. Open the address, enter the code and create the first admin. There is no default password. `npm install` is needed only for development.

## Usage

1. **List your systems.** An admin enters every place that holds personal data under Systems. Each new case gets one task per system.
2. **Receive requests.** Send people to `/`, the public form. Enter requests from email, letter or telephone under _Register a request_, with the day they reached you.
3. **Confirm the identity.** Tasks can be completed only after that.
4. **Work through the checklist**, add notes, and write to the requester from a template. dsar-desk does not send email: copy the text, send it, and record it as sent.
5. **Close the case.** _Fulfilled_ needs a finished checklist. Every outcome except _Withdrawn_ needs a message that you recorded as the final answer; a confirmation of receipt does not count. Whether the case was on time depends on the day that answer was sent.
6. **Purge** old cases under Retention, or run `npm run purge` on a schedule.

![One case: the clock, the request, the checklist, messages, notes and the trail](docs/screenshots/case.png)

| Role    | May do                                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------- |
| Viewer  | Read all cases, including personal data                                                               |
| Handler | Also register, work on, close and export cases                                                        |
| Admin   | Also reopen cases, purge, read the full audit log, and manage systems, templates, people and settings |

### Deadlines

|                    | GDPR                                                | CCPA/CPRA                            |
| ------------------ | --------------------------------------------------- | ------------------------------------ |
| Answer             | One month from receipt                              | 45 calendar days                     |
| With an extension  | Three months from receipt                           | 90 calendar days                     |
| Refusal            | One month, also after an extension                  | As for an answer                     |
| Extension notice   | Within the first month, with the reason             | Within the first 45 days             |
| Confirm receipt    | No fixed limit                                      | 10 business days, Saturdays included |
| Weekend or holiday | Moves to the next working day (can be switched off) | Never moves                          |

[docs/deadline-rules.md](docs/deadline-rules.md) quotes the text behind each rule. In the settings you can make a limit stricter but not longer. **This is not legal advice.**

### The audit log

Each entry contains the SHA-256 hash of the one before it. A changed, removed or reordered entry breaks the chain:

```console
$ npm run verify
BROKEN: Entry 5 was changed after it was written.
4 entries checked
```

That is [real output](docs/evidence/audit-tampering.txt). `verify` alone has a limit: someone who can write to the database file can recompute the whole chain, or simply cut off the newest entries and lower SQLite's counter to match. To detect both, keep the `head` line that `verify` prints somewhere else, and check against it later:

```sh
npm run verify -- --anchor 8:85a7bd11ba0c998ed758006d7ced3d492ec9c6f87d5ae2ec197b457702df913c
```

The exit code is 0 for an intact log, 1 for a broken one and 2 for wrong use.

### Configuration

Set environment variables as described in [.env.example](.env.example). For real use, put an HTTPS reverse proxy in front that keeps the `Host` header, and set `DSAR_HTTPS=1` and `DSAR_TRUST_PROXY=1`. Read [docs/production-readiness.md](docs/production-readiness.md) first.

To back up, stop the desk and copy the database file.

## How it works

The server renders plain HTML forms, and there is no JavaScript in the browser. Every route declares who may use it, and a test checks each route against each role. A change and its audit entry are stored in one transaction. The log holds codes, dates, system names and staff names, and never what a requester or handler typed, so it survives the purge. More in [docs/architecture.md](docs/architecture.md).

<img src="docs/screenshots/mobile-case.png" alt="A case on a telephone" width="300">

## Limits

- It does not search, export or delete data in your other systems. It tracks that a person did.
- It does not send email or remind anyone of a deadline.
- Requests to opt out of sale or to limit use under the CCPA have a different deadline and are not handled. Neither are UK GDPR or other laws.
- The clock never pauses, although the EDPB accepts a pause while you wait for proof of identity.
- The hash chain covers the audit log only. Case fields such as deadlines and outcome, notes and messages are outside it.
- The desk knows what staff record, not what was really sent or whether a refusal gives its reasons.
- There is no file upload, two-factor sign-in, single sign-on or API.

## Alternatives

I read these project pages in December 2026. Their features may have changed.

- [PrivTrace](https://github.com/PrivTrace/PrivTrace) is the closest: an open-source request inbox with a form, encryption of personal data and audit logging. Its README does not mention deadlines, checklists or a way to verify the log. It encrypts fields, which dsar-desk does not.
- [laravel-gdpr-dsar](https://packagist.org/packages/jeffersongoncalves/laravel-gdpr-dsar) adds requests, the one-month deadline, export and erasure to a Laravel application. Choose it if your data lives in one.
- [dsar-warden](https://github.com/MrLouisWright/dsar-warden) assembles the export for one person from files you have already pulled. It also checks that identity was verified and that the one-month deadline, with an extension if any, is met. It works well next to dsar-desk.
- [DSRHub](https://github.com/open-privacy/dsrhub) orchestrates requests across microservices, for engineering teams.
- [Fides](https://github.com/ethyca/fides) is a larger privacy engineering platform with a privacy centre for requests. Its repository was archived in August 2026.
- [PrivacyGuard](https://github.com/ericovirgy/privacyguard) records requests with a 30-day limit, next to a processing register and breach checks. Its README says that authentication still has to be added.

## Development

```sh
npm ci
npm run check        # format, lint, types, unit and integration tests
npm run test:e2e     # browser tests with an accessibility check, in your installed Chrome
npm run screenshots
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [ROADMAP.md](ROADMAP.md) and [SECURITY.md](SECURITY.md). Licensed under [MIT](LICENSE).
