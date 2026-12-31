/** End-to-end flows (#32): from an entry point through the code, with honest edges. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

async function fixture() {
  const r = mkdtempSync(join(tmpdir(), "cis-e2e-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "shop", workspaces: ["apps/*", "packages/*"] }));
  write(r, "apps/api/package.json", JSON.stringify({ name: "api", dependencies: { express: "4", "@shop/money": "*" } }));
  write(
    r,
    "apps/api/src/server.ts",
    [
      "import express from 'express';",
      "import { checkout } from './checkout';",
      "const app = express();",
      "app.post('/checkout', async (req, res) => {",
      "  if (!req.body) return res.status(400).end();",
      "  const order = await checkout(req.body, (x) => x);",
      "  res.json(order);",
      "});",
      "",
    ].join("\n"),
  );
  write(
    r,
    "apps/api/src/checkout.ts",
    [
      "import { db } from './db';",
      "import { format } from '@shop/money';",
      "export async function checkout(cart, done) {",
      "  validate(cart);",
      "  done(cart);",
      "  const total = price(cart);",
      "  await db.query('insert');",
      "  await fetch('https://pay.example');",
      "  mystery(cart);",
      "  return format(total);",
      "}",
      "function validate(cart) { if (!cart.items) throw new Error('empty'); }",
      "function price(cart) { return discount(cart); }",
      "function discount(cart) { return deeper(cart); }",
      "function deeper(cart) { return price(cart); }",
      "",
    ].join("\n"),
  );
  write(r, "apps/api/src/db.ts", "import { Pool } from 'pg';\nexport const db = new Pool();\n");
  write(r, "packages/money/package.json", JSON.stringify({ name: "@shop/money", main: "dist/index.js" }));
  write(r, "packages/money/src/index.ts", "export function format(n) { return String(n); }\n");
  await build(r);
  return r;
}

test("an entry's flow expands calls, collapses past the depth, and marks what it can't follow", async () => {
  const r = await fixture();
  const db = connect(r);
  const entry = views.entryRows(db, "api").find((e) => e.label === "POST /checkout")!;
  assert.ok(entry, "the route is an entry point");
  const e = (await e2eFlow(r, db, entry as any, 2, 60))!;
  const text = renderE2E(e);
  db.close();

  assert.match(text, /^POST \/checkout   /, "an inline handler is just the entry: no '→ inline handler'");
  assert.match(text, /if !req\.body\s+→ return res\.status\(400\)\.end\(\)/);
  assert.match(text, /▾ checkout\(\)/, "the handler's call is expanded");
  assert.match(text, /▾ validate\(\)/, "depth 2: checkout's own calls expand too");
  assert.match(text, /db\.query\(\) ⇢ database/, "db comes from a module that wraps pg");
  assert.match(text, /fetch\(\) ⇢ http/);
  assert.match(text, /▾ format\(\)\s+packages\/money\/src\/index\.ts:1/, "a workspace package's code is followed");
  assert.match(text, /\?mystery\(\)/, "an unresolved call is shown, not guessed");
  assert.doesNotMatch(text, /\?done\(\)/, "a parameter is a callback, not unknown code");
  assert.match(text, /▸ discount\(\)/, "past the depth: collapsed");
  assert.deepEqual(e.boundaries, ["database", "http"]);
  assert.deepEqual(e.unknown, ["mystery"]);
});

test("recursion and repeats show as a link back, not an endless chain", async () => {
  const r = await fixture();
  const db = connect(r);
  const entry = views.entryRows(db, "api").find((e) => e.label === "POST /checkout")!;
  const e = (await e2eFlow(r, db, entry as any, 6, 200))!;
  const text = renderE2E(e);
  db.close();
  assert.match(text, /▾ deeper\(\)/);
  assert.match(text, /↺ price\(\)/, "deeper() calls price() again: shown as a repeat");
});

test("typed parameters (#7): an aliased database session leaves the code; a repo class's method resolves", async () => {
  const { typeHead } = await import("../src/flow.ts");
  assert.equal(typeHead("Annotated[Session, Depends(get_db)]"), "Session");
  assert.equal(typeHead(": Optional[UserRepo]"), "UserRepo");
  assert.equal(typeHead("Repo | None"), "Repo");
  assert.equal(typeHead("Promise<Db>"), "Db");
  assert.equal(typeHead("str"), null);

  const r = mkdtempSync(join(tmpdir(), "cis-e2e-types-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "app/__init__.py", "");
  write(r, "app/deps.py", "from typing import Annotated\nfrom sqlmodel import Session\nSessionDep = Annotated[Session, Depends(get_db)]\n");
  write(r, "app/repo.py", "class UserRepo:\n    def save(self, user):\n        return user\n");
  write(
    r,
    "app/routes.py",
    [
      "from fastapi import APIRouter",
      "from app.deps import SessionDep",
      "from app.repo import UserRepo",
      "router = APIRouter()",
      "@router.delete('/items/{id}')",
      "def delete_item(session: SessionDep, repo: UserRepo, id: int):",
      "    item = session.get(id)",
      "    repo.save(item)",
      "    session.delete(item)",
      "",
    ].join("\n"),
  );
  await build(r);
  const db = connect(r);
  const entry = views.entryRows(db, "").find((e) => /delete/i.test(e.label) || /delete_item/.test(String((e as any).fid ?? (e as any).name)))!;
  assert.ok(entry, "the route is an entry point");
  const text = renderE2E((await e2eFlow(r, db, entry as any, 2, 60))!);
  db.close();
  assert.match(text, /session\.get\(\) ⇢ database/, "SessionDep → Annotated[Session] → sqlmodel");
  assert.match(text, /session\.delete\(\) ⇢ database/);
  assert.match(text, /▾ repo\.save\(\)/, "a method on a repo class is followed");
  assert.match(text, /▾ UserRepo\.save\(\)\s+app\/repo\.py:2/);
});

/** A React app: a screen that only passes on to its parts, one that acts through handlers, and one that only draws. */
async function reactFixture(extra: Record<string, string> = {}) {
  const r = mkdtempSync(join(tmpdir(), "cis-parts-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "quiz", dependencies: { "expo-router": "4", react: "19" } }),
    "app/quiz.tsx": [
      "import { Quiz } from '../src/Quiz';",
      "import { Heading } from '../src/Heading';",
      "import { Provider } from 'somewhere';",
      "export default function QuizScreen() {",
      "  return <Provider><Heading title='Quiz' /><Quiz size={3} /></Provider>;",
      "}",
    ].join("\n"),
    "src/Heading.tsx": [
      "export function Heading({ title, onPress }) {",
      "  return <Pressable onPress={() => { buzz(); onPress(); }}><Text>{shout(title)}</Text></Pressable>;",
      "}",
      "function shout(s) { return s.toUpperCase(); }",
      "function buzz() {}",
    ].join("\n"),
    "src/Quiz.tsx": [
      "import { useState } from 'react';",
      "import { score } from './score';",
      "import { Heading } from './Heading';",
      "export function Quiz({ size }) {",
      "  const [n, setN] = useState(0);",
      "  const onAnswer = (right) => {",
      "    setN(score(n, right));",
      "  };",
      "  if (n > size) return <Heading title='Done' />;",
      "  return <Answers onPick={onAnswer} />;",
      "}",
      "function Answers({ onPick }) {",
      "  return <Pressable onPress={() => onPick(true)} />;",
      "}",
    ].join("\n"),
    "src/score.ts": ["export function score(n, right) {", "  if (!right) return n;", "  return n + 1;", "}"].join("\n"),
    ...extra,
  };
  for (const [f, text] of Object.entries(files)) write(r, f, text + "\n");
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]);
  await build(r);
  const db = connect(r);
  const flows = (await import("../src/reqs.ts")).flowsOfRepo(db);
  return { r, db, entry: flows.find((f) => f.path === "app/quiz.tsx")!.entry };
}

