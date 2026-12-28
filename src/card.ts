/**
 * `cis card`: what a change does to the codebase.
 *
 * Compares a base (by default, where the current branch left the default branch) with a head (by default,
 * the working tree, so the card is useful before you push), runs the same step the replay uses, and reports
 * functions added, changed, renamed and removed, with the gaps each change opened or closed.
 *
 * The card follows an information budget: about ten lines, at most three items per list, exceptions only.
 * Everything else is one flag (--all) or --json away. The lane and "where to look" follow docs/LANES.md.
 */

import { baseOf } from "./basetests.ts";
import * as reqsMod from "./reqs.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as gitlog from "./gitlog.ts";
import { LinkIndex } from "./links.ts";
import { loadWorkspace } from "./apps.ts";
import { findings as findingsOf, type Finding } from "./infer.ts";
import { describeStale, staleDocRows } from "./docs.ts";
import { DEFAULT_LANES, laneOf, laneOfV1, laneReasons, lookRisk, type LaneResult } from "./lanes.ts";
import * as owners from "./owners.ts";
import { initParsers, isSourcePath, isTestPath, type FileFacts } from "./parse.ts";
import { collectEntries } from "./entries.ts";
import { httpTestsByFn, linkHttpTests } from "./httptests.ts";
import { linkUiTests } from "./uitests.ts";
import { loadShots } from "./shots.ts";
import { FactsCache, wantedChange } from "./replay.ts";
import { applyStep, gapsOf, snapOf, sourceIds, type FileChange, type Snap, type StepEvent } from "./step.ts";
import { UserError, connect, type DB } from "./store.ts";

const GAP_TEXT: Record<string, string> = { "no-tests": "no tests", "no-doc": "no doc" };

/** Build, dev and test tooling near the repo root: scripts/, tools/, dev/, bin/, e2e/, .github/, fastlane/. */
export const isTooling = (path: string) => /^(?:[^/]+\/)?(scripts?|tools|dev|bin|e2e|\.github|fastlane)\//.test(path);

export interface CardItem {
  id: string;
  path: string;
  name: string;
  kind: StepEvent["kind"];
  changes: string[];
  renamedFrom?: string;
  lines: number;
  public: boolean; // exported and not nested: only public functions have gaps
  callers: number; // functions in other files that call it, after the change
  indirect?: string; // a tested function that reaches it (from the index; working-tree cards only)
  tests: string[];
  lostTests: string[];
  gapsOpened: string[];
  gapsClosed: string[];
  gaps: string[]; // after the change ([] for removed)
  pastFixes: number | null; // commits that looked like fixes and changed this function before; null if unknown
}

export interface Card {
  base: { ref: string; sha: string };
  head: { ref: string; sha: string | null }; // sha null = working tree
  files: number; // source files changed
  counts: { added: number; changed: number; renamed: number; removed: number };
  lane: LaneResult;
  laneReasons: string[];
  whereToLook: { id: string; name: string; path: string; reason: string; risk: number }[];
  items: CardItem[]; // functions whose code changed, most notable first
  fixBeforeReview: { id: string; name: string; problem: string }[];
  closed: { id: string; name: string; what: string }[];
  /** Tickets this change references (#19): the branch's PR, the issues it closes, tracker keys. */
  tickets: { key: string; how: string; title: string | null; url: string | null }[];
  /** The ticket check (#21): beyond the ticket, not addressed, covered. Inferred; for the code as it is now. */
  ticketCheck: { key: string; items: { text: string; model: string }[] } | null;
  /** Why this change was made (#11): from the issue, the agent's task, the PR or the commits. */
  why: { source: string; text: string; ref?: string } | null;
  /** AI review findings (#38) on the changed functions, for their current code. Inferred: never moves the lane. */
  findings: (Finding & { name: string; path: string })[];
  /** Requirements (#62) this change touches, and flows it changes that no requirement covers. */
  requirements?: import("./reqs.ts").ReqImpact | null;
  /** The agreed outcomes it touches, their words against the base, and whether a person accepted them (#70). */
  outcomes?: import("./accept.ts").Outcome[];
}

export interface CardRange {
  base: string;
  head: string | null;
  baseRef: string;
  headRef: string;
}

/** What a person is asked about: the branch, or on the main branch everything since they last answered it all. */
export function changeRange(repo: string, spec?: string): CardRange {
  const r = resolveRange(repo, spec);
  if (spec || r.base !== gitlog.head(repo)) return r;
  const b = baseOf(repo);
  return b.sha === r.base ? r : { ...r, base: b.sha, baseRef: b.ref };
}

