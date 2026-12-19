import test from 'node:test';
import assert from 'node:assert/strict';
import { guidance, prState, recoveryKind } from '../worker/public/attention.js';

test('owner cues respect authoritative T3 facts, distinct from a completed turn', () => {
  const event = { status: 'turn_completed', priority: { nextAction: 'none', actionConfidence: 0.99 } };
  const cue = (review) => guidance({ ...event, review });
  assert.equal(cue({ state: 'open', mergeability: 'conflicting' }), 'conflict');
  assert.equal(cue({ state: 'open', checks: 'pending' }), 'ciRunning');
  assert.equal(
    guidance({
      ...event,
      review: { state: 'open', checks: 'pending' },
      priority: { nextAction: 'fix', actionConfidence: 0.95 },
    }),
    'ciRunning',
  );
  assert.equal(cue({ state: 'open', checks: 'failing' }), 'ciFailed');
  assert.equal(cue({ state: 'open', reviewDecision: 'changes_requested' }), 'changes');
  assert.equal(cue({ state: 'merged', mergeability: 'conflicting' }), 'none');
  assert.equal(
    guidance({ ...event, status: 'pending_question', review: { state: 'merged' } }),
    'answer',
  );
  assert.equal(
    guidance({ ...event, priority: { nextAction: 'reply', actionConfidence: 0.93 } }),
    'reply',
  );
  assert.equal(
    guidance({ ...event, priority: { nextAction: 'none', actionConfidence: 0.51 } }),
    'unknown',
  );
  assert.equal(prState({ number: 10 }), 'unknown');
  assert.equal(prState({ state: 'open', isDraft: true }), 'draft');
  assert.equal(prState({ state: 'closed' }), 'closed');
  assert.equal(prState({ state: 'merged' }), 'merged');
  assert.equal(recoveryKind({ delivery: 'failed', recovery: { stale: true } }), 'stale');
  assert.equal(recoveryKind({ delivery: 'uncertain', recovery: { stale: true } }), 'uncertain');
});
