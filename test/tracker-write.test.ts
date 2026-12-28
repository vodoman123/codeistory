import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { sendBack } from "../src/accept.ts";
import { renderTodos, todos } from "../src/questions.ts";
import { loadReqs, saveReq, newReq } from "../src/reqs.ts";
import { criteriaOf, detectSources, pushRequirement, pushTodo, renderSync, syncRequirements } from "../src/trackers.ts";
import { adfWithCriteria, htmlWithItems, withCriteria } from "../src/tracker-write.ts";
import { adfText } from "../src/trackers.ts";

test("write-back: only the acceptance criteria change; the rest of the description is kept", () => {
  const body = "Shoppers pay with saved cards.\n\n## Acceptance criteria\n- Pay without retyping\n- Show last four digits\n\n## Notes\nDesign in Figma.";
  const out = withCriteria(body, ["Pay without retyping", "Show last four digits", "Expired cards are greyed out"]);
  assert.match(out, /^Shoppers pay with saved cards\./);
  assert.match(out, /## Notes\nDesign in Figma\./);
  assert.deepEqual(criteriaOf(out).criteria, ["Pay without retyping", "Show last four digits", "Expired cards are greyed out"]);
  // a checklist stays a checklist, ticked items stay ticked
  const list = withCriteria("Refunds.\n\n- [x] Full refunds\n- [ ] Partial refunds\n\nThanks", ["Full refunds", "Partial refunds", "Refund to the original card"]);
  assert.equal(list, "Refunds.\n\n- [x] Full refunds\n- [ ] Partial refunds\n- [ ] Refund to the original card\n\nThanks");
  // none yet: a section is added
  assert.deepEqual(criteriaOf(withCriteria("Just prose.", ["One thing works"])).criteria, ["One thing works"]);
  // Jira: other nodes (a table, a panel) are left alone
  const doc = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Intro" }] }, { type: "table", content: [] }, { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Acceptance criteria" }] }, { type: "bulletList", content: [] }, { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Out of scope" }] }] };
  const adf = adfWithCriteria(doc, ["A", "B b b"]);
  assert.deepEqual(adf.content.map((n: any) => n.type), ["paragraph", "table", "heading", "bulletList", "heading"]);
  assert.match(adfText(adf), /- A\n- B b b/);
});

