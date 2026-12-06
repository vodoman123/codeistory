import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { missingGuards } from "../src/guards.ts";

function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-guards-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}

const proc = (name: string, base: string, body = "return db.item.findMany();") =>
  [`import { ${base} } from '../trpc';`, `export const ${name}Route = ${base}`, `  .input(z.object({ id: z.string() }))`, `  .mutation(async ({ input, ctx }) => {`, `    ${body}`, `  });`, ``].join("\n");

test("guards: a procedure on a public base among authenticated siblings is flagged; one that checks a token isn't", async () => {
  const r = repo({
    "server/trpc.ts": "export const authenticatedProcedure = t.procedure.use(auth);\nexport const procedure = t.procedure;\n",
    "server/item/create-item.ts": proc("createItem", "authenticatedProcedure"),
    "server/item/update-item.ts": proc("updateItem", "authenticatedProcedure"),
    "server/item/delete-item.ts": proc("deleteItem", "authenticatedProcedure"),
    "server/item/archive-item.ts": proc("archiveItem", "authenticatedProcedure"),
    "server/item/restore-item.ts": proc("restoreItem", "authenticatedProcedure"),
    "server/item/move-item.ts": proc("moveItem", "authenticatedProcedure"),
    "server/item/purge-item.ts": proc("purgeItem", "procedure"),
    "server/item/view-shared-item.ts": proc("viewSharedItem", "procedure", "const { token } = input; return getByToken(token);"),
  });
  await build(r);
  const db = connect(r);
  const found = missingGuards(r, db);
  db.close();
  assert.deepEqual(
    found.map((m) => [m.path, m.guard]),
    [["server/item/purge-item.ts", "declared on authenticatedProcedure"]],
  );
});

test("guards: Graphene: a check its siblings make, inherited checks count, abstract bases aren't entries", async () => {
  const mutation = (name: string, check: boolean, base = "BaseMutation") =>
    [
      `class ${name}(${base}):`,
      `    class Meta:`,
      `        permissions = (OrderPermissions.MANAGE_ORDERS,)`,
      ``,
      `    @classmethod`,
      `    def perform_mutation(cls, _root, info, /, **data):`,
      `        order = cls.get_node_or_error(info, data["id"])`,
      check ? `        cls.check_channel_permissions(info, [order.channel_id])` : `        order.note = data["note"]`,
      `        order.save()`,
      ``,
    ].join("\n");
  const r = repo({
    "shop/order/mutations/a.py": mutation("OrderCancel", true),
    "shop/order/mutations/b.py": mutation("OrderConfirm", true),
    "shop/order/mutations/c.py": mutation("OrderVoid", true),
    "shop/order/mutations/d.py": mutation("OrderCapture", true),
    "shop/order/mutations/e.py": mutation("OrderGrantRefund", false),
    // reaches the check through its base class
    "shop/order/mutations/f.py": mutation("DraftOrderDelete", false, "ChannelCheckedMutation"),
    "shop/order/mutations/base.py": [
      "class ChannelCheckedMutation(BaseMutation):",
      "    class Meta:",
      "        abstract = True",
      "",
      "    @classmethod",
      "    def perform_mutation(cls, _root, info, /, **data):",
      "        cls.check_channel_permissions(info, [data['channel']])",
      "",
    ].join("\n"),
  });
  await build(r);
  const db = connect(r);
  const labels = (db.prepare("SELECT label FROM entries WHERE kind = 'procedure' ORDER BY label").all() as { label: string }[]).map((x) => x.label);
  const found = missingGuards(r, db);
  db.close();
  assert.ok(!labels.includes("mutation channelCheckedMutation"), "an abstract base isn't a mutation");
  assert.deepEqual(found.map((m) => [m.entry, m.guard]), [["mutation orderGrantRefund", "calls check_channel_permissions"]]);
});
