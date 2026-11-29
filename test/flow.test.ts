/** Control flow inside a function (#30): exact branch structure from syntax, TS and Python. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { flowOf, renderFlow } = await import("../src/flow.ts");

before(() => initParsers());

const TS = `export async function handleWebhook(req: Request) {
  if (!verifySignature(req)) return new Response("bad", { status: 401 });
  const event = await parseEvent(req);
  try {
    switch (event.type) {
      case "invoice.paid":
        await markPaid(event.data);
        break;
      case "charge.failed":
        scheduleRetry(event.data, 3);
        break;
      default:
        return ok();
    }
  } catch (e) {
    log.error(e);
    return new Response("err", { status: 500 });
  }
  for (const item of event.items) {
    if (item.refund) refund(item);
    else if (item.void) cancel(item);
    else continue;
  }
  return ok();
}`;

test("TypeScript: guards, switch, try/catch, loops and else-if chains", () => {
  const f = flowOf("src/webhook.ts", TS, "handleWebhook", 1, 25)!;
  assert.deepEqual(
    f.steps.map((s) => s.k),
    ["if", "do", "try", "loop", "return"],
  );
  const guard = f.steps[0] as any;
  assert.equal(guard.cond, "!verifySignature(req)");
  assert.equal(guard.then[0].k, "return");
  const sw = (f.steps[2] as any).body[0];
  assert.equal(sw.k, "switch");
  assert.deepEqual(sw.cases.map((c: any) => c.label), ['"invoice.paid"', '"charge.failed"', "default"]);
  assert.deepEqual(sw.cases[0].body.map((s: any) => s.k), ["do"], "the closing break is dropped");
  assert.deepEqual(sw.cases[0].body[0].calls, ["markPaid"]);
  assert.equal((f.steps[2] as any).catch.param, "e");

  const text = renderFlow(f);
  assert.match(text, /if !verifySignature\(req\)\s+→ return new Response/);
  assert.match(text, /case "invoice\.paid"\s+→ markPaid\(\)/);
  assert.match(text, /catch e\s+→ log\.error\(\) → return new Response/);
  assert.match(text, /├─ if item\.refund\s+→ refund\(\)\n.*├─ else if item\.void\s+→ cancel\(\)\n.*└─ else\s+→ continue/);
});

test("Python: if/elif/else, for, try/except, raise", () => {
  const py = `def charge(order, retries=3):
    if not order.valid:
        raise ValueError("invalid")
    elif order.total == 0:
        return None
    else:
        log(order)
    for i in range(retries):
        try:
            return gateway.charge(order)
        except Timeout:
            sleep(i)
    raise GiveUp()
`;
  const f = flowOf("pay.py", py, "charge", 1, 13)!;
  assert.deepEqual(f.steps.map((s) => s.k), ["if", "loop", "throw"]);
  const text = renderFlow(f);
  assert.match(text, /if not order\.valid\s+→ throw ValueError\("invalid"\)/);
  assert.match(text, /else if order\.total == 0 → return None/);
  assert.match(text, /try\s+→ return gateway\.charge\(order\)/);
  assert.match(text, /catch Timeout\s+→ sleep\(\)/);
});

test("factories: a returned function's own flow is shown", () => {
  const src = `export const guard = (opts) => {
  const root = opts.root ?? "./";
  return async (c, next) => {
    if (c.finalized) return next();
    await serve(c, root);
  };
};`;
  const f = flowOf("mw.ts", src, "guard", 1, 7)!;
  assert.equal(f.steps.at(-1)!.k, "returnsFn");
  assert.match(renderFlow(f), /returns async \(c, next\) =>\n\s+├─ if c\.finalized\s+→ return next\(\)\n\s+└─ serve\(\)/);
});

test("expression-bodied arrows and chained calls", () => {
  const f = flowOf("a.ts", "export const total = (xs) => xs.map(price).filter(Boolean).reduce(sum, 0);\n", "total", 1, 1)!;
  assert.deepEqual(f.steps.map((s) => s.k), ["return"]);
  assert.deepEqual((f.steps[0] as any).calls, ["….reduce", "….filter", "xs.map"]);
});
