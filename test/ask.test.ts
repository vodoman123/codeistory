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

const questions = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "questions", `${name}.json`), "utf8")) as { q: string; flow: string[] }[];

function score(repo: string, set: { q: string; flow: string[] }[]) {
  const db = connect(repo);
  const misses: string[] = [];
  for (const { q, flow } of set) {
    const l = resolveLink(repo, db, q);
    const opened = /^flow "([^"]+)"/.exec(l.opens)?.[1] ?? l.opens;
    if (!flow.includes(opened)) misses.push(`${q} → ${l.opens} (wanted ${flow.join(" or ")})`);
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
