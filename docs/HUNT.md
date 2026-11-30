# Hunts (#40)

A finding counts only when a failing test proves it. Each hunt records every candidate, confirmed or not, so the
false-positive rate before verification is visible.

## hono at 717dc17c (2026-11-27)

`cis hunt` ranked targets from the index; candidates came from reading the top ones.

| # | target (rank, signal) | candidate | result |
|---|---|---|---|
| 1 | `serveStatic()` in `src/adapter/deno/serve-static.ts` (1st: 7 past fixes, public, no tests) | `isDir()` uses `Deno.lstatSync`, which doesn't follow symlinks, so a symlinked directory isn't treated as one | **confirmed** |
| 2 | `run()` in `src/helper/streaming/sse.ts` (7th: 5 past fixes, 4 callers) | after `onError`, writing the error event to a stream the client closed throws from an un-awaited promise | discarded: `StreamingApi.write()` swallows write errors |

Before verification: 2 candidates, 1 confirmed (a sample far too small to call it a rate).

### Confirmed: Deno `serveStatic` breaks on a symlinked directory

- **What happens:** for `/link/`, where `link` is a symlink to a directory with an `index.html`, the response is
  `200` and reading its body throws `IsADirectory`. The real directory (`/real/`) serves its `index.html`, and files
  through the same symlink (`/link/a.txt`) are served, so this isn't a deliberate "don't follow symlinks" rule.
- **Why:** `isDir()` calls `lstatSync(path).isDirectory`; for a symlink that's `false`, so the base middleware
  doesn't append `index.html` and `getContent()` opens the directory as a file. The Bun adapter uses `stat()`,
  which follows the link. The line came in with 7a254bc0 (2024-08-11).
- **Test:** [`hunts/hono-deno-serve-static-symlink.test.ts`](hunts/hono-deno-serve-static-symlink.test.ts) fails
  as described; with `statSync` in place of `lstatSync` it passes (checked, then reverted).
- **Signal that pointed there:** rank 1, 7 past fixes, public, no tests.
- **Upstream:** not filed. `hono/deno` is deprecated in favour of `@hono/deno`, which should be checked for the same
  line first; a person files it through hono's contribution process, with the test.
