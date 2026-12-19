import { cardFromRow } from './interaction.js';
import { preferences } from './preferences.js';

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

// Superseded failures belong in the thread history. Queued and ambiguous
// attempts stay visible until confirmed or explicitly dismissed.
const timeline = `WITH timeline AS (
  SELECT e.id, e.created_at, e.status, e.thread_key,
    CASE WHEN a.dismissed_at IS NULL THEN a.delivery ELSE 'skipped' END AS delivery,
    coalesce(a.retry_id,a.id) AS attempt,a.failure_reason,
    CASE WHEN a.answer IS NULL THEN a.kind ELSE 'answer' END AS decision_kind,
    CASE WHEN a.dismissed_at IS NOT NULL THEN 3 WHEN a.delivery IN ('failed','uncertain') THEN 1
         WHEN a.id IS NOT NULL THEN 3
         WHEN e.status='pending_question' THEN 0
         WHEN e.status='error' THEN 1 ELSE 2 END AS tier,
    row_number() OVER (PARTITION BY coalesce(e.thread_key,e.id)
      ORDER BY e.created_at DESC,e.rowid DESC) AS position,
    count(*) FILTER (WHERE (a.dismissed_at IS NOT NULL OR coalesce(a.delivery,'') NOT IN ('uncertain','queued')))
      OVER (PARTITION BY coalesce(e.thread_key,e.id) ORDER BY e.created_at DESC,e.rowid DESC
        ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING) AS older
  FROM events e LEFT JOIN actions a ON a.event_id=e.id WHERE e.retired=0
), visible AS (
  SELECT * FROM timeline
  WHERE ?1=0 OR position=1 OR delivery IN ('uncertain','queued')
)`;

const fields = `e.id,e.title,e.project,e.branch,e.status,e.url,e.summary,e.subtitle,e.created_at,
  e.interaction,e.review,e.media_count`;

function fallbackReason(status, tier) {
  if (tier === 1) return 'error';
  return status === 'pending_question' ? 'question' : status === 'pr_ready' ? 'review' : 'routine';
}

export async function feed(db) {
  const settings = await preferences(db);
  const keys = await versions(settings);
  const { results } = await db
    .prepare(
      `${timeline}, ranked AS (
    SELECT v.*, CASE WHEN ?2=e.priority_key AND json_extract(e.priority_json,'$.confidence')>=0.4
      AND v.delivery IS NULL THEN e.priority_json END AS prediction,
      coalesce((SELECT value FROM json_each(?3) WHERE key=e.project),0) AS boost,
      max(0,(unixepoch()-unixepoch(v.created_at))/3600) AS age
    FROM visible v JOIN events e ON e.id=v.id
  ), scored AS (
    SELECT r.*, CASE WHEN ?2 IS NULL OR tier=3 THEN NULL ELSE
      min(100,max(0,
        CASE WHEN tier=0 THEN 50 + coalesce(json_extract(prediction,'$.score'),60)/2
          WHEN tier=1 THEN max(35,coalesce(json_extract(prediction,'$.score'),60))
          ELSE coalesce(json_extract(prediction,'$.score'),CASE WHEN status='pr_ready' THEN 32 ELSE 15 END)
        END
        + boost + CASE WHEN tier=0 THEN min(20,age/3) WHEN tier=1 THEN min(10,age/6) ELSE 0 END))
      END AS score
    FROM ranked r
  )
  SELECT ${fields},s.delivery,s.decision_kind,s.tier,s.score,s.prediction,
    s.attempt,s.failure_reason,s.position,
    CASE WHEN ?1 AND s.position=1 THEN s.older ELSE 0 END AS historyCount
  FROM scored s JOIN events e ON e.id=s.id
  ORDER BY s.score DESC,s.tier ASC,e.created_at DESC,e.id ASC LIMIT 150`,
    )
    .bind(Number(settings.grouping), keys.priority, JSON.stringify(settings.priority.projects))
    .all();
  return results.map(({ prediction, score, tier, attempt, failure_reason, position, ...row }) => {
    const event = cardFromRow(row);
    if (row.delivery === 'failed' || row.delivery === 'uncertain') {
      const stale = position > 1 || failure_reason === 'stale';
      event.recovery = {
        attempt,
        stale,
        canRetry: !stale && row.delivery === 'failed',
      };
    }
    if (!settings.enabled) event.subtitle = null;
    if (score !== null)
      event.priority = {
        ...(prediction
          ? JSON.parse(prediction)
          : {
              source: 'fallback',
              confidence: null,
              reason: fallbackReason(row.status, tier),
            }),
        score,
      };
    return event;
  });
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

export async function work(db, projects = null) {
  const settings = await preferences(db);
  const keys = await versions(settings);
  if (!keys.priority && !keys.summary) return { jobs: [] };
  const { results } = await db
    .prepare(
      `${timeline}, candidates AS (
    SELECT e.id,e.dedupe_key,e.title,e.project,e.status,e.summary,e.review,e.interaction,e.revision,e.thread_key,
      v.tier,e.created_at,
      (?2 IS NOT NULL AND (e.priority_key IS NOT ?2 OR e.priority_retry<=unixepoch())) AS rate,
      (?3 IS NOT NULL AND e.interaction IS NULL AND v.status!='pending_question'
        AND (e.summary_key IS NOT ?3 OR e.summary_retry<=unixepoch())) AS summarize
    FROM visible v JOIN events e ON e.id=v.id WHERE v.delivery IS NULL
      AND (?4 IS NULL OR e.project IN (SELECT value FROM json_each(?4)))
    ORDER BY v.tier,e.created_at DESC,e.id ASC LIMIT 150
  )
  SELECT * FROM candidates WHERE rate OR summarize ORDER BY tier,created_at DESC LIMIT 6`,
    )
    .bind(Number(settings.grouping), keys.priority, keys.summary, projects && JSON.stringify(projects))
    .all();
  const jobs = await Promise.all(
    results.map(
      async ({
        id,
        dedupe_key,
        revision,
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
       AND (created_at,rowid)<(?,(SELECT rowid FROM events WHERE id=?))
       ORDER BY created_at DESC,rowid DESC LIMIT 3`,
                  )
                  .bind(thread_key, event.created_at, id)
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
  return { jobs, settings, keys };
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
      batch.push(
        db
          .prepare(
            `UPDATE events SET priority_json=?,priority_key=?,
        priority_retry=CASE WHEN ? THEN NULL ELSE unixepoch()+1800 END
        WHERE id=? AND revision=? AND retired=0`,
          )
          .bind(data, keys.priority, Number(!!priority), id, revision),
      );
    }
    if (summary && keys.summary && body.keys.summary === keys.summary) {
      if (
        !['model', 'fallback', 'original'].includes(summary.source) ||
        (summary.text !== null &&
          (typeof summary.text !== 'string' || summary.text.length > settings.limit))
      )
        return false;
      batch.push(
        db
          .prepare(
            `UPDATE events SET subtitle=?,summary_key=?,
        summary_retry=CASE WHEN ? THEN unixepoch()+1800 ELSE NULL END
        WHERE id=? AND revision=? AND retired=0 AND interaction IS NULL AND status!='pending_question'`,
          )
          .bind(summary.text, keys.summary, Number(summary.source === 'fallback'), id, revision),
      );
    }
  }
  if (batch.length) await db.batch(batch);
  return true;
}
