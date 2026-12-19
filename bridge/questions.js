import { createHash } from 'node:crypto';
import { cleanLine, cleanSummary } from './text.js';

export const MAX_QUESTIONS = 12;
export const MAX_OPTIONS = 20;
export const MAX_INTERACTION_BYTES = 48 * 1024;
export const MAX_CUSTOM_ANSWER_LENGTH = 2000;

const BASE_LIMITS = {
  header: 120,
  question: 1000,
  label: 200,
  description: 400,
};

const COMPACT_LIMITS = [
  BASE_LIMITS,
  { header: 120, question: 800, label: 160, description: 220 },
  { header: 80, question: 500, label: 120, description: 120 },
  { header: 60, question: 300, label: 80, description: 60 },
  { header: 40, question: 200, label: 60, description: 0 },
];

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rawOptionLabel(option) {
  if (typeof option === 'string') return option;
  if (!isPlainObject(option)) return '';
  if (typeof option.label === 'string') return option.label;
  if (typeof option.title === 'string') return option.title;
  return '';
}

function rawOptionDescription(option) {
  if (!isPlainObject(option) || typeof option.description !== 'string') return '';
  return option.description;
}

export function rawOptionValue(option) {
  if (typeof option === 'string') return option;
  if (!isPlainObject(option)) return '';
  if (typeof option.value === 'string') return option.value;
  return rawOptionLabel(option);
}

function buildQuestionList(rawQuestions, limits) {
  const out = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    if (!isPlainObject(q)) return null;
    const rawText = typeof q.question === 'string' ? q.question : '';
    const questionText = cleanSummary(rawText, limits.question);
    if (!questionText) return null;
    const rawOptions = q.options === undefined ? [] : q.options;
    if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS) return null;
    const options = [];
    for (const opt of rawOptions) {
      if (typeof opt !== 'string' && !isPlainObject(opt)) return null;
      const label = cleanLine(rawOptionLabel(opt), limits.label);
      if (!label) return null;
      const description =
        limits.description > 0 ? cleanSummary(rawOptionDescription(opt), limits.description) : '';
      options.push({ label, description });
    }
    out.push({
      id: String(i),
      header: typeof q.header === 'string' ? cleanLine(q.header, limits.header) : '',
      question: questionText,
      options,
      multiSelect: Boolean(q.multiSelect),
      allowCustomAnswer: q.allowCustomAnswer !== false,
      required: q.required !== false,
    });
  }
  return out;
}

export function buildInteraction(rawQuestions) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
    return null;
  }
  for (const limits of COMPACT_LIMITS) {
    const questions = buildQuestionList(rawQuestions, limits);
    if (!questions) return null;
    const type =
      questions.length === 1 && !questions[0].multiSelect && questions[0].options.length === 2
        ? 'decision'
        : 'choice';
    const interaction = { source: 'native', type, questions };
    if (byteLength(interaction) <= MAX_INTERACTION_BYTES) {
      return interaction;
    }
  }
  return null;
}

export function summarizeInteraction(interaction) {
  if (!interaction?.questions?.length) return '';
  if (interaction.questions.length === 1) {
    const prompt = interaction.questions[0];
    return [prompt.question, ...prompt.options.map((x) => x.label)].filter(Boolean).join(' · ');
  }
  return interaction.questions
    .map((q) => (q.header && q.header !== q.question ? `${q.header}: ${q.question}` : q.question))
    .join('\n');
}

function sha256(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function questionFingerprint(interaction) {
  if (!isPlainObject(interaction) || !Array.isArray(interaction.questions)) return null;
  return sha256({
    source: interaction.source,
    type: interaction.type,
    questions: interaction.questions.map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      options: (q.options || []).map((o) => ({
        label: o.label,
        description: o.description,
      })),
      multiSelect: Boolean(q.multiSelect),
      allowCustomAnswer: Boolean(q.allowCustomAnswer),
      required: Boolean(q.required),
    })),
  });
}

export function computeRawQuestionFingerprint(rawRequest) {
  if (!isPlainObject(rawRequest) || !Array.isArray(rawRequest.questions)) return null;
  return sha256({
    requestId: rawRequest.requestId,
    runId: rawRequest.runId ?? null,
    responseMode: rawRequest.responseMode === 'message' ? 'message' : 'live',
    questions: rawRequest.questions.map((q) => ({
      id: typeof q?.id === 'string' ? q.id : null,
      header: typeof q?.header === 'string' ? q.header : '',
      question: typeof q?.question === 'string' ? q.question : '',
      options: (Array.isArray(q?.options) ? q.options : []).map((o) => ({
        label: rawOptionLabel(o),
        description: rawOptionDescription(o),
        value: rawOptionValue(o),
      })),
      multiSelect: Boolean(q?.multiSelect),
      allowCustomAnswer: q?.allowCustomAnswer !== false,
      required: q?.required !== false,
    })),
  });
}

export function buildNativeAnswers(rawQuestions, answerPayload, { messageMode = false } = {}) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
    return null;
  }
  if (!isPlainObject(answerPayload)) return null;
  if (answerPayload.comment !== undefined) {
    if (typeof answerPayload.comment !== 'string' || answerPayload.comment.trim().length > 0) {
      return null;
    }
  }
  const entries = answerPayload.answers;
  if (!Array.isArray(entries) || entries.length !== rawQuestions.length) return null;

  const mapped = {};
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    const entry = entries[i];
    if (!isPlainObject(q) || !isPlainObject(entry)) return null;
    const rawId = q.id;
    if (
      typeof rawId !== 'string' ||
      !rawId.trim() ||
      Object.hasOwn(mapped, rawId) ||
      rawId === '__proto__'
    )
      return null;

    const rawOptions = q.options === undefined ? [] : q.options;
    if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS) return null;

    const indices = entry.indices === undefined ? [] : entry.indices;
    if (!Array.isArray(indices)) return null;
    const seen = new Set();
    for (const idx of indices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= rawOptions.length || seen.has(idx)) {
        return null;
      }
      seen.add(idx);
    }

    if (entry.custom !== undefined && typeof entry.custom !== 'string') return null;
    const rawCustom = entry.custom ?? '';
    if (rawCustom.includes('\0')) return null;
    const custom = rawCustom.trim();
    if (custom.length > MAX_CUSTOM_ANSWER_LENGTH) return null;

    const multiSelect = Boolean(q.multiSelect);
    const allowCustom = q.allowCustomAnswer !== false;
    const required = q.required !== false;

    if (!multiSelect && indices.length > 1) return null;
    if (custom.length > 0 && !allowCustom) return null;
    if (indices.length > 0 && custom.length > 0) return null;
    if (required && indices.length === 0 && custom.length === 0) return null;

    if (custom.length > 0) {
      mapped[rawId] = custom;
    } else if (indices.length > 0) {
      const values = indices.map((idx) => rawOptionValue(rawOptions[idx]));
      if (values.some((v) => typeof v !== 'string' || v.length === 0)) return null;
      if (messageMode) {
        const joined = values.join(', ');
        if (!joined.trim()) return null;
        mapped[rawId] = joined;
      } else {
        mapped[rawId] = multiSelect ? values : values[0];
      }
    }
  }

  // T3 Orchestrator rejects responseMode='message' when all optional questions are left empty.
  if (messageMode && Object.keys(mapped).length === 0) return null;
  return mapped;
}
