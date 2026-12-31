# Requirements

Agree on what the app should do, build to it, and keep proof that it still does.

[Back to the front page](../README.md)

Outcome-driven development for coding agents: product owners and developers agree on
**requirements**, agents build to them, and codeistory checks that every outcome holds, with evidence: tests,
screenshots, live responses, the code itself, and production signals.

```
 Requirements ──confirm/change──► Flows ──build──► Code ──verify──► Evidence ──► Outcomes in production
 (reqs/*.md)       (cis serve)     charts,  (agent)       tests, screenshots,
      ▲                            screens                responses, verdicts
      └──────── drift on every PR: behaviour changed and the requirement didn't ────────┘
```

## How it works

A requirement is an outcome people agree on, kept in the repo as Markdown (`reqs/<app>/R-012-….md`), so it's
reviewed like code and agents read it:

```markdown
---
id: R-003
title: Manage your own items
status: confirmed          # inferred · proposed · confirmed · changed · rejected
flows:
  - DELETE /api/v1/items/{id}
confirmed: 2026-12-06 f7c8d13811cd3e5e     # when, and the code it was agreed against
---
A signed-in user creates, lists, changes and deletes their own items, and can't touch anyone else's.

## Acceptance
- **A3** Reading, changing or deleting someone else's item answers 403 and leaves it as it was.
  - verify: code           # test · code · screen · api · metric
  - at: backend/app/api/routes/items.py:106-110
  - tests: backend/tests/api/routes/test_items.py::test_delete_item_not_enough_permissions
```

The loop:

1. **Draft from the code that exists** (`/codeistory:reqs`, or `cis reqs draft <app>`): a model groups the
   flows by outcome and writes criteria a PM can agree or disagree with. Every criterion cites the lines that
   carry it out, and codeistory refuses citations outside the flows. Drafts are `inferred` until a person
   decides.
