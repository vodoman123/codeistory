/**
 * What a branch changes that a person would care about, on one page: the words of its requirements, the screens it
 * alters and what its API answers, each with who asked for it, to agree to or send back. What nobody asked for comes first.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as gitlog from "./gitlog.ts";
import { acceptView, baseOf, type AcceptView, readDecided } from "./accept.ts";
import {flowsOfRepo, lastResults, loadReqs, twiceNumbered} from "./reqs.ts";
import { agreedNow, appData, inChange, type AppData } from "./app.ts";
import { apisOf, type ApiItem, type Apis, inWords } from "./api.ts";
import { beforeAfter, ONLY_DATA, saysNow } from "./beforeafter.ts";
import { changeRange } from "./card.ts";
import { todos, type Todo } from "./questions.ts";
import { meetings, type Meeting } from "./meet.ts";
import { grouped, type Grouped } from "./asks.ts";
import { settledByTests, sharedCode, sharedSays, notTried, type Shared } from "./shared.ts";
import { answeredSince, who } from "./agreed.ts";
import { codeOf, SETUP_WHY, type CodeOf } from "./code.ts";
import { setupLine, setupOf, type Setup } from "./basetests.ts";
import { settle } from "./reviewed.ts";
import { bodyOf } from "./testbody.ts";
import { coversOf, screensOf, type ScreenItem, type Screens, namesOfScreens } from "./screens.ts";
import type { DB } from "./store.ts";
import { branchTickets } from "./tickets.ts";
import { elsewhere, elsewhereLine, type Elsewhere } from "./elsewhere.ts";
import { storedChanges, type StoredChange } from "./stored.ts";
import { changedValues, valueLine, type ChangedValue } from "./values.ts";

export interface ChangeView {
  base: { ref: string; branch: string | null };
  open: number; // what still needs an answer
  openBefore: number; // of those, requirements this branch doesn't reword: their words are as they were
  openOlder: number; // and requirements whose new part is agreed, with older rules nobody agreed to
  as: string; // the name answers are saved under
  sentBack: number; // answered "not this", and not put right yet
  /** The tickets this branch names, or its changed requirements came from. null: this repo doesn't use any. */
  tickets: { key: string; title: string | null; url: string | null; reqs: string[] }[] | null;
  words: (AcceptView & { agreed: boolean; twice: string[]; elsewhere: (Elsewhere & { line: string })[] })[]; // elsewhere: other branches that change it too
  built: { id: string; title: string; proved: number; of: number; checked: boolean }[]; // agreed before, and built here: something below is theirs
  broken: { req: string; title: string; why: string; because: string[]; ids: string[]; fresh: boolean; retested: boolean; tests: TestEdit[]; unagreed: string | null }[]; // retested: only the main branch's version of a test changed here fails
  // unagreed: those whose words now nobody agreed to; what was agreed and doesn't hold now
  screens: Screens;
  api: Apis;
  values: (ChangedValue & { used: string })[]; // numbers and switches that changed in the code: whose words didn't change first
  stored: StoredChange[]; // tables made, altered or dropped
  shared: (Omit<Shared, "sides"> & { sides: { id: string; name: string }[]; line: string; tried: boolean; missed: string[] })[]; // two features that changed how the same function works
  meet: (Omit<Meeting, "reqs"> & { reqs: { id: string; title: string }[] })[]; // new endpoints of two requirements that nobody has tried one after the other
  setup: (Setup & { line: string }) | null; // tests nobody changed that pass only with a setup this branch changed
  leftOpen: { req: string; title: string; text: string; says: string; first: boolean }[]; // what the builder noticed and didn't decide; first: to settle before it goes out
  by: Grouped | null; // what was asked for, when it's more than one thing
  tried: { name: string; status: string | null }[]; // tests written once the features were put together
  notCommitted: string[]; // test files with changes nobody committed: what they try together isn't counted
  apiLine: string;
  decided: { req: string; title: string; question: string; answer: string | null; by: string; at: string; rules: string[]; says: string[]; todo: Todo | null }[]; // what a person said to what was left open: here, or still to build
  todos: Todo[]; // what was sent back and isn't done, and its tickets
  settle: Settle[]; // what has to be settled before it goes out
  code: CodeOf; // the changed code, by whose rules it's behind
  back: Back[]; // answered before, and different since: to look at first
}
/** Something a person answered on this branch that came back changed, so it's theirs to look at again. */
export interface Back {
  kind: "screen" | "api" | "words";
  at: string; // a screen's or an endpoint's subject, or a requirement's id
  name: string;
  why: string;
  asked: string[]; // what they had asked for, in their words
  picture: string | null; // how it looked when they answered, on the machine they answered on
}
/** Something to settle before it goes out, and the part of the page it's in. */
export interface Settle {
  what: string;
  at: "broken" | "retested" | "fresh" | "meet" | "decided" | "first" | "stored" | "todo" | "journeys" | `R-${string}`; // a part of the page, or a requirement on it
  who: "you" | "builder"; // a person's to answer, or work that isn't finished
}

