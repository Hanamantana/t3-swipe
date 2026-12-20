import { clock } from './catalog.js';
// Only endpoint metadata is public to the owner. Keys live on the bridge.
const store = (db, name, value) =>
  db
    .prepare(
      'INSERT INTO preferences(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
    )
    .bind(name, JSON.stringify(value))
    .run();

const modelName = /^[a-zA-Z0-9][a-zA-Z0-9.:_+/@-]{0,149}$/;
const validModel = (name) => typeof name === 'string' && (!name || modelName.test(name));
const validUrl = (item) => {
  if (typeof item !== 'string' || item.length > 500 || !URL.canParse(item)) return false;
  const url = new URL(item);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (
    (local || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash
  );
};

export async function preferences(db) {
  return readSettings(await clock(db));
}

export function readSettings(state) {
  const values = { providers: JSON.parse(state.providers), summary: JSON.parse(state.summary) };
  const {
    urls = [],
    suggestion = '',
    priorityProviders: providers = [],
    priorityDefault = false,
  } = values.providers || {};
  const selection = values.summary || {};
  const priority = selection.priority;
  const selected = providers.find((p) => p.url === priority?.url);
  return {
    urls,
    url: urls.includes(selection.url) ? selection.url : urls[0] || '',
    model: selection.model || suggestion,
    enabled: urls.includes(selection.url) && selection.enabled === true,
    limit: selection.limit || 180,
    summaryInstructions: selection.summaryInstructions || '',
    grouping: selection.grouping ?? true,
    priority: {
      providers,
      url: selected?.url || providers[0]?.url || '',
      model: (selected && priority.model) || providers[0]?.model || '',
      enabled: priority ? !!selected && priority.enabled : !!providers.length && priorityDefault,
      instructions: priority?.instructions || '',
      projects: priority?.projects || {},
    },
  };
}

export async function providers(db, data) {
  const { urls, suggestion, priorityProviders = [], priorityDefault = false } = data || {};
  if (
    !Array.isArray(urls) ||
    urls.length > 16 ||
    !urls.every(validUrl) ||
    !validModel(suggestion) ||
    typeof priorityDefault !== 'boolean' ||
    !Array.isArray(priorityProviders) ||
    priorityProviders.length > 8 ||
    !priorityProviders.every(
      (p) =>
        p && validUrl(p.url) && p.model && validModel(p.model) && ['decisions', 'chat'].includes(p.kind),
    )
  )
    return false;
  await store(db, 'providers', {
    urls,
    suggestion,
    priorityDefault,
    priorityProviders: priorityProviders.map(({ url, model, kind }) => ({ url, model, kind })),
  });
  return true;
}

export async function saveSummary(db, data) {
  const current = await preferences(db);
  const {
    enabled,
    model,
    url,
    limit,
    grouping = current.grouping,
    summaryInstructions = current.summaryInstructions,
    priority = current.priority,
  } = data || {};
  if (
    typeof enabled !== 'boolean' ||
    !validModel(model) ||
    typeof url !== 'string' ||
    (url && !current.urls.includes(url)) ||
    (enabled && (!model || !url)) ||
    !Number.isInteger(limit) ||
    limit < 40 ||
    limit > 700 ||
    typeof grouping !== 'boolean' ||
    typeof summaryInstructions !== 'string' ||
    summaryInstructions.length > 1000 ||
    !priority
  )
    return false;
  const { enabled: on, url: base, model: choice, instructions = '', projects = {} } = priority;
  if (
    typeof on !== 'boolean' ||
    typeof base !== 'string' ||
    !validModel(choice) ||
    (base && !current.priority.providers.some((p) => p.url === base)) ||
    (on && (!choice || !base)) ||
    typeof instructions !== 'string' ||
    instructions.length > 1000 ||
    !projects ||
    typeof projects !== 'object' ||
    Array.isArray(projects) ||
    Object.keys(projects).length > 200 ||
    Object.entries(projects).some(
      ([k, v]) => !k.trim() || k.length > 180 || !Number.isInteger(v) || Math.abs(v) > 20,
    )
  )
    return false;
  await store(db, 'summary', {
    enabled,
    model,
    url,
    limit,
    grouping,
    summaryInstructions,
    priority: { enabled: on, url: base, model: choice, instructions, projects },
  });
  return true;
}
