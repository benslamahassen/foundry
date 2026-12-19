import { SAMPLE_SPEC, type RunState } from '@foundry/core';
import { describe, expect, it } from 'vitest';
import { clientHash, parseSpecBody, readLimited } from '../src/http.js';
import { demoErrorMessage, renderDemo, renderHome, renderRun } from '../src/pages.js';
import { fitState } from '../src/store.js';

const attack = '<script>alert(1)</script><img src=x onerror=alert(1)>';

function state(): RunState {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:01.000Z',
    status: 'succeeded',
    mode: 'hosted',
    providerId: 'mock',
    spec: {
      title: attack,
      context: '',
      requirements: [],
      tasks: [],
      frontMatter: { commands: ['node --test'] },
      raw: attack,
    },
    tasks: [
      {
        id: 'greet-impl',
        title: attack,
        dependsOn: [],
        scope: ['src/greet.mjs'],
        acceptance: 'export function greet(name: string): string',
        status: 'succeeded',
      },
    ],
    logs: [{ ts: '2026-12-16T00:00:01.000Z', level: 'info', message: attack }],
    gates: [],
    patch: `diff --git a/src/a.mjs b/src/a.mjs\n+${attack}`,
    report: attack,
    config: {
      mode: 'hosted',
      concurrency: 2,
      maxTasks: 8,
      gates: [],
      paceMs: 0,
      dryRun: false,
      localCommands: ['node --test'],
      maxRepairs: 2,
    },
    repairCount: 0,
    repairs: [],
  };
}

describe('pages', () => {
  it('escapes spec content and ignores unknown error codes', () => {
    const page = renderRun(state());
    expect(page).not.toContain('<script>alert');
    expect(page).not.toContain('<img src=x');
    expect(page).toContain('&lt;script&gt;');
    expect(page).toContain('https://codebyben.dev');
    expect(page).toContain('https://github.com/benslamahassen/foundry');
    expect(page).toContain('node --test');
    expect(page).not.toContain('http-equiv="refresh"');
    const hostile = renderDemo('<script>alert(1)</script>');
    expect(demoErrorMessage('<script>alert(1)</script>')).toBeNull();
    expect(hostile).not.toContain('<script>alert');
    expect(hostile).not.toContain('<textarea');
    expect(hostile).not.toContain('with the run link');
    expect(hostile).toContain('does not run test commands or open a PR');
    expect(hostile).toContain('rejected');
    const home = renderHome({ runs: null, error: attack });
    expect(home).not.toContain('<script>alert');
    expect(home).toContain('does not run test commands or open a PR');
  });

  it('refreshes a live run and rejects a forged status attribute', () => {
    const live = state();
    live.status = 'running';
    expect(renderRun(live)).toContain('http-equiv="refresh"');
    live.status = 'succeeded" onmouseover="alert(1)' as RunState['status'];
    const page = renderRun(live);
    expect(page).toContain('class="status unknown"');
    expect(page).toContain('succeeded&quot; onmouseover=&quot;alert(1)');
  });

  it('keeps the sample spec on the demo form', () => {
    expect(renderDemo(null)).toContain(SAMPLE_SPEC.slice(0, 20));
    expect(renderDemo(null)).toContain('FIXME(foundry)');
    expect(renderDemo(null)).not.toContain('<textarea');
  });
});

describe('http and storage', () => {
  it('accepts only a spec field', () => {
    expect(parseSpecBody('{"spec":"# Hello"}')).toBe('# Hello');
    expect(() => parseSpecBody('{"spec":"# Hello","provider":"openai"}')).toThrow(/spec/);
    expect(() => parseSpecBody('{"spec":1}')).toThrow(/spec/);
    expect(() => parseSpecBody('[]')).toThrow(/spec/);
  });

  it('stops reading a body past the cap', async () => {
    const request = new Request('https://foundry.local/api/runs', {
      method: 'POST',
      body: 'x'.repeat(50),
    });
    await expect(readLimited(request, 20)).rejects.toThrow(/too large/);
  });

  it('hashes a missing address as local and does not keep the raw value', async () => {
    const header = await clientHash(
      new Request('https://foundry.local/', { headers: { 'cf-connecting-ip': '203.0.113.9' } }),
    );
    const local = await clientHash(new Request('https://foundry.local/'));
    expect(local.local).toBe(true);
    expect(header.local).toBe(false);
    expect(header.hash).not.toContain('203.0.113.9');
    expect(header.hash).not.toBe(local.hash);
    const loopback = await clientHash(
      new Request('http://localhost/demo', { headers: { 'cf-connecting-ip': '203.0.113.9' } }),
    );
    expect(loopback.local).toBe(true);
    expect(loopback.hash).toBe(local.hash);
  });

  it('shrinks a state that would exceed the D1 statement budget', () => {
    const huge = state();
    huge.spec.raw = 'a'.repeat(90_000);
    const fitted = fitState(huge);
    expect(fitted.spec.raw).toBe('');
    expect(JSON.stringify(fitted).length).toBeLessThan(90_000);
  });
});
