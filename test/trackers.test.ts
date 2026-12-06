import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { coverage, loadReqs, setStatus } from "../src/reqs.ts";
import { criteriaOf, syncRequirements } from "../src/trackers.ts";
import { saveMonitors } from "../src/monitors.ts";

test("criteriaOf: an acceptance field, a heading, a checklist, Given/When/Then", () => {
  assert.deepEqual(criteriaOf("Shoppers pay.\n\n## Acceptance criteria\n- Card declined shows a message\n- Paid orders get an email\n\n## Notes\n- not this").criteria, ["Card declined shows a message", "Paid orders get an email"]);
  assert.deepEqual(criteriaOf("Do it.\n- [ ] Undo works\n- [x] Redo works").criteria, ["Undo works", "Redo works"]);
  assert.deepEqual(criteriaOf("Scenario: one\nGiven a cart\nWhen I pay\nThen I get a receipt\nGiven no cart\nThen pay is disabled").criteria, ["Given a cart When I pay Then I get a receipt", "Given no cart Then pay is disabled"]);
  assert.deepEqual(criteriaOf("Body", "- From the field\n- Second").criteria, ["From the field", "Second"]);
  assert.equal(criteriaOf("Shoppers pay with a card.\n\nAC:\n- x works").outcome, "Shoppers pay with a card.");
});

function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-trackers-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const files: Record<string, string> = {
    "app/main.py": ['from fastapi import FastAPI', "app = FastAPI()", "", '@app.post("/checkout")', "def checkout():", '    metrics.increment("checkout_completed")', "    return {}", ""].join("\n"),
    "codeistory.reqs.json": JSON.stringify({ sources: [{ type: "jira", jql: "project = PAY", acceptanceField: "customfield_1" }, { type: "linear", team: "PAY" }] }),
  };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}
const adf = (...items: string[]) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Shoppers pay for their cart." }] }, { type: "bulletList", content: items.map((t) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] })) }] });

test("sync: Jira and Linear tickets become requirements; a changed ticket moves a confirmed one to changed; alarms map to requirements", async () => {
  const r = repo();
  await build(r);
  const db = connect(r);
  let summary = "Checkout";
  const fake = (async (url: string, init: RequestInit) => {
    if (url.includes("/rest/api/3/search/jql")) {
      assert.match(String((init.headers as any).authorization), /^Basic /);
      return Response.json({ issues: [{ key: "PAY-7", fields: { summary, description: adf("ignored"), status: { name: "In Progress" }, issuetype: { name: "Story" }, parent: { key: "PAY-1", fields: { summary: "Payments" } }, customfield_1: adf("A declined card shows why", "A paid order gets a receipt email") } }] });
    }
    if (url.includes("linear.app")) return Response.json({ data: { issues: { nodes: [{ identifier: "PAY-9", title: "Refunds", description: "Support refunds.\n\n- [ ] Full refunds\n- [ ] Partial refunds", url: "https://linear.app/x/PAY-9", state: { name: "Todo" }, labels: { nodes: [] }, parent: null, project: null }] } } });
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const env = { JIRA_URL: "https://x.atlassian.net", JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", LINEAR_API_KEY: "k" };
  const res = await syncRequirements(r, db, { env, fetch: fake });
  assert.deepEqual(res.map((x) => [x.source, x.ok, x.created.length]), [["jira", true, 1], ["linear", true, 1]]);
  let reqs = loadReqs(r);
  const pay = reqs.find((x) => x.source === "jira PAY-7")!;
  assert.deepEqual(pay.criteria.map((c) => c.text), ["A declined card shows why", "A paid order gets a receipt email"]);
  assert.equal(pay.trackerStatus, "In Progress");
  assert.equal(pay.epic, "PAY-1 Payments");
  assert.equal(pay.url, "https://x.atlassian.net/browse/PAY-7");
  assert.deepEqual(reqs.find((x) => x.source === "linear PAY-9")!.criteria.map((c) => c.text), ["Full refunds", "Partial refunds"]);

  // people link and confirm it; then the ticket changes in Jira
  pay.flows = ["POST /checkout"];
  (await import("../src/reqs.ts")).saveReq(r, pay);
  setStatus(r, db, pay.id, "confirmed");
  assert.equal((await syncRequirements(r, db, { env, fetch: fake }))[0].unchanged, 1, "nothing changed: nothing rewritten");
  summary = "Checkout with saved cards";
  await syncRequirements(r, db, { env, fetch: fake });
  reqs = loadReqs(r);
  assert.equal(reqs.find((x) => x.source === "jira PAY-7")!.status, "changed", "what people agreed moved upstream: the code must follow");
  assert.equal(reqs.find((x) => x.source === "jira PAY-7")!.title, "Checkout with saved cards");

  // an alarm from a monitoring tool, firing, on the metric the checkout flow emits
  saveMonitors(db, { rules: [{ tool: "datadog", name: "Checkouts dropped", at: "datadog:monitor/1", query: "sum:checkout_completed{*}", metrics: ["checkout_completed"], logText: [], errors: false, state: "firing" }], issues: [], incidents: [], services: [], tools: [] });
  const cov = coverage(r, db);
  const v = cov.reqs.find((x) => x.source === "jira PAY-7")!;
  assert.deepEqual(v.alarms.map((a) => [a.tool, a.name, a.state]), [["datadog", "Checkouts dropped", "firing"]]);
  assert.deepEqual(cov.alarms.find((a) => a.name === "Checkouts dropped")!.reqs, [v.id]);
  db.close();
});
