import { webLink } from '../worker/public/thread-links.js';
import { openOutbox } from '../mcp/outbox.js';
import { questionFingerprint } from './questions.js';
import { endpoints } from './summarize.js';
import { priorityProviders } from './priority.js';
import { enrich } from './enrich.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openSource, snapshot, pendingQuestionContext } from './source.js';
import { journal, deliver, recordFingerprint } from './delivery.js';
import { makeCover } from './covers.js';

export function api(cfg) {
  const url = new URL(cfg.WORKER_URL);
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('Use HTTPS');
  if (!cfg.BRIDGE_TOKEN || cfg.BRIDGE_TOKEN.length < 16) throw Error('Configure BRIDGE_TOKEN');
  return async (path, body) => {
    const res = await fetch(url.origin + '/api/bridge/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + cfg.BRIDGE_TOKEN },
      body,
      signal: AbortSignal.timeout(25000),
      redirect: 'error',
    });
    if (!res.ok) throw Error('Worker HTTP ' + res.status);
    return res.json();
  };
}

async function publish(card, media, cfg, call) {
  const files = media.length ? media : [await makeCover(card, cfg)];
  const form = new FormData();
  form.set('event', JSON.stringify(card));
  for (const { body, type } of files) form.append('media', new Blob([body], { type }), 'cover');
  const { id } = await call('events', form);
  return id;
}

export async function upload(event, cfg, call, state, settings, db) {
  const { thread, sourceText, ...card } = event;
  const key = card.dedupe_key;
  const known = state.prepare('SELECT card FROM sent WHERE key=?').get(key);
  if (known && card.review) {
    const review = JSON.stringify(card.review);
    if (state.prepare('SELECT review FROM review_cache WHERE key=?').get(key)?.review !== review) {
      await call(
        'review',
        JSON.stringify({ id: known.card, key, review: card.review, created_at: card.created_at }),
      );
      state.prepare('INSERT OR REPLACE INTO review_cache VALUES(?,?)').run(key, review);
    }
  }
  const question = card.interaction?.source === 'native';
  if (known && (!question || state.prepare('SELECT 1 FROM question_fingerprints WHERE key=?').get(key)))
    return;
  let context;
  if (question) {
    context = pendingQuestionContext(db, cfg, thread, key);
    if (!context || questionFingerprint(context.interaction) !== questionFingerprint(card.interaction))
      return;
  }

  const id = await publish(card, [], cfg, call);
  state.prepare('INSERT OR IGNORE INTO sent VALUES(?,?,?)').run(key, thread, id);
  if (card.review)
    state
      .prepare('INSERT OR REPLACE INTO review_cache VALUES(?,?)')
      .run(key, JSON.stringify(card.review));
  if (question) recordFingerprint(state, key, card.interaction, context.rawFingerprint);
  return id;
}

export async function publishOutbox(outbox, cfg, call) {
  const projects = cfg.PROJECTS.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  let count = 0;
  for (const { event, media } of outbox.pending(5, projects)) {
    const url = webLink(event.url, { environment: cfg.T3_ENVIRONMENT }) || '';
    const id = await publish({ ...event, url }, media, cfg, call);
    if (!outbox.markUploaded(event.dedupe_key, id)) throw Error('Outbox binding mismatch');
    count++;
  }
  return count;
}

function resolveMcp(action, outbox) {
  if (!outbox || !['answer', 'skip'].includes(action.kind)) return 'failed';
  const result = action.kind === 'skip' ? { dismissed: true } : action.answer;
  try {
    if (!outbox.resolve(action.dedupe_key, action.event_id, result)) return 'failed';
    return action.kind === 'skip' ? 'skipped' : 'delivered';
  } catch (error) {
    if (error.code?.startsWith('ERR_SQLITE')) throw error;
    return 'failed';
  }
}

