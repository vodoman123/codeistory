# Commands

Every command, what each reads and where results are kept.

[Back to the front page](../README.md)

## All of them

```sh
cis -C path/to/repo index                 # index the current code; later runs redo only changed files
cis -C path/to/repo index --coverage coverage/lcov.info
cis index --history                       # also build the change map from every commit (see Two ways to index)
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
cis journeys                              # what people do from start to finish, clicked through with a picture of each step
cis before-after                          # what a change does to the screens, side by side
cis change                               # the words, screens and API answers this branch changes, who asked, and what needs an answer
cis change --explain "free until 48 hours" # the same in a few plain sentences, written by your own Claude Code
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

## How it reads code

Code builds the map; AI reads only what the map points to. Parsing, git and test reports map every file
exactly and cheaply, with the same result every run. Meaning (what a function is for, whether a change does
what its ticket asked) is left to a model that reads only the two or three functions that matter on a PR.
Facts and AI inferences are separate layers of the index: AI runs in your own Claude Code session through
the codeistory plugin, or with an API key, and every inference is cached, cited and labelled. [DESIGN.md](DESIGN.md) explains the split and the rules
that follow from it.

## Two ways to index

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
