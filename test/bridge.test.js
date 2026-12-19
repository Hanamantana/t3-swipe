import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cleanSummary, latestReview, snapshot } from '../bridge/source.js';
import { deliver, journal } from '../bridge/delivery.js';

const config = { PROJECTS: 'Example', DRY_RUN: 'false', T3_ENVIRONMENT: 'demo' };
function source() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
 CREATE TABLE projection_projects(project_id,title,deleted_at,archived_at);
 INSERT INTO projection_projects VALUES(1,'Example',NULL,NULL);
 CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,updated_at,payload_json,deleted_at,archived_at);
 INSERT INTO orchestration_v2_projection_threads VALUES('demo',1,'Build','2026-01-01T00:00:00Z','{"branch":"topic"}',NULL,NULL);
 CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal,completed_at);
 INSERT INTO orchestration_v2_projection_runs VALUES('demo','run','completed',1,'2026-01-01T00:00:00Z');
 CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id,runtime_request_id,status,kind,created_at);
 CREATE TABLE orchestration_v2_projection_turn_items(thread_id,type,run_id,payload_json);
 CREATE TABLE orchestration_v2_projection_messages(run_id,role,streaming,created_at,payload_json);
 INSERT INTO orchestration_v2_projection_messages VALUES('run','assistant',0,'2026-01-01','{"text":"Finished, TOKEN=hidden"}');
 `);
  return db;
}
test('v2 projections, allowlist, question association, PR and error', () => {
  const db = source();
  const events = () => snapshot(db, config, '');
  assert.deepEqual(snapshot(db, { ...config, PROJECTS: 'Other' }, ''), []);
  const [e] = events();
  assert.equal(e.status, 'turn_completed');
  assert.equal(e.branch, 'topic');
  assert.equal(e.url, 'https://app.t3.codes/threads/demo/demo');
  assert.doesNotMatch(e.summary, /hidden/);
  assert.equal(e.dedupe_key, events()[0].dedupe_key);
  db.exec(
    `UPDATE orchestration_v2_projection_threads SET payload_json='{"pullRequests":[{"number":1,"snapshot":{"state":"open","isDraft":false,"checksState":"passing"}}]}';`,
  );
  assert.equal(events()[0].status, 'pr_ready');
  db.exec("UPDATE orchestration_v2_projection_runs SET status='failed'");
  assert.equal(events()[0].status, 'error');
  db.exec(`UPDATE orchestration_v2_projection_runs SET status='running';
 INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('demo','q','pending','user_input','2026-01-01');
 INSERT INTO orchestration_v2_projection_turn_items VALUES ('demo','user_input_request','run','{"requestId":"q","questions":[{"question":"Which?"}]}');`);
  assert.equal(events()[0].summary, 'Which?');
  assert.equal(events()[0].status, 'pending_question');
  db.exec("UPDATE orchestration_v2_projection_runtime_requests SET status='resolved'");
  assert.equal(events().length, 0);
});
test('delivery is fail-closed on stale runs, duplicates and unknown CLI results', async () => {
  const sourceDB = source(),
    state = journal(':memory:');
  const [event] = snapshot(sourceDB, config, '');
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(event.dedupe_key, 'demo', 'card');
  const action = { dedupe_key: event.dedupe_key, event_id: 'card', kind: 'comment', text: 'Hello' };
  const sent = [];
  const run = (id, cfg = config, send = (...args) => sent.push(args)) =>
    deliver({ ...action, id }, state, sourceDB, cfg, send);
  assert.equal(await run('a', { ...config, DRY_RUN: undefined }), 'dry_run');
  assert.equal(await run('b', { ...config, PROJECTS: 'Other' }), 'failed');
  assert.equal(sent.length, 0);
  assert.equal(await run('c'), 'delivered');
  assert.equal(await run('c'), 'delivered');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].slice(0, 2), ['demo', 'Hello']);
  assert.equal(
    await run('d', config, () => {
      throw Error();
    }),
    'uncertain',
  );
  assert.equal(await run('d'), 'uncertain');
  sourceDB.exec("UPDATE orchestration_v2_projection_runs SET run_id='other'");
  assert.equal(await run('e'), 'failed');
  assert.equal(sent.length, 1);
});

test('actual process boundary uses stdin and never invokes a shell for message text', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync('./.cli-test-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exe = dir + '/mock';
  writeFileSync(
    exe,
    `#!/bin/sh
