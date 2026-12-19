import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HEX64_RE, LIMITS, normalizeClientId, validateEvent, validateResult } from './validate.js';

export const OUTBOX_DB_NAME = 'mcp-outbox.sqlite';
const BUSY_TIMEOUT_MS = 5000;

export function defaultStateDir() {
  return process.env.STATE_DIR?.trim() || join(homedir(), '.config', 't3-swipe');
}

function tightenFileMode(path) {
  try {
    if (!existsSync(path)) return;
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Outbox database file must be a regular non-symlink file');
    }
    chmodSync(path, 0o600);
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
}

function assertMediaArray(media) {
  if (!Array.isArray(media)) throw new Error('media must be an array');
  if (media.length > LIMITS.mediaCount) {
    throw new Error(`At most ${LIMITS.mediaCount} media items are allowed`);
  }
  let totalBytes = 0;
  return media.map((item, i) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`media[${i}] must be an object`);
    }
    if (!(item.body instanceof Uint8Array)) {
      throw new Error(`media[${i}].body must be a Uint8Array`);
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(item.type)) {
      throw new Error(`media[${i}].type must be a supported raster image MIME type`);
    }
    if (item.body.byteLength <= 0 || item.body.byteLength > LIMITS.mediaFileBytes) {
      throw new Error(`media[${i}].body size out of bounds`);
    }
    totalBytes += item.body.byteLength;
    if (totalBytes > LIMITS.mediaTotalBytes) {
      throw new Error(`Total media exceeds ${LIMITS.mediaTotalBytes} byte limit`);
    }
    return { body: Uint8Array.from(item.body), type: item.type };
  });
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT NOT NULL UNIQUE,
      client_id TEXT NOT NULL,
      idempotency_key TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'uploaded', 'resolved')),
      card_id TEXT UNIQUE,
      event_json TEXT NOT NULL,
      result_json TEXT,
      created_at TEXT NOT NULL,
      uploaded_at TEXT,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_state_seq ON outbox (state, seq);
    CREATE INDEX IF NOT EXISTS idx_outbox_client_idem ON outbox (client_id, idempotency_key);

    CREATE TABLE IF NOT EXISTS media (
      dedupe_key TEXT NOT NULL REFERENCES outbox(dedupe_key) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      body BLOB NOT NULL,
      PRIMARY KEY (dedupe_key, idx)
    );
  `);
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value);
  }
  return new Uint8Array(value);
}

export function openOutbox(stateDir = defaultStateDir()) {
  if (typeof stateDir !== 'string' || !stateDir.trim()) {
    throw new Error('stateDir must be a non-empty string');
  }
  const dir = resolve(stateDir.trim());
  const dbPath = join(dir, OUTBOX_DB_NAME);

  const prevUmask = process.umask(0o077);
  let db;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) throw new Error('Use a dedicated, non-symlink STATE_DIR');
    if (dir === resolve('/') || dir === homedir() || dir === process.cwd())
      throw new Error('Use a dedicated STATE_DIR');
    chmodSync(dir, 0o700);

    if (existsSync(dbPath)) {
      const st = lstatSync(dbPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error('Outbox database file must be a regular non-symlink file');
      }
    }

    db = new DatabaseSync(dbPath, { timeout: BUSY_TIMEOUT_MS });
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    initSchema(db);

    tightenFileMode(dbPath);
    tightenFileMode(`${dbPath}-wal`);
    tightenFileMode(`${dbPath}-shm`);
  } catch (err) {
    try {
      db?.close();
    } catch {
      // Ignore close errors during failed initialization.
    }
    throw err;
  } finally {
    process.umask(prevUmask);
  }

  let closed = false;
  const ensureOpen = () => {
    if (closed) throw new Error('Outbox is closed');
  };

  const stmtPending = db.prepare(
    `SELECT dedupe_key, event_json
     FROM outbox
     WHERE state = 'pending' AND
       (? IS NULL OR json_extract(event_json,'$.project') IN (SELECT value FROM json_each(?)))
     ORDER BY seq ASC
     LIMIT ?`,
  );
  const stmtMedia = db.prepare(
    `SELECT mime_type, body
     FROM media
     WHERE dedupe_key = ?
     ORDER BY idx ASC`,
  );
  const stmtSelectByKey = db.prepare(
    `SELECT dedupe_key, client_id, idempotency_key, state, card_id, event_json, result_json,
            created_at, uploaded_at, resolved_at
     FROM outbox
     WHERE dedupe_key = ?`,
  );
  const stmtInsertOutbox = db.prepare(
    `INSERT INTO outbox (dedupe_key, client_id, idempotency_key, state, event_json, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
  );
  const stmtInsertMedia = db.prepare(
    `INSERT INTO media (dedupe_key, idx, mime_type, body)
     VALUES (?, ?, ?, ?)`,
  );
  const stmtMarkUploaded = db.prepare(
    `UPDATE outbox
     SET state = 'uploaded', card_id = ?, uploaded_at = ?
     WHERE dedupe_key = ? AND state = 'pending'`,
  );
  const stmtResolve = db.prepare(
    `UPDATE outbox
     SET state = 'resolved', result_json = ?, resolved_at = ?
     WHERE dedupe_key = ? AND card_id = ? AND state = 'uploaded'`,
  );

  function pending(limit = 5, projects = ['*']) {
    ensureOpen();
    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error('limit must be a non-negative integer');
    }
    if (limit === 0) return [];
    const allow = projects.includes('*') ? null : JSON.stringify(projects);
    const rows = stmtPending.all(allow, allow, limit);
    return rows.map((row) => ({
      event: JSON.parse(row.event_json),
      media: stmtMedia.all(row.dedupe_key).map((m) => ({
        body: toUint8Array(m.body),
        type: m.mime_type,
      })),
    }));
  }

  function markUploaded(dedupeKey, cardId) {
    ensureOpen();
    if (typeof dedupeKey !== 'string' || !HEX64_RE.test(dedupeKey)) return false;
    if (typeof cardId !== 'string' || !cardId.trim() || cardId.length > LIMITS.cardId) {
      return false;
    }
    const existing = stmtSelectByKey.get(dedupeKey);
    if (!existing) return false;
    if (existing.card_id !== null) {
      return existing.card_id === cardId;
    }
    const now = new Date().toISOString();
    try {
      const info = stmtMarkUploaded.run(cardId, now, dedupeKey);
      return info.changes === 1;
    } catch (err) {
      if (String(err?.code || '').startsWith('SQLITE_CONSTRAINT')) return false;
      throw err;
    }
  }

  function resolveItem(dedupeKey, cardId, result) {
    ensureOpen();
    if (typeof dedupeKey !== 'string' || !HEX64_RE.test(dedupeKey)) return false;
    if (typeof cardId !== 'string' || !cardId.trim() || cardId.length > LIMITS.cardId) {
      return false;
    }
    const existing = stmtSelectByKey.get(dedupeKey);
    if (!existing) return false;
    if (existing.card_id === null || existing.card_id !== cardId) return false;
    if (existing.state === 'resolved') return true;

    const event = JSON.parse(existing.event_json);
    const normalized = validateResult(event, result);
    const now = new Date().toISOString();
    const info = stmtResolve.run(JSON.stringify(normalized), now, dedupeKey, cardId);
    if (info.changes === 1) return true;
    const after = stmtSelectByKey.get(dedupeKey);
    return after?.state === 'resolved' && after.card_id === cardId;
  }

  function enqueue({ clientId, idempotencyKey = null, event, media = [] }) {
    ensureOpen();
    const ns = normalizeClientId(clientId);
    const cleanMedia = assertMediaArray(media);
    const cleanEvent = validateEvent(event, cleanMedia.length);
    const cleanIdem =
      idempotencyKey === null || idempotencyKey === undefined
        ? null
        : String(idempotencyKey).trim() || null;

    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = stmtSelectByKey.get(cleanEvent.dedupe_key);
      if (existing) {
        db.exec('COMMIT');
        return {
          created: false,
          row: existing,
          event: JSON.parse(existing.event_json),
          result: existing.result_json ? JSON.parse(existing.result_json) : null,
        };
      }
      stmtInsertOutbox.run(
        cleanEvent.dedupe_key,
        ns,
        cleanIdem,
        JSON.stringify(cleanEvent),
        cleanEvent.created_at,
      );
      for (let i = 0; i < cleanMedia.length; i++) {
        stmtInsertMedia.run(cleanEvent.dedupe_key, i, cleanMedia[i].type, cleanMedia[i].body);
      }
      const inserted = stmtSelectByKey.get(cleanEvent.dedupe_key);
      db.exec('COMMIT');
      return {
        created: true,
        row: inserted,
        event: cleanEvent,
        result: null,
      };
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error if transaction already rolled back.
      }
      throw err;
    }
  }

  function getStatus({ clientId, dedupeKey }) {
    ensureOpen();
    const ns = normalizeClientId(clientId);
    if (typeof dedupeKey !== 'string' || !HEX64_RE.test(dedupeKey)) return null;
    const row = stmtSelectByKey.get(dedupeKey);
    if (!row || row.client_id !== ns) return null;
    return {
      row,
      event: JSON.parse(row.event_json),
      result: row.result_json ? JSON.parse(row.result_json) : null,
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    pending,
    markUploaded,
    resolve: resolveItem,
    close,
    enqueue,
    getStatus,
  };
}
