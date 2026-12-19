import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { snapshot } from '../bridge/source.js';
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
