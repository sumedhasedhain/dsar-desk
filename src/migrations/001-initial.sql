CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'handler', 'viewer')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  seen_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE cases (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  regulation TEXT NOT NULL CHECK (regulation IN ('gdpr', 'ccpa')),
  type TEXT NOT NULL CHECK (type IN ('access', 'delete', 'correct', 'restrict', 'port', 'object')),
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'verifying', 'in_progress', 'closed')),
  source TEXT NOT NULL CHECK (source IN ('form', 'staff')),
  received_on TEXT NOT NULL,
  first_due_on TEXT NOT NULL,
  extended_due_on TEXT NOT NULL,
  ack_due_on TEXT,
  extended INTEGER NOT NULL DEFAULT 0 CHECK (extended IN (0, 1)),
  extension_notified_on TEXT,
  identity TEXT CHECK (identity IN ('known_contact', 'records_matched', 'document_checked')),
  assignee_id INTEGER REFERENCES users (id),
  outcome TEXT CHECK (outcome IN ('fulfilled', 'partial', 'refused', 'unverified', 'withdrawn')),
  closed_on TEXT,
  purged_on TEXT,
  -- Personal data and free text. Everything below is erased by the retention purge.
  requester TEXT,
  contact TEXT,
  details TEXT,
  extension_reason TEXT,
  closing_note TEXT,
  CHECK ((state = 'closed') = (outcome IS NOT NULL AND closed_on IS NOT NULL)),
  CHECK (purged_on IS NULL OR (state = 'closed' AND requester IS NULL AND contact IS NULL
    AND details IS NULL AND extension_reason IS NULL AND closing_note IS NULL))
) STRICT;
CREATE INDEX cases_by_state ON cases (state);

CREATE TABLE systems (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  owner TEXT NOT NULL,
  instructions TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;

-- The system name and instructions are copied, so later inventory edits do not rewrite history.
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases (id),
  system_id INTEGER NOT NULL REFERENCES systems (id),
  system_name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'no_data')),
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TEXT,
  UNIQUE (case_id, system_id)
) STRICT;

CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases (id),
  author TEXT NOT NULL,
  at TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE INDEX notes_by_case ON notes (case_id);

CREATE TABLE responses (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases (id),
  author TEXT NOT NULL,
  at TEXT NOT NULL,
  sent_on TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE INDEX responses_by_case ON responses (case_id);

CREATE TABLE templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  subject TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT;

-- AUTOINCREMENT keeps the highest number ever used, which exposes a truncated log.
CREATE TABLE audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  case_ref TEXT,
  detail TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
) STRICT;
CREATE INDEX audit_by_case ON audit (case_ref);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;

INSERT INTO templates (name, subject, body) VALUES
('Confirm receipt', 'Your privacy request {{ref}}',
'Dear {{name}},

We received your request ({{type}}) on {{received}}. Its reference is {{ref}}.

We will confirm that the request comes from you, then check the systems where we hold personal data. You can expect our answer by {{due}}.

{{organisation}}'),
('Ask for proof of identity', 'We need to confirm your identity: {{ref}}',
'Dear {{name}},

Before we act on your request {{ref}} we need to be sure that it comes from you. Please reply with [the least information that settles it, for example a customer number].

We will use what you send only to confirm your identity.

{{organisation}}'),
('Extend the deadline', 'We need more time for your request {{ref}}',
'Dear {{name}},

We cannot complete your request {{ref}} by {{first_due}}. The reason is: [reason].

We will answer by {{extended_due}} at the latest.

{{organisation}}'),
('Request completed', 'Your privacy request {{ref}} is complete',
'Dear {{name}},

We have completed your request ({{type}}) of {{received}}.

[What was provided, corrected or deleted, and anything that was kept, with the reason.]

{{organisation}}'),
('Request refused', 'Our decision on your privacy request {{ref}}',
'Dear {{name}},

We are not able to act on your request {{ref}}. The reason is: [reason].

If you disagree, you can lodge a complaint with your data protection supervisory authority and seek a judicial remedy. [For California requests, replace this sentence with the rights that apply.]

{{organisation}}');
