# Contributing

Open an issue before a larger change, so that we can agree on it first.

1. Install Node 24 and run `npm ci`.
2. Make the change with a test that fails without it.
3. Run `npm run check` and `npm run test:e2e`. The browser tests use your installed Chrome and port 4205.

Some rules matter more than others here:

- A new route needs an entry in the permission table of `tests/app.test.ts`.
- A deadline rule needs a quotation of its source in `docs/deadline-rules.md` and a known-answer test.
- Nothing that a requester or handler typed may enter the audit log.
- Typed text goes through `text()` or, for single-line fields, `line()` in `src/text.ts` before any pattern runs on it.
- A runtime dependency needs a very good reason. There are none today.
- Use invented people in tests and screenshots.
