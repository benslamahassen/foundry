import {
  layoutTasks,
  parseSpec,
  PUBLIC_FIXTURES,
  SAMPLE_SPEC,
  type RunState,
  type TaskState,
} from '@foundry/core';
import type { RunListItem } from './store.js';

const STATUSES = new Set([
  'created',
  'planning',
  'running',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
  'pending',
  'blocked',
]);

export const DEMO_ERRORS: Record<string, string> = {
  bad_spec: 'That spec could not be parsed. Check the front matter and the Tasks section.',
  spec_too_large: 'That spec is over the hosted size limit.',
  too_many_tasks: 'The hosted demo allows at most 8 tasks.',
  bad_request: 'The form needs a spec.',
  rate_limited: 'Too many runs from this network. Try again in a little while.',
  unavailable: 'Foundry could not start that run. Try again in a moment.',
  rejected: 'The spec was rejected. Check the format and try again.',
  forbidden: 'The public demo only runs a published fixture.',
  cycle: 'The task graph has a cycle.',
  scope_overlap: 'Two tasks share a scope and need a dependency between them.',
  bad_path: 'A path in the spec is not allowed.',
  bad_scope: 'A scope must be an exact file or a directory ending in /**.',
  bad_config: 'A setting in the spec is invalid.',
};

export function demoErrorMessage(code: string | null): string | null {
  if (!code || !Object.hasOwn(DEMO_ERRORS, code)) return null;
  return DEMO_ERRORS[code] ?? null;
}

export function renderHome(input: { runs: RunListItem[] | null; error: string | null }): string {
  const preview = parseSpec(SAMPLE_SPEC);
  const graph = renderDag(preview.tasks.map((task) => ({ ...task, status: 'pending' })));
  const history = input.error
    ? `<p class="banner">${escapeHtml(input.error)}</p>`
    : input.runs && input.runs.length > 0
      ? `<ul class="runs">${input.runs
          .slice(0, 6)
          .map(
            (run) =>
              `<li><a href="/runs/${escapeHtml(run.id)}"><span class="${statusClass(run.status)}">${escapeHtml(run.status)}</span><span>${escapeHtml(run.title)}</span></a></li>`,
          )
          .join('')}</ul>`
      : '<p class="empty">No fixture runs yet.</p>';
  return layout({
    title: 'Foundry',
    body: `<main>
      <section class="hero">
        <p class="kicker">software factory</p>
        <h1>A spec goes in. A verified patch comes out.</h1>
        <p class="lede">Deterministic mock; the hosted demo does not run test commands or open a PR.</p>
        <div class="actions">
          <a class="button" href="/demo">Run a fixture</a>
          <a class="button ghost" href="/runs">Fixture runs</a>
        </div>
      </section>
      <section class="grid">
        <article>
          <h2>Plan</h2>
          <p>Explicit tasks become the graph. Otherwise the provider drafts one task per requirement.</p>
        </article>
        <article>
          <h2>Dispatch</h2>
          <p>Ready tasks run in parallel, up to the spec's concurrency. Dependents wait.</p>
        </article>
        <article>
          <h2>Verify</h2>
          <p>Scope and patch gates always run. The CLI can also run your test command. A reviewer model reads the diff.</p>
        </article>
      </section>
      <section>
        <div class="section-head">
          <h2>Greeting spec</h2>
          <p>The public pages run and list the greeting and rejected fixtures. Free-form specs are not accepted here.</p>
        </div>
        <div class="panel">${graph}</div>
      </section>
      <section>
        <div class="section-head"><h2>Recent runs</h2><a href="/runs">All runs</a></div>
        ${history}
      </section>
    </main>`,
  });
}

export function renderDemo(errorCode: string | null): string {
  const message = demoErrorMessage(errorCode);
  return layout({
    title: 'Demo · Foundry',
    body: `<main class="narrow">
      <p class="kicker">demo</p>
      <h1>Published fixtures</h1>
      <p class="lede">Deterministic mock; the hosted demo does not run test commands or open a PR. This form does not accept a spec. Pick a fixture. The public run list shows only these fixtures.</p>
      ${message ? `<p class="banner" role="alert">${escapeHtml(message)}</p>` : ''}
      ${PUBLIC_FIXTURES.map(
        (fixture) => `<section>
        <h2>${escapeHtml(fixture.id)}</h2>
        <p>${escapeHtml(fixture.summary)}</p>
        <pre class="code">${escapeHtml(fixture.spec)}</pre>
        <form method="post" action="/demo">
          <input type="hidden" name="fixture" value="${escapeHtml(fixture.id)}">
          <div class="actions">
            <button class="button" type="submit">Run the ${escapeHtml(fixture.id)} fixture</button>
          </div>
        </form>
      </section>`,
      ).join('')}
      <p><a class="button ghost" href="/">Cancel</a></p>
    </main>`,
  });
}

