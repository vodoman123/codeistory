/** A native app's requirements proved by its own UI tests: links to screens, test refs, results, runners. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { testRef } = await import("../src/reqs.ts");
const { runTests } = await import("../src/watch.ts");
const { saveShots } = await import("../src/shots.ts");
const views = await import("../src/views.ts");
const { makeRepo, write } = await import("./helpers/native-app.ts");

before(() => initParsers());

const UI_TESTS = `import XCTest

final class ShopUITests: XCTestCase {
    func testBuyUnlocksTheGame() {
        let app = XCUIApplication()
        app.launch()
        app.buttons["Buy"].tap()
    }
}

final class NavigationUITests: XCTestCase {
    func testOpensNoteList() { XCUIApplication().launch() }
    func testEverythingAtOnce() { XCUIApplication().launch() }
    func testFromHomeToShop() { XCUIApplication().launch() }
}
`;

const PAGE_SCRIPT = `import { chromium } from "playwright";
const page = await (await chromium.launch()).newPage();
await page.goto("file://" + new URL("../web/guest.html", import.meta.url).pathname);
`;

async function repoWithUiTests(): Promise<string> {
  const r = await makeRepo();
  write(r, "NotesUITests/ShopUITests.swift", UI_TESTS);
  write(r, "web/guest.html", "<html><script>function join() { return 1 }</script></html>");
  write(r, "Notes/GuestPage.swift", 'let guestPage = Bundle.main.url(forResource: "guest", withExtension: "html")\nlet file = "guest.html"\n');
  write(r, "scripts/guest-page.mjs", PAGE_SCRIPT.replace('"../web/guest.html"', '"guest.html"'));
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "ui tests"]);
  await build(r);
  return r;
}

const fn = (repo: string, id: string) => {
  const db = connect(repo);
  const row = db.prepare("SELECT tests, gaps FROM functions WHERE id = ?").get(id) as { tests: string; gaps: string };
  db.close();
  return { tests: JSON.parse(row.tests) as string[], gaps: JSON.parse(row.gaps) as string[] };
};

test("UI tests link to the screen their name says, exactly; a name that says two screens or none links nothing", async () => {
  const r = await repoWithUiTests();
  // ShopUITests → Shop; testOpensNoteList → Note list (iOS: a Swift test, a SwiftUI screen)
  assert.deepEqual(fn(r, "Notes/HomeView.swift::ShopView.body").tests, ["NotesUITests/ShopUITests.swift"]);
  assert.ok(!fn(r, "Notes/HomeView.swift::ShopView.body").gaps.includes("no-tests"));
  assert.deepEqual(fn(r, "Notes/HomeView.swift::NoteList.body").tests, ["NotesUITests/ShopUITests.swift"]);
  // testFromHomeToShop names Home and Shop: no link from it to Home
  assert.deepEqual(fn(r, "Notes/HomeView.swift::HomeView.body").tests, []);
  // never to the Compose screens
  assert.deepEqual(fn(r, "android/app/src/main/java/com/example/app/MainActivity.kt::NoteListScreen").tests, []);
  const db = connect(r);
  const d = views.functionDetail(db, views.findFunctions(db, "Notes/HomeView.swift::ShopView.body")[0]);
  assert.match(views.renderFunction(d), /tests\s+NotesUITests\/ShopUITests\.swift \(UI test\)/);
  db.close();
});

test("a screenshot matched to a screen links the test that took it", async () => {
  const r = await repoWithUiTests();
  const db = connect(r);
  const home = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home (iOS)");
  saveShots(r, [{ app: home.app, label: home.label, path: home.path, kind: "screen", url: "x", at: "2026-12-01T00:00:00Z", ok: true, status: null, ms: null, source: "tests", image: "tests/a.png", gallery: [{ image: "tests/a.png", name: "home.png", at: "2026-12-01T00:00:00Z", test: "NavigationUITests/testEverythingAtOnce()" }] }]);
  db.close();
  await build(r);
  assert.deepEqual(fn(r, "Notes/HomeView.swift::HomeView.body").tests, ["NotesUITests/ShopUITests.swift"]);
});

test("a browser script that opens a page tests that page's code", async () => {
  const r = await repoWithUiTests();
  assert.deepEqual(fn(r, "web/guest.html::join").tests, ["scripts/guest-page.mjs"]);
});

test("criteria can name Swift and Kotlin tests", async () => {
  const r = await repoWithUiTests();
  assert.equal(testRef(r, "NotesUITests/ShopUITests.swift::ShopUITests.testBuyUnlocksTheGame")?.line, 4);
  write(r, "app/src/test/java/a/RoomTest.kt", "class RoomTest {\n    @Test fun `joining twice is refused`() {}\n}\n");
  assert.equal(testRef(r, "app/src/test/java/a/RoomTest.kt::RoomTest.joining twice is refused")?.line, 2);
});

test("Xcode and Gradle runners get -only-testing and --tests, and a result bundle is read like JUnit", async () => {
  const r = await repoWithUiTests();
  const db = connect(r);
  // a stand-in runner: records the command line, writes a JUnit report
  writeFileSync(join(r, "codeistory.tests.json"), JSON.stringify({ suites: [{ root: ".", match: "NotesUITests/", run: `echo {only-testing} > args.txt && printf '<testsuite><testcase classname="ShopUITests" name="testBuyUnlocksTheGame"/></testsuite>' > {junit}` }] }));
  const res = await runTests(r, db, [{ file: "NotesUITests/ShopUITests.swift", name: "ShopUITests.testBuyUnlocksTheGame" }]);
  assert.equal(res.ran, 1);
  assert.equal(readFileSync(join(r, "args.txt"), "utf8").trim(), "-only-testing:NotesUITests/ShopUITests/testBuyUnlocksTheGame");
  db.close();
});

test("platforms from #if os(): a tvOS-only test never links to an iPhone-only screen, or the reverse", async () => {
  const r = await makeRepo();
  write(r, "TV/TVApp.swift", `import SwiftUI
@main
struct TwoApp: App {
    var body: some Scene { WindowGroup { root } }
    private var root: some View {
        #if os(tvOS)
        BigScreenView()
        #else
        PocketView()
        #endif
    }
}

struct BigScreenView: View {
    @State var show = false
    var body: some View { Text("tv").sheet(isPresented: $show) { RoomSheet() } }
}

#if os(iOS)
struct PocketView: View {
    @State var show = false
    var body: some View { Text("phone").sheet(isPresented: $show) { LobbySheet() } }
}
#endif

struct RoomSheet: View { var body: some View { Text("room") } }
struct LobbySheet: View { var body: some View { Text("lobby") } }
`);
  write(r, "TwoUITests/TVTests.swift", `import XCTest
#if os(tvOS)
final class TVTests: XCTestCase {
    func testRoomSheet() { XCUIApplication().launch() }
    func testLobbySheet() { XCUIApplication().launch() }
}
#endif
`);
  write(r, "TwoUITests/PhoneTests.swift", `import XCTest
#if os(iOS)
final class PhoneTests: XCTestCase {
    func testLobbySheet() { XCUIApplication().launch() }
    func testRoomSheet() { XCUIApplication().launch() }
}
#endif
`);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "two platforms"]);
  await build(r);
  // RoomSheet is shown only from the tvOS screen; LobbySheet only from the iPhone one
  assert.deepEqual(fn(r, "TV/TVApp.swift::RoomSheet.body").tests, ["TwoUITests/TVTests.swift"]);
  assert.deepEqual(fn(r, "TV/TVApp.swift::LobbySheet.body").tests, ["TwoUITests/PhoneTests.swift"]);
});

test("the card uses the same UI-test links: a changed screen keeps its UI test, a deleted one is lost", async () => {
  const { buildCard, resolveRange } = await import("../src/card.ts");
  const r = await repoWithUiTests();
  const git = (...a: string[]) => execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", ...a]);
  // change the Shop screen
  const src = readFileSync(join(r, "Notes/HomeView.swift"), "utf8").replace('Button("Buy") { Store.shared.buy() }', 'Button("Buy now") { Store.shared.buy() }');
  writeFileSync(join(r, "Notes/HomeView.swift"), src);
  git("commit", "-qam", "shop wording");
  let c = await buildCard(r, resolveRange(r, "HEAD~1..HEAD"));
  const shop = c.items.find((i) => i.name === "ShopView.body")!;
  assert.deepEqual(shop.tests, ["NotesUITests/ShopUITests.swift"]);
  assert.ok(!shop.gaps.includes("no-tests"));
  assert.ok(!c.fixBeforeReview.some((f) => f.name === "ShopView.body"));
  // delete the UI tests and touch the screen: a lost test
  execFileSync("git", ["-C", r, "rm", "-q", "NotesUITests/ShopUITests.swift"]);
  writeFileSync(join(r, "Notes/HomeView.swift"), src.replace("Buy now", "Buy it"));
  git("commit", "-qam", "drop ui tests");
  c = await buildCard(r, resolveRange(r, "HEAD~1..HEAD"));
  assert.deepEqual(c.items.find((i) => i.name === "ShopView.body")!.lostTests, ["NotesUITests/ShopUITests.swift"]);
});
