import { assertSafeRelativePath } from './paths.js';

export type FileAction = 'write' | 'delete';

export interface FileChange {
  path: string;
  action: FileAction;
  content?: string;
}

export interface Workspace {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  list(): Promise<string[]>;
}

export class MemoryWorkspace implements Workspace {
  private readonly files = new Map<string, string>();

  async read(path: string): Promise<string | null> {
    assertSafeRelativePath(path);
    return this.files.get(path) ?? null;
  }

  async write(path: string, content: string): Promise<void> {
    assertSafeRelativePath(path);
    this.files.set(path, content);
  }

  async remove(path: string): Promise<void> {
    assertSafeRelativePath(path);
    this.files.delete(path);
  }

  async list(): Promise<string[]> {
    return [...this.files.keys()].sort();
  }
}

export async function snapshotWorkspace(workspace: Workspace): Promise<Map<string, string>> {
  const snap = new Map<string, string>();
  for (const path of await workspace.list()) {
    const content = await workspace.read(path);
    if (content !== null) snap.set(path, content);
  }
  return snap;
}