/** Only what's known to be wrong, unfinished or marked by its builder: that nobody has agreed yet isn't one of them. */
export function toSettle(v: Pick<ChangeView, "broken" | "tried" | "decided" | "sentBack" | "leftOpen" | "stored"> & { todos?: Todo[]; screens?: Pick<Screens, "journeys" | "state">; unseen?: { id: string; title: string }[] }): Settle[] {
  // old pictures say nothing about the code as it is
  const stops = v.screens?.state === "ready" ? v.screens.journeys.filter((j) => j.stops?.now) : [];
  const n = (k: number, one: string, more: string) => (k === 1 ? one : more.replace("#", String(k)));
  // which one, when there's one: a count can't be weighed
  const quoted = (some: (string | null | undefined)[]) => (some.length === 1 && some[0] ? `: “${some[0].length > 160 ? `${some[0].slice(0, 160).replace(/\s+\S*$/, "")}…` : some[0]}”` : "");
  const rules = (some: ChangeView["broken"]) => some.reduce((a, b) => a + Math.max(b.ids.length, 1), 0);
  const kinds: [Settle["who"], number, string, string, Settle["at"]][] = [
    ["you", rules(v.broken.filter((b) => b.retested)), "An agreed rule passes only because the test for it was changed: is it still kept?", "# agreed rules pass only because the tests for them were changed: are they still kept?", "retested"],
    ["you", v.leftOpen.filter((x) => x.first).length, "A question to decide: whoever built it says it would hurt people who already use it", "# questions to decide: whoever built it says these would hurt people who already use it", "first"],
    ["you", v.stored.some((x) => x.existing) ? 1 : 0, "It changes data that's already stored: was it tried on a copy of the real data?", "", "stored"],
    ["builder", stops.length, `A journey people could finish before can't be finished now${quoted(stops.map((j) => j.name))}`, "# journeys people could finish before can't be finished now", "journeys"],
    ["builder", rules(v.broken.filter((b) => !b.fresh && !b.retested)), "A rule agreed before doesn't hold now", "# rules agreed before don't hold now", "broken"],
    ["builder", rules(v.broken.filter((b) => b.fresh && !b.retested)), "A new rule doesn't work yet", "# new rules don't work yet", "fresh"],
    ["builder", v.tried.filter((t) => t.status === "fail").length, "A test that tries the features together fails", "# tests that try the features together fail", "meet"],
    ["builder", v.decided.filter((x) => x.todo && !x.todo.done).length, `Something you decided isn't built yet${quoted(v.decided.filter((x) => x.todo && !x.todo.done).map((x) => x.answer))}`, "# things you decided aren't built yet", "decided"],
    ["builder", v.sentBack, `Something you sent back isn't put right yet${quoted((v.todos ?? []).filter((t) => !t.done).map((t) => t.text))}`, "# things you sent back aren't put right yet", "todo"],
    ["builder", (v.unseen ?? []).length, `Something new is in no journey, so there's no picture of anybody using it${(v.unseen ?? []).map((x) => `: ${x.id} ${x.title}`).join("")}`, `# new things are in no journey, so there's no picture of anybody using them: ${(v.unseen ?? []).map((x) => `${x.id} ${x.title}`).join(", ")}`, (v.unseen?.[0]?.id ?? "R-") as Settle["at"]],
  ];
  return kinds.filter(([, k]) => k > 0).map(([who, k, one, more, at]) => ({ what: n(k, one, more), at, who }));
}

/** Which tickets asked for this branch: named in its branch name or commits (a closing word for `#7`), or behind a requirement it changes. Never guessed. */
async function askedIn(repo: string, db: DB, d: AppData): Promise<ChangeView["tickets"]> {
  const changed = new Set(d.reqs.filter(inChange).map((r) => r.id));
  const linked = d.reqs.filter((r) => r.ticket).map((r) => ({ id: r.id, key: r.ticket!.source.replace(/^\S+ /, ""), url: r.ticket!.url, title: r.title }));
  const out: NonNullable<ChangeView["tickets"]> = [];
  for (const t of await branchTickets(repo, db, baseOf(repo).sha, true)) {
    const own = linked.filter((l) => l.key === t.key);
    out.push({ key: t.key, title: t.title ?? own[0]?.title ?? null, url: t.url ?? own[0]?.url ?? null, reqs: own.map((l) => l.id) });
  }
  for (const l of linked) if (changed.has(l.id) && !out.some((t) => t.key === l.key)) out.push({ key: l.key, title: l.title, url: l.url, reqs: [l.id] });
  if (out.length || linked.length || db.prepare("SELECT 1 FROM change_tickets WHERE how != 'pr' LIMIT 1").get()) return out;
  return null;
}
/** That, in a line. */
export function ticketsLine(v: Pick<ChangeView, "tickets">): string {
  if (!v.tickets) return "";
  return v.tickets.length ? `Asked for in ${v.tickets.map((t) => `${t.key}${t.title ? ` ${t.title}` : ""}`).join(", ")}` : "No ticket is named in this branch or its commits";
}

/** A rule can stop holding while its latest words still wait for someone: both are so, and saying one alone contradicts the other. */
const unagreedSays = (ids: string[]) => (ids.length ? `Nobody has agreed to ${ids.join(", ")} as ${ids.length === 1 ? "it's" : "they're"} worded now: earlier words were agreed.` : null);

/** How a builder marks an open question that would hurt on the day the change goes out. */
const BEFORE = /^\W{0,2}before (?:it|this) goes out\W{0,2}\s*[:.]\W{0,2}\s*/i;
const newSays = (ids: string[]) => (ids.length ? `${ids.join(", ")} ${ids.length === 1 ? "is" : "are"} new here, so nobody has agreed to ${ids.length === 1 ? "it" : "them"} yet.` : null);