test("React: a component is followed from where it's shown, down to what its handlers call", async () => {
  const { r, db, entry } = await reactFixture();
  const f = (await e2eFlow(r, db, entry, 3, 120))!;
  const text = renderE2E(f);
  assert.match(text, /▾ Quiz\(\) {2}src\/Quiz\.tsx:4/);
  assert.match(text, /defines ▾ onAnswer\(\)/);
  assert.match(text, /▾ score\(\) {2}src\/score\.ts:1/, "what a tap ends up doing is on the screen's flow");
  assert.doesNotMatch(text, /[▾▸↺?] ?<?(Heading|Provider|Answers)/, "what only draws or passes a tap on isn't, nor what isn't this repo's");
  assert.deepEqual(f.unknown, []);
  assert.deepEqual(f.drawn.map((x) => `${x.path}:${x.start}`).sort(), ["src/Heading.tsx:1", "src/Heading.tsx:4", "src/Heading.tsx:5", "src/Quiz.tsx:12"], "kept, for a rule to cite");
  const plain = (await import("../src/e2e.ts")).e2eFlowSync(r, db, entry, 3, 120, false)!;
  assert.equal(plain.followed, false);
  assert.doesNotMatch(renderE2E(plain), /Quiz\(\) {2}src/);
});

test("React: the parts of a screen share the room, so a big first one doesn't hide the rest; one that shows itself ends", async () => {
  const big = ["export function Big() {", "  useEffect(() => { go(); }, []);", ...Array.from({ length: 60 }, (_, i) => `  if (a${i}) b${i}();`), "  return <Big />;", "}"].join("\n");
  const { r, db, entry } = await reactFixture({
    "src/Big.tsx": big,
    "app/quiz.tsx": "import { Big } from '../src/Big';\nimport { Quiz } from '../src/Quiz';\nexport default function QuizScreen() {\n  return <View><Big /><Quiz size={3} /></View>;\n}",
  });
  const text = renderE2E((await e2eFlow(r, db, entry))!);
  assert.match(text, /▾ Big\(\)/);
  assert.match(text, /▸ <Quiz>|▾ Quiz\(\)/, "at least named, to be opened");
  assert.match(text, /↺ <Big>/);
  const deep = renderE2E((await e2eFlow(r, db, entry, 3, 200))!);
  assert.match(deep, /▾ Quiz\(\)/);
});

