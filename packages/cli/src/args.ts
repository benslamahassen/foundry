import { FoundryError } from '@foundry/core';

export interface CliArgs {
  command: 'run' | 'plan' | 'demo' | 'help';
  specPath?: string;
  provider?: 'mock' | 'openai' | 'anthropic';
  model?: string;
  baseUrl?: string;
  concurrency?: number;
  commands: string[];
  out?: string;
  base?: string;
  json: boolean;
  dryRun: boolean;
  help: boolean;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { command: 'help', commands: [], json: false, dryRun: false, help: false };
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--json') {
      args.json = true;
      continue;
    }
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (
      token === '--provider' ||
      token === '--model' ||
      token === '--base-url' ||
      token === '--concurrency' ||
      token === '--command' ||
      token === '--out' ||
      token === '--base'
    ) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--'))
        throw new FoundryError(`${token} needs a value`, 'usage');
      index += 1;
      if (token === '--provider') {
        if (value !== 'mock' && value !== 'openai' && value !== 'anthropic') {
          throw new FoundryError('provider must be mock, openai, or anthropic', 'usage');
        }
        args.provider = value;
      } else if (token === '--model') args.model = value;
      else if (token === '--base-url') args.baseUrl = value;
      else if (token === '--concurrency') {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
          throw new FoundryError('concurrency must be an integer from 1 to 8', 'usage');
        }
        args.concurrency = parsed;
      } else if (token === '--command') args.commands.push(value);
      else if (token === '--out') args.out = value;
      else args.base = value;
      continue;
    }
    if (token.startsWith('--')) throw new FoundryError(`unknown flag ${token}`, 'usage');
    positionals.push(token);
  }
  const command = positionals[0];
  if (!command || args.help) {
    args.command = 'help';
    args.help = true;
    return args;
  }
  if (command !== 'run' && command !== 'plan' && command !== 'demo' && command !== 'help') {
    throw new FoundryError(`unknown command ${command}`, 'usage');
  }
  args.command = command;
  if (command === 'run' || command === 'plan') {
    const specPath = positionals[1];
    if (!specPath) throw new FoundryError(`${command} needs a spec file`, 'usage');
    if (positionals.length > 2) throw new FoundryError('too many arguments', 'usage');
    args.specPath = specPath;
  } else if (positionals.length > 1) {
    throw new FoundryError('too many arguments', 'usage');
  }
  return args;
}

export const HELP = `foundry — turn a markdown spec into a verified patch

Usage
  foundry run <spec.md> [--provider mock|openai|anthropic] [--command <cmd>]
  foundry plan <spec.md>
  foundry demo
  foundry help

Options
  --provider     mock (default), openai, or anthropic
  --model        model id for the live provider
  --base-url     OpenAI-compatible base URL (https, or http://localhost)
  --concurrency  ready tasks to run at once (1-8)
  --command      verification command, repeatable; replaces spec commands
  --base         directory of existing files to seed into the workspace
  --out          directory for the workspace, patch, and report
  --dry-run      do not write the workspace or run commands
  --json         print the run as JSON
  -h, --help     show this help

The default provider is mock, a deterministic heuristic that needs no API key.
Live providers read OPENAI_API_KEY or ANTHROPIC_API_KEY from the environment.
Command gates run on your machine, unsandboxed, as a bare executable plus arguments.
`;
