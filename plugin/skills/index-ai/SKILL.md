---
name: index-ai
description: Add the AI layer to the codeistory index for this repo - plain-language summaries of functions and labels for their branches and steps - so flows and flowcharts and the map read in plain language. Runs in this session; every claim cites lines that codeistory checks before storing.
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
   `history`: the subjects of commits that changed it, and `tickets`: the PRs and issues behind those changes). Write **one or two plain sentences**: what the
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

## Flowcharts (do these first)

Each entry point (a route, a command, a tool) gets a flowchart a person would draw to explain it, not a copy of
its syntax:

1. Call `pending_inferences` with `kind: "chart"`. Each item has an `outline`: the entry's flow end to end, with
   line numbers, and `fn=<id>` on the functions it calls.
2. Decide what matters: the main steps, the decisions that change what happens to a user or the data, and every
   way it can fail or refuse. Leave out plumbing (JSON vs text output, progress messages, opening and closing
   connections, imports, logging) and list it in `hidden` with its line. Merge steps that are one idea into one
   box citing their range. Aim for 4-12 boxes.
3. Record it with `record_inference`, `kind: "chart"`, the item's `target`, and the chart as JSON in `text`:
   `{"summary": "…", "steps": [...], "hidden": [{"what": "…", "at": "path:line"}]}`. Nodes are
   `{"k": "step"|"decision"|"loop"|"end", "text", "at": "path:line" or "path:start-end"}`, decisions with `yes`/`no`
   lists, loops with `body`, ends with `"bad": true` for errors and refusals, and `"fn"` to let a reader open a
   called function. codeistory rejects a chart whose boxes cite lines that aren't on the flow, whose decisions
   aren't real ifs, whose ends aren't real returns or throws, or that drops a decision or exit of the entry
   without listing it in `hidden`. Fix what it names and record again.

## Flowchart steps (optional, for "Every step")

So `cis view` can draw each flow as a plain-English flowchart, label the other steps too:

1. Call `pending_inferences` with `kind: "step"`. Each item's `decisions` lists its steps (`line`, what the code
   does there: calls, a return, a throw, a loop).
2. For each step, write a label of **under 10 words** that someone who doesn't read code would understand: what
   happens and why it matters, not how. `session.get(Item, id)` → "Look up the item in the database";
   `throw HTTPException(404)` → "Stop: item not found (404)"; `return Message(...)` → "Confirm the item was
   deleted". Start a label with "Stop:" when the flow ends in an error or refusal.
3. Record each one: `kind: "step"`, `target: "<item target>@<line>"`, and a citation of that line.

Do the functions on entry points' flows first (`cis entries`), since those are the charts people open.

## Features and modules

When summaries are done (or the budget allows), group the app so the map reads by feature:

1. `pending_inferences` with `kind: "feature"`: for each file, name its product feature in one to three
   lowercase words, reusing names in `context.existing` when they fit. Record with `kind: "feature"`, the file
   path as `target`, and a citation of a line that shows it.
2. `pending_inferences` with `kind: "module"`: for each folder, two or three sentences on what it's for and how
   its files fit, built from the file summaries and features in its context. Record with `kind: "module"`, the
   folder path as `target`, citing a line in each file you mention.

Each pending response includes an `estimate` (targets and approximate tokens). Before a large first pass, tell
the user the estimate and ask whether to continue.

## Reasons for unexplained changes

`pending_inferences` with `kind: "why"` lists commits whose message says too little ("update", "wip") and that
no ticket or PR explains, with their diffs. For each, write one sentence on why the change was made, as a PR
title would, and record it with `kind: "why"`, the commit sha as `target`, citing changed lines in the files
the commit touched. These appear as the reason in `cis why` and history, marked inferred.

## Finish

Say how many summaries and labels you stored, how many were rejected and why, and how many are still pending.
Suggest `cis flow "<entry>"` or the `flow` tool to see them. Don't claim anything was stored that the tool
didn't confirm.