function repo(commits: string[]) {
  const r = mkdtempSync(join(tmpdir(), "cis-tw-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("remote", "add", "origin", "git@github.com:acme/shop.git");
  for (const [p, t] of Object.entries({ "app/main.py": "def handler():\n    return 1\n" })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  git("add", "-A");
  for (const m of commits) git("commit", "-q", "--allow-empty", "-m", m);
  return r;
}

test("detect: the remote, ticket keys in commits and the credentials set; not version strings", () => {
  const r = repo(["PAY-12 saved cards", "Fix PAY-14: expiry", "Use UTF-8 and SHA-1 everywhere", "UTF-8 again"]);
  const none = detectSources(r, {}, { gh: () => false });
  assert.deepEqual(none.map((d) => [d.source.type, d.ready]), [["github", false], ["jira", false]]);
  assert.match(none[1].need!, /JIRA_URL.*LINEAR_API_KEY/);
  assert.match(none[1].why, /PAY-…/);
  const jira = detectSources(r, { JIRA_URL: "https://x.atlassian.net", JIRA_EMAIL: "a@b", JIRA_API_TOKEN: "t" }, { gh: () => true });
  assert.deepEqual(jira.map((d) => [d.source.type, d.ready]), [["github", true], ["jira", true]]);
  assert.match(jira[1].source.jql!, /^project in \(PAY\)/);
  assert.equal(jira[0].source.repo, "acme/shop");
});

test("sync: criteria changed here are written to the ticket; both sides changed is a conflict; one status comment, edited in place", async () => {
  const r = repo(["start"]);
  await build(r);
  const db = connect(r);
  let issue = { number: 7, html_url: "https://github.com/acme/shop/issues/7", title: "Saved cards", body: "Pay with a saved card.\n\n## Acceptance criteria\n- Pay without retyping\n\n## Notes\nKeep me.", state: "open", labels: [] };
  const writes: { method: string; url: string; body: any }[] = [];
  let nextComment = 100;
  const fake = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url.includes("/repos/acme/shop/issues?")) return Response.json([issue]);
    if (method === "GET" && url.endsWith("/issues/7")) return Response.json(issue);
    if (method === "GET" && url.includes("/issues/7/comments")) return Response.json([]);
    if (method === "GET") return new Response("{}", { status: 404 });
    const body = init.body ? JSON.parse(String(init.body)) : null;
    writes.push({ method, url, body });
    if (method === "PATCH" && url.endsWith("/issues/7")) {
      issue = { ...issue, body: body.body };
      return Response.json(issue);
    }
    if (url.includes("/comments")) return Response.json({ id: method === "POST" ? nextComment++ : Number(url.split("/").pop()) });
    if (method === "POST" && url.endsWith("/repos/acme/shop/issues")) return Response.json({ number: 8, html_url: "https://github.com/acme/shop/issues/8" });
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof fetch;
  const env = { GITHUB_TOKEN: "t" };
  const sync = (dryRun = false) => syncRequirements(r, db, { env, fetch: fake, dryRun, gh: () => true });

  let res = await sync();
  assert.equal(res[0].created.length, 1);
  assert.equal(writes.length, 0, "the first sync writes nothing, not even a comment");
  const req = () => loadReqs(r).find((x) => x.source === "github #7")!;

  // an answered question adds a criterion here
  const a = req();
  a.criteria.push({ id: "A2", text: "Expired cards are greyed out", verify: "test", at: [], tests: [] });
  saveReq(r, a);
  res = await sync(true);
  assert.deepEqual(res[0].planned, [`${a.id} → #7: acceptance criteria (2)`, `${a.id} → #7: status comment`]);
  assert.equal(writes.length, 0, "a dry run writes nothing");
  res = await sync();
  assert.deepEqual(res[0].pushed, [a.id]);
  const patch = writes.find((w) => w.method === "PATCH")!;
  assert.match(patch.body.body, /- Pay without retyping\n- Expired cards are greyed out/);
  assert.match(patch.body.body, /## Notes\nKeep me\./);
  // the criteria changed, so the status comment is posted once, then edited
  assert.equal(writes.filter((w) => w.url.endsWith("/issues/7/comments")).length, 1);
  assert.match(writes.find((w) => w.url.endsWith("/issues/7/comments"))!.body.body, /0 of 2 criteria proved/);

  // reading back what was written isn't a change
  writes.length = 0;
  res = await sync();
  assert.equal(res[0].unchanged, 1);
  assert.equal(writes.length, 0);

  // changed on both sides: nothing is overwritten
  issue = { ...issue, body: issue.body.replace("Pay without retyping", "Pay in one tap") };
  const b = req();
  b.criteria.push({ id: "A3", text: "Cards can be removed", verify: "test", at: [], tests: [] });
  saveReq(r, b);
  res = await sync();
  assert.deepEqual(res[0].conflicts, [`${b.id} (#7: criteria)`]);
  assert.equal(writes.filter((w) => w.method === "PATCH" && w.url.endsWith("/issues/7")).length, 0);
  assert.equal(req().criteria.length, 3);
  // settled by making them match: the comment is edited, not posted again
  b.criteria = b.criteria.slice(0, 2);
  b.criteria[0].text = "Pay in one tap";
  saveReq(r, b);
  res = await sync();
  assert.deepEqual(res[0].conflicts, []);
  assert.ok(writes.some((w) => w.method === "PATCH" && w.url.endsWith("/issues/comments/100")), JSON.stringify(writes.map((w) => `${w.method} ${w.url}`)));
  assert.equal(writes.filter((w) => w.method === "POST").length, 0);

  // a requirement written here gets a ticket only when asked
  const n = newReq(r, { title: "Gift cards", flows: [] });
  assert.equal(n.app, loadReqs(r)[0].app, "with the others, when they're all of one app");
  n.outcome = "Shoppers pay with gift cards.";
  n.criteria = [{ id: "A1", text: "A gift card's balance is applied first", verify: "test", at: [], tests: [] }];
  saveReq(r, n);
  const pushed = await pushRequirement(r, n.id, { env, fetch: fake, gh: () => true });
  assert.equal(pushed.source, "github #8");
  assert.match(writes.at(-1)!.body.body, /## Acceptance criteria\n\n- A gift card's balance is applied first/);
  await assert.rejects(pushRequirement(r, n.id, { env, fetch: fake, gh: () => true }), /already github #8/);
  db.close();
});

test("write-back: words that weren't read as criteria are never removed", () => {
  // prose beside the list, an item's second line, a list already ticked, Windows line ends
  const out = withCriteria("Pay.\n\n## Acceptance criteria\nLegal signs off first.\n- Pay without\n  retyping\n- Old rule here\n\nAsk Sam about limits.\n\n## Notes\nN", ["Pay without retyping", "New rule here"]);
  assert.equal(out, "Pay.\n\n## Acceptance criteria\nLegal signs off first.\n- Pay without retyping\n- New rule here\n\nAsk Sam about limits.\n\n## Notes\nN");
  assert.equal(withCriteria("Do.\n- [x] Undo works\nwhy this matters\n- [ ] Redo works", ["Undo works", "Redo is quick"]), "Do.\n- [x] Undo works\n- [ ] Redo is quick\nwhy this matters");
  assert.equal(withCriteria("## AC\r\n- [x] Undo works\r\n\r\nBye", ["Undo works", "Redo works"]), "## AC\r\n- [x] Undo works\n- [ ] Redo works\n\r\nBye");
  assert.equal(withCriteria("## AC\nTo be agreed.\n\n## Notes\nN", ["Undo works"]), "## AC\nTo be agreed.\n\n- Undo works\n\n## Notes\nN");
  for (const cs of [["Undo works"], ["Undo works", "Redo works twice"]]) assert.deepEqual(criteriaOf(withCriteria("Intro.\n\nAC:\nprose\n1. One old\n2. Two old\n", cs)).criteria, cs);
  // Jira: prose in the section stays, and an item whose words stay keeps its formatting
  const li = (t: string, marks?: any) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: t, ...(marks ? { marks } : {}) }] }] });
  const p = (t: string) => ({ type: "paragraph", content: [{ type: "text", text: t }] });
  const doc = adfWithCriteria({ content: [{ type: "heading", content: [{ type: "text", text: "Acceptance criteria" }] }, p("Legal first"), { type: "bulletList", content: [li("Keep me", [{ type: "strong" }]), li("Old one")] }, p("Ask Sam")] }, ["Keep me", "New one"]);
  assert.deepEqual(doc.content.map((n: any) => n.type), ["heading", "paragraph", "bulletList", "paragraph"]);
  assert.equal(doc.content[2].content[0].content[0].content[0].marks[0].type, "strong");
  assert.equal(htmlWithItems("<p>Legal first</p><ul><li>Old<ul><li>x</li></ul></li></ul><p>Ask Sam</p><ol><li>Two</li></ol>", ["New <b>"]), "<p>Legal first</p><ul><li>New &lt;b&gt;</li></ul><p>Ask Sam</p>");
});

