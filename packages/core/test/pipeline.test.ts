import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateChanges } from '../src/codegen.js';
import { resolveConfig } from '../src/config.js';
import { REJECTED_SPEC, SAMPLE_SPEC } from '../src/demo.js';
import {
  createInitialState,
  executeRun,
  type Host,
  type LlmRequest,
  type LlmResponse,
  type RunState,
} from '../src/index.js';
import { FoundryError } from '../src/errors.js';
import { layoutTasks } from '../src/layout.js';
import { applyPatch, buildPatch } from '../src/patch.js';
import { assertSafeRelativePath, scopesOverlap } from '../src/paths.js';
import { heuristicPlan } from '../src/plan.js';
import {
  AnthropicProvider,
  MockProvider,
  OpenAiCompatibleProvider,
  assertProviderBaseUrl,
} from '../src/providers.js';
import { takeToken } from '../src/ratelimit.js';
import { parseSpec } from '../src/spec.js';
import { payloadMessages, readPayload, redact } from '../src/text.js';
import { MemoryWorkspace } from '../src/workspace.js';
import { splitCommand } from '../src/command.js';

const exec = promisify(execFile);
const exampleSpec = fileURLToPath(new URL('../../../examples/greeting/SPEC.md', import.meta.url));

function clock(): () => string {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
}

function baseHost(overrides: Partial<Host> = {}): Host {
  return {
    provider: new MockProvider(),
    workspace: new MemoryWorkspace(),
    commandRunner: null,
    now: clock(),
    ...overrides,
  };
}

describe('spec and schedule', () => {
  it('parses the greeting spec that ships in examples/', async () => {
    const text = await readFile(exampleSpec, 'utf8');
    expect(text).toBe(SAMPLE_SPEC);
    const rejected = await readFile(
      fileURLToPath(new URL('../../../examples/rejected/SPEC.md', import.meta.url)),
      'utf8',
    );
    expect(rejected).toBe(REJECTED_SPEC);
    const spec = parseSpec(text);
    expect(spec.title).toBe('Greeting module');
    expect(spec.tasks.map((task) => task.id)).toEqual(['greet-impl', 'greet-test']);
    expect(spec.tasks[1]?.dependsOn).toEqual(['greet-impl']);
    expect(spec.frontMatter.commands).toEqual(['node --test']);
  });

  it('rejects cycles, overlap, traversal, and unknown front matter', () => {
    expect(() =>
      parseSpec(`# Loop

## Tasks

### a: First
- depends: b
- scope: src/a.mjs
- acceptance: one

### b: Second
- depends: a
- scope: src/b.mjs
- acceptance: two
`),
    ).toThrow(/cycle/);

    expect(() =>
      parseSpec(`# Overlap

## Tasks

### a: First
- depends:
- scope: src/**
- acceptance: one

### b: Second
- depends:
- scope: src/b.mjs
- acceptance: two
`),
    ).toThrow(/overlap/);

    expect(() => assertSafeRelativePath('../etc/passwd')).toThrow(FoundryError);
    expect(() => assertSafeRelativePath('src//evil.mjs')).toThrow(FoundryError);
    expect(scopesOverlap('src/**', 'test/**')).toBe(false);
    expect(scopesOverlap('src/**', 'src/sub/**')).toBe(true);
    expect(() => parseSpec('---\nnope: 1\n---\n\n# Hi\n')).toThrow(/unknown front matter/);
  });

  it('lays a diamond out in dependency order', () => {
    const layout = layoutTasks([
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['a'] },
      { id: 'd', dependsOn: ['b', 'c'] },
    ]);
    const layer = new Map(layout.nodes.map((node) => [node.id, node.layer]));
    expect(layer.get('a')).toBe(0);
    expect(layer.get('b')).toBe(1);
    expect(layer.get('c')).toBe(1);
    expect(layer.get('d')).toBe(2);
    expect(layout.edges).toHaveLength(4);
  });
});

