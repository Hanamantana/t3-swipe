import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createSwipeMcpServer } from '../mcp/server.js';
import { openOutbox } from '../mcp/outbox.js';
import { publishOutbox, receive } from '../bridge/main.js';
import { resolve } from 'node:path';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import worker from '../worker/index.js';

const bridge = crypto.randomUUID(),
  owner = crypto.randomUUID();
const data = {
  title: 'Demo',
  project: 'Sandbox',
  branch: 'main',
  status: 'turn_completed',
  url: 'https://example.org/thread',
  summary: 'Done',
  subtitle: 'Short',
  created_at: new Date().toISOString(),
  dedupe_key: 'a'.repeat(64),
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
function form(event = data) {
  const body = new FormData();
  body.append('event', JSON.stringify(event));
  body.append('media', new Blob([svg], { type: 'image/svg+xml' }), 'cover.svg');
  return body;
}

async function fixtureWorker(t) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      d1Databases: ['DB'],
      r2Buckets: ['MEDIA'],
    }),
  );
  t.after(() => mf.dispose());
  const env = {
    DB: await mf.getD1Database('DB'),
    MEDIA: await mf.getR2Bucket('MEDIA'),
    AUTH_MODE: 'passcode',
    BRIDGE_TOKEN: bridge,
    PASSCODE: owner,
  };
  for (const file of ['0001', '0002', '0003', '0004', '0005', '0006', '0007']) {
    const migration = readFileSync('worker/migrations/' + file + '.sql', 'utf8');
    for (const sql of unstable_splitSqlQuery(migration)) await env.DB.prepare(sql).run();
  }
  const call = (path, token, body) =>
    worker.fetch(
      new Request('https://example.org' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'content-length': '1024',
          authorization: 'Bearer ' + token,
          ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
      }),
      env,
    );
  return { env, call };
}

test('Feed prioritizes open questions, then errors, before applying the 150-card limit', async (t) => {
  const { env, call } = await fixtureWorker(t);
  const insert = env.DB.prepare(
    `INSERT INTO events (id,dedupe_key,project,title,branch,status,url,summary,created_at,media_key)
     VALUES (?1,?1,'Example',?1,'main',?2,'','Summary',?3,?1)`,
  );
  const card = (id, status, day) => insert.bind(id, status, new Date(day * 86400000).toISOString());
  await env.DB.batch([
    card('done', 'turn_completed', 8),
    card('pr', 'pr_ready', 9),
    card('error-old', 'error', 3),
    card('error-new', 'error', 5),
    card('question-old', 'pending_question', 1),
    card('question-new', 'pending_question', 2),
    card('answered', 'pending_question', 10),
    card('skipped', 'error', 11),
    card('delivery-failed', 'turn_completed', 4),
    env.DB.prepare(`INSERT INTO actions (id,event_id,kind,text,delivery) VALUES
      ('a','answered','comment','ok','delivered'),
      ('s','skipped','skip','','skipped'),
      ('f','delivery-failed','comment','ok','failed')`),
  ]);
  const order = async () => (await (await call('/api/events', owner)).json()).events.map((e) => e.id);
  const urgent = ['question-new', 'question-old', 'error-new', 'delivery-failed', 'error-old'];
  assert.deepEqual(await order(), [...urgent, 'pr', 'done', 'skipped', 'answered']);

  await env.DB.prepare(
    `WITH RECURSIVE seq(i) AS (
    VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<155
  ) INSERT INTO events (id,dedupe_key,project,title,branch,status,url,summary,created_at,media_key)
    SELECT i,i,'Example','Finished','main','turn_completed','','Summary','2026-01-01',i FROM seq`,
  ).run();
  const page = await order();
  assert.equal(page.length, 150);
  assert.deepEqual(page.slice(0, urgent.length), urgent);
  assert.deepEqual(await order(), page);
});

