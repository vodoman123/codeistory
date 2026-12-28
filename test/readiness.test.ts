/** Production readiness (Stage 5): signals in code, and whether each failure emits one someone could alert on. */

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
const { signalOf, globalHandlers, readinessOf } = await import("../src/readiness.ts");

test("signals: logs by level, captured errors, metrics, events, traces; a local log() helper isn't one", () => {
  assert.deepEqual(signalOf("ctx.logger.error"), { kind: "log", level: "error", call: "ctx.logger.error" });
  assert.equal(signalOf("console.warn")?.level, "warn");
  assert.equal(signalOf("logging.exception")?.level, "error");
  assert.equal(signalOf("Sentry.captureException")?.kind, "error");
  assert.equal(signalOf("statsd.increment")?.kind, "metric");
  assert.equal(signalOf("signupCounter.add")?.kind, "metric");
  assert.equal(signalOf("posthog.capture")?.kind, "event");
  assert.equal(signalOf("tracer.startActiveSpan")?.kind, "trace");
  assert.equal(signalOf("process.stderr.write")?.level, "error");
  assert.equal(signalOf("log"), null);
  assert.equal(signalOf("items.add"), null, "a Set's add isn't a metric");
});

test("each failure is followed to where it's handled: a global handler, a log before it, a swallowing catch, a local fallback", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-ready-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const w = (rel: string, t: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), t);
  };
  w("package.json", JSON.stringify({ name: "shop", dependencies: { express: "4" } }));
  w(
    "src/server.ts",
    [
      "import { pay, refund, lookup } from './pay';",
      "app.post('/pay', (req, res) => {",
      "  res.json(pay(req.body));",
      "});",
      "app.post('/refund', (req, res) => {",
      "  res.json(refund(req.body));",
      "});",
      "app.get('/lookup', (req, res) => {",
      "  res.json(lookup(req.query.id));",
      "});",
      "app.use((err, req, res, next) => {",
      "  logger.error(err);",
      "  res.status(500).end();",
      "});",
      "",
    ].join("\n"),
  );
  w(
    "src/pay.ts",
    [
      "export function pay(order) {",
      "  if (!order.card) {",
      "    logger.error('no card');",
      "    throw new Error('no card');",
      "  }",
      "  if (!order.total) throw new Error('empty order');",
      "  metrics.increment('payments');",
      "  return charge(order);",
      "}",
      "export function refund(order) {",
      "  try {",
      "    return reverse(order);",
      "  } catch (e) {",
      "    return null;",
      "  }",
      "}",
      "function reverse(order) {",
      "  if (!order.id) throw new Error('no payment to reverse');",
      "  return order.id;",
      "}",
      "export function lookup(id) {",
      "  if (!id) throw new HttpError(404, 'NOT_FOUND');",
      "  return parse(id);",
      "}",
      "function parse(id) {",
      "  try {",
      "    if (id.length > 9) throw new Error('too long');",
      "    return Number(id);",
      "  } catch {",
      "    return 0;",
      "  }",
      "}",
      "function charge(o) { return o; }",
      "",
    ].join("\n"),
  );
  await build(r);
  const db = connect(r);
  const handlers = globalHandlers(r, db);
  assert.deepEqual(handlers.map((h) => [h.kind, h.path, h.line]), [["express", "src/server.ts", 11]]);
  const of = (label: string) => readinessOf(r, db, views.entryRows(db).find((e: any) => e.label === label) as any, handlers)!;

  const pay = of("POST /pay");
  const by = (rd: any, line: number) => rd.failures.find((f: any) => f.at === `src/pay.ts:${line}`);
  assert.equal(by(pay, 4).observed, "logged or reported just before");
  assert.match(by(pay, 6).observed, /global express error handler at src\/server\.ts:11/);
  assert.equal(pay.successSignal, "metric", "payments are counted");

  const refund = of("POST /refund");
  assert.equal(by(refund, 18).observed, null);
  assert.equal(by(refund, 18).swallowedAt, "src/pay.ts:14", "refund()'s catch hides reverse()'s failure: nothing would know");
  assert.equal(refund.successSignal, null);

  const lookup = of("GET /lookup");
  assert.equal(by(lookup, 22).expected, true, "a 404 is expected");
  assert.equal(by(lookup, 27).handledLocally, true, "thrown and caught in parse(): a fallback, not a hidden failure");
  db.close();
});

test("the review card warns when a change adds a failure nothing reports, or removes a metric", async () => {
  const { buildCard, resolveRange, renderCard } = await import("../src/card.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-ready-card-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Tester");
  const w = (rel: string, t: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), t);
  };
  w("package.json", JSON.stringify({ name: "shop", dependencies: { express: "4" } }));
  w("src/server.ts", "import { pay } from './pay';\napp.post('/pay', (req, res) => {\n  res.json(pay(req.body));\n});\n");
  const before = "export function pay(order) {\n  metrics.increment('payments');\n  return safeCharge(order);\n}\nfunction safeCharge(order) {\n  try {\n    return charge(order);\n  } catch (e) {\n    return null;\n  }\n}\nfunction charge(order) {\n  return order.total;\n}\n";
  w("src/pay.ts", before);
  git("add", "-A");
  git("commit", "-qm", "pay");
  git("checkout", "-qb", "change");
  // the change: charge() can now fail, and safeCharge() swallows it; the payments metric is gone
  w("src/pay.ts", before.replace("  metrics.increment('payments');\n", "").replace("  return order.total;", "  if (!order.total) throw new Error('nothing to charge');\n  return order.total;"));
  await build(r);
  const card = await buildCard(r, resolveRange(r));
  const problems = card.fixBeforeReview.map((f: any) => `${f.name}: ${f.problem}`);
  assert.ok(problems.some((p: string) => /^charge: adds a failure nothing reports: throw new Error\('nothing to charge'\) \(line \d+, swallowed at src\/pay\.ts:\d+; via POST \/pay\)/.test(p)), problems.join("\n"));
  assert.ok(problems.some((p: string) => /removes a metric: metrics\.increment\('payments'\)/.test(p)), problems.join("\n"));
  assert.match(renderCard(card, true), /adds a failure nothing reports/);
});

