/**
 * One step of change: apply a set of file changes to the link index and say what happened to each function.
 *
 * Shared by the replay (one step per commit on the default branch) and `cis card` (one step from a branch's
 * base to its head), so "renamed", "lost tests" or "gap opened" mean the same thing in history and on a PR.
 * Pure apart from mutating the index and snapshots it's given: no database, no git.
 */

import type { LinkIndex } from "./links.ts";
import type { FileFacts } from "./parse.ts";

/** A function's facts at one point in time. `lid` is its lineage: the same across renames and moves. */
export interface Snap {
  lid: number;
  fid: string;
  kind: string;
  signature: string;
  bodyHash: string;
  implHash: string;
  lines: number;
  hasDoc: boolean;
  exported: boolean;
  nested: boolean;
  tests: string[];
}

/** A file at the end of the step: its new facts, or null when it was deleted. `from` is a rename's source. */
export interface FileChange {
  path: string;
  facts: FileFacts | null;
  from?: string;
}

export type StepEvent =
  | { kind: "added"; after: Snap; changes: ["added"] }
  | { kind: "removed"; before: Snap; changes: ["removed"] }
  | { kind: "renamed"; before: Snap; after: Snap; changes: string[] }
  | { kind: "changed"; before: Snap; after: Snap; changes: string[] };

/** Gaps a function has, from facts known at any commit. Coverage isn't, so it isn't a gap here. */
export function gapsOf(s: Pick<Snap, "exported" | "nested" | "tests" | "hasDoc" | "kind">): string[] {
  const isPublic = s.exported && !s.nested; // internal helpers are covered through their callers
  const gaps: string[] = [];
  if (isPublic && !s.tests.length) gaps.push("no-tests");
  if (isPublic && !s.hasDoc && s.kind !== "component") gaps.push("no-doc");
  return gaps;
}

export function diffSnaps(a: Snap, b: Snap): string[] {
  const out: string[] = [];
  if (a.bodyHash !== b.bodyHash) out.push("body");
  if (a.signature !== b.signature) out.push("signature");
  if (a.hasDoc !== b.hasDoc) out.push(b.hasDoc ? "doc-added" : "doc-removed");
  if (a.exported !== b.exported) out.push(b.exported ? "exported" : "unexported");
  const before = new Set(a.tests);
  const after = new Set(b.tests);
  if (b.tests.some((t) => !before.has(t))) out.push("tests-added");
  if (a.tests.some((t) => !after.has(t))) out.push("tests-lost");
  return out;
}

export function snapOf(links: LinkIndex, fid: string, lid: number): Snap {
  const { fn } = links.entry(fid)!;
  return {
    lid, fid, kind: fn.kind, signature: fn.signature, bodyHash: fn.bodyHash, implHash: fn.implHash,
    lines: fn.end - fn.start + 1, hasDoc: fn.hasDoc, exported: fn.exported, nested: fn.nested,
    tests: links.testedBy(fid),
  };
}

/** Ids of the source (non-test) functions in the index. */
export const sourceIds = (links: LinkIndex) =>
  [...links.paths()].flatMap((p) => (links.facts(p)!.isTest ? [] : links.idsOf(p)));

/**
 * Apply `changes` to `links`, update `snaps` (live functions by id) to match, and return what happened.
 * `newLid` hands out lineage ids for functions that appear.
 */
export function applyStep(
  links: LinkIndex,
  snaps: Map<string, Snap>,
  changes: FileChange[],
  newLid: () => number,
): { events: StepEvent[]; files: number } {
  const affected = new Set<string>();
  const before = new Map<string, string[]>();
  const touch = (p: string) => {
    if (!before.has(p)) before.set(p, links.facts(p) && !links.facts(p)!.isTest ? links.idsOf(p) : []);
    affected.add(p);
  };
  for (const ch of changes) {
    if (ch.from) {
      touch(ch.from);
      links.set(ch.from, null);
    }
    touch(ch.path);
    links.set(ch.path, ch.facts);
  }
  const testsChanged = links.flush();

  const oldIds = new Set([...before.values()].flat());
  const newIds = new Set([...affected].flatMap((p) => (links.facts(p) && !links.facts(p)!.isTest ? links.idsOf(p) : [])));
  const removed = [...oldIds].filter((id) => !newIds.has(id));
  const added = [...newIds].filter((id) => !oldIds.has(id));
  const events: StepEvent[] = [];

  // A function removed and one added with the same body, in the same step, is a rename or move.
  const byImpl = (ids: string[], impl: (id: string) => string) => {
    const m = new Map<string, string[]>();
    for (const id of ids) m.set(impl(id), [...(m.get(impl(id)) ?? []), id]);
    return m;
  };
  const goneByImpl = byImpl(removed, (id) => snaps.get(id)!.implHash);
  const newByImpl = byImpl(added, (id) => links.entry(id)!.fn.implHash);
  const paired = new Set<string>();
  for (const [impl, gone] of goneByImpl) {
    const fresh = newByImpl.get(impl);
    if (gone.length !== 1 || fresh?.length !== 1) continue;
    const [from, to] = [gone[0], fresh[0]];
    const old = snaps.get(from)!;
    const s = snapOf(links, to, old.lid);
    events.push({ kind: "renamed", before: old, after: s, changes: ["renamed", ...diffSnaps(old, s).filter((x) => x !== "body" && x !== "signature")] });
    snaps.delete(from);
    snaps.set(to, s);
    paired.add(from).add(to);
  }
  for (const id of removed) {
    if (paired.has(id)) continue;
    events.push({ kind: "removed", before: snaps.get(id)!, changes: ["removed"] });
    snaps.delete(id);
  }
  const addedSet = new Set(added);
  for (const id of added) {
    if (paired.has(id)) continue;
    const s = snapOf(links, id, newLid());
    snaps.set(id, s);
    events.push({ kind: "added", after: s, changes: ["added"] });
  }
  const kept = new Set([...newIds].filter((id) => oldIds.has(id)));
  for (const id of testsChanged) if (snaps.has(id) && !paired.has(id) && !addedSet.has(id)) kept.add(id);
  for (const id of kept) {
    const old = snaps.get(id)!;
    const s = snapOf(links, id, old.lid);
    const changes = diffSnaps(old, s);
    if (!changes.length) continue;
    events.push({ kind: "changed", before: old, after: s, changes });
    snaps.set(id, s);
  }
  return { events, files: affected.size };
}
