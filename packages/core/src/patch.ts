import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';
import { assertSafeRelativePath } from './paths.js';

type Edit = { op: 'eq' | 'del' | 'add'; text: string };

export function splitLines(content: string): string[] {
  if (content.length === 0) return [];
  const parts = content.split('\n');
  if (content.endsWith('\n')) parts.pop();
  return parts;
}

export function joinLines(lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return `${lines.join('\n')}\n`;
}

export function diffLines(before: readonly string[], after: readonly string[]): Edit[] {
  const n = before.length;
  const m = after.length;
  if (n > LIMITS.diffLines || m > LIMITS.diffLines) {
    throw new FoundryError('file is too large to diff', 'diff_too_large');
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const row = dp[i];
      const below = dp[i + 1];
      if (!row || !below) continue;
      if (before[i] === after[j]) row[j] = (below[j + 1] ?? 0) + 1;
      else row[j] = Math.max(below[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const edits: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const left = before[i];
    const right = after[j];
    if (left === right) {
      edits.push({ op: 'eq', text: left ?? '' });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      edits.push({ op: 'del', text: left ?? '' });
      i += 1;
    } else {
      edits.push({ op: 'add', text: right ?? '' });
      j += 1;
    }
  }
  while (i < n) {
    edits.push({ op: 'del', text: before[i] ?? '' });
    i += 1;
  }
  while (j < m) {
    edits.push({ op: 'add', text: after[j] ?? '' });
    j += 1;
  }
  return edits;
}

export function unifiedDiff(filePath: string, before: string | null, after: string | null): string {
  if (before === after) return '';
  const safe = filePath === '/dev/null' ? filePath : assertSafeRelativePath(filePath);
  const oldLines = splitLines(before ?? '');
  const newLines = splitLines(after ?? '');
  const edits = diffLines(oldLines, newLines);
  const hunks = buildHunks(edits);
  if (hunks.length === 0) return '';
  const oldHeader = before === null ? '/dev/null' : `a/${safe}`;
  const newHeader = after === null ? '/dev/null' : `b/${safe}`;
  const body = hunks
    .map((hunk) => {
      const header = `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`;
      const lines = hunk.lines.map((line) => `${line.kind}${line.text}`);
      return [header, ...lines].join('\n');
    })
    .join('\n');
  return `--- ${oldHeader}\n+++ ${newHeader}\n${body}\n`;
}

interface HunkLine {
  kind: ' ' | '+' | '-';
  text: string;
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: HunkLine[];
}

function buildHunks(edits: readonly Edit[]): Hunk[] {
  const context = 3;
  const positioned: (Edit & { oldLine: number; newLine: number })[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const edit of edits) {
    positioned.push({ ...edit, oldLine, newLine });
    if (edit.op !== 'add') oldLine += 1;
    if (edit.op !== 'del') newLine += 1;
  }

  const hunks: Hunk[] = [];
  let index = 0;
  while (index < positioned.length) {
    if (positioned[index]?.op === 'eq') {
      index += 1;
      continue;
    }
    let start = index;
    let pre = 0;
    while (pre < context && start > 0 && positioned[start - 1]?.op === 'eq') {
      start -= 1;
      pre += 1;
    }
    let end = index;
    while (end < positioned.length) {
      if (positioned[end]?.op !== 'eq') {
        end += 1;
        continue;
      }
      let look = end;
      let equals = 0;
      while (look < positioned.length && positioned[look]?.op === 'eq') {
        equals += 1;
        look += 1;
      }
      if (look >= positioned.length || equals > context * 2) {
        end += Math.min(context, equals);
        break;
      }
      end = look;
    }
    const slice = positioned.slice(start, end);
    const first = slice[0];
    if (!first) break;
    const oldCount = slice.filter((edit) => edit.op !== 'add').length;
    const newCount = slice.filter((edit) => edit.op !== 'del').length;
    const firstOld = slice.find((edit) => edit.op !== 'add');
    const firstNew = slice.find((edit) => edit.op !== 'del');
    hunks.push({
      oldStart: oldCount === 0 ? 0 : (firstOld?.oldLine ?? first.oldLine),
      oldCount,
      newStart: newCount === 0 ? 0 : (firstNew?.newLine ?? first.newLine),
      newCount,
      lines: slice.map((edit) => ({
        kind: edit.op === 'eq' ? ' ' : edit.op === 'del' ? '-' : '+',
        text: edit.text,
      })),
    });
    index = end;
  }
  return hunks;
}

export function buildPatch(
  base: ReadonlyMap<string, string>,
  finalFiles: ReadonlyMap<string, string>,
): string {
  const paths = [...new Set([...base.keys(), ...finalFiles.keys()])].sort();
  let patch = '';
  for (const filePath of paths) {
    const before = base.has(filePath) ? (base.get(filePath) ?? '') : null;
    const after = finalFiles.has(filePath) ? (finalFiles.get(filePath) ?? '') : null;
    if (before === after) continue;
    patch += unifiedDiff(filePath, before, after);
  }
  return patch;
}

interface FileDiff {
  path: string;
  kind: 'add' | 'delete' | 'modify';
  hunks: Hunk[];
}

export function applyPatch(base: ReadonlyMap<string, string>, patch: string): Map<string, string> {
  const next = new Map(base);
  if (patch.trim().length === 0) return next;
  let files: FileDiff[];
  try {
    files = parseUnified(patch);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid patch';
    throw new FoundryError(message, 'bad_patch');
  }
  for (const file of files) {
    const current = next.get(file.path) ?? null;
    if (file.kind === 'add' && current !== null) {
      throw new FoundryError(`patch creates ${file.path}, which already exists`, 'bad_patch');
    }
    if (file.kind !== 'add' && current === null) {
      throw new FoundryError(`patch edits missing file ${file.path}`, 'bad_patch');
    }
    if (file.kind === 'delete') {
      const removed = applyHunks(splitLines(current ?? ''), file.hunks);
      if (removed.length !== 0)
        throw new FoundryError(`delete of ${file.path} left lines behind`, 'bad_patch');
      next.delete(file.path);
      continue;
    }
    const applied = applyHunks(splitLines(current ?? ''), file.hunks);
    next.set(file.path, joinLines(applied));
  }
  return next;
}

function applyHunks(original: readonly string[], hunks: readonly Hunk[]): string[] {
  const lines = [...original];
  let delta = 0;
  for (const hunk of hunks) {
    const start = (hunk.oldStart === 0 ? 0 : hunk.oldStart - 1) + delta;
    const expected = hunk.lines.filter((line) => line.kind !== '+');
    for (let i = 0; i < expected.length; i += 1) {
      if ((lines[start + i] ?? '') !== (expected[i]?.text ?? '')) {
        throw new FoundryError('patch hunk does not match the base file', 'bad_patch');
      }
    }
    const replacement = hunk.lines.filter((line) => line.kind !== '-').map((line) => line.text);
    lines.splice(start, expected.length, ...replacement);
    delta += replacement.length - expected.length;
  }
  return lines;
}

function parseUnified(patch: string): FileDiff[] {
  const lines = patch.split('\n');
  if (patch.endsWith('\n')) lines.pop();
  const files: FileDiff[] = [];
  let index = 0;
  while (index < lines.length) {
    const oldHeader = lines[index] ?? '';
    const newHeader = lines[index + 1] ?? '';
    if (!oldHeader.startsWith('--- ') || !newHeader.startsWith('+++ ')) {
      throw new FoundryError('patch is missing file headers', 'bad_patch');
    }
    const oldPath = headerPath(oldHeader.slice(4));
    const newPath = headerPath(newHeader.slice(4));
    const kind = oldPath === null ? 'add' : newPath === null ? 'delete' : 'modify';
    const path = newPath ?? oldPath;
    if (!path) throw new FoundryError('patch file path is missing', 'bad_patch');
    assertSafeRelativePath(path);
    index += 2;
    const hunks: Hunk[] = [];
    while (index < lines.length && (lines[index] ?? '').startsWith('@@')) {
      const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/.exec(lines[index] ?? '');
      if (!header?.[1] || !header[2] || !header[3] || !header[4]) {
        throw new FoundryError('patch hunk header is invalid', 'bad_patch');
      }
      const oldCount = Number(header[2]);
      const newCount = Number(header[4]);
      index += 1;
      const hunkLines: HunkLine[] = [];
      let oldSeen = 0;
      let newSeen = 0;
      while (oldSeen < oldCount || newSeen < newCount) {
        const line = lines[index] ?? '';
        const kindChar = line[0];
        if (kindChar !== ' ' && kindChar !== '+' && kindChar !== '-') {
          throw new FoundryError('patch hunk line is invalid', 'bad_patch');
        }
        const text = line.slice(1);
        hunkLines.push({ kind: kindChar, text });
        if (kindChar !== '+') oldSeen += 1;
        if (kindChar !== '-') newSeen += 1;
        index += 1;
      }
      hunks.push({
        oldStart: Number(header[1]),
        oldCount,
        newStart: Number(header[3]),
        newCount,
        lines: hunkLines,
      });
    }
    files.push({ path, kind, hunks });
  }
  return files;
}

function headerPath(value: string): string | null {
  if (value === '/dev/null') return null;
  if (value.startsWith('a/') || value.startsWith('b/')) return value.slice(2);
  throw new FoundryError('patch path prefix is invalid', 'bad_patch');
}
