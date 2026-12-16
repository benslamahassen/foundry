import { describe, expect, it } from 'vitest';
import { insertDatabaseId } from './write-d1-id.mjs';

const source = `{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "foundry",
      "migrations_dir": "migrations"
    }
  ]
}
`;

describe('write-d1-id', () => {
  it('inserts and then replaces a database id', () => {
    const once = insertDatabaseId(source, '11111111-1111-4111-8111-111111111111');
    expect(once).toContain('"database_id": "11111111-1111-4111-8111-111111111111"');
    const twice = insertDatabaseId(once, '22222222-2222-4222-8222-222222222222');
    expect(twice).toContain('22222222-2222-4222-8222-222222222222');
    expect(twice).not.toContain('11111111-1111-4111-8111-111111111111');
  });

  it('rejects ids that are not uuids', () => {
    expect(() => insertDatabaseId(source, 'not-an-id"; "binding')).toThrow(/UUID/);
  });
});
