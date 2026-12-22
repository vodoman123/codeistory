/** A small generic SwiftUI + Compose app, for tests of screens, flows and screenshots. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { build } = await import("../../src/indexer.ts");

export const APP_SWIFT = `import SwiftUI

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

export const HOME_SWIFT = `import SwiftUI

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

enum Phase { case waiting, countdown, finished }

struct TimerCard: View {
    let phase: Phase
    var body: some View {
        switch phase {
        case .waiting: Text("Ready")
        case .countdown: Text("3… 2… 1…")
        case .finished: Text("Done")
        }
    }
}

struct ShopView: View {
    var body: some View {
        VStack {
            Text("Changed your mind? Ask for a refund in Settings.")
            Button("Buy") { Store.shared.buy() }
        }
    }
}

struct SettingsSheet: View {
    var body: some View {
        VStack {
            Toggle("Sync", isOn: .constant(true))
            Button("Ask for a refund") { Store.shared.refund() }
        }
    }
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
    /// Asks the store to give the money back for the last purchase.
    func refund() {}
    /// "A", "A and B", "A, B and C": how the iPhone app joins names.
    func joinNames(_ names: [String]) -> String { names.joined(separator: ", ") }
    /// Removes a note and, if it was shared, tells the people it was shared with.
    func removeNote() { notes.removeLast() }
}

func track(_ s: String) {}
`;

export const KOTLIN = `package com.example.app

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
        PillButton("Share", Modifier.width(80.dp)) { Repo.share() }
        when (Repo.status) {
            Status.SYNCING -> Text("Saving your notes…")
            Status.OFFLINE -> Text("No connection")
            else -> {}
        }
        Box(Modifier.clickable(onClickLabel = "Open settings") { Repo.settings() })
    }
}

@Composable fun NoteListScreen() { Text("list") }
@Composable fun EditorScreen() { Text("edit") }
@Composable fun SettingsScreen() { Text("settings") }
@Composable fun Badge(count: Int) { Text(count.toString()) }

object Repo {
    fun load() {}
    fun create() {}
    fun share() {}
    fun settings() {}
}

@Composable fun PillButton(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) { Text(text) }
`;

export const ANALYTICS = `/// Events sent to the analytics service.
struct AnalyticsEvent {
    let name: String
    /// A note was created.
    static func noteCreated() -> AnalyticsEvent { AnalyticsEvent(name: "note_created") }
    /// A note was shared.
    static func noteShared() -> AnalyticsEvent { AnalyticsEvent(name: "note_shared") }
}
`;

export const PLAYWRIGHT = `import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage();
await page.route("**/*", (route) => route.continue());
await page.goto("http://localhost:3000");
`;

export function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

export async function makeRepo(): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), "cis-screens-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "Notes/NotesApp.swift", APP_SWIFT);
  write(r, "Notes/HomeView.swift", HOME_SWIFT);
  write(r, "android/app/src/main/java/com/example/app/MainActivity.kt", KOTLIN);
  write(r, "scripts/shots.mjs", PLAYWRIGHT);
  write(r, "Notes/Analytics.swift", ANALYTICS);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  return r;
}

