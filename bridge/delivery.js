import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { snapshot } from './source.js';

export function journal(path) {
  const db = new DatabaseSync(path, { timeout: 3000 });
  db.exec(`CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY,thread TEXT NOT NULL,card TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY,delivery TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY, since TEXT NOT NULL);`);
  return db;
}

function sendMessage(thread, text, cfg) {
  const args = ['thread', 'send'];
  if (cfg.T3_HOME) args.push('--base-dir', cfg.T3_HOME);
  args.push(thread, '-');
  const { status } = spawnSync(cfg.T3_BIN || 't3', args, {
    input: text,
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 30000,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, LANG: process.env.LANG },
  });
  if (status !== 0) throw Error('T3 did not confirm receipt');
}

export async function deliver(action, state, db, cfg, send = sendMessage) {
  const { id, kind, text, event_id, dedupe_key } = action;
  const receipt = () => state.prepare('SELECT delivery FROM receipts WHERE id=?').get(id)?.delivery;
  const previous = receipt();
  if (previous) return previous;
  const ref = state.prepare('SELECT thread FROM sent WHERE key=? AND card=?').get(dedupe_key, event_id);
  if (!ref) return 'failed';
  if (kind === 'skip' && !cfg.SKIP_TEXT) return 'skipped';
  const [current] = snapshot(db, cfg, '', ref.thread);
  if (current?.dedupe_key !== dedupe_key) return 'failed';
  if (current.status === 'pending_question' && kind !== 'comment') return 'failed';
  const message =
    kind === 'skip'
      ? cfg.SKIP_TEXT
      : kind === 'approve'
        ? cfg.APPROVE_TEXT || 'Продолжай'
        : kind === 'comment'
          ? text
          : null;
  if (typeof message !== 'string' || !message.trim() || message.length > 2000) return 'failed';
  // Reserve before IPC. A crash after the CLI accepts the message must never cause a replay.
  const result = state
    .prepare('INSERT OR IGNORE INTO receipts VALUES(?,?)')
    .run(id, cfg.DRY_RUN === 'false' ? 'uncertain' : 'dry_run');
  if (!result.changes || cfg.DRY_RUN !== 'false') return receipt();
  try {
    await send(ref.thread, message, cfg);
  } catch {
    return 'uncertain';
  }
  state.prepare("UPDATE receipts SET delivery='delivered' WHERE id=?").run(id);
  return 'delivered';
}