test "$#" = 4 && test "$1 $2 $3 $4" = 'thread send demo -' &&
test "$(cat)" = 'Hello $HOME' && test -z "$BRIDGE_TOKEN"
`,
    { mode: 0o700 },
  );
  const db = source(),
    state = journal(':memory:');
  const [{ dedupe_key }] = snapshot(db, config, '');
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(dedupe_key, 'demo', 'card');
  const action = { id: 'test', kind: 'comment', text: 'Hello $HOME', event_id: 'card', dedupe_key };
  assert.equal(await deliver(action, state, db, { ...config, T3_BIN: exe }), 'delivered');
});

test('cleanSummary preserves markdown structure, indentation, lists, headings, tables, links and inline code', () => {
  const input = [
    '',
    '## Release summary   ',
    '',
    '',
    '',
    '- [x] Updated `bridge/source.js` and ``a ` b``',
    '  - Nested item with ~~old~~ text',
    '    1. Ordered child',
    '',
    '| Check | Result | Link |',
    '| --- | --- | --- |',
    '| Tests | pass | [PR #12](https://example.com/pull/12) |',
    '',
  ].join('\r\n');

  assert.equal(
    cleanSummary(input),
    [
      '## Release summary',
      '',
      '- [x] Updated `bridge/source.js` and ``a ` b``',
      '  - Nested item with ~~old~~ text',
      '    1. Ordered child',
      '',
      '| Check | Result | Link |',
      '| --- | --- | --- |',
      '| Tests | pass | [PR #12](https://example.com/pull/12) |',
    ].join('\n'),
  );
  assert.equal(cleanSummary(null), '');
  assert.equal(cleanSummary('   \n\t\n  '), '');
});

test('cleanSummary omits fenced code payloads while preserving surrounding markdown', () => {
  const input = [
    '# Report',
    '',
    '- Step 1',
    '  ```js api_key=leak-info',
    '  const sample = "must-not-appear";',
    '  ```',
    '- Step 2',
    '~~~sh',
    'echo hidden-tilde-payload',
    '~~~',
    '````md',
    '```js',
    'nested-fence-secret',
    '```',
    '````',
    'Before ```inline-secret``` after',
    '```unclosed',
    'unclosed-payload',
  ].join('\n');

  const out = cleanSummary(input);
  assert.doesNotMatch(
    out,
    /must-not-appear|leak-info|hidden-tilde-payload|nested-fence-secret|inline-secret|unclosed-payload/,
  );
  assert.equal(
    out,
    ['# Report', '', '- Step 1', '  […]', '- Step 2', '[…]', '[…]', 'Before […] after', '[…]'].join(
      '\n',
    ),
  );
});

test('cleanSummary masks credentials, long tokens, and emails without breaking markdown delimiters', () => {
  const longToken = 'a'.repeat(32);
  const input = [
    'TOKEN=hidden-eq',
    'password: hidden-pass',
    'api_key=hidden-api',
    'api-key: hidden-dash',
    'Bearer',
    'hidden-multiline-bearer',
    'refresh_token=',
    'hidden-multiline-token',
    'Inline `TOKEN=hidden-inline` ok',
    'Paren (Bearer hidden-paren) ok',
    'Unpaired password=hidden-end)',
    '|User|alice' + '@' + 'example.com|',
    'Contact [mail](mailto:bob' + '@' + 'sub.example.co.uk) and <carol' + '@' + 'example.com>.',
    `Link [docs](https://example.com/?token=hidden-url-token) and sha ${longToken}`,
  ].join('\n');

  const out = cleanSummary(input);
  assert.doesNotMatch(out, /hidden-|alice@|bob@|carol@/);
  assert.ok(!out.includes(longToken));
  assert.ok(out.includes('Inline `[redacted]` ok'));
  assert.ok(out.includes('Paren ([redacted]) ok'));
  assert.ok(out.includes('Unpaired [redacted]'));
  assert.ok(out.includes('|User|[redacted]|'));
  assert.ok(out.includes('[mail]([redacted]) and <[redacted]>.'));
  assert.ok(out.includes('[docs](https://example.com/?[redacted])'));
});

