# Production readiness

Version 0.1 has automated tests but has not been used by a real organisation, and it has had no professional security audit. Treat it as suitable for a trial.

## In place

| Area           | State                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authorisation  | Declared per route; tested for each route and role                                                                                                       |
| Passwords      | scrypt with N = 2^17, r = 8, p = 1 and a random salt; at least 12 characters; no default account                                                         |
| Sessions       | Random token, stored only as a hash; HttpOnly, SameSite=Strict; ends after 1 hour idle or 12 hours                                                       |
| Forms          | CSRF token per session, and a check of the Origin and Sec-Fetch-Site headers                                                                             |
| Injection      | Escaping by default, bound SQL parameters, a content security policy without scripts                                                                     |
| Limits         | 5 requests per hour from one address, 20 attempts per hour including rejected ones, and 20 sign-in attempts per 15 minutes; body and field sizes limited |
| Sign-in        | Same message and same hashing work for unknown names                                                                                                     |
| Atomic changes | Each change and its audit entry share one transaction                                                                                                    |

## Before you use it with real data

1. **HTTPS.** The program speaks plain HTTP. Put a reverse proxy in front that passes the `Host` header, and set `DSAR_HTTPS=1`.
2. **Client address.** Behind the proxy, set `DSAR_TRUST_PROXY=1`, and make sure the proxy appends to `X-Forwarded-For`. Otherwise all visitors share one rate limit.
3. **Encryption.** The database is not encrypted. Use an encrypted disk. On Linux and macOS new files are readable only by the account that runs the desk; on Windows, restrict the folder yourself.
4. **Backups.** There is no built-in backup. Stop the desk and copy the file. Backups outlive a purge, so delete them on the same schedule.
5. **Anchors.** Note the audit head regularly outside this machine.
6. **Templates.** Have them checked for your legal position.

## Known weaknesses

- No two-factor sign-in. An attacker with many addresses gets around the limits, which count per address. Consider keeping `/login` behind a VPN and publishing only `/`, `/request`, `/style.css` and `/icon.svg`.
- All staff can see all cases.
- The public form has no protection against bots other than the rate limit.
- Rate limits are held in memory and start again with the process.
- Staff user names stay in the audit log for good, because the log cannot be shortened.
- Exported files are outside the control of the purge.
- A purge rewrites the database file, but cannot reach copies made by the file system, the disk or its snapshots, nor the disk blocks of SQLite's deleted journal. An encrypted disk covers these.
- The purge needs free disk space and memory for a second copy of the database, and blocks the desk while it runs.
- The desk cannot check that a message recorded as a final answer or extension notice really is one.
- `node:sqlite` was still marked as not fully stable in Node 24. The npm scripts hide that warning.
- One process only. Lists show 50 cases per page and there is no search.
