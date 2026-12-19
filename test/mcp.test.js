import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadAttachments } from '../mcp/media.js';
import { OUTBOX_DB_NAME, openOutbox } from '../mcp/outbox.js';
import { maskLog, validateUrl } from '../mcp/validate.js';

const SERVER_PATH = resolve('mcp/server.js');

// Valid minimal raster payloads (magic bytes + minimal structure).
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f80f00000101000518d84e0000000049454e44ae426082',
  'hex',
);
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
  0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const TINY_WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP'),
  Buffer.from('VP8 '),
  Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
]);

function makeTempDir(prefix = 't3-swipe-mcp-test-') {
  return mkdtempSync(join(process.cwd(), '.mcp-test-' + prefix));
}

async function connectStdio({ stateDir, mediaRoot, clientId }) {
  const env = {
    PATH: process.env.PATH || '',
    HOME: join(stateDir, '..'),
    STATE_DIR: stateDir,
  };
  if (mediaRoot !== undefined) env.MCP_MEDIA_ROOT = mediaRoot;
  if (clientId !== undefined) env.MCP_CLIENT_ID = clientId;

  const stderrChunks = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    env,
    stderr: 'pipe',
  });
  if (transport.stderr) {
    transport.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString('utf8')));
  }

  const client = new Client({ name: 't3-swipe-mcp-test', version: '0.1.0' });
  await client.connect(transport);

  return {
    client,
    transport,
    stderr: () => stderrChunks.join(''),
    close: async () => {
      await client.close();
    },
  };
}

function parseToolJson(res) {
  assert.ok(!res.isError, `Expected success but got error: ${res.content?.[0]?.text}`);
  return JSON.parse(res.content[0].text);
}

test('URL validation accepts empty, https, and t3-thread only', () => {
  assert.equal(validateUrl(''), '');
  assert.equal(validateUrl(undefined), '');
  assert.equal(validateUrl('https://example.com/pr/1'), 'https://example.com/pr/1');
  assert.equal(validateUrl('t3-thread://env/thread-123'), 't3-thread://env/thread-123');
  assert.equal(validateUrl('t3-thread:thread-123'), 't3-thread:thread-123');
  assert.throws(() => validateUrl('http://example.com'));
  assert.throws(() => validateUrl('javascript:alert(1)'));
  assert.throws(() => validateUrl('file:///etc/passwd'));
  assert.throws(() => validateUrl('https://user:pass' + '@' + 'example.com'));
  assert.throws(() => validateUrl('t3-thread://'));
});

test('maskLog redacts tokens, emails, and long opaque strings', () => {
  const out = maskLog(
    'Bearer supersecret token=abc123 api_key=xyz999 dev' + '@' + 'example.com ' + 'A'.repeat(40),
  );
  assert.doesNotMatch(out, /supersecret|abc123|xyz999|dev@example\.com|AAAA/);
  assert.match(out, /\[redacted\]/);
});

test('attachments require a dedicated root separated from agent and database files', (t) => {
  const base = makeTempDir();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const state = join(base, 'state');
  const nested = join(state, 'images');
  const media = join(base, 'screenshots');
  const alias = join(base, 'alias');
  mkdirSync(nested, { recursive: true });
  mkdirSync(media);
  symlinkSync(state, alias, 'dir');
  writeFileSync(join(media, 'safe.png'), TINY_PNG);
  for (const dir of ['/', homedir(), process.cwd(), base, state, nested, alias, join(alias, 'images')]) {
    assert.throws(() => loadAttachments(['safe.png'], dir, state), /MCP_MEDIA_ROOT/);
  }
  assert.equal(loadAttachments(['safe.png'], media, state).length, 1);
});

