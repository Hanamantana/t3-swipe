import { threadLink } from '../worker/public/thread-links.js';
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

const REVIEW_STATE_MAP = new Map([
  ['open', 'open'],
  ['closed', 'closed'],
  ['merged', 'merged'],
  ['draft', 'draft'],
]);

const REVIEW_CHECKS_MAP = new Map([
  ['passing', 'passing'],
  ['passed', 'passing'],
  ['success', 'passing'],
  ['failing', 'failing'],
  ['failed', 'failing'],
  ['failure', 'failing'],
  ['error', 'failing'],
  ['pending', 'pending'],
  ['running', 'pending'],
  ['queued', 'pending'],
  ['cancelled', 'cancelled'],
  ['canceled', 'cancelled'],
  ['neutral', 'neutral'],
  ['skipped', 'skipped'],
  ['unknown', 'unknown'],
  ['none', 'none'],
]);

const REVIEW_DECISION_MAP = new Map([
  ['approved', 'approved'],
  ['changes_requested', 'changes_requested'],
  ['review_required', 'review_required'],
  ['commented', 'commented'],
  ['dismissed', 'dismissed'],
  ['pending', 'pending'],
  ['none', 'none'],
]);

const REVIEW_MERGEABILITY_MAP = new Map([
  ['mergeable', 'mergeable'],
  ['clean', 'mergeable'],
  ['conflicting', 'conflicting'],
  ['conflict', 'conflicting'],
  ['conflicts', 'conflicting'],
  ['dirty', 'conflicting'],
  ['unmergeable', 'conflicting'],
  ['not_mergeable', 'conflicting'],
  ['unknown', 'unknown'],
]);

function normalizeTokenKey(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function normalizeFromMap(value, map) {
  const key = normalizeTokenKey(value);
  return key ? (map.get(key) ?? null) : null;
}

function timestampMs(value) {
  if (typeof value !== 'string') return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : 0;
}

function latestTimestamp(values) {
  let best = null;
  let bestMs = -Infinity;
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) {
      if (best === null || ms > bestMs) {
        best = trimmed;
        bestMs = ms;
      }
    } else if (best === null || (bestMs === -Infinity && trimmed > best)) {
      best = trimmed;
    }
  }
  return best;
}

function isBeforeSince(stamp, since) {
  if (!since) return false;
  const stampMs = Date.parse(stamp);
  const sinceMs = Date.parse(since);
  if (Number.isFinite(stampMs) && Number.isFinite(sinceMs)) {
    return stampMs < sinceMs;
  }
  return stamp < since;
}

function linkMatchesPr(link, ref) {
  if (!link || typeof link !== 'object' || !ref || typeof ref !== 'object') return false;
  if (link.number !== ref.number) return false;
  const linkRepo = typeof link.repository === 'string' ? link.repository.trim().toLowerCase() : '';
  const refRepo = typeof ref.repository === 'string' ? ref.repository.trim().toLowerCase() : '';
  if (linkRepo && refRepo && linkRepo !== refRepo) return false;
  const linkHost = typeof link.host === 'string' ? link.host.trim().toLowerCase() : '';
  const refHost = typeof ref.host === 'string' ? ref.host.trim().toLowerCase() : '';
  if (linkHost && refHost && linkHost !== refHost) return false;
  return true;
}

function threadPullRequestLinks(t) {
  const rawList = Array.isArray(t.pullRequests) ? t.pullRequests : [];
  const visible = rawList.filter(
    (p) =>
      p &&
      typeof p === 'object' &&
      p.source !== 'stack-dismissed' &&
      Number.isInteger(p.number) &&
      p.number > 0,
  );
  const linked = t.linkedPullRequest;
  if (
    linked &&
    typeof linked === 'object' &&
    Number.isInteger(linked.number) &&
    linked.number > 0 &&
    !rawList.some((p) => linkMatchesPr(p, linked))
  ) {
    visible.push({
      ...(typeof linked.repository === 'string' ? { repository: linked.repository } : {}),
      ...(typeof linked.url === 'string' ? { url: linked.url } : {}),
      number: linked.number,
      snapshot: null,
    });
  }
  return visible;
}

function primaryPrTimestampMs(pr) {
  const snap = pr?.snapshot;
  return Math.max(
    timestampMs(snap?.updatedAt),
    timestampMs(snap?.mergedAt),
    timestampMs(snap?.closedAt),
    timestampMs(pr?.linkedAt),
  );
}

function selectPrimaryPr(links, threadBranch, linkedPullRequest) {
  if (!Array.isArray(links) || links.length === 0) return null;
  const branch = typeof threadBranch === 'string' ? threadBranch.trim() : '';
  const candidates = links.map((link) => {
    const snap = link.snapshot && typeof link.snapshot === 'object' ? link.snapshot : null;
    const headBranch = typeof snap?.headBranch === 'string' ? snap.headBranch.trim() : '';
    const state = snap ? normalizeFromMap(snap.state, REVIEW_STATE_MAP) : null;
    return {
      link,
      branchMatch: branch && headBranch && headBranch === branch ? 1 : 0,
      hasSnapshot: snap ? 1 : 0,
      timeMs: primaryPrTimestampMs(link),
      isOpen: state === 'open' ? 1 : 0,
      syncedMs: timestampMs(snap?.syncedAt),
      isLinked: linkedPullRequest && linkMatchesPr(link, linkedPullRequest) ? 1 : 0,
      number: link.number,
    };
  });
  candidates.sort((a, b) => {
    if (a.branchMatch !== b.branchMatch) return b.branchMatch - a.branchMatch;
    if (a.hasSnapshot !== b.hasSnapshot) return b.hasSnapshot - a.hasSnapshot;
    if (a.timeMs !== b.timeMs) return b.timeMs - a.timeMs;
    if (a.isOpen !== b.isOpen) return b.isOpen - a.isOpen;
    if (a.syncedMs !== b.syncedMs) return b.syncedMs - a.syncedMs;
    if (a.isLinked !== b.isLinked) return b.isLinked - a.isLinked;
    return b.number - a.number;
  });
  return candidates[0].link;
}

