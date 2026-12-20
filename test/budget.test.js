import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { scheduleInsights } from '../bridge/enrich.js';
import { work, saveInsights, versions, feedPage } from '../worker/smart-feed.js';
import worker from '../worker/index.js';

test('AI polling sleeps only on a confirmed empty version and wakes on updates and retry deadlines', async () => {
  let time = 0,
    version = 1,
    jobs = [];
  const monitor = scheduleInsights(
    async () => ({ version, jobs, retryAfter: 1800 }),
    () => time,
  );
  const { call, due } = monitor;
  await call('actions');
  assert.equal(due(), true);
  await call('insights');
  for (let tick = 1; tick < 120; tick++) {
    time = tick * 15000;
    await call('actions');
    assert.equal(due(), false);
  }
  time += 15000;
  assert.equal(due(), true);
  await call('insights/jobs', '{}');
  assert.equal(due(), false);
  version++;
  await call('actions');
  assert.equal(due(), true);
  jobs = [{}];
  await call('insights');
  assert.equal(due(), true);
  jobs = [];
  await call('insights');
  for (const path of ['events', 'review', 'questions/sync', 'actions/demo/ack', 'providers']) {
    assert.equal(due(), false);
    await call(path, '{}');
    assert.equal(due(), true);
    await call('insights');
  }
  version = undefined;
  await call('actions');
  await call('insights');
  assert.equal(due(), true);
});

// Use the SQL engine's own rows_read, including trigger and index work.
function metered(raw) {
  let reads = 0;
  const count = (r) => {
    assert.ok(Number.isFinite(r.meta.rows_read));
    reads += r.meta.rows_read;
    return r;
  };
  function wrap(stmt) {
    return {
      stmt,
      bind: (...args) => wrap(stmt.bind(...args)),
      async run() {
        return count(await stmt.run());
      },
      async all() {
        return count(await stmt.all());
      },
      async first() {
        return count(await stmt.all()).results[0] ?? null;
      },
    };
  }
  return {
    prepare: (sql) => wrap(raw.prepare(sql)),
    batch: async (arr) => (await raw.batch(arr.map((q) => q.stmt))).map(count),
    take() {
      const value = reads;
      reads = 0;
      return value;
    },
  };
}

