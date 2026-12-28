/**
 * The same requirement, being changed on another branch that isn't merged yet. Two features built side by side can each
 * be agreed to and proved on their own and still say different things about one rule; git finds out at the merge, line by
 * line, and only when the lines touch. Read from the branches this repository has: nothing is fetched.
 */

import { differing, wordsOf } from "./agreed.ts";
import * as gitlog from "./gitlog.ts";
import { loadReqs, REQS_DIR, reqAt, type Req } from "./reqs.ts";

export interface Elsewhere {
  branch: string;
  main: boolean; // the main branch, which moved on since this one left it
  req: string;
  title: string;
  /** What that branch does to its words. */
  changes: { id: string; now: string | null; here: string | null; clash: boolean; number: boolean }[]; // now: there; clash: this branch changes the same words too, to something else; number: both added a criterion with this number, for different things
  other: boolean; // not the same requirement at all: both branches gave a new one this number
}

const DAYS = 30; // older branches are mostly left behind
const MOST = 30;

/** Branches with work the base doesn't have: the main one, then the newest first. Not this one, nor those it's built on or that are built on it. */
function others(repo: string, base: string): { name: string; sha: string; main: boolean }[] {
  const now = gitlog.head(repo);
  const ref = gitlog.mainRef(repo);
  const main = ref && gitlog.revParse(repo, ref);
  const list = gitlog.git(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(symref)", `--no-merged=${base}`, "refs/heads", "refs/remotes/origin"], false);
  // nothing committed here yet: every branch from the same place would seem to be built on this one
  const onThis = (sha: string) => !!now && now !== base && gitlog.isAncestor(repo, now, sha);
  const since = Date.now() / 1000 - DAYS * 86_400;
  const out: { name: string; sha: string; main: boolean }[] = main && main !== base && now && !gitlog.isAncestor(repo, main, now) && !onThis(main) ? [{ name: ref, sha: main, main: true }] : [];
  const heads = new Set<string>();
  const rows = list.split("\n").filter(Boolean).map((l) => l.split("\t"));
  for (const [ref] of rows) if (ref.startsWith("refs/heads/")) heads.add(ref.slice("refs/heads/".length));
  for (const [ref, sha, at, alias] of rows) {
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (alias || Number(at) < since || (ref.startsWith("refs/remotes/") && heads.has(name)) || out.some((x) => x.sha === sha)) continue;
    if ((now && gitlog.isAncestor(repo, sha, now)) || onThis(sha)) continue;
    if (main && gitlog.isAncestor(repo, sha, main)) continue;
    out.push({ name, sha, main: false });
    if (out.length === MOST) break;
  }
  return out;
}

/** The requirements a branch rewords, before and after. A commit doesn't change, so each is read once. */
const read = new Map<string, { file: string; was: Req | null; now: Req }[]>();
function rewords(repo: string, sha: string, base: string): { file: string; was: Req | null; now: Req }[] {
  const from = gitlog.mergeBase(repo, sha, base);
  if (!from) return [];
  const key = `${repo}\t${from}\t${sha}`;
  if (!read.has(key)) {
    if (read.size > 500) read.clear();
    const files = gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", from, sha, "--", REQS_DIR], false).split("\n").filter((f) => /\/R-\d+[^/]*\.md$/.test(f));
    read.set(key, files.flatMap((file) => {
      const now = reqAt(repo, sha, file);
      const was = reqAt(repo, from, file);
      return now && now.status !== "rejected" && now.status !== "inferred" && differing(was ? wordsOf(was) : {}, wordsOf(now)).length ? [{ file, was, now }] : [];
    }));
  }
  return read.get(key)!;
}

/** For each requirement whose words this branch changes: what other branches do to it. */
export function elsewhere(repo: string, base: string, ids: Set<string>): Elsewhere[] {
  if (!ids.size) return [];
  const mine = new Map(loadReqs(repo).filter((r) => ids.has(r.id)).map((r) => [r.id, r]));
  const out: Elsewhere[] = [];
  for (const b of others(repo, base)) {
    for (const { file, was, now } of rewords(repo, b.sha, base)) {
      const r = mine.get(now.id);
      if (!r) continue;
      if (!was && !reqAt(repo, base, r.path) && r.path !== file) {
        out.push({ branch: b.name, main: b.main, req: r.id, title: now.title, changes: [], other: true });
        continue;
      }
      const [old, there, here] = [was ? wordsOf(was) : {}, wordsOf(now), wordsOf(r)];
      const at = reqAt(repo, base, r.path);
      const start = at ? wordsOf(at) : {};
      const changes = differing(old, there).filter((k) => there[k] !== here[k]).map((k) => ({ id: k === "title" ? "Title" : k === "outcome" ? "Outcome" : k, now: there[k] ?? null, here: here[k] ?? null, clash: here[k] !== start[k], number: old[k] === undefined && start[k] === undefined && here[k] !== undefined }));
      if (changes.length) out.push({ branch: b.name, main: b.main, req: r.id, title: r.title, changes, other: false });
    }
  }
  return out;
}

export function elsewhereLine(e: Elsewhere): string {
  if (e.other) return `${e.branch}${e.main ? "" : ", not merged yet,"} has another requirement with this number: ${e.title}. One of them needs a new one.`;
  const same = e.changes.filter((c) => c.number).map((c) => c.id);
  const clash = e.changes.filter((c) => c.clash && !c.number).map((c) => c.id);
  const rest = e.changes.filter((c) => !c.clash).map((c) => c.id);
  const words = [clash.length ? `${clash.join(", ")}, to other words than here` : "", rest.length ? `${rest.join(", ")}${clash.length ? " too" : ""}` : ""].filter(Boolean).join("; ");
  const one = same.length === 1;
  const numbers = same.length ? `${same.join(", ")} ${one ? "is" : "are"} new there and here, and ${one ? "says" : "say"} different things: number ${one ? "it" : "them"} anew on one side, in the tests too, or a test for one passes for the other` : "";
  return `${e.main ? `Changed on ${e.branch} since this branch left it` : `Also being changed on ${e.branch}, not merged yet`}${words ? `: ${words}` : ""}.${numbers ? ` ${numbers}.` : ""}`;
}
