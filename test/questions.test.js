import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import {
  buildInteraction,
  buildNativeAnswers,
  MAX_INTERACTION_BYTES,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  questionFingerprint,
} from '../bridge/questions.js';
import { pendingKeys, rawQuestionFingerprint, snapshot } from '../bridge/source.js';
import { deliver, journal, recordFingerprint } from '../bridge/delivery.js';
import { respondUserInput } from '../bridge/settle.js';

const config = { PROJECTS: 'Example', DRY_RUN: 'false', T3_ENVIRONMENT: 'demo' };

function fullSource() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE projection_projects(project_id,title,deleted_at,archived_at);
    INSERT INTO projection_projects VALUES(1,'Example',NULL,NULL);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,updated_at,payload_json,deleted_at,archived_at);
    INSERT INTO orchestration_v2_projection_threads VALUES('t1',1,'Thread','2026-01-01T00:00:00Z','{"branch":"main"}',NULL,NULL);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal,completed_at);
    INSERT INTO orchestration_v2_projection_runs VALUES('t1','run1','running',1,NULL);
    CREATE TABLE orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id,node_id,run_id,ordinal,type,payload_json);
    CREATE TABLE orchestration_v2_projection_messages(run_id,role,streaming,created_at,payload_json);
  `);
  return db;
}

function insertRequest(
  db,
  {
    requestId,
    threadId = 't1',
    nodeId = 'n1',
    runId = 'run1',
    ordinal = 1,
    kind = 'user_input',
    status = 'pending',
    createdAt = '2026-01-01T00:00:01Z',
    capability = { type: 'live', providerSessionId: 'secret-session-id' },
    itemPayload,
  },
) {
  db.prepare('INSERT INTO orchestration_v2_projection_runtime_requests VALUES(?,?,?,?,?,?,?)').run(
    requestId,
    threadId,
    nodeId,
    kind,
    status,
    createdAt,
    JSON.stringify({ responseCapability: capability }),
  );
  if (itemPayload) {
    const type = kind === 'user_input' ? 'user_input_request' : 'approval_request';
    db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES(?,?,?,?,?,?)').run(
      threadId,
      nodeId,
      runId,
      ordinal,
      type,
      JSON.stringify({ requestId, ...itemPayload }),
    );
  }
}

test('buildInteraction classifies decision vs choice, redacts fields and drops private ids/values', () => {
  const decision = buildInteraction([
    {
      id: 'private_q_id_999',
      header: 'Deploy TOKEN=supersecret',
      question: 'Ship to alice' + '@' + 'example.com?\n```sh\napi_key=leak\n```',
      options: [
        {
          label: 'Yes api_key=hidden',
          description: 'UseBearer password=secret-desc',
          value: 'raw_provider_secret_value_1234567890123456',
          preview: 'must-not-leak-preview',
        },
        {
          label: 'No',
          description: 'Abort release',
          value: 'raw_abort_id',
        },
      ],
      multiSelect: false,
      allowCustomAnswer: false,
      required: true,
    },
  ]);

  assert.equal(decision.source, 'native');
  assert.equal(decision.type, 'decision');
  assert.equal(decision.questions.length, 1);
  const [q] = decision.questions;
  assert.equal(q.id, '0');
  assert.equal(q.multiSelect, false);
  assert.equal(q.allowCustomAnswer, false);
  assert.equal(q.required, true);
  assert.deepEqual(Object.keys(q.options[0]).sort(), ['description', 'label']);

  const serialized = JSON.stringify(decision);
  assert.doesNotMatch(
    serialized,
    /private_q_id_999|supersecret|alice@example\.com|leak|hidden|secret-desc|raw_provider_secret_value|raw_abort_id|must-not-leak-preview/,
  );

  // Multi-select with 2 options is 'choice', not 'decision'.
  assert.equal(
    buildInteraction([
      {
        id: 'q',
        header: 'Tags',
        question: 'Select tags',
        options: [
          { label: 'a', description: '' },
          { label: 'b', description: '' },
        ],
        multiSelect: true,
      },
    ]).type,
    'choice',
  );

  // Single-select with 3 options is 'choice'.
  assert.equal(
    buildInteraction([
      {
        id: 'q',
        header: 'Pick',
        question: 'Select one',
        options: [
          { label: 'a', description: '' },
          { label: 'b', description: '' },
          { label: 'c', description: '' },
        ],
      },
    ]).type,
    'choice',
  );

  // Multiple questions is 'choice' even when each has 2 options.
  assert.equal(
    buildInteraction([
      {
        id: 'q1',
        header: 'First',
        question: 'One?',
        options: [
          { label: 'a', description: '' },
          { label: 'b', description: '' },
        ],
      },
      {
        id: 'q2',
        header: 'Second',
        question: 'Two?',
        options: [
          { label: 'c', description: '' },
          { label: 'd', description: '' },
        ],
      },
    ]).type,
    'choice',
  );
});

test('buildInteraction enforces 12 questions, 20 options and 48KB byte caps without silent truncation', () => {
  const mkOption = (i, desc = '') => ({ label: `Option ${i}`, description: desc });
  const mkQuestion = (i, opts = [mkOption(0), mkOption(1)]) => ({
    id: `q${i}`,
    header: `H${i}`,
    question: `Question ${i}?`,
    options: opts,
  });

  // Exactly 12 questions × 20 options succeeds.
  const atLimit = Array.from({ length: MAX_QUESTIONS }, (_, i) =>
    mkQuestion(
      i,
      Array.from({ length: MAX_OPTIONS }, (__, j) => mkOption(j, 'd'.repeat(300))),
    ),
  );
  const built = buildInteraction(atLimit);
  assert.ok(built);
  assert.equal(built.questions.length, MAX_QUESTIONS);
  assert.ok(built.questions.every((q) => q.options.length === MAX_OPTIONS));
  assert.ok(Buffer.byteLength(JSON.stringify(built), 'utf8') <= MAX_INTERACTION_BYTES);

  // 13 questions rejected.
  assert.equal(
    buildInteraction(Array.from({ length: MAX_QUESTIONS + 1 }, (_, i) => mkQuestion(i))),
    null,
  );
  // 21 options rejected.
  assert.equal(
    buildInteraction([
      mkQuestion(
        0,
        Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => mkOption(i)),
      ),
    ]),
    null,
  );
  // Empty rejected.
  assert.equal(buildInteraction([]), null);

  // Multi-byte UTF-8 labels that exceed 48KB even after compacting descriptions fail closed.
  const over48kb = Array.from({ length: MAX_QUESTIONS }, (_, i) => ({
    id: `q${i}`,
    header: '一'.repeat(40),
    question: '二'.repeat(200),
    options: Array.from({ length: MAX_OPTIONS }, () => ({
      label: '三'.repeat(60),
      description: '四'.repeat(400),
    })),
  }));
  assert.equal(buildInteraction(over48kb), null);
});

test('buildNativeAnswers validates indices, required, multi, custom, comments and preserves raw provider values', () => {
  const questions = [
    {
      id: 'provider_q_single',
      header: 'Env',
      question: 'Which env?',
      options: [
        { label: 'Result', description: 'First', value: ' first\t' },
        { label: 'Result', description: 'Second', value: 'TOKEN=raw_value_not_redacted' },
      ],
      multiSelect: false,
      allowCustomAnswer: false,
      required: true,
    },
    {
      id: 'provider_q_multi',
      header: 'Checks',
      question: 'Which checks?',
      options: [
        { label: 'Lint', description: '', value: 'chk_lint' },
        { label: 'Test', description: '', value: 'chk_test' },
      ],
      multiSelect: true,
      allowCustomAnswer: true,
      required: true,
    },
    {
      id: 'provider_q_opt',
      header: 'Note',
      question: 'Optional note?',
      options: [],
      multiSelect: false,
      allowCustomAnswer: true,
      required: false,
    },
  ];

  // Valid live mapping preserves exact whitespace & unredacted provider value.
  assert.deepEqual(
    buildNativeAnswers(questions, {
      answers: [
        { indices: [0], custom: '' },
        { indices: [0, 1], custom: '' },
        { indices: [], custom: '' },
      ],
      comment: '',
    }),
    {
      provider_q_single: ' first\t',
      provider_q_multi: ['chk_lint', 'chk_test'],
    },
  );

  // Raw unredacted token value preserved too.
  assert.deepEqual(
    buildNativeAnswers(questions, {
      answers: [
        { indices: [1], custom: '' },
        { indices: [], custom: '  custom note  ' },
        { indices: [], custom: 'extra' },
      ],
    }),
    {
      provider_q_single: 'TOKEN=raw_value_not_redacted',
      provider_q_multi: 'custom note',
      provider_q_opt: 'extra',
    },
  );

  // In messageMode, multiSelect joins into a string (matching T3 Orchestrator.ts).
  assert.deepEqual(
    buildNativeAnswers(
      questions,
      {
        answers: [
          { indices: [0], custom: '' },
          { indices: [0, 1], custom: '' },
          { indices: [], custom: '' },
        ],
      },
      { messageMode: true },
    ),
    {
      provider_q_single: ' first\t',
      provider_q_multi: 'chk_lint, chk_test',
    },
  );

  // All optional empty rejected in messageMode (Orchestrator rejects empty replies).
  assert.equal(
    buildNativeAnswers(
      [questions[2]],
      { answers: [{ indices: [], custom: '' }] },
      { messageMode: true },
    ),
    null,
  );
  // All optional empty allowed in live mode.
  assert.deepEqual(buildNativeAnswers([questions[2]], { answers: [{ indices: [], custom: '' }] }), {});

  // Invalid cases all return null.
  const valid = [
    { indices: [0], custom: '' },
    { indices: [0], custom: '' },
    { indices: [], custom: '' },
  ];
  // Non-empty comment rejected for native answers.
  assert.equal(buildNativeAnswers(questions, { answers: valid, comment: 'hi' }), null);
  // Wrong answer array length.
  assert.equal(buildNativeAnswers(questions, { answers: valid.slice(0, 2) }), null);
  // Duplicate indices.
  assert.equal(
    buildNativeAnswers(questions, { answers: [valid[0], { indices: [0, 0], custom: '' }, valid[2]] }),
    null,
  );
  // Out-of-range / negative / non-integer indices.
  for (const bad of [-1, 2, 0.5, '0']) {
    assert.equal(
      buildNativeAnswers(questions, { answers: [{ indices: [bad], custom: '' }, valid[1], valid[2]] }),
      null,
    );
  }
  // Multiple indices on single-select.
  assert.equal(
    buildNativeAnswers(questions, { answers: [{ indices: [0, 1], custom: '' }, valid[1], valid[2]] }),
    null,
  );
  // Custom answer when allowCustomAnswer: false.
  assert.equal(
    buildNativeAnswers(questions, { answers: [{ indices: [], custom: 'nope' }, valid[1], valid[2]] }),
    null,
  );
  // Mixed indices + custom.
  assert.equal(
    buildNativeAnswers(questions, { answers: [valid[0], { indices: [0], custom: 'both' }, valid[2]] }),
    null,
  );
  // Missing required answer.
  assert.equal(
    buildNativeAnswers(questions, { answers: [{ indices: [], custom: '' }, valid[1], valid[2]] }),
    null,
  );
});

test('deliver handles multiple pending questions, responseMode=message, fingerprints, stale runs and permission exclusions', async () => {
  const db = fullSource();
  const state = journal(':memory:');

  // Insert permission request + two live user_input requests.
  insertRequest(db, {
    requestId: 'perm-1',
    nodeId: 'n0',
    kind: 'command',
    createdAt: '2026-01-01T00:00:01Z',
    itemPayload: { prompt: 'Run rm -rf /?' },
  });
  insertRequest(db, {
    requestId: 'req-a',
    nodeId: 'n1',
    ordinal: 1,
    createdAt: '2026-01-01T00:00:02Z',
    itemPayload: {
      questions: [
        {
          id: 'qa',
          header: 'Alpha',
          question: 'Pick A?',
          options: [
            { label: 'One', description: 'First', value: ' val_one ' },
            { label: 'Two', description: 'Second', value: 'val_two' },
          ],
        },
      ],
    },
  });
  insertRequest(db, {
    requestId: 'req-b',
    nodeId: 'n2',
    ordinal: 2,
    createdAt: '2026-01-01T00:00:03Z',
    itemPayload: {
      questions: [
        {
          id: 'qb',
          header: 'Beta',
          question: 'Pick B?',
          options: [
            { label: 'X', description: '', value: 'x_val' },
            { label: 'Y', description: '', value: 'y_val' },
          ],
          multiSelect: true,
        },
      ],
    },
  });

  const events = snapshot(db, config, '');
  assert.equal(events.length, 2);
  const evA = events.find((e) => e.interaction.questions[0].header === 'Alpha');
  const evB = events.find((e) => e.interaction.questions[0].header === 'Beta');
  assert.ok(evA && evB);
  assert.deepEqual(pendingKeys(db, config), new Set([evA.dedupe_key, evB.dedupe_key]));

  // No raw requestId or option value leaked in event.
  assert.doesNotMatch(JSON.stringify(evA), /req-a|val_one|val_two|secret-session-id/);

  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(evA.dedupe_key, 't1', 'card-a');
  state.prepare('INSERT INTO sent VALUES(?,?,?)').run(evB.dedupe_key, 't1', 'card-b');

  const sentChat = [];
  const dispatched = [];
  const sendStub = (...args) => sentChat.push(args);
  const respondStub = (thread, cfg, cmd, reqId, answers, stillCurrent) => {
    assert.equal(stillCurrent(), true);
    dispatched.push({ thread, cmd, reqId, answers });
    return 'delivered';
  };

  // Fails closed without recorded fingerprint.
  assert.equal(
    await deliver(
      {
        id: 'ans-no-fp',
        kind: 'answer',
        event_id: 'card-a',
        dedupe_key: evA.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      state,
      db,
      config,
      sendStub,
      undefined,
      respondStub,
    ),
    'failed',
  );
  assert.equal(dispatched.length, 0);

  // Record both projected and raw fingerprints for evA and evB.
  recordFingerprint(
    state,
    evA.dedupe_key,
    evA.interaction,
    rawQuestionFingerprint(db, config, 't1', evA.dedupe_key),
  );
  recordFingerprint(
    state,
    evB.dedupe_key,
    evB.interaction,
    rawQuestionFingerprint(db, config, 't1', evB.dedupe_key),
  );

  // Dry-run does not dispatch.
  assert.equal(
    await deliver(
      {
        id: 'ans-dry',
        kind: 'answer',
        event_id: 'card-a',
        dedupe_key: evA.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      state,
      db,
      { ...config, DRY_RUN: 'true' },
      sendStub,
      undefined,
      respondStub,
    ),
    'dry_run',
  );
  assert.equal(dispatched.length, 0);

  // Older pending question evA (not snapshot()[0]) delivers cleanly with exact raw provider value!
  assert.equal(
    await deliver(
      {
        id: 'ans-a',
        kind: 'answer',
        event_id: 'card-a',
        dedupe_key: evA.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      state,
      db,
      config,
      sendStub,
      undefined,
      respondStub,
    ),
    'delivered',
  );
  assert.deepEqual(dispatched[0], {
    thread: 't1',
    cmd: 'ans-a',
    reqId: 'req-a',
    answers: { qa: ' val_one ' },
  });
  assert.equal(sentChat.length, 0);

  // Swapping hidden raw option.value while keeping same label fails raw fingerprint check!
  db.prepare('UPDATE orchestration_v2_projection_turn_items SET payload_json=? WHERE node_id=?').run(
    JSON.stringify({
      requestId: 'req-b',
      questions: [
        {
          id: 'qb',
          header: 'Beta',
          question: 'Pick B?',
          options: [
            { label: 'X', description: '', value: 'swapped_x' },
            { label: 'Y', description: '', value: 'y_val' },
          ],
          multiSelect: true,
        },
      ],
    }),
    'n2',
  );
  assert.equal(
    await deliver(
      {
        id: 'ans-b-swapped',
        kind: 'answer',
        event_id: 'card-b',
        dedupe_key: evB.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      state,
      db,
      config,
      sendStub,
      undefined,
      respondStub,
    ),
    'failed',
  );
  assert.equal(dispatched.length, 1);

  // Changing projected label fails projected fingerprint check too!
  recordFingerprint(state, evB.dedupe_key, questionFingerprint(evB.interaction));
  db.prepare('UPDATE orchestration_v2_projection_turn_items SET payload_json=? WHERE node_id=?').run(
    JSON.stringify({
      requestId: 'req-b',
      questions: [
        {
          id: 'qb',
          header: 'Beta MUTATED',
          question: 'Pick B?',
          options: [
            { label: 'X', description: '', value: 'x_val' },
            { label: 'Y', description: '', value: 'y_val' },
          ],
          multiSelect: true,
        },
      ],
    }),
    'n2',
  );
  assert.equal(
    await deliver(
      {
        id: 'ans-b-mutated',
        kind: 'answer',
        event_id: 'card-b',
        dedupe_key: evB.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      state,
      db,
      config,
      sendStub,
      undefined,
      respondStub,
    ),
    'failed',
  );
  assert.equal(dispatched.length, 1);

  // responseMode='message' stays pending and answerable across completed runs, and joins multiSelect into a string.
  const msgDb = fullSource();
  msgDb.exec(`
    UPDATE orchestration_v2_projection_runs SET status='completed', completed_at='2026-01-01T00:00:05Z';
    INSERT INTO orchestration_v2_projection_runs VALUES('t1','run2','completed',2,'2026-01-01T00:01:00Z');
  `);
  insertRequest(msgDb, {
    requestId: 'req-msg',
    nodeId: 'n-msg',
    runId: 'run1',
    capability: { type: 'message' },
    itemPayload: {
      responseMode: 'message',
      questions: [
        {
          id: 'qm',
          header: 'Async',
          question: 'Which targets?',
          options: [
            { label: 'Web', description: 'PWA', value: 'web' },
            { label: 'CLI', description: 'Bridge', value: 'cli' },
          ],
          multiSelect: true,
        },
      ],
    },
  });
  insertRequest(msgDb, {
    requestId: 'req-stale-live',
    nodeId: 'n-old-live',
    runId: 'run1',
    capability: { type: 'live', providerSessionId: 's1' },
    itemPayload: {
      questions: [
        {
          id: 'qo',
          header: 'Stale',
          question: 'Old live?',
          options: [{ label: 'Yes', description: '' }],
        },
      ],
    },
  });

  const msgEvents = snapshot(msgDb, config, '2026-01-01T00:00:00Z');
  const msgQ = msgEvents.find((e) => e.status === 'pending_question');
  const doneCard = msgEvents.find((e) => e.status === 'turn_completed');
  assert.ok(msgQ && doneCard);
  assert.equal(msgEvents.filter((e) => e.status === 'pending_question').length, 1);
  assert.equal(msgQ.interaction.questions[0].header, 'Async');

  const msgState = journal(':memory:');
  msgState.prepare('INSERT INTO sent VALUES(?,?,?)').run(msgQ.dedupe_key, 't1', 'card-msg');
  recordFingerprint(
    msgState,
    msgQ.dedupe_key,
    msgQ.interaction,
    rawQuestionFingerprint(msgDb, config, 't1', msgQ.dedupe_key),
  );
  const msgDispatched = [];
  const resMsg = await deliver(
    {
      id: 'ans-msg',
      kind: 'answer',
      event_id: 'card-msg',
      dedupe_key: msgQ.dedupe_key,
      answer: { answers: [{ indices: [0, 1], custom: '' }], comment: '' },
    },
    msgState,
    msgDb,
    config,
    sendStub,
    undefined,
    (thread, cfg, cmd, reqId, answers, stillCurrent) => {
      assert.equal(stillCurrent(), true);
      msgDispatched.push({ thread, cmd, reqId, answers });
      return 'delivered';
    },
  );
  assert.equal(resMsg, 'delivered');
  assert.deepEqual(msgDispatched, [
    { thread: 't1', cmd: 'ans-msg', reqId: 'req-msg', answers: { qm: 'web, cli' } },
  ]);
  assert.equal(sentChat.length, 0);

  // stillCurrent returns false if request is resolved right before socket send.
  const staleDuringConnect = await deliver(
    {
      id: 'ans-msg-race',
      kind: 'answer',
      event_id: 'card-msg',
      dedupe_key: msgQ.dedupe_key,
      answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
    },
    msgState,
    msgDb,
    config,
    sendStub,
    undefined,
    (_thread, _cfg, _cmd, _reqId, _answers, stillCurrent) => {
      msgDb
        .prepare(
          "UPDATE orchestration_v2_projection_runtime_requests SET status='resolved' WHERE runtime_request_id='req-msg'",
        )
        .run();
      return stillCurrent() ? 'delivered' : 'failed';
    },
  );
  assert.equal(staleDuringConnect, 'failed');

  // Once resolved, subsequent attempts fail before calling respond.
  let calledAfterResolve = false;
  assert.equal(
    await deliver(
      {
        id: 'ans-msg-after',
        kind: 'answer',
        event_id: 'card-msg',
        dedupe_key: msgQ.dedupe_key,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      msgState,
      msgDb,
      config,
      sendStub,
      undefined,
      () => {
        calledAfterResolve = true;
        return 'delivered';
      },
    ),
    'failed',
  );
  assert.equal(calledAfterResolve, false);

  // Throwing from respond records 'uncertain' and prevents replay.
  const throwDb = fullSource();
  insertRequest(throwDb, {
    requestId: 'req-throw',
    nodeId: 'n-throw',
    itemPayload: {
      questions: [{ id: 'qt', header: 'T', question: 'Q?', options: [{ label: 'A', description: '' }] }],
    },
  });
  const [throwEv] = snapshot(throwDb, config, '');
  const throwState = journal(':memory:');
  throwState.prepare('INSERT INTO sent VALUES(?,?,?)').run(throwEv.dedupe_key, 't1', 'card-throw');
  recordFingerprint(throwState, throwEv.dedupe_key, throwEv.interaction);
  let throwCalls = 0;
  const throwRespond = () => {
    throwCalls++;
    throw new Error('socket lost');
  };
  const throwAction = {
    id: 'ans-throw',
    kind: 'answer',
    event_id: 'card-throw',
    dedupe_key: throwEv.dedupe_key,
    answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
  };
  assert.equal(
    await deliver(throwAction, throwState, throwDb, config, sendStub, undefined, throwRespond),
    'uncertain',
  );
  assert.equal(
    await deliver(throwAction, throwState, throwDb, config, sendStub, undefined, throwRespond),
    'uncertain',
  );
  assert.equal(throwCalls, 1);

  // Permission requests can never be answered even if forged into sent + question_fingerprints.
  const permDb = fullSource();
  insertRequest(permDb, {
    requestId: 'req-perm-forged',
    nodeId: 'n-pf',
    kind: 'command',
    itemPayload: { prompt: 'Execute command' },
  });
  const permKey = 'forged-perm-key';
  const permState = journal(':memory:');
  permState.prepare('INSERT INTO sent VALUES(?,?,?)').run(permKey, 't1', 'card-perm');
  recordFingerprint(permState, permKey, throwEv.interaction);
  let permCalled = false;
  assert.equal(
    await deliver(
      {
        id: 'ans-perm',
        kind: 'answer',
        event_id: 'card-perm',
        dedupe_key: permKey,
        answer: { answers: [{ indices: [0], custom: '' }], comment: '' },
      },
      permState,
      permDb,
      config,
      sendStub,
      undefined,
      () => {
        permCalled = true;
        return 'delivered';
      },
    ),
    'failed',
  );
  assert.equal(permCalled, false);
});

test('respondUserInput uses scoped loopback WebSocket, sends only runtime-request.respond answers and revokes session', async (t) => {
  const base = mkdtempSync(resolve('.settle-test-q-'));
  const bin = join(base, 'mock-t3');
  const runtime = join(base, 'userdata/server-runtime.json');
  const calls = join(base, 'calls');
  mkdirSync(join(base, 'userdata'));
  const key = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  writeFileSync(
    bin,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$(dirname "$0")/calls"
test "$1 $2" = "auth session" || exit 1
if test "$3" = issue; then printf '%s' '${JSON.stringify({ token: key, sessionId })}'; fi
`,
    { mode: 0o700 },
  );
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    server.close();
    rmSync(base, { force: true, recursive: true });
  });
  await once(server, 'listening');
  const setOrigin = (origin) => writeFileSync(runtime, JSON.stringify({ origin }));
  const messages = [];
  let replyMode = 'ok';
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer ' + key);
    assert.equal(request.url, '/ws?orchestrationProtocol=2');
    socket.on('message', (data) => {
      const { tag, payload, id } = JSON.parse(data);
      messages.push({ tag, payload });
      if (replyMode === 'ok') {
        socket.send(
          JSON.stringify({
            _tag: 'Exit',
            requestId: id,
            exit: { _tag: 'Success', value: { sequence: 11 } },
          }),
        );
      } else if (replyMode === 'fail') {
        socket.send(
          JSON.stringify({
            _tag: 'Exit',
            requestId: id,
            exit: { _tag: 'Failure', cause: 'stale' },
          }),
        );
      } else if (replyMode === 'badjson') {
        socket.send('not-json');
      } else if (replyMode === 'close') {
        socket.close();
      }
    });
  });

  const cfg = { T3_BIN: bin, T3_HOME: base };
  const send = (valid, reqId = 'req-1', answers = { q1: 'opt_a' }) =>
    respondUserInput('t1', cfg, 'cmd-1', reqId, answers, () => valid);

  setOrigin('https://remote.example');
  await assert.rejects(() => send(true), /local T3/);

  setOrigin('http://127.0.0.1:' + server.address().port);
  assert.equal(await send(false), 'failed');
  assert.equal(await send(true, '', { q1: 'a' }), 'failed');
  assert.equal(await send(true, 'req-1', ['not-object']), 'failed');
  assert.equal(messages.length, 0);

  replyMode = 'ok';
  assert.equal(await send(true), 'delivered');
  assert.deepEqual(messages, [
    {
      tag: 'orchestration.dispatchCommand',
      payload: {
        type: 'runtime-request.respond',
        commandId: 'cmd-1',
        threadId: 't1',
        requestId: 'req-1',
        answers: { q1: 'opt_a' },
      },
    },
  ]);
  assert.equal('decision' in messages[0].payload, false);
  assert.equal('feedback' in messages[0].payload, false);

  replyMode = 'fail';
  assert.equal(await send(true), 'failed');
  replyMode = 'badjson';
  assert.equal(await send(true), 'uncertain');
  replyMode = 'close';
  assert.equal(await send(true), 'uncertain');

  const log = readFileSync(calls, 'utf8').trim().split('\n');
  assert.equal(log.length, 10);
  assert.match(log[0], /^auth session issue --scope orchestration:read --scope orchestration:operate /);
  assert.equal(log[1], 'auth session revoke ' + sessionId + ' --base-dir ' + base);
});
