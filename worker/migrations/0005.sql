ALTER TABLE actions ADD COLUMN dismissed_at TEXT;
ALTER TABLE actions ADD COLUMN retry_id TEXT;
ALTER TABLE actions ADD COLUMN failure_reason TEXT;
CREATE UNIQUE INDEX actions_retry_id ON actions(retry_id) WHERE retry_id IS NOT NULL;
