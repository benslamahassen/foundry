import { FoundryError } from './errors.js';
import { assertSafeRelativePath } from './paths.js';
import type { FileChange } from './workspace.js';

const RESERVED = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const SIGNATURE = /^export function ([A-Za-z_][A-Za-z0-9_]*)\(([^)]*)\): string$/;

export interface CodegenTask {
  id: string;
  title: string;
  acceptance: string;
  scope: readonly string[];
}

export function generateChanges(task: CodegenTask): FileChange[] {
  const lines = task.acceptance
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines[0] ?? '';
  if (first.startsWith('export function ')) return [writeImplementation(task, lines)];
  if (first.startsWith('test export ')) return [writeTest(task, lines)];
  return [writeFallback(task)];
}

function exactFile(task: CodegenTask): string {
  const scope = task.scope[0];
  if (!scope || task.scope.length !== 1 || scope.endsWith('/**')) {
    throw new FoundryError(
      `task ${task.id} needs one exact file scope for the mock provider`,
      'codegen',
    );
  }
  return assertSafeRelativePath(scope);
}

function writeImplementation(task: CodegenTask, lines: readonly string[]): FileChange {
  const path = exactFile(task);
  const signature = SIGNATURE.exec(lines[0] ?? '');
  if (!signature?.[1]) {
    throw new FoundryError(
      'mock acceptance must start with `export function name(param: string): string`',
      'codegen',
    );
  }
  const name = ident(signature[1]);
  const params = parseParams(signature[2] ?? '');
  let template: string | null = null;
  const throws: { param: string; message: string }[] = [];
  for (const line of lines.slice(1)) {
    const returned = /^return ("(?:[^"\\]|\\.)*")$/.exec(line);
    if (returned?.[1]) {
      if (template !== null) throw new FoundryError('only one return line is supported', 'codegen');
      template = parseJsonString(returned[1], 'return template');
      continue;
    }
    const thrown =
      /^throw Error\(("(?:[^"\\]|\\.)*")\) when ([A-Za-z_][A-Za-z0-9_]*) is empty$/.exec(line);
    if (thrown?.[1] && thrown[2]) {
      const message = parseJsonString(thrown[1], 'throw message');
      if (message.length === 0 || message.length > 200)
        throw new FoundryError('throw message is invalid', 'codegen');
      throws.push({ param: ident(thrown[2]), message });
      continue;
    }
    throw new FoundryError(`unsupported acceptance line: ${line}`, 'codegen');
  }
  if (template === null) throw new FoundryError('acceptance needs a return line', 'codegen');
  const paramNames = new Set(params);
  for (const item of throws) {
    if (!paramNames.has(item.param))
      throw new FoundryError(`throw refers to unknown param ${item.param}`, 'codegen');
  }
  assertTemplate(template, paramNames);
  const checks = params.map(
    (param) =>
      `  if (typeof ${param} !== "string") throw new TypeError(${JSON.stringify(`${param} must be a string`)});`,
  );
  const empties = throws.map(
    (item) =>
      `  if (${item.param}.trim() === "") throw new Error(${JSON.stringify(item.message)});`,
  );
  const content = [
    `export function ${name}(${params.join(', ')}) {`,
    ...checks,
    ...empties,
    `  return ${emitReturn(template, params)};`,
    '}',
    '',
  ].join('\n');
  return { path, action: 'write', content };
}

function writeTest(task: CodegenTask, lines: readonly string[]): FileChange {
  const path = exactFile(task);
  if (!path.endsWith('.test.mjs'))
    throw new FoundryError('mock tests must target a .test.mjs file', 'codegen');
  const header = /^test export ([A-Za-z_][A-Za-z0-9_]*) from (\.\.?\/[A-Za-z0-9._/-]+)$/.exec(
    lines[0] ?? '',
  );
  if (!header?.[1] || !header[2]) {
    throw new FoundryError(
      'test acceptance must start with `test export name from ../module.mjs`',
      'codegen',
    );
  }
  const exportName = ident(header[1]);
  const specifier = header[2];
  resolveInside(path, specifier);
  const cases: string[] = [];
  for (const line of lines.slice(1)) {
    const matched = /^case ([A-Za-z_][A-Za-z0-9_]*)\((\[[\s\S]*\])\) is ([\s\S]+)$/.exec(line);
    const thrown = /^case ([A-Za-z_][A-Za-z0-9_]*)\((\[[\s\S]*\])\) throws$/.exec(line);
    if (matched?.[1] && matched[2] && matched[3]) {
      if (ident(matched[1]) !== exportName)
        throw new FoundryError('case function does not match the export', 'codegen');
      const args = parseArgs(matched[2]);
      const expected = JSON.parse(matched[3]) as unknown;
      if (typeof expected !== 'string')
        throw new FoundryError('expected value must be a JSON string', 'codegen');
      const call = `${exportName}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;
      cases.push(
        `test(${JSON.stringify(line)}, () => {\n  assert.deepEqual(${call}, ${JSON.stringify(expected)});\n});`,
      );
      continue;
    }
    if (thrown?.[1] && thrown[2]) {
      if (ident(thrown[1]) !== exportName)
        throw new FoundryError('case function does not match the export', 'codegen');
      const args = parseArgs(thrown[2]);
      const call = `${exportName}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;
      cases.push(`test(${JSON.stringify(line)}, () => {\n  assert.throws(() => ${call});\n});`);
      continue;
    }
    throw new FoundryError(`unsupported test line: ${line}`, 'codegen');
  }
  if (cases.length === 0) throw new FoundryError('test acceptance needs a case', 'codegen');
  const content = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    `import { ${exportName} } from ${JSON.stringify(specifier)};`,
    '',
    ...cases,
    '',
  ].join('\n');
  return { path, action: 'write', content };
}

