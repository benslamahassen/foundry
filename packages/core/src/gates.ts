import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';
import { applyPatch, buildPatch } from './patch.js';
import { assertSafeRelativePath, pathMatchesScope } from './paths.js';
import { byteLength, normalizeNewlines } from './text.js';
import type { FileChange } from './workspace.js';

export function checkScope(
  tasks: readonly { scope: readonly string[] }[],
  base: ReadonlyMap<string, string>,
  finalFiles: ReadonlyMap<string, string>,
): { ok: boolean; detail: string } {
  const changed = changedPaths(base, finalFiles);
  if (changed.length === 0) return { ok: false, detail: 'no files changed' };
  const scopes = tasks.flatMap((task) => task.scope);
  const outside = changed.filter(
    (filePath) => !scopes.some((scope) => pathMatchesScope(filePath, scope)),
  );
  if (outside.length > 0)
    return { ok: false, detail: `paths outside scope: ${outside.join(', ')}` };
  return { ok: true, detail: `${changed.length} path(s) stayed inside task scopes` };
}

export function checkPatch(
  base: ReadonlyMap<string, string>,
  finalFiles: ReadonlyMap<string, string>,
  patch: string,
): { ok: boolean; detail: string } {
  const rebuilt = buildPatch(base, finalFiles);
  if (rebuilt !== patch) return { ok: false, detail: 'stored patch does not match the workspace' };
  let applied: Map<string, string>;
  try {
    applied = applyPatch(base, patch);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'patch did not apply';
    return { ok: false, detail: message };
  }
  const paths = new Set([...applied.keys(), ...finalFiles.keys()]);
  const mismatches: string[] = [];
  for (const filePath of paths) {
    if ((applied.get(filePath) ?? null) !== (finalFiles.get(filePath) ?? null))
      mismatches.push(filePath);
  }
  if (mismatches.length > 0)
    return { ok: false, detail: `patch did not round-trip: ${mismatches.join(', ')}` };
  return { ok: true, detail: 'patch applies cleanly onto the base tree' };
}

export function validateChanges(
  changes: readonly FileChange[],
  scope: readonly string[],
): FileChange[] {
  if (changes.length === 0 || changes.length > LIMITS.filesPerTask) {
    throw new FoundryError('task returned no file changes or too many', 'bad_changes');
  }
  const seen = new Set<string>();
  return changes.map((change) => {
    const path = assertSafeRelativePath(change.path);
    if (seen.has(path)) throw new FoundryError(`duplicate change for ${path}`, 'bad_changes');
    seen.add(path);
    if (!scope.some((item) => pathMatchesScope(path, item))) {
      throw new FoundryError(`${path} is outside the task scope`, 'scope_violation');
    }
    if (change.action === 'delete') {
      if (change.content !== undefined)
        throw new FoundryError(`${path} delete cannot include content`, 'bad_changes');
      return { path, action: 'delete' as const };
    }
    if (change.action !== 'write' || typeof change.content !== 'string') {
      throw new FoundryError(`${path} is missing content`, 'bad_changes');
    }
    if (change.content.includes('\0'))
      throw new FoundryError(`${path} contains a null byte`, 'bad_changes');
    const content = normalizeNewlines(change.content);
    if (byteLength(content) > LIMITS.fileBytes)
      throw new FoundryError(`${path} exceeds the file size limit`, 'bad_changes');
    return { path, action: 'write' as const, content };
  });
}

function changedPaths(
  base: ReadonlyMap<string, string>,
  finalFiles: ReadonlyMap<string, string>,
): string[] {
  const paths = new Set([...base.keys(), ...finalFiles.keys()]);
  return [...paths]
    .filter((filePath) => (base.get(filePath) ?? null) !== (finalFiles.get(filePath) ?? null))
    .sort();
}
