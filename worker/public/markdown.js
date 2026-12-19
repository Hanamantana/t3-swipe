import { lexer } from './marked.js';

// Only construct known elements. In particular, never parse HTML, fetch embedded
// images, or turn a local file path into a request to the Worker.
const tags = {
  paragraph: 'p',
  strong: 'strong',
  em: 'em',
  del: 'del',
  codespan: 'code',
  blockquote: 'blockquote',
  code: 'pre',
  br: 'br',
  hr: 'hr',
  list_item: 'li',
};

function appendTokens(parent, tokens) {
  for (const token of tokens) {
    const { type, text } = token;
    if (type === 'space') continue;
    if (type === 'text' && token.tokens) {
      appendTokens(parent, token.tokens);
      continue;
    }
    let tag = tags[type];
    if (type === 'list') tag = token.ordered ? 'ol' : 'ul';
    if (type === 'heading') tag = token.depth <= 2 ? 'h3' : 'h4';
    if (type === 'link') {
      let url;
      try {
        url = new URL(token.href);
      } catch {
        /* Render the label alone. */
      }
      const safe =
        url &&
        ['https:', 'http:', 't3-thread:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !token.href.includes('[redacted]');
      const el = document.createElement(safe ? 'a' : 'span');
      if (safe) {
        el.href = url.href;
        el.target = '_blank';
        el.rel = 'noreferrer noopener';
      }
      appendTokens(el, token.tokens);
      parent.append(el);
      continue;
    }
    if (type === 'table') {
      const table = document.createElement('table');
      for (const [index, cells] of [token.header, ...token.rows].entries()) {
        const row = table.insertRow();
        for (const cell of cells) {
          const el = document.createElement(index ? 'td' : 'th');
          appendTokens(el, cell.tokens);
          row.append(el);
        }
      }
      parent.append(table);
      continue;
    }
    if (!tag) {
      parent.append(type === 'checkbox' ? (token.checked ? '☑ ' : '☐ ') : text || '');
      continue;
    }
    const el = document.createElement(tag);
    if (tag === 'ol') el.start = token.start;
    const children = token.items || token.tokens;
    if (children) appendTokens(el, children);
    else if (text) el.textContent = text;
    parent.append(el);
  }
}

export function renderMarkdown(target, text) {
  const fragment = document.createDocumentFragment();
  try {
    appendTokens(fragment, lexer(text, { gfm: true, breaks: true }));
    target.replaceChildren(fragment);
  } catch {
    target.textContent = text;
  }
}
