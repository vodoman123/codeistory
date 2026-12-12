import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadBuild, startBuild, stepsOf, stopBuild, type Build } from "../src/builder.ts";

const REQ = ["---", "id: R-001", "title: Sign up", "status: confirmed", "flows:", "---", "People sign up.", "", "## Acceptance", "", "- **A1** A taken email answers 400.", "  - verify: test", ""].join("\n");

function repo(script: string) {
  const r = mkdtempSync(join(tmpdir(), "cis-build-"));
  for (const [p, t] of Object.entries({ "reqs/app/R-001-sign-up.md": REQ, "fake-claude": script })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  chmodSync(join(r, "fake-claude"), 0o755);
  return r;
}
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((ok) => setTimeout(ok, 50));
};

test("build this: the person's Claude Code runs headless; its steps are followed and kept; a draft can't be built; stop ends it", async () => {
  assert.deepEqual(stepsOf('{"type":"assistant","message":{"content":[{"type":"text","text":"I\'ll add the check.\\nThen tests."},{"type":"tool_use","name":"Edit","input":{"file_path":"app/users.py"}},{"type":"tool_use","name":"mcp__codeistory__req","input":{"id":"R-001"}}]}}').map((s) => [s.kind, s.text]), [["say", "I'll add the check."], ["tool", "Edit app/users.py"], ["tool", "req R-001"]]);
  assert.deepEqual(stepsOf("not json"), []);

  const script = [
    "#!/bin/sh",
    'echo "$@" > args.txt',
    `echo '{"type":"system","subtype":"init"}'`,
    `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Reading R-001."}]}}'`,
    `echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"app/users.py"}}]}}'`,
    "echo built > app-built.txt",
    `echo '{"type":"result","subtype":"success","result":"R-001 built: a taken email answers 400."}'`,
  ].join("\n");
  const r = repo(script);
  const env = { ...process.env, CIS_CLAUDE: join(r, "fake-claude") };
  const seen: Build[] = [];
  startBuild(r, "R-001", "acceptEdits", (b) => seen.push(JSON.parse(JSON.stringify(b))), env);
  assert.throws(() => startBuild(r, "R-001", "acceptEdits", () => {}, env), /already running/);
  await until(() => seen.some((b) => b.status !== "running"));
  const last = seen.at(-1)!;
  assert.equal(last.status, "done");
  assert.deepEqual(last.steps.map((s) => s.text), ["Reading R-001.", "Edit app/users.py"]);
  assert.equal(last.result, "R-001 built: a taken email answers 400.");
  assert.equal(readFileSync(join(r, "args.txt"), "utf8").trim(), "-p /codeistory:build R-001 --output-format stream-json --verbose --permission-mode acceptEdits");
  assert.equal(loadBuild(r)!.status, "done", "kept for the page");

  // a draft isn't built, and an unknown mode isn't run
  writeFileSync(join(r, "reqs/app/R-001-sign-up.md"), REQ.replace("status: confirmed", "status: inferred"));
  assert.throws(() => startBuild(r, "R-001", "acceptEdits", () => {}, env), /a draft: confirm it first/);
  writeFileSync(join(r, "reqs/app/R-001-sign-up.md"), REQ);
  assert.throws(() => startBuild(r, "R-001", "bypassPermissions" as never, () => {}, env), /mode is one of/);

  // a long build can be stopped
  const slow = repo("#!/bin/sh\necho '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Working.\"}]}}'\nsleep 30\n");
  const states: string[] = [];
  startBuild(slow, "R-001", "auto", (b) => states.push(b.status), { ...process.env, CIS_CLAUDE: join(slow, "fake-claude") });
  await until(() => (loadBuild(slow)?.steps.length ?? 0) > 0);
  stopBuild(slow);
  await until(() => states.at(-1) === "stopped" && !!loadBuild(slow)?.ended);
  assert.equal(loadBuild(slow)!.status, "stopped");
});
