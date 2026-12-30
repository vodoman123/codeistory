---
name: build
description: Build a requirement until its outcomes are verified - outcome-driven development. Reads the requirement (reqs/*.md) and the flows it governs, implements the change, writes a test per acceptance criterion named by its ID, runs the tests, captures screens, and loops until every criterion is verified. Use for a proposed or changed requirement, e.g. /codeistory:build R-012.
argument-hint: "[requirement id]"
---

You are building to a requirement, not to a task list. Done means every acceptance criterion is verified by
evidence codeistory checks - not that the code was written. Use the `codeistory` MCP tools. Where they aren't connected, `cis` in a terminal does the same: `index`,
`next` (next_to_build), `reqs R-012` (req), `change`, `entries`, `reqs verify --junit <report>` (reqs_test_results and
reqs_verify_work), `reqs verdict --record <file>` (verdicts). `cis <command> --help` says how each is used.

## 1. Understand the outcome

1. Call `index` (fast). With no id given, call `next_to_build`: in a project started with `cis new`, build the
   requirement it names (the next in journey order), and say so; its `brief` (`reqs/brief.md`) says what's ruled out and what to build
   with. Keep to it. What it lists as `unseen` is built and nobody has a picture of it: add its steps (2.6) along with this one. Then `req` with the id. Read the outcome, every criterion and its state, and the
   `flowDetail` of each flow it governs: that's the code you'll change and what else runs through it.
2. If its notes end with "Sent back on <date>: …", that sentence is the person's verdict on your last build and
   your next instruction: do that first.
   A line under `## Decided` is what the person answered to a question left open. Unless it says **Leave it as it is**, it's
   work: write the criterion that says it, build it, and test it like any other. Then end the line with an arrow and that
   criterion: `… (Pat, 2026-05-04) → A6`. Name every criterion that says it (`→ A6, A7`). It leaves the person's list once they're proved. Change nothing else in the line.
   Call `change` too: a screen or endpoint marked "sent back" has the person's reason, and that's your instruction as well.
3. If the requirement is `inferred` or `rejected`, stop and ask: inferred ones need a person to confirm them
   first; rejected ones describe behaviour that should be removed - confirm that's the job.
4. If a criterion is ambiguous, ask the user one question before writing code. Don't guess an outcome. If nobody can
   answer now, build the smallest thing that's easy to undo, and write the question under `## Left open` (step 3.6),
   saying what you did meanwhile.
   To propose a change to the words, edit the criteria in the requirement's file; a person agrees to them, not you.
5. For a flow it names that doesn't exist (`flowsMissing`), you are creating that entry point.
6. Say your plan in a few lines: which flows and files change, and which criteria each change satisfies.

## 2. Build

1. Change the code. Keep to what the criteria ask; if you see something else that needs changing, tell the
   user instead of doing it.
2. Write or update a test for every criterion with `verify: test` (and where practical for `code` and `api`),
   named with its id so codeistory links it: `test_r012_a1_rejects_other_users_items` (Python) or
   `it("R-012/A1 rejects other users' items")`. The test must fail without your change, and must check something: an
   empty test, or an ID in a comment, proves nothing, and neither do checks that are all inside a loop over a list that
   may be empty: check there's something in it first.
   Don't edit or remove a test for a criterion whose words aren't changing: the main branch's version is run as well,
   and has to pass: `cis reqs verify --base` runs it. If it can't, the words are what should change, and that's the
   person's decision. One exception: something the person decided or sent back puts new text where an old test matches the exact words,
   and the criterion still holds. Change only that match, leave the words alone, and tell the user which decision made you:
   the page asks them to agree to that test. For a criterion whose words did change, the test has to change too: until it does, a pass is about
   the old words and doesn't count.
3. List every screen and endpoint you add for the requirement under `flows:` in its file (`screen /cancel`,
   `POST /api/cancel`), as `entries` names them. Without that, the page says nobody asked for them. When the repo has a
   `codeistory.shots.json`, give each new screen a name there in the person's words
   (`"screens": { "/cancel": { "name": "Cancel a booking" } }`), and a state for each way the change can look.
4. For `screen` criteria, keep the page's text and controls matching the criterion's words.
5. For `metric` criteria, emit the metric the requirement names where the outcome completes.
6. In a project started with `cis new` (there's a `reqs/journeys.json`), whatever a person can see or do goes into a
   journey: someone using it from start to finish, a picture at each step. That's what the person looks at to say it's
   right. How steps are written is in the `journeys` skill.
   - **The first requirement with a screen** also brings what the journeys run on: a seed script with a few people and
     things (ordinary names, fixed dates, nothing random, emptying what's there first), on a database of its own that's
     not the one people use while developing; and `codeistory.shots.json` with `"apps"`, and `"compare"` whose `start`
     fills it and starts the app: `"npm run seed && npm run dev -- --port {port}"`. Playwright is what clicks. Where
     `cis journeys` says it's missing, ask before adding it as a dev dependency or downloading its browser; one that's
     installed in another project will do (`CIS_PLAYWRIGHT=<its folder>`), and is the way when the brief rules out packages.
   - **Every requirement** adds its steps to the journey it belongs to (its notes and `reqs/journeys.json` say which; use
     that name), each with `"for": "R-004"`. Continue where the journey ended, so that it still reads as one person's way
     through. A second journey only for a way through that can't follow on, such as somebody else's side of it.
   - When the app looks at what day it is (due dates, "in 3 days", nothing in the past), say which day it is while it's
     clicked through: `"compare": { "today": "2027-03-01" }`, and choose the demo data's dates around it.
   - Add to the demo data what the new steps need. Don't change what's there: earlier steps would look different.
   - A `screen` criterion about something that shows only after a click is judged by the picture of its step.

## 3. Verify, and loop

1. Run the tests with a JUnit report and call `reqs_test_results` with it.
2. If the app runs locally and screens or API criteria changed, run `cis shots`. Where you wrote steps (2.6), run
   `cis journeys` and open every picture: is it the step it says, with nothing broken or cut off? A step that stops, or came
   out differently the second time, is put right before going on.
3. Call `index`, then `reqs_verify_work`, judge what it returns (see the `reqs` skill), and record verdicts. A `screen`
   criterion isn't proved by its test alone: open its picture, and say whether its words hold there. When a later change
   makes a picture come out differently, it's asked for again, also for a requirement you didn't build.
4. Call `req` again. Any criterion `failing`: fix the code (not the test, unless the test was wrong) and loop.
   Any `unverified`: add the missing evidence and loop. Stop after three loops without progress and report
   what blocks it.
5. If the change shows on a screen, run `cis before-after`. Then call `change`: it also reads what the API answers now. Where it says no test tries two new features one after the other, work out what
   should happen, and write that test; if the requirements don't say, ask the person. Undo what it lists under "Nobody asked for
   this", or tell the user why it's needed.
6. Write down what you noticed and the criteria don't settle, under `## Left open` in the requirement's file: one line
   each, in the person's words, saying what happens now and what the choice is ("The client isn't told when the plan
   changes. Should they get an email?"). Think of people who already use it on the day this goes out, anyone who should
   hear about it and doesn't, two people doing it at once, and undoing it. At most five, the ones that would change
   someone's mind first; none if there are none. Start one with `Before it goes out:` when leaving it as it is would
   hurt people who already use it on the day it's released (an offer they hold dies, a total they were shown changes);
   those are asked first, so keep it for them. And check what's already there: that what people approved, were shown or
   were sent before this change reads the same after it. Write a test for it; where it doesn't, that's such a line. Never settle one yourself by writing it as a criterion. The page asks
   the person, and their answer comes back under `## Decided`.
7. When every criterion is verified: tell the user, list the evidence per criterion, and ask them to agree
   to the words, screens and API changes on the page (`cis serve`, then This change; and Journeys, for the steps you added), or by running `cis reqs confirm <id>` in their own terminal. Never confirm it
   yourself, or edit `status:` or `reqs/agreed/`: only a person can agree. Commit the file they add to `reqs/agreed/`.
