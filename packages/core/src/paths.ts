import { FoundryError } from './errors.js';

const SEGMENT = /^[A-Za-z0-9._-]+$/;

export function assertSafeRelativePath(input: string): string {
  if (input.length === 0 || input.length > 180) {
    throw new FoundryError('path is empty or too long', 'bad_path');
  }
  if (input.includes('\0') || input.includes('\\') || input.includes(':')) {
    throw new FoundryError('path contains an illegal character', 'bad_path');
  }
  if (input.startsWith('/') || input.startsWith('./') || input.startsWith('../')) {
    throw new FoundryError('path must stay inside the workspace', 'bad_path');
  }
  const parts = input.split('/');
  if (
    parts.some((part) => part.length === 0 || part === '.' || part === '..' || !SEGMENT.test(part))
  ) {
    throw new FoundryError(`path "${input}" is not a safe relative file path`, 'bad_path');
  }
  return input;
}

export type ScopePattern = { kind: 'file'; path: string } | { kind: 'tree'; prefix: string };

export function parseScope(input: string): ScopePattern {
  const scope = input.trim();
  if (scope.endsWith('/**')) {
    const prefix = scope.slice(0, -3);
    const parts = prefix.split('/');
    if (
      prefix.length === 0 ||
      prefix.endsWith('/') ||
      parts.some(
        (part) => part.length === 0 || part === '.' || part === '..' || !SEGMENT.test(part),
      )
    ) {
      throw new FoundryError(`scope "${input}" is not a safe directory tree`, 'bad_scope');
    }
    return { kind: 'tree', prefix };
  }
  if (scope.includes('*')) {
    throw new FoundryError(
      `scope "${input}" is unsupported; use an exact file or a dir/** tree`,
      'bad_scope',
    );
  }
  return { kind: 'file', path: assertSafeRelativePath(scope) };
}

export function pathMatchesScope(file: string, scope: string): boolean {
  const pattern = parseScope(scope);
  if (pattern.kind === 'file') return file === pattern.path;
  return file === pattern.prefix || file.startsWith(`${pattern.prefix}/`);
}

export function scopesOverlap(left: string, right: string): boolean {
  const a = parseScope(left);
  const b = parseScope(right);
  if (a.kind === 'file' && b.kind === 'file') return a.path === b.path;
  if (a.kind === 'file' && b.kind === 'tree') return pathMatchesScope(a.path, right);
  if (a.kind === 'tree' && b.kind === 'file') return pathMatchesScope(b.path, left);
  return (
    a.kind === 'tree' &&
    b.kind === 'tree' &&
    (a.prefix === b.prefix ||
      a.prefix.startsWith(`${b.prefix}/`) ||
      b.prefix.startsWith(`${a.prefix}/`))
  );
}

export function scopeListsOverlap(left: readonly string[], right: readonly string[]): boolean {
  return left.some((a) => right.some((b) => scopesOverlap(a, b)));
}
