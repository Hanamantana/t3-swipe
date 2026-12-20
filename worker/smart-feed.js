import { cardFromRow } from './interaction.js';
import { clock, visible, compare, details } from './catalog.js';
import { preferences, readSettings } from './preferences.js';

// Provider settings invalidate inference. Age, boosts and grouping are cheap read-time changes.
async function signature(fields) {
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export async function versions(settings) {
  const p = settings.priority;
  const [priority, summary] = await Promise.all([
    p.enabled ? signature(['priority-2', p.url, p.model, p.instructions]) : null,
    settings.enabled
      ? signature([
          'summary-2',
          settings.url,
          settings.model,
          settings.limit,
          settings.summaryInstructions,
        ])
      : null,
  ]);
  return { priority, summary };
}

const fields = `e.id,e.title,e.project,e.branch,e.status,e.url,e.summary,e.subtitle,e.created_at,
  e.interaction,e.review,e.media_count`;

function fallbackReason(status, tier) {
  return tier === 1
    ? 'error'
    : status === 'pending_question'
      ? 'question'
      : status === 'pr_ready'
        ? 'review'
        : 'routine';
}

function rank(row, settings, keys, now) {
  if (!keys.priority || row.tier === 3) return null;
  const p = settings.priority;
  const predicted = row.priority === keys.priority && row.confidence >= 0.4 && !row.delivery;
  const score = predicted ? row.score : null;
  const age = Math.max(0, Math.floor((now - Math.floor(Date.parse(row.date) / 1000)) / 3600));
  const boost = Object.hasOwn(p.projects, row.project) ? p.projects[row.project] : 0;
  const base =
    row.tier === 0
      ? 50 + Math.floor((score ?? 60) / 2)
      : row.tier === 1
        ? Math.max(35, score ?? 60)
        : (score ?? (row.status === 'pr_ready' ? 32 : 15));
  const bonus =
    row.tier === 0
      ? Math.min(20, Math.floor(age / 3))
      : row.tier === 1
        ? Math.min(10, Math.floor(age / 6))
        : 0;
  return Math.min(100, Math.max(0, base + boost + bonus));
}

function present(data, row, settings, keys) {
  const { priority_json, attempt, failure_reason, ...card } = data;
  const event = cardFromRow({
    ...card,
    delivery: row.delivery,
    historyCount: row.historyCount,
  });
  if (row.delivery === 'failed' || row.delivery === 'uncertain') {
    const stale = !!row.superseded || failure_reason === 'stale';
    event.recovery = { attempt, stale, canRetry: !stale && row.delivery === 'failed' };
  }
  if (!settings.enabled) event.subtitle = null;
  if (row.rank !== null) {
    const prediction =
      !row.delivery && row.priority === keys.priority && row.confidence >= 0.4 && priority_json;
    event.priority = {
      ...(prediction
        ? JSON.parse(prediction)
        : { source: 'fallback', confidence: null, reason: fallbackReason(row.status, row.tier) }),
      score: row.rank,
    };
  }
  return event;
}

// The validator describes only the last 150 cards, with no titles or thread
// identifiers. Only a client that explicitly opts in may receive ID references.
export async function feedPage(db, previous = '', delta = false, retries = 2) {
  const state = await clock(db);
  if (previous?.startsWith('W/')) previous = previous.slice(2);
  const prefix = `"f2.${state.settings_version}.`;
  const parts =
    previous?.startsWith(prefix) && previous.endsWith('"')
      ? previous.slice(prefix.length, -1).split('.')
      : [];
  if (Number(parts[0]) === state.version && Number(parts[1]) > state.now) return { etag: previous };
  const settings = readSettings(state);
  const keys = await versions(settings);
  const known = new Set(delta ? parts.slice(2) : []);
  const rows = await visible(db, settings.grouping);
  let expires = Number.MAX_SAFE_INTEGER;
  for (const row of rows) {
    row.rank = rank(row, settings, keys, state.now);
    if (row.rank !== null && row.tier < 2 && row.rank < 100) {
      const start = Math.floor(Date.parse(row.date) / 1000);
      const step = row.tier === 0 ? 10800 : 21600;
      const age = Math.max(0, state.now - start);
      if (age < 216000) expires = Math.min(expires, start + (1 + Math.floor(age / step)) * step);
    }
  }
  rows.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compare(a, b));
  const top = rows.slice(0, 150);
  const stamps = top.map((row) => {
    row.historyCount = settings.grouping && !row.superseded ? row.older : 0;
    return [
      row.slot,
      row.changed ?? state.version,
      row.historyCount,
      Number(!!row.superseded),
      row.rank ?? '',
    ].join('-');
  });
  const etag = prefix + [state.version, expires, ...stamps].join('.') + '"';
  const needed = top.filter((row, i) => !known.has(stamps[i]));
  const { version, byId } = await details(
    db,
    needed,
    `${fields},e.priority_json,coalesce(a.retry_id,a.id) AS attempt,a.failure_reason,
    CASE WHEN a.answer IS NULL THEN a.kind ELSE 'answer' END AS decision_kind`,
    'LEFT JOIN actions a ON a.event_id=e.id',
  );
  if (version !== state.version) {
    if (retries) return feedPage(db, previous, delta, retries - 1);
    throw new Response(null, { status: 503 });
  }
  const events = top.map((row, i) =>
    known.has(stamps[i]) ? row.id : present(byId.get(row.id), row, settings, keys),
  );
  return { events, etag };
}

