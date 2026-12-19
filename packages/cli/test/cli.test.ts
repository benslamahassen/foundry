import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiskWorkspace } from '../src/disk.js';
import { main, type CliIo } from '../src/main.js';

const exec = promisify(execFile);

function io(cwd: string): CliIo & { out: string; err: string } {
  const sink = { out: '', err: '' };
  return {
    cwd,
    env: {},
    stdout: (text) => {
      sink.out += text;
    },
    stderr: (text) => {
      sink.err += text;
    },
    get out() {
      return sink.out;
    },
    get err() {
      return sink.err;
    },
  };
}

describe('foundry cli', () => {
  it('prints help and rejects unknown commands', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-cli-'));
    const help = io(cwd);
    expect(await main(['help'], help)).toBe(0);
    expect(help.out).toContain('foundry run');
    expect(help.out).toContain('foundry pr');
    expect(help.out).toContain('foundry providers');
    const bad = io(cwd);
    expect(await main(['explode'], bad)).toBe(2);
    expect(bad.err).toContain('unknown command');
    await writeFile(
      path.join(cwd, 'spec.md'),
      '---\nprovider: openai\n---\n# Hi\n\n## Requirements\n\n- Say hello.\n',
    );
    const missingKey = io(cwd);
    expect(await main(['run', 'spec.md'], missingKey)).toBe(2);
    expect(missingKey.err).toContain('OPENAI_API_KEY');
    expect(missingKey.err).not.toContain('sk-');
  });

  it('prints the greeting plan without a provider key', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-plan-'));
    const spec = fileURLToPath(new URL('../../../examples/greeting/SPEC.md', import.meta.url));
    const stream = io(cwd);
    expect(await main(['plan', spec], stream)).toBe(0);
    expect(stream.out).toContain('greet-impl');
    expect(stream.out).toContain('greet-test');
  });

  it('dry-run skips command gates and still writes the patch', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-dry-'));
    const spec = fileURLToPath(new URL('../../../examples/greeting/SPEC.md', import.meta.url));
    const stream = io(cwd);
    expect(await main(['run', spec, '--dry-run', '--out', 'out'], stream)).toBe(0);
    expect(stream.out).toContain('skipped');
    const patch = await readFile(path.join(cwd, 'out', 'patch.diff'), 'utf8');
    expect(patch).toContain('src/greet.mjs');
    await expect(
      readFile(path.join(cwd, 'out', 'workspace', 'src', 'greet.mjs'), 'utf8'),
    ).rejects.toThrow();
  });

  it('runs the greeting demo and passes node --test', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-demo-'));
    const stream = io(cwd);
    const code = await main(['demo', '--out', 'out'], stream);
    expect(code).toBe(0);
    expect(stream.out).toContain('succeeded');
    const source = await readFile(path.join(cwd, 'out', 'workspace', 'src', 'greet.mjs'), 'utf8');
    expect(source).toContain('export function greet');
    const patch = await readFile(path.join(cwd, 'out', 'patch.diff'), 'utf8');
    expect(patch).toContain('src/greet.mjs');
    expect(stream.out).not.toMatch(/sk-|api[_-]?key/i);
  });

  it('refuses shell syntax in a command gate', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-shell-'));
    const stream = io(cwd);
    const code = await main(['demo', '--out', 'out', '--command', 'node --test; rm -rf /'], stream);
    expect(code).toBe(1);
    expect(`${stream.out}\n${stream.err}`).toContain('shell');
  });

  it('does not write through a symlink or a parent path', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-link-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'foundry-out-'));
    const root = path.join(cwd, 'workspace');
    await mkdir(root);
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    const workspace = new DiskWorkspace(root);
    await expect(workspace.write('link.txt', 'owned')).rejects.toThrow(/symlink/);
    await expect(readFile(path.join(outside, 'secret.txt'), 'utf8')).rejects.toThrow();
    await expect(workspace.write('../secret.txt', 'owned')).rejects.toThrow(/path/);
  });

  it('lists built-in providers without printing keys', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-providers-'));
    const stream = io(cwd);
    stream.env.GROQ_API_KEY = 'gsk_secretvalue';
    expect(await main(['providers'], stream)).toBe(0);
    expect(stream.out).toContain('mock');
    expect(stream.out).toContain('groq');
    expect(stream.out).toContain('ollama');
    expect(stream.out).not.toContain('gsk_secretvalue');
    expect(stream.out).toMatch(/groq\s+ready/);
  });

  it('loads a custom OpenAI-compatible provider from foundry.config.json', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-custom-'));
    await writeFile(
      path.join(cwd, 'foundry.config.json'),
      JSON.stringify({
        providers: {
          'my-gateway': {
            kind: 'openai',
            baseUrl: 'https://llm.example.com/v1',
            apiKeyEnv: 'MY_GATEWAY_KEY',
            model: 'custom-model',
          },
        },
      }),
    );
    const listed = io(cwd);
    expect(await main(['providers'], listed)).toBe(0);
    expect(listed.out).toContain('my-gateway');
    await writeFile(
      path.join(cwd, 'spec.md'),
      '---\nprovider: my-gateway\n---\n# Hi\n\n## Requirements\n\n- Say hello.\n',
    );
    const missing = io(cwd);
    expect(await main(['run', 'spec.md'], missing)).toBe(2);
    expect(missing.err).toContain('MY_GATEWAY_KEY');
  });

  it('commits a successful patch on a local branch', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'foundry-pr-'));
    await exec('git', ['init'], { cwd });
    await exec('git', ['config', 'user.name', 'Foundry Test'], { cwd });
    await exec('git', ['config', 'user.email', 'foundry@test'], { cwd });
    await writeFile(path.join(cwd, 'README.md'), 'base\n');
    await exec('git', ['add', 'README.md'], { cwd });
    await exec('git', ['commit', '-m', 'init'], { cwd });
    const demo = io(cwd);
    expect(await main(['demo', '--out', 'out'], demo)).toBe(0);
    const pr = io(cwd);
    expect(await main(['pr', '--out', 'out', '--local'], pr)).toBe(0);
    expect(pr.out).toContain('committed foundry/');
    const branch = (await exec('git', ['branch', '--show-current'], { cwd })).stdout.trim();
    expect(branch.startsWith('foundry/')).toBe(true);
    const greet = await readFile(path.join(cwd, 'src', 'greet.mjs'), 'utf8');
    expect(greet).toContain('export function greet');
  });
});
