# How codeistory reads a codebase

**Code builds the map. AI reads only what the map points to.**

Code can read the *structure* of a codebase completely and exactly, but not its *meaning*. So codeistory
uses plain code (parsing, git, test reports) to map every file and keep the map current, and leaves meaning
to a model that reads only the few places the map says matter. This file explains that split, because most
design choices in the repo follow from it.

## What code does exactly

These are facts, and codeistory treats them as facts:

- **Syntax.** Every function, class, call, import and doc comment in every file. tree-sitter has grammars
  for over 100 languages and gives the same answer every run (`src/parse.ts`).
- **History.** Every change, author, date and diff, from git (`src/gitlog.ts`, `src/replay.ts`).
- **Test results.** Which lines ran, from the LCOV or Cobertura reports a test run already writes
  (`src/coverage.ts`). Who owns what, from CODEOWNERS (`src/owners.ts`).

## What code does approximately

- **Which function a call reaches.** codeistory matches calls by name: same file, then an imported module,
  then the only function in the repo with that name. Ambiguous names stay unlinked rather than guessed
  (`src/links.ts`). Compilers do this exactly from types (the TypeScript compiler, pyright for Python), which
  is the next step up in precision and still needs no AI (#7).
- **What even a compiler can't see.** Dependency injection, reflection, `eval`, generated code, and calls
  between services over HTTP or queues. Those need runtime data such as traces and spans, which is where
  incident and telemetry work comes in (#14).

## What code can't do

- **Intent:** what a function is for, and why it exists.
- **Correctness against a goal:** whether a change does what its ticket asked, or does more.
- **Whether a doc is accurate:** code can tell a doc names a function that no longer exists. It can't tell
  the README says "retries 3 times" while the code retries 5.
- **Summaries:** a plain-language explanation of a module.

These need a model reading the code.

## Why AI stays out of the core

- **Reproducible.** Same input, same output. The backtest that decides whether review lanes work (#4) only
  means something if the card for a past PR comes out the same every time.
- **Cheap and fast.** Replaying 2,347 commits of hono takes 28 seconds with no model calls. A model call per
  function per commit would cost real money on a monorepo, and would be slow.
- **Checkable.** "No tests: no test file calls `serveStatic`" can be verified by anyone. A model's opinion
  can't.
- **Private.** The index never sends code anywhere.

## Where AI comes in

Only on what the map selects, never the whole repo:

- **The 2–3 "where to look" functions on a PR**, with their tests, history, owners and past fixes already
  attached as context. A model reads a few hundred lines instead of millions.
- **Why records (#11).** When a change has no ticket, incident or PR text to explain it, a model drafts the
  reason, marked *inferred*.
- **Meaning-level checks** such as a doc that contradicts the code, or a change that goes beyond its ticket.
- **Coding agents, through MCP (#10).** The tool serves agents rather than calling one: an agent asks
  codeistory what matters before editing, instead of searching the repo.

Lane weights will be fitted from data once the backtest and incident data exist. That is a small statistical
model whose weights can be read, not a language model.

## How we close the gaps

Each gap in "What code can't do" has a plan, and each step is an issue. Where plain code can do part of the
job, it goes first and decides what the model reads.

| Gap | Plain code first | Then a model, on what code selected | Issues |
|---|---|---|---|
| Intent | collect every change to the function from the change map, with its commit, PR and ticket text | summarize what those sources say, citing them; guess from code alone only when there are none, marked *inferred* | #20, #19 |
| Correctness against the ticket | list what changed (`cis card`, #2) and link the ticket (#19) | match criteria to changed functions both ways: *beyond the ticket*, *not addressed*; shown as reviewer questions | #21 |
| Doc accuracy | flag docs whose linked functions changed after the doc, or that name removed functions | check the flagged pairs' specific claims against the code; report only with both lines quoted | #17, #18 |
| Summaries | fill in facts (tests, owners, hotspots) from the map; regenerate only the changed path | write the explanation, bottom-up from functions to files to modules, lazily | #22 |

Every model step goes through one shared component (#16) that enforces the rules below: context from the
map, structured output whose cited lines are checked by code, results cached by content, output labelled
*inferred*, a budget, and a user-chosen model that is off by default. No AI output reaches the card until it
passes its bar on the backtest repos (#23).

**Order:** doc staleness without AI (#17) first, since it's cheap and useful now; then intent from history
(#20), which the change map already makes possible; then the ticket check once tickets are an input (#19,
#21); then summaries alongside MCP (#22, #10).

## Rules for contributors

1. **Facts come from code.** Anything on the card that is stated as fact must come from parsing, git or a
   report, and be reproducible.
2. **Model output is labelled.** Anything a model produced is marked *inferred*, and never silently feeds a
   score.
3. **Never guess a link.** When resolution is ambiguous, leave it unlinked. A missing link reads as "no
   tests found"; a wrong one reads as false confidence.
4. **Models read what the map selects.** No step sends the whole repo, or every changed function, to a model.
