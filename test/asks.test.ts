/** The page for a change, by what was asked for: which rules, screens and open questions belong to which. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { asksOf } from "../src/shared.ts";
import { baseOf } from "../src/basetests.ts";
import { grouped } from "../src/asks.ts";
import { loadReqs } from "../src/reqs.ts";
import type { ScreenItem } from "../src/screens.ts";
import { shop } from "./helpers/shop.ts";

const req = (id: string, title: string, rules: string[], open: string[] = []) =>
  `---\nid: ${id}\ntitle: ${title}\nstatus: proposed\n---\n\n${title}.\n\n## Acceptance criteria\n\n${rules.map((r, i) => `- **A${i + 1}** ${r}\n  - verify: test\n`).join("")}${open.length ? `\n## Left open\n\n${open.map((o) => `- ${o}\n`).join("")}` : ""}`;
const shots = (states: Record<string, object>) => JSON.stringify({ screens: { "/cart": { states } } }, null, 2) + "\n";
const screen = (screen: string, asked: string[], verdict = "new") => ({ screen, subject: `web ${screen}`, asked, verdict }) as unknown as ScreenItem;

async function start() {
  const s = await shop();
  s.write("reqs/R-101-cart.md", req("R-101", "The cart", ["It lists what's in it"]));
  s.write("codeistory.shots.json", shots({ full: {} }));
  s.write("src/a.js", "export const a = 1;\n");
  const commit = (m: string) => (s.git("add", "-A"), s.git("commit", "-qm", m));
  commit("start");
  const main = s.git("rev-parse", "--abbrev-ref", "HEAD").toString().trim();
  const group = (screens: ScreenItem[] = []) => {
    const base = baseOf(s.dir);
    return grouped(s.dir, base.sha, loadReqs(s.dir).map((r) => ({ id: r.id, file: r.path!, leftOpen: r.leftOpen ?? [] })), screens);
  };
  return { s, main, commit, group };
}

test("asks: merged branches each get their rules, named screens and open questions, and a shared requirement is split by rule", async () => {
  const { s, main, commit, group } = await start();
  s.git("checkout", "-qb", "sale-prices", main);
  s.write("reqs/R-102-sale.md", req("R-102", "Sales", ["A sale takes five off", "It ends at midnight"], ["Nobody is told a sale ends. Should they be?"]));
  s.write("src/b.js", "export const b = 1;\n");
  s.write("src/sale.js", "export const line = 'On sale until midnight';\n");
  commit("Prices can go on sale");
  assert.equal(group(), null, "one thing asked for keeps the page as it is");
  s.git("checkout", "-qb", "save-cart", main);
  s.write("reqs/R-103-save.md", req("R-103", "Saving", ["A cart can be saved", "It can be opened again"]));
  s.write("reqs/R-101-cart.md", req("R-101", "The cart", ["It lists what's in it", "A saved cart says when it was saved"]));
  s.write("codeistory.shots.json", shots({ full: {}, saved: {} }));
  s.write("src/c.js", "export const c = 1;\n");
  s.write("src/save.js", "export const line = 'Save this cart';\n");
  commit("A cart can be saved for later");
  s.git("checkout", "-qb", "both", main);
  s.git("merge", "-q", "--no-ff", "--no-edit", "sale-prices");
  s.git("merge", "-q", "--no-ff", "-m", "Merge pull request #7 from someone/save-cart\n\nSave a cart for later", "save-cart");
  s.write("reqs/R-103-save.md", req("R-103", "Saving", ["A cart can be saved", "It can be opened again"], ["A saved cart keeps a sale price that ended. Should it?"]));
  s.write("codeistory.shots.json", shots({ full: {}, saved: {}, "saved, on sale": {} }));
  commit("they work together");
  const g = group([screen("/cart · saved", ["R-102", "R-103"]), screen("/cart · saved, on sale", ["R-102"]), screen("/sale", ["R-102"]), screen("/other", ["R-999"]), screen("/loose", [])])!;
  assert.deepEqual(g.asks.map((a) => a.title), ["Prices can go on sale", "Save a cart for later"], "the pull request's title before the commit's");
  assert.deepEqual(g.asks.map((a) => a.reqs), [["R-102"], ["R-103", "R-101"]]);
  assert.deepEqual(g.screens["web /cart · saved"], { ask: 1, req: "R-103", too: [] }, "who named the state wanted it seen");
  assert.equal(g.screens["web /cart · saved, on sale"].ask, -1, "named once they met");
  assert.deepEqual(g.screens["web /sale"], { ask: 0, req: "R-102", too: [] });
  const now = (came: string[]) => group([{ ...screen("/cart", ["R-102", "R-103"], "changed"), came }])!.screens["web /cart"];
  assert.deepEqual(now(["Save this cart"]), { ask: 1, req: "R-103", too: [] }, "whose words it says now");
  assert.deepEqual(now(["Save this cart", "On sale until midnight"]), { ask: 0, req: "R-102", too: [1] }, "both changed it");
  assert.equal(now(["Something else"]).ask, 0);
  assert.equal(g.screens["web /other"], undefined, "never placed by a guess");
  assert.equal(g.screens["web /loose"], undefined);
  assert.equal(g.open["R-102\tNobody is told a sale ends. Should they be?"], 0);
  assert.equal(g.open["R-103\tA saved cart keeps a sale price that ended. Should it?"], -1, "it came up once they met");
});

test("asks: two features that reword one requirement: it's shown under the one that rewords it most, and named under the other", async () => {
  const { s, main, commit, group } = await start();
  s.git("checkout", "-qb", "one", main);
  s.write("reqs/R-101-cart.md", req("R-101", "The cart", ["It lists what's in it", "It shows a total", "It shows the tax"]));
  s.write("src/b.js", "export const b = 1;\n");
  commit("The cart adds up");
  s.git("checkout", "-qb", "two", main);
  s.write("reqs/R-101-cart.md", req("R-101", "The cart", ["It lists what's in it"]).replace(/$/, "- **A4** It can be emptied\n  - verify: test\n"));
  s.write("reqs/R-104-empty.md", req("R-104", "Emptying", ["It asks first"]));
  s.write("src/c.js", "export const c = 1;\n");
  commit("The cart can be emptied");
  s.git("checkout", "-qb", "both", main);
  s.git("merge", "-q", "--no-ff", "--no-edit", "one");
  assert.throws(() => s.git("merge", "-q", "--no-ff", "--no-edit", "two"));
  s.write("reqs/R-101-cart.md", req("R-101", "The cart", ["It lists what's in it", "It shows a total", "It shows the tax", "It can be emptied"]));
  commit("both");
  const g = group()!;
  assert.deepEqual(g.asks, [
    { title: "The cart adds up", rules: ["R-101/A2", "R-101/A3"], reqs: ["R-101"], also: [] },
    { title: "The cart can be emptied", rules: ["R-101/A4", "R-104/title", "R-104/outcome", "R-104/A1"], reqs: ["R-104"], also: [{ req: "R-101", criteria: ["A4"] }] },
  ]);
});

test("asks: a branch merged again, or work that goes on with its rules, keeps what the ask was called", async () => {
  const { s, main, commit, group } = await start();
  s.git("checkout", "-qb", "save-cart", main);
  s.write("reqs/R-103-save.md", req("R-103", "Saving", ["A cart can be saved"]));
  s.write("src/c.js", "export const c = 1;\n");
  commit("A cart can be saved for later");
  s.git("checkout", "-qb", "sale", main);
  s.write("reqs/R-102-sale.md", req("R-102", "Sales", ["A sale takes five off"]));
  s.write("src/b.js", "export const b = 1;\n");
  commit("Prices can go on sale");
  s.git("checkout", "-qb", "both", main);
  for (const b of ["save-cart", "sale"]) s.git("merge", "-q", "--no-ff", "--no-edit", b);
  s.write("names.txt", "seen together");
  commit("tried together");
  s.git("checkout", "-qb", "save-more");
  for (const n of [2, 3]) {
    s.write("reqs/R-103-save.md", req("R-103", "Saving", ["A cart can be saved, and named" + (n === 3 ? " twice" : ""), "It says when"]));
    s.write("src/c.js", `export const c = ${n};\n`);
    commit(`more of it ${n}`);
  }
  s.git("checkout", "-q", "both");
  s.git("merge", "-q", "--no-ff", "--no-edit", "save-more");
  assert.deepEqual(group()!.asks.map((a) => a.title), ["A cart can be saved for later", "Prices can go on sale"]);
  assert.equal(asksOf(s.dir, main)!.whose("names.txt", (t) => t.includes("together")), "joined", "having it isn't bringing it");
});
