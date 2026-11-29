# Backtest results: lanes v0

**Question:** do changes the card puts in the careful lane really need fixes more often than quick-lane ones?

**Verdict:** v0 passes the bar it was given in advance, pooled and on both held-out repos. But checking within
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
| hono (TS) | 176 | 21% of 77 | 48% of 93 | 83% of 6 | 4.0× | pass |
| trpc (TS) | 40 | 6% of 16 | 25% of 20 | 75% of 4 | 12× | pass, few changes |
| poetry (Python) | 105 | 19% of 75 | 28% of 29 | 0% of 1 | — | can't judge: 1 careful change |
| zod (TS, held out) | 200 | 31% of 99 | 53% of 79 | 77% of 22 | 2.5× | pass |
| pydantic (Python, held out) | 128 | 10% of 80 | 29% of 35 | 46% of 13 | 4.6× | pass |
| **Pooled** | **649** | **20%** (16–25%) | **43%** (37–49%) | **67%** (53–79%) | **3.3×** | **pass** |
| **Held out** | **328** | **22%** (16–28%) | **46%** (37–55%) | **66%** (49–79%) | **3.0×** | **pass** |

Rates are the share of changes that needed a later fix; brackets are 95% Wilson intervals. Pooled, the three
lanes' intervals don't overlap.

## What the headline hides

**Within changes of similar size** (pooled):

| Functions changed | Quick | Normal | Careful |
|---|---|---|---|
| 1 | 18% of 208 | 43% of 93 | — |
| 2–3 | 16% of 111 | 41% of 80 | 0% of 1 |
| 4–9 | 50% of 28 | 49% of 68 | 50% of 16 |
| 10+ | — | 27% of 15 | 79% of 29 |

- **Small changes:** the lanes carry real information beyond size. A one-function change in the normal lane
  needed a fix 2.4× as often as one in the quick lane. That comes from the hotspot and untested factors.
- **Medium changes (4–9 functions): no signal at all.** All three lanes sit at about 50%.
- **Careful is almost all 10+ function changes.** Pooled, careful-lane functions were the *least* likely to
  be fixed later, one by one: 11.6%, against 21.6% for normal and 15.1% for quick. Most of that comes from zod
  (12% against 37%); pydantic goes the other way (13% against 12%). Either way, the careful lane's high rate is
  largely a count effect: touch many functions and one of them is likely to get a fix.
- **Per repo, the small-change signal is uneven:** clear in hono, zod and pydantic, absent in trpc's handful of
  one-function changes. `cis backtest` prints this table for each repo.

**Where to look** listed a later-fixed function in 88–95% of the changes that needed a fix, but picking up to
three changed functions at random would have done nearly as well (65–92%), because most changes touch three or
fewer. It hasn't shown it adds much yet.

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
