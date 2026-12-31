/**
 * Requirements: the outcomes a product owner and a developer agree on, kept in the repo, and the evidence that
 * the code delivers them (#62). Development is driven by outcomes, not code: a requirement is written (or
 * drafted from the code that exists), confirmed or changed on the flow it governs, built, and verified.
 *
 *   reqs/<app>/R-012-delete-own-items.md
 *   ---
 *   id: R-012
 *   title: Delete your own items
 *   status: confirmed            inferred (drafted from code) · proposed (written, not built) · confirmed ·
 *                                changed (edited: the code must follow) · rejected (the behaviour is a bug)
 *   app: backend
 *   flows:
 *     - DELETE /api/v1/items/{id}
 *   metric: items_deleted        optional: the production signal that the outcome happens
 *   confirmed: 2026-12-06 9f3c2a1b04d5e6f7   when, and the hash of the flows' code it was confirmed against
 *   ---
 *   A signed-in user can delete an item they own; nobody else can.
 *
 *   ## Acceptance
 *   - **A1** Deleting someone else's item answers 403 and the item stays.
 *     - verify: test             test · code · screen · api · metric
 *     - at: backend/app/api/routes/items.py:107-108
 *
 * Evidence per criterion: tests that name it (R-012/A1, test_r012_a1_…) and their results from a JUnit report;
 * a model's verdict on the code, a screenshot or an API response, checked against the lines it cites and kept
 * only while the code and captures are unchanged; for metrics, whether the flow emits it and an alert watches it.
 *
 * "Verified" is decided here, once, for the app, the terminal and the pull request. It needs something codeistory
 * ran or read itself: a test that has a check in it and passed since anything it or the feature uses last changed.
 * One failing match fails it. A model's word alone never does. On a branch, a test that was edited while its
 * criterion's words weren't has to pass as the main branch has it too (src/basetests.ts). And nothing is verified
 * for a flow that has gone.
 * Coverage runs both ways: flows no confirmed requirement covers, requirements with no flow, criteria with no
 * evidence. Drift: flows whose code changed since their requirement was confirmed.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { agree, differing, loadAgreed, wordsOf } from "./agreed.ts";
import { emittedNames, findRules, matchAlerts } from "./alerts.ts";
import { baseOf, changedTests, loadBaseResults, testsOfOldWords, type BaseRef } from "./basetests.ts";
import { chartKey } from "./chart.ts";
import { changedAfter, dataFiles, reachOf } from "./depends.ts";
import { e2eFlowSync, renderE2E, type E2E } from "./e2e.ts";
import { current } from "./infer.ts";
import { loadMonitors } from "./monitors.ts";
import { globalHandlers, readinessOfFlow } from "./readiness.ts";
import { notUsed, placeOf, placesNow, type Place } from "./proves.ts";
import { stepShots } from "./journeys.ts";
import { loadConfig, loadShots, SHOTS_DIR, type Shot } from "./shots.ts";
import { bundleResults } from "./xcresult.ts";
import { git, revParse, showFile } from "./gitlog.ts";
import { UserError, type DB } from "./store.ts";
import { hasCheck, onlyInLoop } from "./testbody.ts";
import * as views from "./views.ts";

export const REQS_DIR = "reqs";
export type Status = "inferred" | "proposed" | "confirmed" | "changed" | "rejected";
export type Verify = "test" | "code" | "screen" | "api" | "metric";
export const STATUSES: Status[] = ["inferred", "proposed", "confirmed", "changed", "rejected"];
export const VERIFIES: Verify[] = ["test", "code", "screen", "api", "metric"];

export interface Criterion {
  id: string; // A1
  text: string;
  verify: Verify;
  at: string[]; // path:start-end, the lines that carry it out (drafts cite them)
  tests: string[]; // existing tests that check it: path::test_name (new tests can name it instead: R-012/A1)
}

export interface Req {
  id: string; // R-012
  title: string;
  status: Status;
  app: string | null;
  flows: string[]; // entry labels or URLs ("DELETE /api/v1/items/{id}", "screen /items")
  metric: string | null;
  confirmed: { date: string; hash: string } | null;
  outcome: string;
  why: string;
  notes: string;
  leftOpen?: string[]; // what whoever built it noticed and didn't decide, for a person
  decided?: string[]; // what a person said to those (src/accept.ts reads them)
  criteria: Criterion[];
  path: string; // repo-relative file
  // from a tracker (#63): where it came from, what the tracker says, and the text it was last synced from
  source?: string | null; // "jira PAY-123", "github #42"
  url?: string | null;
  trackerStatus?: string | null;
  epic?: string | null;
  synced?: string | null;
}

// ---------------------------------------------------------------- the file format

export function parseReq(text: string, path: string): Req {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) throw new UserError(`${path}: a requirement starts with --- front matter ---`);
  const fm: Record<string, string | string[]> = {};
  let list: string | null = null;
  for (const line of m[1].split("\n")) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && list) {
      (fm[list] as string[]).push(item[1].trim());
      continue;
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    if (kv[2] === "") {
      list = kv[1];
      fm[list] = [];
    } else {
      list = null;
      fm[kv[1]] = kv[2].trim();
    }
  }
  const body = m[2];
  const sections = new Map<string, string>();
  let name = "";
  let buf: string[] = [];
  for (const line of body.split("\n")) {
    const h = /^##\s+(.+)$/.exec(line);
    if (h) {
      sections.set(name, buf.join("\n").trim());
      // "Acceptance criteria", "Acceptance Criteria:" and "Acceptance" are the same section
      name = h[1].trim().toLowerCase().replace(/[:\s]+$/, "").replace(/^acceptance criteria$/, "acceptance");
      buf = [];
    } else buf.push(line);
  }
  sections.set(name, buf.join("\n").trim());
  const criteria: Criterion[] = [];
  let cur: Criterion | null = null;
  for (const line of (sections.get("acceptance") ?? "").split("\n")) {
    const c = /^-\s+\*\*(A\d+)\*\*\s+(.*)$/.exec(line);
    if (c) {
      cur = { id: c[1], text: c[2].trim(), verify: "test", at: [], tests: [] };
      criteria.push(cur);
      continue;
    }
    const sub = /^\s+-\s+(verify|at|tests):\s*(.*)$/.exec(line);
    if (sub && cur) {
      if (sub[1] === "verify") cur.verify = (VERIFIES.includes(sub[2].trim() as Verify) ? sub[2].trim() : "test") as Verify;
      else if (sub[1] === "tests") cur.tests.push(...testsIn(sub[2]));
      else cur.at.push(...sub[2].split(/[,\s]+/).filter(Boolean));
      continue;
    }
    if (cur && line.trim() && /^\s{2,}\S/.test(line)) cur.text += " " + line.trim();
  }
  const status = String(fm.status ?? "proposed") as Status;
  const conf = typeof fm.confirmed === "string" ? /^(\S+)\s+([0-9a-f]+)$/.exec(fm.confirmed) : null;
  const flows = Array.isArray(fm.flows) ? fm.flows : typeof fm.flows === "string" ? [fm.flows] : [];
  return {
    id: String(fm.id ?? ""),
    title: String(fm.title ?? ""),
    status: STATUSES.includes(status) ? status : "proposed",
    app: typeof fm.app === "string" ? fm.app : null,
    flows: flows.map((f) => f.replace(/^["']|["']$/g, "")),
    metric: typeof fm.metric === "string" ? fm.metric : null,
    confirmed: conf ? { date: conf[1], hash: conf[2] } : null,
    source: typeof fm.source === "string" ? fm.source : null,
    url: typeof fm.url === "string" ? fm.url : null,
    trackerStatus: typeof fm.tracker === "string" ? fm.tracker : null,
    epic: typeof fm.epic === "string" ? fm.epic : null,
    synced: typeof fm.synced === "string" ? fm.synced : null,
    outcome: sections.get("") ?? "",
    why: sections.get("why") ?? "",
    notes: sections.get("notes") ?? "",
    ...(sections.get("left open") ? { leftOpen: bullets(sections.get("left open")!) } : {}),
    ...(sections.get("decided") ? { decided: bullets(sections.get("decided")!) } : {}),
    criteria,
    path,
  };
}

/** A list's items, each on one line however it was wrapped. */
function bullets(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split("\n")) {
    const b = /^[-*]\s+(.*)$/.exec(l);
    if (b) out.push(b[1].trim());
    else if (l.trim()) out.length ? (out[out.length - 1] += ` ${l.trim()}`) : out.push(l.trim());
  }
  return out.filter(Boolean);
}

export function renderReq(r: Req): string {
  const L = ["---", `id: ${r.id}`, `title: ${r.title}`, `status: ${r.status}`];
  if (r.app) L.push(`app: ${r.app}`);
  L.push("flows:", ...r.flows.map((f) => `  - ${f}`));
  if (r.metric) L.push(`metric: ${r.metric}`);
  if (r.confirmed) L.push(`confirmed: ${r.confirmed.date} ${r.confirmed.hash}`);
  if (r.source) L.push(`source: ${r.source}`);
  if (r.url) L.push(`url: ${r.url}`);
  if (r.trackerStatus) L.push(`tracker: ${r.trackerStatus}`);
  if (r.epic) L.push(`epic: ${r.epic}`);
  if (r.synced) L.push(`synced: ${r.synced}`);
  L.push("---", r.outcome.trim(), "");
  if (r.why.trim()) L.push("## Why", "", r.why.trim(), "");
  L.push("## Acceptance", "");
  for (const c of r.criteria) {
    L.push(`- **${c.id}** ${c.text.trim()}`, `  - verify: ${c.verify}`);
    if (c.at.length) L.push(`  - at: ${c.at.join(", ")}`);
    if (c.tests.length) L.push(`  - tests: ${c.tests.join(", ")}`);
  }
  L.push("");
  if (r.leftOpen?.length) L.push("## Left open", "", ...r.leftOpen.map((x) => `- ${x}`), "");
  if (r.decided?.length) L.push("## Decided", "", ...r.decided.map((x) => `- ${x}`), "");
  if (r.notes.trim()) L.push("## Notes", "", r.notes.trim(), "");
  return L.join("\n");
}

