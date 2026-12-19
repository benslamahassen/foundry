import { FoundryError, assertProviderId } from '@foundry/core';

export interface CliArgs {
  command: 'run' | 'plan' | 'demo' | 'pr' | 'providers' | 'help';
  specPath?: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
  concurrency?: number;
  repairs?: number;
  commands: string[];
  out?: string;
  base?: string;
  json: boolean;
  dryRun: boolean;
  local: boolean;
  draft: boolean;
  force: boolean;
  title?: string;
  help: boolean;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    command: 'help',
    commands: [],
    json: false,
    dryRun: false,
    local: false,
    draft: false,
    force: false,
    help: false,
  };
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
    if (token === '--local') {
      args.local = true;
      continue;
    }
    if (token === '--draft') {
      args.draft = true;
      continue;
    }
    if (token === '--force') {
      args.force = true;
      continue;
    }
    if (
      token === '--provider' ||
      token === '--model' ||
      token === '--base-url' ||
      token === '--concurrency' ||
      token === '--repairs' ||
      token === '--command' ||
      token === '--out' ||
      token === '--base' ||
      token === '--title'
    ) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--'))
        throw new FoundryError(`${token} needs a value`, 'usage');
      index += 1;
      if (token === '--provider') args.provider = assertProviderId(value);
      else if (token === '--model') args.model = value;
      else if (token === '--base-url') args.baseUrl = value;
      else if (token === '--concurrency') {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
          throw new FoundryError('concurrency must be an integer from 1 to 8', 'usage');
        }
        args.concurrency = parsed;
      } else if (token === '--repairs') {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 4) {
          throw new FoundryError('repairs must be an integer from 0 to 4', 'usage');
        }
        args.repairs = parsed;
      } else if (token === '--command') args.commands.push(value);
      else if (token === '--out') args.out = value;
      else if (token === '--base') args.base = value;
      else args.title = value;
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
  if (
    command !== 'run' &&
    command !== 'plan' &&
    command !== 'demo' &&
    command !== 'pr' &&
    command !== 'providers' &&
    command !== 'help'
  ) {
    throw new FoundryError(`unknown command ${command}`, 'usage');
  }
  args.command = command;
  if (command === 'run' || command === 'plan') {
    const specPath = positionals[1];
    if (!specPath) throw new FoundryError(`${command} needs a spec file`, 'usage');
    if (positionals.length > 2) throw new FoundryError('too many arguments', 'usage');
    args.specPath = specPath;
  } else if (command === 'pr') {
    if (positionals[1]) args.out = positionals[1];
    if (positionals.length > 2) throw new FoundryError('too many arguments', 'usage');
  } else if (positionals.length > 1) {
    throw new FoundryError('too many arguments', 'usage');
  }
  return args;
}

export const HELP = `foundry — turn a markdown spec into a verified patch

Usage
  foundry run <spec.md> [--provider <id>] [--base <dir>] [--repairs <n>]
  foundry plan <spec.md>
  foundry demo
  foundry pr [--out <run-dir>] [--local] [--draft]
  foundry providers
  foundry help

Options
  --provider     built-in or foundry.config.json provider id (default mock)
  --model        model id for the selected provider
  --base-url     override the provider base URL
  --concurrency  ready tasks to run at once (1-8)
  --repairs      extra repair attempts after a failed task or gate (0-4)
  --command      verification command, repeatable; replaces spec commands
  --base         directory of existing files to seed into the workspace
  --out          directory for the workspace, patch, report, and run.json
  --dry-run      do not write the workspace or run commands
  --local        with pr, commit on a branch and do not push
  --draft        with pr, open the pull request as a draft
  --force        with pr, allow a failed run or a dirty worktree
  --title        pull request title
  --json         print the run as JSON
  -h, --help     show this help

The default provider is mock, a deterministic heuristic that needs no API key.
Live providers read their own key, or FOUNDRY_API_KEY. foundry providers lists them.
A failed command or review can schedule a repair. A review that rejects text the spec
still requires stops for a person instead of retrying.
Command gates run on your machine, unsandboxed, as a bare executable plus arguments.
`;
