// T3 supplies PR and CI facts. The model can recommend a next step, never
// change a PR state, submit an answer or grant a permission.
export function guidance(event) {
  const { status, interaction, review: pr, priority } = event;
  if (interaction?.type === 'info') return 'info';
  if (interaction?.type === 'review') return 'review';
  if (status === 'pending_question') return 'answer';
  const suggestion = priority?.actionConfidence >= 0.65 ? priority.nextAction : 'unknown';
  const closed = pr?.state === 'merged' || pr?.state === 'closed';
  if (!closed && pr?.mergeability === 'conflicting') return 'conflict';
  if (!closed && pr?.reviewDecision === 'changes_requested') return 'changes';
  if (!closed && pr?.checks === 'failing') return 'ciFailed';
  if (suggestion === 'reply') return 'reply';
  if (closed && status !== 'error') return 'none';
  if (pr?.checks === 'pending' && !closed) return 'ciRunning';
  if (suggestion === 'fix') return 'fix';
  if (suggestion === 'wait') return 'wait';
  if (status === 'error') return 'error';
  if (suggestion === 'review' || pr?.reviewDecision === 'review_required') return 'review';
  if (suggestion === 'none') return 'none';
  if (status === 'pr_ready' || pr?.state === 'open') return 'review';
  return 'unknown';
}

export function prState(pr) {
  if (pr?.state === 'merged' || pr?.state === 'closed') return pr.state;
  if (pr?.isDraft) return 'draft';
  if (pr?.state === 'open') return 'open';
  return 'unknown';
}

export function recoveryKind(event) {
  if (event.delivery === 'uncertain') return 'uncertain';
  if (event.delivery !== 'failed') return null;
  if (event.recovery?.stale) return 'stale';
  return 'failed';
}
