/**
 * Docs that may be stale (#17), from blame alone: no model, exact, and cheap.
 *
 * - A function's own doc comment (or docstring) is flagged when its body was last changed by a later commit
 *   than the doc.
 * - A Markdown line that names a function in backticks (`pay()`) is flagged when that function's body changed
 *   after the line was last edited, or when the name no longer exists in the code but did (change map).
 *
 * "May be stale" is the honest claim: a body can change without changing what the doc says. Which docs really
 * contradict their code is the model's job, on just these flagged pairs (#18).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as gitlog from "./gitlog.ts";
import type { LinkIndex } from "./links.ts";
import { isTestPath, type FileFacts } from "./parse.ts";
import type { DB } from "./store.ts";

export interface StaleDoc {
  docPath: string;
  docLine: number;
  kind: "comment" | "markdown";
  fid: string | null;
  name: string;
  docTime: number;
  fnTime: number;
  fnSha: string;
  fnSubject: string;
  removed: boolean;
  check?: { contradicts: boolean; text: string; model: string } | null; // a model's check of the claims (#18)
}

// Records of the past, not descriptions of the present: they're supposed to name old code.
const NOT_DOCS = /(^|\/)(CHANGELOG|CHANGES|HISTORY|RELEASES?|NEWS|MIGRATION|MIGRATING|UPGRADING|UPGRADE)[^/]*\.mdx?$|(^|\/)(node_modules|dist|build|vendor|changelogs?|migrations?)\//i;
const REF = /`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\([^`]*\)`/g;

interface Blame {
  lines: string[];
  meta: Record<string, gitlog.Commit>;
}

/** The latest commit behind a set of lines; uncommitted lines count as now. */
function latest(b: Blame, lines: number[]): { time: number; sha: string; subject: string } {
  let best = { time: 0, sha: "", subject: "" };
  for (const n of lines) {
    const sha = b.lines[n - 1];
    if (!sha) continue;
    const t = sha === gitlog.UNCOMMITTED ? Math.floor(Date.now() / 1000) : (b.meta[sha]?.time ?? 0);
    if (t > best.time) best = { time: t, sha, subject: sha === gitlog.UNCOMMITTED ? "(uncommitted)" : (b.meta[sha]?.subject ?? "") };
  }
  return best;
}

