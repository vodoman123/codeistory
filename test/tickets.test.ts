/** Tickets (#19): explicit references only, PRs and the issues they close, and bug labels marking fixes. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { parseRefs, syncTickets, ticketsOf } = await import("../src/tickets.ts");
const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");

test("references: PR numbers from squash and merge commits, closing keywords, tracker keys; nothing fuzzy", () => {
  assert.deepEqual(parseRefs("fix(serve-static): only GET and HEAD (#5514)"), { pr: 5514, issues: [], keys: [] });
  assert.deepEqual(parseRefs("Merge pull request #42 from me/branch", "Fixes #7, closes #8"), { pr: 42, issues: [7, 8], keys: [] });
  assert.deepEqual(parseRefs("PAY-123: retry webhooks", "see UTF-8 and ISO-8601; also LIN-9").keys, ["PAY-123", "LIN-9"]);
  assert.deepEqual(parseRefs("bump deps to 2.0 #notanissue"), { pr: null, issues: [], keys: [] });
});

test("sync links changes to PRs and the issues they close; a bug label makes a fix", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-tickets-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Tester");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), text);
  };
  write("src/a.ts", "export function a() {\n  return 1;\n}\n");
  git("add", "-A");
  git("commit", "-qm", "add a");
  write("src/a.ts", "export function a() {\n  return 2;\n}\n");
  git("commit", "-qam", "Make a return two (#12)"); // a bug, but the message doesn't say so
  write("src/a.ts", "export function a() {\n  return 3;\n}\n");
  git("commit", "-qam", "PAY-7 bump a");
  await build(r, { history: true });

  const realFetch = globalThis.fetch;
  process.env.GITHUB_TOKEN = "t";
  globalThis.fetch = (async (_url: string, init: any) => {
    assert.match(JSON.parse(init.body).query, /p12: pullRequest\(number: 12\)/);
    const data = {
      repository: {
        p12: {
          number: 12, title: "Make a return two", body: "", url: "https://github.com/acme/shop/pull/12", state: "MERGED",
          labels: { nodes: [{ name: "bug" }] },
          closingIssuesReferences: { nodes: [{ number: 9, title: "a() returns 1, should be 2", body: "", url: "u", state: "CLOSED", labels: { nodes: [] } }] },
        },
      },
    };
    return { ok: true, status: 200, json: async () => ({ data }) };
  }) as any;
  const db = connect(r);
  try {
    const s = await syncTickets(r, db);
    assert.deepEqual({ withRef: s.withRef, prs: s.prsFetched, issues: s.issues, fixes: s.fixesFromLabels }, { withRef: 2, prs: 1, issues: 1, fixes: 1 });
    const sha = git("log", "-1", "--format=%H", "HEAD~1").toString().trim();
    assert.deepEqual(ticketsOf(db, sha).map((t) => `${t.key} ${t.how}`), ["#12 pr", "#9 closes"]);
    const ev = views.historyEvents(db, "src/a.ts::a")!;
    const two = ev.find((e) => e.subject.startsWith("Make a return two"))!;
    assert.equal(two.fix, true, "the bug label made it a fix");
    assert.match(two.ticket!, /^#9 a\(\) returns 1, should be 2/);
    assert.match(ev.at(-1)!.ticket!, /^PAY-7/, "a tracker key is kept even without its tracker");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GITHUB_TOKEN;
    db.close();
  }
});

test("ticket check (#21): gaps quote the ticket or a changed line, and show on the card", async () => {
  const { record } = await import("../src/infer.ts");
  const { ticketCheckWork } = await import("../src/tickets.ts");
  const { buildCard, resolveRange, renderCard } = await import("../src/card.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-ticket-check-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Tester");
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), text);
  };
  write("src/pay.ts", "export function pay(n) {\n  return n;\n}\n");
  git("add", "-A");
  git("commit", "-qm", "add pay");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "cents");
  write("src/pay.ts", "export function pay(n) {\n  return n * 100;\n}\n\nexport function audit(n) {\n  console.log(n);\n}\n");
  git("add", "-A");
  git("commit", "-qm", "Charge in cents\n\nFixes #9");
  await build(r);
  const db = connect(r);
  db.prepare("INSERT INTO tickets VALUES (?,?,?,?,?,?,?)").run("#9", "github-issue", "Charge in cents", "- Charge amounts in cents\n- Refunds keep their sign", "u", "[]", "OPEN");

  const work = await ticketCheckWork(r, db);
  assert.equal(work.items.length, 1);
  const item = work.items[0];
  assert.equal(item.target, `#9@${base}`);
  assert.match(item.ticket, /Refunds keep their sign/);
  assert.match(item.code, /return n \* 100/);

  const made = record(db, r, { kind: "ticket", target: item.target, text: "Not addressed: refunds are rounded", citations: [{ path: "#9", start: 0, end: 0, quote: "Refunds are rounded" }] });
  assert.match((made as any).errors.join(), /isn't in the ticket/, "a criterion must be the ticket's own words");
  for (const rec of [
    { text: "Beyond the ticket: audit() logs every amount; is that wanted here?", citations: [{ path: "src/pay.ts", start: 6, end: 6, quote: "console.log(n)" }] },
    { text: "Not addressed: refunds keeping their sign isn't touched by this change.", citations: [{ path: "#9", start: 0, end: 0, quote: "Refunds keep their sign" }] },
    { text: "Covered: amounts are charged in cents.", citations: [{ path: "#9", start: 0, end: 0, quote: "Charge amounts in cents" }] },
  ]) {
    const res = record(db, r, { kind: "ticket", target: item.target, model: "test-model", ...rec });
    assert.equal(res.ok, true, JSON.stringify(res));
  }
  db.close();
  const card = await buildCard(r, resolveRange(r));
  assert.equal(card.ticketCheck?.key, "#9");
  const text = renderCard(card);
  assert.match(text, /Ticket check vs #9 \(inferred\)/);
  assert.match(text, /\?  Beyond the ticket: audit\(\) logs every amount/);
  assert.match(text, /\?  Not addressed: refunds keeping their sign/);
  assert.match(text, /Why   #9 Charge in cents/);
});
