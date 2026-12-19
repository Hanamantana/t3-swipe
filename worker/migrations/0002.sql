CREATE TABLE preferences (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
ALTER TABLE events ADD COLUMN subtitle TEXT;