/** The tests written since the features were put together, and how each came out when it last ran. */
function triedTogether(repo: string, shared: Shared[]): ChangeView["tried"] {
  const names = [...new Map(shared.flatMap((x) => x.tests).map((t) => [t.name, t])).values()];
  if (!names.length) return [];
  const ran = lastResults(repo)?.results ?? [];
  return names.map((t) => ({ name: t.name.replace(/^(?:R-\d+(?:\/A\d+)?[\s:,]*)+/, ""), status: ran.find((r) => r.name === t.name || r.name.endsWith(` ${t.name}`))?.status ?? null }));
}

/** Which commit a test came with says whether it was written once the features were together, so one that's in no commit can't be counted. */
function testsNotCommitted(repo: string, db: DB): string[] {
  const at = (p: string) => (db.prepare("SELECT 1 FROM files WHERE path = ? AND is_test = 1").get(p) ? [p] : []);
  return gitlog.git(repo, ["-c", "core.quotePath=false", "status", "--porcelain", "--no-renames", "--untracked-files=all"], false).split("\n").filter((l) => l.length > 3 && l[1] !== "D" && l[0] !== "D").flatMap((l) => at(l.slice(3))).sort();
}
const notCommittedSays = (some: string[]) => `${some.join(", ")} ${some.length === 1 ? "has changes that aren't" : "have changes that aren't"} committed: what ${some.length === 1 ? "it tries" : "they try"} together is counted once ${some.length === 1 ? "it is" : "they are"}.`;