export async function receive(call, state, db, cfg, outbox) {
  const { actions, settings } = await call('actions');
  for (const action of actions) {
    const delivery =
      action.source === 'mcp' ? resolveMcp(action, outbox) : await deliver(action, state, db, cfg);
    // No local receipt means preflight rejected a missing or changed target.
    const stale =
      delivery === 'failed' &&
      action.source !== 'mcp' &&
      !state.prepare('SELECT 1 FROM receipts WHERE id=?').get(action.id);
    await call(
      'actions/' + encodeURIComponent(action.id) + '/ack',
      JSON.stringify({ delivery, reason: stale ? 'stale' : undefined }),
    );
    console.log('Decision:', delivery);
  }
  return settings;
}

async function run(cfg) {
  process.umask(0o077);
  if (!cfg.PROJECTS?.trim()) throw Error('Set PROJECTS to project titles or *');
  const interval = Number(cfg.POLL_SECONDS || 15) * 1000;
  const backfill = Number(cfg.BACKFILL_MINUTES || 30) * 60000;
  if (!Number.isFinite(interval) || interval < 5000 || !Number.isFinite(backfill) || backfill < 0)
    throw Error('Invalid interval');
  const dir = cfg.STATE_DIR || join(homedir(), '.config', 't3-swipe');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = openSource(cfg);
  const state = journal(join(dir, 'bridge.sqlite'));
  const outbox = openOutbox(dir);
  const call = api(cfg);
  let lastPending;
  console.log('Bridge ready, delivery:', cfg.DRY_RUN === 'false' ? 'live' : 'dry run');
  const initial = new Date(Date.now() - backfill).toISOString();
  let published = false;
  let enrichment;
  do {
    try {
      const settings = await receive(call, state, db, cfg, outbox);
      if (!published) {
        await call(
          'providers',
          JSON.stringify({
            ...endpoints(cfg),
            priorityProviders: priorityProviders(cfg),
            priorityDefault: cfg.PRIORITY_ENABLED === 'true',
          }),
        );
        published = true;
      }
      const since = state.prepare('SELECT since FROM cursor WHERE id=1').get()?.since || initial;
      const next = new Date(Date.now() - 60000).toISOString();
      // T3 can sync PRs without advancing thread.updated_at. Watch the last
      // 150 published threads by ID instead of parsing every workspace thread.
      const watched = state
        .prepare('SELECT thread FROM sent GROUP BY thread ORDER BY max(rowid) DESC LIMIT 150')
        .all();
      const events = snapshot(
        db,
        cfg,
        since,
        null,
        watched.map((row) => row.thread),
      );
      const pending = events.filter((e) => e.interaction?.source === 'native');
      const sync = JSON.stringify({ keys: pending.map((e) => e.dedupe_key).sort() });
      if (lastPending !== sync) {
        await call('questions/sync', sync);
        lastPending = sync;
      }
      let count = 0;
      for (const event of pending) {
        if (await upload(event, cfg, call, state, settings, db)) count++;
      }
      try {
        count += await publishOutbox(outbox, cfg, call);
      } catch (err) {
        console.error('MCP upload failed', err.code || err.name);
        if (process.argv.includes('--once')) process.exitCode = 1;
      }
      for (const event of events) {
        if (!event.interaction && (await upload(event, cfg, call, state, settings, db))) count++;
      }
      state.prepare('INSERT OR REPLACE INTO cursor VALUES(1,?)').run(next);
      if (count) console.log('Uploaded cards:', count);
      // The next action poll must not wait for a model or a provider retry.
      if (
        !enrichment &&
        (settings?.priority?.enabled || settings?.enabled || process.argv.includes('--once'))
      ) {
        enrichment = enrich(call, cfg, events)
          .catch((err) => {
            console.warn('Feed processing failed', err.code || err.name);
            if (process.argv.includes('--once')) process.exitCode = 1;
          })
          .finally(() => {
            enrichment = undefined;
          });
      }
    } catch (err) {
      console.error(
        /^Worker HTTP \d+$/.test(err.message) ? err.message : 'Sync failed: ' + (err.code || err.name),
      );
      if (process.argv.includes('--once')) process.exitCode = 1;
    }
    if (process.argv.includes('--once')) {
      await enrichment;
      break;
    }
    await delay(interval);
  } while (true);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await run(process.env);