describe('codegen safety', () => {
  it('emits a greet module whose tests pass under node', async () => {
    const spec = parseSpec(SAMPLE_SPEC);
    const impl = generateChanges(spec.tasks[0]!);
    const test = generateChanges(spec.tasks[1]!);
    expect(impl[0]?.content).toContain('return "Hello, " + name;');
    expect(impl[0]?.content).not.toContain('${');
    const dir = await mkdtemp(path.join(tmpdir(), 'foundry-greet-'));
    for (const change of [...impl, ...test]) {
      if (change.action !== 'write' || !change.content) continue;
      const abs = path.join(dir, change.path);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, change.content);
    }
    const { stdout, stderr } = await exec('node', ['--test'], { cwd: dir });
    expect(`${stdout}\n${stderr}`).toContain('pass');
  });

  it('keeps a breakout attempt inside a string literal', async () => {
    const [change] = generateChanges({
      id: 'evil',
      title: 'Evil',
      scope: ['src/evil.mjs'],
      acceptance: [
        'export function greet(name: string): string',
        String.raw`return "Hello, {name}\"); process.exit(1);//"`,
      ].join('\n'),
    });
    expect(change?.content).toContain(' + name + ');
    const dir = await mkdtemp(path.join(tmpdir(), 'foundry-escape-'));
    const file = path.join(dir, 'evil.mjs');
    await writeFile(file, change?.content ?? '');
    const imported = (await import(pathToFileURL(file).href)) as {
      greet: (name: string) => string;
    };
    expect(imported.greet('Ada')).toContain('process.exit');
    expect(imported.greet('Ada').startsWith('Hello, Ada')).toBe(true);
  });

  it('rejects templates that could escape the generated expression', () => {
    expect(() =>
      generateChanges({
        id: 'bad',
        title: 'Bad',
        scope: ['src/bad.mjs'],
        acceptance: 'export function greet(name: string): string\nreturn "Hello ${name}"',
      }),
    ).toThrow(/template/);
    expect(() =>
      generateChanges({
        id: 'out',
        title: 'Out',
        scope: ['test/out.test.mjs'],
        acceptance: 'test export greet from ../../etc/passwd\ncase greet(["Ada"]) is "Hello, Ada"',
      }),
    ).toThrow(/escapes/);
  });
});

describe('patch round trip', () => {
  it('applies creates, edits, and deletes', () => {
    const base = new Map<string, string>([
      ['src/keep.mjs', 'const a = 1;\nconst b = 2;\nconst c = 3;\n'],
      ['src/gone.mjs', 'export const gone = true;\n'],
    ]);
    const finalFiles = new Map<string, string>([
      ['src/keep.mjs', 'const a = 1;\nconst b = 4;\nconst c = 3;\n'],
      ['src/new.mjs', 'export const created = true;\n'],
    ]);
    const patch = buildPatch(base, finalFiles);
    expect(patch).toContain('+++ b/src/new.mjs');
    expect(patch).toContain('--- a/src/gone.mjs');
    expect(applyPatch(base, patch)).toEqual(finalFiles);
  });

  it('round-trips random line edits', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const before = linesFrom(seed, 12);
      const after = linesFrom(seed + 99, 12).map((line, index) =>
        index % 3 === 0 ? `changed-${seed}-${index}` : line,
      );
      const base = new Map([['src/file.mjs', `${before.join('\n')}\n`]]);
      const finalFiles = new Map([['src/file.mjs', `${after.join('\n')}\n`]]);
      const patch = buildPatch(base, finalFiles);
      expect(applyPatch(base, patch)).toEqual(finalFiles);
    }
  });
});

