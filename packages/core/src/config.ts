import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';
import type { ParsedSpec } from './spec.js';

export type GateKind = 'scope' | 'patch' | 'review' | 'command';

export interface GateSpec {
  kind: GateKind;
  name: string;
  command?: string;
}

export interface ResolvedConfig {
  mode: 'cli' | 'hosted';
  concurrency: number;
  maxTasks: number;
  gates: GateSpec[];
  paceMs: number;
  dryRun: boolean;
  localCommands: string[];
  maxRepairs: number;
}

export function resolveConfig(
  spec: ParsedSpec,
  input: {
    mode: 'cli' | 'hosted';
    concurrency?: number;
    commandOverrides?: string[];
    dryRun?: boolean;
    paceMs?: number;
    maxRepairs?: number;
  },
): ResolvedConfig {
  const concurrency =
    input.concurrency ?? spec.frontMatter.concurrency ?? (input.mode === 'hosted' ? 2 : 3);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new FoundryError('concurrency must be an integer from 1 to 8', 'bad_config');
  }
  const commands = input.commandOverrides ?? spec.frontMatter.commands;
  if (commands.length > LIMITS.commands) throw new FoundryError('too many commands', 'bad_config');
  for (const command of commands) {
    if (command.length === 0 || command.length > LIMITS.commandChars || /[\0\r\n]/.test(command)) {
      throw new FoundryError('a command is empty, too long, or contains a newline', 'bad_config');
    }
  }
  const commandGates: GateSpec[] =
    input.mode === 'cli'
      ? commands.map((command) => ({ kind: 'command', name: command.slice(0, 80), command }))
      : [];
  const maxRepairs = input.maxRepairs ?? spec.frontMatter.repairs ?? LIMITS.defaultRepairs;
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > LIMITS.maxRepairs) {
    throw new FoundryError(
      `repairs must be an integer from 0 to ${LIMITS.maxRepairs}`,
      'bad_config',
    );
  }
  return {
    mode: input.mode,
    concurrency,
    maxTasks: input.mode === 'hosted' ? LIMITS.hostedTasks : LIMITS.cliTasks,
    gates: [
      { kind: 'scope', name: 'scope' },
      { kind: 'patch', name: 'patch' },
      ...commandGates,
      { kind: 'review', name: 'review' },
    ],
    paceMs: input.paceMs ?? 0,
    dryRun: input.dryRun ?? false,
    localCommands: input.mode === 'hosted' ? [...commands] : [],
    maxRepairs,
  };
}
