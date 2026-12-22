-- What a recorded message is for. Messages from before this change make no claim: 'other'.
ALTER TABLE responses ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'
  CHECK (kind IN ('acknowledgement', 'question', 'extension', 'answer', 'other'));
ALTER TABLE templates ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'
  CHECK (kind IN ('acknowledgement', 'question', 'extension', 'answer', 'other'));
UPDATE templates SET kind = 'acknowledgement' WHERE name = 'Confirm receipt';
UPDATE templates SET kind = 'question' WHERE name = 'Ask for proof of identity';
UPDATE templates SET kind = 'extension' WHERE name = 'Extend the deadline';
UPDATE templates SET kind = 'answer' WHERE name IN ('Request completed', 'Request refused');

-- The day the final answer was sent, as recorded by staff. Survives the purge.
ALTER TABLE cases ADD COLUMN answered_on TEXT;
-- The newest message at the last reopening. Only a later one can answer the reopened case.
ALTER TABLE cases ADD COLUMN reopened_after INTEGER NOT NULL DEFAULT 0;

-- Purges made before this change did not rebuild the file. See finishPurge in src/cases.ts.
INSERT INTO settings (key, value)
SELECT 'purgeUnfinished', '1' WHERE EXISTS (SELECT 1 FROM cases WHERE purged_on IS NOT NULL);
