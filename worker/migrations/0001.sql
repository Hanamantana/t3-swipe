CREATE TABLE events (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT UNIQUE NOT NULL,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  branch TEXT NOT NULL,
  status TEXT NOT NULL,
  url TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  media_key TEXT NOT NULL
);
CREATE INDEX events_date ON events(created_at DESC);

CREATE TABLE actions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('approve','comment','skip')),
  text TEXT NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'queued'
    CHECK(delivery IN ('queued','delivered','skipped','dry_run','failed','uncertain')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ack_at TEXT
);
CREATE INDEX actions_pending ON actions(delivery, created_at);
