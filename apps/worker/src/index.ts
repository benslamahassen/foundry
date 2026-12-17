import {
  errorMessage,
  FoundryError,
  isFixtureSpec,
  isFoundryError,
  LIMITS,
  redact,
  type RunState,
} from '@foundry/core';
import { bearerAuthorized, publicDemoSpec, publiclyVisible } from './access.js';
import { RunActor } from './actor.js';
import {
  clientHash,
  html,
  json,
  parseSpecBody,
  readLimited,
  redirect,
  RUN_ID,
  securityHeaders,
} from './http.js';
import { RateLimiter } from './limiter.js';
import {
  demoErrorMessage,
  renderDemo,
  renderHome,
  renderNotFound,
  renderRun,
  renderRuns,
  renderUnavailable,
} from './pages.js';
import {
  deleteNonFixture,
  listRuns,
  listUnclassified,
  markFixture,
  rawFromStoredState,
  readRun,
} from './store.js';

declare global {
  interface Env {
    FOUNDRY_ACCESS_TOKEN?: string;
  }
}

const BODY_LIMIT = 32_768;

export { RateLimiter, RunActor };

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      const api = new URL(request.url).pathname.startsWith('/api/');
      if (isFoundryError(error)) {
        console.log(
          JSON.stringify({
            event: 'request_rejected',
            code: error.code,
            message: redact(error.message),
          }),
        );
        return api
          ? json({ error: error.code, message: error.message }, 400)
          : page(renderUnavailable('The request was rejected.'), false, 400);
      }
      console.error(
        JSON.stringify({ event: 'request_failed', message: redact(errorMessage(error)) }),
      );
      return api ? json({ error: 'unavailable' }, 500) : page(renderUnavailable(), false, 500);
    }
  },
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(
      retain(env)
        .then((result) => {
          console.log(JSON.stringify({ event: 'retention', ...result }));
        })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({ event: 'retention_failed', message: redact(errorMessage(error)) }),
          );
        }),
    );
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  if (method !== 'GET' && method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST, HEAD' });
  }
  if (path.length > 1 && path.endsWith('/')) {
    const target = `${path.slice(0, -1)}${url.search.replace(/[\u0000\r\n]/g, '')}`;
    if (!isLocalPath(target)) return page(renderNotFound(), false, 404);
    return redirect(target);
  }

  if (path.startsWith('/assets/')) return asset(request, env);
  if (path === '/api/health') return json({ ok: true, provider: 'mock' });

  if (path === '/' || path === '/runs' || (path === '/demo' && method === 'GET')) {
    const limited = await gate(request, env, 'read');
    if (!limited.ok) {
      const message =
        limited.response.status === 429
          ? 'Too many requests from this network. Try again in a little while.'
          : undefined;
      return page(renderUnavailable(message), path !== '/', limited.response.status);
    }
  }
  if (path === '/') return page(await home(env));
  if (path === '/demo' && method === 'GET') return page(renderDemo(url.searchParams.get('error')));
  if (path === '/demo' && method === 'POST') return postDemo(request, env);
  if (path === '/runs') return page(await runsPage(env), true);
  if (path === '/api/runs' && method === 'GET') return apiRuns(request, env);
  if (path === '/api/runs' && method === 'POST') return postRun(request, env);
  if (path === '/api/admin/purge' && method === 'POST') return adminPurge(request, env);

  const runPage = path.match(/^\/runs\/([^/]+)$/);
  if (runPage?.[1]) return showRun(request, env, runPage[1], false);
  const runApi = path.match(/^\/api\/runs\/([^/]+)$/);
  if (runApi?.[1]) return showRun(request, env, runApi[1], true);

  return page(renderNotFound(), false, 404);
}