test('cleanSummary caps at 700 UTF-16 units with clean line/word boundaries and no broken link tails', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `- Line ${i + 1}: ${'word '.repeat(12).trim()}`);
  const lineOut = cleanSummary(lines.join('\n'));
  assert.ok(lineOut.length <= 700);
  assert.ok(lineOut.endsWith('\n…'));
  assert.match(lineOut, /- Line \d+: word(?: word){11}\n…$/);

  const paragraph = `Intro\n${'alpha beta gamma '.repeat(60)}`;
  const wordOut = cleanSummary(paragraph);
  assert.ok(wordOut.length <= 700);
  assert.ok(wordOut.endsWith('…'));
  assert.match(wordOut, /\b(?:alpha|beta|gamma)…$/);

  const hugeToken = 'x'.repeat(750);
  assert.equal(cleanSummary(hugeToken), '[redacted]');

  const hugeWord = 'a.'.repeat(375);
  assert.equal(cleanSummary(hugeWord).length, 700);
  assert.ok(cleanSummary(hugeWord).endsWith('…'));

  const emojiEdge = 'a.'.repeat(349) + '🚀' + 'b.'.repeat(20);
  const emojiOut = cleanSummary(emojiEdge);
  assert.equal(emojiOut.length, 699);
  assert.ok(emojiOut.endsWith('…'));
  assert.ok(!/[\uD800-\uDBFF]$/.test(emojiOut.slice(0, -1)));

  const linkAtCut =
    'a '.repeat(335) + '[Documentation](https://example.com/very/long/path/that/exceeds/limit)';
  const linkOut = cleanSummary(linkAtCut);
  assert.ok(linkOut.length <= 700);
  assert.ok(!linkOut.includes('[Documentation'));
  assert.ok(!linkOut.includes(']('));
  assert.ok(linkOut.endsWith('…'));

  const unclosedLinkAtCut = 'a '.repeat(346) + '[foo bar](https://example.com/unclosed/path';
  const unclosedOut = cleanSummary(unclosedLinkAtCut);
  assert.ok(unclosedOut.length <= 700);
  assert.ok(!unclosedOut.includes('[foo'));
  assert.ok(unclosedOut.endsWith('…'));

  const giantSingleLink = `[Important guide](https://example.com/${'p/'.repeat(375)})`;
  const giantOut = cleanSummary(giantSingleLink);
  assert.equal(giantOut, 'Important guide…');
});

test('snapshot keeps title/project/branch single-line while preserving multiline summary and dedupe_key', () => {
  const db = source();
  const baseEvents = snapshot(db, config, '');
  db.exec(`
    UPDATE projection_projects SET title='Example\nProject';
    UPDATE orchestration_v2_projection_threads SET title='Build\nTitle', payload_json='{"branch":"feature/\\ntopic"}';
    UPDATE orchestration_v2_projection_messages SET payload_json='{"text":"## Done\\n\\n- First\\n- Second\\n\\n\`\`\`sh\\nsecret=123\\n\`\`\`"}';
  `);
  const [e] = snapshot(db, { ...config, PROJECTS: 'Example\nProject' }, '');
  assert.equal(e.project, 'Example Project');
  assert.equal(e.title, 'Build Title');
  assert.equal(e.branch, 'feature/ topic');
  assert.equal(e.summary, '## Done\n\n- First\n- Second\n\n[…]');
  assert.equal(e.dedupe_key, baseEvents[0].dedupe_key);
});

test('right swipe settles the same completed run without sending a message, even after a PR merge', async () => {
  const db = source();
  const state = journal(':memory:');
  const { dedupe_key } = snapshot(db, config, '')[0];
  const setPR = (state) =>
    db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
      JSON.stringify({
        pullRequests: [{ number: 12, snapshot: { state, isDraft: false, checksState: 'passing' } }],
      }),
    );
  const actions = [];
  const calls = [];
  const run = (id, key, cfg = config) =>
    deliver(
      { id, kind: 'approve', event_id: id, dedupe_key: key },
      state,
      db,
      cfg,
      (...args) => actions.push(args),
      (thread, cfg, command, current) => {
        assert.equal(current(), true);
        calls.push([thread, command]);
        return 'delivered';
      },
    );
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(dedupe_key, 'demo', 'completed');
  assert.equal(await run('completed', dedupe_key), 'delivered');
  assert.equal(await run('completed', dedupe_key), 'delivered');
  setPR('open');
  const pr = snapshot(db, config, '')[0].dedupe_key;
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(pr, 'demo', 'merged');
  setPR('merged');
  assert.equal(await run('merged', pr), 'delivered');
  assert.deepEqual(calls, [
    ['demo', 'completed'],
    ['demo', 'merged'],
  ]);
  state.exec('DELETE FROM receipts');
  db.exec("UPDATE orchestration_v2_projection_runs SET run_id='another'");
  assert.equal(await run('merged', pr), 'failed');
  db.exec("UPDATE orchestration_v2_projection_runs SET run_id='run',status='failed'");
  assert.equal(await run('completed', dedupe_key), 'failed');
  assert.equal(calls.length, 2);
  assert.deepEqual(actions, []);
});

