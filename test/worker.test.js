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
  for (const file of ['0001', '0002', '0003'])
    for (const sql of readFileSync('worker/migrations/' + file + '.sql', 'utf8')
      .split(';')
      .filter((s) => s.trim()))
      await env.DB.prepare(sql).run();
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
