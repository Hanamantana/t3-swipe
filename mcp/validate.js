import { webLink } from '../worker/public/thread-links.js';
import { createHash } from 'node:crypto';

export const LIMITS = Object.freeze({
  title: 256,
  summary: 2000,
  project: 180,
  branch: 180,
  url: 2000,
  idempotencyKey: 256,
  clientId: 64,
  questions: 12,
  options: 20,
  questionId: 64,
  header: 80,
  question: 1000,
  optionLabel: 120,
  optionDescription: 500,
  customAnswer: 2000,
  comment: 2000,
  cardId: 256,
  mediaCount: 6,
  mediaFileBytes: 3 * 1024 * 1024,
  mediaTotalBytes: 6 * 1024 * 1024,
});

export const HEX64_RE = /^[0-9a-f]{64}$/;
export const EVENT_TYPES = Object.freeze(['decision', 'choice', 'compare', 'review', 'info']);
const CLIENT_ID_RE = /^[A-Za-z0-9._-]+$/;
const REDACT_RE =
  /((?:bearer\s+|[\w-]*(?:pass(?:word|code)|secret|token|api[_-]?key)\s*[:=]\s*)\S+)|(?:mailto:)?[^\s@|()<>[\]`'"]+@[^\s@|()<>[\]`'"]+\.[^\s@|()<>[\]`'",;:.]+|[\w-]{32,}/gi;

export function maskLog(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(REDACT_RE, '[redacted]')
    .slice(0, 300);
}

export function normalizeClientId(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 'default';
  const id = String(raw).trim();
  if (id.length > LIMITS.clientId || !CLIENT_ID_RE.test(id)) {
    throw new Error('MCP_CLIENT_ID must be 1-64 chars of [A-Za-z0-9._-]');
  }
  return id;
}

export function validateUrl(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new Error('url must be a string');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > LIMITS.url) throw new Error(`url exceeds ${LIMITS.url} characters`);
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('url must be a valid https: or t3-thread: URL');
  }
  if (parsed.protocol === 'https:') {
    if (parsed.username || parsed.password) {
      throw new Error('https url must not contain embedded credentials');
    }
    return trimmed;
  }
  if (parsed.protocol === 't3-thread:' && webLink(trimmed, {environment: 'local'})) {
    // The bridge resolves shorthand against its own T3 environment when publishing.
    return trimmed;
  }
  throw new Error('url must use https: or t3-thread: scheme');
}

export function deriveDedupeKey(clientId, idempotencyKey) {
  const ns = normalizeClientId(clientId);
  const key = String(idempotencyKey ?? '').trim();
  if (!key || key.length > LIMITS.idempotencyKey) {
    throw new Error(`idempotency_key must be 1-${LIMITS.idempotencyKey} characters`);
  }
  return createHash('sha256')
    .update(JSON.stringify(['t3-swipe-mcp-v1', 'key', ns, key]))
    .digest('hex');
}

export function deriveAutoDedupeKey(clientId, nonce) {
  const ns = normalizeClientId(clientId);
  return createHash('sha256')
    .update(JSON.stringify(['t3-swipe-mcp-v1', 'auto', ns, String(nonce)]))
    .digest('hex');
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
}

function assertBoundedString(value, max, label, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  if (!allowEmpty && value.trim().length === 0) throw new Error(`${label} is required`);
  if (value.length > max) throw new Error(`${label} exceeds ${max} characters`);
  return value;
}

