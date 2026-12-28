# Finding bugs and gaps

What `cis edges`, `cis siblings`, `cis noticed` and `cis docs` look for, and what they leave out.

[Back to the front page](../README.md)

## Edge cases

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

## Would a test notice?

Coverage says a line ran, not that a test would fail if it did the wrong thing. `cis noticed` checks:

```bash
cis noticed src/price.ts::price --test "npx vitest run test/price.test.ts"
```

It turns each decision in the function round (an `if`, an `else if`, a guard, a ternary, a comparison it returns), one at a time, and runs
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

## Docs that may be stale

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
