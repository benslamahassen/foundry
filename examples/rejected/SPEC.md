---
title: Incomplete marker
---

# Incomplete marker

## Context

One task. The patch contains the reviewer's blocking marker, so the review gate stops the run and still keeps the diff.

## Tasks

### mark-impl: Write the marker

- depends:
- scope: src/marker.mjs
- acceptance: |
  export function marker(note: string): string
  return "FIXME(foundry) {note}"
