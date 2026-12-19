import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { FoundryError, assertSafeRelativePath } from '@foundry/core';

export interface RunRecord {
  id: string;
  status: string;
  title: string;
  patch: string;
}

export async function openPullRequest(input: {
  cwd: string;
  outDir: string;
  title?: string;
  local: boolean;
  draft: boolean;
  force: boolean;
  stdout: (text: string) => void;
}): Promise<number> {
  const record = await readRunRecord(input.outDir);
  if (record.status !== 'succeeded' && !input.force) {
    throw new FoundryError(
      'refusing to open a pull request for a run that did not succeed',
      'usage',
    );
  }
  const patch = await readFile(path.join(input.outDir, 'patch.diff'), 'utf8');
  if (!patch.trim()) throw new FoundryError('patch.diff is empty', 'usage');
  assertPatchPaths(patch);
  await git(input.cwd, ['rev-parse', '--is-inside-work-tree']);
  const dirty = dirtyOutsideRun(
    await git(input.cwd, ['status', '--porcelain']),
    input.cwd,
    input.outDir,
  );
  if (dirty && !input.force) {
    throw new FoundryError('worktree is dirty; commit or stash first, or pass --force', 'usage');
  }
  const branch = `foundry/${record.id.slice(0, 8)}`;
  const title = input.title?.trim() || record.title || 'Foundry patch';
  if (input.local) {
    input.stdout(`would open ${branch}: ${title}\n`);
  }
  await git(input.cwd, ['checkout', '-b', branch]);
  await gitApply(input.cwd, path.join(input.outDir, 'patch.diff'));
  await git(input.cwd, ['add', '-A']);
  await git(input.cwd, [
    '-c',
    'user.name=Foundry',
    '-c',
    'user.email=foundry@local',
    'commit',
    '-m',
    title,
  ]);
  if (input.local) {
    input.stdout(`committed ${branch}\n`);
    return 0;
  }
  const remote = (await git(input.cwd, ['remote'])).trim();
  if (!remote.split('\n').includes('origin')) {
    input.stdout(`committed ${branch}; no origin remote, so no pull request was opened\n`);
    return 0;
  }
  await git(input.cwd, ['push', '-u', 'origin', 'HEAD']);
  const ghArgs = ['pr', 'create', '--title', title, '--body', prBody(record)];
  if (input.draft) ghArgs.push('--draft');
  const created = await run('gh', ghArgs, input.cwd);
  input.stdout(created.stdout || `opened pull request for ${branch}\n`);
  return 0;
}

async function readRunRecord(outDir: string): Promise<RunRecord> {
  try {
    const raw = JSON.parse(await readFile(path.join(outDir, 'run.json'), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') throw new Error('bad record');
    const body = raw as Record<string, unknown>;
    if (typeof body.id !== 'string' || typeof body.status !== 'string') {
      throw new FoundryError('run.json is missing id or status', 'usage');
    }
    return {
      id: body.id,
      status: body.status,
      title: typeof body.title === 'string' ? body.title : 'Foundry patch',
      patch: typeof body.patch === 'string' ? body.patch : 'patch.diff',
    };
  } catch (error) {
    if (error instanceof FoundryError) throw error;
    throw new FoundryError('run.json is missing; pass --out for a finished run', 'usage');
  }
}

export function dirtyOutsideRun(porcelain: string, cwd: string, outDir: string): boolean {
  const ignored = [path.resolve(outDir), path.resolve(cwd, '.foundry')];
  for (const line of porcelain.split('\n')) {
    const filePath = line.slice(3).trim();
    if (!filePath) continue;
    const abs = path.resolve(cwd, filePath);
    if (ignored.some((root) => abs === root || abs.startsWith(`${root}${path.sep}`))) continue;
    return true;
  }
  return false;
}

export function assertPatchPaths(patch: string): void {
  for (const line of patch.split('\n')) {
    const match = /^(?:---|\+\+\+) (?:[ab]\/)?(.+)$/.exec(line);
    const filePath = match?.[1];
    if (!filePath || filePath === '/dev/null') continue;
    assertSafeRelativePath(filePath);
  }
}

function prBody(record: RunRecord): string {
  return [
    `Foundry run \`${record.id}\` produced this patch.`,
    '',
    'Review the diff and the spec before merging.',
  ].join('\n');
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await run('git', args, cwd);
  return result.stdout;
}

async function gitApply(cwd: string, patchFile: string): Promise<void> {
  await run('git', ['apply', '--whitespace=nowarn', patchFile], cwd);
}

function run(
  file: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      reject(
        new FoundryError(
          file === 'gh' ? 'gh is not available to open the pull request' : error.message,
          'usage',
        ),
      );
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new FoundryError((stderr || stdout || `${file} exited ${code}`).trim(), 'usage'));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