test('attachment safety rejects escapes, symlinks, hardlinks, SVG, remote URLs, mismatches, and oversize', (t) => {
  const base = makeTempDir();
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const root = join(base, 'media');
  const outside = join(base, 'outside');
  const sub = join(root, 'sub');
  mkdirSync(sub, { recursive: true });
  mkdirSync(outside, { recursive: true });

  const goodPng = join(root, 'ok.png');
  const goodJpeg = join(sub, 'ok.jpg');
  const goodWebp = join(root, 'ok.webp');
  const outsidePng = join(outside, 'secret.png');
  const leafSymlink = join(root, 'link.png');
  const dirSymlink = join(root, 'dirlink');
  const hardlinkTarget = join(outside, 'hard-src.png');
  const hardlinkInRoot = join(root, 'hard.png');
  const svgFile = join(root, 'icon.svg');
  const fakeSvgPng = join(root, 'disguised.png');
  const wrongExtPng = join(root, 'wrong.png');
  const emptyPng = join(root, 'empty.png');
  const tooBigPng = join(root, 'big.png');
  const twoMbPng = join(root, 'two.png');

  writeFileSync(goodPng, TINY_PNG);
  writeFileSync(goodJpeg, TINY_JPEG);
  writeFileSync(goodWebp, TINY_WEBP);
  writeFileSync(outsidePng, TINY_PNG);
  symlinkSync(outsidePng, leafSymlink);
  symlinkSync(outside, dirSymlink);
  writeFileSync(hardlinkTarget, TINY_PNG);
  linkSync(hardlinkTarget, hardlinkInRoot);
  writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(fakeSvgPng, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(wrongExtPng, TINY_JPEG);
  writeFileSync(emptyPng, Buffer.alloc(0));
  writeFileSync(tooBigPng, Buffer.concat([TINY_PNG, Buffer.alloc(3 * 1024 * 1024)]));
  writeFileSync(twoMbPng, Buffer.concat([TINY_PNG, Buffer.alloc(2 * 1024 * 1024)]));

  // Valid PNG, JPEG, WebP.
  const loaded = loadAttachments(['ok.png', 'sub/ok.jpg', goodWebp], root);
  assert.equal(loaded.length, 3);
  assert.deepEqual(
    loaded.map((m) => m.type),
    ['image/png', 'image/jpeg', 'image/webp'],
  );
  assert.ok(loaded[0].body instanceof Uint8Array);
  assert.deepEqual(Buffer.from(loaded[0].body), TINY_PNG);

  // Missing MCP_MEDIA_ROOT.
  assert.throws(() => loadAttachments(['ok.png'], ''), /MCP_MEDIA_ROOT/);
  assert.throws(() => loadAttachments(['ok.png'], undefined), /MCP_MEDIA_ROOT/);

  // Traversal & outside absolute path.
  assert.throws(() => loadAttachments(['../outside/secret.png'], root), /escapes/);
  assert.throws(() => loadAttachments([outsidePng], root), /escapes/);

  // Symlinks & hardlinks.
  assert.throws(() => loadAttachments(['link.png'], root), /Symlinks/);
  assert.throws(() => loadAttachments(['dirlink/secret.png'], root), /Symlinks/);
  assert.throws(() => loadAttachments(['hard.png'], root), /Hard-linked/);

  // Remote URLs / URI schemes.
  assert.throws(() => loadAttachments(['https://example.com/a.png'], root), /Remote URLs/);
  assert.throws(() => loadAttachments(['file:///etc/passwd'], root), /Remote URLs/);
  assert.throws(() => loadAttachments(['data:image/png;base64,aaaa'], root), /Remote URLs/);

  // SVG & format mismatches.
  assert.throws(() => loadAttachments(['icon.svg'], root), /SVG/);
  assert.throws(() => loadAttachments(['disguised.png'], root), /SVG/);
  assert.throws(() => loadAttachments(['wrong.png'], root), /extension does not match/);

  // Empty, single file > 3MB, total > 6MB, count > 6.
  assert.throws(() => loadAttachments(['empty.png'], root), /empty/);
  assert.throws(() => loadAttachments(['big.png'], root), /3145728/);
  assert.throws(() => loadAttachments(['two.png', 'two.png', 'two.png'], root), /6291456/);
  assert.throws(
    () => loadAttachments(['ok.png', 'ok.png', 'ok.png', 'ok.png', 'ok.png', 'ok.png', 'ok.png'], root),
    /At most 6/,
  );
});

test('stdio MCP server, persistence, idempotency, namespaces, and outbox contract', async (t) => {
  const base = makeTempDir();
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const stateDir = join(base, 'state');
  const mediaRoot = join(base, 'media');
  mkdirSync(mediaRoot, { recursive: true });
  writeFileSync(join(mediaRoot, 'before.png'), TINY_PNG);
  writeFileSync(join(mediaRoot, 'after.webp'), TINY_WEBP);
  writeFileSync(join(mediaRoot, 'review.jpg'), TINY_JPEG);
  writeFileSync(join(mediaRoot, 'bad.svg'), '<svg></svg>');

  // Start client A with NO cloud token in env.
  const connA1 = await connectStdio({ stateDir, mediaRoot, clientId: 'client-a' });
  const tools = await connA1.client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
    'swipe_ask',
    'swipe_compare',
    'swipe_notify',
    'swipe_review',
    'swipe_status',
  ]);

  // Verify restrictive filesystem permissions on STATE_DIR and DB.
  assert.equal(statSync(stateDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(stateDir, OUTBOX_DB_NAME)).mode & 0o777, 0o600);

  // 1. swipe_ask with idempotency_key + multi-select + custom answer.
  const askArgs = {
    title: 'Pick caching strategy',
    summary: 'Choose options; Bearer topsecret-value dev' + '@' + 'example.com',
    project: 'demo-app',
    branch: 'feat/cache',
    url: 't3-thread://env/thread-1',
    idempotency_key: 'cache-q-1',
    questions: [
      {
        id: 'layer',
        header: 'Layer',
        question: 'Which layers should cache?',
        options: [
          { label: 'CDN', description: 'Edge cache' },
          { label: 'Memory', description: 'In-process LRU' },
          { label: 'Redis', description: 'Shared cache' },
        ],
        multi_select: true,
        allow_custom_answer: true,
        required: true,
      },
    ],
  };
  const ask1 = parseToolJson(await connA1.client.callTool({ name: 'swipe_ask', arguments: askArgs }));
  assert.equal(ask1.duplicate, false);
  assert.equal(ask1.state, 'pending');
  assert.equal(ask1.type, 'choice');
  assert.match(ask1.id, /^[0-9a-f]{64}$/);

  // Same key returns existing card (idempotent).
  const ask1Dup = parseToolJson(await connA1.client.callTool({ name: 'swipe_ask', arguments: askArgs }));
  assert.equal(ask1Dup.duplicate, true);
  assert.equal(ask1Dup.id, ask1.id);

  // 2. swipe_compare with two local screenshots.
  const cmp = parseToolJson(
    await connA1.client.callTool({
      name: 'swipe_compare',
      arguments: {
        title: 'Header layout',
        summary: 'Compare spacing before and after',
        project: 'demo-app',
        url: 'https://example.com/pr/42',
        idempotency_key: 'cmp-1',
        left: { label: 'Before', description: 'Current header', path: 'before.png' },
        right: { label: 'After', description: 'Compact header', path: 'after.webp' },
      },
    }),
  );
  assert.equal(cmp.type, 'compare');
  assert.equal(cmp.state, 'pending');

  // 3. swipe_review with screenshot.
  const rev = parseToolJson(
    await connA1.client.callTool({
      name: 'swipe_review',
      arguments: {
        title: 'Mobile card shot',
        summary: 'Check contrast and alignment',
        project: 'demo-app',
        idempotency_key: 'rev-1',
        screenshots: ['review.jpg', 'before.png'],
      },
    }),
  );
  assert.equal(rev.type, 'review');

  // 4. swipe_notify (no questions, no media).
  const info = parseToolJson(
    await connA1.client.callTool({
      name: 'swipe_notify',
      arguments: {
        title: 'Build finished',
        summary: 'All checks passed',
        project: 'demo-app',
        idempotency_key: 'info-1',
      },
    }),
  );
  assert.equal(info.type, 'info');
  assert.equal(info.status, 'turn_completed');

  // Unsafe attachment rejected over stdio.
  const badSvg = await connA1.client.callTool({
    name: 'swipe_review',
    arguments: {
      title: 'Bad',
      summary: 'Bad',
      project: 'demo-app',
      screenshots: ['bad.svg'],
    },
  });
  assert.equal(badSvg.isError, true);
  assert.match(badSvg.content[0].text, /SVG/);

  // Ensure stderr never leaks raw secret or email.
  assert.doesNotMatch(connA1.stderr(), /topsecret-value|dev@example\.com/);

  await connA1.close();

  // Client B with different namespace uses the SAME idempotency_key -> no collision, no cross-read.
  const connB = await connectStdio({ stateDir, mediaRoot, clientId: 'client-b' });
  const askB = parseToolJson(await connB.client.callTool({ name: 'swipe_ask', arguments: askArgs }));
  assert.equal(askB.duplicate, false);
  assert.notEqual(askB.id, ask1.id);

  const crossRead = await connB.client.callTool({
    name: 'swipe_status',
    arguments: { id: ask1.id },
  });
  assert.equal(crossRead.isError, true);
  await connB.close();

  // Drain and resolve via synchronous openOutbox API.
  const outbox = openOutbox(stateDir);
  try {
    const batch = outbox.pending(5);
    assert.equal(batch.length, 5);

    // Check event shapes and media.
    const [eAsk, eCmp, eRev, eInfo, eAskB] = batch;
    assert.equal(eAsk.event.dedupe_key, ask1.id);
    assert.equal(eAsk.event.status, 'pending_question');
    assert.equal(eAsk.event.interaction.source, 'mcp');
    assert.equal(eAsk.media.length, 0);

    assert.equal(eCmp.event.interaction.type, 'compare');
    assert.deepEqual(eCmp.event.interaction.gallery, [0, 1]);
    assert.equal(eCmp.event.interaction.questions[0].options[0].mediaIndex, 0);
    assert.equal(eCmp.event.interaction.questions[0].options[1].mediaIndex, 1);
    assert.equal(eCmp.media.length, 2);
    assert.equal(eCmp.media[0].type, 'image/png');
    assert.equal(eCmp.media[1].type, 'image/webp');
    assert.deepEqual(Buffer.from(eCmp.media[0].body), TINY_PNG);
    assert.deepEqual(Buffer.from(eCmp.media[1].body), TINY_WEBP);

    assert.equal(eRev.event.interaction.type, 'review');
    assert.deepEqual(eRev.event.interaction.gallery, [0, 1]);
    assert.equal(eRev.media.length, 2);
    assert.equal(eRev.media[0].type, 'image/jpeg');

    assert.equal(eInfo.event.status, 'turn_completed');
    assert.equal(eInfo.event.interaction.type, 'info');
    assert.deepEqual(eInfo.event.interaction.questions, []);
    assert.equal(eInfo.media.length, 0);

    assert.equal(eAskB.event.dedupe_key, askB.id);

    // Unknown and pre-upload resolve return false.
    const unknownKey = '0'.repeat(64);
    assert.equal(outbox.markUploaded(unknownKey, 'card-x'), false);
    assert.equal(outbox.resolve(unknownKey, 'card-x', { dismissed: true }), false);
    assert.equal(
      outbox.resolve(ask1.id, 'card-1', { answers: [{ indices: [0], custom: '' }], comment: '' }),
      false,
    );

    // markUploaded is idempotent and rejects conflicting card_id.
    assert.equal(outbox.markUploaded(ask1.id, 'card-1'), true);
    assert.equal(outbox.markUploaded(ask1.id, 'card-1'), true);
    assert.equal(outbox.markUploaded(ask1.id, 'card-wrong'), false);
    assert.equal(outbox.markUploaded(cmp.id, 'card-2'), true);
    assert.equal(outbox.markUploaded(rev.id, 'card-3'), true);
    assert.equal(outbox.markUploaded(info.id, 'card-4'), true);
    assert.equal(outbox.markUploaded(askB.id, 'card-5'), true);
    assert.equal(outbox.pending(5).length, 0);

    // Invalid results throw.
    assert.throws(() =>
      outbox.resolve(cmp.id, 'card-2', { answers: [{ indices: [5], custom: '' }], comment: '' }),
    );
    assert.throws(() => outbox.resolve(info.id, 'card-4', { answers: [], comment: '' }));

    // Valid resolves + idempotency (second resolve does not overwrite first result).
    assert.equal(
      outbox.resolve(ask1.id, 'wrong-card', {
        answers: [{ indices: [0], custom: '' }],
        comment: '',
      }),
      false,
    );
    assert.equal(
      outbox.resolve(ask1.id, 'card-1', {
        answers: [{ indices: [0, 2], custom: 'Stale-while-revalidate' }],
        comment: 'Use short TTL',
      }),
      true,
    );
    assert.equal(
      outbox.resolve(ask1.id, 'card-1', {
        answers: [{ indices: [1], custom: '' }],
        comment: 'Should not overwrite',
      }),
      true,
    );
    assert.equal(
      outbox.resolve(cmp.id, 'card-2', {
        answers: [{ indices: [1], custom: '' }],
        comment: 'Much cleaner',
      }),
      true,
    );
    assert.equal(
      outbox.resolve(rev.id, 'card-3', {
        answers: [{ indices: [1], custom: '' }],
        comment: 'Fix header padding',
      }),
      true,
    );
    assert.equal(outbox.resolve(info.id, 'card-4', { dismissed: true }), true);
    assert.equal(outbox.resolve(info.id, 'card-4', { dismissed: true }), true);
  } finally {
    outbox.close();
    // Double close is safe.
    outbox.close();
  }

  // Reopen server (persistence across restart) and inspect swipe_status.
  const connA2 = await connectStdio({ stateDir, mediaRoot, clientId: 'client-a' });
  try {
    const sAsk = parseToolJson(
      await connA2.client.callTool({
        name: 'swipe_status',
        arguments: { idempotency_key: 'cache-q-1' },
      }),
    );
    assert.equal(sAsk.state, 'resolved');
    assert.equal(sAsk.card_id, 'card-1');
    assert.deepEqual(sAsk.answers[0].indices, [0, 2]);
    assert.deepEqual(sAsk.answers[0].labels, ['CDN', 'Redis']);
    assert.equal(sAsk.answers[0].custom, 'Stale-while-revalidate');
    assert.equal(sAsk.note, 'Use short TTL');

    const sCmp = parseToolJson(
      await connA2.client.callTool({ name: 'swipe_status', arguments: { id: cmp.id } }),
    );
    assert.deepEqual(sCmp.answers[0].labels, ['After']);
    assert.equal(sCmp.note, 'Much cleaner');

    const sRev = parseToolJson(
      await connA2.client.callTool({ name: 'swipe_status', arguments: { id: rev.id } }),
    );
    assert.deepEqual(sRev.answers[0].labels, ['Request changes']);
    assert.equal(sRev.note, 'Fix header padding');

    const sInfo = parseToolJson(
      await connA2.client.callTool({ name: 'swipe_status', arguments: { id: info.id } }),
    );
    assert.equal(sInfo.state, 'resolved');
    assert.equal(sInfo.dismissed, true);
  } finally {
    await connA2.close();
  }

  // Verify existing file chmod tightening on reopen.
  chmodSync(join(stateDir, OUTBOX_DB_NAME), 0o644);
  const reopened = openOutbox(stateDir);
  reopened.close();
  assert.equal(statSync(join(stateDir, OUTBOX_DB_NAME)).mode & 0o777, 0o600);
});
