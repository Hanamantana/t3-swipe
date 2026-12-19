import { cleanLine, cleanSummary } from './text.js';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildInteraction, computeRawQuestionFingerprint, summarizeInteraction } from './questions.js';

export function openSource(cfg) {
  const base = cfg.T3_HOME || join(homedir(), '.t3');
  cfg.T3_ENVIRONMENT ||= readFileSync(join(base, 'userdata', 'environment-id'), 'utf8').trim();
  const db = new DatabaseSync(join(base, 'userdata', 'statev2.sqlite'), {
    readOnly: true,
    timeout: 3000,
  });
  db.exec('PRAGMA query_only=ON');
  return db;
}

export { cleanLine, cleanSummary } from './text.js';
const prefix = 'orchestration_v2_projection_';
const schemaCache = new WeakMap();

function tableColumns(db, table) {
  let cached = schemaCache.get(db);
  if (!cached) {
    cached = new Map();
    schemaCache.set(db, cached);
  }
  if (!cached.has(table)) {
    const cols = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name),
    );
    cached.set(table, cols);
  }
  return cached.get(table);
}

function keyFor(env, threadId, kind, version) {
  return createHash('sha256')
    .update(JSON.stringify([env, threadId, kind, version]))
    .digest('hex');
}

function parseJson(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function projectAllowlist(cfg) {
  return (cfg.PROJECTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isThreadAllowed(row, t, projects) {
  if (!projects.includes('*') && !projects.includes(row.project)) return false;
  if (t.lineage?.relationshipToParent === 'subagent' || row.thread_id.startsWith('-')) return false;
  return true;
}

function extractReview(pullRequests, primaryPr = null) {
  if (!Array.isArray(pullRequests) || pullRequests.length === 0) return null;
  const candidate =
    primaryPr ||
    pullRequests
      .filter(
        (p) =>
          p?.snapshot &&
          typeof p.snapshot.state === 'string' &&
          Number.isInteger(p.number) &&
          p.number > 0,
      )
      .sort((a, b) => {
        const aOpen = a.snapshot.state === 'open' ? 1 : 0;
        const bOpen = b.snapshot.state === 'open' ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        const aStamp = a.snapshot.updatedAt || a.linkedAt || '';
        const bStamp = b.snapshot.updatedAt || b.linkedAt || '';
        return String(bStamp).localeCompare(String(aStamp));
      })[0];
  if (!candidate?.snapshot || typeof candidate.snapshot !== 'object') return null;
  const snap = candidate.snapshot;
  const review = {};
  if (typeof snap.state === 'string' && snap.state.trim()) {
    review.state = cleanLine(snap.state, 32);
  }
  if (Number.isInteger(candidate.number) && candidate.number > 0) {
    review.number = candidate.number;
  }
  if (typeof snap.checksState === 'string' && snap.checksState.trim()) {
    review.checks = cleanLine(snap.checksState, 32);
  }
  for (const field of ['changedFiles', 'additions', 'deletions']) {
    if (Number.isInteger(snap[field]) && snap[field] >= 0) {
      review[field] = snap[field];
    }
  }
  if (typeof snap.reviewDecision === 'string' && snap.reviewDecision.trim()) {
    review.reviewDecision = cleanLine(snap.reviewDecision, 64);
  }
  const unresolved =
    Number.isInteger(snap.unresolvedComments) && snap.unresolvedComments >= 0
      ? snap.unresolvedComments
      : Number.isInteger(candidate.unresolvedComments) && candidate.unresolvedComments >= 0
        ? candidate.unresolvedComments
        : null;
  if (unresolved !== null) {
    review.unresolvedComments = unresolved;
  }
  return Object.keys(review).length > 0 ? review : null;
}

function makeStatements(db) {
  const reqCols = tableColumns(db, `${prefix}runtime_requests`);
  const itemCols = tableColumns(db, `${prefix}turn_items`);
  const hasReqNode = reqCols.has('node_id');
  const hasReqPayload = reqCols.has('payload_json');
  const hasItemNode = itemCols.has('node_id');
  const hasItemRun = itemCols.has('run_id');
  const hasItemOrdinal = itemCols.has('ordinal');

  const reqSelect = [
    'runtime_request_id',
    'created_at',
    'kind',
    hasReqNode ? 'node_id' : 'NULL AS node_id',
    hasReqPayload ? 'payload_json' : 'NULL AS payload_json',
  ].join(',');

  const useNodeMatch = hasReqNode && hasItemNode;
  const itemSelect = ['payload_json', hasItemRun ? 'run_id' : 'NULL AS run_id'].join(',');
  const itemWhere = useNodeMatch
    ? `thread_id=? AND node_id=? AND type='user_input_request' AND json_extract(payload_json,'$.requestId')=?`
    : `thread_id=? AND type='user_input_request' AND run_id=? AND json_extract(payload_json,'$.requestId')=?`;
  const itemOrder = hasItemOrdinal ? ' ORDER BY ordinal ASC LIMIT 1' : ' LIMIT 1';

  return {
    useNodeMatch,
    latest: db.prepare(
      `SELECT run_id,status,completed_at FROM ${prefix}runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1`,
    ),
    requests: db.prepare(
      `SELECT ${reqSelect} FROM ${prefix}runtime_requests WHERE thread_id=? AND status='pending'`,
    ),
    question: db.prepare(`SELECT ${itemSelect} FROM ${prefix}turn_items WHERE ${itemWhere}${itemOrder}`),
    last: db.prepare(
      `SELECT json_extract(payload_json,'$.text') AS text FROM ${prefix}messages WHERE run_id=? AND role='assistant' AND streaming=0 ORDER BY created_at DESC LIMIT 1`,
    ),
  };
}

function loadPendingUserInputs(stmts, threadId, latestRun, pendingRows) {
  const entries = [];
  for (const q of pendingRows) {
    if (q.kind !== 'user_input') continue;
    const reqPayload = parseJson(q.payload_json);
    const capabilityType = reqPayload?.responseCapability?.type ?? null;
    if (capabilityType === 'not_resumable') continue;

    const item = stmts.useNodeMatch
      ? q.node_id !== null
        ? stmts.question.get(threadId, q.node_id, q.runtime_request_id)
        : null
      : stmts.question.get(threadId, latestRun.run_id, q.runtime_request_id);
    if (!item) continue;

    const itemPayload = parseJson(item.payload_json);
    if (!itemPayload || !Array.isArray(itemPayload.questions)) continue;

    const messageMode = capabilityType === 'message' || itemPayload.responseMode === 'message';
    const itemRunId = item.run_id ?? latestRun.run_id;
    // Blocking (live) requests belong to the latest run; message-mode requests stay pending across turns.
    if (
      !messageMode &&
      item.run_id != null &&
      latestRun.run_id != null &&
      item.run_id !== latestRun.run_id
    ) {
      continue;
    }

    const interaction = buildInteraction(itemPayload.questions);
    if (!interaction) continue;

    entries.push({
      requestId: q.runtime_request_id,
      createdAt: q.created_at,
      runId: itemRunId,
      messageMode,
      responseCapabilityType: capabilityType,
      rawQuestions: itemPayload.questions,
      interaction,
    });
  }
  return entries;
}

function buildUrl(cfg, threadId) {
  return (
    (cfg.T3_LINK_PREFIX || 't3-thread://v2/' + cfg.T3_ENVIRONMENT + '/') +
    encodeURIComponent(threadId).replaceAll('%3A', ':')
  );
}

export function snapshot(db, cfg, since, threadId = null) {
  const projects = projectAllowlist(cfg);
  const threads = db
    .prepare(
      `SELECT t.thread_id,t.title,t.payload_json,p.title project
 FROM ${prefix}threads t JOIN projection_projects p ON t.project_id=p.project_id
 WHERE ${threadId ? 't.thread_id=?' : `(t.updated_at>=? OR t.thread_id IN (SELECT thread_id FROM ${prefix}runtime_requests WHERE status='pending' AND kind='user_input'))`}
 AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
    )
    .all(threadId || since);
  const stmts = makeStatements(db);
  const events = [];
  for (const row of threads) {
    const id = row.thread_id;
    const t = parseJson(row.payload_json);
    if (!t || !isThreadAllowed(row, t, projects)) continue;
    const run = stmts.latest.get(id);
    if (!run) continue;

    const pending = stmts.requests.all(id);
    const hasNonInputPending = pending.some((r) => r.kind !== 'user_input');
    const pendingQuestions = loadPendingUserInputs(stmts, id, run, pending);
    const hasBlockingQuestion = pendingQuestions.some((q) => !q.messageMode);
    const baseProject = cleanLine(row.project, 180);
    const baseTitle = cleanLine(row.title, 256) || 'T3';
    const baseBranch = cleanLine(t.branch, 256);
    const url = buildUrl(cfg, id);

    for (const pq of pendingQuestions) {
      if (!pq.createdAt) continue;
      const summaryText = summarizeInteraction(pq.interaction);
      events.push({
        thread: id,
        sourceText: cleanSummary(summaryText, 6000),
        dedupe_key: keyFor(cfg.T3_ENVIRONMENT, id, 'pending_question', pq.requestId),
        project: baseProject,
        title: baseTitle,
        branch: baseBranch,
        status: 'pending_question',
        url,
        summary: cleanSummary(summaryText) || 'Откройте тред',
        created_at: pq.createdAt,
        interaction: pq.interaction,
      });
    }

    if (hasNonInputPending || hasBlockingQuestion) continue;
    if (!['completed', 'failed'].includes(run.status)) continue;

    const pr = t.pullRequests?.find(
      (p) => p.snapshot?.state === 'open' && !p.snapshot.isDraft && p.snapshot.checksState === 'passing',
    );
    const status = run.status === 'failed' ? 'error' : pr ? 'pr_ready' : 'turn_completed';
    let revision = run.run_id;
    let stamp = run.completed_at;
    if (status === 'pr_ready') {
      revision += ':' + pr.number;
      stamp = [pr.snapshot.updatedAt, pr.linkedAt, stamp].filter(Boolean).sort().at(-1);
    }
    if (!stamp || (!threadId && stamp < since)) continue;

    const summary =
      stmts.last.get(run.run_id)?.text ||
      (status === 'error' ? 'Сбой выполнения. Откройте тред для подробностей.' : 'Ход завершён');
    const dedupe_key = keyFor(cfg.T3_ENVIRONMENT, id, status, revision);
    // A merge changes a PR card into a completed turn. Only the same run may be settled.
    const mergedKeys =
      threadId && status === 'turn_completed'
        ? (t.pullRequests || [])
            .filter((p) => p.snapshot?.state === 'merged')
            .map((p) => keyFor(cfg.T3_ENVIRONMENT, id, 'pr_ready', run.run_id + ':' + p.number))
        : [];
    const review =
      status === 'pr_ready' || status === 'turn_completed'
        ? extractReview(t.pullRequests, status === 'pr_ready' ? pr : null)
        : null;
    events.push({
      thread: id,
      ...(threadId ? { mergedKeys, settled: t.settledOverride === 'settled' } : {}),
      sourceText: cleanSummary(summary, 6000),
      dedupe_key,
      project: baseProject,
      title: baseTitle,
      branch: baseBranch,
      status,
      url,
      summary: cleanSummary(summary) || 'Откройте тред',
      created_at: stamp,
      ...(review ? { review } : {}),
    });
  }
  return events.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function pendingKeys(db, cfg) {
  const projects = projectAllowlist(cfg);
  const threads = db
    .prepare(
      `SELECT t.thread_id,t.payload_json,p.title project
 FROM ${prefix}threads t JOIN projection_projects p ON t.project_id=p.project_id
 WHERE t.thread_id IN (SELECT thread_id FROM ${prefix}runtime_requests WHERE status='pending' AND kind='user_input')
 AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
    )
    .all();
  const stmts = makeStatements(db);
  const keys = new Set();
  for (const row of threads) {
    const t = parseJson(row.payload_json);
    if (!t || !isThreadAllowed(row, t, projects)) continue;
    const run = stmts.latest.get(row.thread_id);
    if (!run) continue;
    const pending = stmts.requests.all(row.thread_id);
    for (const pq of loadPendingUserInputs(stmts, row.thread_id, run, pending)) {
      if (!pq.createdAt) continue;
      keys.add(keyFor(cfg.T3_ENVIRONMENT, row.thread_id, 'pending_question', pq.requestId));
    }
  }
  return keys;
}

export function pendingQuestionContext(db, cfg, threadId, dedupeKey) {
  const projects = projectAllowlist(cfg);
  const row = db
    .prepare(
      `SELECT t.thread_id,t.payload_json,p.title project
 FROM ${prefix}threads t JOIN projection_projects p ON t.project_id=p.project_id
 WHERE t.thread_id=?
 AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
    )
    .get(threadId);
  if (!row) return null;
  const t = parseJson(row.payload_json);
  if (!t || !isThreadAllowed(row, t, projects)) return null;
  const stmts = makeStatements(db);
  const run = stmts.latest.get(threadId);
  if (!run) return null;
  const pending = stmts.requests.all(threadId);
  for (const pq of loadPendingUserInputs(stmts, threadId, run, pending)) {
    const key = keyFor(cfg.T3_ENVIRONMENT, threadId, 'pending_question', pq.requestId);
    if (key !== dedupeKey) continue;
    return {
      ...pq,
      dedupe_key: key,
      rawFingerprint: computeRawQuestionFingerprint({
        requestId: pq.requestId,
        runId: pq.runId,
        responseMode: pq.messageMode ? 'message' : 'live',
        questions: pq.rawQuestions,
      }),
    };
  }
  return null;
}

export function rawQuestionFingerprint(db, cfg, threadId, dedupeKey) {
  return pendingQuestionContext(db, cfg, threadId, dedupeKey)?.rawFingerprint ?? null;
}
