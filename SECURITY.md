# Security

## Reporting

Report a vulnerability privately through [GitHub security advisories](https://github.com/codebyben001/foundry/security/advisories/new) for this repository. Please include a reproduction and the version or commit. Do not open a public issue for an unfixed vulnerability.

## Hosted demo

`https://foundry.codebyben.dev` is the intended public demo. The controls below describe that Worker. They do not mean the hostname is currently reachable.

- It constructs only `MockProvider`. A Worker secret cannot switch it onto a visitor-supplied model or URL.
- `/demo` and `/runs` are fixture-only. The form does not accept a spec. `POST /demo` runs the greeting fixture or the rejected fixture, or rejects the body when a `spec` field is present and is not one of those fixtures. `GET /runs` and `GET /api/runs` return rows with `fixture = 1` only.
- A run that is not a published fixture is not shown on the public pages, including when the Durable Object still has it. The response is the same 404 as a missing id.
- `POST /api/runs` accepts exactly `{"spec":"..."}` and requires `Authorization: Bearer` matching the `FOUNDRY_ACCESS_TOKEN` Worker secret. If that secret is unset, the route returns 401. Those runs are omitted from the public list and are deleted by the hourly retention job.
- Non-fixture rows are not retained. `scripts/purge-non-fixture.sh` deletes them from D1. `POST /api/admin/purge` with the same bearer token erases the matching Durable Objects. Apply `migrations/0002_fixture.sql` before the script.
- Command lines in the fixture are recorded and are not executed.
- Bodies are capped. Specs are capped. Task counts are capped.
- Run creation is rate-limited to 6 per hour per client address. Reads are limited to 120 per minute. The address is hashed and not stored. Requests to a loopback host, and requests without `CF-Connecting-IP`, use a higher limit so local development works. Cloudflare overwrites that header on the public edge, and the public hostname is not loopback.
- Responses set `nosniff`, `no-referrer`, `DENY` framing, a locked-down permissions policy, and a content security policy with no inline scripts. HTML is escaped. Error query parameters are an allowlist, not reflected text.
- Redirects are relative paths on this host.
- SQL uses bound parameters. Durable Object ids are UUID v4.

## CLI

The CLI runs on your machine, as you.

- Command gates are unsandboxed. They are a bare executable plus arguments, `shell: false`, with a timeout. They are still your process: `node --test` can run whatever the generated tests import. Review a spec before you run it with a live provider, the same way you would review a script.
- `--base` reads files under that directory that match task scopes, skipping symlinks, dotfiles, `node_modules`, and files over 64KB. Don't point it at a directory you would not want copied into the run.
- Writes use `O_NOFOLLOW` and refuse symlink parents. This is best-effort against a workspace that already contains links. The default output directory is a fresh `.foundry/runs/<id>/workspace`.
- Provider base URLs must be `https` except loopback `http` for OpenAI-compatible local servers. Private, link-local, and metadata addresses are rejected. The check is on the URL, not on DNS resolution, so a name that resolves to a private address after the check is a remaining gap. Prefer the default hosts.
- Logs and command output pass through a redactor for common key prefixes and `Authorization` headers. Don't rely on it as the only control. The `--json` summary does not print the API key.

## What this is not

Foundry does not sandbox a model. A live provider can return any text the mock DSL accepts, or fail. The patch gate checks that the diff applies. It does not decide that the change is safe to merge.
