# The code map

How your code runs: pictures, flows, entry points, monorepos and trends.

[Back to the front page](../README.md)

## The picture

![The code map: a list of commands on the left, and a flowchart of one of them with its tests and ways to fail](images/code-map.png)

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

## Drill down, and search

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

## How a function runs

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

## Where execution starts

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

## End to end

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

A React screen is followed into its parts (`<Cart />`) as into a call, and each part gets a share of the room, so a big
first one doesn't hide the rest (`--depth` and `--limit` open more). A part that only draws, or only passes a tap on to
whoever uses it (a heading, a button), is left out of the flow; a requirement's rule can still cite its lines.

Boundaries come from imports: a call on a database, HTTP, queue or SDK client, or on a module of yours that
wraps one. Method calls on local objects and calls to a function's own parameters aren't marked unknown;
they're the noise that would bury the flow. A call on a parameter with a declared type is followed through that type (#7):
`session: SessionDep` where `SessionDep = Annotated[Session, …]` imports sqlmodel's `Session` is a database
call, and `repo: UserRepo` reaches `UserRepo.save()`. Types that are inferred rather than declared aren't
followed (that needs a compiler); following a flow into another service needs runtime traces (#14).

## Monorepos

`cis apps` finds the apps and packages: npm, yarn and pnpm workspaces, lerna, Nx and Turbo `project.json`,
Python packages with their own `pyproject.toml`, and `apps/*`, `packages/*` or serverless-function folders
when nothing declares them. Each is marked an app (it has a server, screens, a CLI or handlers) or a
library. Calls into another workspace package link to its real source, even when the package's `exports`
point at built `dist/` files, and calls through barrel files (`export * from './x'`, a Python package's
`__init__.py`) reach the functions they re-export. When a name could mean functions in several modules, it
stays unlinked rather than guessed.

## In the terminal

`cis tui` is the map, the card and the flows by keyboard: ↑↓ move, Enter opens, ← or Backspace goes back, `/`
filters a list, `q` quits, and letters jump (`m` map, `c` card, `e` entry points, `a` apps; on a function, `f`
its flow and `h` its history). Home also lists hunt targets and stale docs. No dependencies, works over SSH.

## Over time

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
