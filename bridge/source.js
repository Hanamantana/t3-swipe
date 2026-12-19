import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

function clean(value, max) {
  return String(value || '')
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, ' […] ')
    .replace(
      /(?:bearer\s+|[\w-]*(?:pass(?:word|code)|secret|token|api[_-]?key)\s*[:=]\s*)\S+|\S+@\S+\.\S+|[\w-]{32,}/gi,
      '[redacted]',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
const prefix = 'orchestration_v2_projection_';
export function snapshot(db, cfg, since, threadId = null) {
  const projects = (cfg.PROJECTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const threads = db
    .prepare(
      `SELECT t.thread_id,t.title,t.payload_json,p.title project
 FROM ${prefix}threads t JOIN projection_projects p ON t.project_id=p.project_id
 WHERE ${threadId ? 't.thread_id=?' : `(t.updated_at>=? OR t.thread_id IN (SELECT thread_id FROM ${prefix}runtime_requests WHERE status='pending' AND kind='user_input'))`}
 AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
    )
    .all(threadId || since);
  const latest = db.prepare(
    `SELECT run_id,status,completed_at FROM ${prefix}runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1`,
  );
  const requests = db.prepare(
    `SELECT runtime_request_id,created_at,kind FROM ${prefix}runtime_requests WHERE thread_id=? AND status='pending'`,
  );
  const question = db.prepare(
    `SELECT payload_json FROM ${prefix}turn_items WHERE thread_id=? AND type='user_input_request' AND run_id=? AND json_extract(payload_json,'$.requestId')=?`,
  );
  const last = db.prepare(
    `SELECT json_extract(payload_json,'$.text') AS text FROM ${prefix}messages WHERE run_id=? AND role='assistant' AND streaming=0 ORDER BY created_at DESC LIMIT 1`,
  );
  const events = [];
  for (const row of threads) {
    if (!projects.includes('*') && !projects.includes(row.project)) continue;
    const id = row.thread_id;
    const t = JSON.parse(row.payload_json);
    if (t.lineage?.relationshipToParent === 'subagent' || id.startsWith('-')) continue;
    const run = latest.get(id);
    if (!run) continue;
    const pending = requests.all(id);
    let status,
      summary,
      stamp = run.completed_at,
      revision = run.run_id;
    if (pending.length) {
      if (pending.length !== 1 || pending[0].kind !== 'user_input') continue;
      const q = pending[0];
      const item = question.get(id, run.run_id, q.runtime_request_id);
      if (!item) continue;
      const questions = JSON.parse(item.payload_json).questions;
      if (questions.length !== 1) continue;
      const prompt = questions[0];
      summary = [prompt.question, ...(prompt.options || []).map((x) => x.label || x.title || x)].join(
        ' · ',
      );
      revision = q.runtime_request_id;
      stamp = q.created_at;
      status = 'pending_question';
    } else if (['completed', 'failed'].includes(run.status)) {
      const pr = t.pullRequests?.find(
        (p) =>
          p.snapshot?.state === 'open' && !p.snapshot.isDraft && p.snapshot.checksState === 'passing',
      );
      status = run.status === 'failed' ? 'error' : pr ? 'pr_ready' : 'turn_completed';
      if (status === 'pr_ready') {
        revision += ':' + pr.number;
        stamp = [pr.snapshot.updatedAt, pr.linkedAt, stamp].filter(Boolean).sort().at(-1);
      }
      summary =
        last.get(run.run_id)?.text ||
        (status === 'error' ? 'Сбой выполнения. Откройте тред для подробностей.' : 'Ход завершён');
    } else continue;
    if (!stamp || (!threadId && stamp < since && status !== 'pending_question')) continue;
    const dedupe_key = createHash('sha256')
      .update(JSON.stringify([cfg.T3_ENVIRONMENT, id, status, revision]))
      .digest('hex');
    events.push({
      thread: id,
      dedupe_key,
      project: clean(row.project, 180),
      title: clean(row.title, 256) || 'T3',
      branch: clean(t.branch, 256),
      status,
      url:
        (cfg.T3_LINK_PREFIX || 't3-thread://v2/' + cfg.T3_ENVIRONMENT + '/') +
        encodeURIComponent(id).replaceAll('%3A', ':'),
      summary: clean(summary, 700) || 'Откройте тред',
      created_at: stamp,
    });
  }
  return events.sort((a, b) => b.created_at.localeCompare(a.created_at));
}
