# Architecture

Foundry is a pipeline with a pure middle. A feature spec enters as markdown. The engine produces a task DAG, runs ready tasks through a provider, checks the workspace, and emits a unified diff plus a markdown report.

## Planes

| Piece             | Role                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `@foundry/core`   | Spec grammar, DAG, diff/apply, provider interface, mock coder, gates, report. No runtime dependencies. |
| `foundry` CLI     | Disk workspace, process spawning, provider credentials from the environment.                           |
| `@foundry/worker` | HTTP, server-rendered UI, one Durable Object per run, D1 history, per-address rate limits.             |

The Worker imports the same `executeRun` the CLI does. Hosted mode passes `MockProvider`, an in-memory workspace, and `commandRunner: null`.

## Spec

Optional YAML-like front matter: `title`, `concurrency` (1–8), `provider` (a lowercase slug: a built-in id or a custom id from `foundry.config.json`), `repairs` (0–4), and `commands` as an indented list. Unknown keys are errors. Sections are `## Context`, `## Requirements` (bullets), and `## Tasks`. The hosted Worker still runs the mock provider even when a spec names another provider.

A task is `### id: title` with `- depends:`, `- scope:`, and `- acceptance:`. Ids match `^[a-z][a-z0-9-]{0,48}$`. A scope is an exact relative file or `dir/**`. Globs with `*`, `?`, or braces are rejected. Overlapping scopes must be ordered by a dependency. Cycles and unknown dependencies are rejected.

If the spec has no tasks, the provider drafts them. The hosted planner is the mock, which emits one task per requirement bullet.

## Scheduling

`readyTaskIds` returns pending tasks whose dependencies succeeded. The engine takes a batch of size `concurrency`, marks them running, persists, and awaits the batch. A failed task is retried while the repair budget remains. After the budget is gone, dependents become `blocked`. Independent tasks still finish. The run then fails, skips gates, and still writes a patch of whatever landed.

A failed command or review gate can add a `repair-N` task whose scope is the original task scopes. The repair prompt includes the gate detail and the original acceptance. The budget is `repairs` in the spec, `--repairs`, or 2. Scope and patch failures do not repair. If the review detail cites text that still appears in a task acceptance, the engine records a handoff and stops. That is the rejected-marker case.

Crash resume resets tasks left in `running` back to `pending` and rebuilds an empty workspace from succeeded task changes. The Durable Object sets an alarm so a dead isolate is resumed. The in-memory pump is shared by `waitUntil` and the alarm so they do not double-run.

## Providers

`LlmProvider.complete({ messages, temperature, maxTokens, responseFormat })`.

| Id              | Transport                                                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mock`          | Heuristic. No network. A repair re-emits the original mock tasks.                                                                                                                        |
| `openai`        | `POST {base}/chat/completions` with a bearer token. Default base `https://api.openai.com/v1`, model `gpt-4o-mini`.                                                                       |
| `anthropic`     | `POST https://api.anthropic.com/v1/messages` with `x-api-key` and `anthropic-version: 2023-06-01`. Default model `claude-sonnet-4-5`. Model ids change; override with `ANTHROPIC_MODEL`. |
| other built-ins | Groq, OpenRouter, Together, Fireworks, DeepSeek, Mistral, xAI, Gemini, Ollama, and LM Studio use the OpenAI-compatible transport with their own base URL and key env var.                |
| custom          | `foundry.config.json` can add another `openai` or `anthropic` endpoint. The CLI rejects private and metadata URLs. Loopback is allowed on the CLI.                                       |

The CLI accepts `http://localhost` (and other loopback hosts) for OpenAI-compatible servers, including Ollama and LM Studio. Other base URLs must be `https`, without credentials, query, or hash, and must not be a metadata, private, or link-local address. DNS rebinding is not defeated: the CLI checks the URL text, not the address it later resolves to. The Worker never calls a user-supplied URL.

Prompts use `foundry.plan.v1`, `foundry.implement.v1`, and `foundry.review.v1`, with a JSON payload between `<foundry-payload>` markers. Invalid JSON fails the task or the review gate.

### Mock DSL

Implementation acceptance:

```text
export function greet(name: string): string
return "Hello, {name}"
throw Error("name is required") when name is empty
```

Only string parameters and a string return. Templates cannot contain `$`, backticks, or backslashes. The generated file is `.mjs`.

Test acceptance:

```text
test export greet from ../src/greet.mjs
case greet(["Ada"]) is "Hello, Ada"
case greet([" "]) throws
```

