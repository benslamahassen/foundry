import type { RunState } from '@foundry/core';
import { cleanTitle, isFixtureSpec } from '@foundry/core';

export interface RunListItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  title: string;
  provider: string;
  mode: string;
}

const STORAGE_BUDGET = 80_000;

export function fitState(state: RunState): RunState {
  if (JSON.stringify(state).length <= STORAGE_BUDGET) return state;
  const trimmed: RunState = {
    ...state,
    spec: { ...state.spec, raw: '' },
    patch:
      state.patch.length > 24_000
        ? `${state.patch.slice(0, 24_000)}\n# truncated for storage\n`
        : state.patch,
    logs: state.logs.slice(-80),
  };
  return trimmed;
}

export async function upsertRun(db: D1Database, state: RunState): Promise<void> {
  const fixture = isFixtureSpec(state.spec.raw) ? 1 : 0;
  const stored = fitState(state);
  await db
    .prepare(
      `INSERT INTO runs (id, created_at, updated_at, status, title, provider, mode, state_json, error, fixture)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at,
         status = excluded.status,
         title = excluded.title,
         state_json = excluded.state_json,
         error = excluded.error,
         fixture = excluded.fixture`,
    )
    .bind(
      stored.id,
      stored.createdAt,
      stored.updatedAt,
      stored.status,
      cleanTitle(stored.spec.title),
      stored.providerId,
      stored.mode,
      JSON.stringify(stored),
      stored.error ?? null,
      fixture,
    )
    .run();
}

export async function listRuns(db: D1Database, limit: number): Promise<RunListItem[]> {
  const result = await db
    .prepare(
      `SELECT id, created_at, updated_at, status, title, provider, mode
       FROM runs
       WHERE fixture = 1
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<Record<string, string>>();
  return (result.results ?? []).map((row) => ({
    id: row.id ?? '',
    createdAt: row.created_at ?? '',
    updatedAt: row.updated_at ?? '',
    status: row.status ?? '',
    title: row.title ?? '',
    provider: row.provider ?? '',
    mode: row.mode ?? '',
  }));
}

export async function readRun(db: D1Database, id: string): Promise<RunState | null> {
  const row = await db
    .prepare('SELECT state_json FROM runs WHERE id = ?')
    .bind(id)
    .first<{ state_json: string }>();
  if (!row?.state_json) return null;
  return JSON.parse(row.state_json) as RunState;
}

export interface UnclassifiedRun {
  id: string;
  stateJson: string;
}

export async function listUnclassified(db: D1Database): Promise<UnclassifiedRun[]> {
  const result = await db
    .prepare('SELECT id, state_json FROM runs WHERE fixture = 0')
    .all<{ id: string; state_json: string }>();
  return (result.results ?? []).map((row) => ({ id: row.id, stateJson: row.state_json }));
}

export function rawFromStoredState(stateJson: string): string {
  try {
    const state = JSON.parse(stateJson) as { spec?: { raw?: unknown } };
    return typeof state.spec?.raw === 'string' ? state.spec.raw : '';
  } catch {
    return '';
  }
}

export async function markFixture(db: D1Database, id: string): Promise<void> {
  await db.prepare('UPDATE runs SET fixture = 1 WHERE id = ?').bind(id).run();
}

export async function deleteNonFixture(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM runs WHERE id = ? AND fixture = 0').bind(id).run();
}
