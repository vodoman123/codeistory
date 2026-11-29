/**
 * The `cis view` page: one self-contained HTML document (no network, no dependencies). The data is embedded
 * as JSON by viewer.ts; this file only lays it out. Written without template literals or "${" so it can live
 * in a String.raw template.
 */

export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root {
  --bg: #f7f7f5; --panel: #ffffff; --ink: #1d2125; --muted: #6b7178; --line: #e3e4e1; --soft: #eff0ed;
  --accent: #2f6fdd; --bad: #c9442f; --warn: #b7791f; --good: #2f8a57; --changed: #2f6fdd;
  --db: #7a4fd1; --http: #0f8b8d; --queue: #b0471c; --sdk: #8a6d1f;
  --t0: #e9ece8; --t1: #f3dfb8; --t2: #efb98a; --t3: #e58a64; --t4: #cf5b46;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #15171a; --panel: #1d2024; --ink: #e6e7e8; --muted: #9aa0a6; --line: #2d3136; --soft: #23272b;
    --accent: #7aa7ff; --bad: #ff7b66; --warn: #e6b450; --good: #5cc28a; --changed: #7aa7ff;
    --db: #b49aff; --http: #4fd1d3; --queue: #ff9a6b; --sdk: #e6c56a;
    --t0: #2a2f33; --t1: #4d4430; --t2: #6b4a32; --t3: #8a4934; --t4: #a8413a;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { background: var(--bg); color: var(--ink); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; display: flex; flex-direction: column; }
header { display: flex; align-items: center; gap: 14px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); flex-wrap: wrap; }
header h1 { font-size: 15px; margin: 0; font-weight: 600; }
header .meta { color: var(--muted); font-size: 12px; }
select, input[type=search] { font: inherit; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
#app { max-width: 280px; }
input[type=search] { min-width: 220px; }
.tabs { display: flex; gap: 2px; background: var(--soft); border-radius: 7px; padding: 2px; }
.tabs button { font: inherit; border: 0; background: transparent; color: var(--muted); padding: 5px 12px; border-radius: 5px; cursor: pointer; }
.tabs button[aria-selected=true] { background: var(--panel); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,.08); }
.spacer { flex: 1; }
main { flex: 1; display: flex; min-height: 0; }
.view { flex: 1; display: none; min-height: 0; }
.view.on { display: flex; }

/* map */
.mapwrap { flex: 1; display: flex; flex-direction: column; min-width: 0; padding: 12px 12px 12px 16px; gap: 8px; }
.crumbs { font-size: 13px; color: var(--muted); display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.crumbs a { color: var(--accent); cursor: pointer; text-decoration: none; }
.legend { display: flex; gap: 10px; align-items: center; font-size: 12px; color: var(--muted); flex-wrap: wrap; }
.legend .ramp { display: flex; }
.legend .ramp span { width: 22px; height: 10px; }
#tree { position: relative; flex: 1; min-height: 300px; border-radius: 8px; overflow: hidden; background: var(--soft); }
.cell { position: absolute; overflow: hidden; border: 1px solid var(--bg); border-radius: 3px; cursor: pointer; padding: 2px 4px; font-size: 11px; line-height: 1.25; color: var(--ink); }
.cell:hover { outline: 2px solid var(--accent); outline-offset: -2px; z-index: 2; }
.cell.dim { opacity: .25; }
.cell.sel { outline: 2px solid var(--ink); outline-offset: -2px; z-index: 3; }
.group { position: absolute; border: 1px solid var(--line); border-radius: 4px; pointer-events: none; }
.group > .gl { position: absolute; left: 0; right: 0; top: 0; height: 16px; font-size: 11px; padding: 0 5px; color: var(--muted); background: var(--panel); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: auto; cursor: zoom-in; border-bottom: 1px solid var(--line); }
.group > .gl:hover { color: var(--accent); }
aside { width: 380px; flex: none; border-left: 1px solid var(--line); background: var(--panel); overflow: auto; padding: 14px 16px; }
aside h2 { font-size: 14px; margin: 0 0 2px; word-break: break-all; }
aside .sub { color: var(--muted); font-size: 12px; margin-bottom: 10px; }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 10px 0 14px; }
.stat { background: var(--soft); border-radius: 6px; padding: 6px 8px; }
.stat b { display: block; font-size: 16px; font-variant-numeric: tabular-nums; }
.stat span { font-size: 11px; color: var(--muted); }
.fn { border-top: 1px solid var(--line); padding: 7px 0; }
.fn .n { font-family: var(--mono); font-size: 12.5px; }
.fn .sum { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
.badge { display: inline-block; font-size: 11px; padding: 0 6px; border-radius: 9px; margin-left: 4px; background: var(--soft); color: var(--muted); vertical-align: 1px; }
.badge.bad { color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, transparent); }
.badge.good { color: var(--good); background: color-mix(in srgb, var(--good) 12%, transparent); }
.inferred { font-style: italic; }
.inferred::after { content: " · inferred"; font-style: normal; font-size: 10.5px; color: var(--muted); }
.link { color: var(--accent); cursor: pointer; }
.empty { color: var(--muted); padding: 24px; }