function writeFallback(task: CodegenTask): FileChange {
  const path = exactFile(task);
  const content = `export const task = ${JSON.stringify({ id: task.id, title: task.title, acceptance: task.acceptance }, null, 2)};\n`;
  return { path, action: 'write', content };
}

function ident(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value) || RESERVED.has(value)) {
    throw new FoundryError(`identifier "${value}" is not allowed`, 'codegen');
  }
  return value;
}

function parseParams(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) throw new FoundryError('function needs at least one string parameter', 'codegen');
  const names = trimmed.split(',').map((part) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*): string$/.exec(part.trim());
    if (!match?.[1])
      throw new FoundryError(`parameter "${part.trim()}" must be typed as string`, 'codegen');
    return ident(match[1]);
  });
  if (new Set(names).size !== names.length)
    throw new FoundryError('duplicate parameters', 'codegen');
  if (names.length > 8) throw new FoundryError('too many parameters', 'codegen');
  return names;
}

function parseJsonString(literal: string, label: string): string {
  try {
    const value = JSON.parse(literal) as unknown;
    if (typeof value !== 'string') throw new Error('not a string');
    return value;
  } catch {
    throw new FoundryError(`${label} must be a JSON string`, 'codegen');
  }
}

function assertTemplate(template: string, params: ReadonlySet<string>): void {
  if (template.length > 500) throw new FoundryError('return template is too long', 'codegen');
  if (/[`$\\]/.test(template)) {
    throw new FoundryError(
      'return template cannot contain backticks, $, or backslashes',
      'codegen',
    );
  }
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
  let cursor = 0;
  for (const match of template.matchAll(pattern)) {
    const name = match[1];
    const index = match.index ?? 0;
    if (!name || !params.has(name))
      throw new FoundryError(`template placeholder {${name ?? ''}} is not a parameter`, 'codegen');
    const between = template.slice(cursor, index);
    if (between.includes('{') || between.includes('}'))
      throw new FoundryError('template braces are unbalanced', 'codegen');
    cursor = index + match[0].length;
  }
  const rest = template.slice(cursor);
  if (rest.includes('{') || rest.includes('}'))
    throw new FoundryError('template braces are unbalanced', 'codegen');
}

function emitReturn(template: string, params: readonly string[]): string {
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
  const parts: string[] = [];
  let cursor = 0;
  for (const match of template.matchAll(pattern)) {
    const name = match[1];
    const index = match.index ?? 0;
    if (!name || !params.includes(name))
      throw new FoundryError('template placeholder is not a parameter', 'codegen');
    parts.push(JSON.stringify(template.slice(cursor, index)));
    parts.push(name);
    cursor = index + match[0].length;
  }
  parts.push(JSON.stringify(template.slice(cursor)));
  const filtered = parts.filter((part) => part !== '""');
  if (filtered.length === 0) return '""';
  return filtered.join(' + ');
}

function parseArgs(json: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(json) as unknown;
  } catch {
    throw new FoundryError('case arguments must be a JSON array', 'codegen');
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    throw new FoundryError('case arguments must be a non-empty JSON array', 'codegen');
  }
  for (const item of value) {
    if (typeof item !== 'string')
      throw new FoundryError('mock DSL cases take string arguments', 'codegen');
  }
  return value as string[];
}

export function resolveInside(fromFile: string, specifier: string): string {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    throw new FoundryError('test import must be a relative path', 'codegen');
  }
  const stack = fromFile.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0)
        throw new FoundryError('test import escapes the workspace', 'codegen');
      stack.pop();
      continue;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(part))
      throw new FoundryError('test import has an illegal segment', 'codegen');
    stack.push(part);
  }
  if (stack.length === 0) throw new FoundryError('test import escapes the workspace', 'codegen');
  return assertSafeRelativePath(stack.join('/'));
}
