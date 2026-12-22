# Architecture

One Node 24 process, one SQLite file through `node:sqlite`, and no runtime dependencies. Node runs the TypeScript sources directly, so there is no build step; `tsc` only checks types.

| File                          | Responsibility                                               |
| ----------------------------- | ------------------------------------------------------------ |
| `src/deadlines.ts`            | Deadline rules. Pure functions over ISO dates                |
| `src/cases.ts`                | Cases, transitions, tasks, notes, messages, templates, purge |
| `src/audit.ts`                | Hash chain: append and verify                                |
| `src/auth.ts`                 | Passwords, sessions, people, rate limits                     |
| `src/settings.ts`             | Settings and their legal bounds                              |
| `src/app.ts`                  | HTTP: route table, access checks, CSRF, headers              |
| `src/html.ts`, `src/views.ts` | Escaping template tag, and the pages                         |
| `src/export.ts`, `src/zip.ts` | Case file as JSON or ZIP                                     |
| `src/db.ts`, `src/migrations` | Opening, migrating, transactions                             |
| `src/cli.ts`, `src/demo.ts`   | Commands, and the invented data                              |

## A request

`app.ts` finds the route, reads the session, and then checks in this order: role, origin, attempt limit, body size and type, CSRF token. The limit comes before the body is read, so rejected forms count too. Only then does the handler run. `access` is a required field of the `Route` type, so a route without a decision about access does not compile. `tests/app.test.ts` holds a second, handwritten copy of the permissions and tries every route with no session, a forged session and each role.

## States

```
new ──> verifying ──> in_progress ──> closed
 │          ^──────────────┘            │
 ├──────────────> in_progress           │ reopen (admin)
 └──────────────> closed <── verifying  └──> in_progress, or verifying
                                             if no identity was confirmed
```

Each recorded message has a kind. Only a _final answer_ recorded since the last reopening, and sent on or after the day of receipt, allows a case to be closed, and its date decides whether the case was on time. Only an _extension notice_ allows an extension. The audit entries call these dates "recorded", because the program cannot know what was really sent.

Tasks can be completed only in `in_progress`, which requires a recorded identity check. Deleting or handing over data for an impostor would itself be a breach.

Both possible deadlines are calculated and stored when a case is created. Later changes to the settings do not move them. Correcting the law or the date of receipt does, and the audit entry holds the old and the new date.

## Audit chain

The hash of an entry is SHA-256, in lowercase hexadecimal, over this JSON array encoded as UTF-8 with no spaces:

```
[seq, at, actor, action, case_ref, detail, prev_hash]
```

`detail` is itself a JSON string, hashed exactly as stored. The first `prev_hash` is 64 zeros. `verify` checks that numbers have no gaps, that each entry points to the one before it, and that each hash matches. SQLite's `AUTOINCREMENT` counter shows when entries were cut off the end. Triggers stop the program itself from changing or deleting entries.

What this does and does not prove:

- An edit, removal or reordering in the file is detected.
- Someone with write access to the file can rebuild the chain, or cut off the newest entries and lower the counter. That is detected only by comparing with a head noted elsewhere (`--anchor`). Every export contains the head at that moment.
- It proves that entries were not altered later. It does not prove that they were true when written.
- Notes, messages and case fields are outside the chain.

## Purge

A purge deletes the tasks, notes and messages of a case and clears its name, contact, details, extension reason, closing note and assignee. A database constraint refuses a purged case that still has any of those fields.

`PRAGMA secure_delete` overwrites deleted rows, but SQLite can leave copies of moved rows in unused parts of other pages. The purge therefore ends with `VACUUM`, which writes the whole file anew. `VACUUM` cannot run inside the transaction, so a mark in the database makes the next purge or start repeat an interrupted one. `tests/purge.test.ts` fills four databases with 300 cases each and searches the bytes of every file for the erased text.

The database uses a rollback journal, not WAL, and `VACUUM` keeps its temporary database in memory. SQLite deletes the journal after each transaction, but the operating system does not overwrite the disk blocks it used.

What stays: reference, law, kind of request, source, dates, how the identity was confirmed, the outcome, the day the answer was sent, and the audit entries with staff user names. For this to be safe, nothing typed by a requester or about a case may enter the audit log; a test checks that too. Some text typed by admins is logged for good: names of systems, templates and people, and the settings. Do not name a system or template after a person.
