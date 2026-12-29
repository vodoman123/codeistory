/** Two features of one change that changed how the same function works. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { baseOf } from "../src/basetests.ts";
import { changeView, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { sharedCode, settledByTests, sharedSays } from "../src/shared.ts";
import { shop } from "./helpers/shop.ts";

const PRICE = (tax: string, off: string) => `export function price(item) {
  const base = item.price;
  const tax = ${tax};
  const shown = item.name.trim();
  const off = ${off};
  return { shown, total: base + tax - off };
}
export function label(item) {
  return item.name;
}
`;
const REQ = (id: string, title: string, rule: string) => `---\nid: ${id}\ntitle: ${title}\nstatus: proposed\n---\n\n${title}.\n\n## Acceptance criteria\n\n- **A1** ${rule}\n  - verify: test\n`;

async function start() {
  await initParsers();
  const s = await shop();
  s.write("src/price.js", PRICE("0", "0"));
  s.git("add", "-A");
  s.git("commit", "-qm", "price");
  const main = s.git("rev-parse", "--abbrev-ref", "HEAD").toString().trim();
  const commit = (m: string) => (s.git("add", "-A"), s.git("commit", "-qm", m));
  const found = async () => {
    await s.index();
    return s.using((db) => sharedCode(s.dir, db, baseOf(s.dir).sha));
  };
  return { s, main, commit, found };
}

test("shared: two branches put together that both changed one function, until a test is written since", async () => {
  const { s, main, commit, found } = await start();
  s.git("checkout", "-qb", "tax", main);
  s.write("reqs/R-101-tax.md", REQ("R-101", "Tax is added", "A price includes tax"));
  s.write("src/price.js", PRICE("base * 0.2", "0"));
  commit("tax");
  s.git("checkout", "-qb", "sale", main);
  s.write("reqs/R-102-sale.md", REQ("R-102", "Sale prices", "A sale takes five off"));
  commit("words first");
  s.write("src/price.js", PRICE("0", "5"));
  commit("sale");
  assert.deepEqual(await found(), [], "one feature meets nothing");
  s.git("checkout", "-qb", "both", main);
  s.git("merge", "-q", "--no-ff", "--no-edit", "tax");
  s.git("merge", "-q", "--no-ff", "--no-edit", "sale");
  const [x, ...more] = await found();
  assert.equal(more.length, 0);
  assert.deepEqual([x.sides.map((a) => a[0].id), x.fns.map((f) => `${f.name} ${f.at}`), x.since], [["R-101", "R-102"], ["price src/price.js:1"], []]);
  assert.match(sharedSays(x), /each was built without the other\. No test has been written since/);
  assert.deepEqual(x.names, ["tax", "sale"], "the commit that brought the code");
  s.write("test/both.test.js", 'import { test } from "node:test";\nimport { price } from "../src/price.js";\ntest("both apply", () => { price({ price: 1, name: "a" }); });\n');
  await s.index();
  const view = await s.using((db) => changeView(s.dir, db));
  assert.deepEqual([view.notCommitted, view.shared[0].since], [["test/both.test.js"], []]);
  assert.match(renderChange(view), /test\/both\.test\.js has changes that aren't committed: what it tries together is counted once it is/);
  rmSync(join(s.dir, "test/both.test.js"));
  s.write("test/setup2.js", "export const item = { name: 'a', price: 1 };\n");
  commit("a helper isn't a test");
  assert.deepEqual((await found())[0].since, []);
  s.write("test/price.test.js", 'import { test } from "node:test";\ntest("a sale price with tax", () => {});\n');
  commit("together");
  assert.deepEqual((await found())[0].since, ["test/price.test.js"]);
});

test("shared: lines a merge had to settle still say whose they were", async () => {
  const { s, main, commit, found } = await start();
  for (const [branch, id, tax] of [["tax", "R-101", "base * 0.2"], ["duty", "R-102", "base * 0.1"]]) {
    s.git("checkout", "-qb", branch, main);
    s.write(`reqs/${id}-${branch}.md`, REQ(id, branch, `A price includes ${branch}`));
    s.write("src/price.js", PRICE(tax, "0"));
    commit(branch);
  }
  s.git("checkout", "-qb", "both", main);
  s.git("merge", "-q", "--no-ff", "--no-edit", "tax");
  assert.throws(() => s.git("merge", "-q", "--no-ff", "--no-edit", "duty"));
  s.write("src/price.js", PRICE("base * 0.3", "0"));
  commit("both");
  assert.deepEqual((await found()).map((x) => [x.sides.map((a) => a[0].id), x.fns.map((f) => f.name)]), [[["R-101", "R-102"], ["price"]]]);
});

test("shared: nothing is said of one feature in several commits, of different functions, or of a branch with no words of its own", async () => {
  const { s, main, commit, found } = await start();
  s.git("checkout", "-qb", "tax", main);
  s.write("reqs/R-101-tax.md", REQ("R-101", "Tax", "A price includes tax"));
  s.write("src/price.js", PRICE("base * 0.2", "0"));
  commit("tax");
  s.write("reqs/R-101-tax.md", REQ("R-101", "Tax", "A price includes tax and says so"));
  s.write("src/price.js", PRICE("base * 0.2", "1"));
  commit("more of it");
  assert.deepEqual(await found(), []);
  s.git("checkout", "-qb", "label", main);
  s.write("reqs/R-102-label.md", REQ("R-102", "Labels", "A label is in capitals"));
  s.write("src/price.js", PRICE("0", "0").replace("return item.name;", "return item.name.toUpperCase();"));
  commit("label");
  s.git("checkout", "-qb", "tidy", main);
  s.write("src/price.js", PRICE("0", "0 * 1"));
  commit("no words");
  s.git("checkout", "-qb", "both", main);
  s.git("merge", "-q", "--no-ff", "--no-edit", "label");
  s.git("merge", "-q", "--no-ff", "--no-edit", "tax");
  assert.deepEqual(await found(), [], "label and price are different functions");
  // two features one after the other, each with its words and code
  s.git("checkout", "-qb", "line", main);
  s.write("reqs/R-101-tax.md", REQ("R-101", "Tax", "A price includes tax"));
  s.write("src/price.js", PRICE("base * 0.2", "0"));
  commit("tax");
  s.write("reqs/R-102-sale.md", REQ("R-102", "Sale", "A sale takes five off"));
  s.write("src/price.js", PRICE("base * 0.2", "5"));
  commit("sale");
  const [x] = await found();
  assert.deepEqual([x.sides.map((a) => a[0].id), x.since], [["R-101", "R-102"], null]);
  assert.match(sharedSays(x), /one after the other/);
});

test("shared: a test written since counts for what it reaches, by its address or by name", async () => {
  const { s, main, commit, found } = await start();
  const APP = (fee: string, off: string) => `const express = require("express");
const app = express();
app.post("/items/:id/covered", covered);
app.post("/items/:id/done", done);
function covered(req, res) {
  const fee = ${fee};
  const item = req.params.id;
  const off = ${off};
  res.json({ item, fee, off });
}
function done(req, res) {
  const fee = ${fee};
  const item = req.params.id;
  const off = ${off};
  res.json({ done: item, fee, off });
}
module.exports = app;
`;
  s.git("checkout", "-qb", "ground", main);
  s.write("src/app2.js", APP("0", "0"));
  commit("ground");
  for (const [branch, id, fee, off] of [["fees", "R-101", "1", "0"], ["offs", "R-102", "0", "5"]]) {
    s.git("checkout", "-qb", branch, "ground");
    s.write(`reqs/${id}-${branch}.md`, REQ(id, branch, `It has ${branch}`));
    s.write("src/app2.js", APP(fee, off));
    commit(branch);
  }
  s.git("checkout", "-qb", "both", "ground");
  s.git("merge", "-q", "--no-ff", "--no-edit", "fees");
  s.git("merge", "-q", "--no-ff", "--no-edit", "offs");
  s.write("test/both.test.js", 'const { test } = require("node:test");\nconst post = (path) => fetch("http://localhost:1" + path, { method: "POST" });\ntest("covered, with both", async () => {\n  await post(`/items/${1}/covered`);\n});\n');
  commit("together");
  const [x] = await found();
  assert.deepEqual(x.fns.map((f) => [f.name, f.tried]), [["covered", true], ["done", false]]);
  assert.match(sharedSays(x), /in test\/both\.test\.js, but none was found that tries “done”\./);
  assert.equal(settledByTests(x), false);
  s.write("test/both.test.js", 'const { test } = require("node:test");\nconst post = (path) => fetch("http://localhost:1" + path, { method: "POST" });\nconst finish = () => post("/items/1/done");\ntest("covered, then done", async () => {\n  await post(`/items/${1}/covered`);\n  await finish();\n});\n');
  commit("and done");
  assert.equal(settledByTests((await found())[0]), true, "through a helper too");
});

test("shared: work built on top of the other, and merged after, isn't said to be built without it; what it goes on with counts as trying both", async () => {
  const { s, main, commit, found } = await start();
  const feature = (branch: string, from: string, id: string, rule: string, code: string, test = "") => {
    s.git("checkout", "-qb", branch, from);
    s.write(`reqs/${id}-x.md`, REQ(id, id, rule));
    s.write("src/price.js", code);
    if (test) s.write("test/more.test.js", `import { test } from "node:test";\nimport { price } from "../src/price.js";\ntest("${test}", () => { price({ price: 1, name: "a" }); });\n`);
    commit(branch);
  };
  feature("tax", main, "R-101", "A price includes tax", PRICE("base * 0.2", "0"));
  feature("sale", main, "R-102", "A sale takes five off", PRICE("0", "5"));
  s.git("checkout", "-qb", "both", main);
  for (const b of ["tax", "sale"]) s.git("merge", "-q", "--no-ff", "--no-edit", b);
  feature("round", "both", "R-103", "A name is cut at nine letters", PRICE("base * 0.2", "5").replace("item.name.trim()", "item.name.trim().slice(0, 9)"));
  s.git("checkout", "-q", "both");
  s.git("merge", "-q", "--no-ff", "--no-edit", "round");
  const says = async () => (await found()).map((x) => [x.sides.map((a) => a[0].id).join("+"), x.since === null]);
  assert.deepEqual(await says(), [["R-101+R-102", false], ["R-101+R-103", true], ["R-102+R-103", true]]);
  assert.deepEqual((await found())[0].since, []);
  feature("tax-more", "both", "R-101", "A price includes tax, except on Sundays", PRICE("base * 0.25", "5").replace("item.name.trim()", "item.name.trim().slice(0, 9)"), "no tax on Sundays");
  s.git("checkout", "-q", "both");
  s.git("merge", "-q", "--no-ff", "--no-edit", "tax-more");
  const [x] = await found();
  assert.deepEqual([x.since, x.tests], [["test/more.test.js"], []], "it reaches both, and is a test of its own rule");
});
