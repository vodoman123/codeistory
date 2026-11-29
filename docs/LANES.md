# Review lanes, version 0

Every card gets a **review lane** (quick, normal or careful) and a short **where to look** list: the two or
three changed functions to read closely, each with a one-line reason.

This file is the formula. It is written down, and its weights are **frozen**, before the backtest (#4) runs.
The backtest then tunes on half the repos and scores on the other half (#5), so the test can't just confirm
the formula it was tuned on. Changing a weight means a new version of this file (v1, v2, ...), never a
silent edit.

Every input below uses only facts known when the change was made: the code at the base and head, and the
change map up to the base. So the backtest can rebuild the card for any past PR exactly.

## Lane

Five factors, each worth 0 to 2 points (size goes to 3):

| Factor | What it measures | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|
| **Size** | source lines added + deleted | < 50 | 50–299 | 300–999 | ≥ 1,000 |
| **Hotspot** | most past fixes in any changed function | 0 | 1–2 | ≥ 3 | |
| **Untested** | changed or added public functions with no tests after the change, or that lost tests | 0 | 1–2 | ≥ 3 | |
| **Reach** | most callers in other files of any changed function | < 5 | 5–19 | ≥ 20 | |
| **Spread** | owner groups touched (CODEOWNERS; without it, top-level folders) | 1 | 2 | ≥ 3 | |

**Lane from the total:** 0–1 **quick** · 2–4 **normal** · 5 or more **careful**.

A change with no source function changes (docs, config, tests only) is **quick**.

**"Changed function"** means a function whose own code was added, changed, renamed or removed. A function
whose only change is which tests reach it (tests were added, moved or deleted) is not a changed function for
size, hotspot or reach. It does count for **untested** when it lost tests.

Why these five:
- **Size and spread** are the strongest predictors of defect-inducing changes in the just-in-time defect
  prediction literature (Kamei et al., 2013), and they need no history.
- **Hotspot**: code that needed fixes before is likelier to need them again.
- **Untested**: a change no test exercises is one only the reviewer can catch.
- **Reach**: a function many others call spreads a mistake further.

## Where to look

Rank the changed functions (added, changed, renamed; not removed) by:

```
risk = 2 × min(past fixes, 5)
     + 3 if public with no tests after the change
     + 3 if it lost tests
     + min(callers, 20) / 5
     + min(lines / 50, 4)
```

Show the top three with risk above zero, each with its two largest contributions as the reason, e.g.
"6 past fixes · 12 callers".

## Not in v0, on purpose

- **AI authorship** (git-ai notes): rare in the repos the backtest uses, so it can't be weighed yet.
- **Coverage**: unknown for past commits, so the backtest couldn't rebuild it.
- **Model output** of any kind (docs/DESIGN.md, rule 2).
- **Incident data**: P1 (#14). Learned weights from it replace these guesses later.

---

# Review lanes, version 1 (#24)

Written down before any v1 scoring. Motivated by the v0 backtest ([BACKTEST.md](BACKTEST.md)): v0's careful
lane mostly tracked big changes, and it told medium changes (4–9 functions) apart not at all. v1 builds the lane
from the riskiest *functions* a change touches, so a small change to a fragile function can be careful and a
broad mechanical change needn't be.

**Per changed function** (added, changed or renamed code; not removed, not tests-only):

```
risk = 2 × min(past fixes, 3)
     + 2 if public with no tests after the change, or it lost tests
     + 1 if 5–19 callers in other files, 2 if 20 or more
```

**Lane** from four factors:

| Factor | 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| **Riskiest function** (highest risk) | 0–1 | 2–3 | 4–5 | ≥ 6 |
| **Risky functions** (risk ≥ 4) | 0 | 1–2 | ≥ 3 | |
| **Size** (source lines) | < 300 | ≥ 300 | | |
| **Spread** (owner groups) | < 3 | ≥ 3 | | |

0–1 **quick** · 2–3 **normal** · 4 or more **careful**. No code change is quick, as in v0.

**Status: the default since it was scored on the held-out repos** ([BACKTEST.md](BACKTEST.md#lanes-v1-24)).
`--lanes 0` selects v0. Where to look is
unchanged from v0.

**Process.** Tune only on hono, trpc and poetry; any change to the numbers above is recorded below, with why,
before zod and pydantic are scored. Then v1 is frozen and scored once on the held-out repos. v0 stays the
default until v1 beats it there on the 2× bar *and* shows a lane difference within the 4–9-function band.

## v1 tuning notes

**Change 1 (tuning repos only).** As registered, v1 made 31% of changes careful on the tuning set (44% on hono),
and normal barely differed from quick (23% vs 17% needed a later fix). The cause: 3+ past fixes alone gave a
function risk 6, the top "riskiest" band, so any change to a hotspot was careful even when well tested. Moving
the threshold didn't help (careful at 5+ points shrank it to 4%, with one careful change on poetry). So the top
band moves from 6 to **7**: careful needs two kinds of risk in one function (a hotspot that also lacks tests or
has many callers), and a tested hotspot is normal.

| Riskiest function | 0–1 → 0 | 2–3 → 1 | 4–6 → 2 | ≥ 7 → 3 |
|---|---|---|---|---|
