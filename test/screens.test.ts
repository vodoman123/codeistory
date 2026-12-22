/** SwiftUI and Compose screens as entry points, found where they're presented; their flows show actions. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { screenName } = await import("../src/entries.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");
const { resolveLink } = await import("../src/deeplink.ts");
const views = await import("../src/views.ts");

before(() => initParsers());

const APP_SWIFT = `import SwiftUI

@main
struct NotesApp: App {
    var body: some Scene {
        WindowGroup { root.tint(.orange) }
    }

    private var root: some View {
        #if os(tvOS)
        TVHomeView()
        #else
        HomeView().environment(Store.shared)
        #endif
    }
}
`;

const HOME_SWIFT = `import SwiftUI

enum Route: Hashable { case shop, list }

struct HomeView: View {
    @State private var path: [Route] = []
    @State private var settings = false

    var body: some View {
        NavigationStack(path: $path) {
            VStack {
                Text("Notes").font(.title).padding()
                NavigationLink(value: Route.list) { NoteTile(title: "All notes") }
                Button("New note") { Store.shared.create() }
            }
            .onAppear { Store.shared.load() }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .shop: ShopView()
                case .list: NoteList()
                }
            }
            .sheet(isPresented: $settings) { SettingsSheet().onAppear { track("settings") } }
        }
    }
}

struct NoteTile: View {
    let title: String
    var body: some View { Text(title).padding() }
}

struct NoteList: View {
    var body: some View {
        List { ForEach(Store.shared.notes, id: \\.self) { note in NoteRow(note: note) } }
    }
}

struct NoteRow: View {
    let note: String
    var body: some View {
        switch note.count {
        case 0: EmptyBadge()
        default: Text(note)
        }
    }
}

struct EmptyBadge: View { var body: some View { Text("empty") } }

struct ShopView: View {
    var body: some View { Button("Buy") { Store.shared.buy() } }
}

struct SettingsSheet: View {
    var body: some View { Toggle("Sync", isOn: .constant(true)) }
}

struct TVHomeView: View {
    var body: some View { Text("TV") }
}

final class Store {
    static let shared = Store()
    var notes: [String] = []
    func create() { notes.append("") }
    func load() { notes = [] }
    func buy() {}
}

func track(_ s: String) {}
`;

const KOTLIN = `package com.example.app

class MainActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { NotesApp() }
    }
}

@Composable
fun NotesApp() {
    val nav = rememberNavController()
    NavHost(nav, startDestination = "home") {
        composable("home") { HomeScreen() }
        composable("settings") { SettingsScreen() }
    }
}

@Composable
fun HomeScreen() {
    var step by remember { mutableStateOf(Step.LIST) }
    LaunchedEffect(Unit) { Repo.load() }
    when (step) {
        Step.LIST -> NoteListScreen()
        Step.EDIT -> EditorScreen()
    }
    Column(Modifier.padding(16.dp)) {
        Button(onClick = { Repo.create() }) { Text("New note") }
        Badge(count = 2)
    }
}

@Composable fun NoteListScreen() { Text("list") }
@Composable fun EditorScreen() { Text("edit") }
@Composable fun SettingsScreen() { Text("settings") }
@Composable fun Badge(count: Int) { Text(count.toString()) }

object Repo {
    fun load() {}
    fun create() {}
}
`;

const PLAYWRIGHT = `import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage();
await page.route("**/*", (route) => route.continue());
await page.goto("http://localhost:3000");
`;

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

async function makeRepo(): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), "cis-screens-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "Notes/NotesApp.swift", APP_SWIFT);
  write(r, "Notes/HomeView.swift", HOME_SWIFT);
  write(r, "android/app/src/main/java/com/example/app/MainActivity.kt", KOTLIN);
  write(r, "scripts/shots.mjs", PLAYWRIGHT);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  return r;
}

test("screen names read like the screen", () => {
  assert.equal(screenName("HomeView"), "Home");
  assert.equal(screenName("PlayersSheet"), "Players sheet");
  assert.equal(screenName("TVScreenView"), "TV screen");
  assert.equal(screenName("View"), "View");
});

test("SwiftUI and Compose screens are entries; parts, labels and request interception aren't", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const rows = views.entryRows(db) as any[];
  const screens = rows.filter((e) => e.label.startsWith("screen ")).map((e) => e.label).sort();
  assert.deepEqual(screens, [
    "screen Editor", "screen Home", "screen Home", "screen Note list", "screen Note list", "screen Notes app", "screen Settings", "screen Settings sheet", "screen Shop", "screen TV home",
  ]);
  const home = rows.find((e) => e.label === "screen Home" && e.path.endsWith(".swift"));
  assert.equal(home.path, "Notes/HomeView.swift", "listed where it's defined, not where it's presented");
  assert.equal(rows.find((e) => e.label === "screen Settings").url, "settings", "the nav route it's under");
  for (const part of ["Note tile", "Note row", "Empty badge", "Badge"]) assert.ok(!screens.includes(`screen ${part}`), part);
  assert.ok(!rows.some((e) => e.kind === "route"), "page.route is Playwright, not a server");
  db.close();
});

test("a screen's flow shows what it does: actions as branches, no layout", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const row = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home" && e.path.endsWith(".swift"));
  const text = renderE2E((await e2eFlow(r, db, row, 1))!);
  assert.match(text, /if screen appears[^\n]*(\n[│ ]*[└├][^\n]*){0,1}?Store\.shared\.load\(\)/);
  assert.match(text, /if user taps “New note”[^\n]*(\n[│ ]*[└├][^\n]*){0,1}?Store\.shared\.create\(\)/);
  assert.doesNotMatch(text, /padding|font\(|VStack|Text\(|Button\(/, "layout and modifiers are left out");

  const kt = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home" && e.path.endsWith(".kt"));
  const ktext = renderE2E((await e2eFlow(r, db, kt, 1))!);
  assert.match(ktext, /if screen appears\n[│ ]*└─ ▾ Repo\.load\(\)/);
  assert.match(ktext, /if user taps “New note”\n[│ ]*└─ ▾ Repo\.create\(\)/);
  assert.doesNotMatch(ktext, /Modifier|Column\(|LaunchedEffect/);
  db.close();
});

test("a link to a screen opens its flow, by its name or its type", async () => {
  const r = await makeRepo();
  const db = connect(r);
  assert.match(resolveLink(r, db, "Shop").opens, /^flow "screen Shop"$/);
  assert.match(resolveLink(r, db, "ShopView").opens, /^flow "screen Shop"$/);
  db.close();
});
