import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { settleThread } from '../bridge/settle.js';

test('Settle uses a scoped loopback session, revokes it and never sends a chat message', async (t) => {
  const base = mkdtempSync(resolve('.settle-test-'));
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
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer ' + key);
    assert.equal(request.url, '/ws?orchestrationProtocol=2');
    socket.on('message', (data) => {
      const { tag, payload, id } = JSON.parse(data);
      messages.push({ tag, payload });
      socket.send(
        JSON.stringify({
          _tag: 'Exit',
          requestId: id,
          exit: { _tag: 'Success', value: { sequence: 7 } },
        }),
      );
    });
  });
  const cfg = { T3_BIN: bin, T3_HOME: base };
  const run = (valid) => settleThread('fixture', cfg, 'test-command', () => valid);
  setOrigin('https://example.org');
  await assert.rejects(() => run(true), /local T3/);
  setOrigin('http://127.0.0.1:' + server.address().port);
  assert.equal(await run(false), 'failed');
  assert.equal(await run(true), 'delivered');
  assert.deepEqual(messages, [
    {
      tag: 'orchestration.dispatchCommand',
      payload: { type: 'thread.settle', commandId: 'test-command', threadId: 'fixture' },
    },
  ]);
  const log = readFileSync(calls, 'utf8').trim().split('\n');
  assert.equal(log.length, 4);
  assert.match(log[0], /^auth session issue --scope orchestration:read --scope orchestration:operate /);
  assert.equal(log[1], 'auth session revoke ' + sessionId + ' --base-dir ' + base);
  assert.equal(log[3], log[1]);
});
