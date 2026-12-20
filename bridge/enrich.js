import { scorePriority } from './priority.js';
import { summarize } from './summarize.js';

export async function enrich(call, cfg, events = []) {
  const projects = cfg.PROJECTS.split(',').map((p) => p.trim());
  const { jobs, keys, settings } = projects.includes('*')
    ? await call('insights')
    : await call('insights/jobs', JSON.stringify({ projects }));
  if (!jobs.length) return 0;
  const current = new Map(events.map((e) => [e.dedupe_key, e]));
  const allowed = jobs.filter(({ event }) => projects.includes('*') || projects.includes(event.project));
  // Limit concurrent work on the user's provider, and save each small batch promptly.
  for (let i = 0; i < allowed.length; i += 2) {
    const results = await Promise.all(
      allowed.slice(i, i + 2).map(async (job) => {
        const { event, revision, id } = job;
        const local = current.get(job.dedupe_key);
        const [priority, summary] = await Promise.all([
          job.rate ? scorePriority(event, settings.priority, cfg) : undefined,
          job.summarize
            ? summarize({ ...event, sourceText: local?.sourceText }, settings, cfg)
            : undefined,
        ]);
        return { id, revision, priority, summary };
      }),
    );
    await call('insights', JSON.stringify({ keys, results }));
  }
  return allowed.length;
}

// Scope the idle marker to one bridge process and one project allowlist.
// Only sleep on an empty queue or a fully acknowledged final batch. A
// restart, outage or older Worker leaves subsequent checks enabled.
export function scheduleInsights(request, now = Date.now) {
  let idleVersion;
  let retryAt = 0;
  let currentVersion;
  let pending;
  const call = async (path, body) => {
    const result = await request(path, body);
    if (path === 'actions') {
      currentVersion = result.version;
    } else if ((path === 'insights' && !body) || path === 'insights/jobs') {
      idleVersion = result.jobs?.length === 0 ? result.version : undefined;
      retryAt = result.retryAfter == null ? Infinity : now() + result.retryAfter * 1000;
      pending =
        result.exhausted && Number.isSafeInteger(result.version) && result.jobs.length
          ? { version: result.version, left: result.jobs.length }
          : undefined;
    } else if (path === 'insights' && body && pending) {
      // No empty follow-up scan after the final batch. The next actions poll
      // confirms the expected clock. Any concurrent change wakes us up.
      const { results } = JSON.parse(body);
      if (result.applied !== results.length) pending = undefined;
      else {
        pending.left -= result.applied;
        pending.version += result.applied;
        if (results.some((r) => r.priority === null || r.summary?.source === 'fallback'))
          retryAt = Math.min(retryAt, now() + 1800_000);
        if (!pending.left) {
          idleVersion = pending.version;
          pending = undefined;
        }
      }
    } else if (body) {
      pending = undefined;
      // A publish or acknowledgement can land after this tick's action poll.
      idleVersion = undefined;
    }
    return result;
  };
  return {
    call,
    due: () => !Number.isSafeInteger(idleVersion) || idleVersion !== currentVersion || now() >= retryAt,
  };
}
