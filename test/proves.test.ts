/** A test a rule names has to use the code the rule is about, and be found by its name, a sentence or not. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const reqs = await import("../src/reqs.ts");
const { notUsed, placeOf, placesNow } = await import("../src/proves.ts");

const write = (r: string, f: string, text: string | string[]) => {
  mkdirSync(dirname(join(r, f)), { recursive: true });
  writeFileSync(join(r, f), Array.isArray(text) ? text.join("\n") + "\n" : text);
};
const commit = (r: string) => {
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]);
};
async function repo(files: Record<string, string[]>) {
  const r = mkdtempSync(join(tmpdir(), "cis-proves-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [f, text] of Object.entries(files)) write(r, f, text);
  commit(r);
  await build(r);
  const db = connect(r);
  /** What a test is said not to use of these lines. */
  const says = (ref: string, ...at: string[]) => {
    const t = reqs.testRef(r, ref);
    assert.ok(t, `there's a test ${ref}`);
    return notUsed(r, db, t, at.map((a) => placeOf(a)!));
  };
  return { r, db, says };
}

const SHOP = {
  "package.json": [JSON.stringify({ name: "shop", dependencies: { "expo-router": "4", react: "19" } })],
  "app/cart.tsx": ["import { total, ship } from '../src/cart';", "export default function CartScreen() {", "  const pay = () => { total([]); ship([]); };", "  return <Pressable onPress={pay} />;", "}"],
  "src/cart.ts": [
    "import { rate } from './rate';", // 1
    "export function total(items) {", // 2
    "  return items.reduce((n, i) => n + i.price * rate(i), 0);",
    "}",
    "export function ship(items) {", // 5
    "  if (!items.length) return 0;",
    "  return items.length * 3;",
    "}",
    "export const store = {", // 9
    "  empty() { return ship([]); },",
    "};",
  ],
  "src/rate.ts": ["export function rate(item) {", "  return item.food ? 1 : 1.2;", "}"],
  "test/cart.test.ts": [
    "import { total, ship as post, store } from '../src/cart';",
    "import { rate } from '../src/rate';",
    "const basket = () => [{ price: 2 }];",
    "test('adds up the prices, then the tax', () => {", // 4
    "  const ship = 3;",
    "  expect(total(basket())).toBe(2.4 * ship / 3);",
    "});",
    "test('posts it', () => { expect(post(basket())).toBe(3); });",
    "test('empties', () => { expect(store.empty()).toBe(0); });",
    "test('food has no tax', () => { expect(rate({ food: true })).toBe(1); });",
    "test('it\\'s paid in the browser', async () => { await page.goto('/cart'); expect(1).toBe(1); });",
  ],
};

test("a test that doesn't use a rule's code is told apart from one that does, by any name or through another function", async () => {
  const { says } = await repo(SHOP);
  const adds = "test/cart.test.ts::adds up the prices, then the tax";
  assert.deepEqual(says(adds, "src/cart.ts:5-8"), ["ship"], "a value of its own called ship isn't the function");
  assert.equal(says(adds, "src/cart.ts:2-4"), null);
  assert.equal(says(adds, "src/rate.ts:2"), null, "through what it calls");
  assert.equal(says(adds, "src/cart.ts:5-8", "src/cart.ts:3"), null, "one of the places is enough");
  assert.equal(says("test/cart.test.ts::posts it", "src/cart.ts:6"), null, "imported under another name");
  assert.equal(says("test/cart.test.ts::empties", "src/cart.ts:6"), null, "through an object's method");
  assert.equal(says("test/cart.test.ts::food has no tax", "src/cart.ts:2-4"), null, "a test of what the rule's code calls is about part of it");
  assert.deepEqual(says("test/cart.test.ts::food has no tax", "src/cart.ts:5-8"), ["ship"]);
  assert.equal(says("test/cart.test.ts::it's paid in the browser", "src/cart.ts:5-8"), null, "a browser can reach anything: nothing is said");
});

test("Python: imports, a module's functions, methods and pytest's fixtures are followed", async () => {
  const { says } = await repo({
    "shop/__init__.py": [""],
    "shop/cart.py": ["def total(items):", "    return sum(items)", "", "def ship(items):", "    return len(items) * 3", "", "class Cart:", "    def pay(self):", "        return ship([1])"],
    "tests/conftest.py": ["import pytest", "from shop.cart import Cart", "", "@pytest.fixture", "def cart():", "    return Cart()"],
    "tests/test_cart.py": ["from shop import cart as c", "from shop.cart import total", "", "def test_total():", "    assert total([1]) == 1", "", "def test_ship():", "    assert c.ship([1]) == 3", "", "def test_pay(cart):", "    assert cart.pay() == 3"],
  });
  assert.deepEqual(says("tests/test_cart.py::test_total", "shop/cart.py:4-5"), ["ship"]);
  assert.equal(says("tests/test_cart.py::test_ship", "shop/cart.py:4-5"), null);
  assert.equal(says("tests/test_cart.py::test_pay", "shop/cart.py:4-5"), null);
  assert.equal(says("tests/test_cart.py::test_total", "shop/cart.py:1-2"), null);
});