describe('providers', () => {
  it('is deterministic and refuses private endpoints', async () => {
    const provider = new MockProvider();
    const messages = payloadMessages('foundry.plan.v1', {
      title: 'Widget',
      context: '',
      requirements: ['Add a widget', 'Document the widget'],
    });
    const first = await provider.complete({ messages, responseFormat: 'json' });
    const second = await provider.complete({ messages, responseFormat: 'json' });
    expect(second.content).toBe(first.content);
    expect(
      heuristicPlan({ title: 'Widget', context: '', requirements: ['Add a widget'] })[0]?.scope,
    ).toEqual(['src/add-a-widget.mjs']);
    expect(
      assertProviderBaseUrl('https://api.openai.com/v1', { allowLoopback: false }).hostname,
    ).toBe('api.openai.com');
    expect(() =>
      assertProviderBaseUrl('http://169.254.169.254/latest', { allowLoopback: true }),
    ).toThrow(/blocked|non-public/);
    expect(() =>
      assertProviderBaseUrl('http://127.0.0.1:11434/v1', { allowLoopback: false }),
    ).toThrow(/loopback|non-public|https/);
    expect(
      assertProviderBaseUrl('http://localhost:11434/v1', { allowLoopback: true }).hostname,
    ).toBe('localhost');
  });

  it('posts OpenAI-compatible and Anthropic requests without echoing the key', async () => {
    const seen: { url?: string; authorization?: string; apiKey?: string; body?: unknown }[] = [];
    const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
      const headers = new Headers(init.headers);
      seen.push({
        url,
        authorization: headers.get('authorization') ?? undefined,
        apiKey: headers.get('x-api-key') ?? undefined,
        body: JSON.parse(String(init.body)),
      });
      if (url.includes('anthropic')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":true}' }] }), {
          status: 200,
        });
      }
      return new Response('unauthorized sk-supersecretvalue', { status: 401 });
    };
    const openai = new OpenAiCompatibleProvider({
      apiKey: 'sk-supersecretvalue',
      model: 'test-model',
      baseUrl: 'https://example.test/v1',
      fetchImpl,
    });
    await expect(
      openai.complete({ messages: [{ role: 'user', content: 'hi' }], responseFormat: 'json' }),
    ).rejects.toThrow(/sk-\*\*\*/);
    expect(seen[0]?.url).toBe('https://example.test/v1/chat/completions');
    expect(seen[0]?.authorization).toBe('Bearer sk-supersecretvalue');
    expect(JSON.stringify(seen[0]?.body)).not.toContain('sk-supersecretvalue');

    const anthropic = new AnthropicProvider({
      apiKey: 'sk-ant-secretvalue',
      model: 'test-sonnet',
      fetchImpl,
    });
    const response = await anthropic.complete({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
    });
    expect(response.content).toBe('{"ok":true}');
    expect(seen[1]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen[1]?.apiKey).toBe('sk-ant-secretvalue');
    const body = seen[1]?.body as { system?: string; messages?: unknown };
    expect(body.system).toBe('sys');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });
});