export function renderRuns(input: { runs: RunListItem[] | null; error: string | null }): string {
  const body = input.error
    ? `<p class="banner">${escapeHtml(input.error)}</p>`
    : input.runs && input.runs.length > 0
      ? `<ul class="runs">${input.runs
          .map(
            (run) => `<li><a href="/runs/${escapeHtml(run.id)}">
              <span class="${statusClass(run.status)}">${escapeHtml(run.status)}</span>
              <span class="run-title">${escapeHtml(run.title)}</span>
              <time datetime="${escapeHtml(run.createdAt)}">${escapeHtml(run.createdAt)}</time>
            </a></li>`,
          )
          .join('')}</ul>`
      : '<p class="empty">No fixture runs yet.</p>';
  return layout({
    title: 'Runs · Foundry',
    robots: 'noindex',
    body: `<main>
      <div class="section-head"><h1>Fixture runs</h1><a class="button" href="/demo">Run a fixture</a></div>
      <p class="lede">This list is the greeting and rejected fixtures only. Other specs are not stored on the public site.</p>
      ${body}
    </main>`,
  });
}

export function renderRun(state: RunState): string {
  const live = !['succeeded', 'failed', 'cancelled'].includes(state.status);
  const tasks = state.tasks
    .map(
      (
        task,
      ) => `<article class="task" data-task="${escapeHtml(task.id)}" data-status="${statusToken(task.status)}">
        <header>
          <h3>${escapeHtml(task.id)}</h3>
          <span class="${statusClass(task.status)}" data-task-status>${escapeHtml(task.status)}</span>
        </header>
        <p>${escapeHtml(task.title)}</p>
        <p class="meta-line">${escapeHtml(task.scope.join(', ') || 'no scope')}${task.dependsOn.length ? ` · after ${escapeHtml(task.dependsOn.join(', '))}` : ''}</p>
        ${task.error ? `<p class="task-error">${escapeHtml(task.error)}</p>` : ''}
        ${task.summary ? `<p class="summary">${escapeHtml(task.summary)}</p>` : ''}
      </article>`,
    )
    .join('');
  const logs = state.logs
    .slice(-80)
    .map(
      (entry) =>
        `<li><time datetime="${escapeHtml(entry.ts)}">${escapeHtml(entry.ts.slice(11, 19))}</time><span>${escapeHtml(entry.message)}</span></li>`,
    )
    .join('');
  const gates = state.gates
    .map(
      (gate) =>
        `<li><span class="${statusClass(gate.status)}">${escapeHtml(gate.status)}</span><span>${escapeHtml(gate.name)}</span><span>${escapeHtml(gate.detail)}</span></li>`,
    )
    .join('');
  const local =
    state.config.localCommands.length > 0
      ? `<p class="note">These commands are recorded and were not executed here: ${escapeHtml(state.config.localCommands.join(' · '))}. Run the spec with the CLI to execute them.</p>`
      : '';
  return layout({
    title: `${state.spec.title} · Foundry`,
    robots: 'noindex',
    refresh: live,
    poll: live ? state.id : null,
    body: `<main>
      <p class="kicker">run</p>
      <div class="run-head">
        <h1>${escapeHtml(state.spec.title)}</h1>
        <p class="${statusClass(state.status)}" data-run-status>${escapeHtml(state.status)}</p>
      </div>
      <dl class="facts">
        <div><dt>Provider</dt><dd>${escapeHtml(state.providerId)}</dd></div>
        <div><dt>Mode</dt><dd>${escapeHtml(state.mode)}</dd></div>
        <div><dt>Started</dt><dd><time datetime="${escapeHtml(state.createdAt)}">${escapeHtml(state.createdAt)}</time></dd></div>
        <div><dt>Updated</dt><dd data-updated><time datetime="${escapeHtml(state.updatedAt)}">${escapeHtml(state.updatedAt)}</time></dd></div>
      </dl>
      ${state.error ? `<p class="banner" data-run-error>${escapeHtml(state.error)}</p>` : '<p class="banner hidden" data-run-error></p>'}
      ${state.handoff ? `<p class="note">Handoff: ${escapeHtml(state.handoff.reason)}. A person needs to resolve this before another run.</p>` : ''}
      ${local}
      <section>
        <h2>Graph</h2>
        <div class="panel" data-dag>${renderDag(state.tasks)}</div>
      </section>
      <section>
        <h2>Tasks</h2>
        <div class="tasks" data-task-list>${tasks || '<p class="empty" data-empty-tasks>Waiting for the plan.</p>'}</div>
      </section>
      <section>
        <h2>Log</h2>
        <ol class="log" data-logs>${logs || ''}</ol>
        ${logs ? '' : '<p class="empty" data-empty-logs>No log lines yet.</p>'}
      </section>
      <section>
        <h2>Gates</h2>
        ${gates ? `<ul class="gates">${gates}</ul>` : '<p class="empty">Gates run after every task succeeds.</p>'}
      </section>
      <section>
        <h2>Patch</h2>
        <pre class="code">${state.patch ? escapeHtml(state.patch) : 'No patch yet.'}</pre>
      </section>
      <section>
        <h2>Report</h2>
        <pre class="code">${state.report ? escapeHtml(state.report) : 'No report yet.'}</pre>
      </section>
      <details>
        <summary>Spec</summary>
        <pre class="code">${escapeHtml(state.spec.raw)}</pre>
      </details>
    </main>`,
  });
}

