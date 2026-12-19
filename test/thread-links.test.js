import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threadLink, webLink, isT3Link } from '../worker/public/thread-links.js';

test('mobile links preserve both opaque IDs including colon, slash and literal escapes', () => {
  for (const id of ['example', 'mcp:launch:demo', 'child:a%3Ab%2Fc', 'a/b?x#y', 'два слова']) {
    const href = threadLink('env', id);
    assert.equal(isT3Link(href), true);
    assert.deepEqual(new URL(href).pathname.split('/').map(decodeURIComponent), [
      '',
      'threads',
      'env',
      id,
    ]);
    const legacy = 't3-thread://v2/env/' + encodeURIComponent(id).replaceAll('%3A', ':');
    assert.equal(webLink(legacy), href);
    assert.equal(webLink(href), href);
  }
  assert.equal(threadLink('env', 'mcp:test'), 'https://app.t3.codes/threads/env/mcp%3Atest');
  assert.equal(
    threadLink('env', 'mcp:test', 'https://example.org/t/'),
    'https://example.org/t/mcp%3Atest',
  );
});

test('MCP shorthand is resolved only with an environment, unsafe links are not clickable', () => {
  const target = 'https://app.t3.codes/threads/env/demo';
  assert.equal(webLink('t3-thread://env/demo'), target);
  for (const link of ['t3-thread://v1/demo', 't3-thread:demo']) {
    assert.equal(webLink(link), null);
    assert.equal(webLink(link, { environment: 'env' }), target);
  }
  for (const link of [
    'javascript:alert(1)',
    'https://user:pass' + '@' + 'example.org/',
    't3-thread://v2/env',
    't3-thread://v2/env/',
    't3-thread://v2/env/%',
    't3-thread://v2/env/../secret',
    't3-thread://v2/env/id?redirect=evil',
  ]) {
    assert.equal(webLink(link), null);
  }
  assert.equal(webLink('http://example.org/'), null);
  assert.equal(webLink('http://example.org/', { allowHttp: true }), 'http://example.org/');
});