test('event.review attaches only available PR metadata on completed and pr_ready cards', () => {
  const db = source();
  // Partial PR snapshot: no invented counts or reviewDecision or unresolvedComments.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'feat/review',
      pullRequests: [
        {
          number: 42,
          snapshot: { state: 'open', isDraft: false, checksState: 'passing' },
        },
      ],
    }),
  );
  const [prEvent] = snapshot(db, config, '');
  assert.equal(prEvent.status, 'pr_ready');
  assert.deepEqual(prEvent.review, {
    number: 42,
    state: 'open',
    isDraft: false,
    checks: 'passing',
  });

  // Full PR snapshot including counts and optional unresolvedComments.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'feat/review',
      pullRequests: [
        {
          number: 42,
          snapshot: {
            state: 'open',
            isDraft: false,
            checksState: 'passing',
            mergeability: 'mergeable',
            changedFiles: 5,
            additions: 120,
            deletions: 30,
            reviewDecision: 'approved',
            unresolvedComments: 2,
          },
        },
      ],
    }),
  );
  assert.deepEqual(snapshot(db, config, '')[0].review, {
    number: 42,
    state: 'open',
    isDraft: false,
    checks: 'passing',
    mergeability: 'mergeable',
    changedFiles: 5,
    additions: 120,
    deletions: 30,
    reviewDecision: 'approved',
    unresolvedComments: 2,
  });

  // Merged PR on completed turn still attaches available review metadata.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'feat/review',
      pullRequests: [
        {
          number: 42,
          snapshot: {
            state: 'merged',
            isDraft: false,
            checksState: 'passing',
            changedFiles: 5,
            additions: 120,
            deletions: 30,
            reviewDecision: 'approved',
          },
        },
      ],
    }),
  );
  const [doneEvent] = snapshot(db, config, '');
  assert.equal(doneEvent.status, 'turn_completed');
  assert.deepEqual(doneEvent.review, {
    number: 42,
    state: 'merged',
    isDraft: false,
    checks: 'passing',
    changedFiles: 5,
    additions: 120,
    deletions: 30,
    reviewDecision: 'approved',
  });
  assert.equal('unresolvedComments' in doneEvent.review, false);
  assert.equal('mergeability' in doneEvent.review, false);

  // Omitted optional fields stay absent instead of being fabricated.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'feat/review',
      pullRequests: [
        {
          number: 42,
          snapshot: {
            state: 'open',
            checksState: 'passing',
          },
        },
      ],
    }),
  );
  const [minimalEvent] = snapshot(db, config, '');
  assert.equal(minimalEvent.status, 'pr_ready');
  assert.deepEqual(minimalEvent.review, { number: 42, state: 'open', checks: 'passing' });
  assert.equal('isDraft' in minimalEvent.review, false);
  assert.equal('mergeability' in minimalEvent.review, false);

  // A turn failure does not erase the separately known PR state.
  db.exec("UPDATE orchestration_v2_projection_runs SET status='failed'");
  assert.deepEqual(snapshot(db, config, '')[0].review, minimalEvent.review);
});