Imports must stay inside the workspace. A task whose acceptance is not this DSL, and that is not a single exact file, fails. The review mock approves a patch that contains `+++ ` and does not contain `FIXME(foundry)`.

## Gates

Order: scope, patch, command gates (CLI only), review.

- **Scope.** Every changed path matches some task scope, and the run changed something.
- **Patch.** The unified diff rebuilds to the same text and applies back onto the base.
- **Command.** CLI only. `splitCommand` rejects newlines, unclosed quotes, and shell metacharacters. The executable must be a bare name (`node`, `pnpm`), never a path. `spawn` uses `shell: false`. Timeout is 120 seconds. A non-zero exit can schedule a repair while the budget remains. After the budget is gone, the run fails and keeps the patch.
- **Review.** The provider returns `{ "verdict": "approve" | "request_changes", ... }`.

Hosted config copies command lines into `localCommands` and does not create command gates. The report says they were not executed.

`--dry-run` uses a memory workspace, skips command gates, and still writes `patch.diff` and `report.md`.

## Diffs

Line LCS, capped at 500 lines per file. Headers are `--- a/path` / `+++ b/path` or `/dev/null`. Hunks use standard `@@` ranges. The patch is base versus the final workspace, not a concatenation of per-task diffs. Files are normalized to `\n` and a trailing newline.

`--base` copies files that match the planned scopes (at most 40, 64KB each) after planning. Symlinks, `node_modules`, `.git`, and dotfiles are skipped.

## Worker data

`RunActor` keeps the full `RunState` in Durable Object storage. `start` inserts it inside a storage transaction so a retried start cannot launch a second pump. Each persist writes the object, then upserts D1. The `fixture` column is 1 only when `spec.raw` is the greeting fixture or the rejected fixture. Public queries filter on that column. Statements are kept under the D1 size limit by shrinking the indexed copy (drop the raw spec, truncate a huge patch). The run page prefers the object, then refuses the response unless the caller is authorized or the spec is the greeting fixture or the rejected fixture. A deleted D1 row does not make a leftover object public.

Retention: non-fixture rows are not kept. The hourly cron promotes rows whose stored spec is the greeting fixture or the rejected fixture and deletes the others, erasing those objects. `scripts/purge-non-fixture.sh` does the D1 half immediately. `POST /api/admin/purge` does both, and accepts `{"ids":[...]}` so objects can be erased after the rows are already gone.

`RateLimiter` is one SQLite object per hashed address and bucket (`run` or `read`), not one global object. The raw address is not stored. Production limits: 6 run creates per hour and 120 reads per minute, keyed by `CF-Connecting-IP`, which Cloudflare sets and overwrites. Requests to a loopback host, and requests without that header, use a much higher limit so `wrangler dev` stays usable. Do not treat a missing header as an anonymity feature in production; the edge sets it and the public hostname is not loopback.

Public endpoints:

| Method | Path                               | Who                                            | Body                                                                             |
| ------ | ---------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET`  | `/`, `/demo`, `/runs`, `/runs/:id` | public, fixture runs only                      | HTML                                                                             |
| `POST` | `/demo`                            | public                                         | form field `fixture` set to `greeting` or `rejected`; a `spec` field is rejected |
| `GET`  | `/api/health`                      | public                                         | `{ "ok": true, "provider": "mock" }`                                             |
| `GET`  | `/api/runs`, `/api/runs/:id`       | public, fixture runs only                      | JSON                                                                             |
| `POST` | `/api/runs`                        | `Authorization: Bearer` `FOUNDRY_ACCESS_TOKEN` | exactly `{ "spec": "..." }`                                                      |
| `POST` | `/api/admin/purge`                 | same bearer token                              | empty, or `{ "ids": ["..."] }`                                                   |

Run ids are UUID v4. HTML is escaped. The content security policy allows scripts only from this origin, and the only script is `/assets/app.js`, which updates the page through `textContent`.

## Why these tradeoffs

A Workflow would persist every step in the platform's runner and retry it with the platform's semantics. The factory's hard part right now is the plan and the gates, which are pure and already resumable. An actor with an alarm is enough to show that, and it keeps local tests on the same function the site calls. Moving the pump into a Workflow later does not change the engine.

Skipping hosted commands is a security boundary, not a missing feature flag. Generated code and visitor commands do not run on the isolate. The CLI is where a command gate is real, because the person who typed `foundry run` is the person whose machine it is.