export async function findStaleDocs(
  repo: string,
  db: DB,
  facts: Map<string, FileFacts>,
  blames: Map<string, Blame>,
  links: LinkIndex,
  files: string[],
): Promise<StaleDoc[]> {
  const out: StaleDoc[] = [];
  const bodyTime = new Map<string, { time: number; sha: string; subject: string }>();
  // Sweeping commits (a formatter or linter run over hundreds of files) touch every line without changing what
  // the code does. Blame can't see past them, so a function last touched by one isn't judged either way.
  const sweeps = new Set(
    (db.prepare("SELECT sha FROM commits WHERE files_changed >= 100").all() as { sha: string }[]).map((r) => r.sha),
  );

  // 1. Doc comments vs their own function's body.
  for (const [path, ff] of facts) {
    if (ff.isTest) continue;
    const b = blames.get(path);
    if (!b?.lines.length) continue;
    const ids = links.idsOf(path);
    ff.functions.forEach((fn, i) => {
      const doc = fn.docLines;
      const body: number[] = [];
      for (let n = fn.start; n <= fn.end; n++) if (!doc || n < doc[0] || n > doc[1]) body.push(n);
      const bt = latest(b, body);
      if (sweeps.has(bt.sha)) return; // last touched by a sweep: can't tell
      bodyTime.set(ids[i], bt);
      if (!doc || !(fn.exported && !fn.nested)) return;
      const dt = latest(b, range(doc[0], doc[1]));
      if (bt.time > dt.time && bt.sha !== dt.sha) {
        out.push({ docPath: path, docLine: doc[0], kind: "comment", fid: ids[i], name: fn.name, docTime: dt.time, fnTime: bt.time, fnSha: bt.sha, fnSubject: bt.subject, removed: false });
      }
    });
  }

  // 2. Markdown lines that name a function.
  // Exported functions the change map saw removed, by their exact name, with when they went.
  const removed = new Map<string, number>();
  const hasMap = !!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get();
  if (hasMap) {
    const rows = db
      .prepare(
        `SELECT e.fid, c.time FROM fn_events e JOIN commits c USING (idx) JOIN lineages l USING (lid)
         WHERE l.alive = 0 AND e.changes LIKE '%"removed"%' AND e.exported = 1 AND e.nested = 0`,
      )
      .all() as { fid: string; time: number }[];
    for (const r of rows) {
      const name = r.fid.split("::")[1].replace(/@\d+$/, "");
      removed.set(name, Math.max(removed.get(name) ?? 0, r.time));
    }
  }
  const byShort = new Map<string, string[]>();
  for (const [path, ff] of facts) {
    if (ff.isTest) continue;
    const ids = links.idsOf(path);
    ff.functions.forEach((fn, i) => {
      if (!fn.exported || fn.nested) return;
      for (const key of new Set([fn.short, fn.name])) byShort.set(key, [...new Set([...(byShort.get(key) ?? []), ids[i]])]);
    });
  }
  for (const doc of files.filter((f) => /\.mdx?$/i.test(f) && !NOT_DOCS.test(f))) {
    let text: string;
    try {
      text = readFileSync(join(repo, doc), "utf8");
    } catch {
      continue;
    }
    const refs: { line: number; name: string }[] = [];
    text.split("\n").forEach((l, i) => {
      if (/^\s*```/.test(l)) return;
      for (const m of l.matchAll(REF)) refs.push({ line: i + 1, name: m[1] });
    });
    if (!refs.length) continue;
    const b = await gitlog.blame(repo, doc);
    if (!b.lines.length) continue;
    const seen = new Set<string>();
    for (const ref of refs) {
      const key = `${ref.line}:${ref.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const parts = ref.name.split(".");
      // `c.stream()`, `opts.next()`: a method on some value; which function it is isn't known, so skip it.
      // `Context.json()` must match a method by its exact qualified name; a bare `pay()` matches by name.
      if (parts.length > 1 && !/^[A-Z]/.test(parts[0])) continue;
      const ids = parts.length > 1 ? (byShort.get(ref.name) ?? []) : (byShort.get(ref.name) ?? []);
      const dt = latest(b, [ref.line]);
      if (ids.length === 1) {
        const bt = bodyTime.get(ids[0]);
        if (bt && bt.time > dt.time) {
          out.push({ docPath: doc, docLine: ref.line, kind: "markdown", fid: ids[0], name: ref.name, docTime: dt.time, fnTime: bt.time, fnSha: bt.sha, fnSubject: bt.subject, removed: false });
        }
      } else if (!ids.length && (removed.get(ref.name) ?? 0) > dt.time) {
        // an exported function by exactly this name was removed after this line was last edited
        out.push({ docPath: doc, docLine: ref.line, kind: "markdown", fid: null, name: ref.name, docTime: dt.time, fnTime: 0, fnSha: "", fnSubject: "", removed: true });
      }
      // several functions with that name: which one the doc means isn't known, so nothing is flagged
    }
  }
  return out;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export function saveStaleDocs(db: DB, rows: StaleDoc[]) {
  db.exec("DELETE FROM stale_docs");
  const ins = db.prepare("INSERT INTO stale_docs VALUES (?,?,?,?,?,?,?,?,?,?)");
  for (const r of rows) ins.run(r.docPath, r.docLine, r.kind, r.fid, r.name, r.docTime, r.fnTime, r.fnSha, r.fnSubject, r.removed ? 1 : 0);
}

export function staleDocRows(db: DB, opts: { fid?: string; prefix?: string } = {}): StaleDoc[] {
  const rows = (
    opts.fid
      ? db.prepare("SELECT * FROM stale_docs WHERE fid = ? ORDER BY doc_path, doc_line").all(opts.fid)
      : db.prepare("SELECT * FROM stale_docs WHERE doc_path LIKE ? || '%' OR fid LIKE ? || '%' ORDER BY removed DESC, fn_time - doc_time DESC").all(opts.prefix ?? "", opts.prefix ?? "")
  ) as any[];
  return rows.map((r) => ({
    docPath: r.doc_path, docLine: r.doc_line, kind: r.kind, fid: r.fid, name: r.name, docTime: r.doc_time, fnTime: r.fn_time,
    fnSha: r.fn_sha, fnSubject: r.fn_subject, removed: !!r.removed,
  }));
}

const day = (t: number) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "—");

export function describeStale(r: StaleDoc): string {
  if (r.removed) return `${r.docPath}:${r.docLine} names ${r.name}(), which no longer exists`;
  const what = r.kind === "comment" ? `${r.name}()'s doc comment` : `${r.docPath}:${r.docLine} (mentions ${r.name}())`;
  return `${what} last edited ${day(r.docTime)}; the code changed ${day(r.fnTime)} in ${r.fnSha === gitlog.UNCOMMITTED ? "uncommitted work" : `${r.fnSha.slice(0, 7)} "${r.fnSubject.slice(0, 50)}"`}`;
}

export function renderStaleDocs(rows: StaleDoc[], limit = 30): string {
  if (!rows.length) return "No docs look stale: every doc comment and every Markdown mention is newer than the code it describes.";
  const out = [`${rows.length} doc${rows.length === 1 ? "" : "s"} may be stale (code changed after them):`, ""];
  const order = [...rows].sort((a, b) => Number(!!b.check?.contradicts) - Number(!!a.check?.contradicts));
  for (const r of order.slice(0, limit)) {
    const mark = r.removed || r.check?.contradicts ? "✗" : r.check ? "✓" : "~";
    out.push(`  ${mark}  ${describeStale(r)}${r.kind === "comment" ? `\n     ${r.docPath}:${r.docLine}` : ""}`);
    if (r.check) out.push(`     ${r.check.text.length > 140 ? r.check.text.slice(0, 139) + "…" : r.check.text}  (inferred, ${r.check.model})`);
  }
  if (rows.length > limit) out.push(`  … ${rows.length - limit} more (--limit or --json)`);
  const checked = rows.filter((r) => r.check).length;
  out.push("", checked
    ? `${checked} checked by a model against the code (✗ contradicts, ✓ consistent); the rest: /codeistory:check-docs.`
    : "\"May be\": the code changed after the doc. On its own that predicts doc fixes no better than chance (docs/BACKTEST.md);\n" +
      "/codeistory:check-docs has a model check what each one claims.");
  return out.join("\n");
}

/**
 * Were docs that later got fixed flagged before the fix? (#17's retrospective check.)
 *
 * Walks the default branch oldest first. A doc fix is a commit that changes a function's doc comment or docstring
 * without changing its code. Just before each fix, the function counts as flagged if its code had changed after its
 * doc, which is exactly what `cis docs` would have said then. The base rate is the share of all documented
 * functions flagged at that same moment, so the lift says how much better than chance the flag picks the docs
 * that needed fixing. Doc comments only: Markdown is flagged from blame, which has no cheap past equivalent.
 * Functions are followed by path and name, so a renamed or moved function starts over.
 */
export interface DocBacktest {
  commits: number;
  fixes: number; // doc-only edits, excluding whitespace and punctuation, and sweeps (5+ docs in one commit)
  sweeps: number; // doc-only edits left out because they were part of a sweep
  flagged: number; // of those, flagged just before
  baseRate: number; // mean share of documented functions flagged at the moments of the fixes
  examples: { sha: string; subject: string; fid: string; flagged: boolean }[];
}

export async function docBacktest(repo: string, opts: { limit?: number } = {}): Promise<DocBacktest> {
  const { createHash } = await import("node:crypto");
  const { initParsers, parseFile, langFor } = await import("./parse.ts");
  await initParsers();
  const ref = gitlog.mainRef(repo) ?? "HEAD";
  const log = gitlog.firstParentLog(repo, [ref]);
  const blobOf = new Map<string, string>(); // path → its current blob
  const state = new Map<string, { code: string; doc: string; lastCode: number; lastDoc: number }>();
  let documented = 0;
  let flaggedNow = 0;
  const isFlagged = (s: { doc: string; lastCode: number; lastDoc: number }) => !!s.doc && s.lastCode > s.lastDoc;
  const adjust = (s: { doc: string; lastCode: number; lastDoc: number } | undefined, sign: number) => {
    if (!s) return;
    if (s.doc) documented += sign;
    if (isFlagged(s)) flaggedNow += sign;
  };
  const words = (s: string) => s.replace(/[\s\p{P}*#/"'`]+/gu, " ").trim().toLowerCase();
  const out: DocBacktest = { commits: log.length, fixes: 0, sweeps: 0, flagged: 0, baseRate: 0, examples: [] };
  let baseSum = 0;

  const facts = (path: string, text: string) => {
    const ff = parseFile(path, text);
    const lines = text.split("\n");
    const map = new Map<string, { code: string; doc: string }>();
    for (const f of ff?.functions ?? []) {
      const [a, b] = f.docLines ?? [0, -1];
      const doc = f.docLines ? lines.slice(a - 1, b).join("\n") : "";
      const code = lines.slice(f.start - 1, f.end).filter((_, k) => f.start + k < a || f.start + k > b).join("\n");
      map.set(`${path}::${f.name}`, { code: createHash("sha1").update(code).digest("hex"), doc });
    }
    return map;
  };

  const CHUNK = 200;
  for (let c = 0; c < log.length; c += CHUNK) {
    const commits = log.slice(c, c + CHUNK);
    const want = new Set<string>();
    for (const cm of commits) for (const ch of cm.changes) if (ch.status !== "D" && langFor(ch.path) && !isTestPath(ch.path)) want.add(ch.blob);
    const blobs = gitlog.readBlobs(repo, [...want]);
    for (const [k, cm] of commits.entries()) {
      const idx = c + k + 1;
      // Doc-only edits in this commit, judged together once the commit is done: a sweep isn't a fix.
      const edits: { fid: string; was: boolean; base: number }[] = [];
      for (const ch of cm.changes) {
        if (!langFor(ch.path) || isTestPath(ch.path)) continue;
        const paths = ch.from && ch.status.startsWith("R") ? [ch.from, ch.path] : [ch.path];
        for (const p of paths) {
          if (ch.status !== "D" && p === ch.path) continue;
          // the old path is gone: forget its functions
          for (const [fid, s] of state) if (fid.startsWith(`${p}::`)) (adjust(s, -1), state.delete(fid));
          blobOf.delete(p);
        }
        if (ch.status === "D") continue;
        const data = blobs.get(ch.blob);
        if (!data || data.length > 400_000) continue;
        const next = facts(ch.path, data.toString("utf8"));
        for (const [fid, s] of state) if (fid.startsWith(`${ch.path}::`) && !next.has(fid)) (adjust(s, -1), state.delete(fid));
        for (const [fid, f] of next) {
          const s = state.get(fid);
          if (!s) {
            const fresh = { ...f, lastCode: idx, lastDoc: idx };
            state.set(fid, fresh);
            adjust(fresh, 1);
            continue;
          }
          const codeChanged = s.code !== f.code;
          const docChanged = words(s.doc) !== words(f.doc);
          if (docChanged && !codeChanged && s.doc && f.doc) edits.push({ fid, was: isFlagged(s), base: documented ? flaggedNow / documented : 0 });
          adjust(s, -1);
          if (codeChanged) s.lastCode = idx;
          if (s.doc !== f.doc) s.lastDoc = idx; // any edit to the doc counts as someone looking at it
          s.code = f.code;
          s.doc = f.doc;
          adjust(s, 1);
        }
        blobOf.set(ch.path, ch.blob);
      }
      if (edits.length >= 5) out.sweeps += edits.length;
      else
        for (const e of edits) {
          out.fixes++;
          if (e.was) out.flagged++;
          baseSum += e.base;
          if (out.examples.length < (opts.limit ?? 10) && e.was) out.examples.push({ sha: cm.sha.slice(0, 7), subject: cm.subject, fid: e.fid, flagged: e.was });
        }
    }
  }
  out.baseRate = out.fixes ? baseSum / out.fixes : 0;
  return out;
}

export function renderDocBacktest(r: DocBacktest): string {
  const pct = (x: number) => `${Math.round(100 * x)}%`;
  const rate = r.fixes ? r.flagged / r.fixes : 0;
  const out = [
    `Doc backtest over ${r.commits} commits: ${r.fixes} doc comments were later fixed without a code change` +
      ` (${r.sweeps} more edited in sweeps of 5+ docs, left out).`,
    `  flagged just before the fix: ${r.flagged} of ${r.fixes} (${pct(rate)})`,
    `  documented functions flagged at those moments: ${pct(r.baseRate)} on average`,
    `  lift: ${r.baseRate ? (rate / r.baseRate).toFixed(1) + "×" : "—"}`,
  ];
  if (r.examples.length) out.push("", "Flagged, then fixed:", ...r.examples.map((e) => `  ${e.sha}  ${e.fid}  "${e.subject.slice(0, 60)}"`));
  return out.join("\n");
}
