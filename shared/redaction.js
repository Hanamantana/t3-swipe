// Run before truncating fields or flattening log lines. Redact entire key blocks
// even when the source only supplied the start of the block.
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi;
const MASK = '[redacted]';
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#<>"`]*@[^\s<>"`]*/gi;
const COOKIE_HEADER = /\b(?:set-)?cookie["']?\s*:\s*[^\r\n]+/gi;
const AUTH_HEADER = /\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+[a-z0-9._~+/=-]+/gi;
const TOKEN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g;
// Bound the prefix searches so a long word without '=' or '@' stays cheap.
const ASSIGNMENT =
  /\b[\w.-]{0,64}(?:pass(?:word|phrase|code)|secret|token|api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|cookie|session(?:[_-]?id)?)["']?\s*[:=]\s*(?:"(?:[^"\\\r\n]|\\[^\r\n])*(?:"|$)|'(?:[^'\\\r\n]|\\[^\r\n])*(?:'|$)|\S+)/gim;
const EMAIL =
  /(?:mailto:)?[^\s@|()<>[\]`'"]{1,128}@[^\s@|()<>[\]`'"]{1,255}\.[^\s@|()<>[\]`'",;:.]+/gi;

export function redactPrivateKeys(text) {
  return text.replace(PRIVATE_KEY, MASK);
}

// Leave closing Markdown delimiters outside the replacement.
function maskValue(value) {
  let end = value.length;
  while (end && '`)|'.includes(value[end - 1])) end--;
  return MASK + value.slice(end);
}

export function redactSecrets(text, { prose = false } = {}) {
  // The AI input also contains normal prose such as "bearer of bad news".
  const bearer = prose
    ? /\bbearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}|\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/gi
    : /\bbearer\s+\S+/gi;
  const cleaned = redactPrivateKeys(text)
    .replace(URL_CREDENTIALS, maskValue)
    .replace(COOKIE_HEADER, maskValue)
    .replace(AUTH_HEADER, MASK)
    .replace(bearer, maskValue)
    .replace(ASSIGNMENT, maskValue)
    .replace(TOKEN, MASK);
  const masked = cleaned.includes('@') ? cleaned.replace(EMAIL, MASK) : cleaned;
  return masked.replace(/[\w-]{32,}/g, MASK);
}
