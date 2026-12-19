ALTER TABLE events ADD COLUMN thread_key TEXT;
ALTER TABLE events ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN priority_json TEXT;
ALTER TABLE events ADD COLUMN priority_key TEXT;
ALTER TABLE events ADD COLUMN priority_retry INTEGER;
ALTER TABLE events ADD COLUMN summary_key TEXT;
ALTER TABLE events ADD COLUMN summary_retry INTEGER;
UPDATE events SET thread_key=url
WHERE interaction IS NULL AND status!='pending_question' AND url LIKE 'https://app.t3.codes/threads/%/%';
CREATE INDEX events_thread ON events(thread_key, created_at DESC, id DESC);
