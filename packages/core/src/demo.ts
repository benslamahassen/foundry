export const SAMPLE_SPEC = `---
title: Greeting module
commands:
  - node --test
---

# Greeting module

## Context

A greeting function used to show Foundry planning a task graph, writing files, and verifying them.
The CLI runs the spec's command in the workspace. The hosted demo uses the same spec and does not run shell commands.

## Requirements

- Greet a person by name.
- Reject an empty name.

## Tasks

### greet-impl: Implement greet

- depends:
- scope: src/greet.mjs
- acceptance: |
  export function greet(name: string): string
  return "Hello, {name}"
  throw Error("name is required") when name is empty

### greet-test: Test greet

- depends: greet-impl
- scope: test/greet.test.mjs
- acceptance: |
  test export greet from ../src/greet.mjs
  case greet(["Ada"]) is "Hello, Ada"
  case greet([" "]) throws
  case greet([""]) throws
`;

export const REJECTED_SPEC = `---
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
`;

export type FixtureId = 'greeting' | 'rejected';

export const PUBLIC_FIXTURES: readonly { id: FixtureId; spec: string; summary: string }[] = [
  {
    id: 'greeting',
    spec: SAMPLE_SPEC,
    summary: 'Plan, write, and approve the greeting module.',
  },
  {
    id: 'rejected',
    spec: REJECTED_SPEC,
    summary: 'Keep the patch when review conflicts with the spec.',
  },
];

export function normalizeSpecText(markdown: string): string {
  return markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function fixtureIdFor(markdown: string): FixtureId | null {
  const normalized = normalizeSpecText(markdown);
  for (const fixture of PUBLIC_FIXTURES) {
    if (normalizeSpecText(fixture.spec) === normalized) return fixture.id;
  }
  return null;
}

export function publicFixtureSpec(id: string | null | undefined): string | null {
  if (!id) return SAMPLE_SPEC;
  return PUBLIC_FIXTURES.find((fixture) => fixture.id === id)?.spec ?? null;
}

export function isFixtureSpec(markdown: string): boolean {
  return fixtureIdFor(markdown) !== null;
}