test('PR state normalization accepts actual T3 spellings without hallucinating missing fields', () => {
  const db = source();
  const setPayload = (payload) =>
    db
      .prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?')
      .run(JSON.stringify(payload));

  // Real T3 hyphenated reviewDecision + conflicting mergeability blocks pr_ready.
  setPayload({
    branch: 'feat/t3',
    pullRequests: [
      {
        number: 7,
        snapshot: {
          state: 'open',
          title: 'Secret title https://example.com',
          headBranch: 'feat/t3',
          baseBranch: 'main',
          isDraft: false,
          checksState: 'passing',
          reviewDecision: 'changes-requested',
          mergeability: 'conflicting',
          updatedAt: '2026-01-01T00:00:00Z',
          syncedAt: '2026-01-01T00:01:00Z',
        },
      },
    ],
  });
  let [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, {
    number: 7,
    state: 'open',
    isDraft: false,
    checks: 'passing',
    mergeability: 'conflicting',
    reviewDecision: 'changes_requested',
  });

  // Draft PR + review-required + unknown mergeability.
  setPayload({
    branch: 'feat/t3',
    pullRequests: [
      {
        number: 8,
        snapshot: {
          state: 'OPEN',
          isDraft: true,
          checksState: 'PENDING',
          reviewDecision: 'review-required',
          mergeability: 'UNKNOWN',
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, {
    number: 8,
    state: 'open',
    isDraft: true,
    checks: 'pending',
    mergeability: 'unknown',
    reviewDecision: 'review_required',
  });

  // Unknown mergeability on an open, non-draft, passing PR stays eligible for pr_ready.
  setPayload({
    branch: 'feat/t3',
    pullRequests: [
      {
        number: 9,
        snapshot: {
          state: 'open',
          isDraft: false,
          checksState: 'passing',
          mergeability: 'unknown',
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'pr_ready');
  assert.equal(e.review.mergeability, 'unknown');

  // Closed, merged, and unknown/garbage values normalize or drop without fabrication.
  setPayload({
    branch: 'feat/t3',
    pullRequests: [
      {
        number: 10,
        snapshot: {
          state: 'closed',
          isDraft: 'nope',
          checksState: 'weird-state',
          reviewDecision: 'not-a-decision',
          mergeability: 'not-a-mergeability',
          changedFiles: -1,
          additions: 1.5,
          deletions: null,
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, { number: 10, state: 'closed' });

  // Synonyms from upper-cased/common forge spellings normalize cleanly.
  setPayload({
    branch: 'feat/t3',
    pullRequests: [
      {
        number: 11,
        snapshot: {
          state: 'OPEN',
          isDraft: false,
          checksState: 'FAILURE',
          reviewDecision: 'CHANGES_REQUESTED',
          mergeability: 'not-mergeable',
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, {
    number: 11,
    state: 'open',
    isDraft: false,
    checks: 'failing',
    mergeability: 'conflicting',
    reviewDecision: 'changes_requested',
  });
});

test('primary PR prefers matching thread branch and latest timestamp, handles linkedPullRequest, and preserves merge settle fallback', () => {
  const db = source();
  const setPayload = (payload) =>
    db
      .prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?')
      .run(JSON.stringify(payload));

  // Unrelated older green PR must not hijack thread branch's failing PR.
  setPayload({
    branch: 'feat/current',
    pullRequests: [
      {
        number: 1,
        snapshot: {
          state: 'open',
          headBranch: 'feat/unrelated',
          isDraft: false,
          checksState: 'passing',
          mergeability: 'mergeable',
          updatedAt: '2026-01-01T00:00:00Z',
          syncedAt: '2026-01-10T00:05:00Z',
        },
      },
      {
        number: 2,
        snapshot: {
          state: 'open',
          headBranch: 'feat/current',
          isDraft: false,
          checksState: 'failing',
          mergeability: 'conflicting',
          updatedAt: '2026-01-02T00:00:00Z',
          syncedAt: '2026-01-10T00:00:00Z',
        },
      },
    ],
  });
  let [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.equal(e.review.number, 2);
  assert.equal(e.review.checks, 'failing');
  assert.equal(e.review.mergeability, 'conflicting');

  // Matching merged PR must not be eclipsed by an unrelated older green PR.
  setPayload({
    branch: 'feat/current',
    pullRequests: [
      {
        number: 1,
        snapshot: {
          state: 'open',
          headBranch: 'feat/other',
          isDraft: false,
          checksState: 'passing',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
      {
        number: 3,
        snapshot: {
          state: 'merged',
          headBranch: 'feat/current',
          isDraft: false,
          checksState: 'passing',
          updatedAt: '2026-01-05T00:00:00Z',
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.equal(e.review.number, 3);
  assert.equal(e.review.state, 'merged');

  // Without headBranch, prefer latest semantic updatedAt over unrelated older green (even with newer syncedAt on older PR).
  setPayload({
    branch: 'feat/current',
    pullRequests: [
      {
        number: 10,
        snapshot: {
          state: 'open',
          isDraft: false,
          checksState: 'passing',
          updatedAt: '2026-01-01T00:00:00Z',
          syncedAt: '2026-01-20T00:00:00Z',
        },
      },
      {
        number: 20,
        snapshot: {
          state: 'open',
          isDraft: false,
          checksState: 'passing',
          mergeability: 'conflicting',
          updatedAt: '2026-01-05T00:00:00Z',
          syncedAt: '2026-01-19T00:00:00Z',
        },
      },
    ],
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.equal(e.review.number, 20);
  assert.equal(e.review.mergeability, 'conflicting');

  // linkedPullRequest fallback when pullRequests is absent: only number, no hallucinated state/checks.
  setPayload({
    branch: 'feat/legacy',
    linkedPullRequest: {
      projectId: '1',
      repository: 'org/repo',
      number: 55,
      url: 'https://github.com/org/repo/pull/55',
    },
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, { number: 55 });

  // linkedPullRequest when pullRequests is empty still surfaces number without hallucinating.
  setPayload({
    branch: 'feat/legacy',
    pullRequests: [],
    linkedPullRequest: {
      projectId: '1',
      repository: 'org/repo',
      number: 56,
      url: 'https://github.com/org/repo/pull/56',
    },
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.deepEqual(e.review, { number: 56 });

  // stack-dismissed tombstone is respected and not re-added from linkedPullRequest.
  setPayload({
    branch: 'feat/dismissed',
    pullRequests: [
      {
        repository: 'org/repo',
        number: 57,
        source: 'stack-dismissed',
        snapshot: { state: 'open', isDraft: false, checksState: 'passing' },
      },
    ],
    linkedPullRequest: {
      projectId: '1',
      repository: 'org/repo',
      number: 57,
      url: 'https://github.com/org/repo/pull/57',
    },
  });
  [e] = snapshot(db, config, '');
  assert.equal(e.status, 'turn_completed');
  assert.equal(e.review, undefined);

  // Same-run merge settle fallback (mergedKeys) preserved for threadId reads, ignoring stack-dismissed.
  setPayload({
    branch: 'feat/open',
    pullRequests: [
      {
        number: 77,
        snapshot: { state: 'open', isDraft: false, checksState: 'passing', mergeability: 'mergeable' },
      },
    ],
  });
  const prKey77 = snapshot(db, config, '', 'demo')[0].dedupe_key;
  setPayload({
    branch: 'feat/open',
    pullRequests: [
      { number: 77, snapshot: { state: 'MERGED', isDraft: false, checksState: 'passing' } },
      {
        number: 78,
        source: 'stack-dismissed',
        snapshot: { state: 'merged', isDraft: false, checksState: 'passing' },
      },
    ],
  });
  const [merged] = snapshot(db, config, '', 'demo');
  assert.equal(merged.status, 'turn_completed');
  assert.deepEqual(merged.mergedKeys, [prKey77]);
});

test('snapshot emits PR snapshot changes without thread updated_at bump and keeps dedupe_key stable', () => {
  const db = source();
  const baseKey = snapshot(db, config, '')[0].dedupe_key;

  // Thread updated_at and run completed_at remain on Jan 1.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'topic',
      pullRequests: [
        {
          number: 99,
          linkedAt: '2026-01-01T00:00:00Z',
          snapshot: {
            state: 'open',
            headBranch: 'topic',
            isDraft: false,
            checksState: 'pending',
            updatedAt: '2026-01-01T00:00:00Z',
            syncedAt: '2026-01-01T00:00:00Z',
          },
        },
      ],
    }),
  );
  // Stale snapshot older than `since` is not emitted.
  assert.equal(snapshot(db, config, '2026-01-02T00:00:00Z', null, ['demo']).length, 0);

  // Synced PR change (without changing t.updated_at or snapshot.updatedAt) is picked up via syncedAt.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'topic',
      pullRequests: [
        {
          number: 99,
          linkedAt: '2026-01-01T00:00:00Z',
          snapshot: {
            state: 'open',
            headBranch: 'topic',
            isDraft: false,
            checksState: 'failing',
            reviewDecision: 'changes-requested',
            mergeability: 'conflicting',
            updatedAt: '2026-01-01T00:00:00Z',
            syncedAt: '2026-01-03T00:05:00Z',
          },
        },
      ],
    }),
  );
  const events = snapshot(db, config, '2026-01-02T00:00:00Z', null, ['demo']);
  assert.equal(events.length, 1);
  assert.equal(events[0].dedupe_key, baseKey);
  assert.equal(events[0].created_at, '2026-01-03T00:05:00Z');
  assert.deepEqual(events[0].review, {
    number: 99,
    state: 'open',
    isDraft: false,
    checks: 'failing',
    mergeability: 'conflicting',
    reviewDecision: 'changes_requested',
  });

  // Timezone-aware comparison: +03:00 representing an earlier instant than since is filtered out.
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'topic',
      pullRequests: [
        {
          number: 99,
          linkedAt: '2026-01-01T00:00:00Z',
          snapshot: {
            state: 'open',
            headBranch: 'topic',
            isDraft: false,
            checksState: 'failing',
            updatedAt: '2026-01-01T00:00:00Z',
            syncedAt: '2026-01-02T02:00:00+03:00',
          },
        },
      ],
    }),
  );
  assert.equal(snapshot(db, config, '2026-01-02T00:00:00Z', null, ['demo']).length, 0);

  // Error cards do not bump created_at from a later PR sync.
  db.exec("UPDATE orchestration_v2_projection_runs SET status='failed'");
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'topic',
      pullRequests: [
        {
          number: 99,
          snapshot: {
            state: 'open',
            headBranch: 'topic',
            isDraft: false,
            checksState: 'failing',
            syncedAt: '2026-01-03T00:05:00Z',
          },
        },
      ],
    }),
  );
  assert.equal(snapshot(db, config, '2026-01-02T00:00:00Z', null, ['demo']).length, 0);
  const [err] = snapshot(db, config, '');
  assert.equal(err.status, 'error');
  assert.equal(err.created_at, '2026-01-01T00:00:00Z');
  assert.equal(err.review.checks, 'failing');
});

test('latestReview returns sanitized PR metadata regardless of run status and enforces access filters', () => {
  const db = source();
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      branch: 'topic',
      pullRequests: [
        {
          number: 101,
          url: 'https://github.com/org/repo/pull/101',
          snapshot: {
            state: 'open',
            title: 'Should not leak',
            headBranch: 'topic',
            isDraft: false,
            checksState: 'failing',
            reviewDecision: 'changes-requested',
            mergeability: 'conflicting',
          },
        },
      ],
    }),
  );
  // Available even when run is running or failed.
  db.exec("UPDATE orchestration_v2_projection_runs SET status='running'");
  assert.deepEqual(latestReview(db, config, 'demo'), {
    number: 101,
    state: 'open',
    isDraft: false,
    checks: 'failing',
    mergeability: 'conflicting',
    reviewDecision: 'changes_requested',
  });
  db.exec("UPDATE orchestration_v2_projection_runs SET status='failed'");
  assert.equal(latestReview(db, config, 'demo').number, 101);

  // Enforces project allowlist, subagent exclusion, archive/delete, and missing thread.
  assert.equal(latestReview(db, { ...config, PROJECTS: 'Other' }, 'demo'), null);
  assert.equal(latestReview(db, config, 'missing'), null);
  assert.equal(latestReview(db, config, ''), null);
  db.exec("UPDATE orchestration_v2_projection_threads SET archived_at='2026-01-02T00:00:00Z'");
  assert.equal(latestReview(db, config, 'demo'), null);
  db.exec('UPDATE orchestration_v2_projection_threads SET archived_at=NULL');
  db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json=?').run(
    JSON.stringify({
      lineage: { relationshipToParent: 'subagent' },
      linkedPullRequest: { number: 102, repository: 'org/repo', url: 'https://example.com/102' },
    }),
  );
  assert.equal(latestReview(db, config, 'demo'), null);
});

test('pendingKeys matches emitted pending user_input keys and excludes permission tools', async () => {
  const { pendingKeys } = await import('../bridge/source.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE projection_projects(project_id,title,deleted_at,archived_at);
    INSERT INTO projection_projects VALUES(1,'Example',NULL,NULL);
    INSERT INTO projection_projects VALUES(2,'Other',NULL,NULL);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,updated_at,payload_json,deleted_at,archived_at);
    INSERT INTO orchestration_v2_projection_threads VALUES('t1',1,'Main','2026-01-01T00:00:00Z','{"branch":"main"}',NULL,NULL);
    INSERT INTO orchestration_v2_projection_threads VALUES('t2',2,'Ignored','2026-01-01T00:00:00Z','{"branch":"main"}',NULL,NULL);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal,completed_at);
    INSERT INTO orchestration_v2_projection_runs VALUES('t1','run1','running',1,NULL);
    INSERT INTO orchestration_v2_projection_runs VALUES('t2','run2','running',1,NULL);
    CREATE TABLE orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json);
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('req-perm','t1','n0','command','pending','2026-01-01T00:00:01Z','{"responseCapability":{"type":"live","providerSessionId":"s1"}}');
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('req-q1','t1','n1','user_input','pending','2026-01-01T00:00:02Z','{"responseCapability":{"type":"live","providerSessionId":"s1"}}');
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('req-q2','t1','n2','user_input','pending','2026-01-01T00:00:03Z','{"responseCapability":{"type":"live","providerSessionId":"s1"}}');
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('req-dead','t1','n3','user_input','pending','2026-01-01T00:00:04Z','{"responseCapability":{"type":"not_resumable","reason":"closed"}}');
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('req-other','t2','n4','user_input','pending','2026-01-01T00:00:05Z','{"responseCapability":{"type":"live","providerSessionId":"s2"}}');
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id,node_id,run_id,ordinal,type,payload_json);
    INSERT INTO orchestration_v2_projection_turn_items VALUES('t1','n1','run1',1,'user_input_request','{"requestId":"req-q1","questions":[{"id":"q1","header":"Env","question":"Which env?","options":[{"label":"Dev","description":"dev"},{"label":"Prod","description":"prod"}]}]}');
    INSERT INTO orchestration_v2_projection_turn_items VALUES('t1','n2','run1',2,'user_input_request','{"requestId":"req-q2","questions":[{"id":"q2","header":"Mode","question":"Fast?","options":[{"label":"Yes","description":"y"},{"label":"No","description":"n"}]}]}');
    INSERT INTO orchestration_v2_projection_turn_items VALUES('t1','n3','run1',3,'user_input_request','{"requestId":"req-dead","questions":[{"id":"q3","header":"Dead","question":"Gone?","options":[]}]}');
    INSERT INTO orchestration_v2_projection_turn_items VALUES('t2','n4','run2',1,'user_input_request','{"requestId":"req-other","questions":[{"id":"q4","header":"Other","question":"No?","options":[]}]}');
    CREATE TABLE orchestration_v2_projection_messages(run_id,role,streaming,created_at,payload_json);
  `);
  const events = snapshot(db, config, '2026-12-01T00:00:00Z');
  assert.equal(events.length, 2);
  assert.ok(events.every((e) => e.status === 'pending_question'));
  assert.equal(events[0].interaction.type, 'decision');
  assert.equal(events[1].interaction.type, 'decision');
  const keys = pendingKeys(db, config);
  assert.deepEqual(keys, new Set(events.map((e) => e.dedupe_key)));
});

test('comment fallback is rejected on pending_question cards and retained on non-question cards', async () => {
  const db = source();
  const state = journal(':memory:');
  const [done] = snapshot(db, config, '');
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(done.dedupe_key, 'demo', 'done-card');
  const sent = [];
  const resDone = await deliver(
    {
      id: 'c-done',
      kind: 'comment',
      text: 'Looks good',
      event_id: 'done-card',
      dedupe_key: done.dedupe_key,
    },
    state,
    db,
    config,
    (...args) => sent.push(args),
  );
  assert.equal(resDone, 'delivered');
  assert.equal(sent.length, 1);

  db.exec(`UPDATE orchestration_v2_projection_runs SET status='running';
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('demo','q-live','pending','user_input','2026-01-01T00:01:00Z');
    INSERT INTO orchestration_v2_projection_turn_items VALUES ('demo','user_input_request','run','{"requestId":"q-live","questions":[{"id":"q1","header":"Pick","question":"Which?","options":[{"label":"A","description":"a"},{"label":"B","description":"b"}]}]}');`);
  const [qEvent] = snapshot(db, config, '');
  assert.equal(qEvent.status, 'pending_question');
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(qEvent.dedupe_key, 'demo', 'q-card');
  const resQ = await deliver(
    {
      id: 'c-q',
      kind: 'comment',
      text: 'Try fallback',
      event_id: 'q-card',
      dedupe_key: qEvent.dedupe_key,
    },
    state,
    db,
    config,
    (...args) => sent.push(args),
  );
  assert.equal(resQ, 'failed');
  assert.equal(sent.length, 1);
});