export function loadReqs(repo: string): Req[] {
  const root = join(repo, REQS_DIR);
  if (!existsSync(root)) return [];
  const out: Req[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md") && /^R-\d+/.test(e.name)) out.push(parseReq(readFileSync(p, "utf8"), relative(repo, p)));
    }
  };
  walk(root);
  return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/**
 * Numbers that mean two things, usually after a merge: each branch gave its own criterion the next number, or its own
 * requirement. A test named for the number would prove both, so it proves neither. Keyed R-005 or R-005/A7.
 */
export function twiceNumbered(reqs: Req[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of reqs) {
    const same = reqs.filter((x) => x.id === r.id);
    if (same.length > 1) out.set(r.id, `${r.id} is the number of ${same.length} requirements (${same.map((x) => x.path).join(", ")}): give one its own number, and its tests`);
    for (const c of r.criteria) {
      const n = r.criteria.filter((x) => x.id === c.id).length;
      if (n > 1) out.set(`${r.id}/${c.id}`, `${n} criteria of ${r.id} are numbered ${c.id}, so its tests can't say which they prove: give one its own number, and its tests`);
    }
  }
  return out;
}

export function saveReq(repo: string, r: Req): string {
  const full = join(repo, r.path);
  mkdirSync(dirname(full), { recursive: true });
  // a criterion whose words changed: what proved the old words doesn't prove these (#69)
  if (existsSync(full)) {
    try {
      const before = parseReq(readFileSync(full, "utf8"), r.path);
      const edits = loadEdits(repo);
      let n = 0;
      for (const c of r.criteria) {
        const was = before.criteria.find((x) => x.id === c.id);
        if (was && was.text.trim() !== c.text.trim()) {
          edits[`${r.id}/${c.id}`] = { at: new Date().toISOString(), text: c.text.trim() };
          n++;
        }
      }
      if (n) {
        mkdirSync(join(repo, ".codeistory"), { recursive: true });
        writeFileSync(join(repo, EDITS), JSON.stringify(edits, null, 1));
      }
    } catch {}
  }
  writeFileSync(full, renderReq(r));
  return r.path;
}
const EDITS = join(".codeistory", "criterion-edits.json");
function loadEdits(repo: string): Record<string, { at: string; text: string }> {
  try {
    return JSON.parse(readFileSync(join(repo, EDITS), "utf8"));
  } catch {
    return {};
  }
}

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "req";
export function nextId(reqs: Req[]): string {
  const n = Math.max(0, ...reqs.map((r) => Number(/^R-(\d+)/.exec(r.id)?.[1] ?? 0)));
  return `R-${String(n + 1).padStart(3, "0")}`;
}
export function pathFor(r: Pick<Req, "id" | "title" | "app">): string {
  return join(REQS_DIR, slugOf(r.app ?? "app"), `${r.id}-${slugOf(r.title)}.md`);
}

// ---------------------------------------------------------------- flows

const FLOW_KINDS = new Set(["route", "procedure", "screen", "cli", "job", "tool", "handler"]);
export interface FlowRef {
  app: string;
  kind: string;
  label: string;
  url: string | null;
  path: string;
  line: number;
  name: string; // what requirements call it: the URL when there is one
}
export function flowsOfRepo(db: DB): (FlowRef & { entry: views.EntryRow })[] {
  return views
    .entryRows(db)
    .filter((e) => FLOW_KINDS.has(e.kind) && !/^(USE|ROUTE|ALL|ANY) /.test(e.label))
    .map((e) => ({ app: e.app, kind: e.kind, label: e.label, url: e.url, path: e.path, line: e.line, name: e.url ?? e.label, entry: e }));
}
/** The flows a requirement names: by URL or label, within its app when it says one. */
export function matchFlows<T extends FlowRef>(r: Req, flows: T[]): { found: T[]; missing: string[] } {
  const found: T[] = [];
  const missing: string[] = [];
  for (const name of r.flows) {
    const hit = flows.filter((f) => (!r.app || f.app === r.app) && (f.name === name || f.label === name || f.url === name));
    if (hit.length) found.push(...hit.filter((h) => !found.includes(h)));
    else missing.push(name);
  }
  return { found, missing };
}

export interface FlowInfo {
  flow: E2E;
  fns: { path: string; start: number; end: number; tested: boolean }[];
  hash: string;
  /** The hash as it was made before flows went into React components: what older agreements and verdicts were kept with. */
  before: () => string;
}
export function flowInfo(repo: string, db: DB, e: views.EntryRow, files: Map<string, string[]>, deep = 3): FlowInfo | null {
  const flow = e2eFlowSync(repo, db, e, deep, deep * 40);
  if (!flow) return null;
  const rd = readinessOfFlow(db, flow, e.kind, globalHandlersCached(repo, db));
  const lines = (p: string) => {
    if (!files.has(p)) {
      try {
        files.set(p, readFileSync(join(repo, p), "utf8").split("\n"));
      } catch {
        files.set(p, []);
      }
    }
    return files.get(p)!;
  };
  // the code the flow runs, as it is now: what a confirmation was made against
  const hashOf = (fns: FlowInfo["fns"]) => {
    const h = createHash("sha1");
    for (const f of [...fns].sort((a, b) => (a.path + a.start).localeCompare(b.path + b.start))) h.update(`${f.path}\n`).update(lines(f.path).slice(f.start - 1, f.end).join("\n"));
    return h.digest("hex").slice(0, 16);
  };
  const hash = hashOf(rd.fns);
  let before: string | undefined;
  return {
    flow, fns: rd.fns, hash,
    before: () => (before ??= !flow.followed ? hash : hashOf(readinessOfFlow(db, e2eFlowSync(repo, db, e, deep, deep * 40, false)!, e.kind, globalHandlersCached(repo, db)).fns)),
  };
}
const joined = (hashes: string[]) => createHash("sha1").update(hashes.join(",")).digest("hex").slice(0, 16);
/** Every function an entry reaches, and the components that only draw: what a rule about it can cite. */
export function citable(repo: string, db: DB, e: views.EntryRow): { path: string; start: number; end: number }[] {
  const flow = e2eFlowSync(repo, db, e, 8, 3000);
  return flow ? [...readinessOfFlow(db, flow, e.kind, globalHandlersCached(repo, db)).fns, ...flow.drawn] : [];
}
let handlersMemo: { repo: string; value: ReturnType<typeof globalHandlers> } | null = null;
function globalHandlersCached(repo: string, db: DB) {
  if (!handlersMemo || handlersMemo.repo !== repo) handlersMemo = { repo, value: globalHandlers(repo, db) };
  return handlersMemo.value;
}

// ---------------------------------------------------------------- tests that name criteria