/** What an edited test said on the main branch, and says now: only the lines that differ. */
export interface TestEdit {
  name: string;
  says: string;
  was: string[];
  now: string[];
}
/** That, for someone who doesn't read code: how many checks went and came. Only what a line that checks something looks like. */
export function editSays(t: TestEdit): string {
  const checks = (ls: string[]) => ls.filter((l) => /\b(assert\w*|expect|XCTAssert\w*|should|verify)\b\s*[.(\s]/.test(l)).length;
  const [gone, come] = [checks(t.was), checks(t.now)];
  const n = (k: number) => `${k} check${k === 1 ? "" : "s"}`;
  const what = gone && come ? `${n(gone)} taken out, ${n(come)} put in` : gone ? `${n(gone)} taken out, none put in` : come ? `${n(come)} put in, none taken out` : "no check was taken out or put in, but how it gets there changed";
  return `The test “${t.name.replace(/^R-\d+\/A\d+\s+/, "")}” was changed: ${what}.`;
}
function testEdits(repo: string, base: string, r: AppData["reqs"][number]): TestEdit[] {
  const out = new Map<string, TestEdit>();
  for (const c of r.criteria) if (c.state === "broken" && c.retested) for (const p of c.proof) {
    const [, path, line] = (p.kind === "test" && p.ok && /^(.+):(\d+)$/.exec(p.at ?? "")) || [];
    if (p.kind !== "test" || !path || out.has(p.name) || !existsSync(join(repo, path))) continue;
    const [then, here] = [gitlog.showFile(repo, base, path) ?? "", readFileSync(join(repo, path), "utf8")];
    const start = then.split("\n").findIndex((l) => l.includes(p.name));
    const [old, now] = [start < 0 ? null : bodyOf(then, start + 1, path), bodyOf(here, Number(line), path)].map((b) => (b ?? "").split("\n").map((l) => l.trim()).filter(Boolean));
    if (!old.length || !now.length) continue;
    const edit = { name: p.name, was: old.filter((l) => !now.includes(l)), now: now.filter((l) => !old.includes(l)) };
    out.set(p.name, { ...edit, says: editSays({ ...edit, says: "" }) });
  }
  return [...out.values()].filter((t) => t.was.length + t.now.length);
}

/** An ask made of nothing but what a person decided since: every rule it adds is one an answer names. */
function withDecided(by: Grouped | null, words: ChangeView["words"], decided: ChangeView["decided"]): Grouped | null {
  if (!by) return null;
  const named = new Set(decided.flatMap((d) => d.rules.map((k) => (k.includes("/") ? k : `${d.req}/${k}`))));
  return { ...by, asks: by.asks.map((a) => {
    const added = [...a.rules].filter((k) => { const [id, c] = k.split("/"); return words.find((w) => w.req.id === id)?.changed.some((x) => x.id === c && x.kind === "added"); });
    return { ...a, decided: added.length > 0 && added.every((k) => named.has(k)) };
  }) };
}
const RETESTED = "Agreed, and its test was changed: does the new test still check it?";
export const changeView = (repo: string, db: DB, data?: AppData): Promise<ChangeView> => gitlog.oneLook(() => viewOf(repo, db, data));
async function viewOf(repo: string, db: DB, data?: AppData): Promise<ChangeView> {
  const d = data ?? (await appData(repo, db));
  const { ref, branch, sha } = baseOf(repo);
  const words: ChangeView["words"] = [];
  const twice = twiceNumbered(loadReqs(repo));
  const also = elsewhere(repo, sha, new Set(d.reqs.filter(inChange).map((r) => r.id)));
  for (const r of d.reqs.filter(inChange)) words.push({ ...(await acceptView(repo, db, r.id, d)), agreed: agreedNow(r), twice: [...twice].filter(([k]) => k === r.id || k.startsWith(`${r.id}/`)).map(([, t]) => t), elsewhere: also.filter((x) => x.req === r.id).map((x) => ({ ...x, line: elsewhereLine(x) })) });
  const { covers } = coversOf(repo, d.reqs);
  const api = apisOf(repo, covers);
  const screens = screensOf(repo, covers);
  const theirs = new Set([...screens.items, ...api.items].map((i) => i.asked[0]).filter((id) => id && !words.some((w) => w.req.id === id)));
  /** Of the rules that fail: whether all of them were written here, and which reworded ones nobody has agreed to. */
  const newness = (r: AppData["reqs"][number]) => {
    const added = new Set(words.find((w) => w.req.id === r.id)?.changed.filter((c) => c.kind === "added").map((c) => c.id));
    const bad = r.criteria.filter((c) => c.state === "broken").map((c) => c.id);
    return { retested: bad.length > 0 && !r.gone.length && r.criteria.every((c) => c.state !== "broken" || c.retested), fresh: bad.length > 0 && !r.gone.length && bad.every((id) => added.has(id)), unagreed: [unagreedSays(bad.filter((id) => r.unagreed.includes(id) && !added.has(id))), newSays(bad.filter((id) => added.has(id)))].filter(Boolean).join(" ") || null };
  };
  const shared = sharedCode(repo, db, sha);
  const work = todos(repo, db);
  const decided = loadReqs(repo).filter((r) => r.decided?.length && r.status !== "rejected").flatMap((r) => {
    const before = gitlog.showFile(repo, sha, r.path) ?? "";
    return r.decided!.flatMap((line) => {
      const x = readDecided(line);
      const todo = (x?.answer && work.find((t) => t.req === r.id && t.decided?.question === x.question)) || null;
      return x && (!before.includes(`- ${line}`) || (todo && !todo.done)) ? [{ req: r.id, title: r.title, ...x, says: x.rules.flatMap((k) => { const [rid, cid] = k.includes("/") ? k.split("/") : [r.id, k]; return d.reqs.find((q) => q.id === rid)?.criteria.find((c) => c.id === cid)?.text ?? []; }), todo }] : [];
    });
  });
  const view = {
    notCommitted: shared.length ? testsNotCommitted(repo, db) : [],
    base: { ref, branch },
    open: d.change?.open ?? 0,
    openBefore: words.filter((w) => !w.agreed && !w.sentBack && !w.changed.length && !w.removed.length && !w.about.length).length,
    openOlder: words.filter((w) => !w.agreed && !w.sentBack && w.newAgreed).length,
    as: who(repo),
    sentBack: d.change?.sentBack ?? 0,
    tickets: await askedIn(repo, db, d),
    words,
    broken: d.reqs.filter((r) => r.state === "broken").map((r) => ({ req: r.id, title: r.title, why: [...r.criteria.filter((c) => c.state === "broken").map((c) => `${c.id} ${c.text}`), ...r.gone.map((g) => `${g} is gone`)].map((x) => x.replace(/\.$/, "")).join(". ") || r.why, because: r.criteria.filter((c) => c.state === "broken").flatMap((c) => c.because ?? []), ids: r.criteria.filter((c) => c.state === "broken").map((c) => c.id), tests: testEdits(repo, sha, r), ...newness(r) })),
    built: d.reqs.filter((r) => theirs.has(r.id)).map((r) => ({ id: r.id, title: r.title, proved: r.proved, of: r.of, checked: r.checked })),
    screens,
    api: { ...api, items: inWords(api.items, namesOfScreens(repo)) },
    values: changedValues(repo, db, sha, loadReqs(repo).filter((r) => r.status !== "rejected").map((r) => ({ ...r, changed: covers.some((c) => c.id === r.id && c.changed) }))).sort((a, b) => Number(a.reqs.some((r) => r.changed)) - Number(b.reqs.some((r) => r.changed))).map((x) => ({ ...x, used: x.reqs.length ? usedBy(x) : "" })),
    stored: storedChanges(repo, sha),
    // of one whose words were agreed before it was built, what was written down while building it
    leftOpen: d.reqs.filter((r) => inChange(r) || (r.leftOpen.length > 0 && r.status !== "inferred")).flatMap((r) => { const was = inChange(r) ? "" : (gitlog.showFile(repo, sha, r.file) ?? ""); return r.leftOpen.filter((t) => !was.includes(`- ${t}`)).map((text) => ({ r, text })); }).map(({ r, text }) => ({ req: r.id, title: r.title, text, says: text.replace(BEFORE, "").replace(/^./, (c) => c.toUpperCase()), first: BEFORE.test(text) })).sort((a, b) => Number(b.first) - Number(a.first)),
    setup: ((s) => s && { ...s, line: setupLine(s, ref) })(setupOf(repo, db, baseOf(repo))),
    shared: shared.map((x) => ({ ...x, sides: x.sides.map((s, i) => ({ id: s[0].id, name: `${x.names[i]} (${s.map((r) => r.id).join(", ")})` })), line: sharedSays(x), tried: settledByTests(x), missed: notTried(x) })),
    meet: meetings(repo, db, api.items.filter((i) => i.verdict === "new").map((i) => ({ endpoint: i.endpoint, reqs: d.reqs.filter((r) => i.names.some((n) => r.flows.some((f) => f.name === n))).map((r) => r.id) }))).map((m) => ({ ...m, reqs: m.reqs.map((id) => ({ id, title: d.reqs.find((r) => r.id === id)?.title ?? "" })) })),
    by: withDecided(grouped(repo, sha, d.reqs.filter(inChange), screens.items), words, decided),
    tried: triedTogether(repo, shared),
    apiLine: apiLine(api),
    decided,
    todos: work.filter((t) => !t.decided).filter((t) => !t.done || (t.about && ![...screens.items, ...api.items].some((i) => i.subject === t.about!.subject))),
  };
  return { ...view, settle: toSettle({ ...view, unseen: d.track?.unseen.filter((u) => words.some((w) => w.req.id === u.id) || theirs.has(u.id)) }), back: comeBack(repo, sha, view), code: codeBehind(repo, db, sha, d.reqs, view) };
}

/** The changed code behind each requirement on the page, and what none of them is about. */
function codeBehind(repo: string, db: DB, sha: string, reqs: AppData["reqs"], v: Pick<ChangeView, "words" | "built" | "screens">): CodeOf {
  const shown = new Set([...v.words.map((w) => w.req.id), ...v.built.map((b) => b.id)]);
  const texts = new Map<string, string>();
  const proving = (r: AppData["reqs"][number]) => r.criteria.flatMap((c) => c.proof).flatMap((p) => {
    const [, path, line] = (p.kind === "test" && /^(.+):(\d+)$/.exec(p.at ?? "")) || [];
    if (!path || !existsSync(join(repo, path))) return [];
    if (!texts.has(path)) texts.set(path, readFileSync(join(repo, path), "utf8"));
    const start = Number(line);
    return [{ path, start, end: start - 1 + (bodyOf(texts.get(path)!, start, path) ?? " ").split("\n").length }];
  });
  const said = new Map(loadReqs(repo).map((r) => [r.id, r]));
  const loose = v.screens.items.filter((i) => !i.asked.length).map((i) => ({ subject: i.subject, flow: i.route }));
  return codeOf(repo, db, sha, reqs.filter((r) => said.has(r.id) && r.status !== "rejected").map((r) => ({ id: r.id, title: r.title, shown: shown.has(r.id), req: said.get(r.id)!, tests: proving(r) })), flowsOfRepo(db), loose);
}

/** What a person answered on this branch and isn't as it was then: what they asked for first, then what they had agreed to. */
function comeBack(repo: string, sha: string, v: Pick<ChangeView, "screens" | "api" | "words" | "decided">): Back[] {
  const said = answeredSince(repo, sha);
  const one = (kind: "screen" | "api", i: { subject: string; state: string; asks: string[] }, name: string): Back[] => {
    const was = said.get(`${kind} ${i.subject}`);
    if (i.state !== "open" || !was || (was.decision === "sent back" && !i.asks.length)) return [];
    const picture = kind === "screen" && was.after ? [".png", ".jpg", ".jpeg"].map((x) => was.after + x).find((f) => existsSync(join(repo, ".codeistory", "answered", f))) ?? null : null;
    return [{ kind, at: i.subject, name, why: was.decision === "sent back" ? `${was.by} sent it back, and it's different now` : `${was.by} agreed to it, and it changed since`, asked: i.asks, picture }];
  };
  const words = v.words.filter((w) => !w.agreed && !w.newAgreed && !w.sentBack).flatMap((w): Back[] => {
    const built = v.decided.filter((x) => x.req === w.req.id && x.answer && x.todo?.done);
    if (!built.length && !w.since.length) return [];
    const ids = w.since.map((x) => x.id).join(", ");
    return [{ kind: "words", at: w.req.id, name: `${w.req.id} ${w.req.title}`, why: [built.length ? "what was decided is built" : "", ids ? `new or reworded since it was agreed: ${ids}` : ""].filter(Boolean).join("; ").replace(/^./, (c) => c.toUpperCase()), asked: built.map((x) => x.answer!), picture: null }];
  });
  const all = [...(v.screens.state === "ready" ? v.screens.items.flatMap((i) => one("screen", i, i.called ?? i.screen)) : []), ...v.api.items.flatMap((i) => one("api", i, i.endpoint)), ...words];
  return all.sort((a, b) => Number(!a.asked.length) - Number(!b.asked.length));
}

/** Straight on the main branch: note what the answers were about, and once nothing is open, compare the next change with this. */
export async function noteSettled(repo: string, db: DB): Promise<boolean> {
  const b = baseOf(repo);
  if (!b.branch || b.ref.split(" ")[0] !== b.branch) return false;
  const c = (await appData(repo, db)).change;
  if (!c) return false;
  // what was sent back is still to be put right; pictures or an API reading that were never taken, or are old, leave something unasked
  const done = !c.open && !c.sentBack && c.api === "ready" && c.screens !== "none" && c.screens !== "stale";
  settle(repo, b.sha, done);
  return done;
}

// ---------------------------------------------------------------- taking the pictures from the page

export interface Shooting {
  running: boolean;
  say: string;
  error: string | null;
}
const now = new Map<string, Shooting>();
export const shooting = (repo: string): Shooting => now.get(repo) ?? { running: false, say: "", error: null };
/** Run both versions and photograph them, telling `push` how it's going. One at a time. */
export function shoot(repo: string, push: (s: Shooting) => void): Shooting {
  if (shooting(repo).running) return shooting(repo);
  const set = (s: Shooting) => (now.set(repo, s), push(s));
  set({ running: true, say: "Starting…", error: null });
  void (async () => {
    try {
      await beforeAfter(repo, changeRange(repo), { fresh: true, say: (t) => set({ running: true, say: t.trim(), error: null }) });
      set({ running: false, say: "", error: null });
    } catch (e) {
      set({ running: false, say: "", error: (e as Error).message });
    }
  })();
  return shooting(repo);
}

// ---------------------------------------------------------------- in the terminal, and for an agent

/** Where the screens stand, in a line. */
export function screensLine(s: Screens): string {
  const n = s.same.length;
  const opened = s.opened ? " when opened" : "";
  if (s.state === "none" || s.state === "unset") return s.touched ? `Screens weren't looked at. ${s.why} ${s.state === "unset" ? "Say how to run the app, then run cis before-after." : "Run cis before-after."}` : "No app code changed.";
  const parts = [
    ...(s.state === "stale" ? [`The pictures are old. ${s.why} Run cis before-after again.`] : []),
    n && !s.items.length && !s.unread.length ? `All ${n} screens look the same${opened}.` : n ? `${n} other screen${n === 1 ? " looks" : "s look"} the same${opened}.` : "",
    s.leftOut,
    ...(s.journeys.length ? [`${s.journeys.length} journey${s.journeys.length === 1 ? " was" : "s were"} clicked through before and after.`] : []),
    ...((k) => (k ? [`${k} new step${k === 1 ? "" : "s"}: a person says under Journeys whether ${k === 1 ? "it's" : "they're"} right.`] : []))(s.journeys.flatMap((x) => x.steps).filter((x) => x.whole).length),
    ...(n && s.opened ? [`Anything ${s.journeys.length ? "else that" : "that only"} shows after a click or a tap wasn't looked at.`] : []),
    ...(s.only ? [`Only ${s.only.join(", ")} was looked at.`] : []),
  ];
  return parts.filter(Boolean).join(" ");
}

/** What wasn't different, and what wasn't read, in a line or two. */
export function apiLine(a: Apis): string {
  if (a.error) return `The API wasn't read: ${a.error}`;
  if (a.state === "old") return "The API hasn't been read since the code changed.";
  const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const quiet = a.unread.filter((u) => !u.touched);
  // one that's only partly read isn't "the same": what differs may be in the part that wasn't
  const whole = a.same.length - a.partly.length;
  return [
    whole ? `${s(whole, a.items.length ? "other endpoint" : "endpoint")} read${whole === 1 ? "s" : ""} the same: fields, refusals and input. Which values come back isn't compared.` : "",
    a.partly.length ? `${a.partly.length === 1 ? `${a.partly[0]} was` : `${a.partly.length > 4 ? s(a.partly.length, "endpoint") : a.partly.join(", ")} were`} only partly read: no difference in that part.` : "",
    quiet.length ? `Not read: ${quiet.length > 4 ? s(quiet.length, "endpoint") : quiet.map((u) => u.endpoint).join(", ")}.` : "",
    a.items.length || a.same.length ? "Callers outside this repo can't be seen, nor can checks made before the endpoint's own code." : "",
    ...a.specs.map((x) => `Couldn't read ${x}.`),
  ].filter(Boolean).join(" ");
}
const where = (u: { path: string; line: number; screen: string | null }) => `${u.screen ? `the ${u.screen} screen, ` : ""}${u.path}:${u.line}`;

const named = (s: { screen: string; called: string | null }) => (s.called ? `${s.called} (${s.screen})` : s.screen);

/** Whose code uses a value, and whether this change was about them. */
export const usedBy = (x: ChangedValue) => (x.reqs.length > 4 ? `${x.reqs.length} requirements` : x.reqs.map((r) => `${r.id} ${r.title}`).join(", ")) + (x.reqs.some((r) => r.changed) ? "" : x.reqs.length === 1 ? ", whose words didn't change" : ", and none of their words changed");

/** How much of a requirement is proved; with no test results read, that nobody has looked yet. */
export const provedText = (r: { proved: number; of: number; checked: boolean }) => (!r.proved && r.of && !r.checked ? "not checked yet: no test results" : `${r.proved} of ${r.of} proved`);

const diffed = (words: { t: string; op: string }[]) => words.map((x) => (x.op === "=" ? x.t : x.op === "+" ? `{+${x.t}+}` : `[-${x.t}-]`)).join("");

/** The changed code only this requirement runs, and how much it shares. */
function codeSays(at: CodeOf["reqs"][string] | undefined): string[] {
  const [own, shared] = [(at ?? []).filter((f) => !f.also.length), new Set((at ?? []).filter((f) => f.also.length).map((f) => f.path))];
  if (!own.length && !shared.size) return [];
  return [`  code: ${[...own.map((f) => `${f.path} +${f.plus} −${f.minus}`), ...(shared.size ? [`${shared.size} file${shared.size === 1 ? "" : "s"} shared with other rules here`] : [])].join(", ")}`];
}

export function renderChange(v: ChangeView): string {
  const out = [`${v.base.branch && v.base.ref.startsWith(`${v.base.branch} as of`) ? `What changed on ${v.base.branch} since ${v.base.ref.replace(`${v.base.branch} as of `, "")}` : `What this branch changes, compared with ${v.base.ref}`}: ${v.open ? `${v.open} to answer${v.openBefore ? `, ${v.openBefore} about words already on ${v.base.ref}` : ""}` : "nothing waiting for an answer"}${v.decided.some((x) => x.todo && !x.todo.done) ? `; ${v.decided.filter((x) => x.todo && !x.todo.done).length} decided and not built yet` : ""}${v.sentBack ? `; ${v.sentBack} sent back, for the agent to put right` : v.todos.length ? `; ${v.todos.length} still to put right from before (under To do)` : ""}${v.screens.state === "stale" ? "; the pictures are old" : ""}`, ...(v.tickets ? [ticketsLine(v)] : [])];
  for (const [who, title] of [["you", "For you to settle before it goes out"], ["builder", "Not finished yet, for whoever builds it"]] as const) if (v.settle.some((x) => x.who === who)) out.push("", title, ...v.settle.filter((x) => x.who === who).map((x) => `  ! ${x.what}`));
  if (v.back.length) out.push("", "Back to check, by whoever answered it before", ...v.back.flatMap((b) => [`  ? ${b.name}  ${b.why}`, ...b.asked.map((t) => `      asked for: “${t}”`)]));
  if (!v.settle.length) out.push("", `Nothing ${v.back.length ? "else " : ""}here is marked as having to be settled before it goes out`);
  const screen = (i: ScreenItem) => {
    return [`  ${mark(i.state)} ${named(i)}  ${i.what}; ${said(i)}`, ...(i.dataOnly ? [ONLY_DATA] : [...saysNow(i), ...(i.dataCame.length ? [`Now says, with the new demo data: ${i.dataCame.slice(0, 6).map((x) => `“${x}”`).join(", ")}${i.dataCame.length > 6 ? ` and ${i.dataCame.length - 6} more` : ""}`] : [])]).map((l) => `      ${l}`)].join("\n");
  };
  const said = (i: { state: string; by: string | null; note: string | null; asks: string[] }) =>
    (i.state === "agreed" ? `agreed by ${i.by}` : i.state === "sent back" ? `sent back by ${i.by}: ${i.note}` : "waiting for an answer") + (i.asks.length ? ` (${i.state === "agreed" ? "still to do" : "asked before"}: ${i.asks.join(" / ")})` : "");
  const also = (id: string) => v.screens.items.filter((i) => i.asked.indexOf(id) > 0).map((i) => `  also changes ${named(i)}, under ${i.asked[0]}`);
  const mark = (s: string) => (s === "agreed" ? "✓" : s === "sent back" ? "✗" : "·");
  const api = (i: ApiItem) => [
    `  ${mark(i.state)} ${i.endpoint}  ${i.verdict === "changed" ? "answers or takes something else" : i.verdict === "new" ? "new endpoint" : "the endpoint is gone"}; ${said(i)}`,
    ...(i.verdict === "changed" ? i.changes.flatMap((c) => [`      ${c.text}`, ...c.users.map((u) => `          read on ${v.base.ref} by ${where(u)}${u.still ? `, and still named there on line ${u.still}` : u.still === null ? " (no longer)" : ""}`)]) : []),
    ...(i.shape ?? []).map((t) => `      ${t}`),
    ...(i.callers.length ? [`      called from ${i.callers.map(where).join(", ")}`] : i.verdict === "new" ? [] : ["      no call to it was found here (one that puts its address together from parts can't be seen)"]),
  ];
  if (v.by) out.push("", "Asked for", ...v.by.asks.map((x) => `  ${x.title}  (${[...x.reqs, ...x.also.map((y) => `${y.criteria.join(", ")} of ${y.req}`)].join(", ")})`));
  for (const [title, some] of [["Agreed, and doesn't hold now", v.broken.filter((b) => !b.fresh && !b.retested)], [RETESTED, v.broken.filter((b) => b.retested)], ["Written here, and doesn't work yet", v.broken.filter((b) => b.fresh && !b.retested)]] as const) if (some.length) out.push("", title, ...some.flatMap((b) => [`  ✗ ${b.req} ${b.why}`, ...b.because.map((x) => `      ${x}`), ...b.tests.flatMap((t) => [`      In the test “${t.name}”:`, ...t.was.map((l) => `        - ${l}`), ...t.now.map((l) => `        + ${l}`)]), ...(b.unagreed ? [`      ${b.unagreed}`] : [])]));
  const loose = v.screens.items.filter((i) => !i.asked.length);
  const stops = v.screens.journeys.filter((j) => j.stops);
  if (stops.length) out.push("", "Journeys that can't be finished", ...stops.flatMap((j) => [`  ✗ ${j.name} stops at “${j.stops!.say}”${j.stops!.now ? ", and didn't before" : ""}: ${j.stops!.why}`, ...(j.stops!.now ? ["      If the app is right, change the step in codeistory.shots.json; if people should still get through, it's a bug."] : [])]));
  const refuse = v.api.items.filter((i) => !i.asked.length && i.refuses);
  const looseApi = v.api.items.filter((i) => !i.asked.length && !i.refuses);
  if (loose.length || looseApi.length) out.push("", "Nobody asked for this", ...loose.flatMap((i) => [screen(i), `      ${i.why}`]), ...looseApi.flatMap((i) => [...api(i), `      ${i.why}`]));
  if (refuse.length) out.push("", "Now also refused, and no rule here says so", ...refuse.flatMap((i) => [...api(i), `      ${i.why}`]));
  if (v.stored.length) out.push("", "What's stored changes", ...v.stored.map((x) => `  ${x.existing ? "!" : "·"} ${x.what}.  ${x.path}:${x.at}`));
  for (const [title, some] of [["To decide before it goes out", v.leftOpen.filter((x) => x.first)], ["Left open by whoever built it, for a person to decide", v.leftOpen.filter((x) => !x.first)]] as const) if (some.length) out.push("", title, ...some.map((x) => `  ${x.first ? "!" : "?"} ${x.req} ${x.says}`));
  if (v.setup) out.push("", "Tests that pass only with a changed setup", `  ! ${v.setup.line}`, ...v.setup.tests.map((t) => `      ${t.name}${t.said ? `. It stopped at: ${t.said}` : ""}`));
  if (v.tried.length) out.push("", "Tried together, since they were put together", ...v.tried.map((t) => `  ${t.status === "fail" ? "✗" : t.status === "pass" ? "✓" : "?"} ${t.name}${t.status && t.status !== "fail" ? "" : t.status ? "  fails" : "  not run yet"}`));
  if (v.notCommitted.length) out.push("", notCommittedSays(v.notCommitted));
  if (v.shared.length) out.push("", "Two features changed the same code: what happens when both apply?", ...v.shared.flatMap((x) => [`  ${x.tried || !x.since ? "·" : "!"} ${x.sides.map((s) => s.name).join(" and ")}`, `      ${x.line}`, ...x.fns.map((f) => `      ${f.name}  ${f.at}${f.flows.length ? `  on the way of ${f.flows.slice(0, 4).join(", ")}${f.flows.length > 4 ? ` and ${f.flows.length - 4} more` : ""}` : ""}`)]));
  if (v.meet.length) out.push("", "New here, and no test was found that tries the second after the first", ...v.meet.flatMap((m) => [`  ! ${m.reqs.map((r) => `${r.id} ${r.title}`).join(", then ")}`, `      ${m.first}, then ${m.then}, which reads what the first saves (${m.table}, ${m.at})`]));
  if (v.values.length) out.push("", "Values that changed in the code (they may not show on a screen)", ...v.values.flatMap((x) => [`  · ${valueLine(x)}  ${x.path}:${x.at}`, ...(x.used ? [`      used by ${x.used}`] : [])]));
  for (const w of v.words) {
    out.push("", `${w.req.id} ${w.req.title}  (${w.agreed ? `words agreed` : w.newAgreed && !w.sentBack ? `what's new here is agreed; ${w.waiting.length} from before waiting` : w.sentBack ? `sent back: ${w.sentBack.note}` : "words waiting for an answer"}; ${provedText(w.req)})`);
    for (const t of w.twice) out.push(`  ! ${t}`);
    for (const e of w.elsewhere) out.push(`  ! ${e.line}`, ...e.changes.filter((c) => c.clash).map((c) => `      ${c.id} there: ${c.now ?? "(removed)"}`));
    for (const c of [...w.about.map((a) => ({ ...a, kind: "changed" })), ...w.changed]) out.push(`  ${c.id}${c.kind === "added" ? " (new)" : ""}: ${diffed(c.words)}`);
    for (const c of w.removed) out.push(`  ${c.id} (removed): [-${c.text}-]`);
    if (w.waiting.length) out.push(`  Not changed here. Already on ${v.base.ref}, and nobody has agreed to it as it is now:`, ...w.waiting.map((c) => `  ${c.id}: ${diffed(c.words)}`));
    out.push(...codeSays(v.code.reqs[w.req.id]));
    out.push(...v.screens.items.filter((i) => i.asked[0] === w.req.id).map(screen), ...also(w.req.id), ...v.api.items.filter((i) => i.asked[0] === w.req.id).flatMap(api));
  }
  for (const b of v.built) out.push("", `${b.id} ${b.title}  (agreed before, built here; ${provedText(b)})`, ...v.screens.items.filter((i) => i.asked[0] === b.id).map(screen), ...also(b.id), ...v.api.items.filter((i) => i.asked[0] === b.id).flatMap(api));
  const lost = v.api.unread.filter((u) => u.touched);
  if (v.screens.unread.length || lost.length) out.push("", "Couldn't be compared", ...v.screens.unread.map((u) => `  ${named(u)}  ${u.what}`), ...lost.map((u) => `  ${u.endpoint}  its code changed. ${u.why}`));
  const line = [screensLine(v.screens), apiLine(v.api)].filter(Boolean).join("\n");
  if (line) out.push("", line);
  const build = v.decided.filter((x) => x.todo && !x.todo.done), built = v.decided.filter((x) => x.todo?.done), left = v.decided.filter((x) => !x.answer);
  if (build.length) out.push("", "Decided, and not built yet", ...build.flatMap((x) => [`  ○ ${x.req} ${x.question}`, `      ${x.answer}  (${x.by}, ${x.at})${x.rules.length ? `  ${x.rules.join(", ")} should say it, and isn't proved yet` : ""}`]));
  if (built.length) out.push("", "Decided and built", ...built.map((x) => `  ✓ ${x.req} ${x.question} ${x.answer}  → ${x.rules.join(", ")}`));
  if (left.length) out.push("", "Left as it is", ...left.map((x) => `  · ${x.req} ${x.question}  (${x.by}, ${x.at})`));
  const setup = v.code.rest.filter((f) => f.why === SETUP_WHY), stray = v.code.rest.filter((f) => f.why !== SETUP_WHY);
  if (stray.length) out.push("", "Changed code that no rule here is about, as far as it can be read", ...stray.map((f) => `  · ${f.path} +${f.plus} −${f.minus}${f.why ? `  ${f.why}` : ""}`));
  if (setup.length) out.push("", `Also changed, how the project is set up, run or tried: ${setup.map((f) => f.path).join(", ")}`);
  if (v.todos.length) out.push("", "To do", ...v.todos.map((t) => `  · ${t.text}  ${t.ticket ? `${t.ticket.key} ${t.ticket.status}` : `[${t.id}]`}`));
  if (v.open) out.push("", `A person answers on the page: cis serve, then This change. Answers are saved under the name git has: ${v.as}.`);
  return out.join("\n");
}
