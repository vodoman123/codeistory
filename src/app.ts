/**
 * The app's data (#66): requirements in four states, each criterion with its proof, and an inbox of what needs a
 * person. This is what `cis serve` shows, and what the end-state design is built on.
 *
 * Four states, for requirements and criteria alike; the lifecycle words (inferred, proposed, confirmed, changed,
 * verified, failing, drift) stay in the files and show only as the reason:
 *   needs     a person has to decide: a draft to confirm, a requirement with no criteria, a question, a conflict
 *   progress  machine work: being built (changed), not proved yet, or re-checking after its code changed
 *   done      agreed, and every criterion proved by evidence codeistory checked itself
 *   broken    a criterion that fails, or an alarm firing on what its flows emit
 *
 * Outcome-based drift: code changing under a requirement doesn't make it broken. Its evidence goes stale (a test
 * result older than the code, a model's verdict on other code), so it reads "re-checking" until the evidence is
 * fresh again, and only a criterion that then fails is broken. A refactor that keeps every criterion green is
 * silent.
 *
 * A model's reading is proof only together with something codeistory ran: on its own it's shown, labelled, and
 * the criterion stays in progress.
 */

import { inWords } from "./basetests.ts";
import * as gitlog from "./gitlog.ts";
import { coverage, type CriterionView, type ReqView } from "./reqs.ts";
import { loadShots, type Shot } from "./shots.ts";
import type { DB } from "./store.ts";

export type State = "needs" | "progress" | "done" | "broken";
export const STATE_WORDS: Record<State, string> = { needs: "Needs you", progress: "In progress", done: "Done", broken: "Broken" };

export type Proof =
  | { kind: "test"; name: string; ok: boolean | null; at?: string; note?: string }
  | { kind: "screen"; image: string; url: string; title?: string; ok: boolean }
  | { kind: "response"; url: string; status: number | null; body?: string; ok: boolean }
  | { kind: "model"; text: string; ok: boolean | null; at?: string }
  | { kind: "metric" | "alert"; text: string; ok: boolean | null; at?: string };

export interface AppCriterion {
  id: string;
  text: string;
  verify: string;
  state: State;
  why: string; // the reason behind the state, in words
  because?: string; // when it's broken: which test says so, and whether that test was changed to pass
  retested?: boolean; // broken only by the main branch's version of a test that was changed here: the test as it is now passes
  proof: Proof[];
}
export interface AppReq {
  id: string;
  title: string;
  outcome: string;
  app: string | null;
  status: string; // the lifecycle word in the file
  state: State;
  why: string;
  proved: number;
  agreedBy: { by: string; at: string } | null; // the latest agreement on file
  checked: boolean; // whether any result for its criteria has been read: with none, 0 proved says nothing
  of: number;
  rechecking: boolean; // its code changed since it was agreed, and the evidence is being redone
  ticket: { source: string; url: string | null; status: string | null; epic: string | null } | null;
  /** Pages first, then the endpoints they call; bad: a failing criterion's lines are in it. */
  flows: { name: string; kind: string; path: string; line: number; screen: string | null; bad: boolean }[];
  flowsMissing: string[];
  unagreed: string[]; // words nobody has agreed to
  leftOpen: string[]; // what whoever built it didn't decide
  editedTests: string[]; // what the main branch's version of a test edited here says, until a person agrees to the edit
  edited: boolean; // its words differ from the base branch's
  hash: string; // of its flows' code
  isNow: (hash: string) => boolean; // for the server: whether that hash is of the code as it is now
  gone: string[]; // flows that carried it out when it was agreed, and aren't there now
  criteria: AppCriterion[];
  alarms: { tool: string; name: string; state: string | null; watches: string }[];
  metric: string | null;
  file: string;
  /** Open questions about it: "Build this" waits on them (#74). */
  asks: { id: string; title: string }[];
  /** Questions already answered about it, so nobody asks again. */
  answers: { question: string; choice: string; criterion: string | null; at: string }[];
}
export interface InboxItem {
  group: "broken" | "needs";
  kind: "failing" | "gone" | "alarm" | "draft" | "empty" | "question" | "conflict" | "accept" | "change";
  title: string;
  sub: string;
  req: string | null;
  criterion: string | null;
  question: string | null; // a question's id (cis questions)
  ask?: { code: string | null; at: string[]; choices: { id: string; label: string; effect: string; criterion?: string }[] };
}
export interface AppData {
  repo: string;
  reqs: AppReq[];
  inbox: InboxItem[];
  counts: Record<State, number>;
  flows: { total: number; covered: number };
  /** What this branch changes that a person can see (#change), and how much of it needs an answer. */
  change: { open: number; sentBack: number; unasked: number; screens: import("./screens.ts").Screens["state"]; api: import("./api.ts").Apis["state"] } | null;
  /** A project started from requirements (#67): its journeys in build order, and what to build next. */
  journeys: { open: number } | null; // clicked through, and how many wait for a person
  track: { name: string; journeys: { name: string; reqs: string[] }[]; next: { id: string; journey: string } | null; sentBack: { id: string; text: string }[];
    /** Built, something a person sees, and in no step of a journey: nobody has a picture of it. */
    unseen: { id: string; title: string; journey: string }[];
    /** The picture of the last step that shows each requirement, and the state of the journeys that show the track's. */
    pictures: Record<string, string>;
    walks: { name: string; steps: number; ran: boolean; stops: string | null; state: "open" | "right" | "sent back" }[];
    proved: number; criteria: number; ready: import("./ready.ts").LaunchReady | null } | null;
  /** cis new, before its requirements are confirmed: the description, the draft and its questions. */
  draft: { name: string; description: string; journeys: { name: string; reqs: { key: string; title: string; outcome: string; criteria: { text: string; added?: boolean }[] }[] }[] | null; questions: { id: string; text: string; req: string; choices: { label: string; criterion?: string }[]; answer?: number }[] } | null;
}

