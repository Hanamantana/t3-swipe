import test from 'node:test';
import assert from 'node:assert/strict';
import { enrich, scheduleInsights } from '../bridge/enrich.js';

function setup({ overflow = false, size = 0, onSave = () => {}, retryAfter = null } = {}) {
  let ms = 0;
  const clock = { version: 100, workVersion: 51, actionVersion: 0 };
  const batches = [];
  const jobs = Array.from({ length: size }, (_, i) => ({
    id: String(i),
    revision: 0,
    summarize: true,
    event: { project: 'Demo', summary: 'Already short.' },
  }));
  const { call, due } = scheduleInsights(
    async (path, body) => {
      if (path === 'actions') return { ...clock };
      if (path === 'actions/id/ack') {
        clock.version++;
        return { delivery: 'delivered' };
      }
      if (path === 'insights/jobs' || (path === 'insights' && !body)) {
        return { ...clock, overflow, exhausted: true, jobs, retryAfter, settings: { enabled: false } };
      }
      assert.equal(path, 'insights');
      const { results } = JSON.parse(body);
      batches.push(results.length);
      const applied = (await onSave(clock, batches.length)) ?? results.length;
      clock.workVersion += applied;
      clock.version += applied;
      return { applied };
    },
    () => ms,
  );
  return { call, due, clock, batches, advance: (t) => (ms += t) };
}

test('an action and its acknowledgement leave a complete work window asleep until the retry deadline', async () => {
  const { call, due, clock, advance } = setup({ retryAfter: 30 });
  await call('actions');
  await call('insights');
  clock.version++;
  clock.actionVersion++;
  await call('actions');
  await call('actions/id/ack', '{}');
  assert.equal(due(), false);
  advance(15000);
  await call('actions');
  assert.equal(due(), false);
  advance(15000);
  assert.equal(due(), true);
  await call('insights');
  clock.version++;
  clock.workVersion++;
  await call('actions');
  assert.equal(due(), true);
});

test('a decision exposes work beyond an overflowing scoped window, but the acknowledgement alone does not', async () => {
  const { call, due, clock } = setup({ overflow: true });
  await call('actions');
  await call('insights/jobs', '{}');
  await call('actions/id/ack', '{}');
  await call('actions');
  assert.equal(due(), false);
  clock.version++;
  clock.actionVersion++;
  await call('actions');
  assert.equal(due(), true);
  await call('insights/jobs', '{}');
  assert.equal(due(), false);
});

test('a five-job scan sleeps only after all three batches are saved and the next poll confirms the work clock', async () => {
  for (const change of ['ack', 'partial', 'concurrent event', 'new action with overflow']) {
    const { call, due, batches } = setup({
      size: 5,
      overflow: change === 'new action with overflow',
      async onSave(clock, n) {
        if (n !== 2) return;
        assert.equal(due(), true);
        if (change === 'partial') return 1;
        if (change === 'concurrent event') {
          clock.version++;
          clock.workVersion++;
        }
        if (change === 'new action with overflow') {
          clock.version++;
          clock.actionVersion++;
        }
        await call('actions');
        await call('actions/id/ack', '{}');
      },
    });
    await call('actions');
    assert.equal(await enrich(call, { PROJECTS: 'Demo' }), 5);
    assert.deepEqual(batches, [2, 2, 1]);
    await call('actions');
    assert.equal(due(), change !== 'ack', change);
  }
});

test('a rolling upgrade or rollback rechecks work even when version numbers coincide', async () => {
  let fields = {};
  const { call, due } = scheduleInsights(async () => ({ version: 1, jobs: [], ...fields }));
  await call('actions');
  await call('insights');
  assert.equal(due(), false);
  fields = { workVersion: 1, actionVersion: 0, overflow: false };
  await call('actions');
  assert.equal(due(), true);
  await call('insights');
  assert.equal(due(), false);
  fields = {};
  await call('actions');
  assert.equal(due(), true);
  await call('insights');
  await call('actions/id/ack', '{}');
  assert.equal(due(), true);
});
