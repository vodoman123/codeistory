/** The MCP server (#35) over stdio, driven by the SDK's own client, and the inferred layer it writes (#37). */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

const SRC = [
  "export function handleWebhook(req) {",
  "  if (!verifySignature(req)) return 401;",
  "  return process(req.body);",
  "}",
  "function verifySignature(req) { return !!req.sig; }",
  "function process(body) { return body; }",
  "",
].join("\n");

test("read tools, pending work, verified inferences, and a rejected citation", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-mcp-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "src/hook.ts", SRC);
  await build(r);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "../src/cli.ts"), "-C", r, "mcp"],
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    for (const t of ["apps", "card", "entries", "flow", "history", "index", "map", "pending_inferences", "record_inference", "show", "status"]) {
      assert.ok(tools.includes(t), `tool ${t}`);
    }
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: res.content[0].text, isError: !!res.isError };
    };

    const shown = JSON.parse((await call("show", { function: "handleWebhook" })).text);
    assert.equal(shown.id, "src/hook.ts::handleWebhook");

    const flow = (await call("flow", { start: "handleWebhook" })).text;
    assert.match(flow, /if !verifySignature\(req\)/);

    const work = JSON.parse((await call("pending_inferences", { kind: "branch" })).text);
    const item = work.items.find((i: any) => i.target === "src/hook.ts::handleWebhook");
    assert.deepEqual(item.decisions, [{ line: 2, condition: "!verifySignature(req)" }]);
    assert.match(item.code, /^\s+2 {2}\s+if \(!verifySignature\(req\)\) return 401;/m, "numbered lines to cite");

    // A good branch label is stored; a fabricated citation is rejected.
    const ok = await call("record_inference", {
      kind: "branch",
      target: "src/hook.ts::handleWebhook@2",
      text: "signature is invalid",
      citations: [{ path: "src/hook.ts", start: 2, end: 2, quote: "!verifySignature(req)" }],
      model: "test-model",
    });
    assert.equal(ok.isError, false, ok.text);
    const bad = await call("record_inference", {
      kind: "summary",
      target: "src/hook.ts::handleWebhook",
      text: "Retries three times.",
      citations: [{ path: "src/hook.ts", start: 2, end: 2, quote: "retries: 3" }],
    });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /quoted text isn't in those lines/);
    const outside = await call("record_inference", {
      kind: "summary",
      target: "src/hook.ts::handleWebhook",
      text: "Checks the signature.",
      citations: [{ path: "src/hook.ts", start: 5, end: 5 }],
    });
    assert.match(outside.text, /outside handleWebhook\(\)/);

    // The stored label isn't pending any more, and flows show it, marked as inferred.
    const after = JSON.parse((await call("pending_inferences", { kind: "branch" })).text);
    assert.ok(!after.items.some((i: any) => i.target === "src/hook.ts::handleWebhook"));
    assert.match((await call("flow", { start: "handleWebhook" })).text, /if !verifySignature\(req\).*“signature is invalid”/);
  } finally {
    await client.close();
  }

  // Changing the function's code retires its inferences: they were made for the old code.
  write(r, "src/hook.ts", SRC.replace("return 401", "return 403"));
  await build(r);
  const db = connect(r);
  assert.equal(views.findFunctions(db, "handleWebhook").length, 1);
  const { branchLabels } = await import("../src/infer.ts");
  assert.equal(branchLabels(db, "src/hook.ts::handleWebhook").size, 0);
  db.close();
});
