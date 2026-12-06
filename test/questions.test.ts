import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as Q from "../src/questions.ts";
import * as R from "../src/reqs.ts";

const USERS = [
  "from fastapi import APIRouter, HTTPException",
  "import crud",
  "router = APIRouter()",
  "",
  '@router.post("/signup")',
  "def register_user(session, user_in):",
  "    user = crud.get_user_by_email(session=session, email=user_in.email)",
  "    if user:",
  '        raise HTTPException(status_code=400, detail="The user with this email already exists")',
  "    user = crud.create_user(session=session, user_create=user_in)",
  "    return user",
  "",
  '@router.post("/private/users")',
  "def create_private_user(session, user_in):",
  "    return crud.make(session, user_in)",
  "",
].join("\n");

const REQ = [
  "---",
  "id: R-001",
  "title: Sign up",
  "status: confirmed",
  "flows:",
  "  - POST /signup",
  "---",
  "",
  "People create an account with their email.",
  "",
  "## Acceptance criteria",
  "",
  "- **A1** A taken email answers 400.",
  "  - verify: test",
  "",
].join("\n");

function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-questions-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries({ "users.py": USERS, "reqs/R-001-sign-up.md": REQ })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}

test("questions: races, open endpoints nothing describes and untested criteria; answers become criteria and work", async () => {
  const r = repo();
  await build(r);
  const db = connect(r);
  const qs = Q.questions(r, db);
  const kinds = qs.map((q) => `${q.kind}${q.open ? " open" : ""} ${q.flows.join(",")}`);
  assert.ok(kinds.includes("race POST /signup"), kinds.join("\n"));
  assert.ok(kinds.includes("untested POST /signup"), kinds.join("\n"));
  assert.ok(kinds.includes("unspecified open POST /private/users"), kinds.join("\n"));
  // the open endpoint is asked first
  assert.equal(qs[0].kind, "unspecified");
  assert.equal(new Set(qs.map((q) => q.id)).size, qs.length, "ids are unique");

  // "ask me later" moves a question to the end; a wrong choice is refused
  const untested = qs.find((q) => q.kind === "untested")!;
  Q.answer(r, db, untested.id, "later");
  assert.equal(Q.questions(r, db).at(-1)!.id, untested.id, Q.questions(r, db).map((q) => q.kind + " " + q.flows).join("; "));
  assert.throws(() => Q.answer(r, db, untested.id, "nonsense"), /choose one of/);

  // keeping untested behaviour asks for a test
  Q.answer(r, db, untested.id, "test");

  // a fix adds the criterion the code must meet to the requirement covering it, which becomes work
  const race = qs.find((q) => q.kind === "race")!;
  assert.equal(race.req, "R-001");
  const d = Q.answer(r, db, race.id, "fix");
  assert.equal(d.criterion, "R-001/A2");
  const req = R.loadReqs(r).find((x) => x.id === "R-001")!;
  assert.equal(req.status, "changed");
  assert.match(req.criteria[1].text, /can't create a duplicate/);

  // the open endpoint gets a guard as a new requirement
  const g = Q.answer(r, db, qs.find((q) => q.open)!.id, "guard", "only in local development");
  assert.match(g.criterion!, /^R-002\/A1$/);
  assert.match(R.loadReqs(r).find((x) => x.id === "R-002")!.criteria[0].text, /refuses anyone who isn't a signed-in admin: only in local development/);

  // answered questions don't come back; the work they created does
  const left = Q.questions(r, db).map((q) => q.kind);
  assert.ok(!left.includes("race") && !left.includes("untested"), left.join(","));
  const todo = Q.todos(r, db);
  assert.deepEqual(todo.map((t) => `${t.kind} ${t.req}`).sort(), ["fix R-001/A2", "fix R-002/A1", "test R-001/A1"]);
  assert.ok(todo.every((t) => !t.done));
  assert.ok(JSON.parse(readFileSync(join(r, Q.DECISIONS), "utf8"))[race.id].effect === "fix");

  assert.deepEqual(Q.questions(r, db), []);
  db.close();
});