test('migration, incremental feed and AI polling stay within the single-owner D1 budget', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      d1Databases: ['DB'],
    }),
  );
  t.after(() => mf.dispose());
  const raw = await mf.getD1Database('DB');
  const migrate = async (file) => {
    for (const sql of unstable_splitSqlQuery(readFileSync('worker/migrations/' + file, 'utf8')))
      await raw.prepare(sql).run();
  };
  const files = readdirSync('worker/migrations')
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const name of files.filter((f) => f < '0006')) await migrate(name);
  const url = 'https://example.org/v1';
  const provider = { kind: 'chat', url, model: 'review' };
  const pref = {
    enabled: true,
    url,
    model: 'short',
    limit: 135,
    grouping: true,
    summaryInstructions: '',
    priority: { ...provider, enabled: true, instructions: '' },
  };
  await raw
    .prepare("INSERT INTO preferences VALUES ('providers',?),('summary',?)")
    .bind(
      JSON.stringify({ urls: [url], suggestion: 'short', priorityProviders: [provider] }),
      JSON.stringify(pref),
    )
    .run();
  const keys = await versions(pref);
  await raw
    .prepare(
      `WITH RECURSIVE q(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM q WHERE i<12000)
 INSERT INTO events(id,dedupe_key,project,branch,title,status,url,thread_key,summary,created_at,media_key,priority_key,summary_key)
 SELECT printf('%032x',i),printf('%064x',i),'Demo','main','Title','turn_completed','https://example.org/thread/'||(i%76),'https://example.org/thread/'||(i%76),'Done',strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||(240+i)||' seconds'),'demo',?,? FROM q`,
    )
    .bind(keys.priority, keys.summary)
    .run();
  for (const name of files.filter((f) => f >= '0006')) await migrate(name);
  const DB = metered(raw);
  const secret = crypto.randomUUID(),
    owner = crypto.randomUUID();
  const env = {
    DB,
    BRIDGE_TOKEN: secret,
    PASSCODE: owner,
    AUTH_MODE: 'passcode',
    MEDIA: { async put() {} },
  };
  const get = (path, token, headers = {}) =>
    worker.fetch(
      new Request('https://example.org/api/' + path, {
        headers: { authorization: 'Bearer ' + token, ...headers },
      }),
      env,
    );
  const first = await get('events', owner);
  const initial = await first.json();
  assert.equal(initial.events.length, 76);
  let tag = first.headers.get('etag');
  assert.ok(tag && !tag.includes('Demo'));
  const cold = DB.take();
  assert.equal((await get('events', secret, { 'if-none-match': tag })).status, 401);
  const unchanged = await get('events', owner, { 'if-none-match': 'W/' + tag });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  const idle = DB.take();
  assert.equal(idle, 1);
  const queue = await (await get('bridge/actions', secret)).json();
  assert.deepEqual(queue.actions, []);
  const actionPoll = DB.take();
  assert.equal(actionPoll, 1);
  assert.equal((await work(DB)).jobs.length, 0);
  DB.take();
  const data = {
    dedupe_key: crypto.randomUUID().replaceAll('-', '').repeat(2),
    project: 'Demo',
    title: 'Update',
    status: 'turn_completed',
    url: 'https://example.org/thread/5',
    summary: 'Completed',
    branch: 'main',
    created_at: new Date().toISOString(),
  };
  const body = new FormData();
  body.append('event', JSON.stringify(data));
  body.append('media', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'test.svg');
  const res = await worker.fetch(
    new Request('https://example.org/api/bridge/events', {
      method: 'POST',
      headers: { 'content-length': '1500', Authorization: 'Bearer ' + secret },
      body,
    }),
    env,
  );
  assert.equal(res.status, 201);
  const { id } = await res.json();
  async function delta() {
    const r = await get('events', owner, { 'if-none-match': tag, 'x-t3-delta': '1' });
    assert.equal(r.status, 200);
    assert.notEqual(r.headers.get('etag'), tag);
    tag = r.headers.get('etag');
    const { events } = await r.json();
    assert.equal(events.filter((row) => typeof row !== 'string').length, 1);
    return events.find((row) => row.id === id);
  }
  const card = await delta();
  assert.equal(card.historyCount, initial.events.find((e) => e.url === data.url).historyCount + 1);
  const batch = await work(DB);
  assert.equal(batch.jobs.length, 1);
  assert.equal(batch.jobs[0].id, id);
  assert.equal(batch.jobs[0].event.previous.length, 3);
  const saved = await saveInsights(DB, {
    keys: batch.keys,
    results: [
      {
        id,
        revision: 0,
        priority: { source: 'chat', confidence: 0.84, score: 90, reason: 'urgent' },
        summary: { source: 'model', text: 'Great' },
      },
    ],
  });
  assert.equal(saved.applied, 1);
  assert.equal(batch.exhausted, true);
  assert.equal((await delta()).subtitle, 'Great');
  const cycle = DB.take();
  const post = (path, token, payload) =>
    worker.fetch(
      new Request('https://example.org/api/' + path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'content-length': '512',
        },
        body: JSON.stringify(payload),
      }),
      env,
    );
  const attempt = crypto.randomUUID();
  const beforeDecision = await work(raw);
  assert.equal(beforeDecision.overflow, false);
  assert.equal(beforeDecision.jobs.length, 0);
  assert.equal((await post('actions', owner, { id: attempt, event_id: id, kind: 'skip' })).status, 201);
  assert.equal((await delta()).delivery, 'queued');
  const pending = await (await get('bridge/actions', secret)).json();
  assert.equal(pending.actions.length, 1);
  assert.equal(pending.workVersion, beforeDecision.workVersion);
  assert.equal(pending.actionVersion, beforeDecision.actionVersion + 1);
  assert.equal(
    (await post('bridge/actions/' + attempt + '/ack', secret, { delivery: 'skipped' })).status,
    200,
  );
  assert.equal((await delta()).delivery, 'skipped');
  const afterDecision = await (await get('bridge/actions', secret)).json();
  assert.equal(afterDecision.workVersion, pending.workVersion);
  assert.equal(afterDecision.actionVersion, pending.actionVersion);
  const swipe = DB.take();
  const estimate = 5760 * (idle + actionPoll) + 400 * cycle + 200 * swipe + 20 * cold;
  t.diagnostic(JSON.stringify({ idle, actionPoll, cold, cycle, swipe, estimate }));
  assert.ok(estimate < 50000);
  await raw.prepare('DELETE FROM actions WHERE event_id=?').bind(id).run();
  const prior = tag;
  await raw.prepare('UPDATE events SET priority_retry=unixepoch()+1800 WHERE id=?').bind(id).run();
  const retry = await work(DB);
  assert.ok(retry.retryAfter > 1700 && retry.retryAfter <= 1800);
  assert.equal(retry.jobs.length, 0);
  await raw.prepare('DELETE FROM events WHERE id=?').bind(id).run();
  const restored = await feedPage(DB, prior, true);
  assert.ok(!restored.events.some((e) => e === id || e.id === id));
  assert.equal(restored.events.length, 76);
  await raw
    .prepare(
      "UPDATE preferences SET value=json_set(value,'$.grouping',json('false')) WHERE name='summary'",
    )
    .run();
  const flat = await feedPage(DB, restored.etag, true);
  assert.equal(flat.events.length, 150);
  assert.ok(flat.events.every((row) => typeof row === 'object' && row.historyCount === 0));
});

test('only a complete final AI batch suppresses the next scan, even across races and failures', async () => {
  let time = 0,
    version = 10,
    applied = 1,
    exhausted = true;
  const { call, due } = scheduleInsights(
    async (path, body) => {
      if (path === 'actions') return { version };
      if (!body) return { version, exhausted, jobs: [{}], retryAfter: null };
      return { ok: true, applied };
    },
    () => time,
  );
  const finish = async (result, changes) => {
    await call('insights');
    await call('insights', JSON.stringify({ results: [result] }));
    version += changes;
    await call('actions');
  };
  await call('actions');
  await finish({ priority: {} }, 1);
  assert.equal(due(), false);
  await finish({ priority: {} }, 2); // concurrent write
  assert.equal(due(), true);
  applied = 0;
  await finish({ priority: {} }, 1); // lost race with a review update
  assert.equal(due(), true);
  applied = 1;
  exhausted = false;
  await finish({ priority: {} }, 1);
  assert.equal(due(), true);
  exhausted = true;
  await finish({ priority: null }, 1);
  assert.equal(due(), false);
  time += 1800_000;
  assert.equal(due(), true);
});
