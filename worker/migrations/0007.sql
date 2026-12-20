-- The flat catalog is still used for ungrouped mode and by older Workers.
-- Grouped mode gets one dense slot per thread, independent of its age or
-- number of historical updates. History and pending actions stay in D1.
ALTER TABLE feed_clock ADD COLUMN action_updates INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_clock ADD COLUMN action_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_pages ADD COLUMN touched INTEGER;
DELETE FROM feed_pages WHERE items='{}';

CREATE INDEX actions_unresolved ON actions(event_id,delivery)
  WHERE delivery IN ('queued','uncertain') AND dismissed_at IS NULL;
CREATE INDEX events_latest ON events(coalesce(thread_key,id),created_at) WHERE retired=0;
CREATE TABLE feed_groups (
  bucket INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  members INTEGER NOT NULL
);
INSERT INTO feed_groups(name,members)
SELECT coalesce(thread_key,id),count(*) FROM events WHERE retired=0 GROUP BY coalesce(thread_key,id);

CREATE TABLE feed_heads (
  page INTEGER PRIMARY KEY, items TEXT NOT NULL, touched INTEGER,
  active INTEGER NOT NULL, newest TEXT NOT NULL
);
CREATE INDEX head_active ON feed_heads(page) WHERE active>0;
CREATE INDEX head_archive ON feed_heads(newest DESC,page DESC) WHERE active=0;
-- Concatenation removes TEXT affinity so SQLite seeks the expression index
-- rather than scanning all historical events for each lookup.

CREATE VIEW feed_latest AS
SELECT g.bucket,g.name,g.members,
  (SELECT rowid FROM events INDEXED BY events_latest
   WHERE retired=0 AND coalesce(thread_key,id)=(g.name||'')
   ORDER BY created_at DESC,rowid DESC LIMIT 1) AS slot
FROM feed_groups g WHERE members>0;
CREATE VIEW head_items AS
SELECT g.bucket,json_set(json_remove(m.item,'$.thread'),
  '$.slot',m.slot,'$.members',g.members) AS item
FROM feed_latest g JOIN feed_metadata m ON m.slot=g.slot;

INSERT INTO feed_heads(page,items,active,newest)
SELECT bucket >> 7,json_group_object(bucket,json(item)),sum(coalesce(json_extract(item,'$.delivery') NOT IN ('skipped','delivered','dry_run'),1)),
  max(json_extract(item,'$.date')) FROM head_items GROUP BY bucket >> 7;

-- Keep the original API working during deployment. Avoid a second lookup
-- of the same rowid and remove empty pages on retirement or deletion.
DROP TRIGGER feed_refresh;
CREATE TRIGGER feed_refresh INSTEAD OF INSERT ON feed_touch BEGIN
  UPDATE feed_clock SET version=version+1 WHERE id=1;
  INSERT INTO feed_pages(page,items,touched)
  SELECT slot >> 7,json_object(CAST(slot AS TEXT),json(item)),slot FROM feed_metadata
  WHERE id=NEW.id AND retired=0
  ON CONFLICT(page) DO UPDATE SET items=json_set(feed_pages.items,
    '$."' || excluded.touched || '"',json_extract(excluded.items,'$."' || excluded.touched || '"'));
END;
CREATE TRIGGER prune_feed_page AFTER UPDATE ON feed_pages WHEN NEW.items='{}' BEGIN
  DELETE FROM feed_pages WHERE page=NEW.page;
END;

-- A covering seek finds the newest active event, including when a review
-- reorders an older event, or when the newest one is retired or removed.
CREATE VIEW feed_regroup AS SELECT name,0 AS delta FROM feed_groups;
CREATE TRIGGER refresh_group INSTEAD OF INSERT ON feed_regroup BEGIN
  INSERT INTO feed_groups(name,members) SELECT NEW.name,NEW.delta WHERE NEW.delta<>0
    ON CONFLICT(name) DO UPDATE SET members=members+NEW.delta;
  INSERT INTO feed_heads(page,items,touched,active,newest)
  SELECT bucket >> 7,json_object(CAST(bucket AS TEXT),json(item)),bucket,
    coalesce(json_extract(item,'$.delivery') NOT IN ('skipped','delivered','dry_run'),1),json_extract(item,'$.date')
  FROM (
    SELECT g.bucket,json_set(json_remove(json_extract(p.items,'$."' || g.slot || '"'),'$.thread'),
      '$.slot',g.slot,'$.members',g.members) AS item
    FROM (SELECT bucket,slot,members FROM feed_latest WHERE name=NEW.name LIMIT 1 OFFSET 0) g
    JOIN feed_pages p ON p.page=g.slot >> 7 LIMIT 1 OFFSET 0
  ) WHERE 1
  ON CONFLICT(page) DO UPDATE SET
    active=feed_heads.active+excluded.active-
      CASE WHEN json_type(feed_heads.items,'$."' || excluded.touched || '"') IS NULL OR
        json_extract(feed_heads.items,'$."' || excluded.touched || '".delivery') IN ('skipped','delivered','dry_run')
        THEN 0 ELSE 1 END,
    newest=max(feed_heads.newest,excluded.newest),
    items=json_set(feed_heads.items,
    '$."' || excluded.touched || '"',json_extract(excluded.items,'$."' || excluded.touched || '"'));
  DELETE FROM feed_groups WHERE NEW.delta<0 AND name=NEW.name AND members<=0;
