/**
 * Starting a project from requirements (#67): describe → clarify and confirm → build next.
 *
 *   describe   `cis new` opens the app on one box: what people should be able to do, in a few sentences, or a
 *              pasted PRD or issue list. Kept in .codeistory/new.json; nothing is written to the repo yet.
 *   draft      a model (the /codeistory:new skill, in the person's own Claude Code session) turns it into
 *              journeys (the paths a person takes, in order), each made of requirements with criteria, plus a
 *              few questions where the description is silent, each with 2-3 choices that add or change a
 *              criterion. The draft is checked before it's kept.
 *   clarify    the person answers in the app (or the skill asks); each answer edits the draft.
 *   confirm    writes reqs/<app>/R-###.md (agreed: status confirmed), reqs/journeys.json (the order to build in)
 *              and reqs/brief.md (the description whole, with what it rules out and what to build it with, and what
 *              was decided and turned down), and commits them: the first commit is the agreement, before any code.
 *   build      the journeys become a track; "build next" is the first requirement, in journey order, that isn't
 *              done (/codeistory:build hands it to the agent). Done means every criterion proved.
 */

import { agree } from "./agreed.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadReqs, nextId, pathFor, saveReq, REQS_DIR, VERIFIES, type Req, type Verify } from "./reqs.ts";
import { UserError } from "./store.ts";

const NEW_FILE = join(".codeistory", "new.json");
export const JOURNEYS_FILE = join(REQS_DIR, "journeys.json");
export const BRIEF_FILE = join(REQS_DIR, "brief.md");

export interface DraftReq {
  key: string; // "R1", "R2": the draft's own names, until confirming gives them ids
  title: string;
  outcome: string;
  criteria: { text: string; verify?: Verify; added?: boolean }[];
}
export interface DraftQuestion {
  id: string; // "Q1"
  text: string;
  req: string; // the draft requirement it's about (key)
  choices: { label: string; criterion?: string; replaces?: number; verify?: Verify }[]; // criterion: added (or replacing criterion #replaces, 1-based)
  answer?: number; // the chosen choice, 0-based; -1 is the person's own answer, in `own`
  own?: string;
  unasked?: boolean; // nobody answered: the draft's first choice was taken
  note?: string;
}
export interface NewProject {
  name: string;
  description: string;
  who?: string;
  stack?: string;
  at: string;
  draft?: { journeys: { name: string; reqs: DraftReq[] }[]; questions: DraftQuestion[]; model?: string; at: string };
  confirmed?: { at: string; ids: Record<string, string>; commit: string | null };
}

export const NEW_INSTRUCTIONS =
  "Turn this product description into requirements a person can agree with before any code exists. Group them " +
  "into 2-5 journeys: the paths a person takes, in the order they'd take them (sign up → create → share). Each " +
  "journey has 1-4 requirements; each requirement a title under 60 characters, one sentence of outcome, and 2-5 " +
  "acceptance criteria, each one observable behaviour someone could check (\"A taken email answers 'email taken'\"), " +
  "with verify: test (most), screen (what a page shows) or api (what an endpoint answers). Use only what the " +
  "description says or clearly implies; where it's silent on something that changes a criterion (who can see what, " +
  "what happens signed out, what wins when two people act at once, limits, what's kept after deletion), ask: 2-5 " +
  "questions, each about one requirement (`req`: its key), with 2-3 choices; each choice's `criterion` is the text " +
  "added to that requirement if chosen, with its own `verify` when that isn't test (or, with `replaces`: n, the text that replaces its criterion n). Put the " +
  "default you'd pick first. Don't ask what a sensible default settles. JSON: {\"journeys\": [{\"name\", \"reqs\": " +
  "[{\"key\": \"R1\", \"title\", \"outcome\", \"criteria\": [{\"text\", \"verify\"}]}]}], \"questions\": [{\"id\": " +
  "\"Q1\", \"text\", \"req\": \"R1\", \"choices\": [{\"label\", \"criterion\", \"verify\"}]}]}";

export function loadNew(repo: string): NewProject | null {
  try {
    return JSON.parse(readFileSync(join(repo, NEW_FILE), "utf8"));
  } catch {
    return null;
  }
}
function saveNew(repo: string, p: NewProject) {
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, NEW_FILE), JSON.stringify(p, null, 2));
}

