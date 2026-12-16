import { FoundryError } from './errors.js';

const EXECUTABLE = /^[A-Za-z0-9._+-]+$/;

export function splitCommand(input: string): string[] {
  if (/[\0\r\n]/.test(input))
    throw new FoundryError('command cannot contain newlines', 'bad_command');
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i] ?? '';
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    if (
      char === '\\' ||
      char === ';' ||
      char === '|' ||
      char === '&' ||
      char === '`' ||
      char === '$' ||
      char === '<' ||
      char === '>'
    ) {
      throw new FoundryError(
        'command contains shell syntax; Foundry runs executables without a shell',
        'bad_command',
      );
    }
    current += char;
  }
  if (quote) throw new FoundryError('command has an unclosed quote', 'bad_command');
  if (current.length > 0) args.push(current);
  if (args.length === 0) throw new FoundryError('command is empty', 'bad_command');
  if (args.length > 32) throw new FoundryError('command has too many arguments', 'bad_command');
  const file = args[0] ?? '';
  if (file.includes('/') || file.includes('..') || !EXECUTABLE.test(file)) {
    throw new FoundryError('command must be a bare executable name, not a path', 'bad_command');
  }
  return args;
}
