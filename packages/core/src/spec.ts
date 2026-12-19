import { assertProviderId } from './catalog.js';
import { assertSchedulable } from './dag.js';
import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';
import { parseScope } from './paths.js';
import { cleanTitle } from './text.js';

const TASK_ID = /^[a-z][a-z0-9-]{0,48}$/;

export interface FrontMatter {
  title?: string;
  concurrency?: number;
  provider?: string;
  repairs?: number;
  commands: string[];
}

export interface TaskDraft {
  id: string;
  title: string;
  dependsOn: string[];
  scope: string[];
  acceptance: string;
}

export interface ParsedSpec {
  title: string;
  context: string;
  requirements: string[];
  tasks: TaskDraft[];
  frontMatter: FrontMatter;
  raw: string;
}

export function parseSpec(markdown: string): ParsedSpec {
  if (typeof markdown !== 'string') throw new FoundryError('spec must be text', 'bad_spec');
  if (markdown.includes('\0')) throw new FoundryError('spec contains a null byte', 'bad_spec');
  const raw = markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  if (raw.trim().length === 0) throw new FoundryError('spec is empty', 'bad_spec');
  if (raw.length > LIMITS.cliSpecChars)
    throw new FoundryError('spec is too large', 'spec_too_large');

  let body = raw;
  let frontMatter: FrontMatter = { commands: [] };
  if (body.startsWith('---\n')) {
    const end = body.indexOf('\n---\n', 4);
    if (end === -1) throw new FoundryError('front matter is not closed', 'bad_spec');
    frontMatter = parseFrontMatter(body.slice(4, end));
    body = body.slice(end + 5);
  }

  const lines = body.split('\n');
  let h1 = '';
  let section = '';
  const contextLines: string[] = [];
  const requirements: string[] = [];
  const tasks: TaskDraft[] = [];
  let current: { id: string; title: string; lines: string[] } | null = null;

  const flush = (): void => {
    if (!current) return;
    tasks.push(parseTask(current.id, current.title, current.lines));
    current = null;
  };

  for (const line of lines) {
    if (line.startsWith('# ')) {
      if (!h1) h1 = line.slice(2).trim();
      continue;
    }
    if (line.startsWith('## ')) {
      flush();
      section = line.slice(3).trim().toLowerCase();
      continue;
    }
    if (section === 'tasks' && line.startsWith('### ')) {
      flush();
      const header = line.slice(4).trim();
      const split = header.indexOf(':');
      if (split <= 0) throw new FoundryError(`task heading needs an id: ${header}`, 'bad_spec');
      const id = header.slice(0, split).trim();
      const title = header.slice(split + 1).trim();
      if (!TASK_ID.test(id))
        throw new FoundryError(`task id "${id}" must be a short lowercase slug`, 'bad_spec');
      if (title.length === 0 || title.length > 160)
        throw new FoundryError(`task ${id} has an invalid title`, 'bad_spec');
      current = { id, title, lines: [] };
      continue;
    }
    if (section === 'tasks') {
      if (!current) {
        if (line.trim().length === 0) continue;
        throw new FoundryError(`tasks section has text outside a task: ${line}`, 'bad_spec');
      }
      current.lines.push(line);
      continue;
    }
    if (section === 'context') {
      contextLines.push(line);
      continue;
    }
    if (section === 'requirements') {
      const bullet = /^- (.+)$/.exec(line);
      const text = bullet?.[1]?.trim();
      if (text) {
        if (text.length > 500) throw new FoundryError('a requirement is too long', 'bad_spec');
        requirements.push(text);
      }
    }
  }
  flush();

  if (requirements.length > 20) throw new FoundryError('too many requirements', 'bad_spec');
  if (tasks.length > LIMITS.cliTasks) throw new FoundryError('too many tasks', 'too_many_tasks');
  if (tasks.length > 0) assertSchedulable(tasks);

  const context = contextLines.join('\n').trim().slice(0, 8_000);
  const title = cleanTitle(frontMatter.title ?? (h1 || 'Untitled spec'));
  return { title, context, requirements, tasks, frontMatter, raw };
}

