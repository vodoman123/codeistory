---
name: index-ai
description: Add the AI layer to the codeistory index for this repo - plain-language summaries of functions and labels for their branches - so flows and the map read in plain language. Runs in this session; every claim cites lines that codeistory checks before storing.
argument-hint: "[app] [--limit N]"
---

You are adding the inferred layer of the codeistory index: short summaries of what functions do, and
plain-language labels for their decisions. codeistory gives you the work and checks your citations; it
never calls a model itself. Use the `codeistory` MCP tools.

## Before you start

1. Call `status`. If the index is missing or stale, call `index` (it's fast: only changed files are redone).
2. If the user named an app, use it. In a monorepo with no app named, call `apps` and ask which one, or take
   the largest app. Work one app at a time.
3. The budget is `--limit` functions if given, else 40. Say what you'll do in one line, e.g. "Summarising up
   to 40 functions in `api`, most-called first."

## Summaries

Loop until the budget is spent or nothing is pending:

1. Call `pending_inferences` with `kind: "summary"`, the app, and `limit: 10`.
2. For each item, read its numbered `code` and its `context` (signature, tests, calls, callers, gaps, and
   `history`: the subjects of commits that changed it). Write **one or two plain sentences**: what the
   function does and, when the history or code shows it, why it exists. Not how it works step by step - the
   flow view shows that. Don't guess intent that neither the code nor the history shows.
3. Call `record_inference` with `kind: "summary"`, the item's `target`, your `text`, and citations: the lines
   your sentence rests on, each `{ path, start, end }`, with a short `quote` from those lines when a claim
   depends on a specific value or call. Set `model` to the model you are.
4. If a record is rejected, read the reasons, fix the citation (the lines must be inside the function, and a
   quote must appear in them), and record again. Never weaken a claim's citation to get it accepted - drop the
   claim instead.

## Branch labels

Then, with whatever budget is left:

1. Call `pending_inferences` with `kind: "branch"`.
2. For each item, for each entry in `decisions` (`line`, `condition`), write a label of **under 8 words** that
   says what the condition means, not what happens next: `!verifySignature(req)` → "signature is invalid";
   `items.length === 0` → "cart is empty".
3. Record each one separately: `kind: "branch"`, `target: "<item target>@<line>"`, the label as `text`, and a
   citation of that decision's line.

## Finish

Say how many summaries and labels you stored, how many were rejected and why, and how many are still pending.
Suggest `cis flow "<entry>"` or the `flow` tool to see them. Don't claim anything was stored that the tool
didn't confirm.
