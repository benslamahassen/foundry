import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeSpecText(markdown) {
  return markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function planPurge(rows, fixtureSpec) {
  const fixtures = (Array.isArray(fixtureSpec) ? fixtureSpec : [fixtureSpec]).map((spec) =>
    normalizeSpecText(spec),
  );
  const keep = [];
  const drop = [];
  for (const row of rows) {
    if (!UUID.test(row.id)) throw new Error(`refusing to touch a non-uuid id`);
    let raw = '';
    try {
      const state = JSON.parse(row.state_json);
      raw = typeof state?.spec?.raw === 'string' ? state.spec.raw : '';
    } catch {
      raw = '';
    }
    if (raw && fixtures.includes(normalizeSpecText(raw))) keep.push(row.id);
    else drop.push(row.id);
  }
  return { keep, drop };
}

export function purgeStatements(plan) {
  const lines = [];
  for (const id of plan.keep) lines.push(`UPDATE runs SET fixture = 1 WHERE id = '${id}';`);
  for (const id of plan.drop) lines.push(`DELETE FROM runs WHERE id = '${id}';`);
  return `${lines.join('\n')}\n`;
}

export function parsePurgeArgs(argv) {
  const remote = !argv.includes('--local');
  const yes = argv.includes('--yes');
  const dryRun = argv.includes('--dry-run') || !yes;
  return { remote, dryRun };
}

function wrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'wrangler', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `wrangler exited ${code}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export function rowsFromWranglerJson(stdout) {
  const start = stdout.search(/[[{]/);
  if (start < 0) throw new Error('wrangler did not return JSON');
  const parsed = JSON.parse(stdout.slice(start));
  const sets = Array.isArray(parsed) ? parsed : [parsed];
  const rows = [];
  for (const set of sets) {
    const list = Array.isArray(set?.results) ? set.results : [];
    for (const row of list) {
      if (row && typeof row.id === 'string' && typeof row.state_json === 'string') {
        rows.push({ id: row.id, state_json: row.state_json });
      }
    }
  }
  return rows;
}

async function main() {
  const args = parsePurgeArgs(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const fixtureSpec = await Promise.all([
    readFile(path.join(root, 'examples', 'greeting', 'SPEC.md'), 'utf8'),
    readFile(path.join(root, 'examples', 'rejected', 'SPEC.md'), 'utf8'),
  ]);
  const location = args.remote ? '--remote' : '--local';
  const selected = await wrangler([
    'd1',
    'execute',
    'foundry',
    location,
    '--json',
    '--command',
    'SELECT id, state_json FROM runs',
  ]);
  const rows = rowsFromWranglerJson(selected.stdout);
  const plan = planPurge(rows, fixtureSpec);
  console.log(`fixture rows to keep: ${plan.keep.length}`);
  console.log(`non-fixture rows to delete: ${plan.drop.length}`);
  if (args.dryRun) {
    console.log('dry run. Pass --yes to apply this plan to D1 `foundry`.');
    return;
  }
  const sql = purgeStatements(plan);
  const { writeFile, mkdir } = await import('node:fs/promises');
  await mkdir(path.join(root, '.wrangler'), { recursive: true });
  const idFile = path.join(root, '.wrangler', 'purge-ids.json');
  await writeFile(idFile, JSON.stringify({ ids: plan.drop }));
  console.log(`wrote ${idFile} for Durable Object erasure after deploy`);
  if (sql.trim().length === 0) {
    console.log('nothing to change');
    return;
  }
  const statementFile = path.join(root, '.wrangler', 'purge-non-fixture.sql');
  await writeFile(statementFile, sql);
  await wrangler(['d1', 'execute', 'foundry', location, '--file', statementFile, '--yes']);
  console.log(
    'applied. Non-fixture Durable Objects are erased after you deploy, by the hourly retention job or POST /api/admin/purge.',
  );
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (invoked) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'purge failed');
    process.exit(1);
  });
}
