/** The changed code behind each rule, and what belongs to none: nothing may be left out. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { baseOf } from "../src/basetests.ts";
import { editSays, renderChange } from "../src/change.ts";
import { diffs, partsOf } from "../src/code.ts";
import { change } from "./helpers/screens.ts";
import { noBrowser, open } from "./helpers/browser.ts";

/** The shop, where /remove is made of a component that uses a helper, and hands another on by name. */
async function made() {
  const s = await change();
  s.git("checkout", "-q", "main");
  s.write("lib/words.ts", "export function warn(n: number) {\n  return `Sure about ${n}?`;\n}\n\nexport function lone() {\n  return 1;\n}\n\nexport const isOld = (n: number) => {\n  return n > 1;\n};\n");
  s.write("ui/Ask.tsx", 'import { isOld, warn } from "../lib/words";\nexport function Ask() {\n  return <p>{warn(2)} {[1, 2].filter(isOld).length}</p>;\n}\n');
  s.write("pages/remove.tsx", 'import { Ask } from "../ui/Ask";\nexport default function Remove() {\n  return <Ask />;\n}\n');
  s.write("app.css", "p { color: red }\n");
  s.git("add", "-A");
  s.git("commit", "-qm", "parts");
  s.git("checkout", "-q", "x");
  s.git("merge", "-q", "main");
  s.edit(s.REQ, "answers 403", "answers 403 now");
  return s;
}
const files = (at: { path: string }[] = []) => at.map((f) => f.path);

test("code: a rule has the changed code its screen runs, through components, calls and functions handed on", async () => {
  const s = await made();
  s.edit("lib/words.ts", "Sure about", "Really remove");
  s.edit("lib/words.ts", "n > 1", "n > 0");
  s.edit("lib/words.ts", "return 1;", "return 2;");
  s.edit("app.css", "red", "blue");
  s.write("notes.py", "x = 1\n");
  await s.index();
  const v = await s.view();
  assert.deepEqual(v.code.reqs["R-001"].map((f) => [f.path, f.plus, f.minus, f.also]), [["lib/words.ts", 2, 2, []]]);
  assert.deepEqual(v.code.rest.map((f) => [f.path, f.plus, f.minus]), [["app.css", 1, 1], ["lib/words.ts", 1, 1], ["notes.py", 1, 0]]);
  assert.match(renderChange(v), /code: lib\/words\.ts \+2 −2\n/);
  assert.match(renderChange(v), /Changed code that no rule here is about, as far as it can be read\n {2}· app\.css \+1 −1/);
});

test("code: every changed part is somewhere, and a file that's gone, isn't text or is a lock file is named", async () => {
  const s = await made();
  s.edit("ui/Ask.tsx", "<p>", "<p>Now: ");
  s.edit("lib/words.ts", "return 1;", "return 2;");
  s.edit("test/items.test.js", "403);", "403); // same");
  s.git("rm", "-q", "app.css");
  s.write("package-lock.json", "{}\n");
  s.write("a b.bin", "\0\0");
  await s.index();
  const base = baseOf(s.dir).sha;
  const v = await s.view();
  const shown = [...Object.values(v.code.reqs), ...Object.values(v.code.screens), v.code.rest].flat();
  for (const f of diffs(s.dir, base)) {
    const there = new Set(shown.filter((x) => x.path === f.path).flatMap((x) => x.parts));
    assert.ok(shown.some((x) => x.path === f.path), f.path);
    assert.deepEqual([...there].sort(), f.hunks.map((_, i) => i), f.path);
  }
  const why = Object.fromEntries(v.code.rest.map((f) => [f.path, f.why]));
  assert.deepEqual([why["app.css"], why["package-lock.json"], why["a b.bin"]], ["This file is gone.", "It's written by a package manager.", "It isn't text."]);
  assert.ok(!files(shown).some((p) => p.startsWith("reqs/")), "the rules are shown as words");
});

test("code: what two rules both run is said to be shared, and an unchanged rule's code is named as its", async () => {
  const s = await made();
  s.write("pages/items.tsx", 'import { Ask } from "../ui/Ask";\nexport default function Items() {\n  return <Ask />;\n}\n');
  s.edit("lib/words.ts", "Sure about", "Really remove");
  await s.index();
  let v = await s.view();
  assert.deepEqual(v.code.reqs["R-001"].map((f) => [f.path, f.also]), [["lib/words.ts", []]]);
  assert.deepEqual(v.code.rest.map((f) => [f.path, f.why]), [["pages/items.tsx", "Part of R-002 See your items, whose words didn't change."]]);
  s.edit("reqs/shop/R-002-list.md", "Every item", "Every single item");
  await s.index();
  v = await s.view();
  assert.deepEqual(v.code.reqs["R-001"].map((f) => [f.path, f.also]), [["lib/words.ts", ["R-002"]]]);
  assert.deepEqual(v.code.reqs["R-002"].map((f) => [f.path, f.also]), [["pages/items.tsx", []], ["lib/words.ts", ["R-001"]]]);
  assert.deepEqual(v.code.rest, []);
});