// not \b: in test_r012_a1_rejects the underscores are word characters, so there's no boundary around r012 or a1
const ID_IN_TEXT = /(?<![A-Za-z0-9])[Rr]-?(\d{3,4})(?:[\/_.\- ]?[Aa](\d{1,3}))?(?![A-Za-z0-9])/g;
/** "R-012/A1", "test_r012_a1_rejects", "R-012" (every criterion) → the keys they name. */
export function idsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ID_IN_TEXT)) out.push(`R-${m[1]}${m[2] ? `/A${Number(m[2])}` : ""}`);
  return [...new Set(out)];
}
export interface TestRef {
  file: string;
  line: number;
  name: string;
  keys: string[];
}
/** The tests in a file whose own names carry an ID. A comment beside a test doesn't count: link it with `tests:`. */
export function namedIn(text: string, file: string): TestRef[] {
  if (!/[Rr]-?\d{3}/.test(text)) return [];
  const out: TestRef[] = [];
  text.split("\n").forEach((line, i) => {
    const def = /^\s*(?:async\s+)?def\s+(test\w*)|\b(?:it|test)\(\s*(['"`])((?:\\.|(?!\2).)+)\2/.exec(line);
    if (!def) return;
    const name = def[1] ?? def[3].replace(/\\(.)/g, "$1");
    const keys = idsIn(name);
    if (keys.length) out.push({ file, line: i + 1, name, keys });
  });
  return out;
}
export function testsNaming(repo: string, db: DB): TestRef[] {
  const tests = (db.prepare("SELECT path FROM files WHERE is_test = 1").all() as { path: string }[]).map((r) => r.path);
  return tests.flatMap((p) => {
    try {
      return namedIn(readFileSync(join(repo, p), "utf8"), p);
    } catch {
      return [];
    }
  });
}

/** The tests a line lists. A name can be a sentence ("adds one, then two"), so only a new path:: starts another. */
const testsIn = (line: string) => line.split(/[,\s]+(?=[^\s,:]*[./][^\s,:]*::)/).map((x) => x.trim().replace(/,$/, "")).filter(Boolean);
export const partsOf = (ref: string): [string, string] => {
  const i = ref.indexOf("::");
  return i < 0 ? [ref, ""] : [ref.slice(0, i), ref.slice(i + 2)];
};
/** "backend/tests/api/test_items.py::test_delete_item" → where that test is defined. */
export function testRef(repo: string, ref: string): TestRef | null {
  const [file, name] = partsOf(ref);
  if (!file || !name) return null;
  try {
    return testIn(readFileSync(join(repo, file), "utf8"), file, name);
  } catch {
    return null;
  }
}
export function testIn(text: string, file: string, name: string): TestRef | null {
  const lines = text.split("\n");
  // files saved before names were kept whole have a comma after each word; a quote inside a name is written \'
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[,\s]+/g, "[,\\s]+").replace(/['"`]/g, "\\\\?$&");
  // Swift and Kotlin name a test method by its class: ShopTests.testBuy → func testBuy() / fun `buys a pack`()
  const method = /\.(swift|kts?)$/.test(file) ? name.split(".").pop()! : name;
  const rx = new RegExp(`^\\s*(?:async\\s+)?def\\s+${name.split("::").pop()!.replace(/[^\w]/g, "")}\\b|\\b(?:it|test)(?:\\.\\w+)?\\(\\s*(['"\`])(${esc(name)})\\1|\\b(?:func|fun)\\s+\`?${esc(method)}\`?\\s*\\(`);
  for (const [i, l] of lines.entries()) {
    const m = rx.exec(l);
    if (m) return { file, line: i + 1, name: m[2]?.replace(/\\(.)/g, "$1") ?? name, keys: [] };
  }
  return null;
}

/** What's wrong with a test a rule names, when something is: there's no such test, or it doesn't use the rule's code. */
function badTest(repo: string, db: DB, ref: string, at: string[]): string | null {
  const t = testRef(repo, ref);
  if (!t) return `no test ${ref} (path::test_name)`;
  const never = notUsed(repo, db, t, at.map(placeOf).filter((x): x is Place => !!x));
  return never && `${ref} doesn't use the code it cites (${never.join(", ")}): name a test that does, or none`;
}

export interface TestResult {
  name: string;
  file: string | null;
  status: "pass" | "fail" | "skip";
  message?: string; // why it failed, the start of it
}
const RESULTS = join(".codeistory", "req-test-results.json");
/** Test outcomes from JUnit XML (pytest --junitxml, Vitest/Jest/Playwright junit reporters). Kept for later runs. */
/** The code as indexed: test results are only evidence for the code they ran against. */
export function codeHash(db: DB): string {
  const rows = db.prepare("SELECT path, blob FROM file_cache ORDER BY path").all() as { path: string; blob: string }[];
  return createHash("sha1").update(rows.map((r) => `${r.path}:${r.blob}`).join("\n")).digest("hex").slice(0, 16);
}
const unescape = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g, (m, d, h, n) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[n] ?? m));
/**
 * `justRan`: the tests ran in this same job, on this checkout (CI). Otherwise a file changed since a report was
 * written wasn't what its tests ran against, and those results say nothing about it.
 */
export function readJunit(repo: string, paths: string[], db?: DB, opts: { justRan?: boolean } = {}): TestResult[] {
  const out: TestResult[] = [];
  let written = Infinity;
  for (const p of paths) {
    written = Math.min(written, statSync(p).mtimeMs);
    if (/\.xcresult\/?$/.test(p)) {
      // an Xcode result bundle: each XCTest's result, named "<Suite> <test>" like a JUnit classname + name
      out.push(...bundleResults(p));
      continue;
    }
    const x = readFileSync(p, "utf8");
    for (const m of x.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const attr = (k: string) => {
        const v = new RegExp(`\\b${k}="([^"]*)"`).exec(m[1])?.[1];
        return v === undefined ? null : unescape(v);
      };
      const inner = m[3] ?? "";
      out.push({ name: `${attr("classname") ?? ""} ${attr("name") ?? ""}`.trim(), file: attr("file"), ...(/<(failure|error)\b/.test(inner) ? { status: "fail" as const, message: unescape(inner.replace(/<!\[CDATA\[|\]\]>/g, "")).trim().slice(0, 1500) } : { status: /<skipped\b/.test(inner) ? ("skip" as const) : ("pass" as const) }) });
    }
  }
  // merged with earlier runs: a run of some tests (a re-check on save) keeps the others' results (#69). Each run
  // remembers the code it ran against, file by file, so a result goes stale only when its own flows' code changes.
  const prev = lastResults(repo);
  const run = new Date().toISOString();
  const runs: Results["runs"] = { ...(prev?.runs ?? {}) };
  runs[run] = { at: run, ...(db ? inputsOf(repo, db, opts.justRan ? Infinity : written) : { blobs: null }) };
  const same = (a: TestResult, b: TestResult) => a.name === b.name && (!a.file || !b.file || a.file === b.file);
  const results = [...(prev?.results ?? []).filter((r) => !out.some((o) => same(o, r))), ...out.map((o) => ({ ...o, run }))];
  for (const k of Object.keys(runs)) if (!results.some((r) => r.run === k)) delete runs[k];
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, RESULTS), JSON.stringify({ at: run, runs, results } satisfies Results));
  return out;
}
interface Results {
  at: string;
  runs: Record<string, Inputs & { at: string }>;
  results: (TestResult & { run: string })[];
}
/** What the tests ran against: each code file's content, and each settings or data file's. */
export interface Inputs {
  blobs: Record<string, string> | null;
  data?: Record<string, string>;
}
export function inputsOf(repo: string, db: DB, ranAt = Infinity): Inputs {
  const [blobs, data] = [blobsOf(db), dataFiles(repo)];
  if (ranAt !== Infinity) for (const m of [blobs, data]) for (const p of Object.keys(m)) if (changedAfter(repo, [p], ranAt)) m[p] = "changed since";
  return { blobs, data };
}
/** Which of its inputs changed since a run, if any: "src/limits.js". */
export function changedSince(ran: Inputs, now: Inputs, uses: Iterable<string>): string | null {
  for (const p of uses) if (ran.blobs?.[p] !== now.blobs?.[p]) return p;
  // one that git didn't have yet isn't a change: the first commit adds them all
  for (const p of Object.keys(ran.data ?? {})) if (ran.data![p] !== now.data?.[p]) return p;
  return null;
}
/** Every result that is this test's: by name, and by file when the report says which. */
export function resultsOf<T extends TestResult>(all: T[], t: Pick<TestRef, "file" | "name">): T[] {
  // "ShopTests.testAskToBuy" (how Swift and Kotlin name a test method) is "ShopTests testAskToBuy" in results
  const dotted = (n: string) => n.replace(/[\s:]+/g, ".");
  // `counts ${n} hours` is run under the names it comes out as
  const made = t.name.includes("${") ? new RegExp(`${t.name.split(/\$\{[^}]*\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+")}$`) : null;
  const named = all.filter((x) => made?.test(x.name) || x.name.split(/[\s.:]+/).includes(t.name) || x.name.endsWith(t.name) || dotted(x.name).endsWith(dotted(t.name)));
  const file = (x: T) => (x.file ? x.file.split("\\").join("/") : null);
  const stem = basename(t.file, extname(t.file));
  const here = named.filter((x) => (file(x) ? file(x)!.endsWith(t.file) || t.file.endsWith(file(x)!) : x.name.includes(stem)));
  return here.length ? here : named.filter((x) => !file(x));
}
function blobsOf(db: DB): Record<string, string> {
  return Object.fromEntries((db.prepare("SELECT path, blob FROM file_cache").all() as { path: string; blob: string }[]).map((r) => [r.path, r.blob]));
}
export function lastResults(repo: string): Results | null {
  try {
    const j = JSON.parse(readFileSync(join(repo, RESULTS), "utf8"));
    if (j.runs) return j;
    // from before results were kept per run: one run, checked against the whole code as before
    return { at: j.at, runs: { legacy: { at: j.at, blobs: null, code: j.code } as any }, results: (j.results ?? []).map((r: TestResult) => ({ ...r, run: "legacy" })) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- model verdicts (code, screens, API responses)

export interface Verdict {
  req: string;
  criterion: string;
  verdict: "pass" | "fail";
  reason: string;
  citations: { path: string; start: number; end: number; quote?: string }[];
  model?: string;
}
function shotFingerprint(repo: string, s: Shot | undefined): string {
  if (!s) return "-";
  let img = "";
  try {
    if (s.image) img = createHash("sha1").update(readFileSync(join(repo, SHOTS_DIR, s.image))).digest("hex");
  } catch {}
  // a journey's picture is named after its place in the journey, which a step added before it moves
  return `${s.status}|${s.body ?? ""}|${s.image?.startsWith("../") ? s.title : (s.image ?? "")}|${img}`;
}
/**
 * What a verdict was made for: the criterion's words, the flows' code, and the captures. A change to any retires it. One
 * about pictures is about nothing else: code that changed and still gives the same picture doesn't ask for another look.
 */
function basisOf(r: Req, c: Criterion, infos: FlowInfo[], shots: Shot[], repo: string, before = false): string {
  return createHash("sha1")
    .update(`${r.id}/${c.id}\n${c.text}\n${c.verify}\n`)
    .update(c.verify === "screen" && shots.some((s) => s.image) ? "" : infos.map((i) => (before ? i.before() : i.hash)).join(","))
    .update(c.verify === "screen" || c.verify === "api" ? shots.map((s) => shotFingerprint(repo, s)).join(",") : "")
    .digest("hex")
    .slice(0, 16);
}

// ---------------------------------------------------------------- the picture: coverage, evidence, drift

export type CriterionState = "verified" | "failing" | "unverified";
export interface CriterionView extends Criterion {
  state: CriterionState;
  /** blocks: until this is settled the criterion isn't verified, whatever else passed. old: about the base branch's version of a test. setup: that test reads the same here, and what it shares was changed. said: what a failed test said. look: its test passes, and only a look at its picture is missing. */
  evidence: { kind: "test" | "model" | "metric" | "alert" | "capture"; text: string; at?: string; ok: boolean | null; blocks?: boolean; look?: boolean; old?: boolean; setup?: boolean; said?: string }[];
  modelOnly: boolean; // a model's reading says it holds, and nothing codeistory ran does
}
export interface ReqView extends Omit<Req, "criteria"> {
  criteria: CriterionView[];
  flowsFound: { app: string; name: string; path: string; line: number; label: string; kind: string }[];
  flowsMissing: string[];
  gone: string[]; // flows that carried it out when it was agreed, and aren't there now
  unagreed: string[]; // words nobody has agreed to: "title", "outcome", "A1"; its status reads "changed" until they are
  agreedBy: { by: string; at: string } | null;
  drift: boolean; // confirmed, and the flows' code changed since
  hashNow: string;
  /** Whether a hash is of the code as it is now, also one made before flows went into React components. */
  isNow: (hash: string) => boolean;
  verified: number;
  failing: number;
  /** Alarms watching what its flows emit (#63): metrics, product events, log lines, with their state in the tool. */
  alarms: { tool: string; name: string; at: string; state: string | null; watches: string }[];
}
export interface Coverage {
  reqs: ReqView[];
  flows: { app: string; name: string; label: string; path: string; line: number; reqs: string[]; covered: boolean }[];
  /** Every alarm, and the requirements it watches: one watching none guards no agreed outcome. */
  alarms: { tool: string; name: string; at: string; state: string | null; errors: boolean; reqs: string[] }[];
  totals: { flows: number; covered: number; reqs: number; confirmed: number; inferred: number; criteria: number; verified: number; failing: number; drift: number; testsOld: boolean; testsRun: string | null };
}

/** "2026-03-04 17:38", by this computer's clock. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
const NO_CODE = createHash("sha1").update("").digest("hex").slice(0, 16);

/** `base`: what the branch is compared with, when it isn't where it left the default branch (a pull request's base). */
export function coverage(repo: string, db: DB, opts: { app?: string; base?: BaseRef } = {}): Coverage {
  const reqs = loadReqs(repo).filter((r) => !opts.app || !r.app || r.app === opts.app);
  const all = flowsOfRepo(db).filter((f) => !opts.app || f.app === opts.app);
  const files = new Map<string, string[]>();
  const infoMemo = new Map<string, FlowInfo | null>();
  const info = (f: (typeof all)[number]) => {
    const k = `${f.app}\t${f.label}\t${f.path}`;
    if (!infoMemo.has(k)) infoMemo.set(k, flowInfo(repo, db, f.entry, files));
    return infoMemo.get(k)!;
  };
  const tests = testsNaming(repo, db);
  const twice = twiceNumbered(reqs);
  const results = lastResults(repo);
  // results from before anything they depend on changed say nothing about it now
  const now: Inputs = results || existsSync(join(repo, ".codeistory", "base-results.json")) ? inputsOf(repo, db) : { blobs: {} };
  const reach = reachOf(repo, db);
  const edits = loadEdits(repo);
  const codeNow = codeHash(db);
  /** What changed since a run, among what its flows and test use: that result ran against something else. */
  const staleFor = (run: string, uses: Iterable<string>): string | null => {
    const r = results?.runs[run] as (Inputs & { code?: string }) | undefined;
    if (!r) return null;
    if (!r.blobs) return r.code && r.code !== codeNow ? "the code" : null;
    return changedSince(r, now, uses);
  };
  const latestRun = results ? Object.values(results.runs).sort((a, b) => b.at.localeCompare(a.at))[0] : null;
  const stale = !!latestRun && !!staleFor(Object.keys(results!.runs).find((k) => results!.runs[k] === latestRun)!, Object.keys(now.blobs!));
  const agreements = loadAgreed(repo);
  const base = opts.base ?? baseOf(repo);
  const editedReqs = reqsEdited(repo, base);
  const edited = changedTests(repo, db, base, reqs, agreements);
  const baseRun = loadBaseResults(repo, base);
  const oldWords = testsOfOldWords(repo, db, base, reqs);
  const checks = new Map<string, boolean>();
  const checked = (t: TestRef) => {
    const k = `${t.file}:${t.line}`;
    if (!checks.has(k)) checks.set(k, hasCheck(repo, db, t.file, t.line));
    return checks.get(k)!;
  };
  const shots = loadShots(repo);
  const stepped = stepShots(repo);
  const verdicts = db.prepare("SELECT verdict, reason, citations, model FROM req_verdicts WHERE req = ? AND criterion = ? AND basis = ? ORDER BY created_at DESC LIMIT 1");
  // metrics on a flow, and whether an alert watches them
  const nonTest = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path);
  let emitted: ReturnType<typeof emittedNames> | null = null;
  let watched: Set<string> | null = null;
  const metricsSetup = () => {
    if (emitted) return;
    emitted = emittedNames(repo, nonTest);
    const rules = [...findRules(repo), ...(loadMonitors(db)?.rules ?? [])];
    watched = new Set(matchAlerts(rules, emitted).rules.flatMap((x) => x.feeds.map((f) => f.name)));
  };

  metricsSetup();
  const rules = [...findRules(repo), ...(loadMonitors(db)?.rules ?? [])];
  const matched = matchAlerts(rules, emitted!).rules;
  const inFns = (at: string, infos: FlowInfo[]) => {
    const i = at.lastIndexOf(":");
    const p = at.slice(0, i), l = Number(at.slice(i + 1));
    return infos.some((x) => x.fns.some((f) => f.path === p && l >= f.start && l <= f.end));
  };
  const apps = ((): Record<string, string> => {
    try {
      return loadConfig(repo)?.apps ?? {};
    } catch {
      return {}; // a config that can't be read says nothing
    }
  })();
  // the app a requirement is of: by what carries it out, by its name, or, when that's no app here (a new project's name), any
  const known = new Set(all.map((f) => f.app));
  const pictured = (r: Req, on: string[]) => {
    const taken = (a: string) => a in apps || shots.some((s) => s.app === a && s.kind === "screen" && s.image);
    return stepped.has(r.id) || on.some(taken) || (on.length ? false : known.has(r.app ?? "") ? taken(r.app!) : Object.keys(apps).length > 0);
  };
  const views_: ReqView[] = reqs.map((r) => {
    const { found, missing } = matchFlows(r, all);
    const infos = found.map(info).filter((x): x is FlowInfo => !!x);
    const hashNow = joined(infos.map((i) => i.hash));
    const isNow = (hash: string) => hash === hashNow || hash === joined(infos.map((i) => i.before()));
    const reqShots = shots.filter((s) => found.some((f) => f.app === s.app && f.label === s.label && f.path === s.path));
    const seen = (c: Criterion) => (c.verify === "screen" ? [...reqShots, ...(stepped.get(r.id) ?? [])] : reqShots); // the page as it's opened, and as somebody gets to it
    // everything its flows use, however deep: evidence is out of date when any of it changed
    const flowFiles = found.map((f) => f.path).concat(infos.flatMap((i) => i.fns.map((f) => f.path)));
    const flowUses = reach([...new Set(flowFiles)]);
    const was = agreements.get(r.id);
    const oldFlows = was ? was.flows : r.status === "confirmed" && r.confirmed && !["none", NO_CODE].includes(r.confirmed.hash) ? missing : [];
    const gone = r.status === "rejected" ? [] : oldFlows.filter((n) => !all.some((f) => f.name === n || f.label === n));
    const unagreed = r.status === "confirmed" || (r.status === "changed" && was) ? unagreedWords(repo, r, was?.words, base, editedReqs) : [];
    const criteria: CriterionView[] = r.criteria.map((c) => {
      const ev: CriterionView["evidence"] = [];
      const key = `${r.id}/${c.id}`;
      const two = twice.get(r.id) ?? twice.get(key);
      if (two) ev.push({ kind: "test", text: two, ok: null, blocks: true });
      const named = c.tests.map((ref) => testRef(repo, ref)).filter((x): x is TestRef => !!x);
      const mine = tests.filter((t) => t.keys.includes(key) || t.keys.includes(r.id));
      let places: Place[] | null = null;
      for (const t of [...mine, ...named.filter((n) => !mine.some((t) => t.file === n.file && t.name === n.name))]) {
        const uses = reach([t.file]);
        for (const p of flowUses) uses.add(p);
        const edit = edits[key];
        // each result with this test's name, and why it can't be used, if it can't
        const got = resultsOf(results?.results ?? [], t).map((res) => {
          const changed = staleFor(res.run, uses);
          const reworded = !!edit && edit.text === c.text.trim() && (results!.runs[res.run]?.at ?? "") < edit.at;
          return { status: res.status, why: changed ? ` before ${changed} changed: run the tests again` : reworded ? " before the criterion was reworded: run the tests again" : "" };
        });
        // the one that says the worst speaks for all: a fresh failure, then one that's out of date, then a pass
        const res = got.find((g) => g.status === "fail" && !g.why) ?? got.find((g) => g.why) ?? got.find((g) => g.status === "pass") ?? got[0];
        const passed = res?.status === "pass" && !res.why;
        const none = passed && !checked(t);
        const over = passed && !none ? onlyInLoop(repo, t.file, t.line) : null;
        const empty = none || !!over;
        // linked by hand or by a model, not written for this rule: it may be about something else altogether
        const never = !mine.includes(t) && res?.status !== "fail" ? notUsed(repo, db, t, (places ??= placesNow(repo, r.path, c.at))) : null;
        ev.push({
          kind: "test",
          text: `${t.name}${res ? ` ${res.status === "pass" ? "passed" : res.status === "fail" ? "failed" : "skipped"}${res.why}${none ? ", but it has no check in it" : over ? `, but all it checks is inside a loop over ${over}: with nothing in there it checks nothing. Have it check there's something first` : ""}` : " (no result yet)"}${never ? `${res ? ", but" : ":"} it doesn't use the code this rule is about (${never.join(", ")}). Name a test that does, or correct where the rule points` : ""}`,
          at: `${t.file}:${t.line}`,
          ok: res && !res.why && !empty && !never ? (res.status === "pass" ? true : res.status === "fail" ? false : null) : null,
          ...(empty ? { blocks: true } : {}),
        });
      }
      if (oldWords.has(key) && ev.some((e) => e.ok)) {
        for (const e of ev) if (e.ok) e.ok = null;
        ev.push({ kind: "test", text: "its words changed, and no test for it did: that pass is about the old words. Change the test to check the new ones, or rename it if it already does", ok: null });
      }
      // a test edited on this branch while the criterion's words weren't: the main branch's version has to pass too
      for (const t of edited.filter((x) => x.key === key)) {
        const at = `${t.file}:${t.line}`;
        const ran = baseRun?.results.find((x) => x.key === key && x.file === t.file && x.name === t.name && x.body === t.body);
        const uses = reach([t.file]);
        for (const p of flowUses) uses.add(p);
        const old = ran ? changedSince(baseRun!, now, uses) : null;
        const its = `${base.ref}'s version of ${t.name}`;
        if (ran && !old && ran.outcome === "pass") ev.push({ kind: "test", text: `${its} passed too`, at, ok: true });
        else if (ran && !old && ran.outcome === "fail") ev.push({ kind: "test", text: `${its} failed, and the criterion's words haven't changed. If they should, change them; if ${t.how === "same" ? "it's right with the test setup as it is here" : "the new test is right"}, agree to ${r.id} again`, at, ok: false, old: true, ...(t.how === "same" ? { setup: true } : {}), ...(ran.said ? { said: ran.said } : {}) });
        else if (t.how !== "same") ev.push({ kind: "test", text: `${its} ${ran && !old ? "failed to start here: check the new test still checks the same thing, then agree to " + r.id + " again" : `hasn't run: the test was ${t.how === "gone" ? "removed" : "changed"} here (cis reqs verify --base)`}`, at, ok: null, blocks: true, old: true });
      }
      const v = (verdicts.get(r.id, c.id, basisOf(r, c, infos, seen(c), repo)) ?? verdicts.get(r.id, c.id, basisOf(r, c, infos, seen(c), repo, true))) as { verdict: string; reason: string; citations: string; model: string } | undefined;
      if (v) {
        const cites = JSON.parse(v.citations) as Verdict["citations"];
        ev.push({ kind: "model", text: `${v.verdict === "pass" ? "Holds" : "Doesn't hold"}: ${v.reason}`, at: cites[0] ? `${cites[0].path}:${cites[0].start}` : undefined, ok: v.verdict === "pass" });
      }
      // a UI test's screenshot shows the screen but doesn't judge it: a model's reading (or a person) says whether it holds
      const older = (s: Shot) => (changedAfter(repo, flowUses, Date.parse(s.at)) ? ", taken before the code changed" : "");
      if (c.verify === "screen" || c.verify === "api") for (const s of reqShots) ev.push(s.source === "tests" ? { kind: "capture", text: `${(s.gallery ?? []).length} UI-test screenshot${(s.gallery ?? []).length === 1 ? "" : "s"} of ${s.label.replace(/^screen /, "")} (to judge: /codeistory:reqs)`, ok: null } : { kind: "capture", text: `${s.url}: ${s.status ?? "not taken"}${s.note ? ` (${s.note})` : ""}${older(s)}`, ok: s.status === null || older(s) ? null : s.ok });
      if (c.verify === "screen") for (const s of stepped.get(r.id) ?? []) ev.push({ kind: "capture", text: `A picture of ${s.title}${older(s)}`, ok: older(s) ? null : true });
      if (c.verify === "metric") {
        metricsSetup();
        const want = r.metric ?? /`([\w.:-]+)`/.exec(c.text)?.[1] ?? null;
        const inFlow = emitted!.filter((x) => x.kind !== "log" && infos.some((i) => i.fns.some((f) => x.at.startsWith(f.path + ":") && Number(x.at.split(":").at(-1)) >= f.start && Number(x.at.split(":").at(-1)) <= f.end)) && (!want || x.name === want));
        ev.push({ kind: "metric", text: inFlow.length ? `emits ${[...new Set(inFlow.map((x) => x.name))].join(", ")}` : want ? `doesn't emit ${want}` : "emits no metric or event", at: inFlow[0]?.at, ok: inFlow.length > 0 });
        if (inFlow.length) ev.push({ kind: "alert", text: inFlow.some((x) => watched!.has(x.name)) ? "an alert watches it" : "no alert watches it", ok: inFlow.some((x) => watched!.has(x.name)) });
      }
      // what decides: a failing test or verdict fails it; a passing one of the kind it asks for verifies it
      const decisive = ev.filter((e) => e.ok !== null && (c.verify === "test" ? e.kind === "test" : c.verify === "metric" ? e.kind === "metric" || e.kind === "alert" : e.kind === "model" || e.kind === "test"));
      // a test reads the page's words, not how it looks: where pictures are taken, one has to be checked as well
      if (c.verify === "screen" && pictured(r, found.map((f) => f.app)) && decisive.length && decisive.every((e) => e.kind === "test" && e.ok))
        ev.push({ kind: "capture", text: `its test passes, and ${seen(c).some((s) => s.image) ? "nobody has checked its picture against these words yet" : "there's no picture of it yet"}`, ok: null, blocks: true, look: true });
      const holds = decisive.length > 0 && (c.verify !== "metric" || decisive.every((e) => e.ok));
      // a model's reading counts only beside something codeistory ran: a test, or the running app it read
      const modelOnly = holds && !ev.some((e) => e.kind !== "model" && e.ok);
      const state: CriterionState = decisive.some((e) => e.ok === false) ? "failing" : holds && !modelOnly && !gone.length && !ev.some((e) => e.blocks) ? "verified" : "unverified";
      return { ...c, state, evidence: ev, modelOnly };
    });
    const alarms = matched
      .filter((m) => m.feeds.some((fd) => inFns(fd.at, infos)))
      .map((m) => ({ tool: m.rule.tool, name: m.rule.name, at: m.rule.at, state: m.rule.state ?? null, watches: [...new Set(m.feeds.filter((fd) => inFns(fd.at, infos)).map((fd) => fd.name))].slice(0, 3).join(", ") }));
    return {
      ...r,
      alarms,
      criteria,
      flowsFound: found.map((f) => ({ app: f.app, name: f.name, path: f.path, line: f.line, label: f.label, kind: f.kind })),
      flowsMissing: missing,
      gone,
      unagreed,
      agreedBy: was ? { by: was.by, at: was.at } : null,
      status: unagreed.length ? "changed" : r.status,
      drift: !!r.confirmed && infos.length > 0 && !isNow(r.confirmed.hash),
      hashNow,
      isNow,
      verified: criteria.filter((c) => c.state === "verified").length,
      failing: criteria.filter((c) => c.state === "failing").length,
    };
  });

  const agreed = (r: Req) => r.status === "confirmed" || r.status === "changed";
  const flowRows = all.map((f) => {
    const ids = views_.filter((r) => r.status !== "rejected" && r.flowsFound.some((x) => x.app === f.app && x.label === f.label && x.path === f.path)).map((r) => r.id);
    return { app: f.app, name: f.name, label: f.label, path: f.path, line: f.line, reqs: ids, covered: views_.some((r) => ids.includes(r.id) && agreed(r)) };
  });
  const crit = views_.flatMap((r) => (r.status === "rejected" ? [] : r.criteria));
  return {
    reqs: views_,
    alarms: rules.map((rl) => ({ tool: rl.tool, name: rl.name, at: rl.at, state: rl.state ?? null, errors: rl.errors, reqs: views_.filter((v) => v.alarms.some((a) => a.at === rl.at && a.name === rl.name)).map((v) => v.id) })),
    flows: flowRows,
    totals: {
      flows: flowRows.length,
      covered: flowRows.filter((f) => f.covered).length,
      reqs: views_.length,
      confirmed: views_.filter(agreed).length,
      inferred: views_.filter((r) => r.status === "inferred").length,
      criteria: crit.length,
      verified: crit.filter((c) => c.state === "verified").length,
      failing: crit.filter((c) => c.state === "failing").length,
      drift: views_.filter((r) => r.drift).length,
      testsRun: results ? latestRun?.at ?? results.at : null,
      testsOld: stale,
    },
  };
}

/** Words of a confirmed requirement nobody agreed to. With no record of agreeing, the base branch's words are what's agreed. */
function unagreedWords(repo: string, r: Req, words: Record<string, string> | undefined, base: BaseRef, edited: Set<string> | null): string[] {
  if (words) return differing(words, wordsOf(r));
  if (!edited?.has(r.path)) return []; // as it was, or no history to compare with
  const old = reqAt(repo, base.sha, r.path);
  return old?.status === "confirmed" ? differing(wordsOf(old), wordsOf(r)) : Object.keys(wordsOf(r));
}
/** Requirement files that differ from the base branch's, new ones included. Null when there's no commit to compare with. */
export function reqsEdited(repo: string, base: BaseRef): Set<string> | null {
  if (!revParse(repo, base.sha)) return null;
  const lines = [["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", base.sha, "--", REQS_DIR], ["ls-files", "--others", "--", REQS_DIR]].map((a) => git(repo, a, false));
  return new Set(lines.join("\n").split("\n").filter(Boolean));
}
export function reqAt(repo: string, sha: string, path: string): Req | null {
  const t = showFile(repo, sha, path);
  try {
    return t ? parseReq(t, path) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- confirm, change, reject

export function setStatus(repo: string, db: DB, id: string, status: Status, only?: string[]): Req {
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id} in ${REQS_DIR}/`);
  r.status = status;
  if (status === "confirmed") {
    const twice = twiceNumbered(loadReqs(repo));
    const two = [r.id, ...r.criteria.map((c) => `${r.id}/${c.id}`)].map((k) => twice.get(k)).find(Boolean);
    if (two) throw new UserError(two);
    // record what the flows' code was when people agreed it does what they want: drift is measured from here
    const all = flowsOfRepo(db);
    const files = new Map<string, string[]>();
    const found = matchFlows(r, all).found;
    const infos = found.map((f) => flowInfo(repo, db, f.entry, files)).filter((x): x is FlowInfo => !!x);
    // the words, what carries them out, and any test that was changed on the way (src/agreed.ts)
    const base = baseOf(repo);
    // one that reads the same counts as looked at only once it has failed: that's what the person was shown
    const failed = new Set((loadBaseResults(repo, base)?.results ?? []).filter((x) => x.outcome === "fail").map((x) => `${x.key} ${x.file} ${x.name} ${x.body}`));
    const tests = Object.fromEntries(changedTests(repo, db, base, [r], new Map()).filter((t) => t.how !== "same" || failed.has(`${t.key} ${t.file} ${t.name} ${t.body}`)).map((t) => [t.key.split("/")[1], t.now]));
    const old = reqAt(repo, base.sha, r.path);
    agree(repo, r, [...new Set(found.map((f) => f.name))], tests, old?.status === "confirmed" ? wordsOf(old) : {}, only);
    r.confirmed = { date: new Date().toISOString().slice(0, 10), hash: joined(infos.map((i) => i.hash)) };
  }
  saveReq(repo, r);
  return r;
}

/** Apply an edit from the page or an agent: any of title, outcome, why, notes, flows, metric, criteria. */
export function editReq(repo: string, id: string, patch: Partial<Pick<Req, "title" | "outcome" | "why" | "notes" | "flows" | "metric" | "criteria" | "status">>): Req {
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  const before = renderReq(r);
  Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  r.criteria = r.criteria.map((c, i) => ({ id: c.id || `A${i + 1}`, text: c.text, verify: VERIFIES.includes(c.verify) ? c.verify : "test", at: c.at ?? [], tests: c.tests ?? [] }));
  // what people agreed to has changed: the code must follow, unless the edit is the confirmation itself
  if (renderReq(r) !== before && !patch.status && (r.status === "confirmed" || r.status === "inferred")) r.status = "changed";
  saveReq(repo, r);
  return r;
}

/** The app every requirement so far belongs to, when there's just one: a new one goes with them. */
const oneApp = (reqs: Req[]): string | null => (reqs.length && reqs.every((r) => r.app === reqs[0].app) ? reqs[0].app : null);

export function newReq(repo: string, input: { title: string; app?: string | null; outcome?: string; flows?: string[]; criteria?: { text: string; verify?: Verify }[] }): Req {
  const reqs = loadReqs(repo);
  const id = nextId(reqs);
  const r: Req = {
    id,
    title: input.title.trim(),
    status: "proposed",
    app: input.app ?? oneApp(reqs),
    flows: input.flows ?? [],
    metric: null,
    confirmed: null,
    outcome: input.outcome?.trim() || input.title.trim(),
    why: "",
    notes: "",
    criteria: (input.criteria ?? []).map((c, i) => ({ id: `A${i + 1}`, text: c.text, verify: c.verify ?? "test", at: [], tests: [] })),
    path: "",
  };
  r.path = pathFor(r);
  saveReq(repo, r);
  return r;
}

// ---------------------------------------------------------------- model work: drafting and verdicts

export const DRAFT_INSTRUCTIONS =
  "Write the requirements this app already meets, as a product owner would state them: outcomes for users or " +
  "callers, not how the code works. Group flows that serve one outcome into one requirement (sign up, log in, " +
  "manage items); every flow listed belongs to exactly one requirement unless it's plumbing (list those under " +
  "`skip` with a reason). For each requirement: a title under 60 characters, one or two sentences of outcome, the " +
  "flows (by `name`), and 2-6 acceptance criteria. A criterion is one observable behaviour, written so a PM can " +
  "agree or disagree (\"Deleting someone else's item answers 403 and the item stays\"), with how to verify it: " +
  "`test` (most), `code` (a rule visible in the code), `screen` (what a page shows), `api` (what an endpoint " +
  "answers) or `metric`. Every criterion cites the lines that carry it out (`at`: [\"path:start-end\"], inside a " +
  "function on its flows); codeistory rejects citations outside them. Describe what the code does, including " +
  "limits and failures; don't invent behaviour it doesn't have. JSON: {\"reqs\": [{\"title\", \"outcome\", " +
  "\"flows\": [names], \"criteria\": [{\"text\", \"verify\", \"at\": [\"path:12-14\"]}]}], \"skip\": [{\"flow\", \"why\"}]}";

export const VERDICT_INSTRUCTIONS =
  "Decide whether each criterion holds, from the evidence given: for `code`, the flow's code (numbered lines); " +
  "for `screen`, the screenshot (open the image) and its title and final URL; for `api`, the recorded response. " +
  "Answer pass only if the evidence shows the behaviour; fail if it shows otherwise; skip the item if it can't " +
  "tell. Each verdict has a one-sentence reason and, for code, citations of the lines it rests on (inside the " +
  "flow's functions, with a short quote). JSON: {\"verdicts\": [{\"req\", \"criterion\", \"verdict\": \"pass\"|\"fail\", " +
  "\"reason\", \"citations\": [{\"path\", \"start\", \"end\", \"quote\"}]}]}";

function numbered(repo: string, path: string, start: number, end: number, files: Map<string, string[]>): string {
  if (!files.has(path)) {
    try {
      files.set(path, readFileSync(join(repo, path), "utf8").split("\n"));
    } catch {
      files.set(path, []);
    }
  }
  return files
    .get(path)!
    .slice(start - 1, end)
    .map((l, i) => `${String(start + i).padStart(4)}  ${l}`)
    .join("\n");
}

/** Flows of an app that no requirement names yet, with what a model needs to write their requirements. */
export function draftWork(repo: string, db: DB, app: string, limit = 12) {
  const { app: a } = views.findApp(db, app);
  const named = new Set(loadReqs(repo).flatMap((r) => r.flows));
  const flows = flowsOfRepo(db).filter((f) => f.app === a.name && !named.has(f.name) && !named.has(f.label));
  const files = new Map<string, string[]>();
  const journey = current(db, "journey", `app:${a.name}`, repo);
  const shotList = loadShots(repo);
  const items = flows.slice(0, limit).map((f) => {
    const inf = flowInfo(repo, db, f.entry, files);
    const chart = current(db, "chart", chartKey(db, f.app, f.label, f.path), repo);
    return {
      name: f.name,
      kind: f.kind,
      at: `${f.path}:${f.line}`,
      chart: chart ? JSON.parse(chart.text) : null,
      flow: inf ? renderE2E(inf.flow).split("\n").slice(0, 80).join("\n") : null,
      code: inf ? inf.fns.slice(0, 4).map((fn) => `# ${fn.path}:${fn.start}-${fn.end}\n${numbered(repo, fn.path, fn.start, Math.min(fn.end, fn.start + 70), files)}`).join("\n\n") : null,
      // tests that run this screen or page from outside (UI tests, browser scripts), and the screenshots its UI
      // tests took: evidence a criterion can cite (tests: path::Class.method; verify: screen)
      uiTests: (db.prepare("SELECT DISTINCT test FROM entry_tests WHERE app = ? AND label = ? AND path = ?").all(f.app, f.label, f.path) as { test: string }[]).map((r) => r.test),
      screenshots: shotList.filter((s) => s.app === f.app && s.label === f.label && s.path === f.path).flatMap((s) => (s.gallery ?? []).map((g) => ({ file: join(SHOTS_DIR, g.image), name: g.name, test: g.test ?? null }))).slice(0, 12),
    };
  });
  return { app: a.name, instructions: DRAFT_INSTRUCTIONS, journey: journey ? JSON.parse(journey.text) : null, items, remaining: Math.max(0, flows.length - items.length) };
}

const AT = /^(.+):(\d+)(?:-(\d+))?$/;
/** Check a model's drafts and write them as files (status inferred). Every flow must exist; every criterion cites its flows' lines. */
export function recordDrafts(repo: string, db: DB, app: string, json: { reqs: { title: string; outcome: string; flows: string[]; criteria: { text: string; verify?: string; at?: string[]; tests?: string[] }[] }[] }, model = "unknown"): { written: string[]; errors: string[] } {
  const { app: a } = views.findApp(db, app);
  const flows = flowsOfRepo(db).filter((f) => f.app === a.name);
  const files = new Map<string, string[]>();
  const errors: string[] = [];
  const ok: Req[] = [];
  const existing = loadReqs(repo);
  for (const [i, d] of (json.reqs ?? []).entries()) {
    const where = `reqs[${i}] "${d.title ?? ""}"`;
    if (!d.title?.trim() || d.title.length > 80) errors.push(`${where}: a title under 80 characters`);
    if (!d.outcome?.trim()) errors.push(`${where}: an outcome`);
    if (!d.criteria?.length) errors.push(`${where}: at least one criterion`);
    const found = flows.filter((f) => (d.flows ?? []).includes(f.name) || (d.flows ?? []).includes(f.label));
    for (const n of d.flows ?? []) if (!flows.some((f) => f.name === n || f.label === n)) errors.push(`${where}: no flow "${n}" in ${a.name}`);
    const fns = found.flatMap((f) => citable(repo, db, f.entry));
    for (const [j, c] of (d.criteria ?? []).entries()) {
      if (!c.text?.trim()) errors.push(`${where} criterion ${j + 1}: text`);
      if (c.verify && !VERIFIES.includes(c.verify as Verify)) errors.push(`${where} criterion ${j + 1}: verify is one of ${VERIFIES.join(", ")}`);
      if (!c.at?.length) errors.push(`${where} criterion ${j + 1}: cite the lines that carry it out ("at")`);
      for (const t of c.tests ?? []) {
        const bad = badTest(repo, db, t, c.at ?? []);
        if (bad) errors.push(`${where} criterion ${j + 1}: ${bad}`);
      }
      for (const at of c.at ?? []) {
        const m = AT.exec(at);
        const s = m ? Number(m[2]) : 0, e = m ? Number(m[3] ?? m[2]) : 0;
        if (!m || !fns.some((f) => f.path === m[1] && s >= f.start && e <= f.end)) errors.push(`${where} criterion ${j + 1}: ${at} isn't inside a function on its flows`);
      }
    }
    if (errors.length) continue;
    ok.push({ id: "", title: d.title.trim(), status: "inferred", app: a.name, flows: d.flows, metric: null, confirmed: null, outcome: d.outcome.trim(), why: "", notes: `Drafted from the code by ${model}; confirm, change or reject it.`, criteria: d.criteria.map((c, j) => ({ id: `A${j + 1}`, text: c.text.trim(), verify: (c.verify ?? "test") as Verify, at: c.at ?? [], tests: c.tests ?? [] })), path: "" });
  }
  if (errors.length) return { written: [], errors };
  const written: string[] = [];
  const all = [...existing];
  for (const r of ok) {
    r.id = nextId(all);
    r.path = pathFor(r);
    all.push(r);
    written.push(saveReq(repo, r));
  }
  return { written, errors: [] };
}

/** Criteria a model can judge (code, screens, API responses) that have no verdict for the code and captures as they are. */
export function verdictWork(repo: string, db: DB, opts: { app?: string; limit?: number } = {}) {
  const reqs = loadReqs(repo).filter((r) => r.status !== "rejected" && (!opts.app || r.app === opts.app));
  const all = flowsOfRepo(db);
  const files = new Map<string, string[]>();
  const shots = loadShots(repo);
  const stepped = stepShots(repo);
  const has = db.prepare("SELECT 1 FROM req_verdicts WHERE req = ? AND criterion = ? AND basis = ?");
  const items = [];
  for (const r of reqs) {
    const found = matchFlows(r, all).found;
    const infos = found.map((f) => flowInfo(repo, db, f.entry, files)).filter((x): x is FlowInfo => !!x);
    const reqShots = shots.filter((s) => found.some((f) => f.app === s.app && f.label === s.label && f.path === s.path));
    const seen = (c: Criterion) => (c.verify === "screen" ? [...reqShots, ...(stepped.get(r.id) ?? [])] : reqShots); // the page as it's opened, and as somebody gets to it
    for (const c of r.criteria.filter((c) => c.verify === "code" || c.verify === "screen" || c.verify === "api")) {
      if (has.get(r.id, c.id, basisOf(r, c, infos, seen(c), repo)) || has.get(r.id, c.id, basisOf(r, c, infos, seen(c), repo, true))) continue;
      if ((c.verify === "screen" || c.verify === "api") && !seen(c).some((s) => s.status !== null)) continue; // nothing captured to judge
      items.push({
        req: r.id,
        criterion: c.id,
        text: c.text,
        verify: c.verify,
        requirement: `${r.title}: ${r.outcome}`,
        code: c.verify === "code" ? infos.flatMap((x) => x.fns.slice(0, 5)).map((fn) => `# ${fn.path}:${fn.start}-${fn.end}\n${numbered(repo, fn.path, fn.start, Math.min(fn.end, fn.start + 80), files)}`).join("\n\n") : null,
        captures: c.verify !== "code" ? seen(c).map((s) => ({ url: s.url, status: s.status, title: s.title ?? null, finalUrl: s.finalUrl ?? null, image: s.image ? join(repo, SHOTS_DIR, s.image) : null, body: s.body ?? null })) : null,
      });
      if (items.length >= (opts.limit ?? 20)) break;
    }
    if (items.length >= (opts.limit ?? 20)) break;
  }
  return { instructions: VERDICT_INSTRUCTIONS, items };
}

export function recordVerdicts(repo: string, db: DB, json: { verdicts: Verdict[] }, model = "unknown"): { recorded: number; errors: string[] } {
  const reqs = loadReqs(repo);
  const all = flowsOfRepo(db);
  const files = new Map<string, string[]>();
  const shots = loadShots(repo);
  const stepped = stepShots(repo);
  const errors: string[] = [];
  let recorded = 0;
  const ins = db.prepare("INSERT INTO req_verdicts (req, criterion, basis, verdict, reason, citations, model, created_at) VALUES (?,?,?,?,?,?,?,?)");
  for (const v of json.verdicts ?? []) {
    const where = `${v.req}/${v.criterion}`;
    const r = reqs.find((x) => x.id === v.req);
    const c = r?.criteria.find((x) => x.id === v.criterion);
    if (!r || !c) {
      errors.push(`${where}: no such requirement or criterion`);
      continue;
    }
    if (v.verdict !== "pass" && v.verdict !== "fail") errors.push(`${where}: verdict is pass or fail`);
    if (!v.reason?.trim()) errors.push(`${where}: a reason`);
    const found = matchFlows(r, all).found;
    const infos = found.map((f) => flowInfo(repo, db, f.entry, files)).filter((x): x is FlowInfo => !!x);
    const fns = found.flatMap((f) => citable(repo, db, f.entry));
    if (c.verify === "code" && !v.citations?.length) errors.push(`${where}: a code verdict cites the lines it rests on`);
    for (const ct of v.citations ?? []) {
      if (!fns.some((f) => f.path === ct.path && ct.start >= f.start && ct.end <= f.end)) errors.push(`${where}: ${ct.path}:${ct.start}-${ct.end} isn't inside a function on its flows`);
      else if (ct.quote) {
        if (!files.has(ct.path)) files.set(ct.path, readFileSync(join(repo, ct.path), "utf8").split("\n"));
        const squash = (s: string) => s.replace(/\s+/g, "");
        if (!squash(files.get(ct.path)!.slice(ct.start - 1, ct.end).join("\n")).includes(squash(ct.quote))) errors.push(`${where}: the quote isn't in ${ct.path}:${ct.start}-${ct.end}`);
      }
    }
    if (errors.some((e) => e.startsWith(where))) continue;
    const reqShots = shots.filter((s) => found.some((f) => f.app === s.app && f.label === s.label && f.path === s.path));
    const seen = (c: Criterion) => (c.verify === "screen" ? [...reqShots, ...(stepped.get(r.id) ?? [])] : reqShots); // the page as it's opened, and as somebody gets to it
    ins.run(r.id, c.id, basisOf(r, c, infos, seen(c), repo), v.verdict, v.reason.trim(), JSON.stringify(v.citations ?? []), v.model ?? model, Math.floor(Date.now() / 1000));
    recorded++;
  }
  return { recorded, errors };
}

// ---------------------------------------------------------------- terminal

/** One requirement, whole: its words, and what shows each criterion holds. */
export function renderOne(r: Coverage["reqs"][number]): string {
  const mark = (s: CriterionState) => (s === "verified" ? "✓" : s === "failing" ? "✗" : "·");
  return [
    `${r.id} ${r.title}  [${r.status}]  ${r.verified} of ${r.criteria.length} proved  ${r.path}`,
    ...(r.agreedBy ? [`last agreed by ${r.agreedBy.by} on ${r.agreedBy.at.slice(0, 10)}`] : []),
    ...(r.unagreed.length ? [`nobody has agreed to its words as they are now: ${r.unagreed.join(", ")}`] : []),
    "",
    ...(r.outcome.trim() ? [r.outcome.trim(), ""] : []),
    ...r.criteria.flatMap((c) => [`${mark(c.state)} ${c.id} ${c.text}`, ...c.evidence.map((e) => `      ${e.kind}: ${e.text}${e.said ? `. It stopped at: ${e.said}` : ""}${e.at ? `  ${e.at}` : ""}`)]),
    ...(r.leftOpen?.length ? ["", "Left open:", ...r.leftOpen.map((x) => `  ? ${x}`)] : []),
    ...(r.decided?.length ? ["", "Decided:", ...r.decided.map((x) => `  · ${x}`)] : []),
    "",
    `Flows: ${[...r.flowsFound.map((f) => `${f.name}  ${f.path}:${f.line}`), ...r.flowsMissing.map((f) => `${f}  (${r.gone.includes(f) ? "gone" : "not built yet, or renamed"})`)].join("\n       ") || "none"}`,
  ].join("\n");
}

export function renderCoverage(c: Coverage): string {
  const t = c.totals;
  const changed = c.reqs.filter((r) => r.status === "changed");
  const toAgree = changed.filter((r) => r.criteria.length > 0 && r.verified === r.criteria.length);
  const behind = changed.filter((r) => !toAgree.includes(r));
  const out = [
    `Requirements: ${t.reqs} (${t.confirmed} agreed${behind.length ? `, of which ${behind.length} changed: ${behind.length === 1 ? "its" : "their"} words aren't agreed as they are now, and not everything in ${behind.length === 1 ? "it" : "them"} is proved` : ""}${toAgree.length ? `, ${behind.length ? "" : "of which "}${toAgree.length} built and proved, with words somebody still has to agree to` : ""}; ${t.inferred} drafted from code and waiting to be confirmed)`,
    `Flows covered by a confirmed requirement: ${t.covered} of ${t.flows}`,
    `Criteria verified: ${t.verified} of ${t.criteria}${t.failing ? `, ${t.failing} failing` : ""}${t.testsRun ? ` (test results from ${localTime(t.testsRun)}${t.testsOld ? ", before the code changed: run the tests again" : ""})` : " (no test results yet: cis reqs verify --junit <report.xml>)"}`,
  ];
  if (t.drift) out.push(`Changed since confirmed: ${t.drift} requirement${t.drift === 1 ? "" : "s"} whose flows' code changed after people agreed to them`);
  out.push("");
  for (const r of c.reqs) {
    const mark = r.status === "rejected" ? "✗" : r.failing || r.gone.length ? "✗" : r.verified === r.criteria.length && r.criteria.length ? "✓" : "·";
    out.push(`${mark} ${r.id} ${r.title}  [${r.status}${r.drift ? ", code changed since confirmed" : ""}]  ${r.verified}/${r.criteria.length} verified`);
    if (r.unagreed.length) out.push(`    nobody has agreed to its words as they are now: ${r.unagreed.join(", ")}`);
    for (const m of r.gone) out.push(`    ✗ ${m} is gone: removed or renamed since this was agreed`);
    for (const m of r.flowsMissing.filter((x) => !r.gone.includes(x))) out.push(`    no flow "${m}" (not built yet, or renamed)`);
    for (const cr of r.criteria.filter((x) => x.state !== "verified")) out.push(`    ${cr.state === "failing" ? "✗" : "·"} ${cr.id} ${cr.text.slice(0, 90)}  (${cr.verify}${cr.evidence.length ? `: ${[...cr.evidence].sort((a, b) => Number(b.ok === false) - Number(a.ok === false)).map((e) => e.text).join("; ").slice(0, 160)}` : ": no evidence"})`);
  }
  const loose = c.flows.filter((f) => !f.covered);
  if (loose.length) {
    out.push("", `Flows no confirmed requirement covers (${loose.length}):`);
    for (const f of loose.slice(0, 30)) out.push(`  ${f.name}${f.reqs.length ? `  (drafted in ${f.reqs.join(", ")})` : ""}`);
    if (loose.length > 30) out.push(`  … ${loose.length - 30} more`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- what a change does to requirements (the card)

export interface ReqImpact {
  touched: { id: string; title: string; status: Status; verified: number; criteria: number; failing: number; reqChanged: boolean; gone: string[] }[];
  /** Requirements that use code this changes further down than their flows are drawn, and aren't proved for it now. */
  reached: string[];
  unspecified: string[]; // flows the change touches that no requirement governs
}
/** Requirements whose flows run functions this change touches; flows it touches that no requirement covers. */
export function reqImpact(repo: string, db: DB, changedIds: string[], changedReqFiles: string[], changedFiles: string[] = [], base?: BaseRef): ReqImpact | null {
  if (!loadReqs(repo).length) return null;
  const fnRow = db.prepare("SELECT path, start, end FROM functions WHERE id = ?");
  const changed = changedIds.map((id) => fnRow.get(id) as { path: string; start: number; end: number } | undefined).filter((x): x is { path: string; start: number; end: number } => !!x);
  if (!changed.length && !changedReqFiles.length && !changedFiles.length) return { touched: [], reached: [], unspecified: [] };
  const cov = coverage(repo, db, { base });
  const reach = reachOf(repo, db);
  const all = flowsOfRepo(db);
  const files = new Map<string, string[]>();
  const memo = new Map<string, FlowInfo | null>();
  const info = (f: (typeof all)[number]) => {
    const k = `${f.app}\t${f.label}\t${f.path}`;
    if (!memo.has(k)) memo.set(k, flowInfo(repo, db, f.entry, files));
    return memo.get(k);
  };
  const hits = (f: (typeof all)[number]) => !!info(f)?.fns.some((fn) => changed.some((c) => c.path === fn.path && c.start <= fn.end && c.end >= fn.start));
  const touched: ReqImpact["touched"] = [];
  const reached: string[] = [];
  for (const r of cov.reqs.filter((x) => x.status !== "rejected")) {
    const flows = all.filter((f) => r.flowsFound.some((x) => x.app === f.app && x.label === f.label && x.path === f.path));
    const reqChanged = changedReqFiles.includes(r.path);
    const uses = reach([...flows.map((f) => f.path), ...r.criteria.flatMap((c) => c.evidence).filter((e) => e.kind === "test" && e.at).map((e) => e.at!.replace(/:\d+$/, ""))]);
    const deep = changedFiles.some((f) => uses.has(f));
    if (reqChanged || flows.some(hits) || r.gone.length || (deep && r.failing)) touched.push({ id: r.id, title: r.title, status: r.status, verified: r.verified, criteria: r.criteria.length, failing: r.failing, reqChanged, gone: r.gone });
    // proved on the code as it is now: a change underneath that broke nothing isn't worth a line
    else if (deep && r.verified < r.criteria.length) reached.push(r.id);
  }
  const covered = new Set(cov.flows.filter((f) => f.reqs.length).map((f) => `${f.app}\t${f.label}\t${f.path}`));
  const unspecified = all.filter((f) => !covered.has(`${f.app}\t${f.label}\t${f.path}`) && hits(f)).map((f) => f.name);
  return { touched, reached, unspecified };
}

export function renderImpact(m: ReqImpact): string[] {
  const out: string[] = [];
  for (const t of m.touched) {
    const state = `${t.verified}/${t.criteria} verified${t.failing ? `, ${t.failing} failing` : ""}`;
    if (t.gone.length) out.push(`  ✗  ${t.id} ${t.title}: ${t.gone.join(", ")} is gone`);
    else if (t.reqChanged) out.push(`  ${t.failing ? "✗" : t.verified === t.criteria ? "✓" : "·"}  ${t.id} ${t.title}: requirement changed in this change (${state})`);
    // outcome-based (#66): a code change only matters if an agreed criterion stops holding
    else if (t.failing) out.push(`  ✗  ${t.id} ${t.title}: ${t.failing} criteri${t.failing === 1 ? "on fails" : "a fail"} after this change (${state})`);
    else if (t.criteria && t.verified === t.criteria) out.push(`  ✓  ${t.id} ${t.title}: its code changed; every criterion still holds`);
    else out.push(`  ·  ${t.id} ${t.title}: its code changed; ${t.criteria - t.verified} criteri${t.criteria - t.verified === 1 ? "on" : "a"} to re-prove (run the tests with a JUnit report)`);
  }
  if (m.reached.length) out.push(`  ·  ${m.reached.join(", ")}: use${m.reached.length === 1 ? "s" : ""} code this changes further down; not proved since (run the tests with a JUnit report)`);
  for (const f of m.unspecified) out.push(`  ?  ${f}: changed, and no requirement says what it should do`);
  return out;
}

// ---------------------------------------------------------------- linking imported requirements to code (#63)

export const LINK_INSTRUCTIONS =
  "These requirements came from a tracker. For each, decide which flows (by `name`) carry it out today, and for " +
  "each acceptance criterion cite the lines that do (`at`: [\"path:start-end\"], inside a function on those flows) " +
  "and any existing tests that check it (`tests`: [\"path::test_name\"]). A requirement nothing in the code does " +
  "yet gets `flows: []`: it hasn't been built. If it has no criteria, propose 2-5 from the ticket's words (`add`), " +
  "as observable behaviours a PM can agree with; don't invent scope the ticket doesn't state. JSON: {\"links\": " +
  "[{\"id\", \"flows\": [names], \"criteria\": [{\"id\": \"A1\", \"at\": [...], \"tests\": [...]}], \"add\": [{\"text\", \"verify\"}]}]}";

/** Imported requirements without flows or citations, with every flow of their app to choose from. */
export function linkWork(repo: string, db: DB, opts: { limit?: number } = {}) {
  const reqs = loadReqs(repo).filter((r) => r.source && r.status !== "rejected" && (!r.flows.length || r.criteria.some((c) => !c.at.length) || !r.criteria.length));
  const flows = flowsOfRepo(db);
  const charts = (f: (typeof flows)[number]) => {
    const c = current(db, "chart", chartKey(db, f.app, f.label, f.path), repo);
    try {
      return c ? (JSON.parse(c.text).summary ?? null) : null;
    } catch {
      return null;
    }
  };
  return {
    instructions: LINK_INSTRUCTIONS,
    items: reqs.slice(0, opts.limit ?? 10).map((r) => ({ id: r.id, title: r.title, outcome: r.outcome, source: r.source, url: r.url, flows: r.flows, criteria: r.criteria.map((c) => ({ id: c.id, text: c.text })) })),
    flows: flows.filter((f) => reqs.some((r) => !r.app || r.app === f.app)).map((f) => ({ name: f.name, app: f.app, at: `${f.path}:${f.line}`, does: charts(f) })),
    remaining: Math.max(0, reqs.length - (opts.limit ?? 10)),
  };
}

export function recordLinks(repo: string, db: DB, json: { links: { id: string; flows: string[]; criteria?: { id: string; at?: string[]; tests?: string[] }[]; add?: { text: string; verify?: string }[] }[] }): { updated: string[]; errors: string[] } {
  const reqs = loadReqs(repo);
  const all = flowsOfRepo(db);
  const files = new Map<string, string[]>();
  const errors: string[] = [];
  const ok: Req[] = [];
  for (const l of json.links ?? []) {
    const r = reqs.find((x) => x.id === l.id);
    if (!r) {
      errors.push(`${l.id}: no such requirement`);
      continue;
    }
    const found = all.filter((f) => (l.flows ?? []).includes(f.name) || (l.flows ?? []).includes(f.label));
    for (const n of l.flows ?? []) if (!all.some((f) => f.name === n || f.label === n)) errors.push(`${l.id}: no flow "${n}"`);
    const fns = found.flatMap((f) => citable(repo, db, f.entry));
    const before = errors.length;
    for (const c of l.criteria ?? []) {
      if (!r.criteria.some((x) => x.id === c.id)) errors.push(`${l.id}/${c.id}: no such criterion`);
      for (const at of c.at ?? []) {
        const m = AT.exec(at);
        if (!m || !fns.some((f) => f.path === m[1] && Number(m[2]) >= f.start && Number(m[3] ?? m[2]) <= f.end)) errors.push(`${l.id}/${c.id}: ${at} isn't inside a function on its flows`);
      }
      const x = r.criteria.find((y) => y.id === c.id);
      const at = [...(x ? placesNow(repo, r.path, x.at).map((p) => `${p.path}:${p.start}-${p.end}`) : []), ...(c.at ?? [])];
      for (const t of c.tests ?? []) {
        const bad = badTest(repo, db, t, at);
        if (bad) errors.push(`${l.id}/${c.id}: ${bad}`);
      }
    }
    if (errors.length > before) continue;
    r.flows = [...new Set([...r.flows, ...(l.flows ?? [])])];
    for (const c of l.criteria ?? []) {
      const x = r.criteria.find((y) => y.id === c.id)!;
      x.at = [...new Set([...x.at, ...(c.at ?? [])])];
      x.tests = [...new Set([...x.tests, ...(c.tests ?? [])])];
    }
    for (const a of l.add ?? []) r.criteria.push({ id: `A${r.criteria.length + 1}`, text: a.text.trim(), verify: (VERIFIES.includes(a.verify as Verify) ? a.verify : "test") as Verify, at: [], tests: [] });
    ok.push(r);
  }
  if (errors.length) return { updated: [], errors };
  for (const r of ok) saveReq(repo, r);
  return { updated: ok.map((r) => r.id), errors: [] };
}
