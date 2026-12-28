/** Classes of a kind side by side (src/siblings.ts), and the Kotlin a grammar bug used to hide (src/parse.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { initParsers, parseFile } from "../src/parse.ts";
import { families, missingHooks, renderFamily } from "../src/siblings.ts";
import { connect } from "../src/store.ts";

await initParsers();

async function index(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-siblings-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  const stats = await build(r);
  return { db: connect(r), stats };
}
const found = (db: ReturnType<typeof connect>) => missingHooks(db).map((m) => `${m.type}.${m.hook}`);

test("siblings: Kotlin: a class that leaves an empty hook empty where the others fill it in", async () => {
  const { db } = await index({
    "src/Panel.kt": "abstract class Panel {\n    open fun userLeft(id: String) {}\n    open fun title(): String = \"Panel\"\n    fun draw() { title() }\n}\n",
    "src/Chat.kt": "class Chat : Panel() {\n    override fun userLeft(id: String) { drop(id) }\n    override fun title() = \"Chat\"\n}\n",
    "src/Board.kt": "class Board : Panel() {\n    override fun userLeft(id: String) { drop(id) }\n    override fun title() = \"Board\"\n}\n",
    "src/Queue.kt": "class Queue : Panel() {\n    fun add(id: String) { ids += id }\n}\n",
  });
  assert.deepEqual(found(db), ["Queue.userLeft"], "title() does something in the base, so leaving it out is fine");
  const table = renderFamily(families(db), "Panel");
  assert.match(table, /userLeft\(\)\s+2\s+2\s+✗/);
  assert.match(table, /title\(\)\s+3\s+3\s+·/);
  assert.throws(() => renderFamily(families(db), "Nope"), /no base class or subclass/);
  db.close();
});

test("siblings: Python, TypeScript and Swift", async () => {
  const { db } = await index({
    "app/base.py": 'class Job:\n    def on_cancel(self):\n        """Tidy up."""\n        pass\n\n    def run(self):\n        raise NotImplementedError\n',
    "app/jobs.py": "from app.base import Job\n\nclass A(Job):\n    def on_cancel(self):\n        self.stop()\n\nclass B(Job):\n    def on_cancel(self):\n        self.stop()\n\nclass C(Job):\n    def run(self):\n        self.go()\n",
    "web/view.ts": "export abstract class View {\n  onClose(): void {}\n  abstract draw(): void;\n}\nexport class Map1 extends View {\n  onClose() { this.stop(); }\n  draw() { go(); }\n}\nexport class List extends View {\n  onClose() { this.stop(); }\n  draw() { go(); }\n}\nexport class Grid extends View {\n  draw() { go(); }\n}\n",
    "ios/Screen.swift": "class Screen {\n    func closed() {}\n}\nclass Home: Screen {\n    override func closed() { stop() }\n}\nclass Feed: Screen {\n    override func closed() { stop() }\n}\nfinal class Help: Screen {\n    func open() { go() }\n}\n",
  });
  assert.deepEqual(found(db).sort(), ["C.on_cancel", "Grid.onClose", "Help.closed"]);
  db.close();
});

test("siblings: not flagged when few have it, when its class isn't made itself, or when a name means two classes", async () => {
  const base = "export class Base {\n  left() {}\n}\n";
  const has = (n: string) => `export class ${n} extends Base {\n  left() { go(); }\n}\n`;
  const not = (n: string, ext = "Base") => `export class ${n} extends ${ext} {\n  other() { go(); }\n}\n`;
  const few = await index({ "a.ts": base + has("A") + not("B") + not("C") });
  assert.deepEqual(found(few.db), []);
  const middle = await index({ "a.ts": base + has("A") + has("B") + `export abstract class Mid extends Base {\n  other() { go(); }\n}\n` + not("D", "Mid") });
  assert.deepEqual(found(middle.db), [], "Mid is there to be extended");
  const two = await index({ "a.ts": base, "b.ts": base, "c.ts": has("A") + has("B") + not("C") });
  assert.deepEqual(families(two.db), [], "Base could be either");
  for (const x of [few, middle, two]) x.db.close();
});

test("Kotlin: a variable called `open` or `data` doesn't hide the rest of the file", () => {
  const src = 'class Room {\n    fun first(open: Vote?): Int {\n        val a = open ?: return 0\n        return open.votes + a.votes\n    }\n\n    fun second(data: List<Int>) = data.size\n\n    fun third(value: Int): Boolean {\n        if (value.isBad()) return false\n        return true\n    }\n\n    open fun fourth() {}\n}\n\ndata class Vote(val votes: Int)\n';
  const ff = parseFile("Room.kt", src)!;
  assert.deepEqual(ff.functions.map((f) => f.name), ["Room.first", "Room.second", "Room.third", "Room.fourth"]);
  assert.equal(ff.unread, undefined);
  assert.ok(ff.functions[2].calls.some((c) => c.endsWith("isBad")), "names are read from the real source");
});

test("a function the parser can't read is left out alone, and the index says so", async () => {
  const broken = "    fun broken() {\n        val x = = = ) 3 (\n        when when {{ }\n        }\n    }\n";
  const { db, stats } = await index({ "Big.kt": `class Big {\n    fun before() { go() }\n\n${broken}\n    fun after() { go() }\n}\n`, "ok.py": "def fine():\n    return 1\n" });
  const names = (db.prepare("SELECT name FROM functions ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  assert.ok(names.includes("Big.before") && names.includes("Big.after") && names.includes("fine"), names.join());
  assert.deepEqual(stats.unread.map(([p]) => p), ["Big.kt"]);
  assert.ok(stats.unread[0][1] > 0);
  db.close();
});