export function validateEvent(event, mediaCount = 0) {
  assertPlainObject(event, 'event');
  if (typeof event.dedupe_key !== 'string' || !HEX64_RE.test(event.dedupe_key)) {
    throw new Error('event.dedupe_key must be 64 lowercase hex characters');
  }
  const title = assertBoundedString(event.title, LIMITS.title, 'event.title');
  const summary = assertBoundedString(event.summary, LIMITS.summary, 'event.summary', {
    allowEmpty: true,
  });
  const project = assertBoundedString(event.project, LIMITS.project, 'event.project');
  const branch = assertBoundedString(event.branch ?? '', LIMITS.branch, 'event.branch', {
    allowEmpty: true,
  });
  const url = validateUrl(event.url ?? '');
  if (typeof event.created_at !== 'string' || Number.isNaN(Date.parse(event.created_at))) {
    throw new Error('event.created_at must be an ISO timestamp');
  }

  assertPlainObject(event.interaction, 'event.interaction');
  if (event.interaction.source !== 'mcp') {
    throw new Error('event.interaction.source must be "mcp"');
  }
  const type = event.interaction.type;
  if (!EVENT_TYPES.includes(type)) {
    throw new Error(`Unsupported interaction.type: ${String(type)}`);
  }
  const expectedStatus = type === 'info' ? 'turn_completed' : 'pending_question';
  if (event.status !== expectedStatus) {
    throw new Error(`event.status must be "${expectedStatus}" for type "${type}"`);
  }

  if (!Array.isArray(event.interaction.questions)) {
    throw new Error('event.interaction.questions must be an array');
  }
  if (type === 'info' && event.interaction.questions.length !== 0) {
    throw new Error('info events must not contain questions');
  }
  if (
    type !== 'info' &&
    (event.interaction.questions.length < 1 || event.interaction.questions.length > LIMITS.questions)
  ) {
    throw new Error(`questions count must be 1-${LIMITS.questions}`);
  }

  const seenIds = new Set();
  const questions = event.interaction.questions.map((raw, qi) => {
    assertPlainObject(raw, `question[${qi}]`);
    const id = assertBoundedString(raw.id, LIMITS.questionId, `question[${qi}].id`);
    if (seenIds.has(id)) throw new Error(`Duplicate question id: ${id}`);
    seenIds.add(id);
    const header = assertBoundedString(raw.header, LIMITS.header, `question[${qi}].header`);
    const question = assertBoundedString(raw.question, LIMITS.question, `question[${qi}].question`);
    if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > LIMITS.options) {
      throw new Error(`question[${qi}].options must contain 1-${LIMITS.options} items`);
    }
    const options = raw.options.map((opt, oi) => {
      assertPlainObject(opt, `question[${qi}].options[${oi}]`);
      const out = {
        label: assertBoundedString(
          opt.label,
          LIMITS.optionLabel,
          `question[${qi}].options[${oi}].label`,
        ),
        description: assertBoundedString(
          opt.description ?? '',
          LIMITS.optionDescription,
          `question[${qi}].options[${oi}].description`,
          { allowEmpty: true },
        ),
      };
      if (opt.mediaIndex !== undefined) {
        if (!Number.isInteger(opt.mediaIndex) || opt.mediaIndex < 0 || opt.mediaIndex >= mediaCount) {
          throw new Error(`question[${qi}].options[${oi}].mediaIndex out of range`);
        }
        out.mediaIndex = opt.mediaIndex;
      }
      return out;
    });
    if (typeof raw.multiSelect !== 'boolean') {
      throw new Error(`question[${qi}].multiSelect must be a boolean`);
    }
    if (typeof raw.allowCustomAnswer !== 'boolean') {
      throw new Error(`question[${qi}].allowCustomAnswer must be a boolean`);
    }
    if (typeof raw.required !== 'boolean') {
      throw new Error(`question[${qi}].required must be a boolean`);
    }
    return {
      id,
      header,
      question,
      options,
      multiSelect: raw.multiSelect,
      allowCustomAnswer: raw.allowCustomAnswer,
      required: raw.required,
    };
  });

  if (JSON.stringify(questions).length > 60000)
    throw new Error('Split this card into smaller questions');
  const interaction = { source: 'mcp', type, questions };
  if (event.interaction.gallery !== undefined) {
    if (!Array.isArray(event.interaction.gallery)) {
      throw new Error('event.interaction.gallery must be an array');
    }
    interaction.gallery = event.interaction.gallery.map((idx, gi) => {
      if (!Number.isInteger(idx) || idx < 0 || idx >= mediaCount) {
        throw new Error(`event.interaction.gallery[${gi}] out of range`);
      }
      return idx;
    });
  }

  return {
    dedupe_key: event.dedupe_key,
    title,
    summary,
    project,
    branch,
    status: expectedStatus,
    url,
    created_at: new Date(event.created_at).toISOString(),
    interaction,
  };
}

export function validateResult(event, result) {
  assertPlainObject(result, 'result');
  if (event.interaction.type === 'info') {
    if (result.dismissed !== true) {
      throw new Error('info result must be { dismissed: true }');
    }
    return { dismissed: true };
  }

  if (!Array.isArray(result.answers) || result.answers.length !== event.interaction.questions.length) {
    throw new Error('result.answers must match questions length');
  }
  const comment = assertBoundedString(result.comment ?? '', LIMITS.comment, 'result.comment', {
    allowEmpty: true,
  });

  const answers = event.interaction.questions.map((q, i) => {
    const raw = result.answers[i];
    assertPlainObject(raw, `result.answers[${i}]`);
    const rawIndices = raw.indices ?? [];
    if (!Array.isArray(rawIndices)) throw new Error(`result.answers[${i}].indices must be an array`);
    const seen = new Set();
    const indices = rawIndices.map((idx) => {
      if (!Number.isInteger(idx) || idx < 0 || idx >= q.options.length) {
        throw new Error(`result.answers[${i}].indices contains out-of-range index`);
      }
      if (seen.has(idx)) throw new Error(`result.answers[${i}].indices contains duplicate index`);
      seen.add(idx);
      return idx;
    });
    if (!q.multiSelect && indices.length > 1) {
      throw new Error(`result.answers[${i}] allows at most one selection`);
    }
    const custom = assertBoundedString(
      raw.custom ?? '',
      LIMITS.customAnswer,
      `result.answers[${i}].custom`,
      {
        allowEmpty: true,
      },
    );
    if (!q.allowCustomAnswer && custom.trim().length > 0) {
      throw new Error(`result.answers[${i}] does not allow custom answer`);
    }
    if (q.required && indices.length === 0 && custom.trim().length === 0) {
      throw new Error(`result.answers[${i}] is required`);
    }
    return { indices, custom };
  });

  return { answers, comment };
}

export function formatStatusResponse({ row, event, result }) {
  const base = {
    id: row.dedupe_key,
    ...(row.idempotency_key ? { idempotency_key: row.idempotency_key } : {}),
    card_id: row.card_id ?? null,
    state: row.state,
    type: event.interaction.type,
    status: event.status,
    title: event.title,
    project: event.project,
    branch: event.branch,
    created_at: row.created_at,
    uploaded_at: row.uploaded_at ?? null,
    resolved_at: row.resolved_at ?? null,
    dismissed: false,
    answers: [],
    note: '',
  };
  if (!result) return base;
  if (event.interaction.type === 'info') {
    return { ...base, dismissed: result.dismissed === true };
  }
  const answers = event.interaction.questions.map((q, i) => {
    const a = result.answers[i] ?? { indices: [], custom: '' };
    return {
      id: q.id,
      header: q.header,
      question: q.question,
      indices: a.indices,
      labels: a.indices.map((idx) => q.options[idx]?.label).filter((v) => typeof v === 'string'),
      custom: a.custom,
    };
  });
  return { ...base, answers, note: result.comment ?? '' };
}
