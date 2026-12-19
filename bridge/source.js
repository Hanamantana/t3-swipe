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

const SUMMARY_MAX = 700;
const REDACT_RE =
  /((?:bearer\s+|[\w-]*(?:pass(?:word|code)|secret|token|api[_-]?key)\s*[:=]\s*)\S+)|(?:mailto:)?[^\s@|()<>[\]`'"]+@[^\s@|()<>[\]`'"]+\.[^\s@|()<>[\]`'",;:.]+|[\w-]{32,}/gi;
const LINK_RE = /!?\[(?:[^[\]]|\[[^[\]]*\])*\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/g;

function normalizeNewlines(value) {
  return String(value || '').replace(/\r\n?/g, '\n');
}

function stripFencedCode(text) {
  const lines = text.split('\n');
  const out = [];
  let fence = null;
  for (const line of lines) {
    if (fence) {
      const closeMatch = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === fence.char && closeMatch[1].length >= fence.len) {
        fence = null;
      }
      continue;
    }
    const openMatch = line.match(/^([ \t]*)(`{3,}|~{3,})(.*)$/);
    if (openMatch && (openMatch[2][0] === '~' || !openMatch[3].includes('`'))) {
      fence = { char: openMatch[2][0], len: openMatch[2].length };
      out.push(`${openMatch[1]}[…]`);
      continue;
    }
    out.push(line);
  }
  return out.join('\n').replace(/[ \t]*`{3,}[\s\S]*?(?:`{3,}|$)[ \t]*/g, (match, offset, source) => {
    const hasBefore = offset > 0 && source[offset - 1] !== '\n';
    const end = offset + match.length;
    const hasAfter = end < source.length && source[end] !== '\n';
    return `${hasBefore ? ' ' : ''}[…]${hasAfter ? ' ' : ''}`;
  });
}

function countChar(text, ch) {
  let count = 0;
  for (const c of text) {
    if (c === ch) count++;
  }
  return count;
}

function hasUnclosedParen(text) {
  let depth = 0;
  for (const c of text) {
    if (c === '(') depth++;
    else if (c === ')' && depth > 0) depth--;
  }
  return depth > 0;
}

function redact(text) {
  return text.replace(REDACT_RE, (_match, cred, offset, source) => {
    if (!cred) return '[redacted]';
    const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
    const before = source.slice(lineStart, offset);
    let suffix = '';
    while (cred.length > 0) {
      const last = cred.at(-1);
      if (last === '`' && countChar(before, '`') % 2 === 1) {
        suffix = '`' + suffix;
        cred = cred.slice(0, -1);
      } else if (last === ')' && hasUnclosedParen(before)) {
        suffix = ')' + suffix;
        cred = cred.slice(0, -1);
      } else {
        break;
      }
    }
    return `[redacted]${suffix}`;
  });
}

function trimLoneSurrogate(text) {
  if (!text) return text;
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, -1) : text;
}

function cutWord(text, limit) {
  if (limit <= 0) return '';
  if (limit >= text.length || /\s/.test(text[limit])) return text.slice(0, limit);
  const candidate = text.slice(0, limit);
  let i = candidate.length - 1;
  while (i >= 0 && !/\s/.test(candidate[i])) i--;
  return i > 0 ? candidate.slice(0, i) : candidate;
}

function findUnclosedLinkStart(text) {
  const openDest = text.lastIndexOf('](');
  if (openDest === -1) return -1;
  if (text.indexOf(')', openDest + 2) !== -1) return -1;
  let depth = 1;
  for (let i = openDest - 1; i >= 0; i--) {
    if (text[i] === ']') depth++;
    else if (text[i] === '[') {
      depth--;
      if (depth === 0) return i > 0 && text[i - 1] === '!' ? i - 1 : i;
    }
  }
  return -1;
}

function formatLinkLabel(linkPrefix, budget) {
  const split = linkPrefix.indexOf('](');
  const labelStart = linkPrefix.startsWith('![') ? 2 : 1;
  const raw = split > labelStart ? linkPrefix.slice(labelStart, split) : linkPrefix.slice(labelStart);
  const cleanLabel = raw.trim();
  if (!cleanLabel) return '…';
  if (cleanLabel.length <= budget) return `${cleanLabel}…`;
  return `${trimLoneSurrogate(cutWord(cleanLabel, budget))}…`;
}

function truncateSummary(text, max) {
  if (text.length <= max) return text;
  const budget = max - 1;
  let safeEnd = budget;

  for (const m of text.matchAll(LINK_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (start < budget && end > budget) {
      if (!text.slice(0, start).trim()) return formatLinkLabel(m[0], budget);
      safeEnd = start;
      break;
    }
    if (start >= budget) break;
  }

  const unclosedStart = findUnclosedLinkStart(text.slice(0, safeEnd));
  if (unclosedStart !== -1) {
    if (!text.slice(0, unclosedStart).trim()) {
      return formatLinkLabel(text.slice(unclosedStart, safeEnd), budget);
    }
    safeEnd = unclosedStart;
  }

  const lineLimit = Math.min(safeEnd, max - 2);
  const lastNewline = text.lastIndexOf('\n', lineLimit);
  if (
    lastNewline >= Math.floor(max * 0.5) ||
    (safeEnd < budget && lastNewline > 0 && !text.slice(lastNewline + 1, safeEnd).trim())
  ) {
    const lines = text.slice(0, lastNewline).replace(/[\s]+$/g, '');
    if (lines) return lines.length <= max - 2 ? `${lines}\n…` : lines;
  }

  let prefix = trimLoneSurrogate(cutWord(text, safeEnd)).replace(/\s+$/g, '');
  if (!prefix) prefix = trimLoneSurrogate(text.slice(0, budget)).replace(/\s+$/g, '');
  return prefix ? `${prefix}…` : '…';
}

export function cleanSummary(value, max = SUMMARY_MAX) {
  const cleaned = redact(stripFencedCode(normalizeNewlines(value)))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
  return truncateSummary(cleaned, max);
}

function clean(value, max) {
  return redact(stripFencedCode(normalizeNewlines(value)))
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
    const keyFor = (kind, version) =>
      createHash('sha256')
        .update(JSON.stringify([cfg.T3_ENVIRONMENT, id, kind, version]))
        .digest('hex');
    const dedupe_key = keyFor(status, revision);
    // A merge changes a PR card into a completed turn. Only the same run may be settled.
    const mergedKeys =
      threadId && status === 'turn_completed'
        ? (t.pullRequests || [])
            .filter((pr) => pr.snapshot?.state === 'merged')
            .map((pr) => keyFor('pr_ready', run.run_id + ':' + pr.number))
        : [];
    events.push({
      thread: id,
      ...(threadId ? { mergedKeys, settled: t.settledOverride === 'settled' } : {}),
      sourceText: cleanSummary(summary, 6000),
      dedupe_key,
      project: clean(row.project, 180),
      title: clean(row.title, 256) || 'T3',
      branch: clean(t.branch, 256),
      status,
      url:
        (cfg.T3_LINK_PREFIX || 't3-thread://v2/' + cfg.T3_ENVIRONMENT + '/') +
        encodeURIComponent(id).replaceAll('%3A', ':'),
      summary: cleanSummary(summary) || 'Откройте тред',
      created_at: stamp,
    });
  }
  return events.sort((a, b) => b.created_at.localeCompare(a.created_at));
}
