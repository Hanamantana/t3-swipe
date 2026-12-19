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
