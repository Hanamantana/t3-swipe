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

// A Worker rolling back or forward can switch between clock formats. Never
// compare a legacy global version to an independent work version.
function workClock({ version, workVersion, actionVersion, overflow }) {
  if (Number.isSafeInteger(workVersion) && Number.isSafeInteger(actionVersion)) {
    return { version: workVersion, actionVersion, overflow: overflow !== false };
  }
  return Number.isSafeInteger(version) ? { version } : undefined;
}

// Scope the idle marker to one bridge process and one project allowlist.
// Only sleep on an empty queue or a fully acknowledged final batch. A
// restart, outage or older Worker leaves subsequent checks enabled.
export function scheduleInsights(request, now = Date.now) {
  let idle;
  let retryAt = 0;
  let current;
  let pending;
  const call = async (path, body) => {
    const result = await request(path, body);
    if (path === 'actions') {
      current = workClock(result);
    } else if ((path === 'insights' && !body) || path === 'insights/jobs') {
      const clock = workClock(result);
      idle = result.jobs?.length === 0 ? clock : undefined;
      retryAt = result.retryAfter == null ? Infinity : now() + result.retryAfter * 1000;
      pending =
        result.exhausted && clock && result.jobs.length
          ? { clock, left: result.jobs.length }
          : undefined;
    } else if (path === 'insights' && body && pending) {
      // No empty follow-up scan after the final batch. The next actions poll
      // confirms the expected clock. Any concurrent change wakes us up.
      const { results } = JSON.parse(body);
      if (result.applied !== results.length) pending = undefined;
      else {
        pending.left -= result.applied;
        pending.clock.version += result.applied;
        if (results.some((r) => r.priority === null || r.summary?.source === 'fallback'))
          retryAt = Math.min(retryAt, now() + 1800_000);
        if (!pending.left) {
          idle = pending.clock;
          pending = undefined;
        }
      }
    } else if (body) {
      // Acknowledgements update delivery only. The new Worker signals
      // candidate removal separately when accepting the original decision.
      if (current?.actionVersion !== undefined && /^actions\/[^/]+\/ack$/.test(path)) return result;
      pending = undefined;
      idle = undefined;
    }
    return result;
  };
  return {
    call,
    due: () =>
      !idle ||
      !current ||
      idle.version !== current.version ||
      (idle.actionVersion === undefined) !== (current.actionVersion === undefined) ||
      // A decision can expose a new candidate only beyond the last window.
      (idle.overflow && idle.actionVersion !== current.actionVersion) ||
      now() >= retryAt,
  };
}
