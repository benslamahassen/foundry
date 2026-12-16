#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm is required" >&2
  exit 1
fi

if grep -q '"database_id"' wrangler.jsonc; then
  echo "database_id is already set in wrangler.jsonc"
else
  echo "Creating D1 database 'foundry'..."
  if ! output="$(pnpm exec wrangler d1 create foundry 2>&1)"; then
    printf '%s\n' "$output" >&2
    echo "If the database already exists, copy its id from 'pnpm exec wrangler d1 list' and run:" >&2
    echo "  node scripts/write-d1-id.mjs <database-uuid>" >&2
    exit 1
  fi
  printf '%s\n' "$output"
  id="$(printf '%s\n' "$output" | sed -n 's/.*database_id = "\([0-9a-fA-F-]\{36\}\)".*/\1/p' | head -n 1)"
  if [[ -z "$id" ]]; then
    id="$(printf '%s\n' "$output" | sed -n 's/.*"database_id": "\([0-9a-fA-F-]\{36\}\)".*/\1/p' | head -n 1)"
  fi
  if [[ -z "$id" ]]; then
    echo "Created the database but could not parse its id. Paste it with scripts/write-d1-id.mjs." >&2
    exit 1
  fi
  node scripts/write-d1-id.mjs "$id"
fi

echo "Applying migrations locally..."
pnpm exec wrangler d1 migrations apply foundry --local
echo "Applying migrations to the remote database..."
pnpm exec wrangler d1 migrations apply foundry --remote
echo "Done. Commit wrangler.jsonc if a database_id was added."
