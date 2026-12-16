import { DurableObject } from 'cloudflare:workers';
import { takeToken, type TokenBucket } from '@foundry/core';

export class RateLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS bucket (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        hits INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      )`);
    });
  }

  async take(limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterMs: number }> {
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec<{ hits: number; reset_at: number }>('SELECT hits, reset_at FROM bucket WHERE id = 1')
      .toArray();
    const row = rows[0];
    const current: TokenBucket | null = row ? { count: row.hits, resetAt: row.reset_at } : null;
    const decision = takeToken(current, now, limit, windowMs);
    this.ctx.storage.sql.exec(
      `INSERT INTO bucket (id, hits, reset_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET hits = excluded.hits, reset_at = excluded.reset_at`,
      decision.bucket.count,
      decision.bucket.resetAt,
    );
    return { allowed: decision.allowed, retryAfterMs: decision.retryAfterMs };
  }
}