test("code: what a file's tests share goes with the rules they prove; a test no rule names doesn't", async () => {
  const s = await made();
  const text = readFileSync(join(s.dir, "test/items.test.js"), "utf8");
  s.write("test/items.test.js", `// shared by all\n${text.replace("403);", "403); // same")}\ntest("something else", () => {\n  assert.ok(true);\n});\n`);
  await s.index();
  s.run();
  s.read();
  const v = await s.view();
  const d = diffs(s.dir, baseOf(s.dir).sha).find((f) => f.path === "test/items.test.js")!;
  const lines = (at: typeof v.code.rest) => at.filter((f) => f.test).flatMap((f) => f.parts).flatMap((i) => d.hunks[i]).filter((l) => l.op === "+" && l.t.trim()).map((l) => l.t.trim());
  const [mine, rest] = [lines(v.code.reqs["R-001"] as typeof v.code.rest), lines(v.code.rest)];
  assert.equal(mine[0], "// shared by all");
  assert.ok(mine.some((l) => l.endsWith("// same")) && !mine.some((l) => /something else/.test(l)), mine.join("\n"));
  // the closing line may be the old test's: git can't tell two alike apart
  assert.deepEqual(rest.filter((l) => l !== "});"), ['test("something else", () => {', "assert.ok(true);"]);
});

test("code: lines are only given for the code the page was drawn from, and only for changed files", async () => {
  const s = await made();
  s.edit("lib/words.ts", "Sure about", "Really remove");
  await s.index();
  const { key } = (await s.view()).code;
  const base = baseOf(s.dir).sha;
  assert.deepEqual(partsOf(s.dir, base, key, "lib/words.ts")!.parts[0].filter((l) => l.op !== "=").map((l) => [l.op, l.old, l.now]), [["-", 2, null], ["+", null, 2]]);
  assert.equal(partsOf(s.dir, base, key, "codeistory.shots.json"), null);
  assert.equal(partsOf(s.dir, base, key, "../../etc/hosts"), null);
  s.edit("lib/words.ts", "Really", "Truly");
  assert.equal(partsOf(s.dir, base, key, "lib/words.ts"), null);
});

test("code: a changed test is said in words, by its checks", () => {
  const t = (was: string[], now: string[]) => editSays({ name: "R-002/A2 cancelled ones stay", says: "", was, now });
  assert.equal(t(["assert.ok(a);", "assert.ok(b);"], ["assert.ok(c);"]), "The test “cancelled ones stay” was changed: 2 checks taken out, 1 check put in.");
  assert.equal(t(["expect(a).toBe(1);"], []), "The test “cancelled ones stay” was changed: 1 check taken out, none put in.");
  assert.match(t(["const a = 1;"], ["const a = 2;"]), /no check was taken out or put in, but how it gets there changed/);
});

test("page: the code is closed until it's opened, then shows its lines, and stays open", { skip: noBrowser() }, async () => {
  const s = await made();
  s.edit("lib/words.ts", "Sure about", "Really <b>remove</b>");
  s.edit("app.css", "red", "blue");
  await s.index();
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", '!!document.querySelector(".settle")');
    assert.match(await p.text("details.code summary"), /See the code \(1 file\) \| Changed code that no rule here is about \(1 file\)/);
    assert.equal(await p.text(".codelines"), "", "closed");
    await p.click("details.code summary", "See the code");
    await p.wait("the lines", 'document.querySelectorAll(".codelines .came").length === 1');
    assert.match(await p.text(".codehead"), /lib\/words\.ts \+1 −1/);
    assert.match(await p.text(".codelines .came"), /Really <b>remove<\/b>/, "as text");
    await p.click(".answer button.primary", "Agree");
    await p.wait("the answer", '/✓ Agreed/.test(document.querySelector(".change").innerText)');
    await p.wait("still open", 'document.querySelectorAll(".codelines .came").length === 1');
  } finally {
    await p.close();
  }
});
