---
name: hunt
description: Hunt for real bugs in the riskiest code codeistory finds - functions with past fixes, branches no test takes, recent untested changes - and report only bugs proved by a failing test.
argument-hint: "[app] [--limit N]"
---

You are looking for real bugs, not opinions. A finding counts only when a failing test proves it. Use the
`codeistory` MCP tools, the Read tool, and the project's own test runner.

## Pick targets from the index

1. Call `index`, then `hunt_targets` (with the app if the user named one, `limit` 10). Each target comes with
   the facts that ranked it: past fixes, branch outcomes no test takes, no tests, callers, recent changes.
2. Pick up to `--limit` (default 5), preferring targets with several reasons. Call `show` and `flow` (depth 1)
   on each to see its history and exactly which branches are untested.
3. Call `siblings` with no class. Each result is a class that ignores something most classes like it handle, a bug
   coverage can't show. With a base class's name it shows the whole family: look down each row for the odd one
   out, and ask what happens when that event reaches it.
4. Say which targets you picked and why, in one line each.

## For each target

1. Read its flow (`flow`, depth 1) and its code. Form one concrete hypothesis: an input and the wrong result.
2. Write a **failing test** for it in the project's test framework, on a scratch branch or in a scratch test
   file - never on the user's main branch, and never edit the code under test.
3. Run the test. It counts only if it fails **for the reason you stated** (read the failure message).
4. If it passes, or fails for another reason, discard the hypothesis and say so. Don't stretch it.

## When everything looks tested

For a function whose tests pass and cover it, find what they don't check: run, in the shell,
`cis noticed <function> --test "<the command for its tests>"` (`npx -y github:vodoman123/codeistory noticed …` when
`cis` isn't installed). It turns each decision round in a copy of the repo and
lists the ones no test notices. Each is a gap in the tests, not a bug: form a hypothesis about that decision and
prove it as above.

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
