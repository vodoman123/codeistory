/** The change in plain words: what's handed over, what's kept, and what happens when Claude Code can't. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { explain, explained, findingsOf, promptFor, unfoundIn } from "../src/explain.ts";
import { refreshApi } from "../src/api.ts";
import { change } from "./helpers/screens.ts";
import { noBrowser, open } from "./helpers/browser.ts";

/** A stand-in for Claude Code: keeps what it was given, and says what the test wants said. */
function fake(dir: string, says: string, name = "fake-claude") {
  const p = join(dir, ".codeistory", name);
  mkdirSync(join(dir, ".codeistory"), { recursive: true });
  writeFileSync(p, `#!/bin/sh\ncat > "${p}.in"\nprintf '%s\\n' "$@" > "${p}.args"\npwd > "${p}.cwd"\n${says}\n`);
  chmodSync(p, 0o755);
  return p;
}
const answer = (result: string) => `cat <<'X'\n${JSON.stringify({ type: "result", is_error: false, result, usage: { input_tokens: 10, output_tokens: 5 }, modelUsage: { "some-model": {} } })}\nX`;

async function changed() {
  const s = await change();
  s.edit("pages/index.tsx", "Welcome", "Hello");
  s.edit(s.REQ, "answers 403", "answers 403 now");
  await s.index();
  s.shoot({ "/": [10, 90] }, undefined, { "/": [["Welcome"], ["Hello"]] });
  await s.using((db) => refreshApi(s.dir, db));
  return s;
}

test("explain: it gets the findings and what was asked for, in an empty folder with no tools; the words are kept", async () => {
  const s = await changed();
  const bin = fake(s.dir, answer("The first page now says “Hello”. It also says “Free for ever”."));
  const v = await s.view();
  assert.equal(explained(s.dir, v).last, null, "nothing is written until somebody asks");
  const e = await explain(s.dir, v, "  A friendlier hello ", { ...process.env, CIS_CLAUDE: bin });
  const got = readFileSync(`${bin}.in`, "utf8"), args = readFileSync(`${bin}.args`, "utf8").split("\n");
  assert.match(got, /The owner asked for: "A friendlier hello"/);
  assert.match(got, /No longer says “Welcome”[^]*Now says “Hello”/);
  assert.equal(args[args.indexOf("--tools") + 1], "", "it can't open or run anything");
  assert.doesNotMatch(readFileSync(`${bin}.cwd`, "utf8"), new RegExp(s.dir), "it isn't started in the project");
  assert.equal(existsSync(readFileSync(`${bin}.cwd`, "utf8").trim()), false, "its folder is gone afterwards");
  assert.deepEqual([e.asked, e.tokens, e.model], ["A friendlier hello", 15, "some-model"]);
  assert.deepEqual(e.unfound, ["Free for ever"], "a quote nothing said is named");
  assert.equal(explained(s.dir, v).last!.old, false);
});

test("explain: an answer doesn't make the words old, a new difference does; names and notes aren't handed over", async () => {
  const s = await changed();
  await explain(s.dir, await s.view(), "", { ...process.env, CIS_CLAUDE: fake(s.dir, answer("Fine.")) });
  await s.decide("/", "sent back", "Zanzibar please");
  const v = await s.view();
  assert.equal(v.screens.items[0].state, "sent back");
  assert.doesNotMatch(findingsOf(v), /Zanzibar|sent back|waiting for an answer/);
  assert.equal(explained(s.dir, v).last!.old, false);
  s.edit("pages/index.tsx", "Hello", "Good day");
  await s.index();
  await s.using((db) => refreshApi(s.dir, db));
  s.shoot({ "/": [10, 120] }, undefined, { "/": [["Welcome"], ["Good day"]] });
  assert.equal(explained(s.dir, await s.view()).last!.old, true);
});

