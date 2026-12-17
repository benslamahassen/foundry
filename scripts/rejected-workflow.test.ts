import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../packages/core/src/config.js';
import { parseSpec } from '../packages/core/src/spec.js';
import { validateRejectedWorkflow } from './rejected-workflow.mjs';

const example = new URL('../examples/rejected/', import.meta.url);
const fixture = JSON.parse(readFileSync(new URL('workflow.json', example), 'utf8'));

describe('rejected patch workflow', () => {
  it('matches the actual handoff, requested marker and gate order without running the spec', () => {
    validateRejectedWorkflow(fixture);
    const spec = parseSpec(readFileSync(new URL('SPEC.md', example), 'utf8'));
    expect(spec.tasks).toHaveLength(1);
    expect(spec.tasks[0]).toMatchObject({
      id: fixture.handoff.task,
      scope: fixture.handoff.scope,
      dependsOn: [],
      acceptance: expect.stringContaining(fixture.review.reason),
    });
    const config = resolveConfig(spec, { mode: 'cli' });
    expect(config.gates.map((gate) => gate.kind)).toEqual(
      fixture.checks.map((check: { gate: string }) => check.gate),
    );
  });

  it.each([
    ['unknown version', { format: 'foundry/rejected-patch/v2' }],
    ['wrong input', { spec: 'other.md' }],
    ['wider scope', { handoff: { ...fixture.handoff, scope: ['src/**'] } }],
    ['reordered gates', { checks: [...fixture.checks].reverse() }],
    ['missing review', { checks: fixture.checks.slice(0, 2) }],
    ['approval', { review: { ...fixture.review, verdict: 'approve' } }],
    ['successful run', { runStatus: 'succeeded' }],
    ['automatic retry', { policy: { ...fixture.policy, maxAutomaticRetries: 1 } }],
    ['missing human stop', { policy: { ...fixture.policy, stop: null } }],
    ['extra field', { command: 'unused' }],
  ] as const)('rejects %s', (_, change) => {
    expect(() => validateRejectedWorkflow({ ...fixture, ...change })).toThrow();
  });
});
