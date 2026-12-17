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

export function normalizeSpecText(markdown: string): string {
  return markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function isFixtureSpec(markdown: string): boolean {
  return normalizeSpecText(markdown) === normalizeSpecText(SAMPLE_SPEC);
}