/** Work out what to compare. "A..B" and "A...B" (merge-base) as in git; nothing = branch vs default branch. */
export function resolveRange(repo: string, spec?: string): CardRange {
  if (spec) {
    const three = spec.includes("...");
    const [a, b] = spec.split(three ? "..." : "..");
    const headRef = b || "HEAD";
    const head = gitlog.revParse(repo, headRef);
    const baseSha = gitlog.revParse(repo, a || "HEAD");
    if (!head || !baseSha) throw new UserError(`can't resolve '${spec}'`);
    const base = three ? gitlog.mergeBase(repo, baseSha, head) : baseSha;
    if (!base) throw new UserError(`no merge-base for '${spec}'`);
    return { base, head, baseRef: a || "HEAD", headRef };
  }
  const head = gitlog.head(repo);
  if (!head) throw new UserError("the repository has no commits yet");
  const def = gitlog.mainRef(repo);
  const branch = gitlog.currentBranch(repo) ?? "HEAD";
  // On the default branch itself (or with none), the card covers uncommitted work only.
  const onDefault = !def || branch === def || branch === def.replace(/^origin\//, "");
  const base = onDefault ? head : (gitlog.mergeBase(repo, head, def!) ?? head);
  return { base, head: null, baseRef: onDefault ? branch : def!, headRef: `${branch} + working tree` };
}

/**
 * Fixes that changed this function before the change: commits that looked like fixes and changed its body or
 * signature, up to and including `asOf` (the base's position in the change map). Counting later fixes too
 * would let the backtest see the future. Null when unknown.
 */
function pastFixes(db: DB, fid: string, asOf: number | null): number | null {
  const hasMap = db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get();
  if (hasMap) {
    const limit = asOf ?? Number.MAX_SAFE_INTEGER;
    const lin = db
      .prepare("SELECT lid FROM fn_events WHERE fid = ? AND idx <= ? ORDER BY idx DESC LIMIT 1")
      .get(fid, limit) as { lid: number } | undefined;
    if (!lin) return 0;
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM fn_events e JOIN commits c USING (idx)
         WHERE e.lid = ? AND e.idx <= ? AND c.is_fix = 1
           AND (e.changes LIKE '%"body"%' OR e.changes LIKE '%"signature"%')`,
      )
      .get(lin.lid, limit) as { n: number };
    return row.n;
  }
  const row = db.prepare("SELECT fix_commits FROM functions WHERE id = ?").get(fid) as { fix_commits: number } | undefined;
  return row ? row.fix_commits : null; // blame-based, from `cis index`
}

/** Most notable first: gaps opened, then lost tests, then past fixes, then size. v0 order until lanes (#3). */
function notability(i: CardItem): number {
  return i.gapsOpened.length * 3 + (i.lostTests.length ? 3 : 0) + Math.min(i.pastFixes ?? 0, 5) + (i.kind === "added" ? 1 : 0);
}

/** Everything a card step needs. After a step, it describes the head, so the next step can start there. */
export interface CardState {
  repo: string;
  db: DB;
  cache: FactsCache;
  links: LinkIndex;
  snaps: Map<string, Snap>;
  lid: number;
}

/** The code at `base`, as the replay would see it. */
export function loadState(repo: string, db: DB, base: string): CardState {
  const cache = new FactsCache(repo, db);
  const links = new LinkIndex(loadWorkspace(repo, gitlog.listFiles(repo), isSourcePath).aliases);
  const tree = [...gitlog.lsTree(repo, base)].filter(([p, [, mode]]) => wantedChange(p, mode));
  cache.load(tree.map(([p, [blob]]) => [p, blob]));
  for (const [p, [blob]] of tree) links.set(p, cache.facts(p, blob));
  links.flush();
  let lid = 0;
  const snaps = new Map<string, Snap>(sourceIds(links).map((id) => [id, snapOf(links, id, ++lid)]));
  return { repo, db, cache, links, snaps, lid };
}

export async function buildCard(repo: string, range: CardRange, opts: { lanes?: number } = {}): Promise<Card> {
  await initParsers();
  const db = connect(repo, true);
  try {
    const card = cardStep(loadState(repo, db, range.base), range, opts);
    if (range.head === null) {
      const { branchTickets } = await import("./tickets.ts");
      card.tickets = await branchTickets(repo, db, range.base);
    } else {
      const { ticketsOf } = await import("./tickets.ts");
      card.tickets = ticketsOf(db, gitlog.revParse(repo, range.head) ?? range.head);
    }
    card.why = await cardWhy(repo, db, range, card.tickets);
    // Readiness (#56): failures this change adds that nothing reports, metrics and events it removes. The trace
    // reads the code as indexed, so only when the index is of what's being reviewed: the working tree, or HEAD.
    if (range.head === null || gitlog.revParse(repo, range.head) === gitlog.revParse(repo, "HEAD")) {
      const { changeWarnings } = await import("./readiness.ts");
      const paths = [...new Set(card.items.map((i) => i.path))];
      for (const w of changeWarnings(repo, db, range.base, range.head, paths)) card.fixBeforeReview.push(w);
      const { reqImpact, REQS_DIR } = await import("./reqs.ts");
      const reqFiles = [
        ...gitlog.git(repo, ["diff", "--name-only", range.base, ...(range.head ? [range.head] : []), "--", REQS_DIR], false).split("\n"),
        ...(range.head ? [] : gitlog.git(repo, ["ls-files", "--others", "--exclude-standard", "--", REQS_DIR], false).split("\n")),
      ].filter(Boolean);
      const files = gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", range.base, ...(range.head ? [range.head] : [])], false).split("\n").filter(Boolean);
      card.requirements = reqImpact(repo, db, card.items.map((i) => i.id), reqFiles, files, { ref: range.baseRef === "base" ? "the base branch" : range.baseRef, sha: range.base, branch: null });
      if (card.requirements?.touched.length) card.outcomes = (await import("./accept.ts")).outcomeReview(repo, db, range.base, card.requirements.touched.map((t) => t.id));
    }
    if (range.head === null) {
      const { ticketChecks } = await import("./infer.ts");
      for (const t of card.tickets.filter((x) => x.how !== "key")) {
        const items = ticketChecks(db, repo, t.key, range.base);
        if (items.length) {
          card.ticketCheck = { key: t.key, items };
          break;
        }
      }
    }
    return card;
  } finally {
    db.close();
  }
}

/** One card: from the state at `range.base` to `range.head`. Leaves `state` at the head. */
/** UI tests per function id (a screen's own function, or every function of a page its scripts open). */
function uiTestsOf(links: LinkIndex, apps: ReturnType<typeof loadWorkspace>["apps"], repo: string): Map<string, string[]> {
  const facts = new Map<string, FileFacts>();
  for (const p of links.paths()) {
    const f = links.facts(p);
    if (f) facts.set(p, f);
  }
  const out = new Map<string, string[]>();
  const entries = collectEntries(apps, facts, links);
  for (const [id, tests] of httpTestsByFn(linkHttpTests(repo, facts, entries), entries)) out.set(id, tests);
  for (const t of linkUiTests(facts, entries, loadShots(repo))) {
    for (const id of t.entry.targetId ? [t.entry.targetId] : links.idsOf(t.entry.path)) out.set(id, [...new Set([...(out.get(id) ?? []), t.test])]);
  }
  return out;
}

export function cardStep(state: CardState, range: CardRange, opts: { lanes?: number } = {}): Card {
  const { repo, db, cache, links, snaps } = state;
  // Where the base sits in the change map, so past fixes stop there. Before the first commit there is no past.
  const asOf =
    range.base === gitlog.EMPTY_TREE
      ? -1
      : ((db.prepare("SELECT idx FROM commits WHERE sha = ?").get(range.base) as { idx: number } | undefined)?.idx ?? null);

  // What changed, with facts for each new file version (from git, or from disk for the working tree).
  const raw = gitlog.diffRaw(repo, range.base, range.head);
  if (range.head === null) {
    for (const p of gitlog.untrackedFiles(repo)) raw.push({ status: "A", path: p, blob: "0".repeat(40), mode: "100644" });
  }
  const fromGit = raw.filter((c) => c.status !== "D" && !/^0+$/.test(c.blob) && wantedChange(c.path, c.mode));
  cache.load(fromGit.map((c) => [c.path, c.blob]));
  const changes: FileChange[] = [];
  for (const c of raw) {
    const from = c.status === "R" && c.from && isSourcePath(c.from) ? c.from : undefined;
    if (!isSourcePath(c.path)) {
      if (from) changes.push({ path: from, facts: null });
      continue;
    }
    let facts = null;
    if (c.status !== "D" && gitlog.isFileMode(c.mode)) {
      let blob = c.blob;
      if (/^0+$/.test(blob)) {
        const full = join(repo, c.path);
        if (!existsSync(full) || !statSync(full).isFile()) continue;
        blob = cache.loadContent(c.path, readFileSync(full));
      }
      facts = cache.facts(c.path, blob);
    }
    changes.push({ path: c.path, from, facts });
  }

  // UI tests, and tests that ask over HTTP, run the code from outside, so no call links them: the same linker cis show uses, on the code before
  // and after the change, so a screen with UI tests is never "no tests" and a removed UI test is a lost test
  const ws = loadWorkspace(repo, gitlog.listFiles(repo), isSourcePath);
  const uiBefore = uiTestsOf(links, ws.apps, repo);
  const { events, files } = applyStep(links, snaps, changes, () => ++state.lid);
  const uiAfter = uiTestsOf(links, ws.apps, repo);
  const withUi = (snap: Snap | null, ui: Map<string, string[]>) => (snap ? { ...snap, tests: [...new Set([...snap.tests, ...(ui.get(snap.fid) ?? [])])].sort() } : null);
  const items: CardItem[] = [];
  const closed: Card["closed"] = [];
  for (const e of events) {
    const before = withUi(e.kind === "added" ? null : e.before, uiBefore);
    const after = withUi(e.kind === "removed" ? null : e.after, uiAfter);
    const now = (after ?? before)!;
    const name = now.fid.split("::")[1].replace(/@\d+$/, "");
    const gapsBefore = before ? gapsOf(before) : [];
    const gapsAfter = after ? gapsOf(after) : [];
    const lostTests = before && after ? before.tests.filter((t) => !after.tests.includes(t)) : [];
    const opened = after ? gapsAfter.filter((g) => !gapsBefore.includes(g)) : [];
    const closedGaps = after && before ? gapsBefore.filter((g) => !gapsAfter.includes(g)) : [];
    for (const g of closedGaps) closed.push({ id: now.fid, name, what: g === "no-tests" ? "gained tests" : "gained a doc" });
    // Functions whose own code didn't change (only their tests did) aren't "changed" items.
    const codeChanged = e.kind !== "changed" || e.changes.some((c) => !c.startsWith("tests-"));
    if (!codeChanged && !lostTests.length) continue;
    items.push({
      id: now.fid,
      path: now.fid.split("::")[0],
      name,
      kind: e.kind,
      changes: e.changes,
      renamedFrom: e.kind === "renamed" ? e.before.fid : undefined,
      lines: now.lines,
      public: now.exported && !now.nested,
      callers: 0,
      tests: after?.tests ?? [],
      lostTests,
      gapsOpened: opened,
      gapsClosed: closedGaps,
      gaps: gapsAfter,
      pastFixes: before ? pastFixes(db, before.fid, asOf) : null, // a function new in this change has no past
    });
  }

  // ---- lane inputs (docs/LANES.md): all from the base, the head and the change map up to the base
  const live = items.filter((i) => i.kind !== "removed");
  const callers = callersOf(links, new Set(live.map((i) => i.id)));
  for (const i of live) i.callers = callers.get(i.id) ?? 0;
  const numstat = gitlog.diffNumstat(repo, range.base, range.head);
  let sourceLines = 0;
  const changedSource = new Set<string>();
  for (const [p, n] of numstat) {
    if (!isSourcePath(p) || isTestPath(p)) continue;
    sourceLines += n;
    changedSource.add(p);
  }
  if (range.head === null) {
    for (const p of gitlog.untrackedFiles(repo)) {
      if (!isSourcePath(p) || isTestPath(p)) continue;
      try {
        sourceLines += readFileSync(join(repo, p), "utf8").split("\n").length;
        changedSource.add(p);
      } catch {}
    }
  }
  const rules = range.head ? owners.load(repo, (p) => gitlog.showFile(repo, range.head!, p)) : owners.load(repo);
  const groups = new Set(
    [...changedSource].map((p) => (rules.length ? owners.ownersFor(rules, p).join(" ") || "(unowned)" : p.includes("/") ? p.split("/")[0] : ".")),
  );
  // "Changed" in docs/LANES.md means the function's own code changed; a function whose tests moved didn't.
  // Untested is the exception: it also counts functions that lost tests, code changed or not.
  const codeItems = items.filter((i) => i.kind !== "changed" || i.changes.some((c) => !c.startsWith("tests-")));
  const laneInputs = {
    codeChanged: codeItems.length > 0,
    sourceLines,
    maxPastFixes: Math.max(0, ...codeItems.map((i) => i.pastFixes ?? 0)),
    untested: live.filter((i) => (i.public && !i.tests.length) || i.lostTests.length).length,
    maxCallers: Math.max(0, ...codeItems.filter((i) => i.kind !== "removed").map((i) => i.callers)),
    ownerGroups: Math.max(1, groups.size),
  };
  const lane =
    (opts.lanes ?? DEFAULT_LANES) === 1
      ? laneOfV1(
          codeItems.filter((i) => i.kind !== "removed").map((i) => ({ name: i.name, pastFixes: i.pastFixes ?? 0, untestedOrLost: (i.public && !i.tests.length) || i.lostTests.length > 0, callers: i.callers })),
          laneInputs,
        )
      : laneOf(laneInputs);
  const whereToLook = codeItems
    .filter((i) => i.kind !== "removed")
    .map((i) => {
      const { risk, reason } = lookRisk({
        pastFixes: i.pastFixes ?? 0,
        untestedPublic: i.public && !i.tests.length,
        lostTests: i.lostTests.length > 0,
        callers: i.callers,
        lines: i.lines,
      });
      return { id: i.id, name: i.name, path: i.path, reason, risk };
    })
    .filter((w) => w.risk > 0)
    // the product's code first: build, dev and test tooling only when there isn't enough of it to fill the list
    .sort((a, b) => Number(isTooling(a.path)) - Number(isTooling(b.path)) || b.risk - a.risk || a.id.localeCompare(b.id))
    .slice(0, 3);

  items.sort((a, b) => notability(b) - notability(a) || b.lines - a.lines || a.id.localeCompare(b.id));

  const fixBeforeReview: Card["fixBeforeReview"] = [];
  // tooling's gaps only when the change is nothing but tooling; a missing doc is never a reason to hold a review
  // (it stays in the full list, --all)
  const onlyTooling = items.every((i) => isTooling(i.path));
  for (const i of items) {
    if (isTooling(i.path) && !onlyTooling) continue;
    for (const g of i.gapsOpened) if (g !== "no-doc") fixBeforeReview.push({ id: i.id, name: i.name, problem: GAP_TEXT[g] });
    if (i.lostTests.length) fixBeforeReview.push({ id: i.id, name: i.name, problem: `lost tests: ${i.lostTests.join(", ")}` });
    // A function this change edits, whose doc (comment or Markdown) wasn't updated after it (#17).
    if (range.head === null && i.kind !== "removed") {
      for (const s of staleDocRows(db, { fid: i.id })) {
        fixBeforeReview.push({ id: i.id, name: i.name, problem: `doc may be stale: ${s.kind === "comment" ? "its doc comment" : `${s.docPath}:${s.docLine}`}` });
      }
    }
  }
  const count = (k: StepEvent["kind"]) => items.filter((i) => i.kind === k).length;
  if (range.head === null) {
    const via = db.prepare("SELECT via FROM indirect_tests WHERE fid = ? ORDER BY steps LIMIT 1");
    for (const i of items) {
      const v = via.get(i.id) as { via: string } | undefined;
      if (v) i.indirect = v.via.split("::")[1];
    }
  }
  // Findings live on the working tree's functions, so they're only meaningful for a working-tree card.
  const reviewFindings = range.head === null
    ? items.filter((i) => i.kind !== "removed").flatMap((i) => findingsOf(db, i.id).map((f) => ({ ...f, name: i.name, path: i.path })))
    : [];
  return {
    base: { ref: range.baseRef, sha: range.base },
    head: { ref: range.headRef, sha: range.head },
    files,
    counts: { added: count("added"), changed: count("changed"), renamed: count("renamed"), removed: count("removed") },
    lane,
    laneReasons: laneReasons(lane),
    whereToLook,
    items,
    fixBeforeReview,
    closed,
    findings: reviewFindings.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0)),
    tickets: [],
    why: null,
    ticketCheck: null,
  };
}

/** For each target id, how many functions in other files call it. */
function callersOf(links: LinkIndex, targets: Set<string>): Map<string, number> {
  const callers = new Map<string, Set<string>>();
  for (const p of links.paths()) {
    const ff = links.facts(p)!;
    if (ff.isTest) continue;
    const ids = links.idsOf(p);
    ff.functions.forEach((fn, k) => {
      for (const name of new Set(fn.calls)) {
        for (const e of links.resolve(p, name)) {
          if (!targets.has(e.id) || e.path === p) continue;
          if (!callers.has(e.id)) callers.set(e.id, new Set());
          callers.get(e.id)!.add(ids[k]);
        }
      }
    });
  }
  return new Map([...callers].map(([id, s]) => [id, s.size]));
}

/** The change's reason (#11): the issue it closes, else the agent's task, the PR, or its commits' messages. */
async function cardWhy(repo: string, db: DB, range: CardRange, tickets: Card["tickets"]): Promise<Card["why"]> {
  const issue = tickets.find((t) => (t.how === "closes" || t.how === "issue") && t.title);
  if (issue) return { source: "ticket", text: issue.title!, ref: issue.key };
  const { whyOf, isGeneric } = await import("./why.ts");
  if (range.head !== null) {
    const w = whyOf(repo, db, gitlog.revParse(repo, range.head) ?? range.head);
    return { source: w.source, text: w.text, ref: w.ref };
  }
  const pr = tickets.find((t) => t.how === "pr" && t.title);
  if (pr) return { source: "pr", text: pr.title!, ref: pr.key };
  const key = tickets.find((t) => t.how === "key");
  const subjects = gitlog.git(repo, ["log", "--format=%s", `${range.base}..HEAD`], false).split("\n").filter((s) => s && !isGeneric(s));
  if (subjects.length) return { source: "commit", text: subjects.length > 1 ? `${subjects.at(-1)} (+${subjects.length - 1} more commits)` : subjects[0], ref: key?.key };
  if (key) return { source: "ticket", text: "(ticket not fetched)", ref: key.key };
  return null;
}

// ---------------------------------------------------------------- rendering

const MARK: Record<StepEvent["kind"], string> = { added: "+", changed: "~", renamed: "→", removed: "−" };

function describe(i: CardItem): string {
  const parts: string[] = [];
  if (i.kind === "added") parts.push("new");
  else if (i.kind === "removed") parts.push("removed");
  else if (i.kind === "renamed") parts.push(`was ${i.renamedFrom!.split("::")[1]}`);
  else if (i.changes.includes("signature")) parts.push("signature changed");
  else if (i.changes.includes("body")) parts.push("changed");
  else parts.push(i.changes.filter((c) => !c.startsWith("tests-")).join(", ") || "tests changed");
  if (i.kind !== "removed") {
    if (i.lostTests.length) parts.push("lost tests");
    else if (i.tests.length) parts.push(`${i.tests.length} test file${i.tests.length === 1 ? "" : "s"}`);
    else if (i.indirect) parts.push(`tested via ${i.indirect}()`); // #8: reached from a tested caller
    else parts.push(i.public ? "no tests" : "internal"); // internal helpers are tested through their callers
  }
  if (i.pastFixes) parts.push(`${i.pastFixes} past fix${i.pastFixes === 1 ? "" : "es"}`);
  return parts.join(" · ");
}

/** What the change means for the requirements, whatever kind of file it is in. */
function requirementLines(card: Card): string[] {
  const out: string[] = [];
  if (card.requirements && (card.requirements.touched.length || card.requirements.reached.length || card.requirements.unspecified.length)) {
    const { renderImpact } = reqsMod;
    out.push("", "Requirements");
    out.push(...renderImpact(card.requirements));
    // the words that changed, and whether a person accepted them (#70)
    for (const o of card.outcomes ?? []) {
      for (const c of o.changes) out.push(`       ${o.id} ${c.id}${c.kind === "added" ? " (new)" : ""}: ${c.words.map((w) => (w.op === "=" ? w.t : w.op === "+" ? `{+${w.t}+}` : `[-${w.t}-]`)).join("")}`);
      if (o.accepted === false) out.push(`       ${o.id}: waiting on product OK (accept it in cis serve)`);
    }
  }
  return out;
}

export function renderCard(card: Card, all = false): string {
  const short = (s: string | null) => (s ? s.slice(0, 7) : "");
  // Bare names unless two functions on the card share one; then say which file.
  const seen = new Map<string, Set<string>>();
  for (const x of [...card.items, ...card.closed, ...card.whereToLook, ...card.findings.map((f) => ({ name: f.name, id: f.target }))]) seen.set(x.name, (seen.get(x.name) ?? new Set()).add(x.id));
  const label = (x: { id: string; name: string }) =>
    !x.id.includes("::") ? x.name : (seen.get(x.name)?.size ?? 1) > 1 ? `${x.id.split("::")[0]}:${x.name}()` : `${x.name}()`; // a file-level item has no ::

  const title = `${card.head.ref} vs ${card.base.ref} (${short(card.base.sha)})`;
  const lane = `${card.lane.lane.toUpperCase()} LANE`;
  const out = [`${title}   ${lane}`];
  if (!card.items.length && !card.closed.length) {
    out.push("No function changes.", ...requirementLines(card)); // a setting or a requirement can change without one
    return out.join("\n");
  }
  if (card.why) out.push(`Why   ${card.why.ref ? `${card.why.ref} ` : ""}${card.why.text}  (${card.why.source})`);
  if (card.laneReasons.length) out.push(`Lane  ${card.laneReasons.join(" · ")}`);
  const c = card.counts;
  const summary = [
    c.added && `${c.added} added`,
    c.changed && `${c.changed} changed`,
    c.renamed && `${c.renamed} renamed`,
    c.removed && `${c.removed} removed`,
  ].filter(Boolean);
  out.push(`${card.files} file${card.files === 1 ? "" : "s"} · ${card.items.length} function${card.items.length === 1 ? "" : "s"}${summary.length ? ": " + summary.join(", ") : ""}${!all && card.items.length ? " · list them: --all" : ""}`);

  const cap = all ? Infinity : 3;
  const more = (n: number) => (n > cap ? [`  … ${n - cap} more (--all)`] : []);
  const columns = (rows: { path: string; name: string; text: string; mark: string }[]) => {
    const pw = Math.min(Math.max(...rows.map((r) => r.path.length)), 40);
    const nw = Math.min(Math.max(...rows.map((r) => r.name.length)), 32);
    return rows.map((r) => {
      const path = r.path.length <= pw ? r.path : "…" + r.path.slice(-(pw - 1));
      return `  ${r.mark}  ${path.padEnd(pw)}  ${r.name.padEnd(nw)}  ${r.text}`;
    });
  };
  if (card.whereToLook.length) {
    out.push("", "Where to look");
    out.push(...columns(card.whereToLook.map((w, n) => ({ mark: String(n + 1), path: w.path, name: w.name + "()", text: w.reason }))));
  }
  if (card.fixBeforeReview.length) {
    out.push("", "Fix before review");
    for (const f of card.fixBeforeReview.slice(0, cap)) out.push(`  ✗  ${label(f)} ${f.problem.startsWith("no ") ? "has " + f.problem : f.problem}`);
    out.push(...more(card.fixBeforeReview.length));
  }
  out.push(...requirementLines(card));
  if (card.findings.length) {
    out.push("", "Review findings (inferred)");
    for (const f of card.findings.slice(0, cap)) {
      const at = f.citations[0] ? `${f.citations[0].path}:${f.citations[0].start}` : f.path;
      const conf = f.confidence !== null ? ` · ${Math.round(f.confidence * 100)}%` : "";
      out.push(`  ?  ${label({ id: f.target, name: f.name })} ${f.text.length > 90 ? f.text.slice(0, 89) + "…" : f.text}  (${at}${conf})`);
    }
    out.push(...more(card.findings.length));
  }
  if (card.ticketCheck) {
    const gaps = card.ticketCheck.items.filter((i) => !/^covered:/i.test(i.text));
    out.push("", `Ticket check vs ${card.ticketCheck.key} (inferred)`);
    for (const i of (gaps.length ? gaps : card.ticketCheck.items).slice(0, cap)) out.push(`  ?  ${i.text.length > 110 ? i.text.slice(0, 109) + "…" : i.text}`);
    out.push(...more(gaps.length));
  }
  if (card.closed.length) {
    out.push("", "Closed");
    for (const f of card.closed.slice(0, cap)) out.push(`  ✓  ${label(f)} ${f.what}`);
    out.push(...more(card.closed.length));
  }
  // The full list of changed functions is evidence, one flag down.
  if (all && card.items.length) {
    out.push("", "Changed");
    out.push(...columns(card.items.map((i) => ({ mark: MARK[i.kind], path: i.path, name: i.name + "()", text: describe(i) }))));
  }
  return out.join("\n");
}
