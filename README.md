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

## Use

```sh
cis -C path/to/repo index                 # first run builds; later runs redo only changed files
cis -C path/to/repo index --coverage coverage/lcov.info
cis map                                   # files ranked worst first
cis map app/                              # only under a path
cis show parseInvoice                     # one function: tests, coverage, history, callers, gaps
cis show lib/billing.ts                   # every function in a file
cis status
```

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
`indexer.ts` (builds the index), `views.ts` (map, show, status).

## Roadmap

Work is tracked in [GitHub Issues](https://github.com/vodoman123/codeistory/issues).

- **Stage 1, the index:** done. What it records, the design decisions and why are in the first commit's message.
- **Stage 2, replay and PR cards:** the [Stage 2 milestone](https://github.com/vodoman123/codeistory/milestone/1).
  Replay past merges (#1), `cis card` (#2), a fixed review-lane formula (#3), and a backtest of the lanes against
  later bug fixes (#4) on five open-source repos (#5).
- **Known limits** of the current index: issues labelled
  [`limitation`](https://github.com/vodoman123/codeistory/labels/limitation).
- **After stage 2 passes its backtest:** issues labelled [`later`](https://github.com/vodoman123/codeistory/labels/later):
  GitHub Action, MCP server, why records, interactive terminal view, editor extensions, incident learning.

## License

Apache-2.0. See `LICENSE`.
