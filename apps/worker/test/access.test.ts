import { REJECTED_SPEC, SAMPLE_SPEC } from '@foundry/core';
import { describe, expect, it } from 'vitest';
import { bearerAuthorized, publicDemoSpec, publiclyVisible } from '../src/access.js';

describe('public demo access', () => {
  it('runs the fixture when the form posts no spec', () => {
    expect(publicDemoSpec('')).toBe(SAMPLE_SPEC);
    expect(publicDemoSpec(`spec=${encodeURIComponent(SAMPLE_SPEC)}`)).toBe(SAMPLE_SPEC);
    expect(publicDemoSpec('fixture=rejected')).toBe(REJECTED_SPEC);
    expect(publicDemoSpec(`spec=${encodeURIComponent(REJECTED_SPEC)}&fixture=rejected`)).toBe(
      REJECTED_SPEC,
    );
  });

  it('rejects free-form specs on the public form', () => {
    expect(publicDemoSpec('spec=%23%20private%20notes')).toBeNull();
    expect(publicDemoSpec(`spec=${encodeURIComponent(SAMPLE_SPEC)}&note=secret`)).toBe(SAMPLE_SPEC);
    expect(publicDemoSpec('fixture=unknown')).toBeNull();
    expect(publicDemoSpec(`fixture=greeting&spec=${encodeURIComponent(REJECTED_SPEC)}`)).toBeNull();
  });

  it('hides non-fixture runs unless the caller is authorized', () => {
    expect(publiclyVisible(SAMPLE_SPEC, false)).toBe(true);
    expect(publiclyVisible(REJECTED_SPEC, false)).toBe(true);
    expect(publiclyVisible('# private', false)).toBe(false);
    expect(publiclyVisible('# private', true)).toBe(true);
    expect(publiclyVisible(undefined, false)).toBe(false);
  });

  it('accepts only the matching bearer token', async () => {
    expect(await bearerAuthorized(null, undefined)).toBe(false);
    expect(await bearerAuthorized('Bearer secret-token', undefined)).toBe(false);
    expect(await bearerAuthorized('Bearer secret-token', 'secret-token')).toBe(true);
    expect(await bearerAuthorized('Bearer other-token', 'secret-token')).toBe(false);
    expect(await bearerAuthorized('Basic secret-token', 'secret-token')).toBe(false);
  });
});