test("explain: lines of code stay here, and with nothing asked for it isn't told to guess", async () => {
  const s = await changed();
  const v = await s.view();
  const tests = [{ name: "a test", says: "", was: ["assert.ok(secretCheck())"], now: ["assert.ok(true)"] }];
  const f = findingsOf({ ...v, broken: [{ req: "R-001", title: "Remove", why: "its test was changed", because: ["A1"], ids: ["A1"], fresh: false, retested: true, tests, unagreed: null }] } as never);
  assert.match(f, /its test was changed/);
  assert.match(f, /Rules not proved yet by a test that passes\n  R-001 A1: /, "which ones, not only how many");
  assert.doesNotMatch(f, /secretCheck/);
  assert.match(promptFor("", f), /Nobody wrote down what the owner asked for[^]*Don't guess what was asked for/);
  assert.match(promptFor("", "x".repeat(70_000)), /cut off there/);
});

test("explain: words from a reworded rule count as found, before and after", () => {
  const f = "  A1: Cancelling [-24-]{+48+} hours before is free.";
  assert.deepEqual(unfoundIn("It said “Cancelling 24 hours before is free.” and says \"cancelling 48 hours before\", not “72 hours”.", "", f), ["72 hours"]);
});

test("explain: when Claude Code can't, it says why, and keeps nothing", async () => {
  const s = await changed();
  const v = await s.view(), run = (says: string) => explain(s.dir, v, "", { ...process.env, CIS_CLAUDE: fake(s.dir, says) });
  await assert.rejects(run("echo \"error: unknown option '--tools'\" >&2; exit 1"), /too old for this: update it/);
  await assert.rejects(run(`echo '{"type":"result","is_error":true,"result":"Please run /login"}'; exit 1`), /couldn't write it: Please run \/login/);
  await assert.rejects(run("echo hello"), /couldn't write it/);
  await assert.rejects(explain(s.dir, v, "", { ...process.env, CIS_CLAUDE: join(s.dir, "nothing-here") }), /couldn't write it/);
  assert.equal(explained(s.dir, v).last, null);
  // an old copy on PATH doesn't hide the newer one in its usual place
  const home = join(s.dir, "home"), path = join(s.dir, "bin");
  for (const [d, says] of [[path, "echo \"error: unknown option '--tools'\" >&2; exit 1"], [join(home, ".claude", "local"), answer("From the newer one.")]]) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "claude"), readFileSync(fake(s.dir, says)));
    chmodSync(join(d, "claude"), 0o755);
  }
  const { CIS_CLAUDE: _, ...env } = process.env;
  assert.equal((await explain(s.dir, v, "", { ...env, HOME: home, PATH: `${path}:/usr/bin:/bin` })).text, "From the newer one.");
});

test("explain: it waits until the API has been read, or the words would be out of date at once", async () => {
  const s = await changed();
  const v = await s.view();
  await assert.rejects(explain(s.dir, { ...v, api: { ...v.api, state: "old" } }, "", { ...process.env, CIS_CLAUDE: fake(s.dir, answer("Fine.")) }), /still being read/);
});

test("page: the change is said in plain words when asked, as text, and goes when the change moves on", { skip: noBrowser() }, async () => {
  const s = await changed();
  const bin = fake(s.dir, answer("One thing changed.\n\n- It says **Hello** <img src=x onerror=boom()>\n- That's all"));
  const p = await open(s.dir, "#change", bin);
  try {
    await p.wait("the change to be read", '!!document.querySelector("#asked-for") && !document.querySelector(".inwords button").disabled');
    assert.match(await p.text(".inwords"), /Not your code, pictures or anyone's answers/);
    await p.run('(function () { var t = document.querySelector("#asked-for"); t.value = "A friendlier hello"; t.oninput(); })()');
    await p.click(".inwords button", "Say it in plain words");
    await p.wait("the words", 'document.querySelectorAll(".inwords li").length === 2');
    assert.match(await p.text(".inwords"), /One thing changed\.[^]*It says Hello <img[^]*Written by AI/);
    assert.equal(await p.run('document.querySelectorAll(".inwords img").length'), 0);
    assert.match(readFileSync(`${bin}.in`, "utf8"), /A friendlier hello/);
  } finally {
    await p.close();
  }
  s.edit("pages/index.tsx", "Hello", "Good day");
  await s.index();
  await s.using((db) => refreshApi(s.dir, db));
  s.shoot({ "/": [10, 120] }, undefined, { "/": [["Welcome"], ["Good day"]] });
  const q = await open(s.dir, "#change", bin);
  try {
    await q.wait("the page", '!!document.querySelector(".inwords")');
    assert.match(await q.text(".inwords"), /before the latest changes[^]*Write it again/);
    assert.equal(await q.run('document.querySelectorAll(".inwords li").length'), 0);
  } finally {
    await q.close();
  }
});
