import { DurableObject } from 'cloudflare:workers';
import {
  createInitialState,
  errorMessage,
  executeRun,
  FoundryError,
  isFoundryError,
  isTerminal,
  LIMITS,
  MemoryWorkspace,
  MockProvider,
  parseSpec,
  redact,
  resolveConfig,
  type RunState,
} from '@foundry/core';
import { upsertRun } from './store.js';

const PACE_MS = 280;

export class RunActor extends DurableObject<Env> {
  private pumping: Promise<void> | null = null;

  async start(id: string, markdown: string): Promise<{ id: string; status: string }> {
    if (markdown.length > LIMITS.hostedSpecChars)
      throw new FoundryError('spec is too large', 'spec_too_large');
    const spec = parseSpec(markdown);
    if (spec.tasks.length > LIMITS.hostedTasks) {
      throw new FoundryError(
        `plan has ${spec.tasks.length} tasks; the hosted limit is ${LIMITS.hostedTasks}`,
        'too_many_tasks',
      );
    }
    const outcome = await this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<RunState>('state');
      if (existing) return { state: existing, fresh: false as const };
      const state = createInitialState({
        id,
        now: new Date().toISOString(),
        spec,
        mode: 'hosted',
        providerId: 'mock',
        config: resolveConfig(spec, { mode: 'hosted', paceMs: PACE_MS }),
      });
      await txn.put('state', state);
      return { state, fresh: true as const };
    });
    if (!outcome.fresh) return { id: outcome.state.id, status: outcome.state.status };
    try {
      await upsertRun(this.env.DB, outcome.state);
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'run_index_failed', message: redact(errorMessage(error)) }),
      );
    }
    await this.ctx.storage.setAlarm(Date.now() + 20_000);
    this.kick();
    return { id: outcome.state.id, status: outcome.state.status };
  }

  async snapshot(): Promise<RunState | null> {
    return (await this.ctx.storage.get<RunState>('state')) ?? null;
  }

  async erase(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    this.kick();
    if (this.pumping) await this.pumping;
  }

  private kick(): void {
    if (this.pumping) return;
    const run = this.pump().finally(() => {
      this.pumping = null;
    });
    this.pumping = run;
    this.ctx.waitUntil(run);
  }

  private async pump(): Promise<void> {
    const state = await this.ctx.storage.get<RunState>('state');
    if (!state || isTerminal(state.status)) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    try {
      const finalState = await executeRun(state, {
        provider: new MockProvider(),
        workspace: new MemoryWorkspace(),
        commandRunner: null,
        now: () => new Date().toISOString(),
        persist: async (next) => {
          await this.ctx.storage.put('state', next);
          await upsertRun(this.env.DB, next);
          if (next.status === 'running' && next.config.paceMs > 0) await sleep(next.config.paceMs);
        },
      });
      if (isTerminal(finalState.status)) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(Date.now() + 20_000);
      console.log(
        JSON.stringify({
          event: 'run_finished',
          id: finalState.id,
          status: finalState.status,
          tasks: finalState.tasks.length,
        }),
      );
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'run_pump_failed', message: redact(errorMessage(error)) }),
      );
      if (isFoundryError(error)) {
        const current = await this.ctx.storage.get<RunState>('state');
        if (current && !isTerminal(current.status)) {
          const failed = {
            ...current,
            status: 'failed' as const,
            error: redact(error.message),
            updatedAt: new Date().toISOString(),
          };
          await this.ctx.storage.put('state', failed);
          await upsertRun(this.env.DB, failed).catch(() => undefined);
        }
      }
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