/** An empty folder becomes a repo; codeistory's own folder stays out of it. */
export function initRepo(dir: string): void {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { stdio: "ignore" });
  } catch {
    execFileSync("git", ["-C", dir, "init", "-q"], { stdio: "ignore" });
  }
  const gi = join(dir, ".gitignore");
  const cur = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  if (!/^\.codeistory\/?$/m.test(cur)) writeFileSync(gi, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}.codeistory/\n`);
}

export function describe(repo: string, input: { description: string; name?: string; who?: string; stack?: string }): NewProject {
  const text = String(input.description ?? "").trim();
  if (text.length < 20) throw new UserError("say a little more: a few sentences about what people should be able to do");
  if (loadReqs(repo).length && !loadNew(repo)) throw new UserError("this repo already has requirements: use cis import to bring in an existing project");
  const prev = loadNew(repo);
  if (prev?.confirmed) throw new UserError("this project's requirements are already confirmed: change them in the app");
  const p: NewProject = { name: (input.name ?? "").trim() || repo.split("/").pop() || "app", description: text, who: input.who, stack: input.stack, at: new Date().toISOString() };
  saveNew(repo, p);
  return p;
}

/** What a model needs to draft: the description and the instructions. */
export function draftWork(repo: string) {
  const p = loadNew(repo);
  if (!p) throw new UserError("no description yet: cis new opens the page to write one");
  return { name: p.name, description: p.description, who: p.who ?? null, stack: p.stack ?? null, instructions: NEW_INSTRUCTIONS };
}

/** Check a model's draft and keep it; rejected with reasons otherwise. */
export function recordDraft(repo: string, input: any, model?: string): { errors: string[] } {
  const p = loadNew(repo);
  if (!p) return { errors: ["no description yet"] };
  if (p.confirmed) return { errors: ["already confirmed"] };
  const errors: string[] = [];
  const journeys = Array.isArray(input?.journeys) ? input.journeys : [];
  if (!journeys.length) errors.push("no journeys");
  const keys = new Set<string>();
  const out: { name: string; reqs: DraftReq[] }[] = [];
  for (const [ji, j] of journeys.entries()) {
    const name = String(j?.name ?? "").trim();
    if (!name) errors.push(`journey ${ji + 1}: a name`);
    const reqs: DraftReq[] = [];
    for (const r of Array.isArray(j?.reqs) ? j.reqs : []) {
      const key = String(r?.key ?? "").trim();
      const title = String(r?.title ?? "").trim();
      if (!key || keys.has(key)) errors.push(`${name}: each requirement needs its own key (${key || "missing"})`);
      keys.add(key);
      if (!title) errors.push(`${key}: a title`);
      else if (title.length > 60) errors.push(`${key}: a title of 60 characters or fewer (this one has ${title.length})`);
      if (!String(r?.outcome ?? "").trim()) errors.push(`${key} ${title}: its outcome, in one sentence`);
      const criteria = (Array.isArray(r?.criteria) ? r.criteria : []).map((c: any) => ({ text: String(typeof c === "string" ? c : c?.text ?? "").trim(), verify: VERIFIES.includes(c?.verify) ? c.verify : "test" })).filter((c: { text: string }) => c.text);
      if (!criteria.length) errors.push(`${key} ${title}: at least one criterion`);
      reqs.push({ key, title: title.slice(0, 120), outcome: String(r?.outcome ?? "").trim(), criteria });
    }
    if (!reqs.length) errors.push(`journey ${name || ji + 1}: at least one requirement`);
    out.push({ name, reqs });
  }
  const questions: DraftQuestion[] = [];
  for (const [qi, q] of (Array.isArray(input?.questions) ? input.questions : []).entries()) {
    const id = String(q?.id ?? `Q${qi + 1}`);
    const req = String(q?.req ?? "");
    const target = out.flatMap((j) => j.reqs).find((r) => r.key === req);
    if (!target) errors.push(`${id}: req ${req || "(missing)"} isn't a requirement in the draft`);
    const choices = (Array.isArray(q?.choices) ? q.choices : []).map((c: any) => ({ label: String(c?.label ?? "").trim(), criterion: c?.criterion ? String(c.criterion).trim() : undefined, replaces: Number.isInteger(c?.replaces) ? c.replaces : undefined, verify: VERIFIES.includes(c?.verify) ? c.verify : undefined }));
    if (choices.length < 2 || choices.length > 4 || choices.some((c: { label: string }) => !c.label)) errors.push(`${id}: 2-4 choices, each with a label`);
    for (const c of choices) if (c.replaces !== undefined && target && (c.replaces < 1 || c.replaces > target.criteria.length)) errors.push(`${id}: "${c.label}" replaces criterion ${c.replaces}, which ${target.key} doesn't have`);
    if (!String(q?.text ?? "").trim()) errors.push(`${id}: the question`);
    questions.push({ id, text: String(q?.text ?? "").trim(), req, choices });
  }
  if (errors.length) return { errors };
  p.draft = { journeys: out, questions, model, at: new Date().toISOString() };
  saveNew(repo, p);
  return { errors: [] };
}

