import { FoundryError } from './errors.js';

export interface TokenBucket {
  count: number;
  resetAt: number;
}

export interface TokenDecision {
  bucket: TokenBucket;
  allowed: boolean;
  retryAfterMs: number;
}

export function takeToken(
  current: TokenBucket | null,
  now: number,
  limit: number,
  windowMs: number,
): TokenDecision {
  if (!Number.isFinite(now) || !Number.isInteger(limit) || limit < 1 || windowMs < 1) {
    throw new FoundryError('invalid rate limit', 'bad_rate_limit');
  }
  const active = current && current.resetAt > now ? current : { count: 0, resetAt: now + windowMs };
  if (active.count >= limit) {
    return { bucket: active, allowed: false, retryAfterMs: Math.max(0, active.resetAt - now) };
  }
  return {
    bucket: { count: active.count + 1, resetAt: active.resetAt },
    allowed: true,
    retryAfterMs: 0,
  };
}
