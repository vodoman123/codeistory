# How codeistory reads a codebase

**Code builds the map. AI reads what the map points to. Both are part of the index, in separate layers.**

Code can read the *structure* of a codebase completely and exactly, but not its *meaning*. So codeistory
uses plain code (parsing, git, test reports) to map every file and keep the map current: the **facts**
layer. A model then reads the places the map selects and writes what code can't know (summaries, branch
labels, review findings): the **inferred** layer. This file explains that split, because most design
choices in the repo follow from it.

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
  is the next step up in precision and still needs no AI (#7). Flows already use *declared* parameter types,
  followed through aliases and imports, without a compiler; inferred types are what a compiler would add.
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

## Facts and inferences: two layers of one index

AI is part of indexing (#37), but it never mixes with the facts:

- **Facts are reproducible.** Same input, same output, with no model involved. Lanes v0 and the fact side
  of the backtest (#4) rest only on facts, so the card for a past PR comes out the same every time.
- **Inferences are cached, so they're reproducible too.** Each one is stored with the content hash of what
  it describes, the prompt version and the model. Unchanged code is never sent again, a rerun reads the
  cache, and a new model or prompt is a new, comparable run. That is what lets the backtest include AI
  (#39).
- **Inferences are checkable.** Every claim cites lines, and codeistory verifies the citations itself
  before storing anything (#35). "No tests: no test file calls `serveStatic`" is a fact; "this branch
  rejects unsigned webhooks" is an inference, labelled as one everywhere it appears.
- **Cheap where it can be.** Facts are free: replaying 2,347 commits of hono takes 28 seconds. Inferences
  cost tokens, so they're per app (#29), incremental, and budgeted, with an estimate before a first pass.

## Where the AI runs

**In the user's own Claude Code session, through the codeistory plugin (#35).** Anthropic doesn't allow
third-party products to offer claude.ai login or use subscription rate limits unless approved, and most
users already run Claude Code under their own subscription. So codeistory ships as a Claude Code plugin (an
MCP server plus skills): the session reads the facts codeistory serves and writes inferences back through
codeistory's tools. codeistory never sees a credential and never makes a model call itself on this path.

**Or with an API key (#36),** for users without Claude Code, for CI and scheduled runs, and for bulk work
through the Batch API. Same prompts, schemas and citation checks as the plugin, so results are comparable.

Without either, codeistory runs on facts only, and every view still works.

## Where AI comes in

On what the map selects, never the whole repo:

- **Indexing (#37):** function and module summaries, plain-language branch labels for the flow views, and
  features ("payments", "auth") per app.
- **Every PR (#38):** a review of the where-to-look functions with their tests, history and past fixes
  attached as context, flagging likely bugs with line citations.
- **Bug hunting (#40):** review aimed at the riskiest code (past fixes, untested branches), where a finding
  counts only once a failing test confirms it.
- **Why records (#11)** and **meaning-level checks** such as a doc that contradicts the code (#18) or a
  change that goes beyond its ticket (#21).
- **Coding agents** use the same MCP server: an agent asks codeistory what matters before editing, instead
  of searching the repo.

Lane weights will be fitted from data once the backtest and incident data exist. Whether AI review earns a
say in the lane is decided by the AI backtest (#39), not assumed.

## How we close the gaps

Each gap in "What code can't do" has a plan, and each step is an issue. Where plain code can do part of the
job, it goes first and decides what the model reads.

| Gap | Plain code first | Then a model, on what code selected | Issues |
|---|---|---|---|
| Intent | collect every change to the function from the change map, with its commit, PR and ticket text | summarize what those sources say, citing them; guess from code alone only when there are none, marked *inferred* | #20, #19 |
| Correctness against the ticket | list what changed (`cis card`, #2) and link the ticket (#19) | match criteria to changed functions both ways: *beyond the ticket*, *not addressed*; shown as reviewer questions | #21 |
| Doc accuracy | flag docs whose linked functions changed after the doc, or that name removed functions | check the flagged pairs' specific claims against the code; report only with both lines quoted | #17, #18 |
| Summaries | fill in facts (tests, owners, hotspots) from the map; regenerate only the changed path | write the explanation, bottom-up from functions to files to modules, lazily | #22 |

Every model step goes through the plugin's tools (#35) or the API key path (#36), which enforce the rules
below: context from the map, structured output whose cited lines are checked by code, results cached by
content, output labelled *inferred*, and a budget. No AI output changes a lane or a score until it passes its
bar in the backtest (#23, #39).

**Order:** doc staleness without AI (#17) first, since it's cheap and useful now; then intent from history
(#20), which the change map already makes possible; then the ticket check once tickets are an input (#19,
#21); summaries come with the AI layer of the index (#22, #37).

## Rules for contributors

1. **Facts come from code.** Anything on the card that is stated as fact must come from parsing, git or a
   report, and be reproducible.
2. **Model output is labelled.** Anything a model produced is marked *inferred*, and never silently feeds a
   score.
3. **Never guess a link.** When resolution is ambiguous, leave it unlinked. A missing link reads as "no
   tests found"; a wrong one reads as false confidence.
4. **Models read what the map selects.** No step sends the whole repo, or every changed function, to a model.
5. **codeistory never handles Claude credentials.** AI runs in the user's own Claude Code session through the
   plugin, or with an API key the user set in their environment. No login forms, no stored keys.
6. **AI in the backtest is scored where the model can't have seen the answer:** on changes merged after its
   training cutoff, and on private repos. Public history before the cutoff may already be in the model.
