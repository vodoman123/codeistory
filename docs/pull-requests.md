# On every pull request

The card, the GitHub Action, and what they check.

[Back to the front page](../README.md)

## The card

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
[LANES.md](LANES.md) before the backtest runs. The default, v1, takes the lane from the riskiest
functions a change touches (past fixes, missing or lost tests, callers), with change size and spread counting
for at most one point each; v0 (`--lanes 0`) weighs size and spread more. On hono's last 60 merges it gives
28 quick, 31 normal and 1 careful.

**Does it work?** `cis backtest` rebuilds the card for every past change and checks whether a later fix
touched the same functions. On five open-source repos, careful-lane changes needed a later fix 3.3× as often as
quick-lane ones (67% vs 20%), passing the 2× bar set in advance. Holding change size fixed shows the careful
lane mostly tracks big changes, though; [BACKTEST.md](BACKTEST.md) has the full results and what v1
changes (#24).

## The GitHub Action

The GitHub Action posts the card on each PR and edits the same comment on every push. In the careful lane it
adds a `lane:careful` label and requests review from the CODEOWNERS of the changed files; the lane is also a
step output (`steps.<id>.outputs.lane`) to branch on. On pushes to the default branch it keeps the index and
change map current (cached between runs). Copy [examples/codeistory.yml](../examples/codeistory.yml):

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: vodoman123/codeistory@main
```

When the PR touches requirements, the comment leads with an **outcome review**: each requirement it touches,
what changes in its criteria (removed words struck through, added words in bold), how many are proved, and
whether a person has accepted the change. Give it this run's test results so proof is for the code under review:

```yaml
- run: pytest --junitxml=junit.xml          # or vitest --reporter=junit, …
- uses: vodoman123/codeistory@main
  with:
    junit: junit.xml
    product-ok: true                        # optional: wait for acceptance before merging
```

Two checks come with it: **codeistory · outcomes** fails only when a criterion people agreed to fails, or
this change removes a flow that carried one out (a refactor that keeps every criterion green passes; one not yet proved is neutral), and, with `product-ok: true`,
**codeistory · product OK** waits until every requirement whose words the PR changes is accepted: a person
agreed to these exact words (Accept in `cis serve`), and the file that adds to `reqs/agreed/` is on the branch. Editing
`status:` by hand doesn't count. Make either required in branch protection to block merging on it.

A test this change edits or removes, for a criterion whose words it leaves alone, is also run as the base branch has it,
in a copy, with pytest, vitest, Node's runner or the one in `codeistory.tests.json`. The comment says so when that version fails.
[What counts as proved, and as agreed](requirements.md#what-counts-as-proved).

It also adds a check named after the lane (`codeistory · careful lane`, always neutral: a lane informs review
and never blocks a merge by itself). The workflow needs `pull-requests: write` and `issues: write`, and
`checks: write` for the lane check. No model runs in CI by default; AI review
comes from the plugin or an API key.

## Tickets

`cis tickets sync` links every change in the change map to the PR behind it (a squash merge's `(#123)`, a merge
commit's "Merge pull request #123"), the issues that PR closes, "fixes #42" in commit messages, and tracker keys
like `PAY-123`. Only explicit references; nothing is guessed. PRs and issues come from GitHub through your `gh`
login or a `GITHUB_TOKEN`. Then `cis history` shows the issue behind each change, the card's "For" line names the
branch's PR or issue, the AI summaries get the tickets' words as context, and a PR or issue labelled as a bug
marks its commit as a fix even when the message doesn't say so. On hono, 71% of changes link to a PR or issue.