test("Swift: a test uses what its module has, without importing it by name", async () => {
  const { says } = await repo({
    "Shop/Cart.swift": ["struct Cart {", "  func total() -> Int {", "    return 1", "  }", "}", "func ship() -> Int {", "  return 3", "}"],
    "ShopTests/CartTests.swift": ["import XCTest", "@testable import Shop", "final class CartTests: XCTestCase {", "  func testTotal() {", "    XCTAssertEqual(Cart().total(), 1)", "  }", "  func testNothing() {", "    XCTAssertEqual(1, 1)", "  }", "  func testShip() {", "    XCTAssertEqual(ship(), 3)", "  }", "}"],
  });
  assert.equal(says("ShopTests/CartTests.swift::CartTests.testTotal", "Shop/Cart.swift:2-4"), null);
  assert.equal(says("ShopTests/CartTests.swift::CartTests.testShip", "Shop/Cart.swift:6-8"), null);
  assert.deepEqual(says("ShopTests/CartTests.swift::CartTests.testTotal", "Shop/Cart.swift:6-8"), ["ship"]);
  assert.equal(says("ShopTests/CartTests.swift::CartTests.testNothing", "Shop/Cart.swift:6-8"), null, "it uses nothing that's known: not enough to go on");
});

test("a rule keeps its tests' names whole, and one saved with a comma after each word is still found", async () => {
  const { r } = await repo(SHOP);
  const tests = ["test/cart.test.ts::adds up the prices, then the tax", "test/cart.test.ts::posts it", "test/cart.test.ts::it's paid in the browser"];
  const req: any = { id: "R-001", title: "Pay", status: "inferred", app: "shop", flows: [], metric: null, confirmed: null, outcome: "Paid.", why: "", notes: "", criteria: [{ id: "A1", text: "It adds up.", verify: "test", at: [], tests }], path: "reqs/R-001-pay.md" };
  reqs.saveReq(r, req);
  assert.deepEqual(reqs.loadReqs(r)[0].criteria[0].tests, tests);
  assert.equal(reqs.testRef(r, "test/cart.test.ts::adds, up, the, prices, then, the, tax")?.name, "adds up the prices, then the tax");
  assert.equal(reqs.testRef(r, "test/cart.test.ts::it's paid in the browser")?.name, "it's paid in the browser");
  assert.equal(reqs.testRef(r, "test/cart.test.ts::posts"), null);
});

test("drafting refuses a test that isn't about the rule, and a pass of one already there doesn't prove it", async () => {
  const { r, db } = await repo(SHOP);
  const flow = reqs.flowsOfRepo(db).find((f) => f.path === "app/cart.tsx")!;
  const draft = (t: string) => reqs.recordDrafts(r, db, flow.app, { reqs: [{ title: "Pay", outcome: "It's sent.", flows: [flow.name], criteria: [{ text: "Each thing costs three to send.", at: ["src/cart.ts:5-8"], tests: [`test/cart.test.ts::${t}`] }] }] }).errors;
  assert.match(draft("adds up the prices, then the tax").join(), /doesn't use the code it cites \(ship\)/);
  assert.deepEqual(draft("posts it"), []);

  const junit = join(r, "junit.xml");
  const names = ["adds up the prices, then the tax", "posts it"];
  writeFileSync(junit, `<testsuites><testsuite name="cart">${names.map((n) => `<testcase name="${n}" classname="cart" file="test/cart.test.ts"/>`).join("")}</testsuite></testsuites>`);
  reqs.readJunit(r, [junit], db);
  const a1 = () => reqs.coverage(r, db).reqs[0].criteria[0];
  assert.equal(a1().state, "verified", JSON.stringify(a1().evidence));
  const req = reqs.loadReqs(r)[0];
  req.criteria[0].tests = [`test/cart.test.ts::${names[0]}`];
  reqs.saveReq(r, req);
  assert.equal(a1().state, "unverified");
  assert.match(a1().evidence[0].text, /passed, but it doesn't use the code this rule is about \(ship\)/);
  req.criteria[0].tests.push(`test/cart.test.ts::${names[1]}`);
  reqs.saveReq(r, req);
  assert.equal(a1().state, "verified", "the one that is about it proves it");
});

test("where a rule points is carried along as its code moves", async () => {
  const { r } = await repo(SHOP);
  const path = "reqs/R-001-pay.md";
  write(r, path, ["---", "id: R-001", "---", "- **A1** Costs three.", "  - at: src/cart.ts:5-8"]);
  commit(r);
  const now = () => placesNow(r, path, ["src/cart.ts:5-8"]);
  const old = readFileSync(join(r, "src/cart.ts"), "utf8");
  assert.deepEqual(now(), [{ path: "src/cart.ts", start: 5, end: 8 }]);
  write(r, "src/cart.ts", old.replace("export function total", "// one\n// two\nexport function total"));
  assert.deepEqual(now(), [{ path: "src/cart.ts", start: 7, end: 10 }]);
  commit(r);
  write(r, "src/cart.ts", old.replace("  if (!items.length) return 0;\n", "  if (!items.length) return 0;\n  log();\n"));
  assert.deepEqual(now(), [{ path: "src/cart.ts", start: 5, end: 9 }]);
  write(r, "src/cart.ts", old.replace(/export function ship[^]*?\n}\n/, ""));
  assert.deepEqual(now(), [], "gone: nothing to say");
});