/* flows */
.entries { width: 300px; flex: none; border-right: 1px solid var(--line); background: var(--panel); overflow: auto; }
.entries .k { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding: 12px 14px 4px; }
.entry { padding: 6px 14px; cursor: pointer; font-family: var(--mono); font-size: 12.5px; border-left: 3px solid transparent; }
.entry:hover { background: var(--soft); }
.entry.sel { border-left-color: var(--accent); background: var(--soft); }
.entry small { display: block; font-family: system-ui, sans-serif; color: var(--muted); font-size: 11px; }
.flow { flex: 1; overflow: auto; padding: 16px 22px 40px; }
.fhead { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; margin-bottom: 14px; }
.fhead .t { font-family: var(--mono); font-size: 14px; font-weight: 600; }
.fhead .w { color: var(--muted); font-size: 12px; }
.notes { color: var(--muted); font-size: 12px; margin-top: 6px; }
.steps { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--line); }
.step { position: relative; margin: 6px 0; }
.step::before { content: ""; position: absolute; left: -14px; top: 12px; width: 10px; border-top: 2px solid var(--line); }
.node { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; background: var(--panel); border: 1px solid var(--line); border-radius: 7px; padding: 4px 9px; font-family: var(--mono); font-size: 12.5px; max-width: 100%; }
.node.dec { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.node.dec .glyph { color: var(--accent); }
.node.ret { background: var(--soft); }
.node.throw { border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); }
.glyph { font-family: system-ui, sans-serif; color: var(--muted); }
.label { font-family: system-ui, sans-serif; font-style: italic; color: var(--ink); opacity: .8; }
.arm { margin: 4px 0 4px 6px; }
.arm > .ah { font-family: var(--mono); font-size: 12px; color: var(--muted); padding: 2px 0; }
.chip { display: inline-flex; align-items: center; gap: 3px; border-radius: 5px; padding: 0 6px; font-family: var(--mono); font-size: 12px; border: 1px solid var(--line); background: var(--bg); }
.chip.fn { cursor: pointer; border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
.chip.fn:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.chip.collapsed { color: var(--muted); }
.chip.repeat { color: var(--muted); border-style: dotted; }
.chip.unknown { border-style: dashed; color: var(--muted); }
.chip.package { border-color: var(--muted); }
.chip.b-database { color: var(--db); border-color: var(--db); }
.chip.b-http { color: var(--http); border-color: var(--http); }
.chip.b-queue { color: var(--queue); border-color: var(--queue); }
.chip.b-sdk { color: var(--sdk); border-color: var(--sdk); }
.tag { font-family: system-ui, sans-serif; font-size: 11px; border-radius: 9px; padding: 0 6px; }
.tag.bad { color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, transparent); }
.tag.changed { color: var(--changed); background: color-mix(in srgb, var(--changed) 12%, transparent); }
.tag.fix { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); }
.sub-flow { margin: 6px 0 6px 18px; padding: 8px 10px; border: 1px dashed color-mix(in srgb, var(--accent) 40%, var(--line)); border-radius: 8px; background: color-mix(in srgb, var(--accent) 3%, var(--bg)); }
.sub-flow > .sh { font-family: var(--mono); font-size: 12.5px; font-weight: 600; margin-bottom: 4px; }
.sub-flow > .sh small { font-weight: 400; color: var(--muted); font-family: system-ui, sans-serif; }
.key { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); margin-top: 8px; }

