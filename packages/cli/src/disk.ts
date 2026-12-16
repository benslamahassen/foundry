import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeRelativePath,
  FoundryError,
  LIMITS,
  parseScope,
  pathMatchesScope,
  type Workspace,
} from '@foundry/core';

export class DiskWorkspace implements Workspace {
  constructor(private readonly root: string) {}

  async read(filePath: string): Promise<string | null> {
    const abs = this.resolve(filePath);
    try {
      const stat = await lstat(abs);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      return await readFile(abs, 'utf8');
    } catch (error) {
      if (isEnoent(error)) return null;
      throw error;
    }
  }

  async write(filePath: string, content: string): Promise<void> {
    const abs = this.resolve(filePath);
    await this.assertNoSymlink(path.dirname(abs));
    await mkdir(path.dirname(abs), { recursive: true });
    await this.assertNoSymlink(path.dirname(abs));
    const existing = await lstat(abs).catch((error: unknown) => {
      if (isEnoent(error)) return null;
      throw error;
    });
    if (existing?.isSymbolicLink())
      throw new FoundryError('refusing to write through a symlink', 'symlink');
    let handle;
    try {
      handle = await open(
        abs,
        constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
        0o644,
      );
    } catch (error) {
      if (isCode(error, 'ELOOP'))
        throw new FoundryError('refusing to write through a symlink', 'symlink');
      throw error;
    }
    try {
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
  }

  async remove(filePath: string): Promise<void> {
    const abs = this.resolve(filePath);
    const stat = await lstat(abs).catch((error: unknown) => {
      if (isEnoent(error)) return null;
      throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new FoundryError('refusing to delete a symlink', 'symlink');
    await rm(abs, { force: true });
  }

  async list(): Promise<string[]> {
    const files: string[] = [];
    await walk(this.root, this.root, 0, async (rel) => {
      files.push(rel);
    });
    return files.sort();
  }

  private resolve(filePath: string): string {
    const safe = assertSafeRelativePath(filePath);
    const abs = path.resolve(this.root, ...safe.split('/'));
    const relative = path.relative(this.root, abs);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new FoundryError('path escapes the workspace', 'path_escape');
    }
    return abs;
  }

  private async assertNoSymlink(abs: string): Promise<void> {
    const root = path.resolve(this.root);
    let current = path.resolve(abs);
    while (current === root || current.startsWith(`${root}${path.sep}`)) {
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink())
          throw new FoundryError('refusing to follow a symlink', 'symlink');
      } catch (error) {
        if (!isEnoent(error)) throw error;
      }
      if (current === root) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
}

export async function readBaseFiles(
  root: string,
  scopes: readonly string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const scope of scopes) {
    const pattern = parseScope(scope);
    if (pattern.kind === 'file') {
      const content = await readExact(root, pattern.path);
      if (content !== null) found.set(pattern.path, content);
      continue;
    }
    const start = path.join(root, ...pattern.prefix.split('/'));
    const startStat = await lstat(start).catch((error: unknown) => {
      if (isEnoent(error)) return null;
      throw error;
    });
    if (!startStat || startStat.isSymbolicLink() || !startStat.isDirectory()) continue;
    await walk(root, start, 0, async (rel, abs) => {
      if (found.size >= 40 || !pathMatchesScope(rel, scope)) return;
      const content = await readExact(root, rel, abs);
      if (content !== null) found.set(rel, content);
    });
  }
  return found;
}

async function readExact(
  root: string,
  rel: string,
  abs = path.resolve(root, ...rel.split('/')),
): Promise<string | null> {
  const relative = path.relative(root, abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  try {
    const stat = await lstat(abs);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > LIMITS.fileBytes) return null;
    return await readFile(abs, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

async function walk(
  root: string,
  dir: string,
  depth: number,
  visit: (rel: string, abs: string) => Promise<void>,
): Promise<void> {
  if (depth > 8) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dir, entry.name);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (entry.isDirectory()) await walk(root, abs, depth + 1, visit);
    else if (entry.isFile()) await visit(rel, abs);
  }
}

function isEnoent(error: unknown): boolean {
  return isCode(error, 'ENOENT');
}

function isCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}
