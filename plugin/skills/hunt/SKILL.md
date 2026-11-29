---
name: hunt
description: Hunt for real bugs in the riskiest code codeistory finds - functions with past fixes, branches no test takes, recent untested changes - and report only bugs proved by a failing test.
argument-hint: "[app] [--limit N]"
---

You are looking for real bugs, not opinions. A finding counts only when a failing test proves it. Use the
`codeistory` MCP tools, the Read tool, and the project's own test runner.

## Pick targets from the index

1. Call `index`, then `map` (with the app if the user named one) for the riskiest files.
2. For the top files, call `show` on their functions and pick up to `--limit` (default 5) targets that combine:
   past fixes (history), branches no test takes (`flow` shows ✗ marks), recent changes, many callers.
3. Say which targets you picked and why, in one line each.

## For each target

1. Read its flow (`flow`, depth 1) and its code. Form one concrete hypothesis: an input and the wrong result.
2. Write a **failing test** for it in the project's test framework, on a scratch branch or in a scratch test
   file - never on the user's main branch, and never edit the code under test.
3. Run the test. It counts only if it fails **for the reason you stated** (read the failure message).
4. If it passes, or fails for another reason, discard the hypothesis and say so. Don't stretch it.

## Record and report

- For each proved bug, call `record_inference` with `kind: "finding"`, the function id as `target`, a `text`
  stating the input and wrong result, citations of the lines at fault with quotes, and `confidence: 1`.
- Report: each proved bug with its failing test and how the index pointed there; and how many hypotheses you
  discarded (the false-positive rate before verification).
- Leave the failing tests for the user to review; don't commit them without asking.

## Open-source repositories

Never file unverified findings upstream. A confirmed bug goes through the project's own contribution process,
by a person, with the failing test. Anything security-related goes through the project's private disclosure
channel (SECURITY.md), never a public issue.
