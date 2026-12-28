/**
 * Health on the flow (#33): what the index knows, laid onto each step and each branch arm.
 *
 *   ✗ no test takes this     a branch outcome the coverage report never saw (LCOV `BRDA`)
 *   ✗ n of m untested        branch outcomes a Cobertura report counts but can't place
 *   ✗ no test notices…       a decision that `cis noticed` turned round while every test still passed
 *   ✗ not run by tests       a statement whose line the report saw zero hits for
 *   ● changed                a line this branch (and the working tree) changes vs where it left main
 *   ⚑ fix 1a2b3c4            a line last changed by a commit that looks like a fix (blame)
 *
 * Facts only. With no coverage report, nothing is marked untested: the notes say coverage is unknown.
 */

import * as gitlog from "./gitlog.ts";
import type { Step } from "./flow.ts";
import { unnoticedLines } from "./noticed.ts";
import type { DB } from "./store.ts";

interface BranchRow {
  arms: number[] | null;
  covered: number;
  total: number;
}

export interface OverlayStats {
  coverage: boolean;
  untestedBranches: number;
  untestedLines: number;
  unnoticed: number; // decisions no test would miss, from `cis noticed`
  changed: number;
  fixed: number;
}

/** Per-file lookups are the same for every flow in a run (a `cis view` builds hundreds): share them. */
interface Shared {
  lines: Map<string, Map<number, number> | null>;
  branches: Map<string, Map<number, BranchRow>>;
  unnoticed: Map<string, Map<number, string>>;
  changedLines: Map<string, Set<number>>;
  diffed: boolean; // the repo-wide diff has been read into changedLines
  untracked: Set<string>;
  fixLines: Map<string, Map<number, string>>;
  base: string | null | undefined;
}
const sharedByRepo = new Map<string, { at: string; shared: Shared }>();

export class Overlay {
  private repo: string;
  private db: DB;
  private lines: Shared["lines"];
  private branches: Shared["branches"];
  private changedLines: Shared["changedLines"];
  private fixLines: Shared["fixLines"];
  private shared: Shared;
  private decisions = new Set<string>(); // lines whose branches are already shown on a decision's arms
  private counted = new Set<string>(); // the renderer may ask twice about one step: count each once
  stats: OverlayStats;

  private count(key: string, field: "untestedBranches" | "untestedLines" | "unnoticed" | "changed" | "fixed", n = 1) {
    if (this.counted.has(key)) return;
    this.counted.add(key);
    this.stats[field] += n;
  }

  constructor(repo: string, db: DB) {
    this.repo = repo;
    this.db = db;
    const at = (db.prepare("SELECT value FROM meta WHERE key = 'indexed_at'").get() as { value: string } | undefined)?.value ?? "";
    let entry = sharedByRepo.get(repo);
    if (!entry || entry.at !== at) {
      entry = { at, shared: { lines: new Map(), branches: new Map(), unnoticed: new Map(), changedLines: new Map(), fixLines: new Map(), base: undefined, diffed: false, untracked: new Set() } };
      sharedByRepo.set(repo, entry);
    }
    this.shared = entry.shared;
    this.lines = this.shared.lines;
    this.branches = this.shared.branches;
    this.changedLines = this.shared.changedLines;
    this.fixLines = this.shared.fixLines;
    const has = db.prepare("SELECT 1 FROM line_cov LIMIT 1").get();
    this.stats = { coverage: !!has, untestedBranches: 0, untestedLines: 0, unnoticed: 0, changed: 0, fixed: 0 };
  }

  private lineHits(path: string, line: number): number | undefined {
    if (!this.lines.has(path)) {
      const rows = this.db.prepare("SELECT line, hits FROM line_cov WHERE path = ?").all(path) as { line: number; hits: number }[];
      this.lines.set(path, rows.length ? new Map(rows.map((r) => [r.line, r.hits])) : null);
    }
    return this.lines.get(path)?.get(line);
  }

  private branch(path: string, line: number): BranchRow | undefined {
    if (!this.branches.has(path)) {
      const rows = this.db.prepare("SELECT line, arms, covered, total FROM branch_cov WHERE path = ?").all(path) as any[];
      this.branches.set(path, new Map(rows.map((r) => [r.line, { arms: r.arms ? JSON.parse(r.arms) : null, covered: r.covered, total: r.total }])));
    }
    return this.branches.get(path)!.get(line);
  }