test("tests that drive the app from outside reach entry points: tRPC paths, URLs, OpenAPI paths; mounts don't count", async () => {
  const { linkHttpTests } = await import("../src/httptests.ts");
  const { parseFile, initParsers } = await import("../src/parse.ts");
  await initParsers();
  const r = mkdtempSync(join(tmpdir(), "cis-e2e-tests-"));
  const files: Record<string, string> = {
    "server/distribute-envelope.ts": "export const distributeEnvelopeRoute = authenticatedProcedure.meta(distributeEnvelopeMeta).mutation(async () => 1);\n",
    "server/distribute-envelope.types.ts": "export const distributeEnvelopeMeta: Meta = {\n  openapi: { method: 'POST', path: '/envelope/distribute' },\n};\n",
    "server/sign-field.ts": "export const signEnvelopeFieldRoute = procedure.mutation(async () => 1);\n",
    "e2e/send.spec.ts": "test('send', async () => {\n  await request.post(`${base}/envelope/distribute`, {});\n  await page.goto(`/sign/${token}`);\n  await fetch(`${base}/api/trpc/envelope.field.sign`);\n  await page.goto(`${base}/`);\n});\n",
  };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  const facts = new Map(Object.entries(files).map(([p, t]) => [p, parseFile(p, t)!]));
  const e = (kind: string, label: string, path: string) => ({ app: "web", kind, label, path, line: 1, targetId: null, span: null, module: false }) as any;
  const links = linkHttpTests(r, facts, [
    e("procedure", "mutation distributeEnvelope", "server/distribute-envelope.ts"),
    e("procedure", "mutation signEnvelopeField", "server/sign-field.ts"),
    e("screen", "screen /sign/:token", "app/routes/sign.tsx"),
    e("route", "GET /", "app/routes/index.tsx"),
    e("route", "USE /api/trpc/*", "server/router.ts"),
  ]);
  assert.deepEqual(links.map((l) => l.label).sort(), ["mutation distributeEnvelope", "mutation signEnvelopeField", "screen /sign/:token"]);
});

test("the function behind an address a test asks for has a test; another module's private function isn't what d.prepare() calls", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-http-fn-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "web", dependencies: { next: "15" } }),
    "app/api/rooms/route.ts": 'import { db } from "../../../lib/db";\nexport async function POST() {\n  return Response.json(db().prepare("x").all());\n}\n',
    "app/api/quiet/route.ts": "export async function POST() {\n  return Response.json(1);\n}\n",
    "lib/db.ts": 'import { open } from "sqlite";\n// prepare the tables\nfunction prepare(d) {\n  d.exec("a");\n}\nexport function db() {\n  const d = open();\n  prepare(d);\n  return d;\n}\n',
    "lib/names.ts": 'import { db } from "./db";\nexport const names = () => db().prepare("y").all();\n',
    "tests/rooms.test.ts": "test('rooms', async () => {\n  await fetch(`${base}/api/rooms`, { method: 'POST' });\n});\n",
  };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  await build(r);
  const db = connect(r);
  const fn = (id: string) => db.prepare("SELECT tests, gaps, callers FROM functions WHERE id = ?").get(id) as { tests: string; gaps: string; callers: number };
  assert.deepEqual([fn("app/api/rooms/route.ts::POST").tests, fn("app/api/rooms/route.ts::POST").gaps.includes("no-tests")], ['["tests/rooms.test.ts"]', false]);
  assert.ok(fn("app/api/quiet/route.ts::POST").gaps.includes("no-tests"));
  assert.equal(fn("lib/db.ts::prepare").callers, 0);
  assert.equal(fn("lib/db.ts::db").callers, 2);
  db.close();
});

test("a catch that passes its error on as it came isn't one more failure; one that throws something of its own is", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-again-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  mkdirSync(join(r, "src"));
  writeFileSync(join(r, "package.json"), JSON.stringify({ name: "shop", dependencies: { express: "4" } }));
  writeFileSync(join(r, "src/server.ts"), "import { save, send } from './work';\napp.post('/save', (req, res) => {\n  res.json(save(req.body));\n});\napp.post('/send', (req, res) => {\n  res.json(send(req.body));\n});\n");
  writeFileSync(join(r, "src/work.ts"), "export function save(b) {\n  try {\n    return db.save(b);\n  } catch (e) {\n    db.undo();\n    if (b) throw e;\n    throw e;\n  }\n}\nexport function send(b) {\n  try {\n    return db.save(b);\n  } catch (e) {\n    throw new Error('not sent');\n  }\n}\n");
  await build(r);
  const db = connect(r);
  const handlers = globalHandlers(r, db);
  const failures = (label: string) => {
    const row = (views.entryRows(db) as any[]).find((e) => e.label === label);
    return readinessOf(r, db, row, handlers)!.failures.map((f) => f.what);
  };
  assert.deepEqual(failures("POST /save"), []);
  assert.deepEqual(failures("POST /send").length, 1);
  db.close();
});
