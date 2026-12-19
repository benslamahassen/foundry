import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createInitialState,
  executeRun,
  FoundryError,
  isFoundryError,
  LIMITS,
  MemoryWorkspace,
  MockProvider,
  parseSpec,
  planSpec,
  redact,
  resolveConfig,
  SAMPLE_SPEC,
  splitCommand,
  type CommandRunner,
  type Host,
  type RunState,
} from '@foundry/core';
import { HELP, parseArgs } from './args.js';
import { loadFileConfig } from './configfile.js';
import { DiskWorkspace, readBaseFiles } from './disk.js';
import { openPullRequest } from './pr.js';
import { listProviders, resolveCliProvider } from './providers.js';

export interface CliIo {
  cwd: string;
  env: Record<string, string | undefined>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  signal?: AbortSignal;
}

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.command === 'help' || args.help) {
      io.stdout(HELP);
      return 0;
    }
    if (args.command === 'demo') {
      return await runMarkdown(SAMPLE_SPEC, args, io, 'demo');
    }
    if (args.command === 'providers') return await printProviders(args, io);
    if (args.command === 'pr') return await runPr(args, io);
    const specPath = args.specPath;
    if (!specPath) throw new FoundryError('missing spec path', 'usage');
    const markdown = await readFile(path.resolve(io.cwd, specPath), 'utf8');
    if (markdown.length > LIMITS.cliSpecChars)
      throw new FoundryError('spec is too large', 'spec_too_large');
    if (args.command === 'plan') return await printPlan(markdown, args, io);
    return await runMarkdown(markdown, args, io, 'run');
  } catch (error) {
    io.stderr(`${redact(error instanceof Error ? error.message : 'foundry failed')}\n`);
    return isFoundryError(error) &&
      (error.code === 'usage' || error.code === 'missing_api_key' || error.code === 'bad_provider')
      ? 2
      : 1;
  }
}

async function printProviders(args: ReturnType<typeof parseArgs>, io: CliIo): Promise<number> {
  const file = await loadFileConfig(io.cwd);
  const rows = listProviders(file, io.env);
  if (args.json) {
    io.stdout(`${JSON.stringify({ providers: rows }, null, 2)}\n`);
    return 0;
  }
  for (const row of rows) {
    io.stdout(`${row.id.padEnd(12)} ${row.ready ? 'ready' : 'missing'}  ${row.detail}\n`);
  }
  return 0;
}

async function runPr(args: ReturnType<typeof parseArgs>, io: CliIo): Promise<number> {
  const outDir = path.resolve(io.cwd, args.out ?? '');
  if (!args.out) throw new FoundryError('pr needs --out <run-dir>', 'usage');
  return openPullRequest({
    cwd: io.cwd,
    outDir,
    ...(args.title ? { title: args.title } : {}),
    local: args.local || args.dryRun,
    draft: args.draft,
    force: args.force,
    stdout: io.stdout,
  });
}

async function printPlan(
  markdown: string,
  args: ReturnType<typeof parseArgs>,
  io: CliIo,
): Promise<number> {
  const spec = parseSpec(markdown);
  const file = await loadFileConfig(io.cwd);
  const provider =
    spec.tasks.length > 0
      ? new MockProvider()
      : resolveCliProvider({
          requested: args.provider,
          specProvider: spec.frontMatter.provider,
          file,
          env: io.env,
          model: args.model,
          baseUrl: args.baseUrl,
        }).provider;
  const tasks = await planSpec(spec, provider, io.signal);
  if (args.json) {
    io.stdout(`${JSON.stringify({ title: spec.title, tasks }, null, 2)}\n`);
    return 0;
  }
  io.stdout(`${spec.title}\n`);
  for (const task of tasks) {
    const deps = task.dependsOn.length > 0 ? ` <- ${task.dependsOn.join(', ')}` : '';
    io.stdout(`- ${task.id}: ${task.title}${deps}\n  ${task.scope.join(', ')}\n`);
  }
  return 0;
}

