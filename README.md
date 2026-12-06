# codeistory

*Code is story.* A per-function map of a codebase: which functions have tests, docs and coverage, how often
each has changed, how often it needed a fix, and who owns it. Built once, then kept current cheaply.

The goal is faster pull-request review: index a codebase once, then give every PR a short card saying how
closely to review it and which two or three functions to read. This repo is stage 1, the index. What comes next is in
[Roadmap](#roadmap).

## Install

Needs Node 22.18 or later. No native dependencies: tree-sitter runs as WebAssembly and SQLite is
built into Node.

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

Every claim a model makes is stored with line citations, and codeistory checks them itself (the lines exist,
are inside the function, and contain any quoted text) before storing anything. A claim whose citation fails is
rejected. Inferences are keyed by the code's content hash, so they're redone only when the code changes, and
every view marks them as inferred. Without Claude Code, `cis infer pending` and `cis infer record` do the same
with any model or script (an API-key path that calls the API directly is #36).

The same MCP server (`cis mcp`) works with any MCP client, and gives coding agents the map before they edit:
`show`, `history`, `card`, `entries`, `flow`, `map`, `apps`, `status`.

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
cis view                                  # the codebase as a picture: map and flows, one local HTML page
cis tui                                   # the same, by keyboard in the terminal
cis hunt                                  # where bugs are most likely, with the facts behind each target
cis docs                                  # docs that may be stale: older than the code they describe
cis trend src                             # open gaps per folder over the last 8 weeks (needs --history)
cis tickets sync                          # link changes to their PRs, issues and tracker keys
cis entries --app api                     # where execution starts: routes, screens, handlers, CLIs, jobs
cis flow "POST /checkout" --app api       # end to end from an entry point, 3 calls deep (--depth N)
cis card                                  # what this branch (and uncommitted work) does, vs the default branch
cis card main..feature                    # or any range; A...B compares from the merge-base
cis status
```

### The picture

`cis view` writes one self-contained HTML page (`.codeistory/view.html`, no server, nothing fetched) and opens
it. Pick an app at the top:

- **Map:** a treemap of the app laid out by folder path, so the layout stays the same from run to run. Size
  is lines of code; colour is untested functions, past fixes, line coverage, or feature (when the AI layer
  has named them). Click a folder name to zoom in; click a file for its functions, tests, changes, callers,
  inferred summaries, and the flows that pass through it. Search dims everything that doesn't match.
- **Flows:** every entry point of the app, by kind: routes, screens, CLI commands (a `switch` on the command),
  MCP tools, jobs. **Simplified** is the chart a model drew with `/codeistory:index-ai`, in levels: the top
  tells the story in at most 7 short plain-English boxes, and a box marked "▸ N steps inside" opens its own
  small chart, with a breadcrumb back. Every branch is somewhere: codeistory rejects a chart unless each
  decision and exit, in the entry and in every function the chart goes into, is drawn as a yes/no question or
  an ending, or listed as plumbing (shown under the chart). It also checks that every box cites real lines,
  that decisions are real ifs, endings real returns or throws, and "skip to the next" a real continue. The
  chart is redrawn when any function on the flow changes; "show lines" puts the code locations under each box. **Every step** is the flowchart from the code itself: it starts
  with what the entry does, decisions are yes/no diamonds ("Item doesn't exist?"), "No" carries on down and
  "Yes" branches right, so guard clauses read as side exits ending in red stops ("Stop: item not found
  (404)") and the main path ends in green. Calls that leave the code are tagged (database, http, queue,
  sdk); a box that calls another function opens that function's chart, with a breadcrumb back. Black labels
  were written by a model through `/codeistory:index-ai` (inferred; each cites its line, which codeistory
  checks); grey ones are read straight from the code. The code sits small under each label ("show code"
  turns it off). **Outline** shows the same flow as an indented list with health marks: untested branches,
  lines changed on this branch, lines fixed before.

- **Time slider** (with a change map): drag back up to two years and the map recolours by that week's untested
  functions, with files not yet written faded and the layout held still so you can follow a folder. The
  commits that opened or closed the most gaps are marked on the timeline; clicking one shows its card. A
  file's panel charts its open gaps week by week.

It follows the system's light or dark mode. Generating it for trpc (51 apps, 758 files, 396 flows) takes
about 13 seconds.

### Production readiness

`cis readiness [app]` asks of each entry point, critical path first: does every failure emit a signal someone
could alert on, does success emit a metric, and is the code on its path tested? It finds what code emits (logs
by level, captured errors from Sentry and similar, metrics from StatsD, Prometheus, Datadog and OpenTelemetry,
product events from PostHog and similar, and traces), then follows every throw and 4xx/5xx return on the
flow to where it's handled: a log just before it, a catch up the call chain that logs (or one that swallows it),
or the framework's global error handler (tRPC `onError`, Express error middleware, Hono, FastAPI, Flask, a
CLI's top level) or Sentry for what's unhandled. It reports failures handled without any signal, expected 4xx
failures separately, handlers that log at error level only for some failures, and critical-path steps that
emit no metric or event, so nothing could tell you they stopped working. Alert rules (in code and in your
monitoring tools) are planned in the Stage 5 milestone.

### Alerts

`cis alerts` finds alert rules kept as code: Prometheus and Alertmanager rules (and PrometheusRule resources),
Grafana alert provisioning, Terraform for Datadog monitors, Sentry issue and metric alerts, Grafana rule groups,
New Relic NRQL conditions and CloudWatch alarms and log metric filters, Datadog monitors as JSON, and AWS CDK
alarms. Each rule is reduced to what it watches (metric names, log text, errors in general) and matched to the
code that emits it, across naming styles (`payments.failed` in StatsD is `payments_failed_total` in
Prometheus). It reports rules nothing in the code feeds (left behind by a rename) and metrics no rule watches.
Rules usually live in an infrastructure repo: `--rules <path>` reads one alongside this code. `cis readiness`
then says whether reported errors would page anyone.

Most rules live in the monitoring tool itself. `cis alerts sync` reads them, read-only, with credentials from the
environment (never stored or printed): Sentry issue and metric alerts plus the top unresolved issues, each
located at the in-app line it fires on (`SENTRY_AUTH_TOKEN`, `SENTRY_ORG`); Datadog monitors (`DD_API_KEY`,
`DD_APP_KEY`); Grafana alert rules (`GRAFANA_URL`, `GRAFANA_TOKEN`); Prometheus's loaded rules
(`PROMETHEUS_URL`); New Relic NRQL conditions (`NEW_RELIC_API_KEY`, `NEW_RELIC_ACCOUNT_ID`); PagerDuty services
and recent incidents (`PAGERDUTY_TOKEN`); CloudWatch alarms through the `aws` CLI. `cis alerts` and
`cis readiness` then use them alongside the rules kept as code, and `cis alerts` lists the errors firing
most, at the code in this repo they come from.

### Share what models wrote

Summaries, labels, charts and journeys cost model tokens, so they're kept and reused until the code they describe
changes. A chart depends only on the code it draws (the entry's own code and the functions it opens), not on
everything past a closed box, and its line references follow that code when lines are added above it.

`cis ai export` writes every result that's valid now to `codeistory-ai.jsonl` at the repo root: sorted, one per
line, small (5 Documenso charts and a journey are 10 KB). Commit it. `cis index` imports it (or run
`cis ai import`), and nothing in it is trusted: each line goes through the same checks as a fresh result, against
the code in that checkout, and is dropped unless that code still hashes the same as the code it was made for. A
team pays for each result once per change, not once per person or CI run.

### Drill down, and search

When a model has drawn them (`/codeistory:index-ai`), the page opens on the app's **critical path**: the main
journey through it, such as sign up → log in → create an item, or index → review a change → explore. Click a
step to see how that entry point works: its own critical path, in a few plain-English steps. Click a step there
to open its branches: the checks, failures and skips, down to every decision in the code.

The search box (and `cis search <words>`, and the MCP `search` tool) finds code by what it says and what it
means, ranked: function names split into words (`getUserByEmail` is "get user by email"), the words in its code,
its string literals (error messages, log lines, SQL), its doc comment, and what models wrote about it (its
summary and the chart boxes that cite it). Words match by prefix and stem ("passwords" finds "password"). A hit
on a chart box opens that chart at the right level with the box highlighted; a function opens its file on the
map.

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
on each path, for TypeScript, JavaScript and Python. A function that returns a function (middleware, hooks)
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

More checks are planned in the Stage 4 milestone: failure paths that skip a step, risky inputs, and a
model's what-if pass.

### Where execution starts

`cis entries` lists each app's entry points and the function each one starts at:

| Kind | Found from |
|---|---|
| routes | `app.get('/x', handler)` and friends (Express, Hono, Fastify, Koa, `app.on(method, path)`), Next.js `route.ts` exports, `pages/api`, FastAPI and Flask decorators |
| screens | Next.js `page.tsx`, the `pages/` directory, Expo Router files (layouts excluded) |
| handlers | `serve()` / `Deno.serve()` / `Bun.serve()`, an exported AWS Lambda `handler`, Workers' `export default { fetch }` |
| CLIs | package.json `bin`, Python console scripts, `if __name__ == "__main__"`, Click/Typer commands |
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
`coverage/cobertura-coverage.xml` or `cobertura.xml`.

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
  and a time slider (#28).
- **Doc staleness (#17):** flags docs whose functions changed after them, with no AI. Can ship before the backtest.
- **Later:** issues labelled [`later`](https://github.com/vodoman123/codeistory/labels/later): GitHub Action,
  why records, interactive terminal view, editor extensions, incident learning.
- **All AI work:** issues labelled [`ai`](https://github.com/vodoman123/codeistory/labels/ai), all running
  through the plugin (#35) or an API key (#36) and evaluated before they change the card (#23, #39). How they
  fit together is in [docs/DESIGN.md](docs/DESIGN.md#where-the-ai-runs).

## License

Apache-2.0. See `LICENSE`.
