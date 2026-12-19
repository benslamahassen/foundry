---
title: Counter module
provider: openai
commands:
  - node --test
---

# Counter module

## Context

A tiny existing module. Seed the checkout with `--base examples/counter`, then let a live provider edit the files in scope. The mock provider cannot implement this acceptance.

## Requirements

- Read the current count.
- Increment the count by one.

## Tasks

### counter-impl: Implement increment

- depends:
- scope: src/counter.mjs
- acceptance: Export increment(count) that returns count + 1 for a finite number and throws TypeError otherwise. Keep the existing module style.

### counter-test: Test increment

- depends: counter-impl
- scope: test/counter.test.mjs
- acceptance: Cover increment(1) is 2, increment(0) is 1, and a non-number throws.
