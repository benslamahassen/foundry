import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { isFixtureSpec } from '@foundry/core';
import { planPurge, purgeStatements, rowsFromWranglerJson } from './purge-non-fixture.mjs';

const fixture = await readFile(new URL('../examples/greeting/SPEC.md', import.meta.url), 'utf8');
const rejected = await readFile(new URL('../examples/rejected/SPEC.md', import.meta.url), 'utf8');

describe('purge plan', () => {
  it('keeps the greeting fixture and deletes everything else', () => {
    expect(isFixtureSpec(fixture)).toBe(true);
    expect(isFixtureSpec(rejected)).toBe(true);
    const plan = planPurge(
      [
        {
          id: '11111111-1111-4111-8111-111111111111',
          state_json: JSON.stringify({ spec: { raw: fixture } }),
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          state_json: JSON.stringify({ spec: { raw: rejected } }),
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          state_json: JSON.stringify({ spec: { raw: '# private note' } }),
        },
        { id: '33333333-3333-4333-8333-333333333333', state_json: '{not json' },
      ],
      [fixture, rejected],
    );
    expect(plan.keep).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '44444444-4444-4444-8444-444444444444',
    ]);
    expect(plan.drop).toEqual([
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]);
    const sql = purgeStatements(plan);
    expect(sql).toContain(
      "UPDATE runs SET fixture = 1 WHERE id = '11111111-1111-4111-8111-111111111111';",
    );
    expect(sql).toContain("DELETE FROM runs WHERE id = '22222222-2222-4222-8222-222222222222';");
    expect(sql).not.toContain('# private');
  });

  it('rejects ids that are not uuids', () => {
    expect(() =>
      planPurge([{ id: "x'; DROP TABLE runs;--", state_json: '{}' }], [fixture, rejected]),
    ).toThrow(/uuid/);
  });

  it('reads wrangler json result sets', () => {
    const rows = rowsFromWranglerJson(
      JSON.stringify([
        {
          results: [{ id: '11111111-1111-4111-8111-111111111111', state_json: '{}' }],
          success: true,
        },
      ]),
    );
    expect(rows).toHaveLength(1);
  });
});
