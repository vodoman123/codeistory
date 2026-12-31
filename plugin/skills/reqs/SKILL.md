---
name: reqs
description: Draft requirements from the code that exists, and check acceptance criteria against the code, screenshots and API responses. Requirements live in reqs/*.md as outcomes with acceptance criteria; people confirm, change or reject them on their flows (cis serve). Runs in this session; every claim cites lines codeistory checks.
argument-hint: "[app] [draft|verify]"
---

Requirements say what the code should do, as outcomes a product owner and a developer agree on. codeistory
keeps them in `reqs/` as Markdown, links each to the flows (entry points) it governs, and tracks evidence for
every acceptance criterion. You draft them from existing code and judge criteria; you never mark anything
confirmed - people do that.

## Before you start

1. Call `status`; call `index` if the index is missing or stale.
2. Call `reqs` for the current picture. With no app named, work on the app with the most flows no confirmed
   requirement covers, and say which in one line.

## Import (features from trackers)

Call `reqs_trackers` to see which trackers the team uses (found from the remote, ticket keys in commits and the
credentials set). If any can be read, call `reqs_import` with `dryRun: true`, tell the user what it would create
here and write back to the tickets, and run it for real once they agree (always, the first time in a session it
would write to a tracker). Features from GitHub Issues, Jira, Linear, GitLab, Azure Boards or Shortcut become
requirements, with their acceptance criteria. If a tracker is found but can't be read, say what to set. Report
conflicts (changed on both sides) and don't resolve them by guessing. Then call `reqs_link_work`: for
each imported requirement, pick the flows that carry it out today (none, if it isn't built yet), cite the lines
for each criterion and the tests that check it, and propose criteria only for tickets that have none, from the
ticket's own words. Record with `reqs_link_record`. Draft (below) only for flows no ticket covers.

## Draft (flows no requirement names yet)

1. Call `reqs_draft_work` with the app. Read its `instructions`, the app's `journey`, and each item's `chart`,
   `flow` and numbered `code`.
2. Group flows by the outcome they serve: one requirement per outcome a user or caller cares about (sign up,
   log in, manage items, administer users), not one per endpoint. Leave out plumbing; say why in `skip`.
3. For each requirement: a title under 60 characters, one or two sentences of outcome, its flows by `name`,
   and 2-6 acceptance criteria. Write criteria a PM can agree or disagree with: one observable behaviour each,
   including limits and failures ("Deleting someone else's item answers 403 and the item stays"). Describe what
   the code does; if it does something that looks wrong, still write what it does and say so in a sentence to
   the user - people decide whether it's intended.
4. Each criterion: `verify` (`test` for most; `code` for a rule visible in the code; `screen` for what a page
   shows; `api` for what an endpoint answers; `metric` for a production signal), `at` (the lines that carry it
   out, `path:start-end`, inside a function on its flows), and `tests` (existing tests that check it,
   `path::test_name`; look in the repo's tests for each criterion, and read the test: its body has to check what
   the criterion says, not just share its subject; one that doesn't use the cited code is refused). A screen's
   `uiTests` and `screenshots` are evidence too: cite an XCUITest or Compose test as `path::Class.method` (a Kotlin name in backticks as written),
   and use `verify: screen` for what its screenshots show (open the files to word the criterion).
5. Call `reqs_draft_record` with the app and the requirements. If it's rejected, fix the citations or test names
   and record again; never drop a criterion just to get the rest accepted.
6. Tell the user how many were written and that they're drafts: open `cis serve` to confirm, change or reject
   each one on its flows.

## Verify (criteria that need judging)

1. If the repo has tests, run them with a JUnit report (pytest `--junitxml=…`, vitest `--reporter=junit`,
   jest-junit, playwright `--reporter=junit`, `node --test --test-reporter=junit --test-reporter-destination=results.xml` with
   the test files last) and call `reqs_test_results` with the report. An iOS app's results
   are its `.xcresult` bundle (`xcodebuild test … -resultBundlePath X.xcresult`); an Android or Kotlin app's are
   Gradle's `build/test-results/**/*.xml`: pass those paths the same way.
2. If criteria verify by `screen` or `api` and the app is running, make sure captures exist (`cis shots`; a journey's step that
   names the requirement counts too, from `cis journeys`). For a
   native app, the screenshots its UI tests saved are the captures: `cis shots --from <folder or .xcresult>`.
3. Call `reqs_verify_work`. For each item: for `code`, read the numbered code; for `screen`, open the image
   file and read it; for `api`, read the recorded response. Decide pass or fail only when the evidence shows
   it; a test that passes is no reason to pass a `screen` one, only the picture is; skip items it can't decide (say which, and what evidence would decide them).
4. Call `reqs_verdict_record`. Code verdicts cite the lines they rest on, with a short quote.
5. Report: criteria verified, failing (with the reason), and still unverified (what's missing: a test, a
   capture).

## Clarify (questions only the person can answer)

Use this after importing a project, or when the user asks what needs deciding.

1. Call `questions`. Each has a `title`, the `code` it's about, and `choices`.
2. Ask the user the first few with AskUserQuestion, one question each, using the choices' labels as options (leave
   out "Ask me later"; they can pick Other). Show the code lines in the question when they're short.
3. Record each answer with `questions_answer` (the question's `id` and the chosen choice's `id`; put any words the
   user added in `note`). Never choose for the user, and don't record an answer they didn't give.
4. Report what changed (criteria added, fixes created) and the to-do list from `questions`' `todos`; offer to build
   the fixes with /codeistory:build.

