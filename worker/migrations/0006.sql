-- A single row lets both clients detect changes without scanning any events.
CREATE TABLE feed_clock (
  id INTEGER PRIMARY KEY CHECK (id=1),
  version INTEGER NOT NULL,
  settings_version INTEGER NOT NULL,
  providers TEXT,
  summary TEXT
);
INSERT INTO feed_clock SELECT 1,1,1,
  (SELECT value FROM preferences WHERE name='providers'),
  (SELECT value FROM preferences WHERE name='summary');

CREATE TRIGGER feed_pref_insert AFTER INSERT ON preferences BEGIN
  UPDATE feed_clock SET version=version+1, settings_version=version+1,
    providers=CASE WHEN NEW.name='providers' THEN NEW.value ELSE providers END,
    summary=CASE WHEN NEW.name='summary' THEN NEW.value ELSE summary END WHERE id=1;
END;
CREATE TRIGGER feed_pref_update AFTER UPDATE ON preferences WHEN OLD.value IS NOT NEW.value BEGIN
  UPDATE feed_clock SET version=version+1, settings_version=version+1,
    providers=CASE WHEN NEW.name='providers' THEN NEW.value ELSE providers END,
    summary=CASE WHEN NEW.name='summary' THEN NEW.value ELSE summary END WHERE id=1;
END;
CREATE TRIGGER feed_pref_delete AFTER DELETE ON preferences BEGIN
  UPDATE feed_clock SET version=version+1, settings_version=version+1,
    providers=CASE WHEN OLD.name='providers' THEN NULL ELSE providers END,
    summary=CASE WHEN OLD.name='summary' THEN NULL ELSE summary END WHERE id=1;
END;

-- Pack small ranking fields together. Never duplicate messages, titles,
-- screenshots, answers or card bodies. A write touches only one page.
CREATE TABLE feed_pages (page INTEGER PRIMARY KEY, items TEXT NOT NULL);
CREATE VIEW feed_metadata AS
SELECT e.rowid AS slot, e.id AS id, e.retired AS retired,
  json_object('id',e.id,'date',e.created_at,'thread',e.thread_key,'project',e.project,
    'status',e.status,'interactive',e.interaction IS NOT NULL,
    'priority',e.priority_key,'score',json_extract(e.priority_json,'$.score'),
    'confidence',json_extract(e.priority_json,'$.confidence'),
    'retryP',e.priority_retry,'summary',e.summary_key,'retryS',e.summary_retry,
    'delivery',CASE WHEN a.dismissed_at IS NULL THEN a.delivery ELSE 'skipped' END,
    'changed',(SELECT version FROM feed_clock WHERE id=1)) AS item
FROM events e LEFT JOIN actions a ON a.event_id=e.id;

INSERT INTO feed_pages
SELECT slot >> 7, json_group_object(slot,json(item))
FROM feed_metadata WHERE retired=0 GROUP BY slot >> 7;

-- Use the same atomic invalidation for event, action and retry updates.
CREATE VIEW feed_touch AS SELECT id FROM events;
CREATE TRIGGER feed_refresh INSTEAD OF INSERT ON feed_touch BEGIN
  UPDATE feed_clock SET version=version+1 WHERE id=1;
  INSERT INTO feed_pages(page,items)
  SELECT slot >> 7,json_object(CAST(slot AS TEXT),json(item)) FROM feed_metadata
  WHERE id=NEW.id AND retired=0
  ON CONFLICT(page) DO UPDATE SET items=json_set(feed_pages.items,
    '$."' || (SELECT rowid FROM events WHERE id=NEW.id) || '"',
    json_extract(excluded.items,'$."' || (SELECT rowid FROM events WHERE id=NEW.id) || '"'));
END;
CREATE TRIGGER feed_event_insert AFTER INSERT ON events BEGIN
  INSERT INTO feed_touch VALUES(NEW.id);
END;
CREATE TRIGGER feed_event_update AFTER UPDATE ON events BEGIN
  UPDATE feed_pages SET items=json_remove(items,'$."' || OLD.rowid || '"')
    WHERE NEW.retired!=0 AND page=OLD.rowid >> 7;
  INSERT INTO feed_touch VALUES(NEW.id);
END;
CREATE TRIGGER feed_event_delete AFTER DELETE ON events BEGIN
  UPDATE feed_clock SET version=version+1 WHERE id=1;
  UPDATE feed_pages SET items=json_remove(items,'$."' || OLD.rowid || '"')
    WHERE page=OLD.rowid >> 7;
END;
CREATE TRIGGER feed_action_insert AFTER INSERT ON actions BEGIN
  INSERT INTO feed_touch VALUES(NEW.event_id);
END;
CREATE TRIGGER feed_action_update AFTER UPDATE ON actions BEGIN
  INSERT INTO feed_touch VALUES(NEW.event_id);
END;
CREATE TRIGGER feed_action_delete AFTER DELETE ON actions BEGIN
  INSERT INTO feed_touch VALUES(OLD.event_id);
END;

-- Match the conversational history scan in descending rowid order on ties.
CREATE INDEX events_prior ON events(thread_key,created_at) WHERE retired=0;
CREATE INDEX events_questions ON events(retired,dedupe_key) WHERE status='pending_question';