2. **Decide in the inbox** (`cis serve`): the app opens on an inbox of only what needs a person, broken things
   first: a criterion that fails, an alarm firing, a draft to confirm, a question only you can answer, a
   tracker conflict. Each requirement has one page with its proof beside every criterion (the test that passed,
   the screen or response captured from the running app; a model's reading is shown, labelled, and never counts
   alone), where it lives in the code, its alarms and its ticket. Every requirement and criterion is in one of
   four states: **Needs you**, **In progress**, **Done**, **Broken**. **Confirm** ("that's what it should do")
   records the code it was agreed against; clicking a criterion changes it, and the requirement becomes
   `changed`: the code must follow. **Not intended** marks behaviour as a bug. Every edit is written to the file.
   The code map (charts, files) is at `/map`. Beside the criteria: the flow from page to the endpoints it calls
   (the one under a failing criterion in red), the signal it names and the alarms watching it, the ticket, and its
   history (agreed, changed, answered, sent back, built: from the commits to its file and what codeistory keeps).
   **Build this** waits while a question about the requirement is open, and the page lets you answer it there;
   answered questions stay listed under **Decided**. On a phone the inbox is one list: an item opens in place with
   one piece of proof and thumb-sized buttons.

   **This change.** One page for everything a branch does that a person can see: the words of its requirements, as a
   diff against the default branch with their proof, every screen it alters, before and after, and what its API answers
   differently. What nobody asked for comes first. See [One page for a change](#one-page-for-a-change).

   **Build this.** On a requirement that isn't done, **Build this** runs your own Claude Code in the repo,
   headless (`claude -p "/codeistory:build R-004"`, with your login; codeistory never sees a key). You choose
   **Edits only** (it changes files; codeistory runs the tests on every save) or Claude Code's **Auto** mode
   (it can also run commands). The page shows its steps as they happen and can stop it; each criterion turns
   green only when codeistory re-runs its tests itself. `CIS_CLAUDE` points at another Claude Code.

   Code changing under a requirement doesn't break it: its evidence goes stale, so it reads "re-checking" until
   the tests run again, and only a criterion that then fails is **Broken**. A refactor that keeps every criterion
   green is silent, on the page and on the PR card.
3. **Build** (`/codeistory:build R-003`): the agent reads the requirement and the flows it touches, changes the
   code, writes a test per criterion named by its ID (`test_r003_a5_blank_title_refused`, `it("R-003/A5 …")`),
   runs them, captures screens, and loops until every criterion is verified. People confirm it as built.
4. **Verify**: tests whose name carries a criterion's ID, or that it lists under `tests:`, pass or fail from a
   JUnit report (`cis reqs verify --junit report.xml`). A model's verdict on the code, a screenshot or an API
   response cites its lines (quotes checked) and holds until the code, the criterion or the capture changes.
   Metrics: the flow emits it, and an alert watches it. [What counts as proved](#what-counts-as-proved) is one rule.
5. **Coverage, both ways** (`cis reqs`, the Overview and the Requirements view): flows no confirmed requirement
   covers, requirements whose flows don't exist yet, criteria with no evidence.
6. **Drift on every change**: the PR card lists requirements whose flows the change touches. "Its code
   changed, the requirement didn't; check it still holds" catches behaviour that moved without anyone agreeing.
   The launch review leads with requirements: failing criteria are high risks.

### What counts as proved

One rule, the same in the app, the terminal and the pull request. A criterion is proved when a test that checks
something passed, or the running app was captured and read, and nothing it depends on has changed since. So:

- **A model's word alone never counts.** It's shown, labelled, and needs a test or a capture beside it.
- **A test with nothing to check doesn't count**, and neither does an ID in a comment beside a test. Nor does one whose
  only checks are inside a loop over something worked out as it runs (JavaScript, TypeScript and Python): with nothing
  to go over it passes without checking anything. One check that there's something there is enough.
- **A result goes out of date** when any file the test or the feature imports changes, however deep, or a package,
  settings or data file git tracks does. An edit to anything else changes nothing. Swift and Kotlin import modules,
  not files, so there any app file counts. A report older than the code is out of date from the start.
- **How a screen looks needs a look.** Where pictures are taken (`codeistory.shots.json`), a `screen` criterion needs a test
  that passes and a picture somebody checked against its words, or a checked picture alone. A look holds until the words or
  the picture change, not each time the code does. Where no pictures are taken, a test is enough.
- **A linked test has to use the rule's code.** When a test listed under `tests:` doesn't use any of the code under
  `at:`, nor anything that code calls, its pass doesn't count, and a draft that names one is refused. It's read from the
  code, without running anything, and nothing is said when it can't be sure: a test that drives a browser, calls an
  address or starts a program could reach anything. A test that carries the criterion's ID isn't judged this way. Using
  the code doesn't mean the test checks what the rule says: that still takes reading it.
- **When several tests share a name, one that fails is enough.**
- **A flow that was there when people agreed, and is gone, breaks its requirement**, and the pull request says so.
- **An edited test doesn't judge itself.** When a branch changes or removes a test and leaves the criterion's words
  as they were, the main branch's version of the test has to pass on the new code too. It runs in a copy, from the
  GitHub Action, on save, or with `cis reqs verify --base`. If it fails, either the words should change or the code
  is wrong; if the new test is right, a person agrees to the requirement again. A version that can't start on the
  new code (something was renamed) is said, and isn't called a failure.
- **A changed test setup is tried the same way.** When a branch changes a file that tests share, tests nobody edited run on
  different ground. `cis reqs verify --base` and the GitHub Action also run those with the main branch's version of it, and
  name the ones that pass here and fail there. That doesn't fail a criterion: the page lists them, for a person to say
  whether the rule changed or the tests just needed another start.

It can't tell a weak test from a strong one: a test that checks the wrong thing still passes.

### What counts as agreed

Each time a person confirms or accepts a requirement, a small file is added to `reqs/agreed/` with the words that
were new, before and after. Commit it with the requirement. The words in those files are what's agreed: change a
title, outcome or criterion by any route, and the requirement reads `changed` until a person agrees again, whatever
its `status:` line says. Requirements confirmed before these files existed count while their words match the main
branch's.

An agent can't agree for you: `cis reqs confirm` refuses to run under Claude Code, Cursor, Gemini CLI or Codex. That
stops a mistake, not a determined program, and the name in the file is whatever git is set to. On a team, an approval
on the pull request is what says who agreed.

### One page for a change

**This change** in `cis serve` (`cis change` in the terminal, the `change` tool for an agent) lists what a branch does:

When something a person answered on the branch isn't as it was then, that comes first, under **Back for you to check**: what they
sent back and is different now, with their own words and (on the machine they answered on) the picture they answered beside the
new one; what they decided and is built; and what they had agreed to and changed since, with the rules that are new or reworded
since told apart from the rest. "Yes, it's right now" agrees and takes what they asked for off the list; "Agree, but that's
still to do" leaves it there.

Then what a person has to settle before the change goes out: agreed rules whose test was changed, questions the
builder marked as urgent, and changes to data that's already stored. Apart from those, what isn't finished: rules that don't
hold, things sent back or decided that aren't built. That nobody has agreed to something yet is on neither list: it's counted
below them.

Then comes a line for each changed requirement: how many rules are new, reworded or removed, how many screens, the first
of its new rules, and whether its words wait for an answer. Those that do come first, then the ones that changed most.

#### The change in plain words

Finding what changed uses no AI. Saying it in a few sentences does, so it only happens when you press **Say it in plain
words** (or run `cis change --explain "what you asked for"`). Type what you asked for, and the note starts with what changed that
you didn't ask for. It's one call to your own Claude Code, about 2,000 tokens on a small change.

- **What it gets:** what you typed, and what `cis change` found: words on your screens, your rules, and the names of screens,
  endpoints and files. **Not** your code, the pictures, or who answered what. It can't open files or run anything.
- **It only knows what was found.** What shows after a click is found if a [journey](screens.md#journeys) goes there. Without
  one, neither the page nor the note can tell you.
- **It can be wrong.** Words it quotes that weren't in what it was given are named under it; the rest isn't checked. Your
  answers go on what's listed below it.
- When the change moves on, the note is taken away until you ask for it again. It's kept in `.codeistory/`, which isn't committed.

It needs a recent Claude Code; an old one is told apart and says so.

#### The code

Nobody has to read code here, and whoever wants to can: under each requirement, **See the code** is closed until it's opened. It has
the changed lines that requirement's screens and endpoints run and the tests that prove it, with what it shares with other
rules on the page folded apart. **Changed code that no rule here is about** has the rest, such as styles and settings, so every
changed line is somewhere. What runs is read from the code: a call that's put together while the app runs can't be seen.

When several things were asked for (branches put together, or commits that each bring their own words and code), the page is
laid out by those instead. Each gets one section: what it left open for you, its new rules, whichever requirements they're in,
and the screens it changed. Then **How they meet**: the tests written since they were put together, whether they pass, and the code
more than one of them changed. Each is called by its pull request's title, or its commit's first line, or its branch.
Which rule, question and named state of a screen belongs to which is read from the branch or commit that had it first; squashed
together, they read as one.

Agree on a requirement covers what's new here. Rules that were on the main branch before, and that nobody agreed to, are folded
beside it with a button of their own.

Requirements this branch doesn't change, but that nobody has agreed to, are folded at the end and counted by themselves.
Screens where exactly the same words changed are shown once, with the others a click away, and so are screens that barely
changed; one answer can cover them all. More than two screens are shown small: open one to see it before and after, and to
answer it. The button that agrees to all of them says how many you've opened.

In a repo that uses tickets, the page also says which one asked: a ticket named in the branch or its commits (`PAY-12`,
`fixes #7`), or the one a changed requirement came from. When none is named it says that, rather than guessing.

- **Agreed, and doesn't hold now.** Criteria that fail, and flows that are gone. Each says which test shows it, what that test
  stopped at, and whether the test, or only what it shares with other tests, was changed so that it passes.
- **Agreed, and its test was changed.** The test as it is now passes, and the main branch's version of it fails. A person
  says whether the new one still checks what was agreed, by agreeing again.
- **Nobody asked for this.** Screens that look different and endpoints that answer differently, with no requirement
  behind them whose words changed: either none covers it, or the one that does reads as it did. When several things were asked
  for, such endpoints are under **For an engineer**, and the list at the top says how many.
- **Now also refused.** Endpoints that answer as before but can now turn someone down for another reason, when no changed
  rule covers them: what is said then, once, and what people were doing. One answer can cover them all.
- **What's stored changes.** Tables made, altered, rebuilt, emptied or dropped, and rows a migration changes or deletes:
  the part that putting the old code back doesn't undo. Read from SQL in the code or in `.sql` files, and from a Prisma
  schema; what a library's own calls do to a database isn't read. It also says when a table is written differently but
  nothing alters the one a database already has.
- **Nobody has tried these together.** Two new endpoints, for different requirements, where one reads what the other saves
  and no test was found that uses the second after the first: work marked done, then made free. Each side's tests pass
  without it. Read from the SQL in the code and the addresses the tests ask for, so it says nothing about an endpoint no
  test calls by its address, and doesn't look at how a new feature meets an older one.
- **Two features changed the same code.** Branches put together that each changed how the same function works, for different
  rules: a tax and a sale, in the one place that works out a price. It names both
  features, and says whether a test was written since they met. Two features built one after the other count when each
  commit brings its requirement's words and its code. Read from `git blame`, so it doesn't see two features that meet in the
  data without touching the same function, nor whose code it was when a branch's commits were squashed together.
- **Left open for you.** What came up while it was built and nobody decided: who isn't told, what happens to people who
  already use it. The ones that would hurt someone on the day it's released start with `Before it goes out:` and come first,
  under **Decide before it goes out**. The agent writes these under `## Left open` in the requirement's file, a line each. Answer one, or **Leave it as
  it is**: either is kept with your name in the same file, under `## Decided`. They aren't part of the words you agree to.
- **What you decided.** Your answers, until they're built. The agent turns each into a rule and names it on the line
  (`→ A6`); it counts as built once a test proves that rule. **Ask me again** opens one again. The top of the page says how
  many aren't built yet.
- **Values that changed in the code.** A limit, a price, how long something lasts, a switch: `DAYS is 365, was 14`, and
  whose code uses it. These needn't show on any screen, and tests rarely say them. There's nothing to agree to; **Not
  this** sends back the requirement it belongs to. Sample data, scripts and sizes in the layout aren't listed.
- **Agreed before, built here.** Screens and endpoints that are new, and that a requirement agreed earlier already listed.
- **Each changed requirement**, its words and screens together. Words that didn't change here but that nobody has agreed to
  yet are listed as well, against what was last agreed: agreeing covers them too.
  When another branch that isn't merged yet changes the same requirement, it says so: which criteria, whether both change
  the same words, and whether both gave the same number to two different new ones, which would let one's test pass for the
  other. It reads the branches this repository has, of the last 30 days, and fetches nothing.
- **For an engineer**, folded: what's stored changes, and what the endpoints of those requirements take and answer. They
  still take an answer, and the page counts them apart. An endpoint nobody asked for isn't in here: it's at the top.
- **What looks the same**, and what couldn't be compared or wasn't looked at.

**Take the pictures** runs [`cis before-after`](screens.md#before-and-after). A requirement covers a screen when it
lists it under `flows:` (`screen /cancel`), and an endpoint the same way (`GET /api/rooms`); codeistory doesn't guess
from the code. [What's read of the API](api.md) is on its own page.

Each item takes an answer. **Agree** is to those words, that picture, or those differences in an endpoint. **Not this** takes a sentence, which the
agent gets as its next instruction (`cis todo`). Agreeing to something nobody asked for is how it becomes agreed.
What you asked for stands until you say it's done. When the screen or endpoint comes back different, the page lists what
you asked before, each with a **Done** to tick, whichever answer you give; what you don't tick stays on the to-do list. A
sentence written beside **Agree** is kept as well: it's fine as it is, and that's still to do.

Answers are files in `reqs/agreed/`: commit them with the change.

A branch is compared with where it left the main branch. Work done straight on the main branch is compared with the
last commit at which everything had been answered, so committing doesn't take anything off the page. `reqs/agreed/settled.json`
keeps track, and goes in the commit with the answers. If that commit holds anything that wasn't on the page, the page
goes on comparing with the one before. A project started with `cis new`
starts from the commit its requirements were agreed in. In any other repo this begins with the first answer given on
the main branch; until then only what isn't committed shows.

An answer about a screen holds while the screen comes out the same, and only that screen is asked about again when it
doesn't. Pictures taken before the code last changed can't be agreed to. The file holds the picture's fingerprint, never
the picture, which may show data that doesn't belong in a repo. So on another computer, where text is drawn a little
differently, the same screen is asked about again.

## Trackers

**Bring your existing features, and keep them in step.** `cis reqs import` (also run by `cis import`, and
**Sync now** in `cis serve`) finds the trackers your team uses with no setup: the git remote (GitHub, GitLab,
Azure Repos), the ticket keys your commits and branches already mention (`PAY-12` is Jira or Linear, `AB#12`
Azure Boards, `sc-12` Shortcut), and the credentials you already have (your `gh` login, the variables below).
`cis reqs trackers` shows what it found, and what to set for any it can't read yet:

```
$ cis reqs trackers
✓ github    the repo is on GitHub (acme/shop)
· jira      commits mention PAY-… (Jira or Linear); to read and write it, set JIRA_URL, JIRA_EMAIL and
            JIRA_API_TOKEN for Jira, or LINEAR_API_KEY for Linear
```

Sync goes both ways:

- **Tickets → requirements.** Each story, feature or epic becomes a requirement linked to its ticket; a ticket
  whose text changed updates it, and one people had confirmed becomes `changed`.
- **Requirements → tickets.** Criteria changed here (an answered question, an edit in the page) are written to
  the ticket. Only its acceptance criteria change: its acceptance field when it has one (Azure Boards, a Jira
  custom field), else the "Acceptance criteria" section or checklist of the description, added when there's
  none. Only the lines read as criteria are replaced: prose beside them, the rest of the description, and Jira's
  formatting, are kept. The ticket is read again just before it's written, so an edit made meanwhile isn't lost.
  A title or outcome changed here isn't written to the ticket: the sync says the two differ.
- **Status.** Each linked ticket gets one comment saying what's proved, edited in place when that changes. The
  first sync only notes where things stand, so connecting doesn't comment on every ticket.
- **Conflicts.** The title, outcome or criteria changed on both sides since the last sync: neither is
  overwritten, and the sync says which. A change to one doesn't hold up the others.
- **Closed and missing tickets.** A linked ticket your filter no longer returns (closed, relabelled) is read on its
  own, so its status is right; one that can't be found is named.
- **Nothing is cut short in silence.** Up to 500 tickets are read from a source (`"limit"` changes that), and the sync
  says when there are more. When a tracker asks to slow down, short waits are waited out and long ones are said.
- **New tickets** only when you ask: `cis reqs push R-014 [--to jira]` for a requirement, and **Create a ticket** on a
  to-do (a screen you sent back, a missing test), or `cis todo push <id>`. A to-do's ticket says which requirement and
  ticket it's part of, is kept in `reqs/tickets/`, and isn't imported back as a requirement. The tracker owns its
  status; whether it's done is what the code shows, so closing the ticket doesn't tick the to-do off.

`cis reqs import --dry-run` shows what would be written and changes nothing. `"write": false` on a source keeps
it read-only, `"comment": false` turns off the status comment. To choose sources yourself instead of detection,
`cis reqs import --init` writes `codeistory.reqs.json`:

Used on real data so far: reading GitHub Issues. Everything else is tested against stand-ins, not real accounts: start
with `--dry-run`, and please report what's off.

| Tracker | Config | Credentials (from the environment) |
|---|---|---|
| GitHub Issues | `{"type": "github", "labels": ["enhancement"], "state": "open"}` | `GITHUB_TOKEN`, or your `gh` login |
| Jira | `{"type": "jira", "jql": "project = PAY AND issuetype = Story", "acceptanceField": "customfield_10050"}` | `JIRA_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` |
| Linear | `{"type": "linear", "team": "PAY"}` | `LINEAR_API_KEY` |
| GitLab | `{"type": "gitlab", "project": "group/app", "labels": ["feature"]}` | `GITLAB_TOKEN` [`GITLAB_URL`] |
| Azure Boards | `{"type": "azure", "query": "[System.WorkItemType] = 'User Story'"}` | `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_TOKEN` |
| Shortcut | `{"type": "shortcut", "query": "type:feature"}` | `SHORTCUT_API_TOKEN` |

Acceptance criteria come from the ticket: its acceptance field (Azure Boards, a Jira custom field), the list under
an "Acceptance criteria" heading, its checklist, or its Given/When/Then scenarios. Flows are linked from history: the lines that commits naming the ticket (`PAY-7`,
`#61`) still own, inside each flow's own code. What history can't link, `/codeistory:reqs` links, with checked
citations, proposing criteria only for tickets without any. The Requirements view is a board: no flow linked,
to confirm, in progress, needs attention (a criterion fails, the code drifted, an alarm is firing), done.

**Alarms on outcomes.** Alert rules kept as code and the ones `cis alerts sync` reads from Sentry, Datadog,
Grafana, Prometheus, New Relic, PagerDuty and CloudWatch, with their state (ok, firing) where the tool reports it,
are mapped to the requirements whose flows emit what they watch. Each requirement shows what watches it in
production; the Overview shows requirements no alarm watches, alarms firing, and alarms that guard no agreed
outcome.

On codeistory's own 55 GitHub issues: every one imported; history linked "cis launch" (#61) to the `cis launch`
command, the edge-case issues to `cis edges`, the plugin issue to the MCP tools.

On the full-stack FastAPI template: 12 requirements drafted from its 32 flows (7 for the API, 5 for the web
app), 19 of 29 criteria verified by its existing tests, 8 more by checking code, screenshots and responses,
and 2 with no evidence: nothing tested that a deactivated account can't log in or reset its password. Tests
for those, and a changed requirement (titles can't be blank) built test-first, took it to 30 of 30. A later
edit that changed the delete message was flagged on the card as drift, and its criterion failed.

## Starting a new project

`cis new` in an empty folder (or any repo without requirements) starts from what the product must do, not from code:

1. **Describe.** The app opens on one box: what people should be able to do, in a few sentences, or a pasted PRD
   or issue list. Nothing is written to the repo yet.
2. **Draft.** `/codeistory:new` in Claude Code turns it into journeys (the paths a person takes, in order), each
   made of requirements with acceptance criteria, plus a few questions where the description is silent ("Someone
   opens a share link while signed out. What happens?"), each with two or three choices. The draft is checked
   before it's kept: every requirement has criteria, every question is about one of them.
3. **Clarify and confirm.** Answer in the app with a click, or in your own words; each answer adds or changes a
   criterion, and you can reword any of them. **Confirm and write reqs/** writes the requirements (agreed),
   `reqs/journeys.json` (the order to build in) and `reqs/brief.md` (your description whole, with what it rules out
   and what to build it with, and each question with what was turned down), and commits them: the first commit is the
   agreement, before any code. Whoever builds is given the brief along with the requirement.
4. **Build next.** The **Build** tab shows the journeys as a track, each requirement not built, in progress or
   done, with its screen once it's captured. `cis next` (and `/codeistory:build` with no id) names the first
   requirement, in journey order, that isn't proved; the agent builds it until every criterion is. The first one with a
   screen also brings demo data. From then on each adds its steps to its journey, so you see the app being used, a
   picture at each step, and say whether it's right (**Journeys**; [how they work](screens.md#journeys)).
5. **Ready to ship.** At the end of the track, launch readiness for someone with no ops team: ready when every
   requirement is proved, every unexpected failure on their flows is logged or reported, and an alarm watches
   each of them. Each check says what's missing (`cis readiness`, `cis alerts` for the detail).

## Bringing in an existing project

`cis import` maps a project you already have, then asks only what the code can't settle, instead of asking you to confirm every drafted requirement:

```
$ cis import
Found 4 apps, 37 flows, 370 functions (27 test files).
Requirements: 12, covering 29 of 37 flows.
4 questions only you can answer: unspecified, race.
codeistory at http://127.0.0.1:4280/#import
```

The page (`#import`, and what `cis serve` opens on in a repo with code but no requirements) has three steps:

1. **Map.** What codeistory found: apps and flows, the test suites (and whether their runner is installed), pages
   and responses captured, dev servers running, the trackers you use, Claude Code, alert rules. Anything missing
   says how to connect it; none of it blocks. With no requirements yet, it hands drafting to `/codeistory:reqs`
   and fills in as drafts arrive. Then the headline: how many criteria your existing tests already prove, and
   each draft with its proof count. **Run the tests behind the criteria** and **Capture pages** refresh them.
2. **Clarify.** The questions in a rail, one open at a time with its evidence and choices. Drafts nobody asked
   about whose every criterion is proved are confirmed together (**Confirm N proved drafts**); the rest stay in
   your inbox.
3. **Result.** The app as outcomes, each with its proof and state, and the work your answers made: fixes and
   tests to add. **Build all with Claude Code** hands them over one requirement at a time, each started when the
   one before is done (a failure or a stop ends the run).

**Then the journeys.** Requirements say what should happen; a journey shows it, clicked through with a picture at each
step ([docs/screens.md](screens.md#journeys)). `/codeistory:journeys` sets them up for a project that has none.

The questions, one at a time, each with the code it's about and a few choices:

- **Missing check:** an endpoint without the sign-in or permission check its neighbours have, or open to anyone with nothing describing it. Open on purpose, needs a check, or remove it?
- **Two at once:** a check-then-act race (two sign-ups with the same email both pass the "taken?" check). Fine, or fix?
- **Silent failure:** a failure nothing logs or reports. Log it, or fine silently?
- **Left set:** state left set on one path (a loading flag, a lock). Fix?
- **Nothing proves it:** a criterion no test checks. Keep the behaviour and add a test, or should it behave differently?
- **Nothing describes it:** a page or endpoint no requirement covers. Keep it, or remove it?

Each answer is written to `reqs/`: keeping a behaviour adds it as a criterion on the requirement that covers the flow; a fix adds the criterion the code must meet and marks the requirement changed, so it's work for your agent. Answers are kept in `reqs/decisions.json` and aren't asked again. `cis todo` lists the work they created (fixes, tests to add, flows to remove), ticked off as codeistory sees each one proved; `/codeistory:build` in Claude Code works through it. In the terminal: `cis questions`, then `cis questions answer <id> <choice> [--note "…"]`.

## Re-check on save

`cis serve` (and `cis watch` in a terminal) re-checks as you work: after each save it updates the index, finds the
requirements whose flows the change touches, runs only the tests that prove their criteria, and says what broke
or came back, a few seconds after the edit that caused it:

```
1:32:06 PM  backend/app/api/routes/items.py → 10 tests in 4.1s
  ✗ broke       R-003 A4  Deleting your own item removes it and answers "Item deleted successfully".
1:32:13 PM  backend/app/api/routes/items.py → 10 tests in 4.4s
  ✓ proved      R-003 A4  Deleting your own item removes it and answers "Item deleted successfully".
```

The app updates itself, and the broken criterion leads the inbox with the edit that caught it. An edit no
criterion depends on runs nothing. pytest, vitest and Node's own runner are found on their own (the nearest
`pyproject.toml` with a `.venv` or `pytest` on your PATH; the nearest `package.json` with vitest installed; a test that
imports `node:test`, run with the options in the package's `test` script); anything else, such as tests that need a
build first or run in a container, goes in `codeistory.tests.json`:

```json
{ "suites": [ { "root": "backend", "cwd": ".",
    "before": "docker compose cp backend/app backend:/app/backend/",
    "run": "docker compose exec -T -w /app/backend backend pytest -q {files} -k {names} --junitxml=/tmp/junit.xml",
    "after": "docker compose cp backend:/tmp/junit.xml {junit}" } ] }
```

`{files}` and `{names}` are the test files (relative to `root`) and test names to run, and `{junit}` is where the
JUnit report must end up. `--no-watch` turns it off.

An iOS or Android app names its runners the same way. `{only-testing}` becomes Xcode's
`-only-testing:<target>/<Class>/<method>` for each test (the target is the test file's folder), `{xcresult}` is where
the result bundle must end up (read like a JUnit report), and `{gradle-tests}` becomes Gradle's
`--tests '*.<Class>.<method>'`; Gradle's JUnit XML files can be concatenated into `{junit}`:

```json
{ "suites": [
  { "root": ".", "match": "AppUITests/",
    "run": "xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=iPhone 16' {only-testing} -resultBundlePath {xcresult} -quiet" },
  { "root": "engine", "match": "engine/src/jvmTest/",
    "run": "./gradlew :engine:jvmTest {gradle-tests} --quiet", "cwd": ".",
    "after": "cat engine/build/test-results/jvmTest/*.xml > {junit}" } ] }
```