export function renderNotFound(): string {
  return layout({
    title: 'Not found · Foundry',
    body: `<main class="narrow"><h1>Not found</h1><p class="lede">That page or run does not exist.</p><a class="button" href="/">Back home</a></main>`,
  });
}

export function renderUnavailable(
  message = 'Run history is not reachable. Apply the D1 migration and try again.',
): string {
  return layout({
    title: 'Unavailable · Foundry',
    body: `<main class="narrow"><h1>Unavailable</h1><p class="lede">${escapeHtml(message)}</p></main>`,
  });
}

function renderDag(tasks: readonly TaskState[]): string {
  if (tasks.length === 0) return '<p class="empty">The graph appears once the plan exists.</p>';
  const layout = layoutTasks(tasks, {
    nodeWidth: 210,
    nodeHeight: 68,
    gapX: 52,
    gapY: 18,
    pad: 12,
  });
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const edges = layout.edges
    .map((edge) => {
      const from = layout.nodes.find((node) => node.id === edge.from);
      const to = layout.nodes.find((node) => node.id === edge.to);
      if (!from || !to) return '';
      const x1 = from.x + layout.nodeWidth;
      const y1 = from.y + layout.nodeHeight / 2;
      const x2 = to.x;
      const y2 = to.y + layout.nodeHeight / 2;
      const mid = (x1 + x2) / 2;
      return `<path d="M ${num(x1)} ${num(y1)} C ${num(mid)} ${num(y1)}, ${num(mid)} ${num(y2)}, ${num(x2)} ${num(y2)}"></path>`;
    })
    .join('');
  const nodes = layout.nodes
    .map((node) => {
      const task = byId.get(node.id);
      const status = statusToken(task?.status ?? 'pending');
      return `<g data-node="${escapeHtml(node.id)}" data-status="${status}" transform="translate(${num(node.x)} ${num(node.y)})">
        <rect width="${layout.nodeWidth}" height="${layout.nodeHeight}" rx="12"></rect>
        <text class="node-id" x="14" y="26">${escapeHtml(clip(node.id, 24))}</text>
        <text class="node-title" x="14" y="48">${escapeHtml(clip(task?.title ?? node.id, 28))}</text>
      </g>`;
    })
    .join('');
  return `<svg width="${num(layout.width)}" height="${num(layout.height)}" viewBox="0 0 ${num(layout.width)} ${num(layout.height)}" role="img" aria-label="Task graph">${edges}${nodes}</svg>`;
}

function layout(input: {
  title: string;
  body: string;
  refresh?: boolean;
  poll?: string | null;
  robots?: string;
}): string {
  const poll = input.poll ? ` data-poll data-run-id="${escapeHtml(input.poll)}"` : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(input.title)}</title>
  <meta name="description" content="Foundry turns a markdown feature spec into a task graph, agent work, and a verified patch.">
  ${input.robots ? `<meta name="robots" content="${escapeHtml(input.robots)}">` : ''}
  ${input.refresh ? '<meta http-equiv="refresh" content="2">' : ''}
  <link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.bunny.net">
  <link rel="stylesheet" href="https://fonts.bunny.net/css?family=ibm-plex-sans:400,500,600|ibm-plex-mono:400,500">
  <link rel="stylesheet" href="/assets/app.css">
</head>
<body${poll}>
  <div class="bar"></div>
  <header class="site">
    <a class="brand" href="/"><img src="/assets/mark.svg" width="18" height="18" alt=""> foundry</a>
    <nav>
      <a href="/runs">Runs</a>
      <a href="/demo">Demo</a>
    </nav>
  </header>
  ${input.body}
  <footer class="site">
    <a href="https://codebyben.dev">codebyben.dev</a>
    <a href="https://github.com/benslamahassen/foundry">GitHub</a>
  </footer>
  <script src="/assets/app.js" defer></script>
</body>
</html>`;
}

function statusClass(status: string): string {
  return `status ${statusToken(status)}`;
}

function statusToken(status: string): string {
  return STATUSES.has(status) ? status : 'unknown';
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function num(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.round(value * 100) / 100);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