/** What the clicked-through journeys show of a project's track. */
export async function walkedOf(repo: string, db: DB, track: { name: string; reqs: string[] }[], reqs: AppReq[]): Promise<Pick<NonNullable<AppData["track"]>, "unseen" | "pictures" | "walks">> {
  const { journeysOf, shownBy } = await import("./journeys.ts");
  const { journeysView } = await import("./journeyrun.ts");
  const { loadConfig } = await import("./shots.ts");
  let by: ReturnType<typeof shownBy>;
  try {
    by = shownBy(journeysOf(loadConfig(repo)));
  } catch {
    return { unseen: [], pictures: {}, walks: [] }; // the config can't be read: the Journeys page says why
  }
  const all = journeysView(repo, db).journeys;
  const names = new Set(track.map((t) => t.name));
  for (const r of reqs) for (const s of by.get(r.id) ?? []) names.add(s.journey);
  const picture = (id: string) => (by.get(id) ?? []).map((s) => all.find((j) => j.name === s.journey)?.steps[s.n - 1]?.image).filter(Boolean).at(-1);
  const seen = (r: AppReq) => r.flows.some((f) => f.kind === "screen" || f.kind === "page") || r.criteria.some((c) => c.verify === "screen");
  return {
    unseen: reqs.filter((r) => r.of > 0 && r.proved === r.of && seen(r) && !by.has(r.id)).map((r) => ({ id: r.id, title: r.title, journey: track.find((t) => t.reqs.includes(r.id))!.name })),
    pictures: Object.fromEntries(reqs.flatMap((r) => { const p = picture(r.id); return p ? [[r.id, p]] : []; })),
    walks: all.filter((j) => names.has(j.name)).map((j) => ({ name: j.name, steps: j.steps.length, ran: j.ran, stops: j.steps.find((s) => s.stopped)?.say ?? null, state: j.state })),
  };
}

/** Entry kinds a person looks at; the rest (routes, procedures, handlers) are what they call. */
export const PAGE_KINDS = new Set(["page", "screen", "component", "layout"]);

/** Why an agreed criterion doesn't hold, for someone who doesn't read code. */
function becauseOf(c: CriterionView): string | undefined {
  const bad = c.evidence.find((e) => e.ok === false);
  if (!bad) return undefined;
  const words = inWords(bad.said);
  const said = words ? ` ${words}` : "";
  const ref = bad.old ? /^(.+?)'s version of /.exec(bad.text)?.[1] : null;
  if (!ref) return `${bad.text.replace(/\.$/, "")}.${said}`;
  const now = c.evidence.some((e) => e.kind === "test" && !e.old && e.ok);
  return `The test that proved this on ${ref} fails with this change${!now ? "" : bad.setup ? ". The test itself reads the same: what it shares with other tests was changed" : ", and the test was changed so that it passes"}.${said}`;
}

