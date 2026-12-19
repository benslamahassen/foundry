import type { ResolvedConfig } from './config.js';
import { FoundryError, errorMessage, isFoundryError } from './errors.js';
import { validateChanges, checkPatch, checkScope } from './gates.js';
import { LIMITS } from './limits.js';
import { buildPatch } from './patch.js';
import { pathMatchesScope } from './paths.js';
import { planSpec } from './plan.js';
import type { LlmProvider } from './providers.js';
import { IMPLEMENT_SYSTEM, REVIEW_SYSTEM } from './prompts.js';
import { renderReport } from './report.js';
import type { ParsedSpec, TaskDraft } from './spec.js';
import { asObject, asString, parseModelJson, payloadMessages, redact, truncate } from './text.js';
import { readyTaskIds } from './dag.js';
import { draftRepairTask, repairConflict } from './repair.js';
import { snapshotWorkspace, type FileChange, type Workspace } from './workspace.js';

export type RunStatus =
  'created' | 'planning' | 'running' | 'verifying' | 'succeeded' | 'failed' | 'cancelled';
export type TaskStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'blocked';

export interface TaskState {
  id: string;
  title: string;
  dependsOn: string[];
  scope: string[];
  acceptance: string;
  status: TaskStatus;
  summary?: string;
  changes?: FileChange[];
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface LogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  taskId?: string;
}

export interface GateResult {
  name: string;
  kind: ResolvedConfig['gates'][number]['kind'];
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
  startedAt: string;
  finishedAt: string;
}

export interface RepairAttempt {
  attempt: number;
  reason: string;
  taskIds: string[];
  startedAt: string;
}

export interface Handoff {
  owner: 'spec_owner';
  stop: 'human_review';
  reason: string;
}

export interface RunState {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: RunStatus;
  mode: 'cli' | 'hosted';
  providerId: string;
  spec: ParsedSpec;
  tasks: TaskState[];
  logs: LogEntry[];
  gates: GateResult[];
  patch: string;
  report: string;
  error?: string;
  config: ResolvedConfig;
  repairCount: number;
  repairs: RepairAttempt[];
  handoff?: Handoff;
}

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
}

export interface CommandRunner {
  run(command: string, cwd: string, signal?: AbortSignal): Promise<CommandResult>;
}

export interface Host {
  provider: LlmProvider;
  workspace: Workspace;
  commandRunner: CommandRunner | null;
  commandCwd?: string;
  now: () => string;
  signal?: AbortSignal;
  persist?: (state: RunState) => Promise<void>;
  seedBase?: (scopes: readonly string[]) => Promise<Map<string, string>>;
}