/** A GitHub with real state: issues, comments, pages of 100, and what was written. */
function hub(issues: any[]) {
  const h = { issues, comments: [] as { id: number; issue: number; body: string }[], writes: [] as string[], onList: null as null | (() => void), slow: 0, lists: 0 };
  const fake = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const m = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (h.slow-- > 0) return new Response("{}", { status: 429, headers: { "retry-after": h.slow > 5 ? "3600" : "0" } });
    if (m !== "GET") h.writes.push(`${m} ${u.pathname}`);
    const one = /\/issues\/(\d+)$/.exec(u.pathname);
    const cs = /\/issues\/(\d+)\/comments$/.exec(u.pathname);
    const c1 = /\/issues\/comments\/(\d+)$/.exec(u.pathname);
    if (m === "GET" && u.pathname.endsWith("/issues")) {
      h.lists++;
      const page = Number(u.searchParams.get("page"));
      const out = Response.json(h.issues.filter((i) => u.searchParams.get("state") === "all" || i.state === "open").slice((page - 1) * 100, page * 100));
      h.onList?.();
      return out;
    }
    if (cs && m === "GET") return Response.json(h.comments.filter((c) => c.issue === Number(cs[1])));
    if (cs) return h.comments.push({ id: 900 + h.comments.length, issue: Number(cs[1]), body: body.body }), Response.json(h.comments.at(-1));
    if (c1) {
      const c = h.comments.find((x) => x.id === Number(c1[1]));
      return c ? Response.json(Object.assign(c, body)) : new Response("{}", { status: 404 });
    }
    if (one) {
      const i = h.issues.find((x) => x.number === Number(one[1]));
      if (!i) return new Response("{}", { status: 404 });
      return Response.json(m === "PATCH" ? Object.assign(i, body) : i);
    }
    if (m === "POST") return h.issues.push({ number: h.issues.length + 1, state: "open", labels: [], html_url: `https://github.com/acme/shop/issues/${h.issues.length + 1}`, ...body }), Response.json(h.issues.at(-1));
    throw new Error(`unexpected ${m} ${url}`);
  }) as typeof fetch;
  return Object.assign(h, { fake });
}
const issue = (number: number, title: string, body: string) => ({ number, title, body, state: "open", labels: [], html_url: `https://github.com/acme/shop/issues/${number}` });