async function runMarkdown(
  markdown: string,
  args: ReturnType<typeof parseArgs>,
  io: CliIo,
  label: 'run' | 'demo',
): Promise<number> {
  const spec = parseSpec(markdown);
  const file = await loadFileConfig(io.cwd);
  const resolved = resolveCliProvider({
    requested: args.provider,
    specProvider: spec.frontMatter.provider,
    file,
    env: io.env,
    model: args.model,
    baseUrl: args.baseUrl,
    forceMock: label === 'demo',
  });
  const provider = resolved.provider;
  const commandOverrides = args.commands.length > 0 ? args.commands : undefined;
  const config = resolveConfig(spec, {
    mode: 'cli',
    ...(args.concurrency !== undefined ? { concurrency: args.concurrency } : {}),
    ...(commandOverrides ? { commandOverrides } : {}),
    ...(args.repairs !== undefined
      ? { maxRepairs: args.repairs }
      : file.repairs !== undefined
        ? { maxRepairs: file.repairs }
        : {}),
    dryRun: args.dryRun,
  });
  const id = crypto.randomUUID();
  const root = path.resolve(io.cwd, args.out ?? path.join('.foundry', 'runs', id));
  const workspaceDir = path.join(root, 'workspace');
  await mkdir(args.dryRun ? root : workspaceDir, { recursive: true });
  const workspace = args.dryRun ? new MemoryWorkspace() : new DiskWorkspace(workspaceDir);
  const now = new Date().toISOString();
  const state = createInitialState({
    id,
    now,
    spec,
    mode: 'cli',
    providerId: resolved.id,
    config,
  });
  let lastLine = '';
  const host: Host = {
    provider,
    workspace,
    commandRunner: args.dryRun ? null : createCommandRunner(),
    commandCwd: workspaceDir,
    now: () => new Date().toISOString(),
    ...(io.signal ? { signal: io.signal } : {}),
    ...(args.base && !args.dryRun
      ? {
          seedBase: (scopes: readonly string[]) =>
            readBaseFiles(path.resolve(io.cwd, args.base ?? '.'), scopes),
        }
      : {}),
    persist: async (next) => {
      if (args.json) return;
      const done = next.tasks.filter((task) => task.status === 'succeeded').length;
      const line = `${next.status}  ${done}/${next.tasks.length || '-'} tasks`;
      if (line === lastLine) return;
      lastLine = line;
      io.stderr(`${line}\n`);
    },
  };
  const final = await executeRun(state, host);
  await writeFile(path.join(root, 'patch.diff'), final.patch, 'utf8');
  await writeFile(path.join(root, 'report.md'), final.report, 'utf8');
  await writeFile(
    path.join(root, 'run.json'),
    `${JSON.stringify(
      {
        id: final.id,
        status: final.status,
        title: final.spec.title,
        provider: final.providerId,
        handoff: final.handoff ?? null,
        patch: 'patch.diff',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const summary = publicSummary(final, {
    workspace: args.dryRun ? null : path.relative(io.cwd, workspaceDir) || '.',
    patch: path.relative(io.cwd, path.join(root, 'patch.diff')) || 'patch.diff',
    report: path.relative(io.cwd, path.join(root, 'report.md')) || 'report.md',
  });
  if (args.json) io.stdout(`${JSON.stringify(summary, null, 2)}\n`);
  else io.stdout(formatSummary(summary));
  return final.status === 'succeeded' ? 0 : 1;
}

function createCommandRunner(): CommandRunner {
  return {
    run(command, cwd, signal) {
      const args = splitCommand(command);
      const file = args[0];
      const rest = args.slice(1);
      if (!file) return Promise.reject(new FoundryError('command is empty', 'bad_command'));
      return new Promise((resolve, reject) => {
        const child = spawn(file, rest, {
          cwd,
          shell: false,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const chunks: Buffer[] = [];
        let size = 0;
        const push = (chunk: Buffer): void => {
          if (size >= LIMITS.commandOutput) return;
          const slice = chunk.subarray(0, LIMITS.commandOutput - size);
          size += slice.length;
          chunks.push(slice);
        };
        child.stdout?.on('data', push);
        child.stderr?.on('data', push);
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, 120_000);
        const onAbort = (): void => {
          timedOut = true;
          child.kill('SIGKILL');
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        child.on('error', (error) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve({
            exitCode: code,
            output: redact(Buffer.concat(chunks).toString('utf8')),
            timedOut,
          });
        });
      });
    },
  };
}

function publicSummary(
  state: RunState,
  paths: { workspace: string | null; patch: string; report: string },
): Record<string, unknown> {
  return {
    id: state.id,
    status: state.status,
    title: state.spec.title,
    provider: state.providerId,
    error: state.error ?? null,
    tasks: state.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      error: task.error ?? null,
    })),
    gates: state.gates.map((gate) => ({
      name: gate.name,
      kind: gate.kind,
      status: gate.status,
      detail: gate.detail,
    })),
    workspace: paths.workspace,
    patch: paths.patch,
    report: paths.report,
    repairs: state.repairCount,
    handoff: state.handoff ?? null,
    out: paths.patch.replace(/\/patch\.diff$/, '') || '.',
  };
}

function formatSummary(summary: Record<string, unknown>): string {
  const tasks = Array.isArray(summary.tasks) ? summary.tasks : [];
  const gates = Array.isArray(summary.gates) ? summary.gates : [];
  const lines = [
    `${String(summary.title)}  ${String(summary.status)}`,
    `provider ${String(summary.provider)}`,
    `tasks ${tasks.filter((task) => isRecord(task) && task.status === 'succeeded').length}/${tasks.length}`,
  ];
  for (const gate of gates) {
    if (!isRecord(gate)) continue;
    lines.push(`gate ${String(gate.name)}  ${String(gate.status)}`);
    if (gate.status === 'failed' && gate.detail)
      lines.push(`  ${String(gate.detail).split('\n')[0]}`);
  }
  if (summary.error) lines.push(`error ${String(summary.error)}`);
  if (isRecord(summary.handoff) && summary.handoff.reason) {
    lines.push(`handoff ${String(summary.handoff.reason)}`);
  }
  if (summary.workspace) lines.push(`workspace ${String(summary.workspace)}`);
  lines.push(`patch ${String(summary.patch)}`, `report ${String(summary.report)}`);
  if (summary.status === 'succeeded' && summary.out) {
    lines.push(`next foundry pr --out ${String(summary.out)}`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}
