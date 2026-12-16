import { FoundryError } from './errors.js';
import { scopeListsOverlap } from './paths.js';
import type { TaskDraft } from './spec.js';

export function assertDag(tasks: readonly { id: string; dependsOn: readonly string[] }[]): void {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) throw new FoundryError(`duplicate task id ${task.id}`, 'bad_plan');
    ids.add(task.id);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (!ids.has(dep))
        throw new FoundryError(`task ${task.id} depends on unknown task ${dep}`, 'bad_plan');
      if (dep === task.id) throw new FoundryError(`task ${task.id} depends on itself`, 'bad_plan');
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new FoundryError('task graph has a cycle', 'cycle');
    visiting.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  };
  for (const task of tasks) visit(task.id);
}

export function dependsTransitively(
  taskId: string,
  dependency: string,
  tasks: readonly { id: string; dependsOn: readonly string[] }[],
): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (dep === dependency || walk(dep)) return true;
    }
    return false;
  };
  return walk(taskId);
}

export function assertSchedulable(tasks: readonly TaskDraft[]): void {
  assertDag(tasks);
  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      const a = tasks[i];
      const b = tasks[j];
      if (!a || !b || !scopeListsOverlap(a.scope, b.scope)) continue;
      const ordered =
        dependsTransitively(a.id, b.id, tasks) || dependsTransitively(b.id, a.id, tasks);
      if (!ordered) {
        throw new FoundryError(
          `tasks ${a.id} and ${b.id} overlap in scope without a dependency to order them`,
          'scope_overlap',
        );
      }
    }
  }
}

export function readyTaskIds(
  tasks: readonly { id: string; status: string; dependsOn: readonly string[] }[],
): string[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return tasks
    .filter(
      (task) =>
        task.status === 'pending' &&
        task.dependsOn.every((dep) => byId.get(dep)?.status === 'succeeded'),
    )
    .map((task) => task.id);
}
