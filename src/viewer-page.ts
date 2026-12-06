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
header { display: flex; align-items: center; gap: 14px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); flex-wrap: wrap; position: relative; }
.results { display: none; position: absolute; top: 48px; right: 16px; width: 480px; max-height: 70vh; overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 6px 24px rgba(0,0,0,.12); z-index: 20; }
.results.on { display: block; }
.hit { padding: 7px 12px; cursor: pointer; border-bottom: 1px solid var(--line); font-size: 13px; }
.hit:hover, .hit.sel { background: var(--soft); }
.hit .kind { display: inline-block; min-width: 54px; font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
.hit b { font-weight: 600; }
.hit small { display: block; color: var(--muted); margin-left: 58px; }
.back { display: inline-block; margin: 0 0 10px; color: var(--accent); cursor: pointer; font-size: 13px; }
.entry.journey { font-family: system-ui, sans-serif; font-weight: 600; }
svg.chart .rmarks { font-size: 10.5px; font-weight: 600; }
svg.chart .rm-bad { fill: var(--bad); } svg.chart .rm-good { fill: var(--good); } svg.chart .rm-warn { fill: var(--warn); }
.fhead .ready { font-size: 12.5px; margin-top: 6px; color: var(--ink); }
svg.chart g.n.hl rect, svg.chart g.n.hl polygon { stroke: var(--warn) !important; stroke-width: 3.5 !important; }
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

/* flowchart */
.chartbar { display: flex; align-items: center; gap: 12px; margin-top: 10px; flex-wrap: wrap; }
.codet { font-size: 12.5px; color: var(--muted); }
.chartwrap { overflow: auto; padding: 8px 0 30px; }
svg.chart { display: block; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
svg.chart .edge { fill: none; stroke: var(--muted); stroke-width: 1.4; }
svg.chart .edge.dashed { stroke-dasharray: 4 3; }
svg.chart .ahead { fill: var(--muted); }
svg.chart .n rect, svg.chart .n polygon { fill: var(--panel); stroke: var(--line); stroke-width: 1.3; }
svg.chart .n.dia polygon { fill: color-mix(in srgb, var(--accent) 7%, var(--panel)); stroke: color-mix(in srgb, var(--accent) 55%, var(--line)); }
svg.chart .n.start rect { fill: color-mix(in srgb, var(--accent) 12%, var(--panel)); stroke: var(--accent); }
svg.chart .n.end rect { fill: color-mix(in srgb, var(--good) 12%, var(--panel)); stroke: var(--good); }
svg.chart .n.end.bad rect { fill: color-mix(in srgb, var(--bad) 12%, var(--panel)); stroke: var(--bad); }
svg.chart .n.end.done rect { fill: var(--soft); stroke: var(--muted); }
svg.chart .n.opens { cursor: pointer; }
svg.chart .n.opens rect { stroke: var(--accent); stroke-width: 1.8; }
svg.chart .n.opens:hover rect { fill: color-mix(in srgb, var(--accent) 10%, var(--panel)); }
svg.chart .n.b-database rect { stroke: var(--db); } svg.chart .n.b-database .ntag { fill: var(--db); }
svg.chart .n.b-http rect { stroke: var(--http); } svg.chart .n.b-http .ntag { fill: var(--http); }
svg.chart .n.b-queue rect { stroke: var(--queue); } svg.chart .n.b-queue .ntag { fill: var(--queue); }
svg.chart .n.b-sdk rect { stroke: var(--sdk); } svg.chart .n.b-sdk .ntag { fill: var(--sdk); }
svg.chart .lbl { font-size: 13px; fill: var(--muted); }
svg.chart .n.ai .lbl, svg.chart .n.start .lbl { fill: var(--ink); font-weight: 500; }
svg.chart .code { font-family: var(--mono); font-size: 10.5px; fill: var(--muted); opacity: .8; }
svg.chart .ntag { font-size: 11px; fill: var(--accent); font-weight: 600; }
svg.chart .yn { font-size: 11.5px; font-weight: 600; }
svg.chart .yn.yes { fill: var(--good); } svg.chart .yn.no { fill: var(--muted); }
svg.chart .hmark { font-size: 11px; fill: var(--bad); }
svg.chart .loopg { font-size: 13px; fill: var(--accent); }
svg.chart .grp { fill: none; stroke: var(--line); stroke-dasharray: 5 4; }
svg.chart .grpt { font-size: 11px; fill: var(--muted); }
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
  <input type="search" id="q" placeholder="Search the code: names, words, error messages, what it does" aria-label="Search" autocomplete="off">
  <div class="results" id="results" role="listbox"></div>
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
  // Sub-flows are stored once (D.refs) and referred to: put them back, sharing one object per distinct sub-flow.
  (function () {
    var done = {};
    var hyd = function (x) {
      (function walk(steps) {
        (steps || []).forEach(function (s) {
          (s.targets || []).forEach(function (t) {
            if (t.flow && t.flow.$ref) { var h = t.flow.$ref; t.flow = D.refs[h]; if (!done[h]) { done[h] = 1; hyd(t.flow); } }
          });
          [s.then, s["else"], s.body, s["finally"], s["catch"] && s["catch"].body].forEach(function (b) { if (b) walk(b); });
          (s.cases || []).forEach(function (c) { walk(c.body); });
        });
      })(x.steps);
    };
    D.apps.forEach(function (a) { a.flows.forEach(function (f) { hyd(f.root); }); });
  })();
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  var state = { app: 0, root: "", color: "untested", sel: null, q: "", flow: 0, t: -1, fview: "auto", code: true, stack: [], stackFor: "" };

  $("repo").textContent = D.repo;
  $("meta").textContent = "@" + D.head + " · indexed " + D.indexed + (D.coverage ? "" : " · no coverage report") + (D.changeMap ? "" : " · no change map");
  D.apps.forEach(function (a, i) { var o = el("option", null, a.name + (a.kind === "library" ? " (library)" : "")); o.value = i; $("app").appendChild(o); });
  if (D.apps.length < 2) $("app").style.display = "none";
  var big = 0; D.apps.forEach(function (a, i) { if (a.files.length > D.apps[big].files.length) big = i; });
  var want = decodeURIComponent((location.hash.match(/app=([^&]+)/) || [])[1] || "");
  D.apps.forEach(function (a, i) { if (a.journey && !D.apps[big].journey) big = i; }); // open on an app with a critical path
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
    if (a.journey) {
      var cp = el("div", "entry journey" + (state.flow === -1 ? " sel" : ""), "★ Critical path");
      cp.appendChild(el("small", null, a.journey.steps.map(function (s) { return s.text; }).join(" → ")));
      cp.onclick = function () { state.flow = -1; state.hl = null; drawEntries(); drawFlow(); };
      nav.appendChild(cp);
    }
    var lastKind = null;
    a.flows.forEach(function (f, i) {
      if (q && f.entry.label.toLowerCase().indexOf(q) < 0 && f.root.name.toLowerCase().indexOf(q) < 0) return;
      if (f.entry.kind !== lastKind) { nav.appendChild(el("div", "k", ({ cli: "commands", procedure: "API procedures", api: "library functions", route: "routes", screen: "screens", tool: "tools", job: "jobs", handler: "handlers" })[f.entry.kind] || f.entry.kind + "s")); lastKind = f.entry.kind; }
      var e = el("div", "entry" + (i === state.flow ? " sel" : ""), f.entry.label);
      e.appendChild(el("small", null, rel(f.entry.path) + ":" + f.entry.line));
      e.onclick = function () { state.flow = i; state.fview = "auto"; drawEntries(); drawFlow(); };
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
  // ---------------------------------------------------------------- readiness marks (Stage 5)
  // A box covers its own lines and everything in its detail and branches; it's marked for what happens in there.
  function rangesOf(n) {
    var out = [];
    (function walk(x) {
      var m = /^(.+):(\d+)(?:-(\d+))?$/.exec(x.at || "");
      if (m) out.push([m[1], Number(m[2]), Number(m[3] || m[2])]);
      ["yes", "no", "body", "detail"].forEach(function (k) { (x[k] || []).forEach(walk); });
    })(n);
    return out;
  }
  function readyMarks(f, n) {
    var r = f.readiness;
    if (!r) return null;
    var rs = rangesOf(n);
    var hit = function (path, a, b) { return rs.some(function (q) { return q[0] === path && a <= q[2] && b >= q[1]; }); };
    var at = function (s) { var i = s.lastIndexOf(":"); return [s.slice(0, i), Number(s.slice(i + 1))]; };
    var marks = [];
    var silent = r.failures.filter(function (x) { var p = at(x.at); return !x.observed && !x.expected && !x.local && hit(p[0], p[1], p[1]); }).length;
    if (silent) marks.push({ t: "⚠ " + silent + " unreported", c: "bad" });
    if (r.cov) {
      // a coverage report: the box's own lines, run or not
      var coverable = 0, run = 0;
      rs.forEach(function (q) { var c = r.cov[q[0]]; if (!c) return; for (var l = q[1]; l <= q[2]; l++) if (c[l] !== undefined) { coverable++; if (c[l] > 0) run++; } });
      if (coverable && !run) marks.push({ t: "✗ never run by tests", c: "bad" });
      else if (coverable && run < coverable) marks.push({ t: "◐ partly run", c: "warn" });
    } else {
      var untested = r.fns.filter(function (fn) { return !fn.tested && hit(fn.path, fn.start, fn.end); }).length;
      if (untested) marks.push({ t: "✗ untested", c: "bad" });
    }
    var kinds = {};
    r.spots.forEach(function (sp) { if (hit(sp.path, sp.start, sp.end)) sp.kinds.forEach(function (k) { kinds[k] = 1; }); });
    if (kinds.metric) marks.push({ t: "▲ metric", c: "good" });
    if (kinds.event) marks.push({ t: "◆ event", c: "good" });
    return marks.length ? marks : null;
  }
  function readyLine(f) {
    var r = f.readiness;
    if (!r) return null;
    var unexpected = r.failures.filter(function (x) { return !x.expected && !x.local; });
    var silent = unexpected.filter(function (x) { return !x.observed; }).length;
    var parts = [r.failures.length + " ways to fail: " + (silent ? silent + " reported by nothing" : "all reported") + ", " + (r.failures.length - unexpected.length) + " expected (4xx)"];
    parts.push(r.success === "metric" || r.success === "event" ? "success emits " + (r.success === "event" ? "an event" : "a metric") : r.success === "log" ? "success is only logged: no metric to alert on" : "success emits nothing");
    if (r.cov) {
      var all = 0, ran = 0;
      Object.keys(r.cov).forEach(function (p) { Object.keys(r.cov[p]).forEach(function (l) { all++; if (r.cov[p][l] > 0) ran++; }); });
      parts.push("tests run " + Math.round((100 * ran) / Math.max(all, 1)) + "% of its lines (coverage report)");
    } else parts.push("tests reach " + r.tested.withTests + " of " + r.tested.functions + " functions");
    return parts.join(" · ");
  }
  function flowIndexOf(step) {
    var a = app(), hit = -1;
    a.flows.forEach(function (fl, i) { if (hit < 0 && fl.entry.label === step.entry && (!step.path || fl.entry.path === step.path)) hit = i; });
    return hit;
  }
  function drawJourney() {
    var a = app(), wrap = $("flow"), j = a.journey;
    var head = el("div", "fhead");
    head.appendChild(el("div", "t", a.name + " · critical path"));
    if (j.summary) head.appendChild(el("div", "sum inferred", j.summary));
    head.appendChild(el("div", "w", "The main journey through this app, start to finish. Click a step to see how it works; inside, click a step to open its branches."));
    wrap.appendChild(head);
    var steps = j.steps.map(function (s, i) {
      var idx = flowIndexOf(s), fl = a.flows[idx];
      var said = fl && ((fl.chart && fl.chart.summary) || fl.root.summary);
      // the critical path's steps say how ready each entry is: failures nothing reports, success nothing measures
      var marks = [];
      var rd = fl && fl.readiness;
      if (rd) {
        var silent = rd.failures.filter(function (x) { return !x.observed && !x.expected && !x.local; }).length;
        if (silent) marks.push({ t: "⚠ " + silent + " unreported", c: "bad" });
        if (rd.success === "metric" || rd.success === "event") marks.push({ t: rd.success === "metric" ? "▲ metric" : "◆ event", c: "good" });
        else marks.push({ t: "no success metric", c: "warn" });
      }
      return { chart: true, k: "do", calls: [], lines: [], label: s.text, at: s.entry + (said ? " · " + said : ""), npath: "j" + i, targets: [], journeyFlow: idx, marks: marks.length ? marks : null };
    });
    var box = el("div", "chartwrap");
    box.appendChild(drawChart({ name: a.name, steps: steps }, { code: true, startText: "Start", endText: "Done" }, function (t) {
      if (t.journey >= 0) { state.flow = t.journey; state.fview = "auto"; state.sstack = []; state.hl = null; drawEntries(); drawFlow(); $("flow").scrollTop = 0; }
    }));
    wrap.appendChild(box);
  }
  function drawFlow() {
    var a = app(), wrap = $("flow"); wrap.innerHTML = "";
    if (state.flow === -1 && a.journey) { drawJourney(); return; }
    var f = a.flows[state.flow];
    if (a.journey) {
      var back = el("a", "back", "← " + a.name + " critical path");
      back.onclick = function () { state.flow = -1; state.hl = null; drawEntries(); drawFlow(); };
      wrap.appendChild(back);
    }
    if (!f) { wrap.appendChild(el("div", "empty", "Pick an entry point.")); return; }
    var head = el("div", "fhead");
    head.appendChild(el("div", "t", f.entry.label));
    var said = (f.chart && f.chart.summary) || f.root.summary;
    if (said) head.appendChild(el("div", "sum inferred", said));
    head.appendChild(el("div", "w", (f.root.fid ? "handled by " + f.root.name + "() · " : "") + fnHealth(f.root)));
    var notes = [f.shown + " calls expanded (depth " + f.depth + ")"];
    if (f.collapsed) notes.push(f.collapsed + " past the depth");
    if (f.boundaries.length) notes.push("leaves the code: " + f.boundaries.join(", "));
    if (f.unknown.length) notes.push(f.unknown.length + " unresolved");
    var h = f.health;
    if (h) notes.push(!h.coverage ? "no coverage report" : (h.untestedBranches + " untested branches, " + h.untestedLines + " untested lines"));
    if (h && h.changed) notes.push(h.changed + " changed on this branch");
    if (h && h.fixed) notes.push(h.fixed + " last touched by a fix");
    var notesEl = el("div", "notes", notes.join(" · "));
    head.appendChild(notesEl);
    var rl = readyLine(f);
    if (rl) head.appendChild(el("div", "ready", "Readiness: " + rl));
    var key = el("div", "key");
    ["▾ call: click to open", "⇢ leaves the code", "→ another package", "?: unresolved", "↺ repeat", "✗ untested", "● changed", "⚑ fixed before"].forEach(function (k) { key.appendChild(el("span", null, k)); });
    head.appendChild(key);
    var bar = el("div", "chartbar"), tabs = el("div", "tabs");
    if (state.fview === "simple" && !f.chart) state.fview = "chart";
    if (state.fview === "auto") state.fview = f.chart ? "simple" : "chart";
    (f.chart ? ["simple", "chart", "outline"] : ["chart", "outline"]).forEach(function (v) {
      var b = el("button", null, v === "simple" ? "Simplified" : v === "chart" ? "Every step" : "Outline"); b.setAttribute("aria-selected", state.fview === v);
      b.onclick = function () { state.fview = v; drawFlow(); }; tabs.appendChild(b);
    });
    bar.appendChild(tabs);
    if (state.fview === "simple") {
      notesEl.style.display = "none"; // depth, unresolved calls, coverage: for "Every step", not for the story
      var ll = el("label", "codet"), lc = el("input"); lc.type = "checkbox"; lc.checked = !!state.slines;
      lc.onchange = function () { state.slines = lc.checked; drawFlow(); };
      ll.appendChild(lc); ll.appendChild(document.createTextNode(" show lines")); bar.appendChild(ll);
      var drawn = el("span", "meta", "Drawn by a model, checked against the code. Click a ▸ box to see the steps inside."); drawn.title = (f.chart.model || "a model") + " · every box cites its lines";
      bar.appendChild(drawn);
    }
    if (state.fview === "chart") {
      var lab = el("label", "codet"), cb = el("input"); cb.type = "checkbox"; cb.checked = state.code;
      cb.onchange = function () { state.code = cb.checked; drawFlow(); };
      lab.appendChild(cb); lab.appendChild(document.createTextNode(" show code")); bar.appendChild(lab);
      bar.appendChild(el("span", "meta", "Black labels: written by a model from the code (inferred). Grey: read straight from the code. Click a ▸ box to open it."));
    }
    head.appendChild(bar);
    wrap.appendChild(head);
    if (state.fview === "outline") { key.style.display = ""; wrap.appendChild(stepList(f.root.steps, 0)); return; }
    if (state.fview === "simple") {
      key.style.display = "none";
      var sbox = el("div", "chartwrap");
      var flowOf = function (fid) {
        var hit = null;
        (function walk(x) {
          if (!x || hit) return;
          if (x.fid === fid) { hit = x; return; }
          (function steps(ss) { (ss || []).forEach(function (s) { (s.targets || []).forEach(function (t) { if (t.flow) walk(t.flow); }); [s.then, s["else"], s.body, s["finally"], s["catch"] && s["catch"].body].forEach(function (b) { if (b) steps(b); }); (s.cases || []).forEach(function (c) { steps(c.body); }); }); })(x.steps);
        })(f.root);
        return hit;
      };
      var toSteps = function (nodes, prefix) {
        return (nodes || []).map(function (n, i) {
          var np = prefix ? prefix + "." + i : String(i);
          var base = { chart: true, label: n.text, at: n.at, line: Number((n.at.match(/:(\d+)/) || [])[1]), detail: n.detail, npath: np, marks: readyMarks(f, n) };
          var fl = n.fn ? flowOf(n.fn) : null;
          if (fl) base.targets = [{ call: fl.name, kind: "fn", state: "expanded", flow: fl }];
          if (n.k === "decision") { base.k = "if"; base.cond = ""; base.then = toSteps(n.yes, np + ".yes"); if (n.no && n.no.length) base["else"] = toSteps(n.no, np + ".no"); return base; }
          if (n.k === "loop") { base.k = "loop"; base.head = ""; base.body = toSteps(n.body, np + ".body"); return base; }
          if (n.k === "end") { base.k = n.bad ? "throw" : "return"; base.value = ""; return base; }
          if (n.k === "next") { base.k = "jump"; base.word = "continue"; return base; }
          base.k = "do"; base.calls = []; base.lines = []; return base;
        });
      };
      if (state.sFor !== state.app + ":" + state.flow) { state.sstack = []; state.sFor = state.app + ":" + state.flow; }
      var lv = [{ name: f.entry.label, nodes: f.chart.steps, prefix: "" }].concat(state.sstack);
      if (lv.length > 1) {
        var sc = el("div", "crumbs");
        lv.forEach(function (x, i) {
          if (i) sc.appendChild(el("span", null, "›"));
          var a3 = el(i === lv.length - 1 ? "b" : "a", null, x.name);
          if (i < lv.length - 1) a3.onclick = function () { state.sstack = state.sstack.slice(0, i); drawFlow(); };
          sc.appendChild(a3);
        });
        wrap.appendChild(sc);
      }
      var here = lv[lv.length - 1];
      var simple = { name: f.root.name, path: f.root.path, start: f.root.start, summary: f.chart.summary || f.root.summary, steps: toSteps(here.nodes, here.prefix) };
      sbox.appendChild(drawChart(simple, { code: !!state.slines, title: here.name, startText: here.name, endText: lv.length > 1 ? "Continue" : "Done" }, function (t) {
        if (t.detail) { state.sstack = state.sstack.concat([{ name: t.call, nodes: t.detail, prefix: t.npath + ".detail" }]); state.hl = null; drawFlow(); $("flow").scrollTop = 0; return; }
        state.fview = "chart"; state.stack = [{ name: t.call + "()", flow: t.flow }]; state.stackFor = state.app + ":" + state.flow; drawFlow(); $("flow").scrollTop = 0;
      }));
      wrap.appendChild(sbox);
      if (f.chart.hidden && f.chart.hidden.length) {
        var hid = el("div", "notes", "Left out as plumbing: " + f.chart.hidden.map(function (h) { return h.what + " (" + h.at.replace(/^.*\//, "") + ")"; }).join(" · "));
        wrap.appendChild(hid);
      }
      return;
    }
    key.style.display = "none";
    if (state.stackFor !== state.app + ":" + state.flow) { state.stack = []; state.stackFor = state.app + ":" + state.flow; }
    var crumbs = el("div", "crumbs");
    var levels = [{ name: f.root.fid ? f.root.name + "()" : f.entry.label, flow: f.root }].concat(state.stack);
    levels.forEach(function (lv, i) {
      if (i) crumbs.appendChild(el("span", null, "›"));
      var a2 = el(i === levels.length - 1 ? "b" : "a", null, lv.name);
      if (i < levels.length - 1) a2.onclick = function () { state.stack = state.stack.slice(0, i); drawFlow(); };
      crumbs.appendChild(a2);
    });
    wrap.appendChild(crumbs);
    var cur = levels[levels.length - 1];
    var sub = el("div", "w", fnHealth(cur.flow)); if (levels.length > 1) wrap.appendChild(sub);
    var box = el("div", "chartwrap");
    box.appendChild(drawChart(cur.flow, { code: state.code, title: levels.length === 1 ? f.entry.label : cur.name, ready: f, path: cur.flow.path }, function (t) {
      state.stack = state.stack.concat([{ name: t.call + "()", flow: t.flow }]); drawFlow(); $("flow").scrollTop = 0;
    }));
    wrap.appendChild(box);
  }

  // ---------------------------------------------------------------- flowchart (plain English)
  // Labels: a model's plain-English label (s.label, inferred and verified) when there is one; otherwise English read
  // from the code. "No" goes straight down, "Yes" branches right, so guard clauses read as side exits.
  var NS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, text) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }
  function words(id) {
    return String(id).replace(/^[#_]+/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function cap(s) { s = String(s).trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function plainName(call) {
    var parts = String(call).split("."), m = parts[parts.length - 1], obj = parts.length > 1 ? parts[parts.length - 2] : "";
    var w = words(m);
    if (obj && obj !== "this" && obj !== "self") w += " " + (/^(get|set|delete|update|create|add|remove|find|save|load|read|write|send|fetch|query|insert|commit|close|open)\b/.test(w) ? "" : "on ") + words(obj);
    return cap(w.replace(/\s+/g, " ").trim());
  }
  function plainExpr(x) {
    x = String(x).trim().replace(/^\((.*)\)$/, "$1");
    var m;
    if ((m = /^(.*?)\s*(&&| and )\s*(.*)$/.exec(x))) return plainExpr(m[1]) + " and " + plainExpr(m[3]).replace(/^./, function (c) { return c.toLowerCase(); });
    if ((m = /^(.*?)\s*(\|\|| or )\s*(.*)$/.exec(x))) return plainExpr(m[1]) + " or " + plainExpr(m[3]).replace(/^./, function (c) { return c.toLowerCase(); });
    if ((m = /^(?:!|not\s+)(.*)$/.exec(x))) return "No " + words(m[1].replace(/\(.*\)$/, ""));
    if ((m = /^(.*?)\s+is\s+not\s+None$/.exec(x))) return "Has " + words(m[1]);
    if ((m = /^(.*?)\s+is\s+None$/.exec(x))) return "No " + words(m[1]);
    if ((m = /^(.*?)\s*(===|==|!==|!=|>=|<=|>|<| not in | in )\s*(.*)$/.exec(x))) {
      var op = { "===": "is", "==": "is", "!==": "is not", "!=": "is not", ">=": "is at least", "<=": "is at most", ">": "is more than", "<": "is less than", " in ": "is in", " not in ": "is not in" }[m[2]];
      return cap(words(m[1]) + " " + op + " " + m[3].replace(/^['"]|['"]$/g, ""));
    }
    if (/^[\w$.]+\(.*\)$/.test(x)) return cap(words(x.replace(/\(.*$/, "").split(".").pop()));
    return cap(words(x));
  }
  function plainStep(s) {
    if (s.chart) return { text: cap(s.label) + (s.k === "if" && !/\?$/.test(s.label) ? "?" : ""), code: s.journeyFlow !== undefined ? s.at : String(s.at).replace(/^.*\//, ""), ai: true };
    var code = "", text = "", m;
    if (s.k === "if") { code = "if " + s.cond; text = plainExpr(s.cond) + "?"; }
    else if (s.k === "switch") { code = "switch " + s.subject; text = "Which " + words(s.subject) + "?"; }
    else if (s.k === "loop") { code = s.head; text = (m = /(?:for|for each)\s*\(?\s*(?:const|let|var)?\s*([\w$]+)\s+(?:of|in)\s+([\w$.]+)/.exec(s.head)) ? "For each " + words(m[1]) + " in " + words(m[2]) : "Repeat: " + s.head; }
    else if (s.k === "do") { code = s.calls.length ? s.calls.map(function (c) { return c + "()"; }).join(", ") : "sets values"; text = s.calls.length ? s.calls.slice(0, 3).map(plainName).join(", then ").replace(/, then (.)/g, function (a, c) { return ", then " + c.toLowerCase(); }) : "Prepare values"; }
    else if (s.k === "return") { code = "return " + s.value; m = /\b([1-5]\d\d)\b/.exec(s.value); text = m ? "Respond with " + m[1] : s.value ? "Hand back " + words(s.value.replace(/\(.*$/s, "")).slice(0, 40) : "Finish"; }
    else if (s.k === "throw") { code = "throw " + s.value; m = /\b([45]\d\d)\b/.exec(s.value); var d = /detail\s*=\s*["']([^"']+)/.exec(s.value) || /\(\s*["']([^"']+)/.exec(s.value); text = "Stop" + (m ? " with error " + m[1] : " with an error") + (d ? ": " + d[1] : ""); }
    else if (s.k === "try") { code = "try"; text = "Try the following"; }
    else if (s.k === "jump") { code = s.word; text = s.word === "break" ? "Stop repeating" : "Skip to the next one"; }
    else if (s.k === "defines") { code = "defines " + s.names.join(", "); text = "Set up handlers: " + s.names.map(words).join(", "); }
    else if (s.k === "returnsFn") { code = s.head + " =>"; text = "Hand back a function that runs:"; }
    return { text: s.label ? cap(s.label) + (s.k === "if" && !/\?$/.test(s.label) ? "?" : "") : text, code: code, ai: !!s.label };
  }
  function wrapText(t, max) {
    var out = [], line = "";
    String(t).split(/\s+/).forEach(function (w) {
      if ((line + " " + w).trim().length > max && line) { out.push(line); line = w; } else line = (line + " " + w).trim();
    });
    if (line) out.push(line);
    return out.slice(0, 4);
  }

  var BOX_W = 236, GAP = 26, GAPX = 46, LINE = 16;
  // A block: { w, h, cx, els: [...], open } in its own coordinates; the flow enters at (cx, 0) and leaves at (cx, h).
  function seq(steps, ctx) {
    var kids = steps.map(function (s) { return layStep(s, ctx); }).filter(Boolean);
    if (!kids.length) return { w: 0, h: 0, cx: 0, els: [], open: true };
    var X = 0; kids.forEach(function (k) { X = Math.max(X, k.cx); });
    var w = 0, y = 0, els = [], open = true;
    kids.forEach(function (k, i) {
      if (i) {
        if (open) els.push({ t: "line", pts: [[X, y], [X, y + GAP]], arrow: true });
        y += GAP;
      }
      var dx = X - k.cx;
      k.els.forEach(function (e) { els.push(shift(e, dx, y)); });
      w = Math.max(w, dx + k.w);
      y += k.h;
      open = k.open;
    });
    return { w: w, h: y, cx: X, els: els, open: open };
  }
  function shift(e, dx, dy) {
    var o = {}; for (var k in e) o[k] = e[k];
    if (e.pts) o.pts = e.pts.map(function (p) { return [p[0] + dx, p[1] + dy]; });
    if (e.x != null) o.x = e.x + dx;
    if (e.y != null) o.y = e.y + dy;
    return o;
  }
  function textBox(kind, s, ctx, extra) {
    var p = plainStep(s), lines = wrapText(p.text, kind === "dia" ? 24 : 32);
    var showCode = ctx.code && p.code;
    var codeLines = showCode ? wrapText(p.code.length > 70 ? p.code.slice(0, 69) + "…" : p.code, 38).slice(0, 2) : [];
    var marks = s.marks && s.marks.length ? s.marks : null;
    var h = lines.length * LINE + codeLines.length * 13 + 18 + (extra && extra.tag ? 16 : 0) + (marks ? 15 : 0);
    var w = kind === "dia" ? 250 : BOX_W;
    if (kind === "dia") h = Math.max(70, h + 30);
    return { t: kind, x: 0, y: 0, w: w, h: h, lines: lines, code: codeLines, ai: p.ai, step: s, tag: extra && extra.tag, open: extra && extra.open, ends: extra && extra.ends, marks: marks };
  }
  function layStep(s, ctx) {
    var targets = s.targets || [];
    var bound = targets.filter(function (t) { return t.kind === "boundary"; }).map(function (t) { return t.boundary; });
    var opens = targets.filter(function (t) { return t.state === "expanded" && t.flow; });
    var tag = bound.length ? "⇢ " + bound.filter(function (b, i) { return bound.indexOf(b) === i; }).join(", ") : opens.length ? "▸ open " + opens.map(function (t) { return t.call + "()"; }).slice(0, 2).join(", ") : null;
    if (s.journeyFlow !== undefined) {
      tag = s.journeyFlow >= 0 ? "▸ see how it works" : null;
      opens = s.journeyFlow >= 0 ? [{ call: s.label, journey: s.journeyFlow }] : [];
    }
    if (s.detail && s.detail.length) {
      // a model-drawn box with steps inside: clicking opens them as their own small chart
      var inside = (function n(xs) { return xs.reduce(function (a, x) { return a + 1 + n(x.yes || []) + n(x.no || []) + n(x.body || []); }, 0); })(s.detail);
      tag = "▸ " + inside + " step" + (inside === 1 ? "" : "s") + " inside";
      opens = [{ call: s.label, detail: s.detail, npath: s.npath }];
    }
    if (s.k === "if") {
      var d = textBox("dia", s, ctx, { tag: null });
      var X = d.w / 2;
      var no = seq(s["else"] || [], ctx), yes = seq(s.then, ctx);
      var els = [d], belowY = d.h + GAP;
      var noX = X;
      var rightOfSpine = Math.max(d.w / 2, no.w - no.cx);
      var yesLeft = X + rightOfSpine + GAPX, yesX = yesLeft + yes.cx, yesY = d.h / 2 + GAP;
      els.push({ t: "line", pts: [[X + d.w / 2, d.h / 2], [yesX, d.h / 2], [yesX, yesY]], arrow: true });
      els.push({ t: "tag", x: X + d.w / 2 + 8, y: d.h / 2 - 6, text: "Yes", cls: "yes" });
      yes.els.forEach(function (e) { els.push(shift(e, yesLeft, yesY)); });
      var noTop = no.h ? belowY : d.h; // an empty "No" continues straight on: the next step's arrow draws it
      if (no.h) els.push({ t: "line", pts: [[X, d.h], [X, noTop]], arrow: true });
      els.push({ t: "tag", x: X + 8, y: d.h + 14, text: "No", cls: "no" });
      if (!no.h) no.h = 0;
      no.els.forEach(function (e) { els.push(shift(e, X - no.cx, noTop)); });
      var noBottom = noTop + no.h, yesBottom = yesY + yes.h;
      var open = no.open || yes.open;
      var mergeY = Math.max(noBottom, yesBottom) + (yes.open ? GAP : 0);
      if (open) {
        if (no.open && mergeY > noBottom) els.push({ t: "line", pts: [[X, noBottom], [X, mergeY]] });
        if (yes.open) els.push({ t: "line", pts: [[yesX, yesBottom], [yesX, mergeY], [X, mergeY]] });
      }
      return { w: yesLeft + Math.max(yes.w, 60), h: open ? mergeY : Math.max(noBottom, yesBottom), cx: X, els: els, open: open };
    }
    if (s.k === "switch") {
      var dd = textBox("dia", s, ctx, {}), cols = s.cases.map(function (c) { return { c: c, b: seq(c.body, ctx) }; });
      var x = 0, top = dd.h + GAP + 10, els2 = [], tops = [], maxB = 0;
      cols.forEach(function (col) { col.x = x; tops.push(x + col.b.cx); x += Math.max(col.b.w, 120) + 24; maxB = Math.max(maxB, col.b.h); });
      var Xs = tops[0] || dd.w / 2;
      var dx0 = Math.max(0, dd.w / 2 - Xs);
      dd.x = Xs + dx0 - dd.w / 2; els2.push(dd);
      cols.forEach(function (col, i) {
        var cx = tops[i] + dx0;
        els2.push({ t: "line", pts: [[Xs + dx0, dd.h], [Xs + dx0, dd.h + 12], [cx, dd.h + 12], [cx, top]], arrow: true });
        els2.push({ t: "tag", x: cx + 6, y: dd.h + 26, text: col.c.label === "default" ? "otherwise" : String(col.c.label).slice(0, 24), cls: "no" });
        col.b.els.forEach(function (e) { els2.push(shift(e, col.x + dx0, top)); });
        if (col.b.open) els2.push({ t: "line", pts: [[cx, top + col.b.h], [cx, top + maxB + 14], [Xs + dx0, top + maxB + 14]] });
      });
      return { w: Math.max(x + dx0, dd.w), h: top + maxB + 14, cx: Xs + dx0, els: els2, open: cols.some(function (c) { return c.b.open; }) || !cols.length };
    }
    if (s.k === "loop" || s.k === "returnsFn") {
      var hb = textBox("box", s, ctx, { tag: tag, open: s.detail && s.detail.length ? opens[0] : null }); hb.loop = s.k === "loop";
      var body = seq(s.body, ctx), inset = 28;
      var X2 = Math.max(hb.w / 2, inset + body.cx);
      hb.x = X2 - hb.w / 2;
      var els3 = [hb], by = hb.h + GAP;
      els3.push({ t: "line", pts: [[X2, hb.h], [X2, by]], arrow: true });
      body.els.forEach(function (e) { els3.push(shift(e, X2 - body.cx, by)); });
      var end = by + body.h;
      if (s.k === "loop" && body.open) els3.push({ t: "line", pts: [[X2, end], [X2, end + 10], [Math.min(hb.x, X2 - body.cx) - 14, end + 10], [Math.min(hb.x, X2 - body.cx) - 14, hb.h / 2], [hb.x, hb.h / 2]], arrow: true, dashed: true });
      var minX = Math.min(hb.x, X2 - body.cx) - 20;
      var g = { w: Math.max(hb.x + hb.w, X2 - body.cx + body.w) - minX, h: end + (s.k === "loop" ? 18 : 0), cx: X2 - minX, els: els3.map(function (e) { return shift(e, -minX, 0); }), open: s.k === "loop" || body.open };
      return g;
    }
    if (s.k === "try") {
      var tb = seq(s.body, ctx), cb = s["catch"] ? seq(s["catch"].body, ctx) : null, fb = s["finally"] ? seq(s["finally"], ctx) : null;
      var X3 = tb.cx, els4 = [];
      tb.els.forEach(function (e) { els4.push(shift(e, 0, 18)); });
      els4.unshift({ t: "group", x: -8, y: 0, w: tb.w + 16, h: tb.h + 30, text: cb ? "If any of this fails ↘" : "Whatever happens here, the last step runs ↓" });
      var w4 = tb.w + 8, h4 = tb.h + 30, open4 = tb.open;
      if (cb) {
        var cl = tb.w + 8 + GAPX;
        els4.push({ t: "line", pts: [[tb.w + 8, 12], [cl + cb.cx, 12], [cl + cb.cx, 30]], arrow: true, dashed: true });
        cb.els.forEach(function (e) { els4.push(shift(e, cl, 30)); });
        if (cb.open) els4.push({ t: "line", pts: [[cl + cb.cx, 30 + cb.h], [cl + cb.cx, Math.max(h4, 30 + cb.h) + 12], [X3, Math.max(h4, 30 + cb.h) + 12]] });
        w4 = cl + cb.w; h4 = Math.max(h4, 30 + cb.h) + 12; open4 = tb.open || cb.open;
      }
      if (fb) { els4.push({ t: "line", pts: [[X3, h4], [X3, h4 + GAP]], arrow: true }); fb.els.forEach(function (e) { els4.push(shift(e, X3 - fb.cx, h4 + GAP)); }); h4 += GAP + fb.h; }
      return { w: w4, h: h4, cx: X3, els: els4, open: open4 };
    }
    if (s.k === "return" || s.k === "throw") {
      stepMarks(s, ctx);
      var t = textBox("end", s, ctx, { tag: tag, open: opens[0] }); t.bad = s.k === "throw" || /\b[45]\d\d\b/.test(s.value) || (!!s.label && /^(stop|fail|reject|deny|abort)|\bfails?\b|\berror\b/i.test(s.label));
      return { w: t.w, h: t.h, cx: t.w / 2, els: [t], open: false };
    }
    if (s.k === "jump") { var j = textBox("end", s, ctx, { tag: tag, open: s.detail && s.detail.length ? opens[0] : null }); j.done = true; return { w: j.w, h: j.h, cx: j.w / 2, els: [j], open: false }; }
    stepMarks(s, ctx);
    var b = textBox("box", s, ctx, { tag: tag, open: opens[0] });
    b.bound = bound[0];
    return { w: b.w, h: b.h, cx: b.w / 2, els: [b], open: true };
  }

  // "Every step": a step's own lines get the same readiness marks as a model-drawn box
  function stepMarks(s, ctx) {
    // shared sub-flows: a step's marks belong to the entry they were worked out for
    if (s.chart || !ctx.ready || !ctx.path || !s.line) return;
    if (s.marksFor === ctx.ready) return;
    s.marksFor = ctx.ready;
    var ls = s.k === "do" && s.lines && s.lines.length ? s.lines : [s.line];
    s.marks = readyMarks(ctx.ready, { at: ctx.path + ":" + Math.min.apply(null, ls) + "-" + Math.max.apply(null, ls) });
  }
  function drawChart(f, ctx, onOpen) {
    var start = { t: "start", x: 0, y: 0, w: BOX_W, h: 0, lines: wrapText(ctx.startText || (f.summary ? f.summary : "Start: " + (ctx.title || f.name)), 34).slice(0, 3) };
    start.h = start.lines.length * LINE + 18;
    var body = seq(f.steps, ctx);
    var X = Math.max(start.w / 2, body.cx), els = [shift(start, X - start.w / 2, 0)];
    var y0 = start.h + GAP;
    els.push({ t: "line", pts: [[X, start.h], [X, y0]], arrow: true });
    body.els.forEach(function (e) { els.push(shift(e, X - body.cx, y0)); });
    var H = y0 + body.h;
    if (body.open) { els.push({ t: "line", pts: [[X, H], [X, H + GAP]], arrow: true }); els.push({ t: "end", x: X - 60, y: H + GAP, w: 120, h: 30, lines: [ctx.endText || "Done"], code: [], done: true }); H += GAP + 30; }
    var W = Math.max(X + start.w / 2, X - body.cx + body.w) + 40;
    var svg = sv("svg", { "class": "chart", width: W + 40, height: H + 40, viewBox: "-20 -20 " + (W + 40) + " " + (H + 40), role: "img", "aria-label": "Flowchart of " + f.name });
    var defs = sv("defs", {}), mk = sv("marker", { id: "ah", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
    mk.appendChild(sv("path", { d: "M0,0 L10,5 L0,10 z", "class": "ahead" })); defs.appendChild(mk); svg.appendChild(defs);
    els.filter(function (e) { return e.t === "group"; }).forEach(function (e) {
      svg.appendChild(sv("rect", { x: e.x, y: e.y, width: e.w, height: e.h, rx: 10, "class": "grp" }));
      svg.appendChild(sv("text", { x: e.x + e.w - 8, y: e.y + 12, "text-anchor": "end", "class": "grpt" }, e.text));
    });
    els.filter(function (e) { return e.t === "line"; }).forEach(function (e) {
      var p = sv("polyline", { points: e.pts.map(function (q) { return q.join(","); }).join(" "), "class": "edge" + (e.dashed ? " dashed" : "") });
      if (e.arrow) p.setAttribute("marker-end", "url(#ah)");
      svg.appendChild(p);
    });
    els.forEach(function (e) {
      if (e.t === "tag") { svg.appendChild(sv("text", { x: e.x, y: e.y, "class": "yn " + e.cls }, e.text)); return; }
      if (e.t !== "box" && e.t !== "dia" && e.t !== "end" && e.t !== "start") return;
      var g = sv("g", { "class": "n " + e.t + (e.bad ? " bad" : "") + (e.done ? " done" : "") + (e.bound ? " b-" + e.bound : "") + (e.open ? " opens" : "") + (e.ai ? " ai" : "") + (e.step && e.step.npath && state.hl && state.hl === e.step.npath ? " hl" : "") });
      var cx = e.x + e.w / 2;
      if (e.t === "dia") g.appendChild(sv("polygon", { points: [[cx, e.y], [e.x + e.w, e.y + e.h / 2], [cx, e.y + e.h], [e.x, e.y + e.h / 2]].map(function (q) { return q.join(","); }).join(" ") }));
      else g.appendChild(sv("rect", { x: e.x, y: e.y, width: e.w, height: e.h, rx: e.t === "end" || e.t === "start" ? Math.min(e.h / 2, 18) : 7 }));
      if (e.loop) g.appendChild(sv("text", { x: e.x + 8, y: e.y + 15, "class": "loopg" }, "↻"));
      var n = (e.lines || []).length + (e.code || []).length + (e.tag ? 1 : 0);
      var ty = e.y + e.h / 2 - ((e.lines || []).length * LINE + (e.code || []).length * 13 + (e.tag ? 16 : 0) + (e.marks ? 15 : 0)) / 2 + 12;
      (e.lines || []).forEach(function (l) { g.appendChild(sv("text", { x: cx, y: ty, "text-anchor": "middle", "class": "lbl" }, l)); ty += LINE; });
      (e.code || []).forEach(function (l) { g.appendChild(sv("text", { x: cx, y: ty, "text-anchor": "middle", "class": "code" }, l)); ty += 13; });
      if (e.tag) { g.appendChild(sv("text", { x: cx, y: ty + 3, "text-anchor": "middle", "class": "ntag" }, e.tag)); ty += 16; }
      if (e.marks) {
        // readiness marks: problems in red, signals in green
        var mt = sv("text", { x: cx, y: ty + 2, "text-anchor": "middle", "class": "rmarks" });
        e.marks.forEach(function (m, i) { var sp = sv("tspan", { "class": "rm-" + m.c }, (i ? "  " : "") + m.t); mt.appendChild(sp); });
        g.appendChild(mt);
      }
      if (e.step && e.step.health && e.step.health.length) {
        var hv = e.step.health.join(" ");
        g.appendChild(sv("text", { x: e.x + e.w - 4, y: e.y + 12, "text-anchor": "end", "class": "hmark" }, (hv.indexOf("✗") >= 0 ? "✗" : "") + (hv.indexOf("⚑") >= 0 ? "⚑" : "") + (hv.indexOf("●") >= 0 ? "●" : "")));
      }
      var tip = [];
      if (e.step) { var p = plainStep(e.step); tip.push(p.code); tip.push(p.ai ? "Label written by a model (inferred)" : "Label read from the code"); tip.push("line " + e.step.line); }
      if (e.open) tip.push(e.open.detail ? "Click to see the steps inside" : "Click to open " + e.open.call + "()");
      if (tip.length) g.appendChild(sv("title", {}, tip.join("\n")));
      if (e.open) g.addEventListener("click", function () { onOpen(e.open); });
      svg.appendChild(g);
    });
    return svg;
  }

  function setTab(t) {
    $("tab-map").setAttribute("aria-selected", t === "map"); $("tab-flows").setAttribute("aria-selected", t === "flows");
    $("view-map").classList.toggle("on", t === "map"); $("view-flows").classList.toggle("on", t === "flows");
    if (t === "map") drawMap(); else { drawEntries(); drawFlow(); }
  }
  $("tab-map").onclick = function () { setTab("map"); };
  $("tab-flows").onclick = function () { setTab("flows"); };
  $("app").onchange = function () { state.app = Number(this.value); state.root = ""; state.sel = null; state.flow = app().journey ? -1 : 0; state.t = -1; $("panel").innerHTML = '<div class="empty">Click a file to see its functions, tests and history.</div>'; setTab($("view-map").classList.contains("on") ? "map" : "flows"); };
  $("color").onchange = function () { state.color = this.value; drawMap(); };
  // ---------------------------------------------------------------- search
  // The same rows and weights as "cis search": name 10, meaning 6, docs 4, strings 3, code 1.5. Every word must
  // match the start of a word in the row ("pass" finds "password"); a trailing s is ignored ("passwords").
  var S = null, W = [10, 6, 4, 3, 1.5], hits = [], hitSel = 0;
  function prepared() {
    if (S) return S;
    S = (D.search || []).map(function (r) {
      return { k: r[0], ref: r[1], path: r[2], line: r[3], name: r[0] === "fn" ? String(r[4]).split(" ")[0] : r[4], meaning: r[5], strings: r[7], f: [r[4], r[5], r[6], r[7], r[8]].map(function (t) { return String(t || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean); }) };
    });
    return S;
  }
  function find(q) {
    var terms = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(function (t) { return t.length > 1; }).map(function (t) { return t.length > 3 && /s$/.test(t) ? t.slice(0, -1) : t; });
    if (!terms.length) return [];
    var out = [];
    prepared().forEach(function (r) {
      var score = 0;
      for (var i = 0; i < terms.length; i++) {
        var best = 0;
        for (var c = 0; c < 5; c++) {
          if (W[c] <= best) continue;
          var ws = r.f[c];
          for (var k = 0; k < ws.length; k++) if (ws[k].indexOf(terms[i]) === 0) { best = W[c]; break; }
        }
        if (!best) return;
        score += best;
      }
      out.push({ r: r, s: score + (r.k === "box" ? 0.5 : 0) });
    });
    out.sort(function (a, b) { return b.s - a.s; });
    return out.slice(0, 14).map(function (x) { return x.r; });
  }
  function entryLabelOf(key) { return key.replace(/^entry:[^:]*:/, "").replace(/ @ .*$/, ""); }
  function showHits() {
    var box = $("results"); box.innerHTML = "";
    if (!hits.length) { box.classList.toggle("on", !!$("q").value.trim()); if ($("q").value.trim()) box.appendChild(el("div", "hit", "Nothing matches.")); return; }
    hits.forEach(function (r, i) {
      var h = el("div", "hit" + (i === hitSel ? " sel" : ""));
      h.appendChild(el("span", "kind", r.k === "fn" ? "function" : r.k === "box" ? "chart" : "entry"));
      h.appendChild(el("b", null, r.k === "fn" ? r.name + "()" : r.k === "box" ? r.name : entryLabelOf(r.ref)));
      var sub = r.k === "box" ? "in " + entryLabelOf(r.ref.split("#")[0]) + " · " + rel(r.path) + ":" + r.line : r.path + ":" + r.line;
      if (r.k === "fn" && r.meaning) sub += " · " + r.meaning.split(" · ")[0].slice(0, 80);
      else if (r.k === "entry" && r.meaning) sub = r.meaning.slice(0, 90);
      h.appendChild(el("small", null, sub));
      h.onmousedown = function (e) { e.preventDefault(); go(r); };
      box.appendChild(h);
    });
    box.classList.add("on");
  }
  function go(r) {
    $("results").classList.remove("on");
    if (r.k === "box" || r.k === "entry") {
      var key = r.ref.split("#")[0], npath = r.ref.split("#")[1];
      for (var ai = 0; ai < D.apps.length; ai++) {
        var fi = -1;
        D.apps[ai].flows.forEach(function (f, i) { if (fi < 0 && f.key === key) fi = i; });
        if (fi < 0) continue;
        var f = D.apps[ai].flows[fi];
        state.app = ai; $("app").value = ai; state.flow = fi; state.fview = f.chart ? "simple" : "auto";
        state.sFor = ai + ":" + fi; state.sstack = []; state.hl = null;
        if (npath && f.chart) {
          // open each level on the way to the box, then highlight it
          var toks = npath.split("."), cur = f.chart.steps, prefix = "", stack = [];
          for (var i = 0; i < toks.length; i++) {
            var idx = Number(toks[i]), node = cur && cur[idx], p = prefix ? prefix + "." + idx : String(idx), k = toks[i + 1];
            if (!node) break;
            if (!k) { state.hl = p; break; }
            i++;
            if (k === "detail") { stack.push({ name: node.text, nodes: node.detail, prefix: p + ".detail" }); prefix = p + ".detail"; cur = node.detail; }
            else { prefix = p + "." + k; cur = node[k]; }
          }
          state.sstack = stack;
        }
        setTab("flows");
        setTimeout(function () { var x = document.querySelector("svg.chart .n.hl"); if (x) x.scrollIntoView({ block: "center" }); }, 30);
        return;
      }
    }
    for (var aj = 0; aj < D.apps.length; aj++) {
      var file = D.apps[aj].files.filter(function (x) { return x.path === r.path; })[0];
      if (!file) continue;
      state.app = aj; $("app").value = aj; state.root = ""; state.sel = r.path;
      setTab("map"); showFile(file);
      return;
    }
  }
  $("q").oninput = function () {
    hits = find(this.value); hitSel = 0; showHits();
  };
  $("q").onkeydown = function (e) {
    if (e.key === "Escape") { $("results").classList.remove("on"); this.blur(); }
    else if (e.key === "ArrowDown" && hits.length) { hitSel = Math.min(hits.length - 1, hitSel + 1); showHits(); e.preventDefault(); }
    else if (e.key === "ArrowUp" && hits.length) { hitSel = Math.max(0, hitSel - 1); showHits(); e.preventDefault(); }
    else if (e.key === "Enter" && hits[hitSel]) go(hits[hitSel]);
  };
  $("q").onblur = function () { setTimeout(function () { $("results").classList.remove("on"); }, 150); };
  $("q").onfocus = function () { if (hits.length) showHits(); };
  window.addEventListener("resize", function () { if ($("view-map").classList.contains("on")) drawMap(); });
  // Open on the critical path when a model has drawn one: the story first, the map a tab away.
  if (app().journey) { state.flow = -1; setTab("flows"); } else setTab("map");
})();
</script>
</body>
</html>`;
