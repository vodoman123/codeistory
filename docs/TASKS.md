# Tasks

The one task list for codeistory. It tracks build work only; each task says what "done" means.
Design decisions and their reasons are summarized in the README and in commit messages.

## Stage 1: index existing code

- [x] **Scaffold.** TypeScript on Node 22.18+, `codeistory` and `cis` commands, SQLite (`node:sqlite`) at
  `<repo>/.codeistory/` (self-ignoring). No native dependencies: tree-sitter is the WASM build.
  Done: `cis --help` runs. (First written in Python, then ported on 2026-11-29 so the CLI, the GitHub Action and
  the editor extensions share one language; the port matched the Python output function for function.)
- [x] **Function index, TypeScript/JS and Python.** tree-sitter; name, kind (function / method / component),
  span, signature, whitespace-insensitive body hash, doc present, exported, nested.
  Done: indexes a 120-file Expo + Supabase app (377 functions) and a 95-file Expo app (473).
- [x] **Content-hash cache.** Parse is keyed by git blob hash; blame by blob + last commit on the path.
  Blame runs 8 files at a time. Done: the 120-file app indexes in 1.5s, re-runs in 0.15s; editing one file re-does one file (test).
- [x] **Git history per function.** Blame of the working tree: commits behind the current lines, how many look
  like fixes, first/last change, uncommitted lines, top authors. File level: all commits, fix commits.
- [x] **Ownership.** CODEOWNERS (last match wins) plus top authors by surviving lines.
- [x] **Coverage.** LCOV and Cobertura, auto-found or `--coverage`; per function and per file.
  Done: Jest LCOV from the 120-file app; Cobertura checked against a pytest-cov report.
- [x] **Links.** Test files → the functions they call or render (JSX counts); call graph by name, resolved
  same file → imported module → unique name, never guessed when ambiguous.
- [x] **Views.** `cis map [path]` (worst first), `cis show <fn|file>`, `cis status`; all take `--json`.
- [x] **Tests.** `npm test`: end-to-end on a throwaway repo plus parser, import, CODEOWNERS and Cobertura cases (10 tests).

### Known limits (fix when they bite)

- History is blame-based: it sees commits behind lines that still exist. Deleted lines and earlier versions of
  the function are invisible. Stage 2's replay is what gives true per-function history.
- Fix detection is commit-message only (`fix:`, "bug", "revert", …). Linked-issue labels come with tickets.
- Name resolution has no type information: `obj.get()` can match any exported `get` the file imports.
- Test links are direct only. A function reached only through a tested caller shows "no tests"; coverage is the
  signal for transitive testing.
- Score weights in `views.fileRows` are guesses (v0). The replay backtest sets them.

## Stage 2: replay and per-change deltas

- [ ] **Replay merges.** Walk first-parent history, re-index only changed files per merge, store a snapshot of
  per-function facts at each merge. Done: a year of the 120-file app replays in under a minute, mostly cache hits.
- [ ] **Change delta.** `cis card [base..head]`: functions added/changed/removed, gaps opened and closed.
  Done: card for the current branch against its merge-base.
- [ ] **Lane v0.** Fixed formula (change size, past fixes in touched functions, missing tests on changed
  functions, owner spread), written down before the backtest runs. Done: every card has a lane and 2–3
  "where to look" functions.
- [ ] **Backtest harness.** Card for every past PR from history before it; label = a later fix commit that changes
  the same function within 90 days. Tune on half the repos, score on the other half.
  Done: careful vs quick fix-rate ratio reported per repo (pass bar ≥ 2×).
- [ ] **Pick the five repos.** Mature, open source, TS or Python, already publishing coverage per commit.

## Later

GitHub Action, MCP server, why records and ticket input, interactive terminal view, editor extensions, incidents (P1).
