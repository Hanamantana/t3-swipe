import { respondUserInput, settleThread } from './settle.js';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { pendingQuestionContext, snapshot } from './source.js';
import { buildNativeAnswers, questionFingerprint } from './questions.js';

export function journal(path) {
  const db = new DatabaseSync(path, { timeout: 3000 });
  db.exec(`CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY,thread TEXT NOT NULL,card TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS review_cache (key TEXT PRIMARY KEY,review TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY,delivery TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY, since TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS question_fingerprints (key TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,raw_fingerprint TEXT);`);
  return db;
}

export function recordFingerprint(state, key, interactionOrFingerprint, rawFingerprint = null) {
  if (typeof key !== 'string' || !key) return false;
  const fingerprint =
    typeof interactionOrFingerprint === 'string'
      ? interactionOrFingerprint
      : questionFingerprint(interactionOrFingerprint);
  if (typeof fingerprint !== 'string' || !fingerprint) return false;
  const raw = typeof rawFingerprint === 'string' && rawFingerprint ? rawFingerprint : null;
  state
    .prepare(
      'INSERT OR REPLACE INTO question_fingerprints (key,fingerprint,raw_fingerprint) VALUES(?,?,?)',
    )
    .run(key, fingerprint, raw);
  return true;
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

export async function deliver(
  action,
  state,
  db,
  cfg,
  send = sendMessage,
  settle = settleThread,
  respond = respondUserInput,
) {
  const { id, kind, text, event_id, dedupe_key } = action;
  const receipt = () => state.prepare('SELECT delivery FROM receipts WHERE id=?').get(id)?.delivery;
  const previous = receipt();
  if (previous) return previous;
  const ref = state.prepare('SELECT thread FROM sent WHERE key=? AND card=?').get(dedupe_key, event_id);
  if (!ref) return 'failed';
  if (kind === 'skip' && !cfg.SKIP_TEXT) return 'skipped';

  const readAll = () => {
    const events = snapshot(db, cfg, '', ref.thread);
    // A generic CLI message could otherwise answer a different outstanding question.
    return events.some((e) => e.status === 'pending_question') ? [] : events;
  };
  const canSettle = (event) =>
    event &&
    ['turn_completed', 'pr_ready'].includes(event.status) &&
    (event.dedupe_key === dedupe_key || event.mergedKeys.includes(dedupe_key));
  const message = kind === 'comment' ? text : kind === 'skip' ? cfg.SKIP_TEXT : null;

  let questionCtx = null;
  let savedFp = null;
  let mappedAnswers = null;

  if (kind === 'answer') {
    savedFp = state
      .prepare('SELECT fingerprint,raw_fingerprint FROM question_fingerprints WHERE key=?')
      .get(dedupe_key);
    if (!savedFp?.fingerprint) return 'failed';
    questionCtx = pendingQuestionContext(db, cfg, ref.thread, dedupe_key);
    if (!questionCtx) return 'failed';
    if (questionFingerprint(questionCtx.interaction) !== savedFp.fingerprint) return 'failed';
    if (savedFp.raw_fingerprint && questionCtx.rawFingerprint !== savedFp.raw_fingerprint) {
      return 'failed';
    }
    mappedAnswers = buildNativeAnswers(questionCtx.rawQuestions, action.answer, {
      messageMode: questionCtx.messageMode,
    });
    if (!mappedAnswers) return 'failed';
  } else if (kind === 'approve') {
    const current = readAll().find(canSettle);
    if (!canSettle(current)) return 'failed';
    if (current.settled) return 'delivered';
  } else if (kind === 'comment' || kind === 'skip') {
    const current = readAll().find((event) => event.dedupe_key === dedupe_key);
    if (!current || current.status === 'pending_question') return 'failed';
    if (typeof message !== 'string' || !message.trim() || message.length > 2000) return 'failed';
  } else {
    return 'failed';
  }

  // Reserve before IPC. A crash after the CLI accepts the message must never cause a replay.
  const result = state
    .prepare('INSERT OR IGNORE INTO receipts VALUES(?,?)')
    .run(id, cfg.DRY_RUN === 'false' ? 'uncertain' : 'dry_run');
  if (!result.changes || cfg.DRY_RUN !== 'false') return receipt();
  let status = 'delivered';
  try {
    if (kind === 'answer') {
      const stillCurrent = () => {
        const fresh = pendingQuestionContext(db, cfg, ref.thread, dedupe_key);
        if (!fresh) return false;
        if (fresh.requestId !== questionCtx.requestId) return false;
        if (fresh.rawFingerprint !== questionCtx.rawFingerprint) return false;
        if (questionFingerprint(fresh.interaction) !== savedFp.fingerprint) return false;
        if (savedFp.raw_fingerprint && fresh.rawFingerprint !== savedFp.raw_fingerprint) {
          return false;
        }
        return true;
      };
      status = await respond(ref.thread, cfg, id, questionCtx.requestId, mappedAnswers, stillCurrent);
    } else if (kind === 'approve') {
      status = await settle(ref.thread, cfg, id, () => Boolean(readAll().find(canSettle)));
    } else {
      await send(ref.thread, message, cfg);
    }
  } catch {
    return 'uncertain';
  }
  state.prepare('UPDATE receipts SET delivery=? WHERE id=?').run(status, id);
  return status;
}