test('Private D1/R2 roundtrip and principal isolation', async (t) => {
  const { env, call } = await fixtureWorker(t);
  assert.equal((await call('/health')).status, 200);
  assert.equal((await call('/api/events', bridge)).status, 401);
  assert.equal((await call('/api/bridge/actions', owner)).status, 401);
  const settings = '/api/settings';
  const endpoint = 'https://example.org/v1';
  const pref = { enabled: true, limit: 90, url: endpoint, model: 'short' };
  assert.equal((await call(settings, bridge)).status, 401);
  assert.equal((await call(settings, owner, pref)).status, 400);
  assert.equal(
    (await call('/api/bridge/providers', bridge, { urls: [endpoint], suggestion: 'fast' })).status,
    200,
  );
  assert.equal((await (await call(settings, owner)).json()).enabled, false);
  assert.equal((await call(settings, owner, { ...pref, limit: 999 })).status, 400);
  assert.equal((await call(settings, owner, pref)).status, 200);
  assert.deepEqual((await (await call('/api/bridge/actions', bridge)).json()).settings, {
    ...pref,
    urls: [endpoint],
    summaryInstructions: '',
    grouping: true,
    priority: { enabled: false, model: '', url: '', instructions: '', projects: {}, providers: [] },
  });
  const ingest = '/api/bridge/events';
  assert.equal((await call(ingest, bridge, form({ ...data, url: 'javascript:alert(1)' }))).status, 400);
  const first = await call(ingest, bridge, form());
  assert.equal(first.status, 201);
  const { id } = await first.json();
  assert.equal((await (await call(ingest, bridge, form())).json()).id, id);
  const { events } = await (await call('/api/events', owner)).json();
  assert.equal(events.length, 1);
  assert.equal(events[0].subtitle, 'Short');
  assert.equal(events[0].url, data.url);
  // Old D1 rows remain usable without waiting for the thread to change again.
  await env.DB.prepare('UPDATE events SET url=? WHERE id=?')
    .bind('t3-thread://v2/test/mcp:demo', id)
    .run();
  const legacyFeed = await (await call('/api/events', owner)).json();
  assert.equal(legacyFeed.events[0].url, 'https://app.t3.codes/threads/test/mcp%3Ademo');
  assert.equal((await call(events[0].media_url)).status, 401);
  const media = await call(events[0].media_url, owner);
  assert.match(media.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await media.text(), svg);
  const action = { id: crypto.randomUUID(), event_id: id, kind: 'comment', text: 'hello' };
  const submit = (body) => call('/api/actions', owner, body);
  assert.equal((await submit(action)).status, 201);
  assert.equal((await submit(action)).status, 200);
  assert.equal((await submit({ ...action, text: 'different' })).status, 409);
  assert.equal((await submit({ ...action, id: crypto.randomUUID() })).status, 409);
  const queue = async () => (await (await call('/api/bridge/actions', bridge)).json()).actions;
  assert.equal((await queue())[0].dedupe_key, data.dedupe_key);
  const ack = (delivery) => call('/api/bridge/actions/' + action.id + '/ack', bridge, { delivery });
  assert.equal((await ack('queued')).status, 400);
  assert.equal((await ack('dry_run')).status, 200);
  assert.equal((await ack('dry_run')).status, 200);
  assert.equal((await ack('delivered')).status, 409);
  assert.deepEqual(await queue(), []);
  const q = {
    id: '0',
    header: 'Question',
    question: 'Which?',
    options: [{ label: 'A' }, { label: 'B' }],
    required: true,
    allowCustomAnswer: false,
    multiSelect: false,
  };
  const native = {
    ...data,
    status: 'pending_question',
    dedupe_key: 'b'.repeat(64),
    interaction: { source: 'native', type: 'decision', questions: [q] },
  };
  const reply = { answers: [{ indices: [1], custom: '' }], comment: '' };
  const posted = await call(ingest, bridge, form(native));
  assert.equal(posted.status, 201);
  const { id: qid } = await posted.json();
  const choose = (kind, answer = reply) =>
    submit({ id: crypto.randomUUID(), event_id: qid, kind, answer, text: 'unsafe' });
  for (const kind of ['skip', 'approve', 'comment']) assert.equal((await choose(kind)).status, 400);
  for (const indices of [[], [2], [0, 1], [1, 1]]) {
    assert.equal((await choose('answer', { answers: [{ indices }] })).status, 400);
  }
  assert.equal((await choose('answer', { answers: [{ indices: [], custom: 'override' }] })).status, 400);
  assert.equal((await choose('answer')).status, 201);
  const [nativeAction] = await queue();
  assert.equal(nativeAction.kind, 'answer');
  assert.deepEqual(nativeAction.answer, reply);
  assert.equal(nativeAction.source, 'native');
  assert.equal(
    (await call('/api/bridge/actions/' + nativeAction.id + '/ack', bridge, { delivery: 'dry_run' }))
      .status,
    200,
  );
  assert.equal(
    (await call(ingest, bridge, form({ ...native, dedupe_key: 'c'.repeat(64) }))).status,
    201,
  );

  const dir = mkdtempSync('./.mcp-test-e2e-');
  const outbox = openOutbox(dir);
  const server = createSwipeMcpServer({
    outbox,
    clientId: 'fixture',
    mediaRoot: resolve('worker/public/icons'),
  });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => {
    await client.close();
    await server.close();
    outbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const tool = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const fixture = await tool('swipe_compare', {
    project: 'Test',
    title: 'Icons',
    summary: 'Compare',
    left: { label: 'First', path: 'icon-192.png' },
    right: { label: 'Second', path: 'icon-512.png' },
  });
  const agent = async (path, body) => {
    const r = await call(
      '/api/bridge/' + path,
      bridge,
      typeof body === 'string' ? JSON.parse(body) : body,
    );
    assert.ok(r.ok, 'HTTP ' + r.status + ' on ' + path);
    return r.json();
  };
  assert.equal(await publishOutbox(outbox, { PROJECTS: 'Other' }, agent), 0);
  assert.equal(await publishOutbox(outbox, { PROJECTS: 'Test' }, agent), 1);
  assert.equal(await publishOutbox(outbox, { PROJECTS: 'Test' }, agent), 0);
  assert.deepEqual(await agent('questions/sync', JSON.stringify({ keys: [] })), { retired: 1 });
  const feed = async () => (await (await call('/api/events', owner)).json()).events;
  const beforeRestore = (await feed()).length;
  await agent('questions/sync', JSON.stringify({ keys: ['c'.repeat(64)] }));
  assert.equal((await feed()).length, beforeRestore + 1);
  assert.deepEqual(await agent('questions/sync', JSON.stringify({ keys: [] })), { retired: 1 });
  const [comparison] = await feed();
  assert.equal(comparison.interaction.type, 'compare');
  assert.equal(comparison.media_urls.length, 2);
  assert.equal((await call(comparison.media_urls[1])).status, 401);
  assert.equal((await call(comparison.media_url + '/2', owner)).status, 404);
  assert.deepEqual(
    Buffer.from(await (await call(comparison.media_urls[1], owner)).arrayBuffer()),
    readFileSync('worker/public/icons/icon-512.png'),
  );
  const answer = { ...reply, comment: 'Use the larger icon' };
  assert.equal(
    (await submit({ event_id: comparison.id, id: crypto.randomUUID(), kind: 'answer', answer })).status,
    201,
  );
  await receive(agent, null, null, { DRY_RUN: 'true' }, outbox);
  assert.deepEqual(await queue(), []);
  const result = await tool('swipe_status', { id: fixture.id });
  assert.equal(result.state, 'resolved');
  assert.deepEqual(result.answers[0].labels, ['Second']);
  assert.equal(result.note, answer.comment);
  const notification = await tool('swipe_notify', { project: 'Test', title: 'Update', summary: 'done' });
  await publishOutbox(outbox, { PROJECTS: '*' }, agent);
  const info = (await feed()).find((e) => e.interaction?.type === 'info');
  assert.equal(
    (await submit({ event_id: info.id, id: crypto.randomUUID(), kind: 'approve' })).status,
    400,
  );
  assert.equal((await submit({ event_id: info.id, id: crypto.randomUUID(), kind: 'skip' })).status, 201);
  await receive(agent, null, null, {}, outbox);
  assert.ok((await tool('swipe_status', { id: notification.id })).dismissed);
  env.AUTH_MODE = 'access';
  assert.equal((await call('/api/events', owner)).status, 401);
});

test('Smart feed groups only updates from one thread, keeps questions, ranks before limit and caches by revision', async (t) => {
  const { env, call } = await fixtureWorker(t);
  const now = Date.now();
  const post = async (row) => {
    const r = await call(
      '/api/bridge/events',
      bridge,
      form({
        ...data,
        subtitle: null,
        ...row,
        dedupe_key: crypto.randomUUID().replaceAll('-', '').repeat(2),
        created_at: new Date(now - row.age * 3600000).toISOString(),
      }),
    );
    assert.equal(r.status, 201);
    return (await r.json()).id;
  };
  const old = await post({ status: 'error', age: 10, summary: 'Build failed.' });
  const newest = await post({ age: 8, summary: 'Build is green and merged.' });
  const other = await post({ age: 7, url: 'https://example.org/different', project: 'Other' });
  const incident = await post({ age: 0, url: 'https://example.org/outage', status: 'error' });
  const q = await post({ age: 1, status: 'pending_question' });
  const second = await post({ age: 13, status: 'pending_question' });
  const info = await post({ age: 2, interaction: { type: 'info', source: 'mcp', questions: [] } });
  const events = async () => (await (await call('/api/events', owner)).json()).events;
  const initial = await events();
  assert.equal(initial.length, 6);
  assert.equal(initial.find((e) => e.id === newest).historyCount, 1);
  assert.ok(!initial.some((e) => e.id === old));
  assert.deepEqual(
    initial.slice(0, 3).map((e) => e.id),
    [q, second, incident],
  );
  const historyPath = '/api/events/' + newest + '/history';
  assert.equal((await call(historyPath, bridge)).status, 401);
  const history = (await (await call(historyPath, owner)).json()).events;
  assert.deepEqual(
    history.map((e) => e.id),
    [old],
  );
  assert.equal(history[0].summary, 'Build failed.');
  assert.equal(history[0].url, data.url);
  assert.ok(!('dedupe_key' in history[0]));
  const api = '/api/bridge/insights';
  const jobs = async () => await (await call(api, bridge)).json();
  assert.equal((await call(api, owner)).status, 401);
  assert.equal((await jobs()).jobs.length, 0);
  const server = { url: 'https://example.org/v1beta', kind: 'decisions', model: 'priority' };
  const pref = {
    enabled: true,
    url: 'https://example.org/v1',
    model: 'short',
    limit: 120,
    grouping: true,
    priority: {
      enabled: true,
      model: server.model,
      url: server.url,
      projects: {},
      instructions: 'Urgent incidents first',
    },
  };
  const save = async (data) => (await call('/api/settings', owner, data)).status;
  assert.equal(await save(pref), 400);
  await call('/api/bridge/providers', bridge, {
    urls: [pref.url],
    suggestion: 'short',
    priorityProviders: [server],
  });
  assert.equal(await save({ ...pref, priority: { ...pref.priority, projects: { Other: 200 } } }), 400);
  assert.equal(await save(pref), 200);
  const batch = await jobs();
  assert.equal(batch.jobs.length, 6);
  assert.equal(batch.jobs.find((e) => e.id === q).summarize, false);
  assert.equal(batch.jobs.find((e) => e.id === info).summarize, false);
  assert.equal(batch.jobs.find((e) => e.id === newest).event.previous[0].summary, 'Build failed.');
  const results = batch.jobs.map(({ id, revision, summarize }) => ({
    id,
    revision,
    priority: {
      score: id === incident ? 98 : id === other ? 84 : 11,
      source: 'decisions',
      confidence: 0.85,
      nextAction: 'fix',
      actionConfidence: 0.91,
      reason: id === incident ? 'urgent' : 'routine',
    },
    // A mixed result for a question or MCP card must still save its priority.
    ...(summarize || id === q || id === info ? { summary: { text: 'Changed.', source: 'model' } } : {}),
  }));
  const body = { keys: batch.keys, results };
  const version = async () => (await env.DB.prepare('SELECT version FROM feed_clock').first()).version;
  const before = await version();
  const receipt = await call(api, bridge, body);
  assert.equal(receipt.status, 200);
  assert.equal((await receipt.json()).applied, results.length);
  assert.equal(await version(), before + results.length);
  const protectedRows = results.filter(({ id }) => id === q || id === info);
  const summariesOnly = protectedRows.map(({ id, revision, summary }) => ({ id, revision, summary }));
  const skipped = await call(api, bridge, { keys: batch.keys, results: summariesOnly });
  assert.equal((await skipped.json()).applied, 0);
  assert.equal(await version(), before + results.length);
  for (const { id } of protectedRows) {
    const row = await env.DB.prepare(
      'SELECT priority_key,subtitle,summary_key,summary_retry FROM events WHERE id=?',
    )
      .bind(id)
      .first();
    assert.deepEqual(row, {
      priority_key: batch.keys.priority,
      subtitle: null,
      summary_key: null,
      summary_retry: null,
    });
  }
  assert.equal((await jobs()).jobs.length, 0);
  const ranked = await events();
  assert.equal(ranked[0].id, incident);
  assert.equal(ranked.find((e) => e.id === q).priority.score, 55);
  assert.equal(ranked[0].priority.nextAction, 'fix');
  assert.equal(ranked[0].priority.actionConfidence, 0.91);
  assert.equal(ranked.find((e) => e.id === newest).subtitle, 'Changed.');
  assert.ok(
    ranked.find((e) => e.id === second).priority.score > ranked.find((e) => e.id === q).priority.score,
  );
  assert.equal(await save({ ...pref, priority: { ...pref.priority, projects: { Other: 20 } } }), 200);
  assert.equal((await events())[0].id, other);
  assert.equal((await jobs()).jobs.length, 0);
  assert.equal(
    await save({ ...pref, priority: { ...pref.priority, instructions: 'Different rubric' } }),
    200,
  );
  await call(api, bridge, body);
  const fresh = await jobs();
  assert.ok(fresh.jobs.every((e) => e.rate && !e.summarize));
  assert.equal(fresh.jobs.length, 6);
  assert.equal((await events()).find((e) => e.id === incident).priority.source, 'fallback');
  assert.equal(
    await save({
      ...pref,
      enabled: false,
      grouping: false,
      priority: { ...pref.priority, enabled: false },
    }),
    200,
  );
  const expanded = await events();
  assert.equal(expanded.length, 7);
  assert.ok(expanded.every((e) => !e.priority && !e.historyCount && !e.subtitle));
  assert.ok(expanded.some((e) => e.id === old));
  assert.equal((await jobs()).jobs.length, 0);
});

test('Insight jobs persist once, suppress stale work after PR changes and retry a provider failure later', async (t) => {
  const { call, env } = await fixtureWorker(t);
  const provider = { url: 'https://example.org/v1beta', model: 'ranker', kind: 'decisions' };
  const control = async (path, body) => {
    const res = await call(
      '/api/bridge/' + path,
      bridge,
      typeof body === 'string' ? JSON.parse(body) : body,
    );
    assert.ok(res.ok, 'Bridge failed with ' + res.status);
    return res.json();
  };
  await control('providers', {
    urls: [],
    suggestion: '',
    priorityProviders: [provider],
    priorityDefault: true,
  });
  const { id } = await control(
    'events',
    form({ ...data, review: { state: 'open', checks: 'pending' } }),
  );
  const initial = await control('insights');
  assert.equal(initial.jobs[0].revision, 0);
  assert.ok(initial.jobs[0].rate && !initial.jobs[0].summarize);
  const update = {
    id,
    key: data.dedupe_key,
    review: { state: 'merged', checks: 'passing' },
    created_at: new Date().toISOString(),
  };
  assert.equal((await control('review', update)).updated, 1);
  assert.equal((await control('review', update)).updated, 0);
  await control('insights', { keys: initial.keys, results: [{ id, revision: 0, priority: null }] });
  const changed = await control('insights');
  assert.equal(changed.jobs[0].revision, 1);
  assert.equal(changed.jobs[0].event.review.state, 'merged');
  const { enrich } = await import('../bridge/enrich.js');
  const cfg = {
    PROJECTS: 'Sandbox',
    DECISIONS_API_URL: provider.url,
    DECISIONS_API_KEY: crypto.randomUUID(),
  };
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  assert.equal(await enrich(control, cfg), 1);
  assert.equal(await enrich(control, cfg), 0);
  assert.equal(fetch.mock.calls.length, 1);
  const first = async () => (await (await call('/api/events', owner)).json()).events[0];
  assert.equal((await first()).priority.source, 'fallback');
  await env.DB.prepare('UPDATE events SET priority_retry=unixepoch()-1').run();
  fetch.mock.mockImplementation(async () =>
    Response.json({
      answers: Object.fromEntries(
        ['urgency', 'production_impact', 'blockage', 'risk', 'completeness'].map((key) => [
          key,
          { score: key === 'completeness' ? 0 : 4, confidence: 0.95 },
        ]),
      ),
    }),
  );
  assert.equal(await enrich(control, cfg), 1);
  assert.equal((await first()).priority.score, 100);
  assert.equal((await first()).priority.source, 'decisions');
  assert.equal(await enrich(control, cfg), 0);
  assert.equal(fetch.mock.calls.length, 2);
});

test('failed deliveries: dismiss without a command, explicit retry once, stale and uncertain never replay', async (t) => {
  const { call } = await fixtureWorker(t);
  const post = async (n) => {
    const e = {
      ...data,
      dedupe_key: n.toString(16).padStart(64, '0'),
      created_at: new Date(n * 1e5).toISOString(),
    };
    return (await (await call('/api/bridge/events', bridge, form(e))).json()).id;
  };
  const fail = async (event_id, delivery = 'failed', reason) => {
    const id = crypto.randomUUID();
    assert.equal((await call('/api/actions', owner, { id, event_id, kind: 'approve' })).status, 201);
    assert.equal((await ack(id, delivery, reason)).status, 200);
    return id;
  };
  const ack = (id, delivery, reason) =>
    call('/api/bridge/actions/' + id + '/ack', bridge, { delivery, reason });
  const queue = async () => (await (await call('/api/bridge/actions', bridge)).json()).actions;
  const read = async () => (await (await call('/api/events', owner)).json()).events;
  const recover = (event_id, attempt, operation = 'retry', auth = owner) =>
    call('/api/actions/recover', auth, { event_id, attempt, operation });
  const first = await post(1);
  const original = await fail(first);
  assert.deepEqual((await read())[0].recovery, { attempt: original, stale: false, canRetry: true });
  assert.equal((await recover(first, original, 'retry', bridge)).status, 401);
  assert.equal((await recover(first, original)).status, 200);
  assert.equal((await recover(first, original)).status, 409);
  const [retry] = await queue();
  assert.notEqual(retry.id, original);
  assert.equal(retry.kind, 'approve');
  assert.equal((await ack(original, 'failed')).status, 409);
  assert.equal((await ack(retry.id, 'failed')).status, 200);
  assert.equal((await recover(first, original, 'dismiss')).status, 409);
  const second = await post(2);
  assert.deepEqual(
    (await read()).map((r) => r.id),
    [second],
  );
  assert.equal((await read())[0].historyCount, 1);
  const past = (await (await call('/api/events/' + second + '/history', owner)).json()).events;
  assert.equal(past[0].delivery, 'failed');
  assert.equal((await recover(first, retry.id)).status, 409);
  const uncertain = await fail(second, 'uncertain');
  const third = await post(3);
  assert.equal((await read()).find((e) => e.id === second).recovery.canRetry, false);
  assert.equal((await recover(second, uncertain)).status, 409);
  assert.equal((await recover(second, uncertain, 'dismiss')).status, 200);
  assert.equal((await read()).length, 1);
  const stale = await fail(third, 'failed', 'stale');
  assert.equal((await read())[0].recovery.stale, true);
  assert.equal((await recover(third, stale)).status, 409);
  assert.equal((await recover(third, stale, 'dismiss')).status, 200);
  assert.equal((await read())[0].delivery, 'skipped');
  assert.deepEqual(await queue(), []);
});

test('grouped heads survive reordering and retirement, preserve pending actions and release empty pages', async (t) => {
  const {
    env: { DB },
    call,
  } = await fixtureWorker(t);
  const rows = async () => (await (await call('/api/events', owner)).json()).events;
  const add = async (id, day) =>
    DB.prepare(
      `INSERT INTO events(id,dedupe_key,project,branch,title,status,url,thread_key,summary,created_at,media_key)
 VALUES(?1,?1,'Demo','main',?1,'turn_completed','https://example.org/t','https://example.org/t','Done',?2,?1)`,
    )
      .bind(id, new Date(day * 86400000).toISOString())
      .run();
  await add('a', 2);
  await add('b', 3);
  await add('c', 1);
  assert.deepEqual(
    (await rows()).map((e) => [e.id, e.historyCount]),
    [['b', 2]],
  );
  await DB.prepare(
    "INSERT INTO actions(id,event_id,kind,text) VALUES('test','a','comment','test')",
  ).run();
  assert.deepEqual(
    (await rows()).map((e) => [e.id, e.historyCount]),
    [
      ['b', 1],
      ['a', 0],
    ],
  );
  await DB.prepare("UPDATE actions SET delivery='uncertain'").run();
  assert.equal((await rows()).find((x) => x.id === 'a').recovery.stale, true);
  await DB.prepare('UPDATE actions SET dismissed_at=CURRENT_TIMESTAMP').run();
  assert.deepEqual(
    (await rows()).map((e) => [e.id, e.historyCount]),
    [['b', 2]],
  );
  await DB.prepare("UPDATE events SET created_at='2026-01-01T00:00:00.000Z' WHERE id='c'").run();
  assert.equal((await rows())[0].id, 'c');
  await DB.prepare("UPDATE events SET retired=1 WHERE id='c'").run();
  assert.deepEqual(
    (await rows()).map((e) => [e.id, e.historyCount]),
    [['b', 1]],
  );
  await DB.prepare("UPDATE events SET retired=0 WHERE id='c'").run();
  await DB.prepare("DELETE FROM events WHERE id='c'").run();
  assert.equal((await rows())[0].id, 'b');
  await DB.prepare('DELETE FROM events').run();
  for (const table of ['feed_heads', 'feed_groups', 'feed_pages']) {
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM ' + table).first()).n, 0);
  }
});

test('old handled pages can fill the tail, reopen and become archived again', async (t) => {
  const {
    env: { DB },
    call,
  } = await fixtureWorker(t);
  const list = async () => (await (await call('/api/events', owner)).json()).events;
  await DB.prepare(
    `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<400)
 INSERT INTO events(id,dedupe_key,project,branch,title,status,url,summary,created_at,media_key)
 SELECT printf('%04d',i),printf('%04d',i),'Demo','main','Test','turn_completed','','Done',
 strftime('%Y-%m-%dT%H:%M:%fZ','now','-' || (i%17) || ' days'),'test' FROM seq`,
  ).run();
  await DB.prepare(
    "INSERT INTO actions(id,event_id,kind,text,delivery) SELECT id,id,'skip','','skipped' FROM events",
  ).run();
  const ordered = async () =>
    (
      await DB.prepare('SELECT id FROM events ORDER BY created_at DESC,id ASC LIMIT 150').all()
    ).results.map((r) => r.id);
  assert.deepEqual(
    (await list()).map((r) => r.id),
    await ordered(),
  );
  assert.equal((await DB.prepare('SELECT sum(active) AS n FROM feed_heads').first()).n, 0);
  await DB.prepare("UPDATE actions SET delivery='failed' WHERE event_id='0016'").run();
  assert.equal((await list())[0].id, '0016');
  await DB.prepare("UPDATE actions SET dismissed_at=CURRENT_TIMESTAMP WHERE event_id='0016'").run();
  assert.deepEqual(
    (await list()).map((r) => r.id),
    await ordered(),
  );
});