export function isTerminal(status: RunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export function createInitialState(input: {
  id: string;
  now: string;
  spec: ParsedSpec;
  mode: 'cli' | 'hosted';
  providerId: string;
  config: ResolvedConfig;
}): RunState {
  return {
    id: input.id,
    createdAt: input.now,
    updatedAt: input.now,
    status: 'created',
    mode: input.mode,
    providerId: input.providerId,
    spec: input.spec,
    tasks: [],
    logs: [],
    gates: [],
    patch: '',
    report: '',
    config: input.config,
    repairCount: 0,
    repairs: [],
  };
}

export async function executeRun(initial: RunState, host: Host): Promise<RunState> {
  let state = normalizeForResume(initial);
  if (isTerminal(state.status)) return state;
  let baseSnapshot = new Map<string, string>();
  try {
    if (state.tasks.length === 0) {
      state = note(state, host, 'info', 'planning');
      state = { ...state, status: 'planning' };
      state = await save(state, host);
      throwIfCancelled(host.signal);
      const drafts = await planSpec(state.spec, host.provider, host.signal);
      if (drafts.length > state.config.maxTasks) {
        throw new FoundryError(
          `plan has ${drafts.length} tasks; the limit is ${state.config.maxTasks}`,
          'too_many_tasks',
        );
      }
      state = {
        ...state,
        tasks: drafts.map((task) => toTask(task)),
      };
      state = note(
        state,
        host,
        'info',
        `planned ${drafts.length} task${drafts.length === 1 ? '' : 's'}`,
      );
      state = await save(state, host);
    }

    if (state.tasks.every((task) => task.status === 'pending') && host.seedBase) {
      baseSnapshot = await seed(
        host,
        state.tasks.flatMap((task) => task.scope),
      );
    } else if ((await host.workspace.list()).length === 0) {
      await restoreSucceeded(state, host.workspace);
    }

    for (;;) {
      state = { ...state, status: 'running' };
      state = await save(state, host);

      while (!isTerminal(state.status)) {
        throwIfCancelled(host.signal);
        const ready = readyTaskIds(state.tasks);
        if (ready.length === 0) break;
        const batch = ready.slice(0, state.config.concurrency);
        const startedAt = host.now();
        state = {
          ...state,
          tasks: state.tasks.map((task) =>
            batch.includes(task.id) ? { ...task, status: 'running', startedAt } : task,
          ),
        };
        state = await save(state, host);
        const results = await Promise.all(batch.map((id) => runTask(state, id, host)));
        state = applyOutcomes(state, results, host.now());
        state = await save(state, host);
      }

      if (state.tasks.some((task) => task.status === 'failed')) {
        if (state.repairCount < state.config.maxRepairs) {
          state = retryFailedTasks(state, host);
          state = await save(state, host);
          continue;
        }
        state = blockPending(state, host.now());
        state = withHandoff(state, 'task repair budget exhausted');
        return await finish(state, 'failed', host, baseSnapshot, 'one or more tasks failed');
      }
      if (state.tasks.some((task) => task.status !== 'succeeded')) {
        state = blockPending(state, host.now());
        return await finish(state, 'failed', host, baseSnapshot, 'one or more tasks failed');
      }

      state = { ...state, status: 'verifying', patch: '' };
      state = await attachPatch(state, host, baseSnapshot);
      state = await save(state, host);

      let failedGate: GateResult | null = null;
      for (const gate of state.config.gates) {
        throwIfCancelled(host.signal);
        const startedAt = host.now();
        const outcome = await runGate(gate, state, host, baseSnapshot);
        const result: GateResult = {
          name: gate.name,
          kind: gate.kind,
          status: outcome.status,
          detail: truncate(redact(outcome.detail), LIMITS.logMessage),
          startedAt,
          finishedAt: host.now(),
        };
        state = {
          ...state,
          gates: [...state.gates, result],
        };
        state = note(
          state,
          host,
          result.status === 'failed' ? 'error' : 'info',
          `gate ${result.name}: ${result.status}`,
        );
        state = await save(state, host);
        if (result.status === 'failed') {
          failedGate = result;
          break;
        }
      }
      if (!failedGate) return await finish(state, 'succeeded', host, baseSnapshot);

      const conflict = repairConflict(state, failedGate);
      const repairable = failedGate.kind === 'command' || failedGate.kind === 'review';
      if (conflict) {
        state = withHandoff(state, conflict);
        return await finish(state, 'failed', host, baseSnapshot, `gate ${failedGate.name} failed`);
      }
      if (!repairable || state.repairCount >= state.config.maxRepairs) {
        if (repairable) state = withHandoff(state, 'repair budget exhausted');
        return await finish(state, 'failed', host, baseSnapshot, `gate ${failedGate.name} failed`);
      }
      const drafted = draftRepairTask(state, failedGate);
      if (!drafted.ok) {
        state = withHandoff(state, drafted.reason);
        return await finish(state, 'failed', host, baseSnapshot, `gate ${failedGate.name} failed`);
      }
      state = scheduleRepair(state, host, drafted.task, failedGate);
      state = await save(state, host);
    }
  } catch (error) {
    const cancelled = isFoundryError(error) && error.code === 'cancelled';
    const message = redact(errorMessage(error));
    state = note(state, host, 'error', message);
    return await finish(state, cancelled ? 'cancelled' : 'failed', host, baseSnapshot, message);
  }
}

async function runTask(state: RunState, taskId: string, host: Host): Promise<TaskOutcome> {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return { id: taskId, ok: false, error: 'task disappeared' };
  try {
    throwIfCancelled(host.signal);
    const files = await filesInScope(host.workspace, task.scope);
    const dependencies = state.tasks
      .filter((item) => task.dependsOn.includes(item.id))
      .map((item) => ({ id: item.id, summary: item.summary ?? '' }));
    const response = await host.provider.complete(
      {
        messages: payloadMessages(IMPLEMENT_SYSTEM, {
          title: state.spec.title,
          context: state.spec.context,
          task: {
            id: task.id,
            title: task.title,
            acceptance: task.acceptance,
            scope: task.scope,
          },
          dependencies,
          files,
          ...(task.id.startsWith('repair-')
            ? {
                repair: {
                  attempt: state.repairCount,
                  reason: state.repairs.at(-1)?.reason ?? task.acceptance,
                },
                originalTasks: state.tasks
                  .filter((item) => !item.id.startsWith('repair-'))
                  .map((item) => ({
                    id: item.id,
                    title: item.title,
                    acceptance: item.acceptance,
                    scope: item.scope,
                  })),
              }
            : {}),
        }),
        temperature: 0,
        maxTokens: 4_096,
        responseFormat: 'json',
      },
      host.signal,
    );
    const parsed = parseImplementation(response.content);
    const changes = validateChanges(parsed.changes, task.scope);
    for (const change of changes) {
      if (change.action === 'delete') await host.workspace.remove(change.path);
      else await host.workspace.write(change.path, change.content ?? '');
    }
    return { id: taskId, ok: true, summary: parsed.summary, changes };
  } catch (error) {
    if (isFoundryError(error) && error.code === 'cancelled') throw error;
    return {
      id: taskId,
      ok: false,
      error: redact(truncate(errorMessage(error), LIMITS.logMessage)),
    };
  }
}

async function runGate(
  gate: ResolvedConfig['gates'][number],
  state: RunState,
  host: Host,
  baseSnapshot: ReadonlyMap<string, string>,
): Promise<{ status: GateResult['status']; detail: string }> {
  const finalFiles = await snapshotWorkspace(host.workspace);
  if (gate.kind === 'scope') {
    const result = checkScope(state.tasks, baseSnapshot, finalFiles);
    return { status: result.ok ? 'passed' : 'failed', detail: result.detail };
  }
  if (gate.kind === 'patch') {
    const result = checkPatch(baseSnapshot, finalFiles, state.patch);
    return { status: result.ok ? 'passed' : 'failed', detail: result.detail };
  }
  if (gate.kind === 'command') {
    if (!host.commandRunner) {
      if (state.config.dryRun)
        return { status: 'skipped', detail: 'dry-run does not execute commands' };
      return { status: 'failed', detail: 'no command runner is configured' };
    }
    if (!host.commandCwd)
      return { status: 'failed', detail: 'command gate has no working directory' };
    try {
      const result = await host.commandRunner.run(gate.command ?? '', host.commandCwd, host.signal);
      if (result.timedOut || result.exitCode !== 0) {
        return {
          status: 'failed',
          detail: `exit ${result.exitCode ?? 'signal'}\n${truncate(result.output, 2_000)}`.trim(),
        };
      }
      return { status: 'passed', detail: truncate(result.output, 2_000) || 'command exited 0' };
    } catch (error) {
      return { status: 'failed', detail: redact(errorMessage(error)) };
    }
  }
  try {
    const response = await host.provider.complete(
      {
        messages: payloadMessages(REVIEW_SYSTEM, {
          title: state.spec.title,
          tasks: state.tasks.map((task) => ({ id: task.id, summary: task.summary ?? '' })),
          patch: truncate(state.patch, LIMITS.reviewPatchChars),
          gates: state.gates.map((item) => ({
            name: item.name,
            status: item.status,
            detail: item.detail,
          })),
        }),
        temperature: 0,
        maxTokens: 1_024,
        responseFormat: 'json',
      },
      host.signal,
    );
    const review = parseReview(response.content);
    const commentText = review.comments.map((comment) => comment.message).join(' ');
    const detail = [review.summary, commentText].filter(Boolean).join(' ') || review.verdict;
    return { status: review.verdict === 'approve' ? 'passed' : 'failed', detail };
  } catch (error) {
    if (isFoundryError(error) && error.code === 'cancelled') throw error;
    return { status: 'failed', detail: redact(errorMessage(error)) };
  }
}

async function finish(
  state: RunState,
  status: RunStatus,
  host: Host,
  baseSnapshot: ReadonlyMap<string, string>,
  error?: string,
): Promise<RunState> {
  let next = state;
  if (!next.patch) {
    try {
      next = await attachPatch(next, host, baseSnapshot);
    } catch (patchError) {
      next = { ...next, patch: '', error: error ?? redact(errorMessage(patchError)) };
    }
  }
  next = {
    ...next,
    status,
    ...(error ? { error } : {}),
    updatedAt: host.now(),
    report: '',
  };
  next = { ...next, report: renderReport(next) };
  return save(next, host);
}

async function attachPatch(
  state: RunState,
  host: Host,
  baseSnapshot: ReadonlyMap<string, string>,
): Promise<RunState> {
  const finalFiles = await snapshotWorkspace(host.workspace);
  const patch = buildPatch(baseSnapshot, finalFiles);
  if (patch.length > LIMITS.patchChars)
    throw new FoundryError('patch is too large', 'patch_too_large');
  return { ...state, patch };
}

async function seed(host: Host, scopes: readonly string[]): Promise<Map<string, string>> {
  const incoming = host.seedBase ? await host.seedBase(scopes) : new Map<string, string>();
  const base = new Map<string, string>();
  let count = 0;
  for (const [filePath, content] of incoming) {
    if (count >= 40) break;
    if (!scopes.some((scope) => pathMatchesScope(filePath, scope))) continue;
    const normalized = normalizeSafe(content);
    if (normalized === null) continue;
    await host.workspace.write(filePath, normalized);
    base.set(filePath, normalized);
    count += 1;
  }
  return base;
}

function normalizeSafe(content: string): string | null {
  if (content.includes('\0')) return null;
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const withNewline =
    normalized.length === 0 || normalized.endsWith('\n') ? normalized : `${normalized}\n`;
  if (new TextEncoder().encode(withNewline).byteLength > LIMITS.fileBytes) return null;
  return withNewline;
}

async function restoreSucceeded(state: RunState, workspace: Workspace): Promise<void> {
  for (const task of state.tasks) {
    if (task.status !== 'succeeded' || !task.changes) continue;
    for (const change of task.changes) {
      if (change.action === 'delete') await workspace.remove(change.path);
      else await workspace.write(change.path, change.content ?? '');
    }
  }
}

async function filesInScope(
  workspace: Workspace,
  scope: readonly string[],
): Promise<{ path: string; content: string }[]> {
  const paths = (await workspace.list()).filter((filePath) =>
    scope.some((item) => pathMatchesScope(filePath, item)),
  );
  const files: { path: string; content: string }[] = [];
  for (const filePath of paths.slice(0, LIMITS.promptFiles)) {
    const content = await workspace.read(filePath);
    if (content === null) continue;
    files.push({ path: filePath, content: truncate(content, LIMITS.promptFileChars) });
  }
  return files;
}

function parseImplementation(text: string): { summary: string; changes: FileChange[] } {
  const body = asObject(parseModelJson(text), 'bad_changes');
  const summary = asString(body.summary, 'summary');
  if (summary.length > 500) throw new FoundryError('summary is too long', 'bad_changes');
  if (!Array.isArray(body.changes)) throw new FoundryError('changes must be a list', 'bad_changes');
  const changes = body.changes.map((entry) => {
    const change = asObject(entry, 'bad_changes');
    const path = asString(change.path, 'path');
    if (change.action === 'delete') return { path, action: 'delete' as const };
    if (change.action !== 'write' || typeof change.content !== 'string') {
      throw new FoundryError(`${path} is not a write with content`, 'bad_changes');
    }
    return { path, action: 'write' as const, content: change.content };
  });
  return { summary, changes };
}

function parseReview(text: string): {
  verdict: 'approve' | 'request_changes';
  summary: string;
  comments: { message: string }[];
} {
  const body = asObject(parseModelJson(text), 'bad_review');
  if (body.verdict !== 'approve' && body.verdict !== 'request_changes') {
    throw new FoundryError('review verdict is invalid', 'bad_review');
  }
  const summary = typeof body.summary === 'string' ? body.summary.slice(0, 500) : '';
  const comments = Array.isArray(body.comments)
    ? body.comments.slice(0, 20).flatMap((entry) => {
        const comment = asObject(entry, 'bad_review');
        return typeof comment.message === 'string'
          ? [{ message: comment.message.slice(0, 300) }]
          : [];
      })
    : [];
  return { verdict: body.verdict, summary, comments };
}

type TaskOutcome =
  | { id: string; ok: true; summary: string; changes: FileChange[] }
  | { id: string; ok: false; error: string };

function applyOutcomes(
  state: RunState,
  outcomes: readonly TaskOutcome[],
  finishedAt: string,
): RunState {
  const byId = new Map(outcomes.map((outcome) => [outcome.id, outcome]));
  let next = state;
  for (const outcome of outcomes) {
    const task = next.tasks.find((item) => item.id === outcome.id);
    next = note(
      next,
      { now: () => finishedAt },
      outcome.ok ? 'info' : 'error',
      outcome.ok ? outcome.summary : outcome.error,
      outcome.id,
    );
    if (!task) continue;
  }
  return {
    ...next,
    tasks: next.tasks.map((task) => {
      const outcome = byId.get(task.id);
      if (!outcome) return task;
      if (outcome.ok) {
        return {
          ...task,
          status: 'succeeded',
          summary: outcome.summary,
          changes: outcome.changes,
          finishedAt,
        };
      }
      return { ...task, status: 'failed', error: outcome.error, finishedAt };
    }),
  };
}

function blockPending(state: RunState, finishedAt: string): RunState {
  return {
    ...state,
    tasks: state.tasks.map((task) =>
      task.status === 'pending'
        ? { ...task, status: 'blocked', error: 'a dependency did not succeed', finishedAt }
        : task,
    ),
  };
}

function normalizeForResume(state: RunState): RunState {
  return {
    ...state,
    repairCount: state.repairCount ?? 0,
    repairs: state.repairs ?? [],
    config: {
      ...state.config,
      maxRepairs: state.config.maxRepairs ?? 0,
    },
    tasks: state.tasks.map((task) =>
      task.status === 'running' ? { ...task, status: 'pending' } : task,
    ),
  };
}

function retryFailedTasks(state: RunState, host: Host): RunState {
  const failed = state.tasks.filter((task) => task.status === 'failed');
  const attempt = state.repairCount + 1;
  const reason = failed.map((task) => `${task.id}: ${task.error ?? 'failed'}`).join('; ');
  const next = note(state, host, 'warn', `retrying failed tasks (${attempt})`);
  return {
    ...next,
    repairCount: attempt,
    repairs: [
      ...next.repairs,
      { attempt, reason, taskIds: failed.map((task) => task.id), startedAt: host.now() },
    ],
    tasks: next.tasks.map((task) =>
      task.status === 'failed'
        ? { ...task, status: 'pending', error: undefined, finishedAt: undefined }
        : task,
    ),
  };
}

function scheduleRepair(
  state: RunState,
  host: Host,
  task: { id: string; title: string; dependsOn: string[]; scope: string[]; acceptance: string },
  gate: GateResult,
): RunState {
  const attempt = state.repairCount + 1;
  const next = note(state, host, 'warn', `scheduled ${task.id} after gate ${gate.name}`);
  return {
    ...next,
    repairCount: attempt,
    repairs: [
      ...next.repairs,
      {
        attempt,
        reason: `gate ${gate.name}: ${gate.detail}`,
        taskIds: [task.id],
        startedAt: host.now(),
      },
    ],
    tasks: [
      ...next.tasks,
      {
        id: task.id,
        title: task.title,
        dependsOn: [...task.dependsOn],
        scope: [...task.scope],
        acceptance: task.acceptance,
        status: 'pending',
      },
    ],
  };
}

function withHandoff(state: RunState, reason: string): RunState {
  return {
    ...state,
    handoff: { owner: 'spec_owner', stop: 'human_review', reason },
  };
}

function toTask(task: TaskDraft): TaskState {
  return {
    id: task.id,
    title: task.title,
    dependsOn: [...task.dependsOn],
    scope: [...task.scope],
    acceptance: task.acceptance,
    status: 'pending',
  };
}

function note(
  state: RunState,
  host: { now: () => string },
  level: LogEntry['level'],
  message: string,
  taskId?: string,
): RunState {
  const entry: LogEntry = {
    ts: host.now(),
    level,
    message: truncate(redact(message), LIMITS.logMessage),
    ...(taskId ? { taskId } : {}),
  };
  return { ...state, logs: [...state.logs, entry].slice(-LIMITS.logs), updatedAt: entry.ts };
}

async function save(state: RunState, host: Host): Promise<RunState> {
  const stamped = { ...state, updatedAt: host.now() };
  await host.persist?.(structuredClone(stamped));
  return stamped;
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new FoundryError('the run was cancelled', 'cancelled');
}