/** The draft as it reads with the answers given so far applied. */
export function applied(p: NewProject): { name: string; reqs: DraftReq[] }[] {
  const js = JSON.parse(JSON.stringify(p.draft?.journeys ?? [])) as { name: string; reqs: DraftReq[] }[];
  for (const q of p.draft?.questions ?? []) {
    if (q.answer === undefined) continue;
    const c: DraftQuestion["choices"][number] | undefined = q.answer === -1 ? { label: q.own ?? "", criterion: q.own } : q.choices[q.answer];
    const r = js.flatMap((j) => j.reqs).find((x) => x.key === q.req);
    if (!r || !c?.criterion) continue;
    const text = q.note?.trim() ? `${c.criterion.replace(/\.$/, "")}: ${q.note.trim()}` : c.criterion;
    if (c.replaces) r.criteria[c.replaces - 1] = { ...r.criteria[c.replaces - 1], ...(c.verify ? { verify: c.verify } : {}), text, added: true };
    else r.criteria.push({ text, verify: c.verify ?? "test", added: true });
  }
  return js;
}

/** The person rewords a drafted criterion, or adds one (n past the end). Ones an answer added are changed by answering again. */
export function editDraft(repo: string, key: string, n: number, text: string): NewProject {
  const p = loadNew(repo);
  const r = p?.draft?.journeys.flatMap((j) => j.reqs).find((x) => x.key === key);
  if (!p || !r) throw new UserError(`no drafted requirement ${key}`);
  if (p.confirmed) throw new UserError("already confirmed");
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length < 4) throw new UserError("a criterion: one thing it must do, that someone could check");
  if (r.criteria[n]) r.criteria[n] = { ...r.criteria[n], text: t };
  else r.criteria.push({ text: t, verify: "test" });
  saveNew(repo, p);
  return p;
}

/** The brief as it's kept in the repo: the description whole, and every question with what was turned down. */
export function renderBrief(p: NewProject, ids: Record<string, string>): string {
  const L = [`# ${p.name}`, "", "What this product was described as, before any code. The requirements beside this file are what was agreed; where", "the two differ, they win. What this rules out stays out until someone agrees otherwise.", "", p.description.trim(), ""];
  if (p.who?.trim()) L.push("## Who it's for", "", p.who.trim(), "");
  if (p.stack?.trim()) L.push("## Built with", "", p.stack.trim(), "");
  if (p.draft?.questions.length) L.push("## Decided", "");
  for (const q of p.draft?.questions ?? []) {
    const chosen = q.answer === -1 ? q.own : q.choices[q.answer ?? 0]?.label;
    const no = q.choices.filter((_, i) => i !== q.answer).map((c) => c.label);
    L.push(`- **${q.text}** (${ids[q.req] ?? q.req})`, `  ${chosen}${q.note ? `: ${q.note}` : ""}${q.unasked ? " (nobody answered: this was the draft's default)" : ""}. Turned down: ${no.join("; ")}.`);
  }
  return `${L.join("\n").trimEnd()}\n`;
}

export function loadBrief(repo: string): string | null {
  try {
    return readFileSync(join(repo, BRIEF_FILE), "utf8");
  } catch {
    return null;
  }
}

export function answerNew(repo: string, qid: string, choice: number, note?: string, own?: string): NewProject {
  const p = loadNew(repo);
  const q = p?.draft?.questions.find((x) => x.id === qid);
  if (!p || !q) throw new UserError(`no question ${qid}`);
  if (p.confirmed) throw new UserError("already confirmed");
  const mine = own?.replace(/\s+/g, " ").trim();
  if (!mine && !(choice >= 0 && choice < q.choices.length)) throw new UserError(`${qid}: choose 0-${q.choices.length - 1}`);
  q.answer = mine ? -1 : choice;
  q.own = mine || undefined;
  q.note = note?.trim() || undefined;
  saveNew(repo, p);
  return p;
}