test("sync: no words are lost on either side, and nothing is skipped without saying so", async () => {
  const r = repo(["start"]);
  await build(r);
  const db = connect(r);
  const h = hub([issue(1, "Pay", "Shoppers pay.\n\n## Acceptance criteria\n- Card works well")]);
  const opts = { env: { GITHUB_TOKEN: "t" }, fetch: h.fake, gh: () => true };
  const sync = async (o = {}) => (await syncRequirements(r, db, { ...opts, ...o }))[0];
  const req = () => loadReqs(r).find((x) => x.source === "github #1")!;
  const edit = (f: (q: ReturnType<typeof req>) => void) => {
    const q = req();
    f(q);
    saveReq(r, q);
  };
  await sync();

  // a title changed here: said, not written, and not undone by the next sync
  edit((q) => (q.title = "Pay by card"));
  let s = await sync();
  assert.deepEqual([s.differs, s.conflicts, req().title, h.issues[0].title], [["R-001 (#1: title)"], [], "Pay by card", "Pay"]);
  assert.match(renderSync([s]), /the ticket still says the old one: R-001 \(#1: title\)/);
  // another field changed there is taken without touching the title
  h.issues[0].body = h.issues[0].body.replace("Shoppers pay.", "Shoppers pay fast.");
  s = await sync();
  assert.deepEqual([s.updated, s.differs, req().title, req().outcome], [["R-001"], ["R-001 (#1: title)"], "Pay by card", "Shoppers pay fast."]);
  // now the title changes there as well: a conflict, both kept
  h.issues[0].title = "Pay with Apple Pay";
  s = await sync();
  assert.deepEqual([s.conflicts, req().title], [["R-001 (#1: title)"], "Pay by card"]);
  h.issues[0].title = "Pay by card";
  s = await sync();
  assert.deepEqual([s.conflicts, s.differs, s.unchanged], [[], [], 1]);

  // the ticket is edited between reading the list and writing
  const add = (text: string) => edit((q) => q.criteria.push({ id: `A${q.criteria.length + 1}`, text, verify: "test", at: [], tests: [] }));
  add("Refund works well");
  h.onList = () => (h.issues[0].body += "\n\n## Notes\nAdded meanwhile");
  s = await sync();
  h.onList = null;
  assert.deepEqual(s.pushed, ["R-001"]);
  assert.match(h.issues[0].body, /- Card works well\n- Refund works well[\s\S]*Added meanwhile/);
  assert.equal((await sync()).unchanged, 1, "what was written reads back as no change");
  add("Third works well");
  h.onList = () => (h.issues[0].body = h.issues[0].body.replace("Card works well", "Card works at once"));
  s = await sync();
  h.onList = null;
  assert.deepEqual([s.pushed, s.conflicts], [[], ["R-001 (#1: criteria)"]]);
  assert.match(h.issues[0].body, /Card works at once/);
  edit((q) => (q.criteria = q.criteria.slice(0, 2).map((c, i) => (i ? c : { ...c, text: "Card works at once" }))));
  assert.deepEqual((await sync()).conflicts, []);

  // another computer doesn't know the comment's id: it's found, not posted again; a deleted one is posted again
  assert.equal(h.comments.length, 1);
  h.comments.unshift({ id: 1, issue: 1, body: "codeistory is nice" });
  rmSync(join(r, ".codeistory/tracker-comments.json"));
  await sync();
  add("Fourth works well");
  await sync();
  assert.equal(h.comments.length, 2);
  assert.match(h.comments[1].body, /of 3 criteria/);
  h.comments.pop();
  add("Fifth works well");
  s = await sync();
  assert.deepEqual([s.ok, h.comments.length], [true, 2]);

  // closed: it leaves the open list, and its status is still read; then deleted
  h.issues[0].state = "closed";
  s = await sync();
  assert.deepEqual([s.updated, req().trackerStatus], [["R-001"], "closed"]);
  edit((q) => (q.trackerStatus = "open"));
  const kept = h.issues.splice(0);
  assert.deepEqual((await sync()).gone, ["R-001 (#1)"]);
  h.issues.push(...kept);

  // a long outcome survives being pushed and read back
  const n = newReq(r, { title: "Long", flows: [] });
  n.outcome = `${"word ".repeat(120).trim()}\n\nA second paragraph.`;
  n.criteria = [{ id: "A1", text: "Something is long", verify: "test", at: [], tests: [] }];
  saveReq(r, n);
  await pushRequirement(r, n.id, opts);
  s = await sync();
  assert.equal(loadReqs(r).find((x) => x.id === n.id)!.outcome, n.outcome);
  assert.deepEqual(s.differs, []);

  // every page is read; a limit is said
  h.issues.push(...Array.from({ length: 230 }, (_, i) => issue(i + 10, `T${i}`, "")));
  s = await sync({ dryRun: true });
  assert.equal(s.created.length, 230);
  writeFileSync(join(r, "codeistory.reqs.json"), JSON.stringify({ sources: [{ type: "github", limit: 50 }] }));
  s = await sync({ dryRun: true });
  assert.match(s.note, /^50 tickets, and the source has more: set "limit" above 50/);

  // asked to slow down: a short wait is waited out, a long one is said
  h.slow = 2;
  assert.equal((await sync({ dryRun: true })).ok, true);
  h.slow = 9;
  s = await sync({ dryRun: true });
  assert.deepEqual([s.ok, s.note], [false, "api.github.com asked to slow down for 60 min: sync again later"]);
  db.close();
});

test("sync: a requirement last synced by an older version keeps what it said here", async () => {
  const r = repo(["start"]);
  await build(r);
  const db = connect(r);
  const h = hub([issue(1, "Pay", "Shoppers pay.\n\n## Acceptance criteria\n- Card works well")]);
  const opts = { env: { GITHUB_TOKEN: "t" }, fetch: h.fake, gh: () => true };
  await syncRequirements(r, db, opts);
  const old = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);
  const q = loadReqs(r)[0];
  q.synced = `${old("Pay\nShoppers pay.\nCard works well")} ${old("Card works well")}`;
  saveReq(r, q);
  assert.equal((await syncRequirements(r, db, opts))[0].unchanged, 1);
  assert.match(loadReqs(r)[0].synced!, /^\w+\.\w+\.\w+ \w+\.\w+\.\w+$/);
  q.title = "Edited here";
  saveReq(r, q);
  h.issues[0].title = "Edited there";
  await syncRequirements(r, db, opts);
  assert.equal(loadReqs(r)[0].title, "Edited there");
  assert.match(loadReqs(r)[0].notes, /Here it said: title: Edited here/);
  db.close();
});

test("a to-do gets a ticket when asked: linked to what it's for, never imported back, its status kept", async () => {
  const r = repo(["start"]);
  await build(r);
  const db = connect(r);
  const h = hub([issue(1, "Pay", "Shoppers pay.\n\n## Acceptance criteria\n- Card works well")]);
  const opts = { env: { GITHUB_TOKEN: "t" }, fetch: h.fake, gh: () => true };
  const sync = async () => (await syncRequirements(r, db, opts))[0];
  await sync();
  sendBack(r, db, "R-001", "The total is cut off on a phone");
  const [t] = todos(r, db);
  assert.deepEqual([t.kind, t.text, t.done, t.ticket], ["fix", "R-001: The total is cut off on a phone", false, null]);
  assert.match(renderTodos([t]), new RegExp(`\\[${t.id}\\][\\s\\S]*cis todo push <id>`));
  assert.equal(h.issues.length, 1, "nothing is created until someone asks");

  const w = await pushTodo(r, db, t.id, opts);
  assert.equal(w.key, "#2");
  assert.equal(h.issues[1].body, "R-001: The total is cut off on a phone\n\nWhy: sent back.\n\nPart of R-001 Pay (#1).");
  await assert.rejects(pushTodo(r, db, t.id, opts), /already github #2/);
  await assert.rejects(pushTodo(r, db, "fix-00000000", opts), /no to-do/);
  assert.equal(todos(r, db)[0].ticket!.key, "#2");

  // it's work, not something someone asked for: a sync keeps its status and makes no requirement of it
  let s = await sync();
  assert.deepEqual([s.created, loadReqs(r).length], [[], 1]);
  h.issues[1].state = "closed";
  s = await sync();
  assert.deepEqual([s.updated, todos(r, db)[0].ticket!.status, todos(r, db)[0].done], [[t.id], "closed", false], "closed there isn't done here");
  db.close();
});
