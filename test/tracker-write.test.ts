import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { loadReqs, saveReq, newReq } from "../src/reqs.ts";
import { criteriaOf, detectSources, pushRequirement, syncRequirements } from "../src/trackers.ts";
import { adfWithCriteria, withCriteria } from "../src/tracker-write.ts";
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
  assert.deepEqual(res[0].conflicts, [`${b.id} (#7)`]);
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
  n.outcome = "Shoppers pay with gift cards.";
  n.criteria = [{ id: "A1", text: "A gift card's balance is applied first", verify: "test", at: [], tests: [] }];
  saveReq(r, n);
  const pushed = await pushRequirement(r, n.id, { env, fetch: fake, gh: () => true });
  assert.equal(pushed.source, "github #8");
  assert.match(writes.at(-1)!.body.body, /## Acceptance criteria\n\n- A gift card's balance is applied first/);
  await assert.rejects(pushRequirement(r, n.id, { env, fetch: fake, gh: () => true }), /already github #8/);
  db.close();
});
