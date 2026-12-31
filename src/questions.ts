/**
 * Questions only a person can answer (#64): the import flow's clarify step. Instead of asking someone to confirm
 * forty drafted requirements, codeistory asks where the code is ambiguous or suspicious, from what its checks
 * already find:
 *
 *   guard       an endpoint missing a guard the ones next to it have: public on purpose?
 *   race        a check-then-act race: two requests at once can both pass the check. Fine, or fix?
 *   silent      a failure nothing logs or reports: should it be?
 *   leak        state left set on one path (a loading flag, a lock): fix?
 *   untested    a criterion nothing proves: keep the behaviour, and add a test?
 *   unspecified a flow no requirement says anything about: keep it, or remove it?
 *
 * Each answer is a decision kept in reqs/decisions.json (in the repo, reviewed like code, read by agents). Keeping
 * behaviour records it as a criterion on the requirement that covers it; a fix adds the criterion the code must
 * meet and marks the requirement changed, so it shows up as work for the agent (the to-do list). Questions with
 * an answer don't come back, unless the code they were about changes.
 */

import { loadApiAnswers, loadScreenAnswers, recordPutRight, type Ask } from "./agreed.ts";
import { apisOf } from "./api.ts";
import { loadSent, readDecided, type Decided } from "./accept.ts";
import { loadWorkTickets, todoId, type WorkTicket } from "./todo-tickets.ts";
import { journeysView, journeySubject } from "./journeyrun.ts";
import { coversOf, screensOf, type Covers } from "./screens.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { leaks, races } from "./edges.ts";
import { guardsOf, missingGuards } from "./guards.ts";
import { globalHandlers, readinessOfFlow, unloggedPath } from "./readiness.ts";
import { type Coverage, coverage, flowInfo, flowsOfRepo, loadReqs, newReq, saveReq, REQS_DIR, type FlowInfo, type Req, type Verify } from "./reqs.ts";
import { UserError, type DB } from "./store.ts";

export const DECISIONS = join(REQS_DIR, "decisions.json");

export type QuestionKind = "guard" | "race" | "silent" | "leak" | "untested" | "unspecified";
export interface Choice {
  id: string;
  label: string;
  effect: "keep" | "fix" | "test" | "remove" | "later";
  criterion?: string; // what gets written to the requirement
  verify?: Verify;
}
export interface Question {
  id: string;
  kind: QuestionKind;
  title: string; // the question, in plain words
  detail: string; // why it's asked
  at: string[]; // evidence: path:line
  code: string | null; // the lines in question
  flows: string[]; // the flows it's about
  req: string | null; // the requirement it would change
  criterion?: string; // R-003/A2, for untested
  choices: Choice[];
  open?: boolean; // an endpoint with no guard at all
}
export interface Decision {
  question: string;
  kind: QuestionKind;
  choice: string;
  effect: Choice["effect"];
  criterion?: string; // the criterion written, as "R-003/A6"
  flows: string[];
  at: string; // date
}

const qid = (...parts: (string | number)[]) => `${parts[0]}-${createHash("sha1").update(parts.join("\t")).digest("hex").slice(0, 8)}`;

export function loadDecisions(repo: string): Record<string, Decision> {
  try {
    return JSON.parse(readFileSync(join(repo, DECISIONS), "utf8"));
  } catch {
    return {};
  }
}
function saveDecisions(repo: string, d: Record<string, Decision>) {
  const p = join(repo, DECISIONS);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(d, null, 2) + "\n");
}

function snippet(repo: string, at: string, files: Map<string, string[]>, before = 2, after = 3): string | null {
  const m = /^(.+):(\d+)/.exec(at);
  if (!m) return null;
  if (!files.has(m[1])) {
    try {
      files.set(m[1], readFileSync(join(repo, m[1]), "utf8").split("\n"));
    } catch {
      files.set(m[1], []);
    }
  }
  const lines = files.get(m[1])!;
  const n = Number(m[2]);
  const from = Math.max(1, n - before);
  return lines.slice(from - 1, n + after).map((l, i) => `${String(from + i).padStart(4)}  ${l}`).join("\n") || null;
}

