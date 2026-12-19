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

export function cleanLine(value, max) {
  return redact(stripFencedCode(normalizeNewlines(value)))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