function isPrReady(pr) {
  const snap = pr?.snapshot;
  if (!snap || typeof snap !== 'object') return false;
  if (normalizeFromMap(snap.state, REVIEW_STATE_MAP) !== 'open') return false;
  if (snap.isDraft === true) return false;
  if (normalizeFromMap(snap.checksState, REVIEW_CHECKS_MAP) !== 'passing') return false;
  if (normalizeFromMap(snap.mergeability, REVIEW_MERGEABILITY_MAP) === 'conflicting') return false;
  return true;
}

function extractReviewFromLink(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const review = {};
  if (Number.isInteger(candidate.number) && candidate.number > 0) {
    review.number = candidate.number;
  }
  const snap = candidate.snapshot && typeof candidate.snapshot === 'object' ? candidate.snapshot : null;
  if (snap) {
    const state = normalizeFromMap(snap.state, REVIEW_STATE_MAP);
    if (state) review.state = state;
    if (typeof snap.isDraft === 'boolean') review.isDraft = snap.isDraft;
    const checks = normalizeFromMap(snap.checksState, REVIEW_CHECKS_MAP);
    if (checks) review.checks = checks;
    const mergeability = normalizeFromMap(snap.mergeability, REVIEW_MERGEABILITY_MAP);
    if (mergeability) review.mergeability = mergeability;
    for (const field of ['changedFiles', 'additions', 'deletions']) {
      if (Number.isInteger(snap[field]) && snap[field] >= 0) {
        review[field] = snap[field];
      }
    }
    const reviewDecision = normalizeFromMap(snap.reviewDecision, REVIEW_DECISION_MAP);
    if (reviewDecision) review.reviewDecision = reviewDecision;
  }
  const unresolved =
    snap && Number.isInteger(snap.unresolvedComments) && snap.unresolvedComments >= 0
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

export function snapshot(db, cfg, since, threadId = null, watchedThreads = []) {
  const projects = projectAllowlist(cfg);
  const threads = db
    .prepare(
      `SELECT t.thread_id,t.title,t.payload_json,p.title project
 FROM ${prefix}threads t JOIN projection_projects p ON t.project_id=p.project_id
 WHERE ${
   threadId
     ? 't.thread_id=?'
     : `(t.updated_at>=? OR t.thread_id IN (SELECT thread_id FROM ${prefix}runtime_requests WHERE status='pending' AND kind='user_input')
        OR t.thread_id IN (SELECT value FROM json_each(?)))`
 }
 AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
    )
    .all(...(threadId ? [threadId] : [since, JSON.stringify(watchedThreads)]));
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
    const url = threadLink(cfg.T3_ENVIRONMENT, id, cfg.T3_LINK_PREFIX);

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

    const links = threadPullRequestLinks(t);
    const primary = selectPrimaryPr(links, t.branch, t.linkedPullRequest);
    const pr = isPrReady(primary) ? primary : null;
    const status = run.status === 'failed' ? 'error' : pr ? 'pr_ready' : 'turn_completed';
    const review = extractReviewFromLink(primary);
    // A PR refresh must not promote an old failed turn as a new task error.
    const linked = status !== 'error' && review ? primary : null;
    let revision = run.run_id;
    const stamp = latestTimestamp([
      run.completed_at,
      linked?.snapshot?.updatedAt,
      linked?.snapshot?.mergedAt,
      linked?.snapshot?.closedAt,
      linked?.snapshot?.syncedAt,
      linked?.linkedAt,
    ]);
    if (status === 'pr_ready') {
      revision += ':' + pr.number;
    }
    if (!stamp || (!threadId && isBeforeSince(stamp, since))) continue;

    const summary =
      stmts.last.get(run.run_id)?.text ||
      (status === 'error' ? 'Сбой выполнения. Откройте тред для подробностей.' : 'Ход завершён');
    const dedupe_key = keyFor(cfg.T3_ENVIRONMENT, id, status, revision);
    // A merge changes a PR card into a completed turn. Only the same run may be settled.
    const mergedKeys =
      threadId && status === 'turn_completed'
        ? links
            .filter((p) => normalizeFromMap(p.snapshot?.state, REVIEW_STATE_MAP) === 'merged')
            .map((p) => keyFor(cfg.T3_ENVIRONMENT, id, 'pr_ready', run.run_id + ':' + p.number))
        : [];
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
  return events.sort(
    (a, b) =>
      timestampMs(b.created_at) - timestampMs(a.created_at) || b.created_at.localeCompare(a.created_at),
  );
}

export function latestReview(db, cfg, threadId) {
  if (typeof threadId !== 'string' || !threadId) return null;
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
  const primary = selectPrimaryPr(threadPullRequestLinks(t), t.branch, t.linkedPullRequest);
  return extractReviewFromLink(primary);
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
