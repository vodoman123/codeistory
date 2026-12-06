import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { buildLaunch, launchApps, writeLaunch } from "../src/launch.ts";

function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-launch-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"]);
  return r;
}
const API = {
  "requirements.txt": "fastapi\nrequests\n",
  "app/main.py": [
    "import requests",
    "from fastapi import FastAPI",
    "app = FastAPI()",
    "",
    '@app.get("/health")',
    "def health():",
    '    return {"ok": True}',
    "",
    '@app.get("/rates")',
    "def rates():",
    '    return requests.get("https://example.com/rates").json()',
    "",
  ].join("\n"),
  ".env": "SECRET_KEY=changethis\n",
};

test("launch: a review with risks from code and repo; a placeholder secret nothing checks is high", async () => {
  const r = repo(API);
  await build(r);
  const db = connect(r);
  const rev = buildLaunch(r, db, launchApps(db)[0]);
  db.close();
  assert.equal(rev.verdict, "not ready");
  assert.ok(rev.risks.some((k) => k.severity === "high" && /Placeholder secrets/.test(k.title) && k.at.includes(".env:1")));
  assert.ok(rev.risks.some((k) => /outbound call.*hang/.test(k.title) && k.at.includes("app/main.py:11")), "requests.get without a timeout");
  assert.equal(rev.ops.find((o) => o.topic === "Health check")?.status, "found");
  assert.ok(rev.questions.some((q) => q.topic === "Rollback"));
  const out = writeLaunch(r, rev, join(r, "out"));
  assert.match(readFileSync(out.md, "utf8"), /## Verdict: Not ready/);
  assert.ok(existsSync(out.html));
});

test("launch: a placeholder secret the code refuses is low, with the check as evidence", async () => {
  const r = repo({
    ...API,
    "app/config.py": ['def check(value):', '    if value == "changethis":', '        raise ValueError("set SECRET_KEY")', ""].join("\n"),
  });
  await build(r);
  const db = connect(r);
  const rev = buildLaunch(r, db, launchApps(db)[0]);
  db.close();
  const risk = rev.risks.find((k) => /Placeholder secrets/.test(k.title))!;
  assert.equal(risk.severity, "low");
  assert.ok(risk.at.includes("app/config.py:2"));
});