test("React: a rule can cite a component's handler and one that only draws; an agreement from before still holds", async () => {
  const { r, db, entry } = await reactFixture();
  const reqs = await import("../src/reqs.ts");
  const flow = reqs.flowsOfRepo(db).find((f) => f.path === "app/quiz.tsx")!;
  const draft = (at: string[]) => reqs.recordDrafts(r, db, entry.app, { reqs: [{ title: "Answer a quiz", outcome: "Someone answers.", flows: [flow.name], criteria: [{ text: "A right answer counts one.", verify: "code", at }] }] });
  assert.match(draft(["package.json:1"]).errors.join(), /isn't inside a function on its flows/);
  assert.deepEqual(draft(["src/score.ts:2-3", "src/Quiz.tsx:6-8", "src/Heading.tsx:2"]).errors, []);
  // agreed to before flows went into components: the hash of the screen alone
  const req = reqs.loadReqs(r)[0];
  const info = reqs.flowInfo(r, db, flow.entry, new Map())!;
  assert.notEqual(info.before(), info.hash);
  const { createHash } = await import("node:crypto");
  const kept = (h: string) => createHash("sha1").update(h).digest("hex").slice(0, 16);
  req.status = "confirmed";
  req.confirmed = { date: "2026-01-01", hash: kept(info.before()) };
  reqs.saveReq(r, req);
  assert.equal(reqs.coverage(r, db).reqs[0].drift, false, "a better map isn't a change to the app");
  req.confirmed = { date: "2026-01-01", hash: kept(info.hash) };
  reqs.saveReq(r, req);
  assert.equal(reqs.coverage(r, db).reqs[0].drift, false);
  write(r, "src/score.ts", "export function score(n, right) {\n  if (!right) return n;\n  return n + 2;\n}\n");
  await build(r);
  const after = connect(r);
  assert.equal(reqs.coverage(r, after).reqs[0].drift, true, "what the screen's part does is part of what was agreed");
});
