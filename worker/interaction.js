import { webLink } from './public/thread-links.js';
const string = (value) => typeof value === 'string';
const within = (n, length) => Number.isInteger(n) && n >= 0 && n < length;
export const keyPattern = /^[a-f0-9]{64}$/;

export function validInteraction(data, status, mediaCount) {
  if (!data || JSON.stringify(data).length > 65536) return false;
  const { source, type, questions, gallery = [] } = data;
  if (!['native', 'mcp'].includes(source) || !Array.isArray(questions) || questions.length > 12)
    return false;
  if (!Array.isArray(gallery) || gallery.some((i) => !within(i, mediaCount))) return false;
  if (source === 'native' && !['choice', 'decision'].includes(type)) return false;
  if (type === 'info') return status === 'turn_completed' && !questions.length;
  if (
    !['decision', 'choice', 'compare', 'review'].includes(type) ||
    status !== 'pending_question' ||
    !questions.length
  )
    return false;
  if (
    ['decision', 'compare'].includes(type) &&
    (questions.length !== 1 ||
      questions[0]?.options?.length !== 2 ||
      (type === 'decision' && questions[0]?.multiSelect))
  )
    return false;
  return questions.every(
    (q) =>
      q &&
      string(q.id) &&
      string(q.question) &&
      q.question.trim() &&
      Array.isArray(q.options) &&
      q.options.length <= 20 &&
      q.options.every(
        (opt) =>
          opt &&
          string(opt.label) &&
          opt.label.trim() &&
          (opt.mediaIndex === undefined ? type !== 'compare' : within(opt.mediaIndex, mediaCount)),
      ) &&
      ['multiSelect', 'required', 'allowCustomAnswer'].every((field) => typeof q[field] === 'boolean'),
  );
}

// Send only positions and free text. Native provider values are resolved by the bridge.
export function normalizeAnswer(interaction, body) {
  if (
    !interaction ||
    interaction.type === 'info' ||
    !Array.isArray(body?.answers) ||
    body.answers.length !== interaction.questions.length
  )
    return null;
  const comment = body.comment ?? '';
  if (!string(comment) || comment.length > 2000 || (interaction.source === 'native' && comment))
    return null;
  const answers = [];
  for (const [i, q] of interaction.questions.entries()) {
    const { indices, custom = '' } = body.answers[i] || {};
    if (
      !Array.isArray(indices) ||
      indices.some((n) => !within(n, q.options.length)) ||
      new Set(indices).size !== indices.length ||
      !string(custom) ||
      custom.length > 2000
    )
      return null;
    const value = custom.trim();
    if (value && (!q.allowCustomAnswer || (indices.length && interaction.source === 'native')))
      return null;
    const count = indices.length + Number(Boolean(value));
    if ((q.required && !count) || (!q.multiSelect && count > 1)) return null;
    answers.push({ indices, custom: value });
  }
  if (interaction.source === 'native' && !answers.some((a) => a.custom || a.indices.length)) return null;
  return { answers, comment: comment.trim() };
}

export function cardFromRow({ media_count, interaction, review, ...event }) {
  const media_url = '/api/media/' + event.id;
  return {
    ...event,
    url: webLink(event.url) || '',
    media_url,
    media_urls: Array.from({ length: media_count }, (_, i) => (i ? media_url + '/' + i : media_url)),
    interaction: interaction && JSON.parse(interaction),
    review: review && JSON.parse(review),
  };
}
