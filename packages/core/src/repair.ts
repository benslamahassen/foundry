import type { GateResult, RunState, TaskState } from './engine.js';
import { LIMITS } from './limits.js';
import type { TaskDraft } from './spec.js';

const CITATION = /[A-Za-z][A-Za-z0-9_-]*(?:\([A-Za-z0-9_.-]+\))?/g;

export function repairConflict(state: RunState, gate: GateResult): string | null {
  if (gate.kind !== 'review' || gate.status !== 'failed') return null;
  const cited = new Set(gate.detail.match(CITATION) ?? []);
  for (const task of state.tasks) {
    if (task.id.startsWith('repair-')) continue;
    for (const token of cited) {
      if (token.length >= 8 && task.acceptance.includes(token)) {
        return `review rejected ${token}, which the spec still requires`;
      }
    }
  }
  return null;
}

export function repairScopes(tasks: readonly TaskState[]): string[] {
  const scopes: string[] = [];
  for (const task of tasks) {
    if (task.id.startsWith('repair-')) continue;
    for (const scope of task.scope) {
      if (!scopes.includes(scope)) scopes.push(scope);
    }
  }
  return scopes;
}

export function nextRepairId(tasks: readonly TaskState[]): string {
  const used = tasks.filter((task) => task.id.startsWith('repair-')).length + 1;
  return `repair-${used}`;
}

export function draftRepairTask(
  state: RunState,
  gate: GateResult,
): { ok: true; task: TaskDraft } | { ok: false; reason: string } {
  const scope = repairScopes(state.tasks);
  if (scope.length === 0) return { ok: false, reason: 'repair has no scope' };
  if (scope.length > 8) return { ok: false, reason: 'repair scope is wider than 8 entries' };
  if (state.tasks.length >= state.config.maxTasks) {
    return { ok: false, reason: `plan already has ${state.tasks.length} tasks` };
  }
  const id = nextRepairId(state.tasks);
  const originals = state.tasks
    .filter((task) => !task.id.startsWith('repair-'))
    .map((task) => `- ${task.id}: ${task.acceptance}`)
    .join('\n');
  const acceptance = [
    'Repair the workspace so the failed gate passes.',
    `Failed gate: ${gate.name}`,
    `Gate detail: ${gate.detail.slice(0, 1_500)}`,
    'Keep every requirement in the original spec. Do not remove behavior the spec asks for.',
    'Original tasks:',
    originals,
  ]
    .join('\n')
    .slice(0, LIMITS.acceptanceChars);
  return {
    ok: true,
    task: {
      id,
      title: `Repair after ${gate.name}`,
      dependsOn: state.tasks.filter((task) => task.status === 'succeeded').map((task) => task.id),
      scope,
      acceptance,
    },
  };
}
