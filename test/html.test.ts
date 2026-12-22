/** Code inside HTML pages: inline scripts read at their real lines, pages the app loads are screens, the rest reported. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers, parseFile, htmlScripts } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { searchFresh } = await import("../src/search.ts");
const { resolveLink } = await import("../src/deeplink.ts");
const views = await import("../src/views.ts");
const { write } = await import("./helpers/native-app.ts");

before(() => initParsers());

const PAGE = `<!doctype html>
<html>
<head>
<style>.banner { color: red }</style>
<script src="vendor.js"></script>
<script type="text/x-template" id="row"><li>{{ name }}</li></script>
<script type="application/json" id="config">{"poll": 1000}</script>
</head>
<body>
<div id="app"></div>
<script>
// Joins the room with the name typed on the phone.
function join(name) {
  return post("/join", { name });
}

/** Shows a banner when the phone loses its connection. */
function lostConnection() {
  document.querySelector(".banner").textContent = "Lost connection, trying again…";
}

function post(path, body) { return fetch(path, { method: "POST", body: JSON.stringify(body) }); }
join(localStorage.name);
</script>
</body>
</html>
`;

test("inline scripts parse at their lines in the HTML file; other script types are listed", () => {
  const { js, skipped } = htmlScripts(PAGE);
  assert.equal(js.split("\\n").length, PAGE.split("\\n").length, "same lines");
  assert.deepEqual(skipped, ['<script type="text/x-template">'], "JSON config isn't code it skipped");
  const ff = parseFile("web/phone.html", PAGE)!;
  assert.deepEqual(ff.functions.map((f) => [f.name, f.start, f.end]), [["join", 13, 15], ["lostConnection", 18, 20], ["post", 22, 22]]);
  assert.equal(ff.functions[1].hasDoc, true);
  assert.deepEqual(ff.skippedScripts, ['<script type="text/x-template">']);
});

test("a page the app loads by name is a screen; a URL route of the same name isn't; skipped scripts are reported", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-html-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "web/phone.html", PAGE);
  write(r, "site/index.html", "<html><script>function hello() { return 1; }</script></html>");
  write(r, "App/Server.swift", `struct Server {
    static let page = Bundle.main.url(forResource: "phone", withExtension: "html")
    static let html = SharedFile.text("phone.html")
    func route(_ path: String) -> String { path == "/index.html" ? "home" : "other" }
}
`);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  const stats = await build(r);
  assert.deepEqual(stats.skipped, [['<script type="text/x-template">', 1]]);
  const db = connect(r);
  const pages = (views.entryRows(db) as any[]).filter((e) => /web page/.test(e.label));
  assert.deepEqual(pages.map((e) => [e.label, e.path]), [["screen Phone (web page)", "web/phone.html"]], "site/index.html is only a URL route's name");
  // its functions are searchable and linked to the page that runs them
  const hits = searchFresh(r, db, "lost connection");
  assert.equal(hits[0]?.name, "lostConnection");
  assert.match(hits[0].why, /^(18|20): .*\[lost\]/i, "the matching line, not a token list");
  assert.match(resolveLink(r, db, "lostConnection").opens, /^flow "screen Phone \(web page\)", which defines lostConnection\(\)/);
  db.close();
});
