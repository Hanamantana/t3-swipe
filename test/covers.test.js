const mockKey=crypto.randomUUID()
import test from 'node:test';
import assert from 'node:assert/strict';
import { coverSVG, makeCover } from '../bridge/covers.js';

const STATUSES = ['turn_completed', 'pending_question', 'error', 'pr_ready'];
const MAX_SVG_BYTES = 120 * 1024;
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);
const VALID_PNG_B64 = Buffer.from(VALID_PNG_BYTES).toString('base64');

const decoder = new TextDecoder();

function withMockFetch(mockImpl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = mockImpl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

function assertValidCoverSvg(svg) {
  assert.equal(typeof svg, 'string');
  assert.ok(svg.startsWith('<svg '), 'must start with <svg');
  assert.ok(svg.endsWith('</svg>'), 'must end with </svg>');
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('viewBox="0 0 800 1200"'));
  assert.ok(svg.includes('width="800"'));
  assert.ok(svg.includes('height="1200"'));

  const byteLen = Buffer.byteLength(svg, 'utf8');
  assert.ok(byteLen > 4_000, `expected rich SVG (>4KB), got ${byteLen}`);
  assert.ok(byteLen < MAX_SVG_BYTES, `expected SVG <120KB, got ${byteLen}`);

  // No text or active/untrusted elements
  for (const forbidden of [
    '<text',
    '<tspan',
    '<foreignObject',
    '<script',
    '<image',
    '<title',
    '<desc',
    '<iframe',
    '<a ',
    'onload=',
    'onclick=',
    'javascript:',
  ]) {
    assert.equal(svg.toLowerCase().includes(forbidden.toLowerCase()), false, `forbidden token: ${forbidden}`);
  }

  // Structural landscape layers present
  assert.ok(svg.includes('id="sky"'), 'missing sky gradient');
  assert.ok(svg.includes('id="ui-scrim"'), 'missing lower-half UI scrim');
  for (let i = 0; i < 6; i += 1) {
    assert.ok(svg.includes(`id="rg${i}"`), `missing ridge gradient rg${i}`);
  }
  assert.ok(svg.includes('id="grain"'), 'missing subtle grain filter');
  assert.ok(svg.includes('id="vignette"'), 'missing vignette gradient');

  // Verify basic XML tag balance (every opened tag either self-closes or has a matching close)
  const tagRe = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*)?\/?>/g;
  const stack = [];
  let match;
  while ((match = tagRe.exec(svg)) !== null) {
    const full = match[0];
    const name = match[1];
    if (full.startsWith('</')) {
      const top = stack.pop();
      assert.equal(top, name, `mismatched closing tag </${name}> expected </${top}>`);
    } else if (!full.endsWith('/>')) {
      stack.push(name);
    }
  }
  assert.deepEqual(stack, [], `unclosed XML tags: ${stack.join(', ')}`);
}

test('coverSVG renders valid layered topographic SVGs for all statuses under 120KB', () => {
  for (const status of STATUSES) {
    const svg = coverSVG({
      dedupe_key: `evt-${status}`,
      title: 'Refine terrain rendering pipeline',
      project: 'demo-app',
      status,
    });
    assertValidCoverSvg(svg);
  }
});

test('coverSVG is deterministic for identical events', () => {
  const event = {
    dedupe_key: 'abc-123',
    title: 'Implement auth callback',
    project: 'payments-api',
    status: 'pr_ready',
  };
  assert.equal(coverSVG(event), coverSVG({ ...event }));
});

test('coverSVG produces unique variations by status, project, title, and dedupe_key', () => {
  const base = {
    dedupe_key: 'same-key',
    title: 'Build dashboard',
    project: 'analytics',
    status: 'turn_completed',
  };

  const byStatus = new Set(STATUSES.map((status) => coverSVG({ ...base, status })));
  assert.equal(byStatus.size, STATUSES.length, 'each status must produce distinct SVG');

  const byProject = new Set(['alpha', 'beta', 'gamma', 'delta'].map((project) => coverSVG({ ...base, project })));
  assert.equal(byProject.size, 4, 'each project must produce distinct SVG');

  const byTitle = new Set(['Fix bug', 'Add charts', 'Ship release'].map((title) => coverSVG({ ...base, title })));
  assert.equal(byTitle.size, 3, 'each title must produce distinct SVG');

  const byDedupe = new Set(['k1', 'k2', 'k3'].map((dedupe_key) => coverSVG({ ...base, dedupe_key })));
  assert.equal(byDedupe.size, 3, 'each dedupe_key must produce distinct SVG');
});

test('coverSVG never interpolates untrusted XML or raw event content', () => {
  const hostile = {
    dedupe_key: 'UNIQUE_DEDUPE_SENTINEL"><script>alert(1)</script>',
    title: 'SECRET_TITLE_TOKEN <text>injected</text> & "quotes"',
    project: 'PRIVATE_PROJECT_NAME <![CDATA[boom]]>',
    status: 'error',
  };
  const svg = coverSVG(hostile);
  assertValidCoverSvg(svg);
  for (const leak of [
    'UNIQUE_DEDUPE_SENTINEL',
    'SECRET_TITLE_TOKEN',
    'PRIVATE_PROJECT_NAME',
    'alert(1)',
    'injected',
    'CDATA',
    'quotes',
  ]) {
    assert.equal(svg.includes(leak), false, `untrusted string leaked into SVG: ${leak}`);
  }
});

