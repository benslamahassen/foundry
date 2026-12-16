import { FoundryError } from '@foundry/core';

const CLIENT_ERRORS = new Set([
  'bad_request',
  'bad_spec',
  'bad_plan',
  'bad_scope',
  'bad_path',
  'cycle',
  'scope_overlap',
  'spec_too_large',
  'too_many_tasks',
  'usage',
]);

export function clientStatus(error: FoundryError): number {
  return CLIENT_ERRORS.has(error.code) ? 400 : 500;
}

export async function readLimited(request: Request, maxBytes: number): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared && Number(declared) > maxBytes) {
    throw new FoundryError('request body is too large', 'spec_too_large');
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new FoundryError('request body is too large', 'spec_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function parseSpecBody(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new FoundryError('body must be JSON', 'bad_request');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundryError('body must be {"spec":"..."}', 'bad_request');
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'spec' || typeof record.spec !== 'string') {
    throw new FoundryError('body must be {"spec":"..."}', 'bad_request');
  }
  return record.spec;
}

export function parseFormSpec(text: string): string {
  const spec = new URLSearchParams(text).get('spec');
  if (!spec || spec.trim().length === 0) throw new FoundryError('spec is required', 'bad_request');
  return spec;
}

export async function clientHash(request: Request): Promise<{ hash: string; local: boolean }> {
  const host = new URL(request.url).hostname;
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const ip = loopback ? null : request.headers.get('cf-connecting-ip');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip ?? 'local'));
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
  return { hash, local: !ip };
}

export const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function securityHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  headers.set(
    'content-security-policy',
    "default-src 'self'; style-src 'self' https://fonts.bunny.net; font-src https://fonts.bunny.net; img-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; connect-src 'self'",
  );
  return headers;
}

export function html(body: string, status = 200): Response {
  const headers = securityHeaders({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  return new Response(body, { status, headers });
}

export function json(body: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = securityHeaders({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...Object.fromEntries(new Headers(extra)),
  });
  return new Response(JSON.stringify(body), { status, headers });
}

export function redirect(location: string): Response {
  const headers = securityHeaders({ location, 'cache-control': 'no-store' });
  return new Response(null, { status: 303, headers });
}
