# Contributing

Foundry is TypeScript, pnpm, and Vitest. Node 22.6 or newer.

```bash
pnpm install
pnpm run build
pnpm test
pnpm run lint
pnpm run typecheck
pnpm run format:check
```

`pnpm dev` builds, applies the local D1 migration, and starts Wrangler.

## Layout

- `packages/core` — the engine. Keep it free of network, disk, and Worker APIs. New behavior needs a test that would fail if the behavior were faked.
- `packages/cli` — arguments, the disk workspace, and process spawning.
- `apps/worker` — the UI, the run actor, and the rate limiter.
- `migrations` — D1 SQL. Don't edit a migration that has been applied; add the next one. `0002_fixture.sql` marks which rows the public site may list. `scripts/purge-non-fixture.sh` deletes the rest from D1 `foundry`.
- `examples/greeting` — the success fixture. It must match `SAMPLE_SPEC` in `packages/core/src/demo.ts`.
- `examples/rejected` — the handoff fixture. It must match `REJECTED_SPEC` in `packages/core/src/demo.ts`.
- `examples/counter` — a live-provider checkout. Seed it with `--base examples/counter`.
- `foundry.config.json` — optional CLI provider defaults and custom endpoints. Do not commit API keys.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/), short subject, two phrases at most. Example: `feat: add foundry software factory`.

## Worker types

After a change to `wrangler.jsonc`, regenerate and commit the types:

```bash
pnpm exec wrangler types apps/worker/worker-configuration.d.ts
```

Do not hand-write `Env`. Do not commit a guessed `database_id`. Use `scripts/setup-cloudflare.sh` when you have an account.

## Pull requests

Explain the behavior change and how you tested it. CI runs lint, typecheck, test, and format check. Don't add metrics, testimonials, or secrets.