/* time slider (#28) */
#timeline { display: none; flex-direction: column; gap: 6px; }
#timeline.on { display: flex; }
.tlrow { display: flex; align-items: center; gap: 10px; font-size: 12.5px; }
.tlrow .track { flex: 1; display: flex; flex-direction: column; min-width: 200px; }
.tlrow input[type=range] { width: 100%; margin: 0; accent-color: var(--accent); }
.tlwhen { font-variant-numeric: tabular-nums; min-width: 92px; color: var(--ink); }
.ticks { position: relative; height: 8px; margin: 2px 8px 0; } /* inset by the thumb's half-width so dots sit under their week */
.ticks span { position: absolute; top: 0; width: 6px; height: 6px; border-radius: 3px; background: var(--warn); transform: translateX(-3px); cursor: pointer; }
.marks { display: flex; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.marks .m { border: 1px solid var(--line); border-radius: 6px; padding: 2px 7px; cursor: pointer; background: var(--panel); }
.marks .m:hover { border-color: var(--accent); }
.marks .m b { font-family: var(--mono); font-weight: 500; }
.up { color: var(--bad); } .down { color: var(--good); }
pre.card { font-family: var(--mono); font-size: 11.5px; white-space: pre-wrap; background: var(--soft); border-radius: 6px; padding: 8px; }
.cell.past { opacity: .18; }
svg.hist { width: 100%; height: 46px; display: block; margin: 4px 0 10px; }
</style>
</head>
<body>
<header>
  <h1 id="repo"></h1>
  <span class="meta" id="meta"></span>
  <select id="app" aria-label="App"></select>
  <div class="tabs" role="tablist">
    <button role="tab" id="tab-map" aria-selected="true">Map</button>
    <button role="tab" id="tab-flows" aria-selected="false">Flows</button>
  </div>
  <span class="spacer"></span>
  <input type="search" id="q" placeholder="Find a file, function or entry" aria-label="Search">
</header>
<main>
  <section class="view on" id="view-map">
    <div class="mapwrap">
      <div class="crumbs" id="crumbs"></div>
      <div class="legend">
        <label>Colour <select id="color">
          <option value="untested">untested functions</option>
          <option value="fixes">past fixes</option>
          <option value="coverage">line coverage</option>
          <option value="feature">feature</option>
        </select></label>
        <span class="ramp" id="ramp"></span><span id="rampnote"></span>
        <span>· size = lines of code · click a folder name to zoom</span>
      </div>
      <div id="tree"></div>
      <div id="timeline">
        <div class="tlrow"><span class="tlwhen" id="tlwhen"></span><div class="track"><input type="range" id="tlrange" min="0" value="0" aria-label="Week"><div class="ticks" id="ticks"></div></div><span id="tlnote" class="meta"></span></div>
        <div class="marks" id="marks"></div>
      </div>
    </div>
    <aside id="panel"><div class="empty">Click a file to see its functions, tests and history.</div></aside>
  </section>
  <section class="view" id="view-flows">
    <nav class="entries" id="entries"></nav>
    <div class="flow" id="flow"><div class="empty">Pick an entry point.</div></div>
  </section>
</main>
<script id="data" type="application/json">__DATA__</script>
<script>
(function () {
  var D = JSON.parse(document.getElementById("data").textContent);
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  var state = { app: 0, root: "", color: "untested", sel: null, q: "", flow: 0, t: -1 };

  $("repo").textContent = D.repo;
  $("meta").textContent = "@" + D.head + " · indexed " + D.indexed + (D.coverage ? "" : " · no coverage report") + (D.changeMap ? "" : " · no change map");
  D.apps.forEach(function (a, i) { var o = el("option", null, a.name + (a.kind === "library" ? " (library)" : "")); o.value = i; $("app").appendChild(o); });
  if (D.apps.length < 2) $("app").style.display = "none";
  var big = 0; D.apps.forEach(function (a, i) { if (a.files.length > D.apps[big].files.length) big = i; });
  var want = decodeURIComponent((location.hash.match(/app=([^&]+)/) || [])[1] || "");
  D.apps.forEach(function (a, i) { if (a.name === want) big = i; });
  state.app = big; $("app").value = big;

  function app() { return D.apps[state.app]; }
  function rel(p) { var d = app().dir; return d && p.indexOf(d + "/") === 0 ? p.slice(d.length + 1) : p; }

  // ---------------------------------------------------------------- treemap (ordered: children keep path order)
  function hierarchy(files) {
    var root = { name: "", path: "", size: 0, kids: {}, list: [] };
    files.forEach(function (f) {
      var parts = rel(f.path).split("/"), node = root;
      for (var i = 0; i < parts.length - 1; i++) {
        var key = parts[i];
        if (!node.kids[key]) node.kids[key] = { name: key, path: (node.path ? node.path + "/" : "") + key, size: 0, kids: {}, list: [] };
        node = node.kids[key];
      }
      node.list.push({ name: parts[parts.length - 1], path: f.path, size: f.lines, file: f });
    });
    (function sum(n) { n.size = n.list.reduce(function (s, x) { return s + x.size; }, 0); Object.keys(n.kids).forEach(function (k) { sum(n.kids[k]); n.size += n.kids[k].size; }); })(root);
    return root;
  }
  function children(n) {
    var out = Object.keys(n.kids).sort().map(function (k) { return n.kids[k]; });
    return out.concat(n.list.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; }));
  }
  // squarify without re-sorting, so the layout follows the paths and stays put between runs
  function layout(items, x, y, w, h, out) {
    var total = items.reduce(function (s, i) { return s + i.size; }, 0);
    if (!total || w < 1 || h < 1) return;
    var scale = (w * h) / total, rest = items.slice();
    while (rest.length) {
      var horiz = w >= h, side = horiz ? h : w, row = [], best = Infinity;
      for (var i = 0; i < rest.length; i++) {
        var trial = row.concat([rest[i]]), s = trial.reduce(function (a, t) { return a + t.size * scale; }, 0);
        var len = s / side, worst = 0;
        trial.forEach(function (t) { var o = (t.size * scale) / len; worst = Math.max(worst, Math.max(len / o, o / len)); });
        if (worst > best && row.length) break;
        best = worst; row = trial;
      }
      rest = rest.slice(row.length);
      var area = row.reduce(function (a, t) { return a + t.size * scale; }, 0), thick = area / side, off = 0;
      row.forEach(function (t) {
        var len = (t.size * scale) / thick;
        out.push(horiz ? { item: t, x: x, y: y + off, w: thick, h: len } : { item: t, x: x + off, y: y, w: len, h: thick });
        off += len;
      });
      if (horiz) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    }
  }
  var RAMP = ["--t0", "--t1", "--t2", "--t3", "--t4"];
  var css = function (v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); };
  var FEATURE_COLORS = ["#6c8ebf", "#82b366", "#d6b656", "#b85450", "#9673a6", "#5aa5a8", "#c27c3a", "#7f8c8d", "#d07aa8", "#4f7b52"];
  function past(f) {
    var tl = app().timeline;
    if (!tl || state.t < 0 || state.t >= tl.periods.length - 1) return null;
    return (tl.series[f.path] || [])[state.t] || [0, 0, 0];
  }
  function heat(f) {
    if (state.color === "feature") return null;
    var v, then = past(f);
    if (then) v = then[0] ? then[1] / then[0] : 0; // the slider shows untested functions at that week
    else if (state.color === "untested") v = f.functions ? f.untested / f.functions : 0;
    else if (state.color === "fixes") v = Math.min(f.fixes / 6, 1);
    else { if (f.coverage == null) return "nocov"; v = 1 - f.coverage / 100; }
    return Math.min(4, Math.floor(v * 4.999));
  }
  var features = [];
  function paint(cell, f) {
    if (state.color === "feature") {
      var k = f.feature ? features.indexOf(f.feature) : -1;
      cell.style.background = k < 0 ? css("--t0") : FEATURE_COLORS[k % FEATURE_COLORS.length] + "55";
      return;
    }
    var h = heat(f);
    cell.style.background = h === "nocov" ? "repeating-linear-gradient(45deg," + css("--t0") + " 0 4px," + css("--soft") + " 4px 8px)" : css(RAMP[h]);
  }
  function legend() {
    var r = $("ramp"); r.innerHTML = "";
    if (state.color === "feature") {
      features.slice(0, 10).forEach(function (f, i) { var s = el("span"); s.style.background = FEATURE_COLORS[i] + "88"; s.title = f; r.appendChild(s); });
      $("rampnote").textContent = features.length ? features.slice(0, 6).join(", ") + (features.length > 6 ? "…" : "") + " (inferred)" : "no features yet: run /codeistory:index-ai";
      return;
    }
    RAMP.forEach(function (v) { var s = el("span"); s.style.background = css(v); r.appendChild(s); });
    $("rampnote").textContent = state.color === "untested" ? "none → all public functions untested" : state.color === "fixes" ? "0 → 6+ fix commits" : "covered → uncovered (hatched: no report)";
  }
  function drawMap() {
    var a = app(), tree = $("tree");
    features = [];
    a.files.forEach(function (f) { if (f.feature && features.indexOf(f.feature) < 0) features.push(f.feature); });
    legend();
    tree.innerHTML = "";
    if (!a.files.length) { tree.appendChild(el("div", "empty", "No source files in this app.")); return; }
    var root = hierarchy(a.files), node = root;
    if (state.root) state.root.split("/").forEach(function (p) { if (node.kids[p]) node = node.kids[p]; });
    var crumbs = $("crumbs"); crumbs.innerHTML = "";
    var up = el("a", null, a.name); up.onclick = function () { state.root = ""; drawMap(); }; crumbs.appendChild(up);
    if (state.root) {
      var acc = "";
      state.root.split("/").forEach(function (p) {
        acc = acc ? acc + "/" + p : p;
        crumbs.appendChild(el("span", null, "/"));
        var target = acc, link = el("a", null, p); link.onclick = function () { state.root = target; drawMap(); }; crumbs.appendChild(link);
      });
    }
    crumbs.appendChild(el("span", null, " · " + a.files.length + " files · " + a.files.reduce(function (s, f) { return s + f.functions; }, 0) + " functions"));
    drawTimeline();
    var W = tree.clientWidth, H = tree.clientHeight, q = state.q.toLowerCase();
    (function draw(n, x, y, w, h, depth) {
      var rects = []; layout(children(n), x, y, w, h, rects);
      rects.forEach(function (r) {
        var it = r.item;
        if (it.file) {
          var c = el("div", "cell"); c.style.left = r.x + "px"; c.style.top = r.y + "px"; c.style.width = r.w + "px"; c.style.height = r.h + "px";
          paint(c, it.file);
          var then = past(it.file);
          if (then && !then[0]) c.classList.add("past"); // not written yet at that week
          if (r.w > 46 && r.h > 16) c.textContent = it.name;
          c.title = rel(it.path) + "\n" + it.file.lines + " lines · " + it.file.functions + " functions · " + it.file.untested + " untested" + (it.file.coverage != null ? " · " + it.file.coverage + "% covered" : "") + " · " + it.file.fixes + " fixes" + (it.file.feature ? "\nfeature: " + it.file.feature : "");
          if (q && (it.path.toLowerCase().indexOf(q) < 0 && !it.file.fns.some(function (f) { return f.name.toLowerCase().indexOf(q) >= 0; }))) c.classList.add("dim");
          if (state.sel === it.path) c.classList.add("sel");
          c.onclick = function () { state.sel = it.path; drawMap(); showFile(it.file); };
          tree.appendChild(c);
        } else {
          var g = el("div", "group"); g.style.left = r.x + "px"; g.style.top = r.y + "px"; g.style.width = r.w + "px"; g.style.height = r.h + "px";
          if (r.h > 30 && r.w > 30) {
            var gl = el("div", "gl", it.name + "/"); gl.title = "Zoom into " + it.path;
            gl.onclick = function () { state.root = it.path; drawMap(); };
            g.appendChild(gl);
            tree.appendChild(g);
            draw(it, r.x + 1, r.y + 17, r.w - 2, r.h - 18, depth + 1);
          } else {
            tree.appendChild(g);
            draw(it, r.x, r.y, r.w, r.h, depth + 1);
          }
        }
      });
    })(node, 0, 0, W, H, 0);
  }

  function drawTimeline() {
    var tl = app().timeline, box = $("timeline");
    if (!tl || tl.periods.length < 2) { box.classList.remove("on"); return; }
    box.classList.add("on");
    var r = $("tlrange"), n = tl.periods.length;
    r.max = n - 1;
    if (state.t < 0 || state.t > n - 1) state.t = n - 1;
    r.value = state.t;
    $("tlwhen").textContent = state.t === n - 1 ? "now" : "week of " + tl.periods[state.t];
    $("tlnote").textContent = state.t === n - 1 ? "drag to go back " + n + " weeks" : "colour: untested functions that week · faded: not written yet";
    var ticks = $("ticks"); ticks.innerHTML = "";
    var marks = $("marks"); marks.innerHTML = "";
    tl.marks.forEach(function (m) {
      var i = 0; while (i < n - 1 && tl.periods[i] < m.date) i++;
      var dot = el("span"); dot.style.left = (i / (n - 1) * 100) + "%"; dot.title = m.date + " " + m.sha + " " + m.subject;
      var go = function () { state.t = i; drawMap(); showCommit(m); };
      dot.onclick = go; ticks.appendChild(dot);
      var chip = el("span", "m"); chip.appendChild(el("b", null, m.sha)); chip.appendChild(document.createTextNode(" " + m.subject.slice(0, 48) + " "));
      if (m.opened) chip.appendChild(el("span", "up", "+" + m.opened));
      if (m.closed) chip.appendChild(el("span", "down", " −" + m.closed));
      chip.title = m.date; chip.onclick = go; marks.appendChild(chip);
    });
  }
  function showCommit(m) {
    var p = $("panel"); p.innerHTML = "";
    p.appendChild(el("h2", null, m.sha + "  " + m.date));
    p.appendChild(el("div", "sub", m.subject));
    p.appendChild(el("div", "sub", "opened " + m.opened + " gap" + (m.opened === 1 ? "" : "s") + ", closed " + m.closed));
    p.appendChild(el("pre", "card", m.card));
  }
  function history(f) {
    var tl = app().timeline;
    if (!tl) return null;
    var s = tl.series[f.path] || [], max = 1;
    s.forEach(function (p) { max = Math.max(max, p[2]); });
    var ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), w = 340, h = 40;
    svg.setAttribute("class", "hist"); svg.setAttribute("viewBox", "0 0 " + w + " " + h); svg.setAttribute("preserveAspectRatio", "none");
    var pts = s.map(function (p, i) { return (i / Math.max(1, s.length - 1) * w).toFixed(1) + "," + (h - 2 - p[2] / max * (h - 6)).toFixed(1); }).join(" ");
    var line = document.createElementNS(ns, "polyline");
    line.setAttribute("points", pts); line.setAttribute("fill", "none"); line.setAttribute("stroke", css("--accent")); line.setAttribute("stroke-width", "1.5");
    svg.appendChild(line);
    var title = document.createElementNS(ns, "title"); title.textContent = "open gaps, " + tl.periods[0] + " to now"; svg.appendChild(title);
    return svg;
  }
  $("tlrange").oninput = function () { state.t = Number(this.value); drawMap(); };

  function showFile(f) {
    var p = $("panel"); p.innerHTML = "";
    p.appendChild(el("h2", null, rel(f.path)));
    p.appendChild(el("div", "sub", (f.feature ? "feature: " + f.feature + " (inferred) · " : "") + f.lines + " lines"));
    var st = el("div", "stats");
    [["functions", f.functions], ["untested", f.untested], ["coverage", f.coverage == null ? "—" : f.coverage + "%"], ["commits", f.commits], ["fix commits", f.fixes], ["no doc", f.undocumented]].forEach(function (s) {
      var d = el("div", "stat"); d.appendChild(el("b", null, String(s[1]))); d.appendChild(el("span", null, s[0])); st.appendChild(d);
    });
    p.appendChild(st);
    var hist = history(f);
    if (hist) { p.appendChild(el("div", "sub", "Open gaps over " + app().timeline.periods.length + " weeks")); p.appendChild(hist); }
    var through = [];
    app().flows.forEach(function (fl, i) { if (flowTouches(fl.root, f.path)) through.push(i); });
    if (through.length) {
      p.appendChild(el("div", "sub", "Flows through this file"));
      through.slice(0, 12).forEach(function (i) {
        var l = el("div", "link", app().flows[i].entry.label); l.style.fontFamily = "var(--mono)"; l.style.fontSize = "12.5px";
        l.onclick = function () { state.flow = i; setTab("flows"); };
        p.appendChild(l);
      });
    }
    p.appendChild(el("div", "sub", "Functions")).style.marginTop = "14px";
    f.fns.forEach(function (fn) {
      var d = el("div", "fn"), n = el("div", "n", fn.name + "()");
      n.appendChild(fn.tests ? el("span", "badge good", fn.tests + " test file" + (fn.tests === 1 ? "" : "s")) : fn.gaps.indexOf("no-tests") >= 0 ? el("span", "badge bad", "no tests") : el("span", "badge", "internal"));
      if (fn.changes) n.appendChild(el("span", "badge", fn.changes + " change" + (fn.changes === 1 ? "" : "s")));
      if (fn.callers) n.appendChild(el("span", "badge", fn.callers + " caller" + (fn.callers === 1 ? "" : "s")));
      d.appendChild(n);
      if (fn.summary) d.appendChild(el("div", "sum inferred", fn.summary));
      d.appendChild(el("div", "sum", "lines " + fn.start + "–" + fn.end));
      p.appendChild(d);
    });
  }
  function flowTouches(flow, path) {
    if (flow.path === path) return true;
    var hit = false;
    (function walk(steps) {
      steps.forEach(function (s) {
        (s.targets || []).forEach(function (t) { if (t.path === path || (t.flow && flowTouches(t.flow, path))) hit = true; });
        bodies(s).forEach(walk);
      });
    })(flow.steps);
    return hit;
  }
  function bodies(s) {
    if (s.k === "if") return [s.then, s.else || []];
    if (s.k === "switch") return s.cases.map(function (c) { return c.body; });
    if (s.k === "loop" || s.k === "returnsFn") return [s.body];
    if (s.k === "try") return [s.body, s.catch ? s.catch.body : [], s.finally || []];
    return [];
  }

  // ---------------------------------------------------------------- flows
  function drawEntries() {
    var nav = $("entries"), a = app(), q = state.q.toLowerCase(); nav.innerHTML = "";
    if (!a.flows.length) { nav.appendChild(el("div", "empty", "No entry points found for this app.")); return; }
    var lastKind = null;
    a.flows.forEach(function (f, i) {
      if (q && f.entry.label.toLowerCase().indexOf(q) < 0 && f.root.name.toLowerCase().indexOf(q) < 0) return;
      if (f.entry.kind !== lastKind) { nav.appendChild(el("div", "k", f.entry.kind + "s")); lastKind = f.entry.kind; }
      var e = el("div", "entry" + (i === state.flow ? " sel" : ""), f.entry.label);
      e.appendChild(el("small", null, rel(f.entry.path) + ":" + f.entry.line));
      e.onclick = function () { state.flow = i; drawEntries(); drawFlow(); };
      nav.appendChild(e);
    });
  }
  function tags(list) {
    var frag = document.createDocumentFragment();
    (list || []).forEach(function (t) {
      var cls = t.indexOf("✗") === 0 ? "bad" : t.indexOf("●") === 0 ? "changed" : t.indexOf("⚑") === 0 ? "fix" : "";
      frag.appendChild(el("span", "tag " + cls, t));
    });
    return frag;
  }
  function chip(t, depth) {
    var c;
    if (t.kind === "boundary") { c = el("span", "chip b-" + t.boundary, t.call + "() ⇢ " + t.boundary); c.title = t.pkg || ""; return c; }
    if (t.kind === "package") return el("span", "chip package", t.call + "() → " + t.pkg);
    if (t.kind === "unknown") { c = el("span", "chip unknown", "?" + t.call + "()"); c.title = "Doesn't resolve: shown, not guessed"; return c; }
    if (t.state === "repeat") { c = el("span", "chip repeat", "↺ " + t.call + "()"); c.title = "Shown above, or recursion"; return c; }
    if (t.state === "expanded" && t.flow) {
      c = el("span", "chip fn", (depth < 1 ? "▾ " : "▸ ") + t.call + "()");
      c.title = "Click to show or hide its flow";
      return c;
    }
    c = el("span", "chip collapsed", "▸ " + t.call + "()"); c.title = "Past the depth: cis flow --depth to open"; return c;
  }
  function stepNode(s, depth) {
    var li = el("li", "step"), node = el("div", "node"), subs = [];
    var targets = s.targets || [];
    var byCall = {}; targets.forEach(function (t) { byCall[t.call] = t; });
    var callChips = function (names, joiner) {
      names.forEach(function (n, i) {
        var t = byCall[n];
        if (i) node.appendChild(el("span", "glyph", joiner || "→"));
        if (!t) { node.appendChild(el("span", null, n + "()")); return; }
        var c = chip(t, depth); node.appendChild(c);
        if (t.state === "expanded" && t.flow) subs.push({ chip: c, flow: t.flow, open: depth < 1 });
      });
    };
    var cond = function (glyph, text) {
      node.classList.add("dec"); node.appendChild(el("span", "glyph", glyph)); node.appendChild(el("span", null, text));
      if (s.label) node.appendChild(el("span", "label", "“" + s.label + "”"));
      targets.forEach(function (t) { var c = chip(t, depth); node.appendChild(c); if (t.state === "expanded" && t.flow) subs.push({ chip: c, flow: t.flow, open: depth < 1 }); });
    };
    if (s.k === "do") { if (s.calls.length) callChips(s.calls); else node.appendChild(el("span", "glyph", "(sets values)")); }
    else if (s.k === "defines") { node.appendChild(el("span", "glyph", "defines")); callChips(s.names, ","); }
    else if (s.k === "return") { node.classList.add("ret"); node.appendChild(el("span", "glyph", "return")); node.appendChild(el("span", null, s.value)); targets.forEach(function (t) { var c = chip(t, depth); node.appendChild(c); if (t.state === "expanded" && t.flow) subs.push({ chip: c, flow: t.flow, open: depth < 1 }); }); }
    else if (s.k === "throw") { node.classList.add("throw"); node.appendChild(el("span", "glyph", "throw")); node.appendChild(el("span", null, s.value)); }
    else if (s.k === "jump") { node.appendChild(el("span", "glyph", s.word)); }
    else if (s.k === "if") cond("◆ if", s.cond);
    else if (s.k === "switch") cond("◆ switch", s.subject);
    else if (s.k === "loop") cond("↻", s.head);
    else if (s.k === "try") { node.appendChild(el("span", "glyph", "guarded")); }
    else if (s.k === "returnsFn") { node.appendChild(el("span", "glyph", "returns")); node.appendChild(el("span", null, s.head + " =>")); }
    node.appendChild(tags(s.health));
    li.appendChild(node);
    var arm = function (title, body, mark) {
      var d = el("div", "arm"), h = el("div", "ah", title); if (mark) h.appendChild(tags([mark])); d.appendChild(h);
      d.appendChild(stepList(body, depth)); li.appendChild(d);
    };
    if (s.k === "if") {
      arm("then", s.then, s.arms && s.arms.then);
      if (s.else) {
        if (s.else.length === 1 && s.else[0].k === "if") { var x = el("div", "arm"); x.appendChild(el("div", "ah", "else")); x.appendChild(stepList(s.else, depth)); li.appendChild(x); }
        else arm("else", s.else, s.arms && s.arms["else"]);
      }
    } else if (s.k === "switch") s.cases.forEach(function (c, i) { arm(c.label === "default" ? "default" : "case " + c.label, c.body, s.arms && s.arms[i]); });
    else if (s.k === "loop" || s.k === "returnsFn") li.appendChild(stepList(s.body, depth));
    else if (s.k === "try") { arm("try", s.body); if (s["catch"]) arm("catch " + s["catch"].param, s["catch"].body); if (s["finally"]) arm("finally", s["finally"]); }
    subs.forEach(function (sub) {
      var box = subFlow(sub.flow, depth + 1); box.style.display = sub.open ? "" : "none";
      sub.chip.onclick = function () { var open = box.style.display === "none"; box.style.display = open ? "" : "none"; sub.chip.textContent = (open ? "▾ " : "▸ ") + sub.chip.textContent.slice(2); };
      li.appendChild(box);
    });
    return li;
  }
  function stepList(steps, depth) {
    var ul = el("ul", "steps");
    if (!steps.length) { var li = el("li", "step"); li.appendChild(el("span", "glyph", "(nothing)")); ul.appendChild(li); }
    steps.forEach(function (s) { ul.appendChild(stepNode(s, depth)); });
    return ul;
  }
  function fnHealth(f) { return rel(f.path) + ":" + f.start + (f.fid ? " · " + (f.tests ? f.tests + " test file" + (f.tests === 1 ? "" : "s") : (f.gaps || []).indexOf("no-tests") >= 0 ? "no tests" : "internal") : ""); }
  function subFlow(f, depth) {
    var box = el("div", "sub-flow"), h = el("div", "sh", f.name + "() ");
    h.appendChild(el("small", null, fnHealth(f)));
    box.appendChild(h);
    if (f.summary) box.appendChild(el("div", "sum inferred", f.summary));
    box.appendChild(stepList(f.steps, depth));
    return box;
  }
  function drawFlow() {
    var a = app(), wrap = $("flow"); wrap.innerHTML = "";
    var f = a.flows[state.flow];
    if (!f) { wrap.appendChild(el("div", "empty", "Pick an entry point.")); return; }
    var head = el("div", "fhead");
    head.appendChild(el("div", "t", f.entry.label + "  →  " + (f.root.name === f.entry.label ? "inline handler" : f.root.name + "()")));
    head.appendChild(el("div", "w", fnHealth(f.root)));
    if (f.root.summary) head.appendChild(el("div", "sum inferred", f.root.summary));
    var notes = [f.shown + " calls expanded (depth " + f.depth + ")"];
    if (f.collapsed) notes.push(f.collapsed + " past the depth");
    if (f.boundaries.length) notes.push("leaves the code: " + f.boundaries.join(", "));
    if (f.unknown.length) notes.push(f.unknown.length + " unresolved");
    var h = f.health;
    if (h) notes.push(!h.coverage ? "no coverage report" : (h.untestedBranches + " untested branches, " + h.untestedLines + " untested lines"));
    if (h && h.changed) notes.push(h.changed + " changed on this branch");
    if (h && h.fixed) notes.push(h.fixed + " last touched by a fix");
    head.appendChild(el("div", "notes", notes.join(" · ")));
    var key = el("div", "key");
    ["▾ call: click to open", "⇢ leaves the code", "→ another package", "?: unresolved", "↺ repeat", "✗ untested", "● changed", "⚑ fixed before"].forEach(function (k) { key.appendChild(el("span", null, k)); });
    head.appendChild(key);
    wrap.appendChild(head);
    wrap.appendChild(stepList(f.root.steps, 0));
  }

  function setTab(t) {
    $("tab-map").setAttribute("aria-selected", t === "map"); $("tab-flows").setAttribute("aria-selected", t === "flows");
    $("view-map").classList.toggle("on", t === "map"); $("view-flows").classList.toggle("on", t === "flows");
    if (t === "map") drawMap(); else { drawEntries(); drawFlow(); }
  }
  $("tab-map").onclick = function () { setTab("map"); };
  $("tab-flows").onclick = function () { setTab("flows"); };
  $("app").onchange = function () { state.app = Number(this.value); state.root = ""; state.sel = null; state.flow = 0; state.t = -1; $("panel").innerHTML = '<div class="empty">Click a file to see its functions, tests and history.</div>'; setTab($("view-map").classList.contains("on") ? "map" : "flows"); };
  $("color").onchange = function () { state.color = this.value; drawMap(); };
  $("q").oninput = function () { state.q = this.value; if ($("view-map").classList.contains("on")) drawMap(); else drawEntries(); };
  window.addEventListener("resize", function () { if ($("view-map").classList.contains("on")) drawMap(); });
  setTab("map");
})();
</script>
</body>
</html>`;
