# codeistory

*Code is story.* Outcome-driven development for coding agents: product owners and developers agree on
**requirements**, agents build to them, and codeistory checks that every outcome holds, with evidence: tests,
screenshots, live responses, the code itself, and production signals.

```
 Requirements ──confirm/change──► Flows ──build──► Code ──verify──► Evidence ──► Outcomes in production
 (reqs/*.md)       (cis serve)     charts,  (agent)       tests, screenshots,
      ▲                            screens                responses, verdicts
      └──────── drift on every PR: behaviour changed and the requirement didn't ────────┘
```

Under it is a per-function map of the codebase (tests, docs, coverage, history, fixes, owners), its entry
points and their end-to-end flows drawn as plain-English charts, and checks for edge cases and production
readiness. See [Requirements](#requirements) for the loop, and [Roadmap](#roadmap) for what comes next.

## Install

Needs Node 22.18 or later. No native dependencies: tree-sitter runs as WebAssembly and SQLite is
built into Node.

Reads **Python, TypeScript, JavaScript, Swift and Kotlin**. `cis index` says how many files of other code it
skipped (Go, Rust, Java, …), so a repo it can only partly read doesn't look smaller than it is. Swift and
Kotlin cover iOS, tvOS, macOS and Android apps and Kotlin Multiplatform: a SwiftUI view's `body` and a type's
initializers answer to the type's name (`HomeView()`, `Room(host:)`), Xcode and Gradle test folders
(`AppTests/`, `AppUITests/`, `src/test/`, `src/jvmTest/`) count as tests, and a Swift call never links to a
Kotlin function or the reverse.

```sh
npm install
npm run build      # compiles src/ to dist/
npm link           # optional: puts `cis` and `codeistory` on your PATH
```

Without linking, run `node dist/cli.js …`, or `npm run cis -- …` to run the TypeScript source directly.

## In Claude Code

codeistory ships as a Claude Code plugin: an MCP server plus skills. The AI work (summaries, branch labels,
reviews, bug hunts) runs in your own Claude Code session on your own plan. codeistory never handles a
credential and never calls a model itself.

```text
/plugin install codeistory --marketplace vodoman123/codeistory
```

(or `/plugin marketplace add vodoman123/codeistory`, then `/plugin install codeistory@codeistory`). The MCP
server starts with `npx`, which fetches and builds codeistory from GitHub the first time.

| Skill | What it does |
|---|---|
| `/codeistory:index-ai [app]` | adds plain-language summaries and branch labels to the index, most-called functions first |
| `/codeistory:review [range]` | reviews a branch from its card: lane, where to look, untested and new branches; findings cite lines |
| `/codeistory:hunt [app]` | looks for bugs in the riskiest code and reports only what a failing test proves |
| `/codeistory:reqs [app]` | drafts requirements from the code that exists (citations checked), and judges criteria against code, screenshots and API responses |
| `/codeistory:before-after [range]` | side-by-side pictures of each screen a change alters. Claude also runs it on its own after a change you could see |
| `/codeistory:build <id>` | builds a requirement until every acceptance criterion is verified: plan from its flows, change the code, a test per criterion, run, capture, loop |

Claude picks a skill by itself when what you're doing matches its description, so you don't have to know their names.
Typing one always works too.

Every claim a model makes is stored with line citations, and codeistory checks them itself (the lines exist,
are inside the function, and contain any quoted text) before storing anything. A claim whose citation fails is
rejected. Inferences are keyed by the code's content hash, so they're redone only when the code changes, and
every view marks them as inferred. Without Claude Code, `cis infer pending` and `cis infer record` do the same
with any model or script (an API-key path that calls the API directly is #36).

The same MCP server (`cis mcp`) works with any MCP client, and gives coding agents the map before they edit:
`show`, `history`, `card`, `entries`, `flow`, `map`, `apps`, `status`.

Ask Claude how something works and the answer comes with a **link to the page's section on it**: the flow, the
step highlighted, and the screenshot or live response beside it. The MCP `link` tool (and `cis link <what>`)
takes a function, an entry point or a few words. A function opens the flow that reaches it: a chart box citing
its lines if a model drew one, else the entry whose calls reach it in the fewest steps (preferring entries with a
screenshot), drilled down to the function's own flow. The link points at a running `cis serve`, else at the
local page, rebuilt when the index is newer.

```text
$ cis link "team required"
file:///…/.codeistory/links/1cb85c185366.html
  opens   flow "GET /users", which reaches loadUsers() through listUsers()
  shows   its screenshot
```

## On every pull request

The GitHub Action posts the card on each PR and edits the same comment on every push. In the careful lane it
adds a `lane:careful` label and requests review from the CODEOWNERS of the changed files; the lane is also a
step output (`steps.<id>.outputs.lane`) to branch on. On pushes to the default branch it keeps the index and
change map current (cached between runs). Copy [examples/codeistory.yml](examples/codeistory.yml):

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: vodoman123/codeistory@main
```

When the PR touches requirements, the comment leads with an **outcome review**: each requirement it touches,
what changes in its criteria (removed words struck through, added words in bold), how many are proved, and
whether a person has accepted the change. Give it this run's test results so proof is for the code under review:

```yaml
- run: pytest --junitxml=junit.xml          # or vitest --reporter=junit, …
- uses: vodoman123/codeistory@main
  with:
    junit: junit.xml
    product-ok: true                        # optional: wait for acceptance before merging
```

Two checks come with it: **codeistory · outcomes** fails only when a criterion people agreed to fails (a refactor
that keeps every criterion green passes; one not yet proved is neutral), and, with `product-ok: true`,
**codeistory · product OK** waits until every requirement whose words the PR changes is accepted (Accept in
`cis serve`, committed to the branch). Make either required in branch protection to block merging on it.

It also adds a check named after the lane (`codeistory · careful lane`, always neutral: a lane informs review
and never blocks a merge by itself). The workflow needs `pull-requests: write` and `issues: write`, and
`checks: write` for the lane check. No model runs in CI by default; AI review
comes from the plugin or an API key.

## Use

```sh
cis -C path/to/repo index                 # index the current code; later runs redo only changed files
cis -C path/to/repo index --coverage coverage/lcov.info
cis index --history                       # also build the change map from every commit (see below)
cis index --since 2025-01-01              # change map from a date only: use this on large, old repos
cis map                                   # files ranked worst first
cis map app/                              # only under a path
cis apps                                  # apps and packages in a monorepo
cis map --app @acme/web                   # one app; works on map, and on the views to come
cis index --app @acme/web                 # index one app and the packages it uses (very large monorepos)
cis show parseInvoice                     # one function: tests, coverage, history, callers, gaps
cis show lib/billing.ts                   # every function in a file
cis history parseInvoice                  # every change to one function, oldest first
cis flow serveStatic                      # how a function runs: branches, loops, early exits, calls
cis view                                  # the codebase as a picture: overview, flows, files; one local HTML page
cis shots                                 # screenshots of pages and responses of GET routes, from the running app
cis before-after                          # what a change does to the screens, side by side
cis launch                                # a launch readiness review per deployable app, drafted from the code
cis reqs                                  # requirements: flows covered, criteria verified, drift
cis reqs import                           # two-way sync with the trackers you use (found, no config)
cis serve                                 # the app: an inbox of what needs you, and a page per requirement with its proof
cis tui                                   # the same, by keyboard in the terminal
cis hunt                                  # where bugs are most likely, with the facts behind each target
cis siblings Panel                        # classes of a kind side by side: which handles what
cis noticed parseInvoice --test "…"       # would a test notice if a decision went the other way?
cis docs                                  # docs that may be stale: older than the code they describe
cis trend src                             # open gaps per folder over the last 8 weeks (needs --history)
cis tickets sync                          # link changes to their PRs, issues and tracker keys
cis entries --app api                     # where execution starts: routes, screens, handlers, CLIs, jobs
cis flow "POST /checkout" --app api       # end to end from an entry point, 3 calls deep (--depth N)
cis card                                  # what this branch (and uncommitted work) does, vs the default branch
cis card main..feature                    # or any range; A...B compares from the merge-base
cis status
```

### Requirements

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

   **Accept a build.** When a requirement someone changed is built and every criterion is proved, it waits in the
   inbox. Its review shows only what changed: each criterion's words as a diff against the default branch, the
   outcome before and after (captures are kept by the commit they were taken on), and a warning when a reworded
   criterion is proved only by tests that didn't change. Unchanged criteria fold to one line. **Accept**
   confirms it against the code as it is; **Send back** takes one sentence, which the agent reads as its next
   instruction (`/codeistory:build`), and the requirement reads "sent back" until the code changes.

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
4. **Verify**: tests that name a criterion, or that it names, pass or fail from a JUnit report (`cis reqs
   verify --junit report.xml`), and results go stale when the code changes. A model's verdict on the code, a
   screenshot or an API response cites its lines (quotes checked) and holds until the code, the criterion or
   the capture changes. Metrics: the flow emits it, and an alert watches it.
5. **Coverage, both ways** (`cis reqs`, the Overview and the Requirements view): flows no confirmed requirement
   covers, requirements whose flows don't exist yet, criteria with no evidence.
6. **Drift on every change**: the PR card lists requirements whose flows the change touches. "Its code
   changed, the requirement didn't; check it still holds" catches behaviour that moved without anyone agreeing.
   The launch review leads with requirements: failing criteria are high risks.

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
  none. The rest of the description, and Jira's formatting, are kept.
- **Status.** Each linked ticket gets one comment saying what's proved, edited in place when that changes. The
  first sync only notes where things stand, so connecting doesn't comment on every ticket.
- **Conflicts.** Changed on both sides since the last sync: neither is overwritten, and the sync says which.
- **New tickets** only when you ask: `cis reqs push R-014 [--to jira]`.

`cis reqs import --dry-run` shows what would be written and changes nothing. `"write": false` on a source keeps
it read-only, `"comment": false` turns off the status comment. To choose sources yourself instead of detection,
`cis reqs import --init` writes `codeistory.reqs.json`:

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

### Starting a new project

`cis new` in an empty folder (or any repo without requirements) starts from what the product must do, not from code:

1. **Describe.** The app opens on one box: what people should be able to do, in a few sentences, or a pasted PRD
   or issue list. Nothing is written to the repo yet.
2. **Draft.** `/codeistory:new` in Claude Code turns it into journeys (the paths a person takes, in order), each
   made of requirements with acceptance criteria, plus a few questions where the description is silent ("Someone
   opens a share link while signed out. What happens?"), each with two or three choices. The draft is checked
   before it's kept: every requirement has criteria, every question is about one of them.
3. **Clarify and confirm.** Answer in the app with a click; each answer adds or changes a criterion. **Confirm and
   write reqs/** writes the requirements (agreed) and `reqs/journeys.json` (the order to build in), and commits
   them: the first commit is the agreement, before any code.
4. **Build next.** The **Build** tab shows the journeys as a track, each requirement not built, in progress or
   done, with its screen once it's captured. `cis next` (and `/codeistory:build` with no id) names the first
   requirement, in journey order, that isn't proved; the agent builds it until every criterion is.
5. **Ready to ship.** At the end of the track, launch readiness for someone with no ops team: ready when every
   requirement is proved, every unexpected failure on their flows is logged or reported, and an alarm watches
   each of them. Each check says what's missing (`cis readiness`, `cis alerts` for the detail).

### Re-check on save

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
criterion depends on runs nothing. pytest and vitest are found on their own (the nearest `pyproject.toml` with a
`.venv` or `pytest` on your PATH; the nearest `package.json` with vitest installed); anything else, such as tests
that run in a container, goes in `codeistory.tests.json`:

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

### Bringing in an existing project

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

The questions, one at a time, each with the code it's about and a few choices:

- **Missing check:** an endpoint without the sign-in or permission check its neighbours have, or open to anyone with nothing describing it. Open on purpose, needs a check, or remove it?
- **Two at once:** a check-then-act race (two sign-ups with the same email both pass the "taken?" check). Fine, or fix?
- **Silent failure:** a failure nothing logs or reports. Log it, or fine silently?
- **Left set:** state left set on one path (a loading flag, a lock). Fix?
- **Nothing proves it:** a criterion no test checks. Keep the behaviour and add a test, or should it behave differently?
- **Nothing describes it:** a page or endpoint no requirement covers. Keep it, or remove it?

Each answer is written to `reqs/`: keeping a behaviour adds it as a criterion on the requirement that covers the flow; a fix adds the criterion the code must meet and marks the requirement changed, so it's work for your agent. Answers are kept in `reqs/decisions.json` and aren't asked again. `cis todo` lists the work they created (fixes, tests to add, flows to remove), ticked off as codeistory sees each one proved; `/codeistory:build` in Claude Code works through it. In the terminal: `cis questions`, then `cis questions answer <id> <choice> [--note "…"]`.

### The picture

`cis view` writes one self-contained HTML page (`.codeistory/view.html`, no server, nothing fetched) and opens
it. Pick an app at the top; three views:

- **Overview:** what the app does (in a sentence a model wrote), its main journey as cards (sign up → log in
  → create an item), each with its screenshot when `cis shots` has taken one and what's missing (failures
  nothing reports, untested code, no success metric). Then four numbers at a glance (functions with tests,
  flows with failures nothing reports, flows whose success is measured, live checks), a ranked list of what
  needs attention, the app's pages as a gallery, and everything it does grouped by area.
- **How it works:** every entry point, grouped by area (its URL's first segment past `/api/vN`, or its
  folder) under a plain-English title, with its URL or code name beneath and a dot for its health. A flow
  shows four status cards (tests, failures, success signal, live check), its flowchart, and beside it what
  the page looks like or what the endpoint answered, the step under the pointer explained, and what can go
  wrong. **Summary** is the chart a model drew with `/codeistory:index-ai`, in levels: the top tells the
  story in at most 7 short plain-English boxes, and a box marked "▸ N steps inside" opens its own small
  chart, with a breadcrumb back. Every branch is somewhere: codeistory rejects a chart unless each decision
  and exit, in the entry and in every function the chart goes into, is drawn as a yes/no question or an
  ending, or listed as plumbing (shown under the chart). It also checks that every box cites real lines, that
  decisions are real ifs, endings real returns or throws, and "skip to the next" a real continue. The chart
  is redrawn when any function on the flow changes. **Every step** is the flowchart from the code itself:
  decisions are yes/no diamonds, "No" carries on down and "Yes" branches right, so guard clauses read as side
  exits; calls that leave the code are tagged (database, http, queue, sdk), and a box that calls another
  function opens that function's chart. **Outline** shows every call as an indented list with health marks.
- **Files:** folders and files as a table (lines, functions, share tested, fix commits, line coverage when
  there's a report), sortable, opening on the first folder that has more than one thing in it. A file shows
  its functions, tests, callers, summaries, the flows through it and, with a change map, its open gaps week
  by week; with nothing picked, the commits that opened or closed the most gaps, each with its card.

It follows the system's light or dark mode. Press `/` to search.

### Launch readiness

`cis launch` drafts a launch readiness review (an operational readiness review, a go-live checklist) for each
app you deploy, from the code: `.codeistory/launch/<app>/launch-readiness.md` and a styled `.html` beside it
(`--out docs/launch` to keep them in the repo and review changes in pull requests). A deployable app is reviewed
with the workspace packages it ships. Each review has:

- **a verdict** (ready, ready with risks, not ready) and the rules that set it;
- **top risks**, each with its evidence (`path:line`) and where it came from: the code, alert rules, a live
  check, the repo, or a model's text checked against the lines it cites;
- **the main journey**, step by step with screenshots, and for every entry point: tests (including end-to-end
  tests that call it over HTTP), ways to fail and whether anything reports them, the success signal, whether
  alerts watch it, guards its siblings have that it lacks, the live check, and what it reaches outside the code;
- **how it's run**: health check, error tracking, tracing, metrics, alerts, feature flags, rate limiting,
  migrations and whether they can be undone, outbound calls without a timeout, CI running tests, deploy
  config, runbooks and owners, load tests, and committed placeholder secrets (low when the code refuses them);
- **open questions only an owner can answer** (capacity, rollback, on-call, dependencies, data, rollout,
  security, configuration), each with what the code suggests.

Nothing the code can't show is guessed. A sample: [the full-stack FastAPI template's API](docs/examples/launch-readiness-fastapi-template.md).

### Screenshots

`cis shots` takes a screenshot of every page and calls every GET route of a running app, so the page shows the
product next to its code. `cis shots --init` writes `codeistory.shots.json` with each app's local address
guessed; add how to log in if pages need a session:

```json
{
  "apps": { "frontend": "http://localhost:5173", "app": "http://localhost:8000" },
  "login": { "app": "frontend", "path": "/login", "fields": { "Email": "$ADMIN_EMAIL", "Password": "$ADMIN_PASSWORD" }, "submit": "Log In" },
  "api": { "auth": { "request": "POST /api/v1/login/access-token", "form": { "username": "$ADMIN_EMAIL", "password": "$ADMIN_PASSWORD" }, "token": "access_token" } }
}
```

- **Pages** open in Chromium through Playwright (the repo's own install, or `CIS_PLAYWRIGHT`), logged out
  first so sign-in and sign-up pages look like themselves; pages that send a visitor to sign in are taken
  again after logging in. Each keeps its HTTP status, title, where it ended up and console errors. The same
  steps are written as a Playwright test (`.codeistory/shots/screens.spec.ts`) to copy into your tests and run
  in CI, where it fails on a broken page or a console error.
- **API routes** are called with GET only: `{id}` and `:id` come from `params` in the config or from an
  earlier list response (`/items/{id}` takes an id from `/items/`). POST, PUT, PATCH and DELETE change data,
  so they're called only when listed under `requests` with their body. GETs that look like logging out or
  deleting are skipped. Values under secret-looking keys and bearer tokens are redacted before a response is
  kept.
- `"$NAME"` reads an environment variable, so the config holds no secrets. Only local addresses are contacted
  unless `--allow-remote`. Everything stays in `.codeistory/shots` (ignored by git).

On the full-stack FastAPI template: all 8 pages captured (4 signed in), all 6 GET routes answered, with ids
filled from list responses.

**Screenshots your UI tests already saved** (XCUITest, Android/Compose tests, Playwright, Maestro): no browser
or dev server needed, which is the only way for a SwiftUI or Compose app.

```sh
cis shots --from build/screenshots              # a folder of PNG/JPEG files, searched recursively
cis shots --from build/UITests.xcresult         # an Xcode result bundle: XCUITest attachments, each with its test
```

Each file is attached to the screen it shows, the newest copy of a name first, copied (never moved) into
`.codeistory/shots`; the screen's section shows them beside its flow, with the test that took each one. Matching
never guesses: a file attaches when its name starts with one screen's name after platform words and numbers
(`shop_locked.png` → Shop, `android-1-room.png` → Room), or, when the name says nothing, when its folder or the
XCTest class that took it does (`ShopTests` → Shop). A clear platform word (ios, iphone, ipad, tvos, android)
keeps it to that platform's screens; "phone" or "web" doesn't count, since it could be another surface. The rest
is listed in groups, with the line that attaches each group:

```json
{ "map": { "M~Mobile~Room~*": "Room", "android-tv-*-home*": "Home tv", "home-2*": "Home @ android" } }
```

(`@ <path part>` picks between screens of one name on two platforms.) Test results come the same way:
`cis reqs verify --junit` takes an `.xcresult` for XCTest pass/fail, and Gradle's JUnit XML
(`build/test-results/**/*.xml`) as it is, so criteria linked to Swift or Kotlin tests become verified or failing.

### Before and after

`cis before-after` shows what a change does to the screens. It runs the app as it was (where this branch left the
default branch) and as it is now, in two copies, photographs every screen the same way, and makes one side-by-side
picture of each screen that looks different, with a line around what changed. `.codeistory/before-after/index.html`
has them all in one file. Your folder, index and running app aren't touched.

```sh
cis before-after                       # this branch and uncommitted work, vs the default branch
cis before-after main..feature         # or any range
cis before-after --screen /pricing     # only some screens
```

`codeistory.shots.json` says how to run the app. For a web app, a command that listens on `{port}`:

```json
{ "apps": { "web": "http://localhost:3000" }, "compare": { "start": "npm run dev -- --port {port}" } }
```

`"cwd"` is the folder to run it in, `"app"` picks one of several, and `"install"` (such as `"npm ci"`) runs for the
older version when the lock file changed. `login` and `params` work as they do for `cis shots`. Installed packages and
`.env` files are copied along, and the copies are deleted at the end. The app talks to the same backend and database
as when you run it yourself.

For an iPhone, Apple TV or Android app, or anything whose own tests save pictures, a command and where it puts them:

```json
{ "compare": { "run": "xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=iPhone 17' -resultBundlePath shots.xcresult", "images": "shots.xcresult" } }
```

Pictures are matched by name. `"ignoreTop"` leaves out a strip at the top, in pixels, for a status bar with a clock.

The new version is photographed twice. What differs between the two takes moves by itself, so it isn't counted, and
neither is anything else that's different right beside it on the same line. Web pages also have their animations off
and their clock stopped. If your UI tests are slow, `"once": true` skips the second take, but then whatever moves or is
random shows as a change.

In Claude Code, the plugin does this on its own after a change you could see.

### Drill down, and search

When a model has drawn them (`/codeistory:index-ai`), the Overview leads with the app's **main journey**: the
critical path through it, such as sign up → log in → create an item, or index → review a change → explore. Click a
step to see how that entry point works: its own critical path, in a few plain-English steps. Click a step there
to open its branches: the checks, failures and skips, down to every decision in the code.

The search box (and `cis search <words>`, and the MCP `search` tool) finds code by what it says and what it
means, ranked: function names split into words (`getUserByEmail` is "get user by email"), the words in its code,
its string literals (error messages, log lines, SQL), its doc comment, and what models wrote about it (its
summary and the chart boxes that cite it). Words match by prefix and stem ("passwords" finds "password"). A hit
on a chart box opens that chart at the right level with the box highlighted; a function opens its file. The
address always names what's open (`#go=<flow or step>`, `#fn=<function>`), so any view can be copied and shared.

### How a function runs

`cis flow <function>` shows a function as branching logic, from its syntax alone:

```text
serveStatic()                           src/middleware/serve-static/index.ts:38
└─ returns async (c, next) =>
   ├─ if c.finalized            → return next()
   ├─ if c.req.method !== 'GET' && c.req.method !== 'HEA… → return next()
   ├─ getContent()
   ├─ if content instanceof Response → return c.newResponse(content.body, content)
   ├─ if content != null
   │  ├─ getMimeType() → c.header()
   │  ├─ if options.precompressed && (!mimeType || COMPRESS…
   │  │  └─ for (const encoding of ENCODINGS_ORDERED_KEYS) ↻
   │  │     ├─ if !acceptEncodingSet.has(encoding) → continue
   │  │     └─ if compressedContent      → c.header() → break
   │  └─ return c.body(content)
   └─ return
```

if/else-if chains, switch and match cases, loops, try/catch/finally, early returns and throws, and the calls
on each path, for TypeScript, JavaScript, Python, Swift (`guard`, `switch`, `do`/`catch`) and Kotlin (`when`,
expression bodies). A function that returns a function (middleware, hooks)
shows the returned function's flow. Conditions are shown as written; plain-language labels come from the
AI layer (#37). End-to-end flows across functions, from an entry point, are next (#31, #32).

### In the terminal

`cis tui` is the map, the card and the flows by keyboard: ↑↓ move, Enter opens, ← or Backspace goes back, `/`
filters a list, `q` quits, and letters jump (`m` map, `c` card, `e` entry points, `a` apps; on a function, `f`
its flow and `h` its history). Home also lists hunt targets and stale docs. No dependencies, works over SSH.

### Tickets

`cis tickets sync` links every change in the change map to the PR behind it (a squash merge's `(#123)`, a merge
commit's "Merge pull request #123"), the issues that PR closes, "fixes #42" in commit messages, and tracker keys
like `PAY-123`. Only explicit references; nothing is guessed. PRs and issues come from GitHub through your `gh`
login or a `GITHUB_TOKEN`. Then `cis history` shows the issue behind each change, the card's "For" line names the
branch's PR or issue, the AI summaries get the tickets' words as context, and a PR or issue labelled as a bug
marks its commit as a fix even when the message doesn't say so. On hono, 71% of changes link to a PR or issue.

### Over time

With a change map, `cis trend [path]` shows each folder's open gaps (public functions with no tests or no
doc) week by week, from the facts the replay recorded at each commit, and `cis map` gains an eight-week
sparkline per file and a list of folders whose gaps keep rising:

```text
  src/jsx/                 127 gaps ( +5)  ▁▁▁▁████   46 untested · 12 fixes
  src/helper/               54 gaps ( -1)  ████▁▁▁▁   14 untested · 10 fixes
```

"Rising" means gaps went up in most recent weeks, not once: a folder that keeps getting worse matters more
than one that has always sat below some line. `--every month`, `--since <date>` and `--json` (every period,
every folder and file) are there for charts. Coverage isn't known for past commits, so it isn't a series.

### Docs that may be stale

`cis docs` lists doc comments whose function changed after them, and Markdown lines that name a function
(`` `pay()` ``) which changed after the line was written, or which no longer exists. All from blame, no model:

```text
  ~  createRouterFactory()'s doc comment last edited 2022-10-02; the code changed 2026-11-03 in febc6e1 "feat: opt-in `pathSeparator` for procedure paths i"
     packages/server/src/unstable-core-do-not-import/router.ts:325
```

To avoid false alarms: a reference that could mean several functions isn't flagged; a method on some value
(`c.stream()`) isn't attributed to a function of the same name; changelogs and migration guides are skipped
(they're meant to name old code); and a function last touched by a sweeping commit (a formatter run over
hundreds of files) isn't judged. The card lists stale docs of the functions a change edits under "fix before
review", `cis show` names them, and `cis map` counts them. `/codeistory:check-docs` then has a model check what each flagged doc claims against the code: a "Contradicts"
verdict must quote both the doc and the code, which codeistory verifies, and `cis docs` shows the verdicts (✗
contradicts, ✓ consistent) next to the flags, marked inferred.

### Edge cases

`cis edges [path]` finds state a function sets and undoes on some paths but not on others (#42): a
`setLoading(true)` with no `setLoading(false)` when the awaited call fails, a lock released on the happy path
but not on the early return, a listener or interval never removed, a transaction never committed or rolled
back. It walks every path of each function's flow; `finally` and `catch` count. A value the function never
undoes is a toggle by design, not a leak, and only fields named like temporary state (loading, busy, pending,
cancelling…) count, so state machines aren't flagged. Each result is a candidate with its path; a test
decides.

It also finds check-then-act races (#44): a function that reads from storage (a database, cache or API
client), checks what it read with a guard that exits, then creates the same thing or changes what it read.
Two requests at once can both pass the check: a duplicate sign-up, or a crash on the unique constraint
instead of a clean error; an oversell when `stock -= qty` follows a stock check. Functions that lock or
upsert (`select_for_update`, `ON CONFLICT`, `get_or_create`, a lock helper, an `F()` update) aren't flagged,
nor are functions every caller reaches holding a lock. A transaction alone doesn't count: at the default
isolation two transactions can both read the old value. In-memory maps don't count.

And endpoints missing a guard their siblings have (#45): among the procedures, routes or mutations in one
router or folder, a guard that at least three quarters of them have and one doesn't. A guard is how the
endpoint is declared (`authenticatedProcedure`, Graphene `permissions = (…)`, FastAPI `Depends(…)`, route
middleware) or a check its code makes (`assertCanEdit`, `check_channel_permissions`, also in a base class it
extends). An endpoint that takes a token from the request (a signing or invite link), or overrides its own
permission check, isn't flagged for lacking the siblings' login. Public endpoints among private ones are
sometimes intended, so the siblings that have the guard are listed for a reviewer to judge.

And classes that ignore something the classes like them handle (#45). A base class often leaves a method empty
for its subclasses to fill in (`onDisconnect() {}`, `def on_delete(self): pass`). When at least two thirds of its
direct subclasses do, and one doesn't, that one is listed with the siblings that do. Coverage can't show this:
the code that's wrong isn't there. A method that does something in the base isn't counted, since leaving that
out is how inheritance is meant to work. `cis siblings <class>` puts a whole family side by side, a row per
method and a column per class, which also shows gaps too few classes fill for `cis edges` to list.

### Would a test notice?

Coverage says a line ran, not that a test would fail if it did the wrong thing. `cis noticed` checks:

```bash
cis noticed src/price.ts::price --test "npx vitest run test/price.test.ts"
```

It turns each decision in the function round (an `if`, an `else if`, a guard, a ternary), one at a time, and runs
your command. The ones that still pass have nothing checking them:

```
✗ No test notices when these go the other way:
  src/price.ts:3  member

2 of 3 noticed (1 by never finishing), in 8s.
Judged only by: npx vitest run test/price.test.ts
```

It works in a copy of the repo, so your files are never touched. Before trusting the tests it checks that they
pass on the untouched copy, that they fail when the file is broken on purpose (otherwise they're testing an
installed package or a container, and it says so), and, at the end, that they still pass with nothing changed.
Your command runs once per decision, so name the tests for that function rather than all of them; `--limit`
(default 20) caps it. A change that doesn't build is "couldn't check", not a pass. Swift's `if let` and conditions
with several parts are skipped. Tests that write to a real database or service do so here too. Results show on the
function's flow until its code changes.

More checks are planned in the Stage 4 milestone: failure paths that skip a step, risky inputs, and a
model's what-if pass.

### Where execution starts

`cis entries` lists each app's entry points and the function each one starts at:

| Kind | Found from |
|---|---|
| routes | `app.get('/x', handler)` and friends (Express, Hono, Fastify, Koa, `app.on(method, path)`), Next.js `route.ts` exports, `pages/api`, FastAPI and Flask decorators |
| screens | Next.js `page.tsx`, the `pages/` directory, Expo Router files (layouts excluded), a Swift `@main` app, Android activities |
| handlers | `serve()` / `Deno.serve()` / `Bun.serve()`, an exported AWS Lambda `handler`, Workers' `export default { fetch }`, Android services and receivers |
| CLIs | package.json `bin`, Python console scripts, `if __name__ == "__main__"`, Click/Typer commands, Kotlin `fun main` |
| jobs | `cron.schedule(...)`, Celery-style task decorators |
| API | for a library with none of the above: its exported functions |

Inline handlers are kept with their lines; a handler built by a factory (`createExpressMiddleware({...})`)
starts at the factory, resolved across packages. An unknown framework falls back to exports, never to a guess.

### End to end

`cis flow "<entry>"` follows an entry point through the code, one app at a time. Each call it makes is marked:

| Mark | Meaning |
|---|---|
| `▾ name()` | expanded: its own flow is shown underneath |
| `▸ name()` | collapsed: past the depth or the ~40-line budget (`--depth N` to open) |
| `↺ name()` | already shown above, or recursion |
| `name() → @acme/ui` | a call into another workspace package: one box, not its code |
| `name() ⇢ database` | where the flow leaves the code: `database`, `http`, `queue` or `sdk` |
| `?name()` | a call that doesn't resolve: shown, never guessed |

```text
POST /checkout → inline handler   apps/api/src/server.ts:4
├─ if !req.body              → return res.status(400).end()
└─ ▾ checkout() → res.json()
   └▾ checkout()  apps/api/src/checkout.ts:3 · no tests
      ├─ ▾ validate() → done() → ▾ price() → db.query() ⇢ database → fetch() ⇢ http → ?mystery()
      │  ├▾ validate()  apps/api/src/checkout.ts:12 · internal
      │  │  └─ if !cart.items            → throw new Error('empty')
      │  └▾ price()  apps/api/src/checkout.ts:13 · internal
      │     └─ return discount(cart)   ▸ discount()
      └─ return format(total)   format() → @shop/money
```

**Health on every step.** Flows carry what the index knows about each line:

| Mark | Meaning |
|---|---|
| `✗ no test takes this` | a branch arm the coverage report never saw taken (LCOV) |
| `✗ 1 of 2 branch outcomes untested` | a branch inside a statement (`a ?? b`, `x ? y : z`, `&&`), or a Cobertura count |
| `✗ not run by tests` | a statement whose line never ran |
| ``✗ no test notices if `member` goes the other way`` | `cis noticed` turned this decision round and every test still passed |
| `● changed` | a line this branch (and the working tree) changes since it left the default branch |
| `⚑ fix 1a2b3c4` | a line last changed by a commit that looks like a fix |

With no coverage report nothing is marked untested; the flow says coverage is unknown. A component's local
handlers (`const onPress = () => …`) show as `defines` and expand like calls, so a screen's flow includes
what its buttons do. `cis flow <function>` shows the same marks for a single function.

Boundaries come from imports: a call on a database, HTTP, queue or SDK client, or on a module of yours that
wraps one. Method calls on local objects and calls to a function's own parameters aren't marked unknown;
they're the noise that would bury the flow. A call on a parameter with a declared type is followed through that type (#7):
`session: SessionDep` where `SessionDep = Annotated[Session, …]` imports sqlmodel's `Session` is a database
call, and `repo: UserRepo` reaches `UserRepo.save()`. Types that are inferred rather than declared aren't
followed (that needs a compiler); following a flow into another service needs runtime traces (#14).

### Monorepos

`cis apps` finds the apps and packages: npm, yarn and pnpm workspaces, lerna, Nx and Turbo `project.json`,
Python packages with their own `pyproject.toml`, and `apps/*`, `packages/*` or serverless-function folders
when nothing declares them. Each is marked an app (it has a server, screens, a CLI or handlers) or a
library. Calls into another workspace package link to its real source, even when the package's `exports`
point at built `dist/` files, and calls through barrel files (`export * from './x'`, a Python package's
`__init__.py`) reach the functions they re-export. When a name could mean functions in several modules, it
stays unlinked rather than guessed.

### The card

`cis card` shows what a change does to the codebase: functions added, changed, renamed and removed, and the
gaps each change opened or closed. With no range it compares your branch and working tree with where the
branch left the default branch, so it's useful before you push.

```text
feature + working tree vs main (3f2a1c9)   NORMAL LANE
Why   #42 Charge in cents, not dollars  (ticket)
Lane  riskiest: refund() (1 past fix, no tests) · 3 risky functions
2 files · 3 functions: 1 added, 2 changed · list them: --all

Where to look
  1  src/pay.ts    pay()     no tests · lost tests
  2  src/pay.ts    refund()  no tests · 1 past fix
  3  src/retry.ts  retry()   no tests · 3 lines

Fix before review
  ✗  retry() has no tests
  ✗  retry() has no doc
  ✗  pay() has no tests
  … 1 more (--all)
```

**Ticket check** (#21): when a branch has a ticket, `/codeistory:review` matches its acceptance criteria to the
changed functions both ways and the card lists the gaps as reviewer questions, marked inferred: "Beyond the
ticket" must quote a changed line, "Not addressed" must quote the criterion from the ticket itself, and
codeistory checks both quotes. Results are tied to the ticket's text and the branch's diff, so they drop off
as soon as either changes.

**Why** is the change's reason (#11): the issue it closes, an agent's task, a decision record, the PR, or its
commits' messages; `cis why <function>` gives the reason trail of every change to a function, and `cis why
<commit>` the reason for one. It keeps to about ten lines with at most three items per list; `--all` shows everything and `--json` gives
the full card to agents and CI. "Past fixes" come from the change map when there is one. Changes are worked
out by the same step the replay uses, so a rename on the card means the same as a rename in history.

**Review findings** from `/codeistory:review` appear on the card under "Review findings (inferred)", each
with the line it cites and the reviewer's confidence. They're keyed by the reviewed code's content, so a
re-review skips functions already reviewed as they are, and they never move the lane: whether AI review earns
a say in the lane is for the AI backtest (#39) to show.

The **lane** (quick, normal, careful) and **where to look** follow a fixed formula, written down in
[docs/LANES.md](docs/LANES.md) before the backtest runs. The default, v1, takes the lane from the riskiest
functions a change touches (past fixes, missing or lost tests, callers), with change size and spread counting
for at most one point each; v0 (`--lanes 0`) weighs size and spread more. On hono's last 60 merges it gives
28 quick, 31 normal and 1 careful.

**Does it work?** `cis backtest` rebuilds the card for every past change and checks whether a later fix
touched the same functions. On five open-source repos, careful-lane changes needed a later fix 3.3× as often as
quick-lane ones (67% vs 20%), passing the 2× bar set in advance. Holding change size fixed shows the careful
lane mostly tracks big changes, though; [docs/BACKTEST.md](docs/BACKTEST.md) has the full results and what v1
changes (#24).

### How it reads code

Code builds the map; AI reads only what the map points to. Parsing, git and test reports map every file
exactly and cheaply, with the same result every run. Meaning (what a function is for, whether a change does
what its ticket asked) is left to a model that reads only the two or three functions that matter on a PR.
Facts and AI inferences are separate layers of the index: AI runs in your own Claude Code session through
the codeistory plugin, or with an API key, and every inference is cached, cited and labelled. [docs/DESIGN.md](docs/DESIGN.md) explains the split and the rules
that follow from it.

### Two ways to index

| | `cis index` | `cis index --history` |
|---|---|---|
| Reads | the current code | the current code, plus every commit on the default branch |
| Gives | functions, tests, coverage, owners, gaps, blame | all of that, plus each function's full history: the change map |
| Cost | one pass over the files | one parse per distinct file version in history |
| hono (450 files, 2,347 commits since 2021) | 5s | 28s |

The change map is opt-in because replaying years of a monorepo is expensive. On a large repo, start with
`--since <date>` to cover recent history only. Once a change map exists, a plain `cis index` keeps it current
by replaying only the commits added since the last run.

The replay walks the default branch's first-parent chain, so each step is one merged PR or direct commit. It
re-parses only the files each step changed (a file version is parsed once, however many commits hold it) and
records an event whenever a function was added, removed, renamed or moved, had its body or signature changed,
gained or lost a doc, or gained or lost tests. A function keeps its history across renames and moves.

Every command takes `--json`. `cis` and `codeistory` are the same command.

Coverage reports are found automatically at `coverage/lcov.info`, `lcov.info`, `coverage.xml`,
`coverage/cobertura-coverage.xml` or `cobertura.xml`, and where Gradle and Maven put JaCoCo and Kover reports, in
the repo and in each module (`build/reports/jacoco/test/jacocoTestReport.xml`, `build/reports/kover/report.xml`,
`target/site/jacoco/jacoco.xml`). JaCoCo counts branch outcomes per line but not which ones ran, so they show as
`1 of 2 branch outcomes untested`.

If the parser can't make sense of part of a file, `cis index` and `cis status` name the file and how many lines, so
a missing function is never mistaken for one that isn't there.

The index lives in `<repo>/.codeistory/index.db`. The folder carries its own `.gitignore`, so it never shows
up in `git status`.

## Gaps it reports

| Gap | Rule |
|---|---|
| no tests | an exported function that no test file calls or renders |
| low coverage | under 50% of its executable lines hit, when a report covers the file |
| no doc | an exported, non-component function without a docstring or `/** */` comment |

Internal and nested helpers aren't flagged: they're tested through the functions that call them.

## Develop

```sh
npm test           # node:test, runs the .ts files directly
npm run typecheck
```

`src/cli.ts` is the entry point. It filters Node's experimental warnings for `node:sqlite`, then loads
`src/main.ts`. Layout: `parse.ts` (tree-sitter), `gitlog.ts`, `coverage.ts`, `owners.ts`, `store.ts` (SQLite),
`links.ts` (incremental test and call resolution), `indexer.ts` (the current code), `replay.ts` (history),
`views.ts` (map, show, history, status).

## Roadmap

Work is tracked in [GitHub Issues](https://github.com/vodoman123/codeistory/issues).

- **Stage 1, the index:** done. What it records, the design decisions and why are in the first commit's message.
- **Stage 2, replay and PR cards:** done. Replay (#1), `cis card` (#2), lanes v0 (#3) and the backtest (#4, #5)
  are in; v0 passed.
- **Stage 3, the visualizer (next):** the [Stage 3 milestone](https://github.com/vodoman123/codeistory/milestone/2).
  See how the code works as branching logic, end to end, one app at a time: apps and packages in a monorepo
  (#29), control flow inside a function (#30), entry points (#31), end-to-end flows (#32), untested and new
  branches on the flow (#33), and the visual map (#27) and flow view (#34) in `cis view`.
- **Known limits** of the current index: issues labelled
  [`limitation`](https://github.com/vodoman123/codeistory/labels/limitation).
- **AI, through Claude Code:** codeistory ships as a Claude Code plugin (#35), so AI runs in your own Claude
  Code session on your own plan, with an API key as the fallback (#36). It adds an AI layer to the index
  (#37: summaries, branch labels, features), a review on every PR (#38), an AI backtest scored only where the
  model can't have seen the answer (#39), and `cis hunt` for bugs confirmed by a failing test (#40).
- **After the visualizer:** lanes v1 (#24), and trends over time: time series (#25), sparklines in `cis map` (#26)
  and history (#28): open gaps per file over time and the commits that moved them most.
- **Doc staleness (#17):** flags docs whose functions changed after them, with no AI. Can ship before the backtest.
- **Later:** issues labelled [`later`](https://github.com/vodoman123/codeistory/labels/later): GitHub Action,
  why records, interactive terminal view, editor extensions, incident learning.
- **All AI work:** issues labelled [`ai`](https://github.com/vodoman123/codeistory/labels/ai), all running
  through the plugin (#35) or an API key (#36) and evaluated before they change the card (#23, #39). How they
  fit together is in [docs/DESIGN.md](docs/DESIGN.md#where-the-ai-runs).

## License

Apache-2.0. See `LICENSE`.