  /** Where the current branch left the default branch; null when there's nothing to compare (on main, clean). */
  private baseCommit(): string | null {
    if (this.shared.base !== undefined) return this.shared.base;
    const main = gitlog.mainRef(this.repo);
    const head = gitlog.head(this.repo);
    const branch = gitlog.currentBranch(this.repo);
    const onMain = !main || branch === main || branch === main.replace(/^origin\//, "");
    this.shared.base = head ? (onMain ? head : (gitlog.mergeBase(this.repo, head, main!) ?? head)) : null;
    return this.shared.base;
  }

  private changed(path: string, line: number): boolean {
    if (!this.shared.diffed) {
      // One diff for the whole repo, and one list of untracked files: per-file git calls cost a process each,
      // which on a large repo was most of `cis view`'s time.
      this.shared.diffed = true;
      const base = this.baseCommit();
      if (base) {
        let path = "";
        for (const l of gitlog.git(this.repo, ["diff", "-U0", "--no-color", base], false).split("\n")) {
          if (l.startsWith("+++ ")) {
            path = l.slice(4).replace(/^b\//, "");
            if (!this.changedLines.has(path)) this.changedLines.set(path, new Set());
            continue;
          }
          const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
          if (!m || !path) continue;
          const start = Number(m[1]);
          const count = m[2] === undefined ? 1 : Number(m[2]);
          for (let i = start; i < start + count; i++) this.changedLines.get(path)!.add(i);
        }
        for (const p of gitlog.git(this.repo, ["ls-files", "--others", "--exclude-standard"], false).split("\n").filter(Boolean)) {
          this.shared.untracked.add(p); // untracked: every line is new
        }
      }
    }
    if (this.shared.untracked.has(path)) return true;
    if (!this.changedLines.has(path)) return false;
    return this.changedLines.get(path)!.has(line);
  }

  private fixedBy(path: string, line: number): string | undefined {
    if (!this.fixLines.has(path)) {
      const m = new Map<number, string>();
      const row = this.db.prepare("SELECT blame FROM file_cache WHERE path = ?").get(path) as { blame: string | null } | undefined;
      if (row?.blame) {
        const b = JSON.parse(row.blame) as { shas: string[]; lines: number[]; meta: Record<string, { subject: string }> };
        b.lines.forEach((i, n) => {
          const sha = b.shas[i];
          const subject = b.meta[sha]?.subject;
          if (subject && gitlog.isFix(subject)) m.set(n + 1, sha.slice(0, 7));
        });
      }
      this.fixLines.set(path, m);
    }
    return this.fixLines.get(path)!.get(line);
  }

  /** Before rendering: note every decision whose arms carry per-outcome counts, so statements on the same line
   *  aren't counted again (`if (x) return;`), whatever order the renderer asks in. */
  noteDecisions(path: string, steps: Step[]) {
    for (const s of steps) {
      if ((s.k === "if" || s.k === "switch") && this.branch(path, s.line)?.arms) this.decisions.add(`${path}:${s.line}`);
      const bodies =
        s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : [];
      for (const b of bodies) this.noteDecisions(path, b);
    }
  }

  /** Marks for a step's own line: changed, last touched by a fix, never run. */
  stepMarks(path: string, s: Step): string {
    const out: string[] = [];
    const lines = s.k === "do" ? s.lines : [s.line];
    if (["do", "return", "throw", "jump"].includes(s.k) && lines.some((l) => this.lineHits(path, l) === 0)) {
      out.push("✗ not run by tests");
      for (const l of lines) if (this.lineHits(path, l) === 0) this.count(`L:${path}:${l}`, "untestedLines");
    }
    // Branches inside a statement (`a ?? b`, `x ? y : z`, `&&`), or Cobertura counts that can't be placed on
    // an arm. An `if` with per-arm counts is marked on its arms instead.
    let missing = 0;
    let total = 0;
    for (const l of lines) {
      const b = this.branch(path, l);
      const perArm = ((s.k === "if" || s.k === "switch") && !!b?.arms) || this.decisions.has(`${path}:${l}`);
      if (b && !perArm && b.covered < b.total) {
        missing += b.total - b.covered;
        total += b.total;
        this.count(`B:${path}:${l}`, "untestedBranches", b.total - b.covered);
      }
    }
    if (missing) out.push(`✗ ${missing} of ${total} branch outcome${total === 1 ? "" : "s"} untested`);
    if (!this.shared.unnoticed.has(path)) this.shared.unnoticed.set(path, unnoticedLines(this.repo, this.db, path));
    const unnoticed = lines.filter((l) => this.shared.unnoticed.get(path)!.has(l));
    if (unnoticed.length) {
      const cond = this.shared.unnoticed.get(path)!.get(unnoticed[0])!;
      out.push(`✗ no test notices if \`${cond.length > 40 ? `${cond.slice(0, 39)}…` : cond}\` goes the other way`);
      for (const l of unnoticed) this.count(`N:${path}:${l}`, "unnoticed");
    }
    const changed = lines.filter((l) => this.changed(path, l));
    if (changed.length) {
      out.push("● changed");
      for (const l of changed) this.count(`C:${path}:${l}`, "changed");
    }
    const fix = lines.map((l) => this.fixedBy(path, l)).find(Boolean);
    if (fix) {
      out.push(`⚑ fix ${fix}`);
      for (const l of lines) if (this.fixedBy(path, l)) this.count(`F:${path}:${l}`, "fixed");
    }
    return out.length ? `   ${out.join("  ")}` : "";
  }

  /** Mark for one arm of a decision, from LCOV's per-outcome counts on the decision's line. */
  armMark(path: string, s: Step, which: number | "then" | "else"): string {
    const b = this.branch(path, s.line);
    if (!b?.arms) return "";
    this.decisions.add(`${path}:${s.line}`); // `if (x) return;` on one line: don't count the return's branches again
    const i = which === "then" ? 0 : which === "else" ? 1 : which;
    if (i >= b.arms.length) return "";
    if (b.arms[i] === 0) {
      this.count(`A:${path}:${s.line}:${i}`, "untestedBranches");
      return "   ✗ no test takes this";
    }
    return "";
  }
}
