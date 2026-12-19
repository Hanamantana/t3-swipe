// Shared by the bridge, Worker and PWA. Each ID is one opaque path segment.
// In particular, an ID may itself contain percent-encoded text.
export function threadLink(environment, thread, prefix = '') {
  const segment = (id) => {
    if (typeof id !== 'string' || !id.trim() || id === '.' || id === '..') {
      throw new Error('Missing or invalid T3 link segment');
    }
    return encodeURIComponent(id);
  };
  const base = prefix || 'https://app.t3.codes/threads/' + segment(environment) + '/';
  return base + segment(thread);
}

export function webLink(value, { environment, allowHttp = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    if (url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')) return url.href;
    if (url.protocol !== 't3-thread:' || url.port || url.search || url.hash) return null;

    const parts = url.pathname.replace(/^\//, '').split('/').map(decodeURIComponent);
    if (url.host === 'v2' && parts.length === 2) return threadLink(parts[0], parts[1]);
    if (url.host === 'v2' || parts.length !== 1) return null;
    // Older MCP clients can omit the environment. Only the local bridge knows it.
    const env = url.host && url.host !== 'v1' ? decodeURIComponent(url.host) : environment;
    return threadLink(env, parts[0]);
  } catch {
    return null;
  }
}

export function isT3Link(href) {
  return href.startsWith('https://app.t3.codes/threads/');
}