const guardWords = (g: string) =>
  g.startsWith("declared on ")
    ? `the ${g.slice(12).replace(/Procedure$/, "")} sign-in check`
    : g.startsWith("permission ")
      ? `the ${g.slice(11)} permission`
      : g.startsWith("depends on ")
        ? `the ${g.slice(11).replace(/_/g, " ")} check`
        : g.startsWith("calls ")
          ? `the ${g.slice(6)}() check`
          : g;

/** A catch near this line whose block is only a comment: the swallow is a written decision, not an oversight. */
export function deliberateCatch(repo: string, at: string, files: Map<string, string[]>): boolean {
  const m = /^(.+):(\d+)$/.exec(at);
  if (!m) return false;
  if (!files.has(m[1])) {
    try {
      files.set(m[1], readFileSync(join(repo, m[1]), "utf8").split("\n"));
    } catch {
      return false;
    }
  }
  const text = files.get(m[1])!.slice(Math.max(0, Number(m[2]) - 2), Number(m[2]) + 6).join("\n");
  const c = /\bcatch\b[^{]*\{([^{}]*)\}/.exec(text) ?? /\bexcept\b[^:\n]*:\s*\n?\s*((?:#[^\n]*\n?\s*)+)pass\b/.exec(text);
  if (!c) return false;
  const body = c[1].trim();
  return body.length > 0 && body.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*/g, "").trim() === "";
}

/** "LoginScreen.signInWithGoogle: googleLoading stays on if openAuthSessionAsync fails. Fix it?" */
export function leakTitle(repo: string, l: { name: string; key: string; what: string; path: string; exit: string; exitLine: number }, files: Map<string, string[]>): string {
  // the state, as the code names it: setGoogleLoading → googleLoading; this.busy → this.busy
  const subject = /^set[A-Z]/.test(l.key) ? l.key.charAt(3).toLowerCase() + l.key.slice(4) : l.key;
  const state = / is left (on|off|set|open|held|running|locked)\b/.exec(l.what)?.[1] ?? "set";
  const stays = state === "set" ? "stays set" : `stays ${state}`;
  let why = l.exit === "throw" ? "it throws" : l.exit === "return" ? "it returns early" : "the call it waits on fails";
  if (l.exit === "await-fails") {
    if (!files.has(l.path)) {
      try {
        files.set(l.path, readFileSync(join(repo, l.path), "utf8").split("\n"));
      } catch {}
    }
    const line = files.get(l.path)?.[l.exitLine - 1] ?? "";
    const full = /\bawait\s+(?:new\s+)?([\w$.]+)\s*\(/.exec(line)?.[1];
    if (full && /^Promise\.(all|race|any)$/.test(full)) why = "one of the calls it waits on fails";
    else if (full) why = `${full.split(".").pop()} fails`;
  }
  return `${l.name}: ${subject} ${stays} if ${why}. Fix it?`;
}

/** Every open question for the repo (or one app), most consequential first. */
export function questions(repo: string, db: DB, opts: { app?: string; all?: boolean } = {}): Question[] {
  const decided = loadDecisions(repo);
  const flows = flowsOfRepo(db).filter((f) => !opts.app || f.app === opts.app);
  const files = new Map<string, string[]>();
  const memo = new Map<string, FlowInfo | null>();
  const info = (f: (typeof flows)[number]) => {
    const k = `${f.app}\t${f.label}\t${f.path}`;
    if (!memo.has(k)) memo.set(k, flowInfo(repo, db, f.entry, files));
    return memo.get(k);
  };
  const reqs = loadReqs(repo).filter((r) => r.status !== "rejected");
  // the requirement covering a flow, and the flows running a line
  const reqFor = (names: string[]) => reqs.find((r) => r.flows.some((n) => names.includes(n))) ?? null;
  const flowsAt = (path: string, line: number) => flows.filter((f) => info(f)?.fns.some((fn) => fn.path === path && line >= fn.start && line <= fn.end)).map((f) => f.name);
  const out: Question[] = [];
  const later: Question[] = [];
  const push = (q: Question) => {
    const d = decided[q.id];
    if (d && d.effect !== "later") return;
    if (d?.effect === "later" && !opts.all) later.push(q);
    else out.push(q);
  };

  // ---- endpoints missing a guard their neighbours have
  for (const g of missingGuards(repo, db, { app: opts.app })) {
    const f = flows.find((x) => x.label === g.entry && x.path === g.path);
    const name = f?.name ?? g.entry;
    const words = guardWords(g.guard);
    const req = reqFor([name]);
    push({
      id: qid("guard", g.path, g.entry, g.guard),
      kind: "guard",
      title: `${name} has no ${words}, unlike ${g.siblings.length} of the ${g.of} routes next to it. Is it open on purpose?`,
      detail: `The routes beside it (${g.siblings.slice(0, 3).join(", ")}${g.siblings.length > 3 ? ", …" : ""}) all have ${words}.`,
      at: [`${g.path}:${g.line}`],
      code: snippet(repo, `${g.path}:${g.line}`, files, 1, 6),
      flows: [name],
      req: req?.id ?? null,
      choices: [
        { id: "public", label: "Yes, it's open on purpose", effect: "keep", criterion: `${name} is open without ${words}, on purpose.`, verify: "code" },
        { id: "guard", label: `No, it needs ${words}`, effect: "fix", criterion: `${name} refuses callers who don't pass ${words}, like the routes next to it.`, verify: "test" },
        { id: "remove", label: "Remove it", effect: "remove" },
        { id: "later", label: "Ask me later", effect: "later" },
      ],
    });
  }

  // ---- check-then-act races
  for (const r of races(repo, db, "")) {
    const names = flowsAt(r.path, r.readLine);
    if (opts.app && !names.length) continue;
    const req = reqFor(names);
    const what = r.kind === "duplicate" ? "both create one, making a duplicate (or one fails on the database instead of a clean error)" : r.kind === "lost-update" ? "both read the old value, and one change overwrites the other" : "both pass the status check and make the change twice";
    const fix = r.kind === "duplicate" ? "Two requests at the same moment can't create a duplicate: the second is refused cleanly, not with a server error." : r.kind === "lost-update" ? "Two changes at the same moment can't overwrite each other." : "A status change happens once, even when two requests arrive together.";
    push({
      id: qid("race", r.path, r.name, r.kind),
      kind: "race",
      title: `${names[0] ?? r.name}: two requests at the same moment can ${what}. Fine, or fix?`,
      detail: `${r.name} reads (${r.read}), checks (${r.check}), then writes (${r.write}) without a lock.`,
      at: [`${r.path}:${r.readLine}`, `${r.path}:${r.writeLine}`],
      code: snippet(repo, `${r.path}:${r.checkLine}`, files, 3, 4),
      flows: names,
      req: req?.id ?? null,
      choices: [
        { id: "fix", label: "Fix it", effect: "fix", criterion: fix, verify: "test" },
        { id: "fine", label: "Fine as it is", effect: "keep", criterion: `Two requests at the same moment may ${what}: accepted.`, verify: "code" },
        { id: "later", label: "Ask me later", effect: "later" },
      ],
    });
  }

  // ---- failures nothing reports
  const handlers = globalHandlers(repo, db);
  const fnAtLine = db.prepare("SELECT id FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1");
  const handledMemo = new Map<string, boolean>();
  // the way up that nothing logs, when the failure is a few calls deep: "Unlogged on: a() → b() → c()."
  const unloggedVia = (at: string) => {
    const m = /^(.+):(\d+)$/.exec(at);
    const fid = m ? (fnAtLine.get(m[1], Number(m[2]), Number(m[2])) as { id: string } | undefined)?.id : undefined;
    const p = fid ? unloggedPath(repo, db, fid) : null;
    return p && p.length > 1 ? ` Unlogged on: ${p.join(" → ")}.` : "";
  };
  const unloggedFrom = (at: string) => unloggedVia(at) !== "";
  const throwHandledAbove = (at: string) => {
    const m = /^(.+):(\d+)$/.exec(at);
    const fid = m ? (fnAtLine.get(m[1], Number(m[2]), Number(m[2])) as { id: string } | undefined)?.id : undefined;
    if (!fid) return false;
    if (!handledMemo.has(fid)) handledMemo.set(fid, unloggedPath(repo, db, fid) === null);
    return handledMemo.get(fid)!;
  };
  const silent = new Map<string, { what: string; flows: Set<string> }>();
  for (const f of flows) {
    const inf = info(f);
    if (!inf) continue;
    for (const x of readinessOfFlow(db, inf.flow, f.kind, handlers).failures) {
      // logged by a catch on the way the flow view took: other callers may not catch it (a function is expanded only
      // where it first appears), so the walk up through every caller decides
      if (x.observed && /^caught and logged/.test(x.observed) && !x.expected && unloggedFrom(x.at)) x.observed = null;
      if (x.observed || x.expected || x.handledLocally) continue;
      // caught by a catch that holds only a comment ("non-fatal: proceed without avatar"): decided in the code
      if (x.swallowedAt && deliberateCatch(repo, x.swallowedAt, files)) continue;
      // a caller further up catches and logs it, on every way up: not silent (the flow view expands a function
      // only where it first appears, so its own walk can't see every caller's try)
      if (!x.swallowedAt && throwHandledAbove(x.at)) continue;
      const s = silent.get(x.at) ?? { what: x.what, flows: new Set<string>() };
      s.flows.add(f.name);
      silent.set(x.at, s);
    }
  }
  for (const [at, s] of silent) {
    const names = [...s.flows];
    const req = reqFor(names);
    push({
      id: qid("silent", at, s.what),
      kind: "silent",
      title: `When this fails, nothing is logged or reported: \`${s.what.slice(0, 80)}\`. Should it be?`,
      detail: `It can happen in ${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}; no log line, error report or framework handler sees it.${unloggedVia(at)}`,
      at: [at],
      code: snippet(repo, at, files),
      flows: names,
      req: req?.id ?? null,
      choices: [
        { id: "log", label: "Log it as an error", effect: "fix", criterion: `When \`${s.what.slice(0, 60)}\` happens, it's logged at error level or reported.`, verify: "code" },
        { id: "fine", label: "Fine silently", effect: "keep", criterion: `\`${s.what.slice(0, 60)}\` is handled without a log, on purpose.`, verify: "code" },
        { id: "later", label: "Ask me later", effect: "later" },
      ],
    });
  }

  // ---- state left set on one path
  for (const l of leaks(repo, db, "")) {
    const names = flowsAt(l.path, l.setLine);
    if (opts.app && !names.length) continue;
    const req = reqFor(names);
    push({
      id: qid("leak", l.path, l.name, l.key),
      kind: "leak",
      title: leakTitle(repo, l, files),
      detail: `Set at line ${l.setLine}; undone on other paths, but not when it leaves at line ${l.exitLine}.`,
      at: [`${l.path}:${l.setLine}`, `${l.path}:${l.exitLine}`],
      code: snippet(repo, `${l.path}:${l.setLine}`, files, 1, 5),
      flows: names,
      req: req?.id ?? null,
      choices: [
        { id: "fix", label: "Fix it", effect: "fix", criterion: `${l.what} is undone on every path, including when ${l.name} fails.`, verify: "test" },
        { id: "fine", label: "It's fine", effect: "keep" },
        { id: "later", label: "Ask me later", effect: "later" },
      ],
    });
  }

  // ---- criteria nothing proves
  if (reqs.length) {
    const cov = coverage(repo, db, { app: opts.app });
    // criteria an answer wrote are already work (cis todo), not questions
    const fromAnswers = new Set(Object.values(decided).filter((d) => d.effect !== "later").map((d) => d.criterion));
    // only about code that exists and was agreed: an unbuilt or changed requirement's criteria are work, not questions
    for (const r of cov.reqs.filter((x) => x.status === "confirmed" && x.flowsFound.length)) {
      for (const c of r.criteria.filter((x) => x.state === "unverified" && !x.evidence.length && (x.verify === "test" || x.verify === "code") && !fromAnswers.has(`${r.id}/${x.id}`))) {
        push({
          id: qid("untested", r.id, c.id, c.text),
          kind: "untested",
          title: `Nothing proves that ${c.text.replace(/\.$/, "").replace(/^./, (x) => x.toLowerCase())}. Is that what it should do?`,
          detail: `${r.id} ${r.title}: no test checks it yet.`,
          at: c.at,
          code: c.at[0] ? snippet(repo, c.at[0], files, 0, 4) : null,
          flows: r.flowsFound.map((x) => x.name),
          req: r.id,
          criterion: `${r.id}/${c.id}`,
          choices: [
            { id: "test", label: "Yes, keep it and add a test", effect: "test" },
            { id: "change", label: "No, it should behave differently", effect: "fix" },
            { id: "later", label: "Ask me later", effect: "later" },
          ],
        });
      }
    }
    // ---- flows no requirement covers (only once requirements exist: before that, every flow is uncovered)
    const covered = new Set(cov.flows.filter((x) => x.reqs.length).map((x) => x.name));
    // product surfaces only: release scripts and one-off commands aren't promises to users
    const surface = new Set(["route", "procedure", "screen", "handler"]);
    for (const f of cov.flows.filter((x) => !covered.has(x.name))) {
      const ref = flows.find((x) => x.name === f.name && x.app === f.app && x.path === f.path);
      if (!ref || !surface.has(ref.kind)) continue;
      // an endpoint with no guard at all, that nothing describes, is the one to look at first
      const open = (ref.kind === "route" || ref.kind === "procedure") && ![...guardsOf(repo, db, ref.entry, files)].some((g) => !g.startsWith("~"));
      push({
        id: qid("unspecified", f.app, f.path, f.name),
        kind: "unspecified",
        title: open ? `${f.name} is open to anyone, and nothing says what it's for. Still needed?` : `Nothing says what ${f.name} is for. Still needed?`,
        detail: open ? "No requirement covers it, and it has no sign-in or permission check." : "No requirement covers it, so nothing checks it keeps working.",
        at: [`${f.path}:${f.line}`],
        code: snippet(repo, `${f.path}:${f.line}`, files, 0, 8),
        flows: [f.name],
        req: null,
        choices: open
          ? [
              { id: "keep", label: "Keep it open: write a requirement", effect: "keep" },
              { id: "guard", label: "It should need a signed-in admin", effect: "fix", criterion: `${f.name} refuses anyone who isn't a signed-in admin.`, verify: "test" },
              { id: "remove", label: "Remove it", effect: "remove" },
              { id: "later", label: "Ask me later", effect: "later" },
            ]
          : [
              { id: "keep", label: "Keep it: write a requirement", effect: "keep" },
              { id: "remove", label: "Remove it", effect: "remove" },
              { id: "later", label: "Ask me later", effect: "later" },
            ],
        open,
      } as Question);
    }
  }
  const order: Record<QuestionKind, number> = { guard: 0, race: 1, silent: 2, leak: 3, untested: 4, unspecified: 5 };
  return [...out.sort((a, b) => (a.open ? -1 : order[a.kind]) - (b.open ? -1 : order[b.kind])), ...later];
}

/** Open questions about one requirement: the agent builds what was decided, so "Build this" waits on them (#74). */
export function openFor(repo: string, db: DB, id: string): Question[] {
  return questions(repo, db).filter((q) => q.req === id || q.criterion?.startsWith(id + "/"));
}

/** Record an answer and apply it: a kept behaviour becomes a criterion; a fix a criterion the code must meet. */
export function answer(repo: string, db: DB, id: string, choiceId: string, note?: string): Decision {
  const q = questions(repo, db, { all: true }).find((x) => x.id === id);
  if (!q) throw new UserError(`no open question ${id} (cis questions lists them)`);
  const c = q.choices.find((x) => x.id === choiceId);
  if (!c) throw new UserError(`${id}: choose one of ${q.choices.map((x) => x.id).join(", ")}`);
  const decision: Decision = { question: q.title, kind: q.kind, choice: c.label + (note ? ` (${note})` : ""), effect: c.effect, flows: q.flows, at: new Date().toISOString().slice(0, 10) };
  const text = note?.trim() ? `${c.criterion ? c.criterion.replace(/\.$/, "") + ": " : ""}${note.trim()}` : c.criterion;
  if (q.kind === "untested" && q.criterion) decision.criterion = q.criterion;
  if (text && (c.effect === "keep" || c.effect === "fix")) {
    // the requirement that covers it, or a new one for the flow
    let r: Req | undefined = q.req ? loadReqs(repo).find((x) => x.id === q.req) : undefined;
    if (!r) {
      const app = flowsOfRepo(db).find((f) => q.flows.includes(f.name))?.app ?? null;
      r = newReq(repo, { title: q.kind === "unspecified" ? q.flows[0] : c.effect === "fix" ? `Fix: ${q.title.split(":")[0].slice(0, 60)}` : q.flows[0] ?? q.title.slice(0, 60), app, flows: q.flows });
    }
    if (!(q.kind === "unspecified" && c.effect === "keep")) {
      r.criteria.push({ id: `A${r.criteria.length + 1}`, text, verify: c.verify ?? "test", at: c.effect === "keep" ? q.at.filter((a) => /:\d+$/.test(a)) : [], tests: [] });
      // a fix is work the code must catch up with; a kept behaviour is what it already does
      if (c.effect === "fix" && r.status !== "proposed") r.status = "changed";
      saveReq(repo, r);
      decision.criterion = `${r.id}/A${r.criteria.length}`;
    } else decision.criterion = r.id;
  }
  const all = loadDecisions(repo);
  all[id] = decision;
  saveDecisions(repo, all);
  return decision;
}

export interface Todo {
  id: string; // the same on every computer, for its ticket
  kind: "fix" | "test" | "remove";
  text: string;
  req: string | null;
  done: boolean;
  why: string;
  about?: { kind: "screen" | "api"; subject: string; note: string }; // the screen or endpoint that was sent back
  decided?: Decided; // the answer to something left open that this comes from
  ticket: WorkTicket | null; // its own ticket, when someone made one
}
/** A person says a sent-back screen or endpoint has been dealt with. */
export function putRight(repo: string, db: DB, id: string): { id: string } {
  const t = todos(repo, db).find((x) => x.id === id);
  if (!t?.about) throw new UserError(`nothing sent back with the id ${id}`);
  recordPutRight(repo, t.about);
  return { id };
}
type Work = Omit<Todo, "ticket">;
/** Work the answers created: fixes to build, tests to add, flows to remove; done once the evidence shows it. */
export function todos(repo: string, db: DB): Todo[] {
  const decided = loadDecisions(repo);
  const tickets = loadWorkTickets(repo);
  const finish = (ts: Work[]): Todo[] => ts.map((t) => ({ ...t, ticket: tickets.get(t.id) ?? null })).sort((a, b) => Number(a.done) - Number(b.done));
  let seen: Coverage | null = null;
  const covOf = () => (seen ??= coverage(repo, db)); // once for all of it
  const back = [...answered(repo, covOf), ...wordsBack(repo, covOf), ...screenWork(repo, db, covOf)];
  if (!Object.keys(decided).length) return finish(back);
  const cov = covOf();
  const state = (key?: string) => {
    if (!key) return null;
    const [rid, cid] = key.split("/");
    const r = cov.reqs.find((x) => x.id === rid);
    return cid ? (r?.criteria.find((x) => x.id === cid)?.state ?? null) : null;
  };
  const names = new Set(cov.flows.map((f) => f.name));
  const out: Work[] = [];
  for (const [key, d] of Object.entries(decided)) {
    const id = todoId(d.effect, key);
    if (d.effect === "fix") {
      const r = cov.reqs.find((x) => d.criterion?.startsWith(x.id + "/"));
      const c = r?.criteria.find((x) => `${r.id}/${x.id}` === d.criterion);
      out.push({ id, kind: "fix", text: c?.text ?? d.choice, req: d.criterion ?? null, done: state(d.criterion) === "verified", why: d.question });
    } else if (d.effect === "test") {
      out.push({ id, kind: "test", text: `Add a test for ${d.criterion}`, req: d.criterion ?? null, done: state(d.criterion) === "verified", why: d.question });
    } else if (d.effect === "remove") {
      out.push({ id, kind: "remove", text: `Remove ${d.flows.join(", ")}`, req: null, done: d.flows.every((f) => !names.has(f)), why: d.question });
    }
  }
  return finish([...out, ...back]);
}
/** What a person answered to something left open: done once a rule says it and a test proves that rule. */
function answered(repo: string, covOf: () => Coverage): Work[] {
  return loadReqs(repo).flatMap((r) => (r.status === "rejected" ? [] : (r.decided ?? [])).flatMap((line) => {
    const d = readDecided(line);
    if (!d?.answer) return [];
    const proved = (rule: string) => {
      const [rid, cid] = rule.includes("/") ? rule.split("/") : [r.id, rule];
      return covOf().reqs.find((x) => x.id === rid)?.criteria.find((c) => c.id === cid)?.state === "verified";
    };
    return [{ id: todoId("fix", r.id, d.question), kind: "fix" as const, text: `${r.id}: About “${d.question}”: ${d.answer}`, req: r.id, done: d.rules.length > 0 && d.rules.every(proved), why: `${d.by} decided on ${d.at}`, decided: d }];
  }));
}
/** Requirements a person sent back, until the code changes. */
function wordsBack(repo: string, covOf: () => Coverage): Work[] {
  const now = (id: string, hash: string) => covOf().reqs.find((r) => r.id === id)?.isNow(hash) ?? false;
  return Object.entries(loadSent(repo)).flatMap(([req, all]) => all.map((s) => ({ id: todoId("fix", req, s.note), kind: "fix", text: `${req}: ${s.note}`, req, done: !now(req, s.hash), why: "sent back" })));
}
/** Screens a person sent back, until they come out differently (src/screens.ts). */
function screenWork(repo: string, db: DB, covOf: () => Coverage): Work[] {
  const asked = (m: ReturnType<typeof loadScreenAnswers> | ReturnType<typeof loadApiAnswers>): Asked[] => [...m].flatMap(([subject, a]) => a.asks.map((x) => ({ subject, ...x })));
  const back = asked(loadScreenAnswers(repo));
  const calls = asked(loadApiAnswers(repo));
  if (!back.length && !calls.length) return [];
  const { covers } = coversOf(repo, covOf().reqs.map((r) => ({ ...r, file: r.path, flows: r.flowsFound })));
  const ofJourney = (x: Asked) => x.subject.startsWith(journeySubject(""));
  return [...screensBack(repo, back.filter((x) => !ofJourney(x)), covers), ...journeysBack(repo, db, back.filter(ofJourney)), ...apiBack(repo, calls, covers)];
}
type Asked = Ask & { subject: string };
function apiBack(repo: string, back: Asked[], covers: Covers[]): Work[] {
  if (!back.length) return [];
  const a = apisOf(repo, covers);
  // done when it's read here as something else than what was refused; one this change doesn't touch is as it was
  return back.map((x) => ({ id: todoId("fix", "api", x.subject, x.note), kind: "fix" as const, text: `${x.subject.split(" ").slice(-2).join(" ")}: ${x.note}`, req: null, done: a.items.some((i) => i.subject === x.subject && i.state !== "sent back" && i.print !== x.seen), why: `${x.by} sent this endpoint's change back`, about: { kind: "api" as const, subject: x.subject, note: x.note } }));
}
/** Journeys a person sent back, until they look different: then it's theirs to look at again. */
function journeysBack(repo: string, db: DB, back: Asked[]): Work[] {
  if (!back.length) return [];
  const again = new Set(journeysView(repo, db).journeys.filter((j) => j.back).map((j) => journeySubject(j.name)));
  return back.map((x) => ({ id: todoId("fix", "screen", x.subject, x.note), kind: "fix" as const, text: `${x.subject}: ${x.note}`, req: null, done: again.has(x.subject), why: `${x.by} sent this journey back`, about: { kind: "screen" as const, subject: x.subject, note: x.note } }));
}
function screensBack(repo: string, back: Asked[], covers: Covers[]): Work[] {
  if (!back.length) return [];
  const s = screensOf(repo, covers);
  return back.map((a) => ({ id: todoId("fix", "screen", a.subject, a.note), kind: "fix" as const, text: `${s.items.find((i) => i.subject === a.subject)?.called ?? a.subject.replace(/^\S+ (?=\/)/, "")}: ${a.note}`, req: null, done: s.state === "ready" && !s.refused.some((x) => x.subject === a.subject && x.note === a.note), why: `${a.by} sent this screen back`, about: { kind: "screen" as const, subject: a.subject, note: a.note } }));
}

/**
 * Code the question checks don't read yet (they look for failures nothing reports, state left set, missing guards
 * and races in TypeScript, JavaScript and Python), so "no questions" says nothing about it.
 */
export function uncheckedCode(db: DB): string | null {
  const paths = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path);
  const swift = paths.filter((p) => p.endsWith(".swift")).length;
  const kotlin = paths.filter((p) => /\.kts?$/.test(p)).length;
  const parts = [swift && `${swift} Swift`, kotlin && `${kotlin} Kotlin`].filter(Boolean);
  return parts.length ? `The checks behind these questions don't read Swift or Kotlin yet, so they say nothing about ${parts.join(" and ")} file${swift + kotlin === 1 ? "" : "s"}.` : null;
}

export function renderQuestions(qs: Question[], limit = 20, unchecked: string | null = null): string {
  if (!qs.length) return unchecked ? `No open questions in the code the checks read. ${unchecked}` : "No open questions: the checks found nothing only you can decide.";
  const out = [`${qs.length} question${qs.length === 1 ? "" : "s"} only you can answer:`, ""];
  for (const q of qs.slice(0, limit)) {
    out.push(`[${q.id}] ${q.title}`, `    ${q.detail}`, `    ${q.at.join(", ")}`, `    ${q.choices.map((c) => `${c.id}: ${c.label}`).join("  ·  ")}`, "");
  }
  if (qs.length > limit) out.push(`… ${qs.length - limit} more`);
  out.push("Answer: cis questions answer <id> <choice> [--note \"…\"], or in the page (cis serve).");
  if (unchecked) out.push(unchecked);
  return out.join("\n");
}

export function renderTodos(ts: Todo[]): string {
  if (!ts.length) return "Nothing to do from your answers.";
  return ts.map((t) => `${t.done ? (t.about ? "?" : "✓") : "·"} ${t.kind.padEnd(6)} ${t.text}${t.req ? `  (${t.req})` : ""}  ${t.ticket ? `${t.ticket.key} ${t.ticket.status}` : t.done ? "" : `[${t.id}]`}`.trimEnd()).join("\n") + (ts.some((t) => !t.done) ? "\n\nNobody ticks these off: a fix or a test is done when its criterion is proved, a removal when the flow is gone, and what was sent back when the code, screen or answer comes out differently." : "") + (ts.some((t) => !t.done && !t.ticket) ? "\n\nA ticket for one, in your tracker: cis todo push <id>" : "") + (ts.some((t) => t.done && t.about) ? "\n\n?  it's different since that was asked; a person says whether it's done (cis serve, This change)" : "");
}

