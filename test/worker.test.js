import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('Private D1/R2 roundtrip and principal isolation', async (t) => {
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
  for (const file of ['0001', '0002'])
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
  env.AUTH_MODE = 'access';
  assert.equal((await call('/api/events', owner)).status, 401);
});
