/** The page for a change, as a person has it: opened in a browser, read and clicked. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderChange } from "../src/change.ts";
import * as R from "../src/reqs.ts";
import { change } from "./helpers/screens.ts";
import { noBrowser, open } from "./helpers/browser.ts";

const READY = '!!document.querySelector(".settle")';

test("page: many screens are small; one opens to be answered, keeps its place, and all can be agreed to", { skip: noBrowser() }, async () => {
  const s = await change();
  for (const p of ["index", "items", "remove"]) s.edit(`pages/${p}.tsx`, "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/": [10, 90], "/items": [10, 120], "/remove": [10, 200] });
  // all three under one heading
  s.edit(s.REQ, "  - screen /remove", "  - screen /remove\n  - screen /\n  - screen /items");
  s.edit("reqs/shop/R-002-list.md", "  - screen /items", "  - screen /nothing");
  s.edit(s.REQ, "answers 403", "answers 403 now");
  await s.index();
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", `${READY} && document.querySelectorAll(".tile").length === 3`);
    assert.match(await p.text(".settle"), /to agree to/);
    const order = await p.text(".tile b");
    assert.equal(await p.text(".chg[data-screen]"), "", "none is open yet");
    assert.match(await p.text(".answer"), /Agree to all 3 You've opened none of them/);
    await p.click(".tile", "/items");
    assert.match(await p.text(".answer"), /You've opened 1 of them/);
    await p.click(".chg[data-screen] button", "Agree");
    await p.wait("the answer", 'document.querySelectorAll(".tile.done").length === 1');
    assert.equal(await p.text(".tile b"), order, "an answered one stays where it was");
    assert.match(await p.text(".tile.done"), /\/items .*agreed/);
    await p.click("button", "Agree to all 2");
    await p.wait("the rest", 'document.querySelectorAll(".tile.done").length === 3');
    assert.deepEqual((await s.view()).screens.items.map((i) => i.state), ["agreed", "agreed", "agreed"]);
  } finally {
    await p.close();
  }
});

test("page: Agree covers what's new; rules from before that nobody agreed to have a button of their own", { skip: noBrowser() }, async () => {
  const s = await change();
  const more = (id: string, text: string) => s.edit(s.REQ, "\n- **A1**", `\n- **${id}** ${text}\n  - verify: test\n- **A1**`);
  // a rule that reached the main branch without an answer
  s.git("checkout", "-q", "main");
  more("A8", "A deleted item is gone from every list.");
  s.git("commit", "-qam", "a rule nobody was asked about");
  s.git("checkout", "-q", "x");
  s.git("merge", "-q", "main");
  more("A9", "Deleting twice answers 404.");
  await s.index();
  s.shoot({ "/": [10, 10] });
  const words = async () => s.using((db) => R.loadReqs(s.dir)).length && (await s.view()).words.map((w) => [w.agreed, w.newAgreed, w.waiting.map((x) => x.id)]);
  assert.deepEqual(await words(), [[false, false, ["A8"]]]);
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", READY);
    assert.match(await p.text(".change"), /Agree covers what's new here\. The rule from before is folded above, with a button of its own/);
    assert.doesNotMatch(await p.text(".change"), /gone from every list/, "folded");
    await p.click(".answer button.primary", "Agree");
    await p.wait("the answer", '/You\'ve agreed to what\'s new here/.test(document.querySelector(".change").innerText)');
    assert.deepEqual(await words(), [[false, true, ["A8"]]]);
    const v = await s.view();
    assert.deepEqual([v.open, v.openBefore, v.openOlder], [1, 0, 1], "only the one from before waits");
    assert.match(await p.text(".settle"), /older rules in 1 requirement/);
    await p.click("summary", "1 rule already on main that nobody has agreed to");
    await p.click("button", "Agree to this rule from before");
    await p.wait("the older one", '!/from before/.test(document.querySelector(".change").innerText)');
    assert.deepEqual(await words(), [[true, true, []]]);
  } finally {
    await p.close();
  }
});

test("page: what you send back or decide is the builder's to finish, and never reads as yours to settle", { skip: noBrowser() }, async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403", "answers 403 now");
  s.write(s.REQ, `${readFileSync(join(s.dir, s.REQ), "utf8").trimEnd()}\n\n## Left open\n\n- Should it ask first?\n`);
  s.edit("pages/remove.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/remove": [10, 90] });
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", READY);
    assert.match(await p.text(".settle"), /^Nothing here is marked as having to be settled/);
    const fill = (near: string, words: string) => p.run(`(() => { const i = [...document.querySelectorAll("input.note")].find((x) => x.closest(".answer").parentElement.innerText.includes(${JSON.stringify(near)})); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event("input")); i.closest(".answer").querySelector("button:not(.primary)").click(); })()`);
    await fill("Should it ask first?", "Yes, ask first");
    await p.wait("the decision", '/Something you decided isn\'t built yet/.test(document.querySelector(".settle").innerText)');
    assert.match(await p.text(".settle"), /^Nothing here is left for you to settle before it goes out Not finished yet, for whoever builds it Something you decided/);
    assert.match(await p.text(".banner"), /Something you decided about this isn't built yet, so these rules may still change/);
    await p.run('document.querySelector(".chg[data-screen]").scrollIntoView()');
    await p.run(`(() => { const c = document.querySelector(".chg[data-screen]"); c.querySelector("input.note").value = "Too wordy"; c.querySelector("input.note").dispatchEvent(new Event("input")); [...c.querySelectorAll("button")].find((b) => b.innerText === "Not this").click(); })()`);
    await p.wait("the refusal", '/Something you sent back isn\'t put right yet/.test(document.querySelector(".settle").innerText)');
    await p.click(".settle .link", "Something you sent back");
    assert.ok(await p.run('(() => { const y = document.querySelector(\'[data-at="todo"]\').getBoundingClientRect().top; return y >= 0 && y < innerHeight; })()'), "it goes where it's listed");
    assert.match(await p.text(".banner"), /You sent back \/remove, which these rules are about/);
  } finally {
    await p.close();
  }
});

test("page: what you sent back comes first once it's different, beside how it was, with one button that says it's right", { skip: noBrowser() }, async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403", "answers 403 now");
  s.edit("pages/remove.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/remove": [null, 90] });
  await s.decide("/remove", "sent back", "Say why");
  assert.deepEqual((await s.view()).back, [], "nothing came back yet");
  s.edit("pages/remove.tsx", "New. ", "Because. ");
  await s.index();
  s.shoot({ "/remove": [null, 160] });
  const v = await s.view();
  assert.deepEqual(v.back.map((b) => [b.kind, b.name, b.asked, !!b.picture]), [["screen", "/remove", ["Say why"], true]]);
  assert.match(renderChange(v), /Back to check, by whoever answered it before\n {2}\? \/remove .* sent it back, and it's different now\n {6}asked for: “Say why”/);
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", READY);
    assert.match(await p.text(".settle"), /^Back for you to check \/remove .* sent it back, and it's different now\. “Say why” Nothing else here is marked/);
    await p.click(".settle .link", "/remove");
    assert.match(await p.text(".chg[data-screen]"), /When you answered Now/);
    assert.ok(await p.run('[...document.querySelectorAll(".chg[data-screen] img")].length === 2'));
    await p.wait("both pictures", '[...document.querySelectorAll(".chg[data-screen] img")].every((i) => i.complete && i.naturalWidth > 0)');
    await p.click(".chg[data-screen] button", "Yes, it's right now");
    await p.wait("the answer", '!/Back for you/.test(document.querySelector(".settle").innerText)');
    const after = await s.view();
    assert.deepEqual([after.screens.items[0].state, after.screens.items[0].asks, after.todos.filter((t) => !t.done), after.back], ["agreed", [], [], []]);
  } finally {
    await p.close();
  }
});

test("page: agreeing while what you asked for is still to do says so, and keeps it on the list", { skip: noBrowser() }, async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403", "answers 403 now");
  s.edit("pages/remove.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/remove": [10, 90] });
  await s.decide("/remove", "sent back", "Say why");
  s.edit("pages/remove.tsx", "New. ", "Because. ");
  await s.index();
  s.shoot({ "/remove": [10, 160] });
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", READY);
    await p.click(".chg[data-screen] button", "Agree, but that's still to do");
    await p.wait("the answer", '/Still to do: “Say why”/.test(document.querySelector(".chg[data-screen]").innerText)');
    assert.deepEqual((await s.view()).screens.items.map((i) => [i.state, i.asks]), [["agreed", ["Say why"]]]);
  } finally {
    await p.close();
  }
});

test("page: rules that came after you agreed to the rest are told apart, and shown against what you agreed to", { skip: noBrowser() }, async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403", "answers 403 now");
  await s.index();
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  assert.deepEqual((await s.view()).back, []);
  s.edit(s.REQ, "answers 403 now", "answers 403 at once");
  s.edit(s.REQ, "\n- **A1**", "\n- **A9** Deleting twice answers 404.\n  - verify: test\n- **A1**");
  await s.index();
  // the one that was agreed is shown against what was agreed, not against the main branch
  const twice = (await s.view()).words[0].since;
  assert.deepEqual(twice.map((x) => [x.id, x.reworded]), [["A9", false], ["A1", true]]);
  assert.deepEqual(twice[1].words.filter((x) => x.op !== "=").map((x) => x.op + x.t.trim()), ["-now", "+at once"]);
  s.edit(s.REQ, "answers 403 at once", "answers 403 now");
  await s.index();
  const v = await s.view();
  assert.deepEqual(v.words[0].since.map((x) => [x.id, x.reworded]), [["A9", false]]);
  assert.deepEqual(v.back.map((b) => [b.kind, b.at, b.why]), [["words", "R-001", "New or reworded since it was agreed: A9"]]);
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the page", READY);
    assert.match(await p.text(".change"), /You agreed to these rules before\. What's new or reworded since then: A9\. The rest is as you agreed to it\./);
    assert.match(await p.text(".chg.rule .tag2"), /New since you agreed/);
    assert.match(await p.text(".chg.rule .tag2"), /Agreed before/);
  } finally {
    await p.close();
  }
});