export async function feed(db) {
  return (await feedPage(db)).events;
}

export async function history(db, id) {
  const { results } = await db
    .prepare(
      `
    SELECT e.id,e.title,e.status,e.created_at,e.summary,e.url,a.delivery
    FROM events e JOIN events head ON head.id=? AND e.thread_key=head.thread_key
    LEFT JOIN actions a ON a.event_id=e.id
    WHERE e.retired=0 AND head.retired=0
      AND (e.created_at,e.rowid)<(head.created_at,head.rowid)
      AND (a.dismissed_at IS NOT NULL OR coalesce(a.delivery,'') NOT IN ('uncertain','queued'))
    ORDER BY e.created_at DESC,e.rowid DESC`,
    )
    .bind(id)
    .all();
  return results;
}

export async function work(db, projects = null, retries = 2) {
  const state = await clock(db);
  const settings = readSettings(state);
  const keys = await versions(settings);
  if (!keys.priority && !keys.summary) return { jobs: [], version: state.version };
  const allowed = projects && new Set(projects);
  const candidates = (await visible(db, settings.grouping, true))
    .filter((row) => !row.delivery && (!allowed || allowed.has(row.project)))
    .sort(compare);
  const selected = [];
  let retryAfter = null;
  function due(wanted, actual, retry) {
    if (!wanted) return false;
    if (wanted !== actual || (retry !== null && retry <= state.now)) return true;
    if (retry !== null) retryAfter = Math.min(retryAfter ?? Infinity, retry - state.now);
    return false;
  }
  for (const row of candidates.slice(0, 150)) {
    row.rate = due(keys.priority, row.priority, row.retryP);
    row.summarize =
      !row.interactive &&
      row.status !== 'pending_question' &&
      due(keys.summary, row.summary, row.retryS);
    if (row.rate || row.summarize) selected.push(row);
    if (selected.length === 6) break;
  }
  const { version, byId } = await details(
    db,
    selected,
    `e.id,e.dedupe_key,e.title,e.project,e.status,e.summary,e.review,e.interaction,e.revision,e.thread_key,e.created_at`,
  );
  if (version !== state.version) {
    if (retries) return work(db, projects, retries - 1);
    throw new Response(null, { status: 503 });
  }
  const results = selected.map(({ id, slot, rate, summarize, tier }) => ({
    ...byId.get(id),
    slot,
    rate,
    summarize,
    tier,
  }));
  const jobs = await Promise.all(
    results.map(
      async ({
        id,
        dedupe_key,
        revision,
        slot,
        rate,
        summarize,
        review,
        interaction,
        thread_key,
        tier,
        ...event
      }) => {
        const previous =
          summarize && thread_key
            ? (
                await db
                  .prepare(
                    `SELECT status,summary,created_at FROM events WHERE thread_key=? AND retired=0
       AND (created_at,rowid)<(?,?)
       ORDER BY created_at DESC,rowid DESC LIMIT 3`,
                  )
                  .bind(thread_key, event.created_at, slot)
                  .all()
              ).results
            : [];
        return {
          id,
          dedupe_key,
          revision,
          rate: !!rate,
          summarize: !!summarize,
          event: {
            ...event,
            previous,
            review: review && JSON.parse(review),
            interaction: interaction && JSON.parse(interaction),
          },
        };
      },
    ),
  );
  return {
    jobs,
    settings,
    keys,
    version,
    workVersion: state.workVersion,
    actionVersion: state.actionVersion,
    overflow: candidates.length > 150,
    retryAfter,
    exhausted: selected.length < 6,
  };
}

