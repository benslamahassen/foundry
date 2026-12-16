import { assertSchedulable } from './dag.js';
import { FoundryError } from './errors.js';
import { LIMITS } from './limits.js';
import { parseScope } from './paths.js';
import type { LlmProvider } from './providers.js';
import { PLAN_SYSTEM } from './prompts.js';
import { assertTaskId, type ParsedSpec, type TaskDraft } from './spec.js';
import { asObject, asString, parseModelJson, payloadMessages } from './text.js';

export async function planSpec(
  spec: ParsedSpec,
  provider: LlmProvider,
  signal?: AbortSignal,
): Promise<TaskDraft[]> {
  if (spec.tasks.length > 0) {
    assertSchedulable(spec.tasks);
    return spec.tasks.map((task) => ({
      ...task,
      dependsOn: [...task.dependsOn],
      scope: [...task.scope],
    }));
  }
  const response = await provider.complete(
    {
      messages: payloadMessages(PLAN_SYSTEM, {
        title: spec.title,
        context: spec.context,
        requirements: spec.requirements,
      }),
      temperature: 0,
      maxTokens: 2_048,
      responseFormat: 'json',
    },
    signal,
  );
  const tasks = parsePlan(response.content);
  assertSchedulable(tasks);
  return tasks;
}

export function heuristicPlan(
  spec: Pick<ParsedSpec, 'title' | 'context' | 'requirements'>,
): TaskDraft[] {
  const source = spec.requirements.length > 0 ? spec.requirements : [spec.context || spec.title];
  const used = new Set<string>();
  const tasks = source.slice(0, LIMITS.cliTasks).map((requirement) => {
    const id = uniqueSlug(requirement, used);
    return {
      id,
      title: requirement.slice(0, 80),
      dependsOn: [],
      scope: [`src/${id}.mjs`],
      acceptance: requirement,
    };
  });
  assertSchedulable(tasks);
  return tasks;
}

export function parsePlan(text: string): TaskDraft[] {
  const body = asObject(parseModelJson(text), 'bad_plan');
  const tasks = body.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0)
    throw new FoundryError('plan did not include tasks', 'bad_plan');
  if (tasks.length > LIMITS.cliTasks)
    throw new FoundryError('plan has too many tasks', 'too_many_tasks');
  return tasks.map((entry) => {
    const task = asObject(entry, 'bad_plan');
    const id = asString(task.id, 'task id');
    assertTaskId(id);
    const title = asString(task.title, 'task title');
    if (title.length > 160) throw new FoundryError(`task ${id} title is too long`, 'bad_plan');
    if (!Array.isArray(task.dependsOn) || !task.dependsOn.every((dep) => typeof dep === 'string')) {
      throw new FoundryError(`task ${id} dependencies are invalid`, 'bad_plan');
    }
    if (
      !Array.isArray(task.scope) ||
      task.scope.length === 0 ||
      !task.scope.every((item) => typeof item === 'string')
    ) {
      throw new FoundryError(`task ${id} scope is invalid`, 'bad_plan');
    }
    const acceptance = asString(task.acceptance, 'acceptance');
    if (acceptance.length > LIMITS.acceptanceChars)
      throw new FoundryError(`task ${id} acceptance is too long`, 'bad_plan');
    const scope = task.scope as string[];
    for (const item of scope) parseScope(item);
    for (const dep of task.dependsOn as string[]) assertTaskId(dep);
    return {
      id,
      title,
      dependsOn: task.dependsOn as string[],
      scope,
      acceptance,
    };
  });
}

function uniqueSlug(text: string, used: Set<string>): string {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  let id = /^[a-z]/.test(raw) ? raw : `task-${raw || 'item'}`;
  id = id.slice(0, 48).replace(/-+$/g, '') || 'task';
  let n = 2;
  while (used.has(id)) {
    const suffix = `-${n}`;
    id = `${id.slice(0, 48 - suffix.length)}${suffix}`;
    n += 1;
  }
  used.add(id);
  return id;
}
