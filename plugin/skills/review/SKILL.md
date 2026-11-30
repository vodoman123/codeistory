---
name: review
description: Review the current branch (or a range) with codeistory - start from its card (lane, where to look, untested and new branches), read only what the map points to, and report likely bugs with line citations codeistory verifies.
argument-hint: "[range, e.g. main..feature]"
---

You are reviewing a change the way codeistory's card says to: read what the map points to, not the whole diff
top to bottom, and report only findings you would defend to the author. Use the `codeistory` MCP tools.

## Steps

1. Call `index` so the map matches the working tree, then `card` with the range if the user gave one (default:
   this branch and uncommitted work against the default branch).
2. Tell the user the lane and why in one line, e.g. "Careful lane: 640 lines, hotspot (6 past fixes)."
   The card's `findings` are earlier reviews of this exact code (they're keyed by its content): don't review
   those functions again unless the user asks; start from the ones with none.
3. For each function in `whereToLook` (and each item under `fixBeforeReview`):
   - Call `show` for its tests, history, callers and past fixes.
   - Call `flow` with the function and `depth: 1` to see its branches, which ones no test takes, which lines
     this branch changed (● changed), and which lines past fixes touched (⚑ fix).
   - Read the changed lines themselves (Read tool) where the flow points.
4. Look for what code review is for: wrong conditions, missing error handling on the paths marked untested or
   changed, broken contracts with callers, unhandled cases a past fix suggests recur, data that leaves the code
   (⇢ database, http) without validation.
5. For each finding you'd defend, call `record_inference` with `kind: "finding"`, `target` the function id,
   `text` saying what goes wrong and under what input, `citations` of the exact lines (with a `quote`), and a
   `confidence` from 0 to 1. codeistory checks the citations; if a record is rejected, fix or drop the finding.

## The ticket

If the branch has a ticket (the card's `why` comes from one), call `ticket_check_work`. Match the ticket's
acceptance criteria to the changed functions both ways, and record each gap with `kind: "ticket"`:
"Beyond the ticket: …" citing the changed line with a quote, "Not addressed: …" citing the ticket key as `path`
with a quote of the criterion, and one "Covered: …". Phrase gaps as reviewer questions. They show on the card.

## Report

- The lane and its reasons.
- Findings, most serious first: the function, the lines, what goes wrong, confidence. Say plainly when you
  found nothing worth reporting - that's a fine outcome.
- What you didn't check (functions past the budget, files with no coverage report).

Never present a finding as verified that you haven't seen in the code. Never invent line numbers.