END;
CREATE TRIGGER prune_feed_group AFTER DELETE ON feed_groups BEGIN
  UPDATE feed_heads SET active=active-
      coalesce(json_extract(items,'$."' || OLD.bucket || '".delivery') NOT IN ('skipped','delivered','dry_run'),1),
    items=json_remove(items,'$."' || OLD.bucket || '"') WHERE page=OLD.bucket >> 7;
  DELETE FROM feed_heads WHERE page=OLD.bucket >> 7 AND items='{}';
END;

DROP TRIGGER feed_event_insert;
DROP TRIGGER feed_event_update;
DROP TRIGGER feed_event_delete;
CREATE TRIGGER feed_event_insert AFTER INSERT ON events BEGIN
  INSERT INTO feed_touch VALUES(NEW.id);
  INSERT INTO feed_regroup SELECT coalesce(NEW.thread_key,NEW.id),1 WHERE NEW.retired=0;
END;
CREATE TRIGGER feed_event_update AFTER UPDATE ON events BEGIN
  UPDATE feed_pages SET items=json_remove(items,'$."' || OLD.rowid || '"')
    WHERE NEW.retired!=0 AND page=OLD.rowid >> 7;
  INSERT INTO feed_touch VALUES(NEW.id);
  INSERT INTO feed_regroup SELECT coalesce(OLD.thread_key,OLD.id),-1
    WHERE OLD.retired=0 AND (NEW.retired!=0 OR OLD.thread_key IS NOT NEW.thread_key);
  INSERT INTO feed_regroup SELECT coalesce(NEW.thread_key,NEW.id),
    (OLD.retired!=0 OR OLD.thread_key IS NOT NEW.thread_key) WHERE NEW.retired=0;
END;
CREATE TRIGGER feed_event_delete AFTER DELETE ON events BEGIN
  UPDATE feed_clock SET version=version+1 WHERE id=1;
  UPDATE feed_pages SET items=json_remove(items,'$."' || OLD.rowid || '"')
    WHERE page=OLD.rowid >> 7;
  INSERT INTO feed_regroup SELECT coalesce(OLD.thread_key,OLD.id),-1 WHERE OLD.retired=0;
END;

DROP TRIGGER feed_action_insert;
DROP TRIGGER feed_action_update;
DROP TRIGGER feed_action_delete;
-- A decision cannot reorder a thread chronologically. Patch just its
-- delivery and stamp, without re-reading the entire head and its metadata.
CREATE VIEW feed_delivery AS SELECT e.rowid AS slot,g.bucket,NULL AS delivery,0 AS inserted
  FROM events e JOIN feed_groups g ON g.name=coalesce(e.thread_key,e.id);
CREATE TRIGGER patch_delivery INSTEAD OF INSERT ON feed_delivery BEGIN
  UPDATE feed_clock SET version=version+1,action_updates=action_updates+1,
    action_version=action_version+NEW.inserted WHERE id=1;
  UPDATE feed_pages SET items=json_set(items,
    '$."' || NEW.slot || '".delivery',NEW.delivery,
    '$."' || NEW.slot || '".changed',(SELECT version FROM feed_clock WHERE id=1))
    WHERE page=NEW.slot >> 7;
  UPDATE feed_heads SET
    active=active+(NEW.delivery NOT IN ('skipped','delivered','dry_run'))-
      coalesce(json_extract(items,'$."' || NEW.bucket || '".delivery') NOT IN ('skipped','delivered','dry_run'),1),
    items=json_set(items,
      '$."' || NEW.bucket || '".delivery',NEW.delivery,
      '$."' || NEW.bucket || '".changed',(SELECT version FROM feed_clock WHERE id=1))
    WHERE page=NEW.bucket >> 7 AND json_extract(items,'$."' || NEW.bucket || '".slot')=NEW.slot;
END;
CREATE TRIGGER feed_action_insert AFTER INSERT ON actions BEGIN
  INSERT INTO feed_delivery SELECT e.rowid,g.bucket,
    CASE WHEN NEW.dismissed_at IS NULL THEN NEW.delivery ELSE 'skipped' END,1
    FROM events e JOIN feed_groups g ON g.name=coalesce(e.thread_key,e.id)
    WHERE e.id=NEW.event_id AND e.retired=0;
END;
CREATE TRIGGER feed_action_update AFTER UPDATE ON actions BEGIN
  INSERT INTO feed_delivery SELECT e.rowid,g.bucket,
    CASE WHEN NEW.dismissed_at IS NULL THEN NEW.delivery ELSE 'skipped' END,0
    FROM events e JOIN feed_groups g ON g.name=coalesce(e.thread_key,e.id)
    WHERE e.id=NEW.event_id AND e.retired=0;
END;
CREATE TRIGGER feed_action_delete AFTER DELETE ON actions BEGIN
  INSERT INTO feed_touch VALUES(OLD.event_id);
  INSERT INTO feed_regroup SELECT coalesce(thread_key,id),0 FROM events WHERE id=OLD.event_id AND retired=0;
END;
