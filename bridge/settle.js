import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

function sessionCommand(cfg, args) {
  if (cfg.T3_HOME) args.push('--base-dir', cfg.T3_HOME);
  return execFileSync(cfg.T3_BIN || 't3', ['auth', 'session', ...args], {
    timeout: 8000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { HOME: homedir(), PATH: process.env.PATH, LANG: process.env.LANG },
  });
}

// A fresh, scoped session is used only on loopback. No tokens in URLs or logs.
async function dispatchCommand(cfg, payload, label, stillCurrent) {
  const base = cfg.T3_HOME || join(homedir(), '.t3');
  const runtime = JSON.parse(readFileSync(join(base, 'userdata', 'server-runtime.json'), 'utf8'));
  const endpoint = new URL('/ws?orchestrationProtocol=2', runtime.origin);
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password
  ) {
    throw Error('Settle requires a local T3 server');
  }
  endpoint.protocol = endpoint.protocol === 'http:' ? 'ws:' : 'wss:';
  const session = JSON.parse(
    sessionCommand(cfg, [
      'issue',
      '--scope',
      'orchestration:read',
      '--scope',
      'orchestration:operate',
      '--label',
      label,
      '--ttl',
      '60s',
      '--json',
    ]),
  );
  try {
    return await new Promise((resolve, reject) => {
      const socket = new WebSocket(endpoint, {
        headers: { authorization: 'Bearer ' + session.token },
        handshakeTimeout: 5000,
      });
      const timeout = setTimeout(() => finish('uncertain'), 10000);
      let sent = false;
      function finish(status) {
        clearTimeout(timeout);
        resolve(status);
        socket.terminate();
      }
      socket.on('error', () => finish(sent ? 'uncertain' : 'failed'));
      socket.once('close', () => finish(sent ? 'uncertain' : 'failed'));
      socket.once('open', () => {
        try {
          if (!stillCurrent()) return finish('failed');
          sent = true;
          socket.send(
            JSON.stringify({
              _tag: 'Request',
              id: '1',
              headers: [],
              tag: 'orchestration.dispatchCommand',
              payload,
            }),
          );
        } catch (error) {
          clearTimeout(timeout);
          reject(error);
          socket.terminate();
        }
      });
      socket.on('message', (data) => {
        let packet;
        try {
          packet = JSON.parse(data.toString());
        } catch {
          return finish('uncertain');
        }
        if (packet._tag !== 'Exit' || packet.requestId !== '1') return;
        finish(
          packet.exit?._tag === 'Success' && Number.isInteger(packet.exit.value?.sequence)
            ? 'delivered'
            : 'failed',
        );
      });
    });
  } finally {
    try {
      sessionCommand(cfg, ['revoke', session.sessionId]);
    } catch {
      console.warn('Temporary T3 session will expire automatically');
    }
  }
}

export async function settleThread(threadId, cfg, commandId, stillCurrent) {
  return dispatchCommand(
    cfg,
    { type: 'thread.settle', commandId, threadId },
    'T3 Swipe settle',
    stillCurrent,
  );
}

export async function respondUserInput(threadId, cfg, commandId, requestId, answers, stillCurrent) {
  if (typeof requestId !== 'string' || !requestId.trim()) return 'failed';
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return 'failed';
  return dispatchCommand(
    cfg,
    { type: 'runtime-request.respond', commandId, threadId, requestId, answers },
    'T3 Swipe answer',
    stillCurrent,
  );
}