async function home(env: Env): Promise<string> {
  try {
    return renderHome({ runs: await listRuns(env.DB, 6), error: null });
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'd1_list_failed', message: redact(errorMessage(error)) }),
    );
    return renderHome({
      runs: null,
      error:
        'Run history is unavailable. Apply migrations/0002_fixture.sql, then run scripts/purge-non-fixture.sh.',
    });
  }
}

async function runsPage(env: Env): Promise<string> {
  try {
    return renderRuns({ runs: await listRuns(env.DB, 50), error: null });
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'd1_list_failed', message: redact(errorMessage(error)) }),
    );
    return renderRuns({
      runs: null,
      error:
        'Run history is unavailable. Apply migrations/0002_fixture.sql, then run scripts/purge-non-fixture.sh.',
    });
  }
}

async function postDemo(request: Request, env: Env): Promise<Response> {
  const limited = await gate(request, env, 'run');
  if (!limited.ok) {
    return redirect(
      limited.response.status === 429 ? '/demo?error=rate_limited' : '/demo?error=unavailable',
    );
  }
  try {
    assertType(request, 'application/x-www-form-urlencoded');
    const markdown = publicDemoSpec(await readLimited(request, BODY_LIMIT));
    if (!markdown)
      throw new FoundryError('the public demo only runs the greeting fixture', 'forbidden');
    const id = await start(env, markdown);
    return redirect(`/runs/${id}`);
  } catch (error) {
    if (isFoundryError(error)) {
      const code = demoErrorMessage(error.code) ? error.code : 'rejected';
      return redirect(`/demo?error=${code}`);
    }
    console.error(JSON.stringify({ event: 'demo_failed', message: redact(errorMessage(error)) }));
    return redirect('/demo?error=unavailable');
  }
}

async function postRun(request: Request, env: Env): Promise<Response> {
  if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401);
  const limited = await gate(request, env, 'run');
  if (!limited.ok) return limited.response;
  assertType(request, 'application/json');
  const markdown = parseSpecBody(await readLimited(request, BODY_LIMIT));
  const id = await start(env, markdown);
  return json({ id, url: `/runs/${id}` }, 202);
}

async function adminPurge(request: Request, env: Env): Promise<Response> {
  if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401);
  const text = await readLimited(request, BODY_LIMIT);
  let erased = 0;
  if (text.trim()) {
    assertType(request, 'application/json');
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new FoundryError('body must be JSON', 'bad_request');
    }
    const ids =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { ids?: unknown }).ids
        : undefined;
    if (!Array.isArray(ids)) throw new FoundryError('body must be {"ids":["..."]}', 'bad_request');
    for (const id of ids) {
      if (typeof id !== 'string' || !RUN_ID.test(id)) {
        throw new FoundryError('purge id is invalid', 'bad_request');
      }
      const snap = await env.RUNS.getByName(id).snapshot();
      if (snap && isFixtureSpec(snap.spec.raw)) continue;
      await env.RUNS.getByName(id).erase();
      await deleteNonFixture(env.DB, id);
      erased += 1;
    }
  }
  const result = await retain(env);
  return json({ ...result, erased });
}

async function apiRuns(request: Request, env: Env): Promise<Response> {
  const limited = await gate(request, env, 'read');
  if (!limited.ok) return limited.response;
  try {
    return json({ runs: await listRuns(env.DB, 50) });
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'd1_list_failed', message: redact(errorMessage(error)) }),
    );
    return json({ error: 'unavailable' }, 503);
  }
}

async function showRun(
  request: Request,
  env: Env,
  rawId: string,
  asJson: boolean,
): Promise<Response> {
  const limited = await gate(request, env, 'read');
  if (!limited.ok) {
    if (asJson) return limited.response;
    const message =
      limited.response.status === 429
        ? 'Too many requests from this network. Try again in a little while.'
        : undefined;
    return page(renderUnavailable(message), true, limited.response.status);
  }
  let id = rawId;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return missing(asJson);
  }
  if (!RUN_ID.test(id)) return missing(asJson);
  const loaded = await loadRun(env, id);
  if (!loaded.ok)
    return asJson ? json({ error: 'unavailable' }, 503) : page(renderUnavailable(), true, 503);
  if (!loaded.state) return missing(asJson);
  const allowed = publiclyVisible(loaded.state.spec.raw, await authorized(request, env));
  if (!allowed) return missing(asJson);
  if (asJson) return json(loaded.state);
  return page(renderRun(loaded.state), true);
}

