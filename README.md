# Foundry

## In the release path

This tool has one job on the [release path](https://codebyben.dev/path): Stop when review rejects required text. Foundry is the spec stage. Before it: Baton shows the task waiting on a person. After it: AgentScope shows the diverged write. That neighbor order matches the path stages and the offline command order. The samples are scripted. No live model was scored. The combined command is `node catalog/release-path.mjs` in the codebyben.dev repository.

Foundry turns a markdown spec into a task graph, a patch, and a report. Start by inspecting a patch that meets the spec but fails review. From the repository root, use Node.js 22.6 or later to validate the example offline. No install or API key is needed.

```bash
node scripts/rejected-workflow.mjs
```

Expected output (exit 0):

```text
Valid fixture: mark-impl -> request_changes -> human_review
```

The check validates a recorded example. The patch itself failed review. Open [the workflow](examples/rejected/workflow.json) alongside [the spec](examples/rejected/SPEC.md) to see why.

- **Handoff.** The spec assigns `mark-impl` a single file, `src/marker.mjs`, and requires the marker `FIXME(foundry)`.
- **Checks.** The deterministic scope and patch checks pass. The mock reviewer rejects the required marker. The engine records `failed` and keeps the diff.
- **Human review.** Stop without automatic retries. Ask the spec owner to resolve the conflict before starting another run. Removing the marker silently would violate the spec.

The [validator](scripts/rejected-workflow.mjs) checks the fixed v1 format and exits nonzero on a mismatch. It never runs a task, command gate or model. The engine applies the same stop: a review that rejects text the spec still requires does not schedule a repair.

This Foundry-specific example takes inspiration from the [Open Factory Spec](https://www.warp.dev/open-source/open-factory-spec). It makes no compatibility claim. The hosted mock does not run test commands or open pull requests.

## A gate stops a patch

From a checkout of this repo:

```bash
pnpm install
pnpm run build
pnpm foundry run examples/rejected/SPEC.md --provider mock
```

Scope of `mark-impl`: `src/marker.mjs`.

The command exits 1 and prints:

```text
Incomplete marker  failed
provider mock
tasks 1/1
gate scope  passed
gate patch  passed
gate review  failed
  request_changes: the patch contains FIXME(foundry).
error gate review failed
handoff review rejected FIXME(foundry), which the spec still requires
```

Reviewer decision: `request_changes`. Reason: the patch contains `FIXME(foundry)`. Scope and patch gates passed. The run failed. The patch it still writes:

```diff
--- /dev/null
+++ b/src/marker.mjs
@@ -0,0 +1,4 @@
+export function marker(note) {
+  if (typeof note !== "string") throw new TypeError("note must be a string");
+  return "FIXME(foundry) " + note;
+}
```

Nothing is opened as a pull request.

## Local commands are unsandboxed

`foundry run` executes command gates on your machine. They are a bare executable plus arguments, `shell: false`, with a 120 second timeout. That is not a sandbox: `node --test` runs whatever the generated test imports. The hosted site does not run them. Read a spec before you run it.

## Fixture

```bash
pnpm foundry run examples/greeting/SPEC.md --provider mock
```

Scope of `greet-impl`: `src/greet.mjs`. Scope of `greet-test`: `test/greet.test.mjs`.

Expected output, exit 0:

```text
Greeting module  succeeded
provider mock
tasks 2/2
gate scope  passed
gate patch  passed
gate node --test  passed
gate review  passed
```

A successful run also prints `next foundry pr --out <run-dir>`. `node --test` passed on the generated files. The run directory also contains `run.json`.

The public host is [https://foundry.codebyben.dev](https://foundry.codebyben.dev). On 2026-12-19 that hostname returned HTTP 200. `GET /api/health` returned `{"ok":true,"provider":"mock"}`. The Cloudflare account lists `foundry.codebyben.dev` as a Workers custom domain for the `foundry` Worker. `workers.dev` stays disabled: the Worker subdomain is off, and a request to that hostname returned HTTP 404. The deploy job on `main` still skips when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are unset. The latest push on `main` logged that skip, so a later push does not deploy itself. The last Worker upload was 2026-12-19. The hourly cleanup cron in `wrangler.jsonc` is not installed: the Worker has no cron schedules, and this Cloudflare account is already at the Workers Free limit of 5 cron triggers. The hosted demo stays mock-only: it does not run test commands or open a pull request. The public run list currently has no fixture runs. The catalog page is [https://codebyben.dev/foundry](https://codebyben.dev/foundry).

## Live providers and a real checkout

Copy [examples/foundry.config.example.json](examples/foundry.config.example.json) to `foundry.config.json` if you want a default provider or a custom endpoint. Then:

```bash
pnpm foundry providers
export OPENAI_API_KEY=...
pnpm foundry run examples/counter/SPEC.md --provider openai --base examples/counter
pnpm foundry pr --out .foundry/runs/<id> --local
```

`examples/counter` is a tiny existing module. `--base` seeds the files in scope. The mock provider cannot implement that acceptance. `foundry providers` lists built-in ids (`openai`, `anthropic`, `groq`, `openrouter`, `together`, `fireworks`, `deepseek`, `mistral`, `xai`, `gemini`, `ollama`, `lmstudio`) and whether the matching key is set. It never prints the key.

A custom provider is an OpenAI-compatible or Anthropic endpoint in `foundry.config.json`. The CLI checks the base URL the same way it checks the built-in hosts. `foundry pr --local` applies a successful patch on a new branch and commits it. Without `--local`, the CLI pushes `origin` and opens a pull request with `gh`.

## Architecture

```mermaid
flowchart LR
  spec["Markdown spec"]
  ui["Worker UI and API"]
  cli["foundry CLI"]
  actor["Run Durable Object"]
  core["Core engine"]
  providers["mock, named providers, custom endpoints"]
  d1[("D1 run history")]
  disk["Workspace, patch, report"]

  spec --> ui
  spec --> cli
  ui --> actor
  actor --> core
  cli --> core
  core --> providers
  actor --> d1
  ui --> d1
  core --> disk
```

The domain engine in `@foundry/core` has no I/O of its own. The CLI is the execution plane: it writes a workspace and runs command gates. The Worker is the control plane: one Durable Object per run, D1 for fixture history, and a server-rendered UI. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quickstart

Requires Node 22.6 or newer and pnpm 10.

```bash
pnpm install
pnpm run build
pnpm foundry demo
```

`demo` forces the mock provider and writes `.foundry/runs/<id>/` with `workspace/`, `patch.diff`, `report.md`, and `run.json`. The greeting spec's `node --test` gate runs for real, on your machine.

```bash
pnpm foundry plan examples/greeting/SPEC.md
pnpm dev   # http://localhost:8787
```

A spec can name its own tasks, or only its requirements. Explicit tasks become the graph. Otherwise the selected provider drafts one task per requirement. Front matter may set `provider`, `concurrency` (1–8), `repairs` (0–4, default 2), and `commands`. The mock provider implements a small acceptance DSL, documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Live providers read their own key from the environment, or `FOUNDRY_API_KEY`. The hosted site never accepts a provider key.

`foundry pr --out <run-dir>` reads `run.json` from a successful run. `--local` commits on a new branch. Without `--local`, the CLI pushes `origin` and opens a pull request with `gh`. `--draft` opens that pull request as a draft. A failed run is refused unless you pass `--force`.

## Cloudflare resources

Local `pnpm dev` uses the D1 database id in `wrangler.jsonc` and applies `migrations/`.

`migrations/0002_fixture.sql` adds `runs.fixture`. Public lists only read `fixture = 1`. After you apply it, delete the rows that were stored while the demo form accepted free-form specs:

```bash
pnpm exec wrangler d1 migrations apply foundry --remote
bash scripts/purge-non-fixture.sh --remote --yes
```

The script keeps rows whose stored spec is the greeting fixture or the rejected fixture, deletes every other row, and writes `.wrangler/purge-ids.json`. That file is the body for erasing the matching Durable Objects after this revision is deployed:

```bash
pnpm exec wrangler secret put FOUNDRY_ACCESS_TOKEN
curl -sS -X POST https://foundry.codebyben.dev/api/admin/purge \
  -H "authorization: Bearer $FOUNDRY_ACCESS_TOKEN" \
  -H "content-type: application/json" \
  --data @.wrangler/purge-ids.json
```

If the token is unset, `POST /api/runs` and `POST /api/admin/purge` return 401. An hourly cron promotes fixture rows and deletes the rest, and erases those objects. Non-fixture rows are not retained.

GitHub Actions deploys only when these repository secrets are set. A docs change does not deploy the Worker.

| Secret                  | Used for                                                    |
| ----------------------- | ----------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Workers deploy, D1 migrations, and the `codebyben.dev` zone |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns the Worker                            |

`.github/workflows/deploy.yml` deploys with `cloudflare/wrangler-action` and then runs `wrangler d1 migrations apply foundry --remote`. If either secret is missing, the workflow logs a skip and exits successfully.

The checked-in Worker route is `foundry.codebyben.dev` with `custom_domain: true`, and `workers_dev` is true in `wrangler.jsonc`. The Worker currently on the account has `workers.dev` disabled. On 2026-12-19 `foundry.codebyben.dev` was listed among the account's Workers custom domains and returned HTTP 200.

Do not put provider API keys on the Worker. The public site constructs only the mock provider. `FOUNDRY_ACCESS_TOKEN` is a Worker secret, not a GitHub secret.

## Design decisions

**A pure engine, two hosts.** Scheduling, diffs, the mock coder, and the provider protocol are testable without Workers or a network. The CLI and the Worker are adapters.

**Durable Objects, not Workflows.** A run is one actor: storage, an alarm for resume, and a single pump. Workflows are a better fit once a run should outlive an isolate for minutes and fan out as steps. That is on the roadmap.

**The hosted demo does not run shell commands or open a PR.** Workers do not `spawn` a visitor command and do not `eval` generated code. Hosted gates are scope, patch round-trip, and the mock review. Command lines from the fixture are recorded as not executed.

**Public pages are fixture-only.** `/demo` runs the greeting spec or the rejected spec and ignores any other spec. `/runs` and `GET /api/runs` list `fixture = 1` only. A run whose spec is not a published fixture is not shown. Free-form `POST /api/runs` requires `Authorization: Bearer` matching `FOUNDRY_ACCESS_TOKEN`. A warning is not the control.

**Repair, then a person.** A failed task, command gate, or review can schedule a bounded repair. The default budget is 2 extra attempts. `repairs: 0` in the spec turns that off. If review rejects text the spec still requires, the run stops and records a handoff. It does not strip the requirement to get an approve.

**The mock provider is a heuristic, not a fake LLM.** Explicit tasks skip planning. Implementation accepts a tiny function DSL and emits `.mjs` that `node --test` can run. Unsupported acceptance fails the task.

**No invented history.** The run list shows fixture runs stored in this database. There are no sample users, quotes, or counts baked into the page.

## Roadmap

- Cloudflare Workflows for runs that need durable, multi-minute steps.
- A sandbox for hosted command gates, instead of skipping them.
- Streaming logs, rather than a one-second poll.

## License

MIT. See [LICENSE](LICENSE).

[codebyben.dev](https://codebyben.dev) · [GitHub](https://github.com/codebyben001/foundry)
