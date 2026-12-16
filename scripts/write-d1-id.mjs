import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function insertDatabaseId(source, id) {
  if (!UUID.test(id)) throw new Error('database id must be a UUID');
  if (source.includes('"database_id"')) {
    return source.replace(/"database_id"\s*:\s*"[^"]*"/, `"database_id": "${id}"`);
  }
  const needle = '"database_name": "foundry"';
  if (!source.includes(needle)) throw new Error('could not find the foundry D1 binding');
  return source.replace(needle, `${needle},\n      "database_id": "${id}"`);
}

async function main() {
  const id = process.argv[2];
  const file = path.resolve(process.argv[3] ?? 'wrangler.jsonc');
  if (!id) {
    console.error('usage: node scripts/write-d1-id.mjs <database-uuid> [wrangler.jsonc]');
    process.exit(2);
  }
  const source = await readFile(file, 'utf8');
  await writeFile(file, insertDatabaseId(source, id));
  console.log(`recorded database_id in ${file}`);
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (invoked) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'failed');
    process.exit(1);
  });
}
