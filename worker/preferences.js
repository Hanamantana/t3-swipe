// The bridge publishes only its base URLs and a suggested model. Credentials stay local.
const store = (db, name, value) =>
  db
    .prepare(
      'INSERT INTO preferences(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
    )
    .bind(name, JSON.stringify(value))
    .run();

export async function preferences(db) {
  const { results } = await db.prepare('SELECT name,value FROM preferences').all();
  const values = Object.fromEntries(results.map((row) => [row.name, JSON.parse(row.value)]));
  const { urls = [], suggestion = '' } = values.providers || {};
  const selection = values.summary || {};
  const available = urls.includes(selection.url);
  return {
    urls,
    url: available ? selection.url : urls[0] || '',
    model: selection.model || suggestion,
    enabled: available && selection.enabled === true,
    limit: selection.limit || 180,
  };
}

const modelName = /^[a-zA-Z0-9][a-zA-Z0-9.:_+/@-]{0,149}$/;
export async function providers(db, data) {
  const { urls, suggestion } = data || {};
  if (
    !Array.isArray(urls) ||
    urls.length > 16 ||
    typeof suggestion !== 'string' ||
    (suggestion && !modelName.test(suggestion))
  )
    return false;
  for (const item of urls) {
    if (typeof item !== 'string' || item.length > 500 || !URL.canParse(item)) return false;
    const url = new URL(item);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return false;
  }
  await store(db, 'providers', { urls, suggestion });
  return true;
}

export async function saveSummary(db, data) {
  const { enabled, model, url, limit } = data || {};
  const { urls } = await preferences(db);
  if (
    typeof enabled !== 'boolean' ||
    typeof model !== 'string' ||
    typeof url !== 'string' ||
    (model && !modelName.test(model)) ||
    (url && !urls.includes(url)) ||
    (enabled && (!model || !url)) ||
    !Number.isInteger(limit) ||
    limit < 40 ||
    limit > 700
  )
    return false;
  await store(db, 'summary', { enabled, model, url, limit });
  return true;
}
