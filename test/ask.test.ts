/** "How does X work?" → the right flow, on checked-in question sets (test/questions), or honest choices. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { resolveLink } = await import("../src/deeplink.ts");
const { questionTerms, stem } = await import("../src/ask.ts");
const { makeRepo } = await import("./helpers/native-app.ts");
const { makeWebRepo } = await import("./helpers/web-app.ts");

before(() => initParsers());

const questions = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "questions", `${name}.json`), "utf8")) as { q: string; flow?: string[]; step?: string; notSure?: boolean }[];

function score(repo: string, set: { q: string; flow?: string[]; step?: string; notSure?: boolean }[]) {
  const db = connect(repo);
  const misses: string[] = [];
  for (const { q, flow, step, notSure } of set) {
    const l = resolveLink(repo, db, q);
    const opened = /^flow "([^"]+)"/.exec(l.opens)?.[1] ?? l.opens;
    // the right flow, and when the answer is a step inside a function, that step
    // notSure: the repo has no answer, so the only right reply is choices, never a sure one
    const right = notSure ? !l.sure : (!flow || flow.includes(opened)) && (!step || l.opens.includes(`step "${step}"`));
    if (!right) misses.push(`${q} → ${l.opens} (wanted ${[flow?.join(" or "), step && `step "${step}"`].filter(Boolean).join(", ")})`);
  }
  db.close();
  return { right: set.length - misses.length, misses };
}

test("question words go, word forms fold", () => {
  assert.deepEqual(questionTerms("How does a guest join the room?"), ["guest", "join", "room"]);
  assert.equal(stem("joining"), stem("joins"));
  assert.equal(stem("shopping"), "shop");
  assert.equal(stem("notes"), "note");
});

for (const [name, make] of [["web", makeWebRepo], ["native", makeRepo]] as const) {
  test(`question set: ${name} (at least 8 of 10 right)`, async () => {
    const set = questions(name);
    assert.ok(set.length >= 10);
    const r = await make();
    const { right, misses } = score(r, set);
    assert.ok(right / set.length >= 0.8, `${right}/${set.length} right:\n  ${misses.join("\n  ")}`);
  });
}

test("an entry beats a helper with a similar name; unclear questions offer choices", async () => {
  const r = await makeWebRepo();
  const db = connect(r);
  assert.match(resolveLink(r, db, "checkout").opens, /^flow "POST \/checkout"/);
  const vague = resolveLink(r, db, "how do orders work");
  if (!vague.sure) assert.ok(vague.candidates!.length >= 2 && vague.candidates!.length <= 3);
  db.close();
});

test("branches on a value and labelled controls are steps; a link to one carries its line", async () => {
  const { branchesOf, controlsOf } = await import("../src/search.ts");
  const lines = [
    "function render(s) {",
    "  if (s.outcome && s.kind !== 'join') stamp();",
    "  if (s.kind === 'join') showJoin();",
    "  switch (step) { case \"vote\": vote(); }",
    "  return x ? 1 : 2;",
    "}",
    "switch phase {",
    "case .countdown: Text(\"3\")",
    "}",
    "when (status) {",
    "    Status.SYNCING -> Text(\"Saving\")",
    "}",
  ];
  assert.deepEqual(branchesOf(lines, 1, lines.length, "a.js").map((b) => [b.line, b.label]), [[3, "kind is join"], [4, "when vote"], [8, "when countdown"], [11, "when syncing"]], "the === line, not the !== one");
  assert.deepEqual(controlsOf(['Toggle("Sync", isOn: $on)', 'TextField("Name", text: $n)'], 1, 2).map((c) => [c.label, c.verb]), [["Sync", "toggles"], ["Name", "types into"]]);
  const r = await makeWebRepo();
  const db = connect(r);
  const l = resolveLink(r, db, "how does a guest join on the guest page");
  assert.match(l.hash, /&line=\d+$/);
  assert.equal(l.kind, "step");
  db.close();
});
