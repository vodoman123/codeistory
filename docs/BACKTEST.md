# Backtest results: lanes v0

**Question:** do changes the card puts in the careful lane really need fixes more often than quick-lane ones?

**Verdict:** v0 passes the bar it was given in advance, pooled (2.9×) and on both held-out repos (2.9×). But checking within
changes of similar size shows the careful lane mostly means "big change", and the lanes don't tell
medium-sized changes apart. Those are the targets for v1 (#24).

Run it yourself: `cis index --since "2 years ago"` then `cis backtest` (writes every change and its label to
`.codeistory/backtest-v0.json`).

## Method

- **Changes:** every commit on the default branch's first-parent chain in the year before the last 90 days,
  so every change has had a full 90 days to need a fix. On these repos almost every one is a squash-merged PR.
- **Card:** built exactly as `cis card` would have built it at the time, using only history before the change
  (tested: a change made before a fix shows no past fixes).
- **Label:** the change *needed a fix* if a later commit that looks like a fix (by its message, #6) changed the
  body or signature of a function the change touched, within 90 days.
- **Counted:** only changes that touched function code. Docs, config and test-only changes are quick by rule
  and can't need a fix to a function, so counting them would flatter the quick lane. 649 of 1,480 changes
  counted.
- **Formula:** lanes v0 exactly as written in [LANES.md](LANES.md) before the run. Nothing was tuned.
- **Pass bar:** careful-lane changes need a later fix at least 2× as often as quick-lane ones.
- **Repos (#5):** tuning set hono, trpc, poetry; held out zod, pydantic. v0 has no tuned weights, so all five
  score it; the split matters from v1 on.

## Results

| Repo | Changes | Quick | Normal | Careful | Careful ÷ quick | |
|---|---|---|---|---|---|---|
| hono (TS) | 176 | 30% of 125 | 51% of 47 | 100% of 4 | 3.3× | pass, few careful |
| trpc (TS) | 40 | 6% of 16 | 25% of 20 | 75% of 4 | 12× | pass, few changes |
| poetry (Python) | 105 | 18% of 73 | 29% of 31 | 0% of 1 | — | can't judge: 1 careful change |
| zod (TS, held out) | 200 | 32% of 103 | 54% of 78 | 79% of 19 | 2.5× | pass |
| pydantic (Python, held out) | 128 | 10% of 79 | 30% of 37 | 42% of 12 | 4.1× | pass |
| **Pooled** | **649** | **23%** (20–28%) | **43%** (36–49%) | **68%** (52–80%) | **2.9×** | **pass** |
| **Held out** | **328** | **23%** (17–29%) | **46%** (37–55%) | **65%** (47–79%) | **2.9×** | **pass** |

Rates are the share of changes that needed a later fix; brackets are 95% Wilson intervals. Pooled, the three
lanes' intervals don't overlap. Every repo uses a two-year change map: one year of history before the
window, then the window.

**Rerun after better call resolution.** The first run (pooled 3.3×, held out 3.0×) predates two fixes to how
calls are linked: imports between workspace packages and through barrel files (`export * from`) now
resolve, and a name that several reachable modules define stays unlinked instead of linking to all of them
(#29). On zod, functions linked to a test went from 95 to 422. Better links change the untested and reach
inputs, and the numbers above are the rerun. The conclusions didn't change.

## What the headline hides

**Within changes of similar size** (pooled):

| Functions changed | Quick | Normal | Careful |
|---|---|---|---|
| 1 | 22% of 234 | 40% of 67 | — |
| 2–3 | 19% of 127 | 42% of 64 | 0% of 1 |
| 4–9 | 51% of 35 | 48% of 65 | 50% of 12 |
| 10+ | — | 35% of 17 | 78% of 27 |

- **Small changes:** the lanes carry real information beyond size. A change of one to three functions in the
  normal lane needed a fix about twice as often as one in the quick lane (40% vs 22%, 42% vs 19%). That comes
  from the hotspot and untested factors.
- **Medium changes (4–9 functions): no signal at all.** All three lanes sit at about 50%.
- **Careful is almost all 10+ function changes.** Pooled, careful-lane functions were the *least* likely to be
  fixed later, one by one: 10.9%, against 21.8% for normal and 16.8% for quick. Most of that comes from zod
  (11% against 38%); pydantic is close to even. The careful lane's high rate is largely a count effect: touch
  many functions and one of them is likely to get a fix.
- **Per repo, the small-change signal is uneven:** clear in hono, zod and pydantic, absent in trpc's handful of
  one-function changes. `cis backtest` prints this table for each repo.

**Where to look** listed a later-fixed function in 197 of the 211 changes that needed a fix (93%), but picking
up to three changed functions at random does nearly as well, because most changes touch three or fewer. It
hasn't shown it adds much yet.

## Known weaknesses of this backtest

- **The label reads commit messages** (#6). A "fix typo" counts; a fix in a commit titled "update parser"
  doesn't. Mechanical changes (a linter bump touching many functions) inflate both size and later "fixes".
- **No coverage:** it isn't known for past commits, so v0 can't use it and the backtest can't check it.
- **Small careful lanes** in three of five repos; poetry's single careful change says nothing.

## What v1 should change (#24)

1. **Careful should mean risky functions, not many functions:** weigh per-function risk (hotspot, untested,
   reach) more and raw size less, so a small change to a fragile function can be careful and a broad mechanical
   change needn't be.
2. **Separate medium-sized changes,** where v0 has no signal.
3. **Judge where to look against chance,** and only on changes with more than three changed functions.
4. **Tune on hono, trpc and poetry; score on zod and pydantic.** Write v1 down in LANES.md before scoring.

---

# Lanes v1 (#24)

v1 ([LANES.md](LANES.md#review-lanes-version-1-24)) builds the lane from the riskiest functions a change touches
and caps size and spread at one point each. It was written down before scoring, tuned once on the tuning repos
(the top "riskiest function" band moved from 6 to 7 so careful needs two kinds of risk; recorded in LANES.md),
then frozen and scored once on the held-out repos. Same method, label and change maps as v0 (two years each).

**Tuning repos (hono, trpc, poetry), after the one tuning change:** quick 17%, normal 44%, careful 63% needed a
later fix (3.7×); careful is 7% of changes, against 31% before the change.

**Held out (zod, pydantic), scored once:**

| | Quick | Normal | Careful | Careful ÷ quick |
|---|---|---|---|---|
| v0 | 23% of 182 | 46% of 115 | 65% of 31 | 2.9× |
| **v1** | **21% of 220** | **57% of 76** | **75% of 32** | **3.5×** |

Per repo, v1 beats v0 on both: zod 2.9× (v0 2.5×), pydantic 4.5× (v0 4.1×).

**Medium changes (4–9 functions), held out:** v1 orders the lanes the right way, quick 50% (34–66%), normal 65%
(43–82%), careful 67% (39–86%), where v0 was inverted (62%, 59%, 45%). The samples are small and the intervals
overlap, so this is weak evidence, not proof.

**Still not fixed:** per changed function, held-out careful-lane functions (13.7%) are no likelier to be fixed
than quick ones (13.5%); normal is highest (27.1%). Careful still partly reflects change size, mostly on zod.

**Decision:** v1 is the default (it passed both conditions LANES.md set: the 2× bar on held-out repos and a lane
difference in the 4–9 band, the second only weakly). v0 stays available with `--lanes 0`. The per-function gap
is the next thing to work on; incident data (#14) and AI review (#39) are the planned sources of better signals.

## Rerun with the corrected fix label (#6)

Fix detection stopped counting cosmetic fixes ("fix typo", `fix(docs):`, `fix(deps): update …`), which removed
135 of trpc's 410 "fix" commits, 58 of zod's and 42 of pydantic's. Every change map was rebuilt and both lane
versions re-scored, formulas unchanged. The numbers barely move, because most of those commits never changed a
function's body:

| | Quick | Normal | Careful | Careful ÷ quick |
|---|---|---|---|---|
| v0, held out | 21% of 182 | 46% of 116 | 63% of 30 | 3.0× |
| **v1, held out** | **21% of 222** | **57% of 74** | **72% of 32** | **3.5×** |
| v1, pooled (5 repos) | 22% of 449 | 49% of 150 | 72% of 50 | 3.3× |

Held-out medium changes (4–9 functions): v1 quick 46%, normal 68%, careful 67%; v0 57%, 59%, 45%. Per changed
function, pooled: v1 careful 13.9% against quick 12.2% and normal 20.4%. The conclusions above stand.

## Stale docs (#17): does "code changed after the doc" predict doc fixes?

`cis docs --backtest` walks each default branch oldest first. A **doc fix** is a commit that changes a function's
doc comment or docstring (beyond whitespace and punctuation) without changing its code. Just before each fix it
asks whether `cis docs` would have flagged that doc then (code changed after the doc), and compares with the share
of all documented functions flagged at the same moment. One refinement, made after the first run and recorded
here: commits editing 5 or more docs without code changes are sweeps ("add jsdoc of some modules"), not fixes,
and are left out. No further tuning.

| repo | doc fixes | flagged before the fix | base rate | lift |
|---|---|---|---|---|
| hono | 42 (84 in sweeps) | 12 (29%) | 35% | 0.8× |
| trpc | 42 (97 in sweeps) | 12 (29%) | 26% | 1.1× |
| poetry | 8 | 6 (75%) | 56% | 1.3× |
| zod | 10 | 2 (20%) | 29% | 0.7× |
| pydantic | 236 (408 in sweeps) | 68 (29%) | 28% | 1.0× |
| **pooled** | **338** | **100 (30%)** | **29%** | **1.0×** |

**Result: no better than chance.** About 29% of documented functions are "flagged" at any time, and the docs that
get fixed are flagged at the same rate. Blame-based staleness doesn't find the docs people later fix; most fixed
docs were wrong from the start or wrong in ways no code change caused. The flag stays only as a cheap way to pick
which doc–code pairs a model checks (#18); `cis docs` says the flag alone is unvalidated, and the card doesn't use
it. Markdown flags aren't covered here (they come from blame, which has no cheap past equivalent).