test('coverSVG handles missing, malformed, and unknown status inputs safely', () => {
  for (const input of [
    undefined,
    null,
    {},
    { status: 'unknown_status' },
    { dedupe_key: 42, title: { nested: true }, project: ['x'], status: null },
    { title: 'x'.repeat(20_000), project: 'y'.repeat(20_000), status: 'turn_completed' },
  ]) {
    assertValidCoverSvg(coverSVG(input));
  }
});

test('makeCover defaults to SVG fallback and does not call fetch without opt-in', async () => {
  let calls = 0;
  await withMockFetch(
    async () => {
      calls += 1;
      throw new Error('should not be called');
    },
    async () => {
      const event = {
        dedupe_key: 'k-default',
        title: 'Local task',
        project: 'local',
        status: 'turn_completed',
      };

      const resNoKey = await makeCover(event, {});
      assert.equal(resNoKey.type, 'image/svg+xml');
      assert.ok(resNoKey.body instanceof Uint8Array);
      assertValidCoverSvg(decoder.decode(resNoKey.body));

      // API key present without opt-in flag MUST NOT trigger network request
      const resNoOptIn = await makeCover(event, { OPENAI_API_KEY: mockKey });
      assert.equal(resNoOptIn.type, 'image/svg+xml');
      assert.ok(resNoOptIn.body instanceof Uint8Array);
      assert.equal(calls, 0);
    },
  );
});

test('makeCover calls OpenAI Images REST when opted in, sends no thread data, and returns PNG', async () => {
  const captured = [];
  await withMockFetch(
    async (url, init) => {
      captured.push({ url, init });
      return new Response(
        JSON.stringify({ data: [{ b64_json: VALID_PNG_B64 }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
    async () => {
      const event = {
        dedupe_key: 'SECRET_DEDUPE_98765',
        title: 'CONFIDENTIAL_CUSTOMER_MERGER_MEMO',
        project: 'INTERNAL_FINANCE_REPO',
        status: 'pr_ready',
      };
      const result = await makeCover(event, {
        T3_SWIPE_AI_COVERS: 'true',
        OPENAI_API_KEY: mockKey,
      });

      assert.equal(captured.length, 1);
      assert.equal(captured[0].url, 'https://api.openai.com/v1/images/generations');
      assert.equal(captured[0].init.method, 'POST');
      assert.equal(captured[0].init.redirect, 'error');
      assert.equal(captured[0].init.headers.Authorization, 'Bearer '+mockKey);
      assert.ok(captured[0].init.signal instanceof AbortSignal);

      const rawBody = String(captured[0].init.body);
      for (const secret of [
        'SECRET_DEDUPE_98765',
        'CONFIDENTIAL_CUSTOMER_MERGER_MEMO',
        'INTERNAL_FINANCE_REPO',
      ]) {
        assert.equal(rawBody.includes(secret), false, `thread data leaked to OpenAI: ${secret}`);
      }
      const parsed = JSON.parse(rawBody);
      assert.equal(parsed.output_format, 'png');
      assert.equal(parsed.n, 1);
      assert.equal(typeof parsed.prompt, 'string');
      assert.ok(parsed.prompt.includes('no text'));

      assert.equal(result.type, 'image/png');
      assert.ok(result.body instanceof Uint8Array);
      assert.deepEqual(result.body, VALID_PNG_BYTES);
    },
  );
});

test('makeCover falls back safely on HTTP errors, network errors, timeouts, and invalid PNG payloads', async () => {
  const event = {
    dedupe_key: 'k-fallback',
    title: 'Test fallback',
    project: 'proj',
    status: 'pending_question',
  };
  const env = {
    T3_SWIPE_AI_COVERS: '1',
    OPENAI_API_KEY: mockKey,
    T3_SWIPE_COVER_TIMEOUT_MS: '25',
  };
  const expectedSvg = coverSVG(event);

  const scenarios = [
    // HTTP 500
    async () => new Response('boom', { status: 500 }),
    // Network error
    async () => {
      throw new TypeError('network down');
    },
    // Timeout (never resolves, ignores abort signal)
    async () => new Promise(() => {}),
    // Malformed JSON
    async () => new Response('{not json', { status: 200 }),
    // Missing b64_json
    async () => new Response(JSON.stringify({ data: [{}] }), { status: 200 }),
    // Corrupt base64
    async () => new Response(JSON.stringify({ data: [{ b64_json: '!!!not-base64!!!' }] }), { status: 200 }),
    // Valid base64 but NOT a PNG (SVG smuggled in)
    async () => new Response(
      JSON.stringify({ data: [{ b64_json: Buffer.from('<svg></svg>').toString('base64') }] }),
      { status: 200 },
    ),
  ];

  for (const mockImpl of scenarios) {
    await withMockFetch(mockImpl, async () => {
      const res = await makeCover(event, env);
      assert.equal(res.type, 'image/svg+xml');
      assert.ok(res.body instanceof Uint8Array);
      assert.equal(decoder.decode(res.body), expectedSvg);
    });
  }
});