async function authorized(request: Request, env: Env): Promise<boolean> {
  return bearerAuthorized(request.headers.get('authorization'), env.FOUNDRY_ACCESS_TOKEN);
}

async function retain(env: Env): Promise<{ kept: number; deleted: number }> {
  const rows = await listUnclassified(env.DB);
  let kept = 0;
  let deleted = 0;
  for (const row of rows) {
    if (!RUN_ID.test(row.id)) continue;
    if (isFixtureSpec(rawFromStoredState(row.stateJson))) {
      await markFixture(env.DB, row.id);
      kept += 1;
      continue;
    }
    try {
      await env.RUNS.getByName(row.id).erase();
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'erase_failed', message: redact(errorMessage(error)) }),
      );
    }
    await deleteNonFixture(env.DB, row.id);
    deleted += 1;
  }
  return { kept, deleted };
}

async function start(env: Env, markdown: string): Promise<string> {
  if (markdown.length > LIMITS.hostedSpecChars)
    throw new FoundryError('spec is too large', 'spec_too_large');
  const id = crypto.randomUUID();
  await env.RUNS.getByName(id).start(id, markdown);
  return id;
}

async function loadRun(
  env: Env,
  id: string,
): Promise<{ ok: true; state: RunState | null } | { ok: false }> {
  try {
    const live = await env.RUNS.getByName(id).snapshot();
    if (live) return { ok: true, state: live };
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'snapshot_failed', message: redact(errorMessage(error)) }),
    );
  }
  try {
    return { ok: true, state: await readRun(env.DB, id) };
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'd1_read_failed', message: redact(errorMessage(error)) }),
    );
    return { ok: false };
  }
}

async function gate(
  request: Request,
  env: Env,
  kind: 'run' | 'read',
): Promise<{ ok: true } | { ok: false; response: Response }> {
  if (request.method === 'HEAD') return { ok: true };
  const { hash, local } = await clientHash(request);
  const limit = kind === 'run' ? (local ? 600 : 6) : local ? 6_000 : 120;
  const windowMs = kind === 'run' ? 60 * 60 * 1000 : 60 * 1000;
  try {
    const decision = await env.RATE_LIMITER.getByName(`${kind}:${hash}`).take(limit, windowMs);
    if (decision.allowed) return { ok: true };
    const retry = String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000)));
    return { ok: false, response: json({ error: 'rate_limited' }, 429, { 'retry-after': retry }) };
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'rate_limit_failed', message: redact(errorMessage(error)) }),
    );
    return { ok: false, response: json({ error: 'unavailable' }, 503) };
  }
}

function assertType(request: Request, expected: string): void {
  const media =
    (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (media !== expected) throw new FoundryError(`content-type must be ${expected}`, 'bad_request');
}

async function asset(request: Request, env: Env): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  const headers = securityHeaders(response.headers);
  if (response.ok) headers.set('cache-control', 'public, max-age=86400');
  return new Response(response.body, { status: response.status, headers });
}

function page(body: string, noindex = false, status = 200): Response {
  const response = html(body, status);
  if (noindex) response.headers.set('x-robots-tag', 'noindex');
  return response;
}

function missing(asJson: boolean): Response {
  return asJson ? json({ error: 'not_found' }, 404) : page(renderNotFound(), true, 404);
}

function isLocalPath(location: string): boolean {
  return (
    location.startsWith('/') &&
    !location.startsWith('//') &&
    !location.includes('\\') &&
    !location.includes('://')
  );
}
