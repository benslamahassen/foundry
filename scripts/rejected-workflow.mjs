import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL, URL } from 'node:url';

// A closed schema for this single example. No paths or operations come from the input.
export function validateRejectedWorkflow(value) {
  assert.deepStrictEqual(Object.keys(value).sort(), [
    'checks',
    'format',
    'handoff',
    'policy',
    'review',
    'runStatus',
    'spec',
  ]);
  assert.equal(value.format, 'foundry/rejected-patch/v1');
  assert.equal(value.spec, 'SPEC.md');
  assert.deepStrictEqual(value.handoff, {
    task: 'mark-impl',
    scope: ['src/marker.mjs'],
    implementation: 'mock',
    output: 'patch',
  });
  assert.deepStrictEqual(value.checks, [
    { gate: 'scope', kind: 'deterministic', status: 'passed' },
    { gate: 'patch', kind: 'deterministic', status: 'passed' },
    { gate: 'review', kind: 'mock', status: 'failed' },
  ]);
  assert.deepStrictEqual(value.review, { verdict: 'request_changes', reason: 'FIXME(foundry)' });
  assert.equal(value.runStatus, 'failed');
  assert.deepStrictEqual(value.policy, {
    maxAutomaticRetries: 0,
    stop: 'human_review',
    owner: 'spec_owner',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = new URL('../examples/rejected/workflow.json', import.meta.url);
  const workflow = JSON.parse(readFileSync(file, 'utf8'));
  validateRejectedWorkflow(workflow);
  console.log(
    `Valid fixture: ${workflow.handoff.task} -> ${workflow.review.verdict} -> ${workflow.policy.stop}`,
  );
}