describe('engine', () => {
  it('runs the greeting demo on the mock provider without executing shell commands', async () => {
    const spec = parseSpec(SAMPLE_SPEC);
    const config = resolveConfig(spec, { mode: 'hosted' });
    expect(config.gates.map((gate) => gate.kind)).toEqual(['scope', 'patch', 'review']);
    expect(config.localCommands).toEqual(['node --test']);
    const workspace = new MemoryWorkspace();
    const commands: string[] = [];
    const final = await executeRun(
      createInitialState({
        id: 'run-greeting',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'hosted',
        providerId: 'mock',
        config,
      }),
      baseHost({
        workspace,
        commandRunner: {
          async run(command) {
            commands.push(command);
            throw new Error('hosted must not run commands');
          },
        },
      }),
    );
    expect(final.status).toBe('succeeded');
    expect(commands).toEqual([]);
    expect(final.report).toContain('Local commands');
    expect(final.report).toContain('node --test');
    expect(final.patch).toContain('src/greet.mjs');
    expect(final.gates.map((gate) => gate.status)).toEqual(['passed', 'passed', 'passed']);
    expect(await workspace.read('src/greet.mjs')).toContain('Hello, ');
    const order = final.tasks.map((task) => task.id);
    expect(order).toEqual(['greet-impl', 'greet-test']);
    expect(final.tasks.every((task) => task.status === 'succeeded')).toBe(true);
  });

  it('runs ready tasks together and blocks dependents of a failure', async () => {
    const spec = parseSpec(`# Parallel

## Tasks

### left: Left
- depends:
- scope: src/left.mjs
- acceptance: left file

### right: Right
- depends:
- scope: src/right.mjs
- acceptance: right file

### after-left: After
- depends: left
- scope: src/after.mjs
- acceptance: after file
`);
    let active = 0;
    let max = 0;
    const provider = {
      id: 'scripted',
      async complete(request: LlmRequest): Promise<LlmResponse> {
        const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
        if (system.includes('foundry.review')) {
          return json({ verdict: 'approve', summary: 'ok', comments: [] });
        }
        const payload = readPayload(request.messages) as { task: { id: string; scope: string[] } };
        active += 1;
        max = Math.max(max, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        if (payload.task.id === 'left') throw new FoundryError('left exploded', 'task_failed');
        const file = payload.task.scope[0] ?? 'src/missing.mjs';
        return json({
          summary: payload.task.id,
          changes: [
            {
              path: file,
              action: 'write',
              content: `export const id = ${JSON.stringify(payload.task.id)};\n`,
            },
          ],
        });
      },
    };
    const final = await executeRun(
      createInitialState({
        id: 'run-parallel',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'cli',
        providerId: 'scripted',
        config: resolveConfig(spec, { mode: 'cli', concurrency: 2 }),
      }),
      baseHost({ provider }),
    );
    expect(max).toBe(2);
    expect(final.status).toBe('failed');
    expect(final.tasks.find((task) => task.id === 'left')?.status).toBe('failed');
    expect(final.tasks.find((task) => task.id === 'right')?.status).toBe('succeeded');
    expect(final.tasks.find((task) => task.id === 'after-left')?.status).toBe('blocked');
    expect(final.gates).toEqual([]);
    expect(final.patch).toContain('src/right.mjs');
  });

  it('fails a command gate and still keeps the patch', async () => {
    const spec = parseSpec(SAMPLE_SPEC);
    const final = await executeRun(
      createInitialState({
        id: 'run-cmd',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'cli',
        providerId: 'mock',
        config: resolveConfig(spec, { mode: 'cli' }),
      }),
      baseHost({
        commandCwd: '/tmp/foundry-does-not-matter',
        commandRunner: {
          async run() {
            return { exitCode: 1, output: 'assertion failed', timedOut: false };
          },
        },
      }),
    );
    expect(final.status).toBe('failed');
    expect(final.error).toContain('node --test');
    expect(final.patch).toContain('greet');
    expect(final.gates.some((gate) => gate.kind === 'command' && gate.status === 'failed')).toBe(
      true,
    );
    expect(final.repairCount).toBe(2);
    expect(final.tasks.some((task) => task.id === 'repair-1')).toBe(true);
  });

  it('stops for a person when review rejects text the spec requires', async () => {
    const spec = parseSpec(REJECTED_SPEC);
    const final = await executeRun(
      createInitialState({
        id: 'run-rejected',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'hosted',
        providerId: 'mock',
        config: resolveConfig(spec, { mode: 'hosted' }),
      }),
      baseHost(),
    );
    expect(final.status).toBe('failed');
    expect(final.repairCount).toBe(0);
    expect(final.tasks.map((task) => task.id)).toEqual(['mark-impl']);
    expect(final.patch).toContain('FIXME(foundry)');
    expect(final.handoff?.stop).toBe('human_review');
    expect(final.handoff?.reason).toContain('FIXME(foundry)');
  });

  it('repairs a review failure and then succeeds', async () => {
    const spec = parseSpec(`---
repairs: 2
---
# One

## Tasks

### only: Only
- depends:
- scope: src/only.mjs
- acceptance: export const task
`);
    let reviews = 0;
    const provider = {
      id: 'repairing',
      async complete(request: LlmRequest): Promise<LlmResponse> {
        const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
        if (system.includes('foundry.review')) {
          reviews += 1;
          return json({
            verdict: reviews === 1 ? 'request_changes' : 'approve',
            summary: reviews === 1 ? 'needs a second pass' : 'ok',
            comments: [],
          });
        }
        const payload = readPayload(request.messages) as { task: { scope: string[] } };
        return json({
          summary: 'wrote it',
          changes: [
            {
              path: payload.task.scope[0],
              action: 'write',
              content: `export const task = ${reviews + 1};\n`,
            },
          ],
        });
      },
    };
    const final = await executeRun(
      createInitialState({
        id: 'run-repair',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'hosted',
        providerId: 'repairing',
        config: resolveConfig(spec, { mode: 'hosted' }),
      }),
      baseHost({ provider }),
    );
    expect(final.status).toBe('succeeded');
    expect(final.repairCount).toBe(1);
    expect(final.tasks.map((task) => task.id)).toEqual(['only', 'repair-1']);
    expect(reviews).toBe(2);
  });

  it('resumes a task that was left running', async () => {
    const spec = parseSpec(SAMPLE_SPEC);
    const config = resolveConfig(spec, { mode: 'hosted' });
    const started = createInitialState({
      id: 'run-resume',
      now: '2026-01-01T00:00:00.000Z',
      spec,
      mode: 'hosted',
      providerId: 'mock',
      config,
    });
    const partial: RunState = {
      ...started,
      status: 'running',
      tasks: spec.tasks.map((task, index) => ({
        ...task,
        status: index === 0 ? 'running' : 'pending',
        startedAt: index === 0 ? started.createdAt : undefined,
      })),
    };
    const final = await executeRun(partial, baseHost());
    expect(final.status).toBe('succeeded');
    expect(final.tasks.every((task) => task.status === 'succeeded')).toBe(true);
  });

  it('asks for changes when review rejects the patch', async () => {
    const spec = parseSpec(`---
repairs: 0
---
# One

## Tasks

### only: Only
- depends:
- scope: src/only.mjs
- acceptance: export const task
`);
    const provider = {
      id: 'reviewer',
      async complete(request: LlmRequest): Promise<LlmResponse> {
        const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
        if (system.includes('foundry.review')) {
          return json({ verdict: 'request_changes', summary: 'missing behavior', comments: [] });
        }
        const payload = readPayload(request.messages) as { task: { scope: string[] } };
        return json({
          summary: 'wrote it',
          changes: [
            { path: payload.task.scope[0], action: 'write', content: 'export const task = 1;\n' },
          ],
        });
      },
    };
    const final = await executeRun(
      createInitialState({
        id: 'run-review',
        now: '2026-01-01T00:00:00.000Z',
        spec,
        mode: 'hosted',
        providerId: 'reviewer',
        config: resolveConfig(spec, { mode: 'hosted' }),
      }),
      baseHost({ provider }),
    );
    expect(final.status).toBe('failed');
    expect(final.gates.at(-1)?.status).toBe('failed');
  });
});

describe('limits', () => {
  it('redacts secrets and enforces the token bucket', () => {
    expect(
      redact('Authorization: Bearer sk-live-abcdef123456 and sk-ant-abcdef123456'),
    ).not.toContain('abcdef');
    expect(splitCommand('node --test')).toEqual(['node', '--test']);
    expect(splitCommand('node --test "a b"')).toEqual(['node', '--test', 'a b']);
    expect(() => splitCommand('node --test; rm -rf /')).toThrow(/shell/);
    expect(() => splitCommand('./evil.sh')).toThrow(/bare executable/);
    const first = takeToken(null, 1_000, 2, 50);
    const second = takeToken(first.bucket, 1_010, 2, 50);
    const third = takeToken(second.bucket, 1_020, 2, 50);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterMs).toBe(30);
    expect(takeToken(third.bucket, 1_060, 2, 50).allowed).toBe(true);
  });
});

function linesFrom(seed: number, count: number): string[] {
  const lines: string[] = [];
  let value = seed;
  for (let index = 0; index < count; index += 1) {
    value = (value * 17 + index) % 97;
    lines.push(`line-${value}`);
  }
  return lines;
}

function json(value: unknown): LlmResponse {
  return { content: JSON.stringify(value), model: 'script', provider: 'script' };
}