const nextActions = new Set(['reply', 'fix', 'review', 'none', 'wait', 'unknown']);
const reasons = new Set(['urgent', 'blocked', 'risk', 'review', 'routine', 'question', 'error']);
function validPrediction(value) {
  return (
    value &&
    Number.isInteger(value.score) &&
    value.score >= 0 &&
    value.score <= 100 &&
    Number.isFinite(value.confidence) &&
    value.confidence >= 0 &&
    value.confidence <= 1 &&
    reasons.has(value.reason) &&
    ['decisions', 'chat'].includes(value.source)
  );
}

export async function saveInsights(db, body) {
  const settings = await preferences(db);
  const keys = await versions(settings);
  if (!body?.keys || !Array.isArray(body.results) || body.results.length > 6) return false;
  const batch = [];
  for (const result of body.results) {
    if (!result || typeof result.id !== 'string' || !Number.isInteger(result.revision)) return false;
    const { id, revision, priority, summary } = result;
    const assignments = [],
      values = [];
    if (priority !== undefined && keys.priority && body.keys.priority === keys.priority) {
      if (priority !== null && !validPrediction(priority)) return false;
      const data =
        priority &&
        JSON.stringify({
          score: priority.score,
          reason: priority.reason,
          source: priority.source,
          confidence: priority.confidence,
          ...(nextActions.has(priority.nextAction) &&
          Number.isFinite(priority.actionConfidence) &&
          priority.actionConfidence >= 0 &&
          priority.actionConfidence <= 1
            ? { nextAction: priority.nextAction, actionConfidence: priority.actionConfidence }
            : {}),
        });
      assignments.push(`priority_json=?,priority_key=?,
        priority_retry=CASE WHEN ? THEN NULL ELSE unixepoch()+1800 END`);
      values.push(data, keys.priority, Number(!!priority));
    }
    const hasPriority = assignments.length > 0;
    const canSummarize = "interaction IS NULL AND status!='pending_question'";
    if (summary && keys.summary && body.keys.summary === keys.summary) {
      if (
        !['model', 'fallback', 'original'].includes(summary.source) ||
        (summary.text !== null &&
          (typeof summary.text !== 'string' || summary.text.length > settings.limit))
      )
        return false;
      // A mixed result may still rate a protected card. Leave all three
      // summary fields untouched in that case, including any retry deadline.
      assignments.push(`subtitle=CASE WHEN ${canSummarize} THEN ? ELSE subtitle END,
        summary_key=CASE WHEN ${canSummarize} THEN ? ELSE summary_key END,
        summary_retry=CASE WHEN NOT (${canSummarize}) THEN summary_retry
          WHEN ? THEN unixepoch()+1800 ELSE NULL END`);
      values.push(summary.text, keys.summary, Number(summary.source === 'fallback'));
    }
    if (assignments.length) {
      // One projection update per card even when both providers finished.
      const summaryGuard = hasPriority ? '' : ` AND ${canSummarize}`;
      batch.push(
        db
          .prepare(
            `UPDATE events SET ${assignments.join(',')}
        WHERE id=? AND revision=? AND retired=0${summaryGuard} RETURNING id`,
          )
          .bind(...values, id, revision),
      );
    }
  }
  const writes = batch.length ? await db.batch(batch) : [];
  // Every committed row advances feed_clock exactly once. An ignored stale
  // result must never count as a successful acknowledgement.
  return { ok: true, applied: writes.reduce((n, r) => n + r.results.length, 0) };
}
