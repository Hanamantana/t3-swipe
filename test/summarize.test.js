import test from 'node:test';
import assert from 'node:assert/strict';
import { endpoints, subtitle } from '../bridge/summarize.js';
import { upload } from '../bridge/main.js';
import { journal } from '../bridge/delivery.js';

const key = crypto.randomUUID();
const url = 'https://example.org/v1';
const cfg = { SUMMARY_API_URLS: url, SUMMARY_API_KEY: key };
const prefs = { enabled: true, model: 'small', url, limit: 65 };
const event = {
  thread: 'local',
  status: 'turn_completed',
  title: 'Fixture',
  dedupe_key: 'e'.repeat(64),
  summary: '**Done**\n\n- [Read more](https://example.org)\n- Tests pass. '.repeat(4),
  sourceText: 'Detailed report. '.repeat(80),
};

test('summary destination is pinned locally and questions are never rewritten', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', () => {
    throw Error();
  });
  assert.throws(() => endpoints({ SUMMARY_API_URLS: 'http://example.org' }));
  for (const patch of [{ enabled: false }, { url: url + '.other' }, { limit: 1 }])
    assert.equal(await subtitle(event, { ...prefs, ...patch }, cfg), null);
  assert.equal(await subtitle({ ...event, status: 'pending_question' }, prefs, cfg), null);
  assert.equal(request.mock.calls.length, 0);
});
test('only subtitle and summary leave the bridge for storage, bounded even for long replies', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '**Tests passed**. '.repeat(12) } }] }),
  );
  const call = async (_, body) => {
    const card = JSON.parse(body.get('event'));
    assert.ok(card.subtitle.length <= prefs.limit);
    assert.match(card.subtitle, /^Tests passed/);
    assert.equal(card.summary, event.summary);
    assert.ok(!('sourceText' in card) && !('thread' in card));
    return { id: 'card' };
  };
  await upload(event, cfg, call, journal(':memory:'), prefs);
  const [target, opts] = fetch.mock.calls[0].arguments;
  assert.equal(target, url + '/chat/completions');
  assert.equal(opts.headers.authorization, 'Bearer ' + key);
  assert.equal(opts.redirect, 'error');
  assert.equal(JSON.parse(opts.body).messages[1].content, event.sourceText);
});
test('failed model uses a bounded local plain text fallback', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const result = await subtitle(event, prefs, cfg);
  assert.ok(result.length <= prefs.limit);
  assert.doesNotMatch(result, /\*|https:|\[Read/);
});