/** Write reqs/ and the journey order, and commit them: the agreement comes before the code. */
export function confirmNew(repo: string, opts: { commit?: boolean } = {}): { written: string[]; commit: string | null } {
  const p = loadNew(repo);
  if (!p?.draft) throw new UserError("nothing drafted yet: /codeistory:new in Claude Code drafts the requirements");
  if (p.confirmed) throw new UserError("already confirmed");
  const reqs = loadReqs(repo);
  const ids: Record<string, string> = {};
  const written: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const app = p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  // unanswered questions take their first choice, the default the draft proposed
  for (const q of p.draft.questions) if (q.answer === undefined) (q.answer = 0), (q.unasked = true);
  const journeys = applied(p);
  for (const j of journeys) {
    for (const d of j.reqs) {
      const r: Req = {
        id: nextId(reqs),
        title: d.title,
        status: "confirmed",
        app,
        flows: [],
        metric: null,
        // agreed before any code: drift is measured from the first code that carries it out
        confirmed: { date: today, hash: "none" },
        outcome: d.outcome || d.title,
        why: "",
        notes: `Journey: ${j.name}.`,
        criteria: d.criteria.map((c, i) => ({ id: `A${i + 1}`, text: c.text, verify: c.verify ?? "test", at: [], tests: [] })),
        path: "",
        source: null,
        url: null,
        trackerStatus: null,
        epic: null,
        synced: null,
      };
      r.path = pathFor(r);
      saveReq(repo, r);
      agree(repo, r, []);
      reqs.push(r);
      ids[d.key] = r.id;
      written.push(r.path);
    }
  }
  const order = { name: p.name, journeys: journeys.map((j) => ({ name: j.name, reqs: j.reqs.map((d) => ids[d.key]) })) };
  mkdirSync(dirname(join(repo, JOURNEYS_FILE)), { recursive: true });
  writeFileSync(join(repo, JOURNEYS_FILE), JSON.stringify(order, null, 2) + "\n");
  written.push(JOURNEYS_FILE);
  writeFileSync(join(repo, BRIEF_FILE), renderBrief(p, ids));
  written.push(BRIEF_FILE);
  let commit: string | null = null;
  if (opts.commit !== false) {
    try {
      execFileSync("git", ["-C", repo, "add", "--", REQS_DIR, ".gitignore"], { stdio: "ignore" });
      execFileSync("git", ["-C", repo, "commit", "-q", "-m", `Requirements for ${p.name}\n\nAgreed before any code: ${Object.keys(ids).length} requirement${Object.keys(ids).length === 1 ? "" : "s"} in ${journeys.length} journey${journeys.length === 1 ? "" : "s"} (reqs/). The description they came from is in ${BRIEF_FILE}.`], { stdio: "ignore" });
      commit = execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    } catch {
      commit = null; // no git identity, or a hook refused: the files are there to commit by hand
    }
  }
  p.confirmed = { at: new Date().toISOString(), ids, commit };
  saveNew(repo, p);
  return { written, commit };
}

export function loadJourneys(repo: string): { name: string; journeys: { name: string; reqs: string[] }[] } | null {
  try {
    return JSON.parse(readFileSync(join(repo, JOURNEYS_FILE), "utf8"));
  } catch {
    return null;
  }
}

/** Put a requirement last in a journey, or in none (""). */
export function putInJourney(repo: string, id: string, journey: string) {
  const j = loadJourneys(repo);
  if (!j) throw new UserError(`no journeys here (${JOURNEYS_FILE})`);
  if (!loadReqs(repo).some((r) => r.id === id)) throw new UserError(`no requirement ${id}`);
  const to = j.journeys.find((x) => x.name === journey);
  if (journey && !to) throw new UserError(`no journey named ${journey}`);
  if (to?.reqs.includes(id)) return j;
  for (const x of j.journeys) x.reqs = x.reqs.filter((r) => r !== id);
  to?.reqs.push(id);
  writeFileSync(join(repo, JOURNEYS_FILE), `${JSON.stringify(j, null, 2)}\n`);
  return j;
}

/** The first requirement, in journey order, that isn't done; and what blocks it, if a person must act first. */
export function nextToBuild(journeys: { journeys: { name: string; reqs: string[] }[] }, states: Map<string, string>, changed: string[] = []): { id: string; journey: string } | null {
  // what this branch changes comes first: the rest may only be waiting for its tests to run here
  const todo = (id: string) => states.has(id) && states.get(id) !== "done";
  const first = changed.find((id) => todo(id));
  if (first) return { id: first, journey: journeys.journeys.find((j) => j.reqs.includes(first))?.name ?? "changed here" };
  for (const j of journeys.journeys) for (const id of j.reqs) if (states.has(id) && states.get(id) !== "done") return { id, journey: j.name };
  return null;
}