const onlyOld = (c: CriterionView): boolean => {
  const bad = c.evidence.filter((e) => e.ok === false);
  return bad.length > 0 && bad.every((e) => e.old && !e.setup) && c.evidence.some((e) => e.kind === "test" && !e.old && e.ok);
};

const lower = (s: string) => s.replace(/\.$/, "").replace(/^./, (x) => x.toLowerCase());

function criterionOf(r: ReqView, c: CriterionView, shots: Shot[]): AppCriterion {
  const proof: Proof[] = [];
  for (const e of c.evidence) {
    if (e.kind === "test") {
      const m = /^(.+?)( passed| failed| skipped| \(no result yet\))(.*)$/.exec(e.text);
      proof.push({ kind: "test", name: m ? m[1] : e.text, ok: e.ok, at: e.at, note: m ? (m[2] + m[3]).trim() : undefined });
      // the screenshots this UI test took of the requirement's screens (XCUITest attachments), beside its result
      const testName = (m ? m[1] : e.text).split("::").pop()!.replace(/\(\)$/, "");
      for (const sh of shots) for (const g of sh.gallery ?? []) {
        if (g.test && testName.endsWith(g.test.replace("/", ".").replace(/\(\)$/, ""))) proof.push({ kind: "screen", image: g.image, url: g.name, title: `Taken by ${g.test}`, ok: e.ok ?? true });
      }
    } else if (e.kind === "model") proof.push({ kind: "model", text: e.text, ok: e.ok, at: e.at });
    else if (e.kind === "metric" || e.kind === "alert") proof.push({ kind: e.kind, text: e.text, ok: e.ok, at: e.at });
  }
  // what the running app showed or answered, beside the criteria that are about it
  if (c.verify === "screen" || c.verify === "api") {
    for (const s of shots) {
      // a UI test's screenshot: its name and the test that took it, not where the bundle was
      if (s.kind === "screen" && s.source === "tests" && s.gallery?.length) proof.push({ kind: "screen", image: s.gallery[0].image, url: s.gallery[0].name, title: s.gallery[0].test ? `Taken by ${s.gallery[0].test}` : undefined, ok: s.ok });
      else if (s.kind === "screen" && s.image) proof.push({ kind: "screen", image: s.image, url: s.url, title: s.title, ok: s.ok });
      if (s.kind === "api") proof.push({ kind: "response", url: s.url, status: s.status, body: s.body, ok: s.ok });
    }
  }
  const ran = c.evidence.filter((e) => e.kind !== "model" && e.ok !== null);
  const { modelOnly } = c;
  const blocked = c.evidence.find((e) => e.blocks);
  const stale = c.evidence.some((e) => e.kind === "test" && e.ok === null && / before .+ changed: run the tests again$/.test(e.text));
  const reworded = c.evidence.some((e) => e.kind === "test" && e.ok === null && /before the criterion was reworded/.test(e.text));
  let state: State;
  let why: string;
  if (c.state === "failing") {
    state = "broken";
    const bad = c.evidence.find((e) => e.ok === false);
    why = bad ? (bad.kind === "test" ? (/^\S.*'s version of .* failed, and /.test(bad.text) ? bad.text : `${bad.text.split(" ")[0]} failed`) : bad.text) : "a check fails";
  } else if (c.state === "verified") {
    state = "done";
    why = `proved by ${ran.filter((e) => e.ok).map((e) => (e.kind === "test" ? "a test" : e.kind === "capture" ? "the running app" : e.kind)).filter((x, i, a) => a.indexOf(x) === i).join(" and ") || "a check"}`;
  } else {
    state = "progress";
    why = r.gone.length ? `${r.gone.join(", ")} is gone` : blocked ? blocked.text : modelOnly ? "a model's reading says it holds; nothing codeistory ran proves it yet" : stale ? "re-checking: the code changed since the test last ran" : reworded ? "reworded: its test hasn't run since" : c.verify === "test" ? "no test proves it yet" : c.verify === "screen" && shots.some((x) => x.source === "tests") ? "UI-test screenshots to judge: a model's reading (/codeistory:reqs) or yours" : c.verify === "screen" || c.verify === "api" ? "nothing captured from the running app yet" : "not checked yet";
  }
  const because = state === "broken" ? becauseOf(c) : undefined;
  return { id: c.id, text: c.text, verify: c.verify, state, why, ...(because ? { because } : {}), ...(state === "broken" && onlyOld(c) ? { retested: true } : {}), proof };
}

function reqOf(r: ReqView, shots: Shot[], sentBack: string | null = null): AppReq {
  const mine = shots.filter((s) => r.flowsFound.some((f) => f.app === s.app && f.label === s.label && f.path === s.path));
  const criteria = r.criteria.map((c) => criterionOf(r, c, mine));
  const proved = criteria.filter((c) => c.state === "done").length;
  const unseen = r.criteria.filter((c) => c.state === "unverified" && c.evidence.some((e) => e.look));
  const firing = r.alarms.filter((a) => a.state === "firing");
  const failing = criteria.filter((c) => c.state === "broken");
  let state: State;
  let why: string;
  if (r.gone.length) {
    state = "broken";
    why = `${r.gone.join(", ")} is gone: removed or renamed since this was agreed`;
  } else if (failing.length || firing.length) {
    state = "broken";
    why = [failing.length ? `${failing.map((c) => c.id).join(", ")} ${failing.length === 1 ? "fails" : "fail"}` : "", firing.length ? `${firing.map((a) => a.name).join(", ")} firing` : ""].filter(Boolean).join("; ");
  } else if (!criteria.length) {
    state = "needs";
    why = "no acceptance criteria yet";
  } else if (r.status === "inferred" || r.status === "proposed") {
    state = "needs";
    why = r.status === "inferred" ? "drafted from the code: confirm, change or reject it" : r.source ? `from ${r.source.split(" ")[1]}: confirm it's what you want` : "proposed: confirm it";
  } else if (!r.flowsFound.length && proved === 0 && !unseen.length) {
    state = "progress";
    why = r.flowsMissing.length ? `not built yet: ${r.flowsMissing.join(", ")}` : "not built yet";
  } else if (r.status === "changed" && sentBack) {
    state = "progress";
    why = `sent back: ${sentBack}`;
  } else if (r.status === "changed" && proved === criteria.length) {
    // built, and every criterion proved: the person who asked for it accepts it (#69)
    state = "needs";
    why = "built and proved: accept the change";
  } else if (r.status === "changed") {
    state = "progress";
    why = r.unagreed.length ? "reworded, and not agreed yet: the code must follow first" : "its words changed: the code must follow, then someone agrees";
  } else if (proved === criteria.length) {
    state = "done";
    why = `all ${criteria.length} criteria proved`;
  } else {
    state = "progress";
    why = r.drift ? "re-checking: its code changed since it was agreed" : unseen.length && proved + unseen.length === criteria.length ? `built; ${unseen.map((c) => c.id).join(", ")} still ${unseen.length === 1 ? "needs its picture" : "need their pictures"} checked` : `${proved} of ${criteria.length} proved`;
  }
  const screenOf = (f: ReqView["flowsFound"][number]) => mine.find((s) => s.kind === "screen" && s.image && s.label === f.label && s.path === f.path)?.image ?? null;
  return {
    id: r.id,
    title: r.title,
    outcome: r.outcome,
    app: r.app,
    status: r.status,
    state,
    why,
    proved,
    of: criteria.length,
    agreedBy: r.agreedBy,
    checked: r.criteria.some((c) => c.evidence.some((e) => e.ok !== null || (e.kind === "test" && / (passed|failed|skipped)\b/.test(e.text)))),
    rechecking: r.drift && !failing.length,
    ticket: r.source ? { source: r.source, url: r.url ?? null, status: r.trackerStatus ?? null, epic: r.epic ?? null } : null,
    flows: r.flowsFound
      .map((f) => ({ name: f.name, kind: f.kind, path: f.path, line: f.line, screen: screenOf(f), bad: r.criteria.some((c) => c.state === "failing" && (c.at.some((a) => a.split(":")[0] === f.path) || (!c.at.length && r.flowsFound.length === 1))) }))
      .sort((a, b) => Number(!PAGE_KINDS.has(a.kind)) - Number(!PAGE_KINDS.has(b.kind))),
    flowsMissing: r.flowsMissing,
    edited: false,
    hash: r.hashNow,
    isNow: r.isNow,
    gone: r.gone,
    unagreed: r.unagreed,
    editedTests: r.criteria.flatMap((c) => c.evidence.filter((e) => e.old).map((e) => `${c.id}: ${e.text}`)),
    criteria,
    alarms: r.alarms,
    metric: r.metric ?? null,
    leftOpen: r.leftOpen ?? [],
    file: r.path,
    asks: [],
    answers: [],
  };
}

/** Whether a requirement's words are part of this change: edited here, or waiting for a person. Drafts have their own place. */
export const inChange = (r: AppReq) => r.status !== "inferred" && (r.status === "changed" || r.status === "proposed" || r.unagreed.length > 0 || r.edited);
export const agreedNow = (r: AppReq) => r.status === "confirmed" && !r.unagreed.length;

export const appData = (repo: string, db: DB, opts: { app?: string } = {}): Promise<AppData> => gitlog.oneLook(() => dataOf(repo, db, opts));
async function dataOf(repo: string, db: DB, opts: { app?: string }): Promise<AppData> {
  const cov = coverage(repo, db, opts);
  const shots = loadShots(repo);
  const { loadSent, standing } = await import("./accept.ts");
  const sent = loadSent(repo);
  const reqs = cov.reqs.filter((r) => r.status !== "rejected").map((r) => reqOf(r, shots, standing(sent[r.id], r.isNow)?.note));
  const inbox: InboxItem[] = [];
  const re = (await import("./watch.ts")).lastRecheck(repo);
  // broken first: what used to hold and doesn't
  for (const r of reqs.filter((x) => x.state === "broken")) {
    for (const c of r.criteria.filter((x) => x.state === "broken")) {
      // caught by a re-check on save: say which edit
      const caught = re?.changes.find((x) => x.req === r.id && x.criterion === c.id && x.to === "broken");
      const after = caught ? `caught after your edit to ${re!.files.length === 1 ? re!.files[0] : `${re!.files.length} files`} · ` : "";
      inbox.push({ group: "broken", kind: "failing", title: `${r.title}: ${lower(c.text)} no longer holds`, sub: `${after}${r.id} · ${c.id} · ${c.why}`, req: r.id, criterion: c.id, question: null });
    }
    for (const f of r.gone) inbox.push({ group: "broken", kind: "gone", title: `${f} is gone`, sub: `${r.id} ${r.title} · agreed, and removed or renamed since. If that's right, change the requirement and agree to it again`, req: r.id, criterion: null, question: null });
    for (const a of r.alarms.filter((x) => x.state === "firing")) inbox.push({ group: "broken", kind: "alarm", title: `${a.name} is firing`, sub: `${r.id} ${r.title} · ${a.tool}`, req: r.id, criterion: null, question: null });
  }
  // then what only a person can decide: first, what this branch does to the screens
  const { screensOf, coversOf } = await import("./screens.ts");
  const { covers, edited } = coversOf(repo, reqs);
  const sc = screensOf(repo, covers);
  const { apisOf } = await import("./api.ts");
  const api = apisOf(repo, covers);
  const openApi = api.items.filter((x) => x.state === "open");
  const openScreens = sc.state === "ready" ? sc.items.filter((x) => x.state === "open") : [];
  for (const r of reqs) r.edited = edited.has(r.id);
  const words = reqs.filter(inChange);
  const back = words.filter((r) => !agreedNow(r) && r.why.startsWith("sent back: ")); // answered: it's the agent's turn
  const unanswered = words.filter((r) => !agreedNow(r) && !back.includes(r));
  const change = sc.items.length || sc.same.length || openApi.length || words.length || sc.touched ? { open: openScreens.length + openApi.length + unanswered.length, sentBack: [...sc.items, ...api.items].filter((x) => x.state === "sent back").length + back.length, unasked: [...openScreens, ...openApi].filter((x) => !x.asked.length).length, screens: sc.state, api: api.state } : null;
  const asking = unanswered.filter((r) => r.state === "progress"); // the rest have an item of their own below
  const what = [asking.length && `what ${asking.length === 1 ? `${asking[0].id} says` : `${asking.length} requirements say`}`, openScreens.length && `${openScreens.length} screen${openScreens.length === 1 ? "" : "s"}`, openApi.length && `${openApi.length} API endpoint${openApi.length === 1 ? "" : "s"}`].filter(Boolean).join(", ").replace(/, ([^,]*)$/, " and $1");
  if (what) inbox.push({ group: "needs", kind: "change", title: `This branch changes ${what}`, sub: `${change!.unasked ? `${change!.unasked} nobody asked for` : !openScreens.length && !openApi.length ? "read the words before and after" : "all for requirements you know"} · agree or send each back`, req: null, criterion: null, question: null });
  else if (sc.state === "stale" && sc.items.length) inbox.push({ group: "needs", kind: "change", title: "See what this branch does to the screens now", sub: `The pictures are old. ${sc.why}`, req: null, criterion: null, question: null });
  for (const r of reqs.filter((x) => x.state === "needs")) {
    if (r.status === "changed") {
      inbox.push({ group: "needs", kind: "accept", title: `Accept the change to ${r.id}: ${r.title}`, sub: `built and proved · ${r.proved} of ${r.of} criteria`, req: r.id, criterion: null, question: null });
      continue;
    }
    inbox.push(
      r.of
        ? { group: "needs", kind: "draft", title: `Confirm ${r.id} ${r.title}`, sub: `${r.why} · ${r.of} criteria · ${r.proved} already proved`, req: r.id, criterion: null, question: null }
        : { group: "needs", kind: "empty", title: `${r.id} ${r.title} has no acceptance criteria`, sub: r.ticket ? `from ${r.ticket.source.split(" ")[1]}: add them here or in the ticket` : "say what it must do", req: r.id, criterion: null, question: null },
    );
  }
  try {
    const { questions } = await import("./questions.ts");
    const { loadDecisions } = await import("./questions.ts");
    const qs = questions(repo, db, opts);
    for (const r of reqs) r.asks = qs.filter((q) => q.req === r.id || q.criterion?.startsWith(r.id + "/")).map((q) => ({ id: q.id, title: q.title }));
    for (const d of Object.values(loadDecisions(repo))) {
      const id = d.criterion?.split("/")[0];
      for (const r of reqs.filter((x) => (id ? x.id === id : x.flows.some((f) => d.flows.includes(f.name)))))
        r.answers.push({ question: d.question, choice: d.choice, criterion: d.criterion ?? null, at: d.at });
    }
    for (const q of qs) inbox.push({ group: "needs", kind: "question", title: q.title, sub: q.detail, req: q.req, criterion: q.criterion ?? null, question: q.id, ask: { code: q.code, at: q.at, choices: q.choices.map((c) => ({ id: c.id, label: c.label, effect: c.effect, criterion: c.criterion })) } });
  } catch {}
  try {
    const { lastSync } = await import("./trackers.ts");
    for (const res of lastSync(repo)?.results ?? []) for (const c of res.conflicts ?? []) inbox.push({ group: "needs", kind: "conflict", title: `${c} changed here and in ${res.source}`, sub: "neither was overwritten: make one side match the other, then sync", req: c.split(" ")[0], criterion: null, question: null });
  } catch {}
  const counts: Record<State, number> = { needs: 0, progress: 0, done: 0, broken: 0 };
  for (const r of reqs) counts[r.state]++;
  const N = await import("./newproject.ts");
  const j = N.loadJourneys(repo);
  // built and proved, and waiting for a person: there's nothing left to build
  const states = new Map(reqs.map((r) => [r.id, r.state === "needs" && r.of > 0 && r.proved === r.of ? "done" : (r.state as string)]));
  const inTrack = reqs.filter((r) => j?.journeys.some((x) => x.reqs.includes(r.id)));
  let ready = null;
  if (j) {
    try {
      ready = (await import("./ready.ts")).launchReady(repo, db, inTrack);
    } catch {}
  }
  let sentBack: { id: string; text: string }[] = [];
  try {
    if (j) sentBack = (await import("./questions.ts")).todos(repo, db).filter((t) => !t.done).map((t) => ({ id: t.id, text: t.text }));
  } catch {}
  const walked = { unseen: [], pictures: {}, walks: [], ...(j ? await walkedOf(repo, db, j.journeys, inTrack) : {}) };
  const track = j ? { name: j.name, journeys: j.journeys, next: N.nextToBuild(j, states, reqs.filter((r) => r.edited).map((r) => r.id)), sentBack, ...walked, proved: inTrack.reduce((n, r) => n + r.proved, 0), criteria: inTrack.reduce((n, r) => n + r.of, 0), ready } : null;
  const np = N.loadNew(repo);
  const draft = np && !np.confirmed ? { name: np.name, description: np.description, journeys: np.draft ? N.applied(np) : null, questions: np.draft?.questions ?? [] } : null;
  return { repo: repo.split("/").pop() ?? repo, reqs, inbox, counts, flows: { total: cov.totals.flows, covered: cov.totals.covered }, change, track, draft, journeys: (await import("./journeyrun.ts")).journeysCount(repo, db) };
}