function parseFrontMatter(block: string): FrontMatter {
  const result: FrontMatter = { commands: [] };
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    if (line.startsWith(' ') || line.startsWith('\t')) {
      throw new FoundryError('front matter entry is indented unexpectedly', 'bad_spec');
    }
    const match = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (!match?.[1]) throw new FoundryError('cannot read a front matter line', 'bad_spec');
    const key = match[1];
    const value = match[2] ?? '';
    if (key === 'title') {
      if (!value.trim()) throw new FoundryError('title is empty', 'bad_spec');
      result.title = value.trim();
    } else if (key === 'concurrency') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
        throw new FoundryError('concurrency must be an integer from 1 to 8', 'bad_spec');
      }
      result.concurrency = parsed;
    } else if (key === 'provider') {
      try {
        result.provider = assertProviderId(value.trim());
      } catch {
        throw new FoundryError('provider must be a short lowercase slug', 'bad_spec');
      }
    } else if (key === 'repairs') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > LIMITS.maxRepairs) {
        throw new FoundryError(
          `repairs must be an integer from 0 to ${LIMITS.maxRepairs}`,
          'bad_spec',
        );
      }
      result.repairs = parsed;
    } else if (key === 'commands') {
      if (value.trim() !== '') throw new FoundryError('commands must be a list', 'bad_spec');
      const commands: string[] = [];
      while (i + 1 < lines.length && (lines[i + 1] ?? '').startsWith('  - ')) {
        i += 1;
        const command = (lines[i] ?? '').slice(4).trim();
        if (
          command.length === 0 ||
          command.length > LIMITS.commandChars ||
          /[\r\n\0]/.test(command)
        ) {
          throw new FoundryError('a command is empty or too long', 'bad_spec');
        }
        commands.push(command);
      }
      if (commands.length === 0) throw new FoundryError('commands list is empty', 'bad_spec');
      if (commands.length > LIMITS.commands)
        throw new FoundryError('too many commands', 'bad_spec');
      result.commands = commands;
    } else {
      throw new FoundryError(`unknown front matter key "${key}"`, 'bad_spec');
    }
  }
  return result;
}

function parseTask(id: string, title: string, lines: string[]): TaskDraft {
  let dependsOn: string[] | undefined;
  let scope: string[] | undefined;
  let acceptance: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const field = /^- (depends|scope|acceptance):\s*(.*)$/.exec(line);
    if (!field?.[1]) throw new FoundryError(`task ${id} has an unsupported line`, 'bad_spec');
    const name = field[1];
    const value = field[2] ?? '';
    if (name === 'acceptance' && value.trim() === '|') {
      const block: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1] ?? '';
        if (next.startsWith('  ')) {
          block.push(next.slice(2));
          i += 1;
          continue;
        }
        if (next.trim() === '') {
          block.push('');
          i += 1;
          continue;
        }
        break;
      }
      acceptance = block.join('\n').trim();
      continue;
    }
    if (name === 'depends') dependsOn = parseIdList(value);
    else if (name === 'scope') scope = parseScopeList(value);
    else acceptance = value.trim();
  }
  if (!scope || scope.length === 0) throw new FoundryError(`task ${id} needs a scope`, 'bad_spec');
  if (scope.length > 8) throw new FoundryError(`task ${id} has too many scopes`, 'bad_spec');
  if (!acceptance) throw new FoundryError(`task ${id} needs an acceptance`, 'bad_spec');
  if (acceptance.length > LIMITS.acceptanceChars)
    throw new FoundryError(`task ${id} acceptance is too long`, 'bad_spec');
  for (const item of scope) parseScope(item);
  return { id, title, dependsOn: dependsOn ?? [], scope, acceptance };
}

function parseIdList(value: string): string[] {
  const trimmed = value.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!trimmed) return [];
  const ids = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!TASK_ID.test(id))
      throw new FoundryError(`dependency "${id}" is not a task id`, 'bad_spec');
  }
  return ids;
}

function parseScopeList(value: string): string[] {
  const items = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (items.length === 0) throw new FoundryError('scope is empty', 'bad_spec');
  return items;
}

export function assertTaskId(id: string): void {
  if (!TASK_ID.test(id))
    throw new FoundryError(`task id "${id}" must be a short lowercase slug`, 'bad_plan');
}
