# Foundry

A markdown feature spec goes in. A task graph, parallel agent work, verification gates, and a PR-ready patch come out.

Foundry is an open-source software factory: the control loop that turns a written change into reviewed code. The interesting part is not a single prompt. It is the plan, the scheduling, the gates, and a provider interface you can replace. The public demo runs that loop with a deterministic mock provider, so anyone can watch a run without an API key.

Live demo: [https://foundry.codebyben.dev](https://foundry.codebyben.dev)

## Architecture

```mermaid
flowchart LR
  spec["Markdown spec"]
  ui["Worker UI and API"]
  cli["foundry CLI"]
  actor["Run Durable Object"]
  core["Core engine"]
  providers["mock / OpenAI-compatible / Anthropic"]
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

The domain engine in `@foundry/core` has no I/O of its own. The CLI is the execution plane: it writes a workspace and runs command gates. The Worker is the control plane: one Durable Object per run, D1 for the list you can query, and a server-rendered UI. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quickstart

Requires Node 22.6 or newer and pnpm 10.

```bash
pnpm install
pnpm run build
pnpm foundry demo
```

`demo` forces the mock provider and writes `.foundry/runs/<id>/` with `workspace/`, `patch.diff`, and `report.md`. The greeting spec's `node --test` gate runs for real.

```bash
pnpm foundry plan examples/greeting/SPEC.md
pnpm foundry run examples/greeting/SPEC.md --provider mock
pnpm dev   # http://localhost:8787
```

A spec can name its own tasks, or only its requirements. Explicit tasks become the graph. Otherwise the selected provider drafts one task per requirement. The mock provider implements a small acceptance DSL, documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Live providers read `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` from the environment. The hosted site never accepts a key.

## Cloudflare resources

Local `pnpm dev` provisions a local D1 database and applies `migrations/`. No id is committed in this repo, because one has not been created yet.

Create the remote database once, from a machine logged in to the Cloudflare account that owns `codebyben.dev`:

```bash
bash scripts/setup-cloudflare.sh
```

The script runs `wrangler d1 create foundry`, records the UUID with `scripts/write-d1-id.mjs`, and applies migrations locally and remotely. Commit the `database_id` it writes into `wrangler.jsonc`. That id is not a secret. Later deploys must keep it, or Wrangler can provision a second database and GitHub Actions will not write the new id back.

Then add these repository secrets and push to `main`:

| Secret                  | Used for                                                    |
| ----------------------- | ----------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Workers deploy, D1 migrations, and the `codebyben.dev` zone |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns the Worker                            |

`.github/workflows/deploy.yml` deploys with `cloudflare/wrangler-action` and then runs `wrangler d1 migrations apply foundry --remote`. If either secret is missing, the workflow logs a skip and exits successfully.

The Worker route is `foundry.codebyben.dev` with `custom_domain: true`. Deploy fails if that zone is not on the same account. `workers_dev` is also enabled, so the `*.workers.dev` hostname comes up either way.

Token permissions that are sufficient: Workers Scripts edit, D1 edit, and zone read/edit on `codebyben.dev` for the custom domain. Do not put provider API keys in the Worker. The public site constructs only the mock provider.

## Design decisions

**A pure engine, two hosts.** Scheduling, diffs, the mock coder, and the provider protocol are testable without Workers or a network. The CLI and the Worker are adapters.

**Durable Objects, not Workflows.** A run is one actor: storage, an alarm for resume, and a single pump. Workflows are a better fit once a run should outlive an isolate for minutes and fan out as steps. That is on the roadmap. The object model is the smaller one that already resumes.

**The hosted demo does not run shell commands.** Workers cannot safely `spawn` a visitor's command, and they must not `eval` generated code. The hosted gates are scope, patch round-trip, and the mock review. Command lines from the spec are stored on the report as not executed. The CLI runs them, unsandboxed, as an executable plus arguments with `shell: false`.

**The mock provider is a heuristic, not a fake LLM.** Explicit tasks skip planning. Implementation accepts a tiny function DSL and emits `.mjs` that `node --test` can run. It is deterministic so CI and the public site need no keys. It is not a substitute for a model on an arbitrary spec: unsupported acceptance fails the task.

**Public runs are public.** The demo stores the spec, logs, and patch so the UI can show them. Do not submit secrets. The API accepts only `{"spec":"..."}`. Provider, base URL, and command fields in that JSON are rejected. Requests are rate-limited per hashed client address.

**No invented history.** The run list shows runs that actually happened in this database. There are no sample users, quotes, or counts baked into the page.

## Roadmap

- Closed-loop repair: a failed gate should schedule a follow-up task instead of ending the run.
- Cloudflare Workflows for runs that need durable, multi-minute steps.
- A sandbox for hosted command gates, instead of skipping them.
- Opening the patch as a GitHub pull request from the CLI.
- Streaming logs, rather than a one-second poll.

## License

MIT. See [LICENSE](LICENSE).

[codebyben.dev](https://codebyben.dev) · [GitHub](https://github.com/benslamahassen/foundry)
