/**
 * The `cis view` page: one self-contained HTML document (no network, no dependencies). The data is embedded
 * as JSON by viewer.ts; this file only lays it out. Written without template literals or "${" so it can live
 * in a String.raw template.
 *
 * Three views (#58): an Overview (what the app does, its main journey with screenshots, what needs attention),
 * How it works (every entry point grouped by area, each with its flowchart, its live check and what can go
 * wrong), and Files (folders and files with their tests and fixes).
 */

export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root {
  --bg: #f6f7f9; --panel: #ffffff; --ink: #16191d; --ink2: #3d434b; --muted: #6a717b; --line: #e4e7eb; --soft: #f0f2f5; --hover: #f3f5f8;
  --accent: #2563eb; --accent-soft: #eaf1fe; --bad: #c2410c; --bad-soft: #fdf0e9; --warn: #a16207; --warn-soft: #fdf6e3; --good: #15803d; --good-soft: #eaf6ee;
  --db: #7c3aed; --http: #0e7490; --queue: #b45309; --sdk: #854d0e;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --r: 10px; --shadow: 0 1px 2px rgba(16,24,40,.05), 0 1px 3px rgba(16,24,40,.06);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1114; --panel: #171a1e; --ink: #e8eaed; --ink2: #c4c8ce; --muted: #8b929b; --line: #2a2f36; --soft: #1f2328; --hover: #22272d;
    --accent: #7aa7ff; --accent-soft: #1b2740; --bad: #ff8a5c; --bad-soft: #3a2219; --warn: #e3b341; --warn-soft: #342b14; --good: #4cc37a; --good-soft: #15301f;
    --db: #b49aff; --http: #4fd1d3; --queue: #ffa36b; --sdk: #e6c56a; --shadow: none;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { background: var(--bg); color: var(--ink); font: 15px/1.5 var(--sans); display: flex; flex-direction: column; -webkit-font-smoothing: antialiased; }
button { font: inherit; color: inherit; }
a { color: var(--accent); text-decoration: none; cursor: pointer; }
a:hover { text-decoration: underline; }
.mono { font-family: var(--mono); font-size: .86em; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.small.bad { color: var(--bad); margin-top: 6px; }
.inferred { font-style: normal; }
.inferred::after { content: "written by a model"; margin-left: 8px; font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 9px; padding: 0 6px; white-space: nowrap; vertical-align: 1px; }
.empty { color: var(--muted); padding: 40px 24px; text-align: center; }

/* top bar */
/* the app's top bar (same as cis serve's /), then the code map's sections */
.logo-link { display: flex; align-items: center; gap: 8px; font-weight: 650; font-size: 15px; color: var(--ink); text-decoration: none; white-space: nowrap; }
.logo { width: 20px; height: 20px; border-radius: 6px; background: var(--ink); position: relative; flex: none; }
.logo:after { content: ""; position: absolute; left: 5px; top: 5px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--panel); border-right-color: transparent; transform: rotate(-45deg); }
.appnav { display: flex; gap: 2px; flex: none; }
.appnav a { font-size: 13.5px; color: var(--muted); padding: 6px 10px; border-radius: 6px; text-decoration: none; white-space: nowrap; }
.appnav a.on { color: var(--ink); background: var(--soft); font-weight: 600; }
body:not(.served) .appnav .srv { display: none; }
body:not(.served) .logo-link { pointer-events: none; }
.subnav { display: flex; align-items: center; gap: 14px; padding: 0 20px; height: 46px; flex: none; border-bottom: 1px solid var(--line); background: var(--panel); }
.subnav .tabs button { white-space: nowrap; }
header { display: flex; align-items: center; gap: 18px; padding: 0 20px; height: 52px; flex: none; border-bottom: 1px solid var(--line); background: var(--panel); position: relative; z-index: 10; }
.brand { display: flex; align-items: baseline; gap: 10px; min-width: 0; overflow: hidden; }
.brand h1, .brand .meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.brand h1 { font-size: 16px; margin: 0; font-weight: 650; letter-spacing: -.01em; }
.brand .meta { color: var(--muted); font-size: 12.5px; white-space: nowrap; }
.appsel { font: inherit; font-size: 14px; color: var(--ink); background: var(--soft); border: 1px solid transparent; border-radius: 8px; padding: 6px 10px; max-width: 260px; cursor: pointer; }
.appsel:hover { border-color: var(--line); }
nav.tabs { display: flex; gap: 4px; }
nav.tabs button { border: 0; background: transparent; padding: 8px 12px; border-radius: 8px; cursor: pointer; color: var(--muted); font-weight: 550; font-size: 14px; }
nav.tabs button:hover { background: var(--hover); color: var(--ink); }
nav.tabs button[aria-selected=true] { background: var(--accent-soft); color: var(--accent); }
.spacer { flex: 1; }
.search { position: relative; width: min(420px, 34vw); }
.search input { width: 100%; font: inherit; font-size: 14px; color: var(--ink); background: var(--soft); border: 1px solid transparent; border-radius: 9px; padding: 8px 12px 8px 34px; outline: none; }
.search input:focus { background: var(--panel); border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.search svg { position: absolute; left: 11px; top: 10px; width: 15px; height: 15px; stroke: var(--muted); fill: none; stroke-width: 2; }
.search kbd { position: absolute; right: 9px; top: 7px; font: 11px var(--sans); color: var(--muted); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; background: var(--panel); }
.results { display: none; position: absolute; top: 44px; right: 0; width: 520px; max-height: 70vh; overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 12px 32px rgba(16,24,40,.16); }
.results.on { display: block; }
.hit { padding: 9px 14px; cursor: pointer; border-bottom: 1px solid var(--line); font-size: 14px; }
.hit:last-child { border-bottom: 0; }
.hit:hover, .hit.sel { background: var(--hover); }
.hit .kind { display: inline-block; min-width: 64px; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
.hit small { display: block; color: var(--muted); margin-left: 68px; font-size: 12.5px; }

main { flex: 1; min-height: 0; display: flex; }
.view { flex: 1; display: none; min-height: 0; min-width: 0; }
.view.on { display: flex; }
.scroll { flex: 1; overflow: auto; min-width: 0; }
.page { max-width: 1180px; margin: 0 auto; padding: 32px 32px 64px; }

/* shared pieces */
h2.section { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 650; margin: 36px 0 12px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--r); box-shadow: var(--shadow); }
.pill { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 550; padding: 2px 9px; border-radius: 99px; background: var(--soft); color: var(--ink2); white-space: nowrap; }
.pill.good { background: var(--good-soft); color: var(--good); }
.pill.warn { background: var(--warn-soft); color: var(--warn); }
.pill.bad { background: var(--bad-soft); color: var(--bad); }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; background: var(--muted); }
.dot.good { background: var(--good); } .dot.warn { background: var(--warn); } .dot.bad { background: var(--bad); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.stat { padding: 14px 16px; }
.stat .k { font-size: 12.5px; color: var(--muted); display: flex; align-items: center; gap: 7px; }
.stat .v { font-size: 20px; font-weight: 650; margin-top: 4px; letter-spacing: -.01em; }
.stat .d { font-size: 13px; color: var(--muted); margin-top: 2px; }

/* overview */
.hero h1 { font-size: 30px; line-height: 1.2; margin: 0 0 6px; letter-spacing: -.02em; }
.hero .what { font-size: 17px; color: var(--ink2); max-width: 760px; }
.hero .facts { margin-top: 10px; color: var(--muted); font-size: 13.5px; display: flex; gap: 14px; flex-wrap: wrap; }
.journey { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; }
.jstep .resp { margin: 0 14px; padding: 6px 9px; border-radius: 7px; background: var(--soft); font: 11.5px var(--mono); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.jstep .resp + .body { padding-top: 8px; }
.jstep.noimg { padding-top: 12px; }
.jstep { cursor: pointer; overflow: hidden; display: flex; flex-direction: column; transition: border-color .12s, transform .12s; }
.jstep:hover { border-color: var(--accent); transform: translateY(-1px); }
.jstep .thumb { height: 128px; background: var(--soft) center top / cover no-repeat; border-bottom: 1px solid var(--line); display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 12px; }
.jstep .body { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
.jstep .n { font-size: 12px; color: var(--muted); font-weight: 600; }
.jstep .t { font-weight: 600; line-height: 1.35; }
.jstep .s { font-size: 13px; color: var(--muted); line-height: 1.4; }
.jstep .marks { display: flex; gap: 6px; flex-wrap: wrap; margin-top: auto; padding-top: 4px; }
.attention { overflow: hidden; }
.att { display: flex; gap: 12px; align-items: flex-start; padding: 12px 16px; border-bottom: 1px solid var(--line); cursor: pointer; }
.att:last-child { border-bottom: 0; }
.att:hover { background: var(--hover); }
.att .dot { margin-top: 7px; }
.att .t { font-weight: 550; }
.att .d { font-size: 13.5px; color: var(--muted); }
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
.gallery .g { cursor: pointer; overflow: hidden; }
.gallery .g img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: top; display: block; border-bottom: 1px solid var(--line); background: var(--soft); }
.gallery .g .c { padding: 9px 12px; font-size: 13.5px; display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.areas { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.area { padding: 14px 16px; cursor: pointer; }
.area:hover { border-color: var(--accent); }
.area .t { font-weight: 600; }
.area .d { font-size: 13px; color: var(--muted); margin-top: 2px; }

/* flows */
.side { width: 320px; flex: none; border-right: 1px solid var(--line); background: var(--panel); display: flex; flex-direction: column; min-height: 0; }
.side .filter { padding: 12px; border-bottom: 1px solid var(--line); }
.side .filter input { width: 100%; font: inherit; font-size: 14px; color: var(--ink); background: var(--soft); border: 1px solid transparent; border-radius: 8px; padding: 7px 10px; outline: none; }
.side .filter input:focus { border-color: var(--accent); background: var(--panel); }
.side .list { overflow: auto; flex: 1; padding: 6px 0 24px; }
.grp { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 650; padding: 14px 16px 6px; display: flex; justify-content: space-between; cursor: pointer; user-select: none; }
.grp:hover { color: var(--ink); }
.item { padding: 7px 16px 7px 13px; cursor: pointer; border-left: 3px solid transparent; }
.item:hover { background: var(--hover); }
.item.sel { background: var(--accent-soft); border-left-color: var(--accent); }
.item .t { font-size: 14px; font-weight: 520; display: flex; align-items: center; gap: 7px; }
.item .t .dot { margin-left: auto; }
.item .s { font-family: var(--mono); font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item.star { margin: 8px 10px 4px; border: 1px solid var(--line); border-radius: 9px; padding: 10px 12px; border-left-width: 1px; }
.item.star.sel { border-color: var(--accent); }
.fpage { max-width: 1400px; margin: 0 auto; padding: 24px 28px 60px; }
.crumb { font-size: 13.5px; color: var(--muted); margin-bottom: 10px; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.fhead h1 { font-size: 25px; margin: 0; letter-spacing: -.015em; line-height: 1.25; }
.fhead .id { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 6px; color: var(--muted); font-size: 13.5px; }
.fhead .say { font-size: 16px; color: var(--ink2); margin-top: 10px; max-width: 820px; }
.fgrid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 20px; margin-top: 20px; align-items: start; }
@media (max-width: 1150px) { .fgrid { grid-template-columns: minmax(0, 1fr); } }
.chartcard { padding: 0; overflow: hidden; }
.toolbar { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.seg { display: inline-flex; background: var(--soft); border-radius: 8px; padding: 3px; gap: 2px; }
.seg button { border: 0; background: transparent; padding: 5px 12px; border-radius: 6px; cursor: pointer; color: var(--muted); font-size: 13.5px; font-weight: 550; }
.seg button[aria-selected=true] { background: var(--panel); color: var(--ink); box-shadow: var(--shadow); }
.toggle { font-size: 13.5px; color: var(--muted); display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.toolbar .hint { font-size: 12.5px; color: var(--muted); margin-left: auto; }
.chartwrap { overflow: auto; padding: 22px 16px 34px; display: flex; }
.chartwrap svg { margin: 0 auto; flex: none; }
.levels { padding: 10px 16px 0; font-size: 13.5px; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; color: var(--muted); }
.levels b { color: var(--ink); font-weight: 600; }
.rail { display: flex; flex-direction: column; gap: 16px; position: sticky; top: 0; }
.rail .card { overflow: hidden; }
.rail h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0; padding: 12px 16px 8px; font-weight: 650; display: flex; justify-content: space-between; align-items: center; }
.rail .in { padding: 0 16px 14px; font-size: 14px; }
.shot .strip { display: flex; gap: 6px; padding: 8px 16px 0; overflow-x: auto; }
.shot .strip img { width: 56px; height: 56px; object-fit: cover; border: 1px solid var(--line); border-radius: 6px; cursor: pointer; flex: none; }
.shot img { width: 100%; display: block; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); cursor: zoom-in; }
.shot .cap { padding: 10px 16px 12px; font-size: 13px; color: var(--muted); display: flex; flex-direction: column; gap: 4px; }
.shot pre, pre.code { margin: 0; max-height: 320px; overflow: auto; font: 12px/1.45 var(--mono); background: var(--soft); padding: 12px 14px; white-space: pre-wrap; word-break: break-word; }
.fail { padding: 9px 0; border-top: 1px solid var(--line); font-size: 13.5px; }
.fail:first-child { border-top: 0; padding-top: 0; }
.fail code { font: 12px var(--mono); color: var(--ink2); word-break: break-word; }
.fail .w { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
.stepinfo .t { font-weight: 600; }
.stepinfo code { display: block; font: 12px/1.45 var(--mono); background: var(--soft); border-radius: 7px; padding: 8px 10px; margin: 8px 0; white-space: pre-wrap; word-break: break-word; }
.stepinfo .m { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.lightbox { position: fixed; inset: 0; background: rgba(10,12,16,.78); display: none; align-items: center; justify-content: center; z-index: 50; padding: 32px; cursor: zoom-out; }
.lightbox.on { display: flex; }
.lightbox img { max-width: 100%; max-height: 100%; border-radius: 8px; box-shadow: 0 20px 60px rgba(0,0,0,.4); }

/* outline (every call, as a list) */
.outline { padding: 18px 22px 30px; }
.steps { list-style: none; margin: 0; padding: 0 0 0 16px; border-left: 2px solid var(--line); }
.step { position: relative; margin: 7px 0; }
.step::before { content: ""; position: absolute; left: -16px; top: 13px; width: 12px; border-top: 2px solid var(--line); }
.node { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 4px 10px; font-family: var(--mono); font-size: 12.5px; max-width: 100%; }
.node.dec { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.node.ret { background: var(--soft); }
.node.throw { border-color: color-mix(in srgb, var(--bad) 45%, var(--line)); }
.glyph { font-family: var(--sans); color: var(--muted); }
.label { font-family: var(--sans); font-style: italic; color: var(--ink); opacity: .8; }
.arm { margin: 4px 0 4px 6px; }
.arm > .ah { font-family: var(--mono); font-size: 12px; color: var(--muted); padding: 2px 0; }
.chip { display: inline-flex; align-items: center; gap: 3px; border-radius: 6px; padding: 0 6px; font-family: var(--mono); font-size: 12px; border: 1px solid var(--line); background: var(--bg); }
.chip.fn { cursor: pointer; border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
.chip.collapsed, .chip.repeat, .chip.unknown { color: var(--muted); }
.chip.unknown { border-style: dashed; }
.chip.b-database { color: var(--db); border-color: var(--db); } .chip.b-http { color: var(--http); border-color: var(--http); }
.chip.b-queue { color: var(--queue); border-color: var(--queue); } .chip.b-sdk { color: var(--sdk); border-color: var(--sdk); }
.tag { font-family: var(--sans); font-size: 11px; border-radius: 9px; padding: 0 6px; }
.tag.bad { color: var(--bad); background: var(--bad-soft); } .tag.changed { color: var(--accent); background: var(--accent-soft); } .tag.fix { color: var(--warn); background: var(--warn-soft); }
.sub-flow { margin: 6px 0 6px 18px; padding: 8px 10px; border: 1px dashed color-mix(in srgb, var(--accent) 40%, var(--line)); border-radius: 8px; }
.sub-flow > .sh { font-family: var(--mono); font-size: 12.5px; font-weight: 600; margin-bottom: 4px; }
.sub-flow > .sh small { font-weight: 400; color: var(--muted); font-family: var(--sans); }

/* requirements */
.req { padding: 14px 16px; margin-bottom: 12px; }
.req.dim { opacity: .6; }
.req.inrail { padding: 10px 12px; box-shadow: none; margin-bottom: 8px; }
.rh { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.rh .rt { font-size: 15.5px; }
.ro { color: var(--ink2); margin: 6px 0 8px; font-size: 14px; }
.rflows { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
.rflows .chip { cursor: pointer; text-decoration: none; }
.rflows .chip.missing { color: var(--bad); border-style: dashed; cursor: default; }
.crit { border-top: 1px solid var(--line); padding: 8px 0 6px; font-size: 14px; }
.crit .ch { display: flex; gap: 7px; align-items: baseline; flex-wrap: wrap; }
.crit .cm { width: 16px; text-align: center; font-weight: 700; color: var(--muted); }
.crit .cm.good { color: var(--good); } .crit .cm.bad { color: var(--bad); }
.ev { font-size: 12.5px; color: var(--muted); margin: 3px 0 0 23px; }
.ev.good { color: var(--good); } .ev.bad { color: var(--bad); }
.acts { display: flex; gap: 8px; margin: 10px 0 6px; flex-wrap: wrap; }
.qcount { display: inline-flex; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--accent); color: #fff; font-size: 11px; font-weight: 650; align-items: center; justify-content: center; margin-left: 4px; }
.qcount:empty { display: none; }
.qwrap { max-width: 860px; margin: 0 auto; padding: 28px 24px 60px; display: flex; flex-direction: column; gap: 18px; }
.qprog { display: flex; align-items: center; gap: 12px; font-size: 13px; color: var(--muted); }
.qprog .bar { flex: 1; height: 6px; border-radius: 3px; background: var(--soft); overflow: hidden; }
.qprog .bar i { display: block; height: 100%; background: var(--good); }
.qcard { padding: 20px 22px; display: flex; flex-direction: column; gap: 12px; }
.qcard h2 { font-size: 19px; line-height: 1.4; margin: 0; text-wrap: balance; }
.qcard .why { font-size: 13.5px; color: var(--ink2); }
.qcard pre { margin: 0; font: 12px/1.55 var(--mono); background: var(--soft); border-radius: 8px; padding: 10px 12px; overflow-x: auto; }
.qopts { display: flex; flex-direction: column; gap: 8px; }
.qopt { text-align: left; border: 1px solid var(--line); background: var(--panel); border-radius: 9px; padding: 10px 12px; font-size: 14px; cursor: pointer; color: var(--ink); }
.qopt:hover, .qopt:focus-visible { border-color: var(--accent); background: var(--accent-soft); outline: none; }
.qopt.later { color: var(--muted); border-style: dashed; }
.qopt kbd { float: right; font-size: 11px; color: var(--muted); }
.qnote { width: 100%; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font: inherit; font-size: 13.5px; background: var(--panel); color: var(--ink); }
.qnext { display: flex; flex-direction: column; gap: 4px; }
.qnext div { font-size: 13px; color: var(--ink2); padding: 6px 0; border-top: 1px solid var(--line); cursor: pointer; }
.qnext div:hover { color: var(--accent); }
.qkind { font: 600 11px var(--mono); letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
.todo { display: flex; gap: 10px; font-size: 13.5px; padding: 7px 0; border-top: 1px solid var(--line); }
.todo .m { width: 16px; color: var(--muted); } .todo.done { color: var(--muted); text-decoration: line-through; } .todo.done .m { color: var(--good); }
.btn { border: 1px solid var(--line); background: var(--panel); border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 13.5px; font-weight: 550; }
.btn:hover { border-color: var(--accent); }
.btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
.toolbar2 { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin: 18px 0 14px; }
.rform { background: var(--panel); border: 1px solid var(--accent); border-radius: var(--r); padding: 14px 16px; margin-bottom: 14px; display: flex; flex-direction: column; gap: 6px; }
.rform label { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin-top: 6px; }
.rform input, .rform textarea { font: inherit; font-size: 14px; color: var(--ink); background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; }
.att .btn { margin-left: auto; align-self: center; }

.board { display: grid; grid-template-columns: repeat(5, minmax(200px, 1fr)); gap: 12px; margin-top: 14px; overflow-x: auto; align-items: start; }
.bcol { background: var(--soft); border-radius: var(--r); padding: 10px; min-height: 120px; }
.bh { display: flex; justify-content: space-between; align-items: baseline; }
.bd { margin: 2px 0 10px; }
.bcard { padding: 10px 12px; margin-bottom: 8px; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
.bcard:hover { border-color: var(--accent); }
.bt { font-weight: 600; font-size: 14px; line-height: 1.35; }
.pill.src { text-decoration: none; background: var(--accent-soft); color: var(--accent); }
.alarms { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 2px 0 8px; }
.srcs { padding: 12px 16px; margin-top: 16px; }

/* files */
.ftable { width: 100%; border-collapse: collapse; font-size: 14px; }
.ftable th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); font-weight: 650; padding: 10px 12px; border-bottom: 1px solid var(--line); cursor: pointer; white-space: nowrap; user-select: none; }
.ftable th.num, .ftable td.num { text-align: right; font-variant-numeric: tabular-nums; }
.ftable th:hover { color: var(--ink); }
.ftable td { padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.ftable tr { cursor: pointer; }
.ftable tbody tr:hover { background: var(--hover); }
.ftable tr.sel { background: var(--accent-soft); }
.ftable .nm { display: flex; align-items: center; gap: 9px; }
.ftable .nm .ic { width: 16px; color: var(--muted); flex: none; text-align: center; }
.bar { display: inline-flex; align-items: center; gap: 8px; }
.bar .track { width: 90px; height: 6px; border-radius: 3px; background: var(--soft); overflow: hidden; }
.bar .fill { display: block; height: 100%; border-radius: 3px; }
.fside { width: 400px; flex: none; border-left: 1px solid var(--line); background: var(--panel); overflow: auto; padding: 20px; }
.fside h2 { font-size: 16px; margin: 0 0 2px; word-break: break-all; }
.fside .sub { color: var(--muted); font-size: 13px; margin-bottom: 14px; }
.fside .stats { grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px; }
.fside .stat { padding: 10px 12px; background: var(--soft); border-radius: 8px; }
.fside .stat .v { font-size: 17px; margin: 0; }
.fside .stat .k { font-size: 11.5px; }
.fn { border-top: 1px solid var(--line); padding: 9px 0; }
.fn .n { font-family: var(--mono); font-size: 13px; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.fn .sum { color: var(--muted); font-size: 13px; margin-top: 3px; }
.fside h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 18px 0 6px; }
svg.hist { width: 100%; height: 46px; display: block; margin: 4px 0 6px; }
pre.card2 { font: 11.5px/1.45 var(--mono); white-space: pre-wrap; background: var(--soft); border-radius: 8px; padding: 10px; }
.commit { padding: 8px 0; border-top: 1px solid var(--line); cursor: pointer; font-size: 13.5px; }
.commit:hover { color: var(--accent); }
.up { color: var(--bad); } .down { color: var(--good); }

/* flowchart */
svg.chart { display: block; font-family: var(--sans); }
svg.chart .edge { fill: none; stroke: color-mix(in srgb, var(--muted) 70%, var(--line)); stroke-width: 1.5; }
svg.chart .edge.dashed { stroke-dasharray: 5 4; }
svg.chart .ahead { fill: color-mix(in srgb, var(--muted) 70%, var(--line)); }
svg.chart .n rect, svg.chart .n polygon { fill: var(--panel); stroke: var(--line); stroke-width: 1.4; }
svg.chart .n.dia polygon { fill: var(--accent-soft); stroke: color-mix(in srgb, var(--accent) 50%, var(--line)); }
svg.chart .n.start rect { fill: var(--ink); stroke: var(--ink); }
svg.chart .n.start .lbl { fill: var(--panel); font-weight: 600; }
svg.chart .n.end rect { fill: var(--good-soft); stroke: color-mix(in srgb, var(--good) 55%, var(--line)); }
svg.chart .n.end.bad rect { fill: var(--bad-soft); stroke: color-mix(in srgb, var(--bad) 55%, var(--line)); }
svg.chart .n.end.done rect { fill: var(--soft); stroke: var(--line); }
svg.chart .n { cursor: default; }
svg.chart .n.opens { cursor: pointer; }
svg.chart .n.opens rect { stroke: color-mix(in srgb, var(--accent) 70%, var(--line)); stroke-width: 1.8; }
svg.chart .n.opens:hover rect, svg.chart .n.picked rect { fill: var(--accent-soft); }
svg.chart .n.picked rect, svg.chart .n.picked polygon { stroke: var(--accent); stroke-width: 2.2; }
svg.chart .n.b-database rect { stroke: var(--db); } svg.chart .n.b-database .ntag { fill: var(--db); }
svg.chart .n.b-http rect { stroke: var(--http); } svg.chart .n.b-http .ntag { fill: var(--http); }
svg.chart .n.b-queue rect { stroke: var(--queue); } svg.chart .n.b-queue .ntag { fill: var(--queue); }
svg.chart .n.b-sdk rect { stroke: var(--sdk); } svg.chart .n.b-sdk .ntag { fill: var(--sdk); }
svg.chart .lbl { font-size: 14px; fill: var(--ink2); }
svg.chart .n.ai .lbl { fill: var(--ink); font-weight: 520; }
svg.chart .code { font-family: var(--mono); font-size: 11px; fill: var(--muted); }
svg.chart .ntag { font-size: 12px; fill: var(--accent); font-weight: 600; }
svg.chart .yn { font-size: 12px; font-weight: 650; }
svg.chart .yn.yes { fill: var(--good); } svg.chart .yn.no { fill: var(--muted); }
svg.chart .hmark { font-size: 11px; fill: var(--bad); }
svg.chart .loopg { font-size: 14px; fill: var(--accent); }
svg.chart .grp { fill: none; stroke: var(--line); stroke-dasharray: 6 4; }
svg.chart .grpt { font-size: 12px; fill: var(--muted); }
svg.chart .rmarks { font-size: 11.5px; font-weight: 650; }
svg.chart .rm-bad { fill: var(--bad); } svg.chart .rm-good { fill: var(--good); } svg.chart .rm-warn { fill: var(--warn); }
svg.chart g.n.hl rect, svg.chart g.n.hl polygon { stroke: var(--warn) !important; stroke-width: 3.5 !important; }
</style>
</head>
<body>
<header>
  <a class="logo-link" href="/#inbox" aria-label="codeistory"><span class="logo"></span>codeistory</a>
  <div class="brand"><h1 id="repo"></h1><span class="meta" id="meta"></span></div>
  <!-- the same navigation as the app (cis serve); the static page shows only the code map -->
  <nav class="appnav" id="appnav">
    <a href="/#inbox" class="srv">Inbox</a>
    <a href="/#reqs" class="srv">Requirements</a>
    <a href="/#import" class="srv">Import</a>
    <a class="on">Code map</a>
  </nav>
  <span class="spacer"></span>
  <div class="search">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
    <input type="search" id="q" placeholder="Search the code: what it does, names, messages" aria-label="Search the code" autocomplete="off">
    <kbd>/</kbd>
    <div class="results" id="results" role="listbox"></div>
  </div>
</header>
<div class="subnav">
  <select id="app" class="appsel" aria-label="App"></select>
  <nav class="tabs" role="tablist">
    <button role="tab" id="tab-overview" aria-selected="true">Overview</button>
    <button role="tab" id="tab-questions" aria-selected="false" hidden>Questions <span class="qcount" id="qcount"></span></button>
    <button role="tab" id="tab-reqs" aria-selected="false">Requirements</button>
    <button role="tab" id="tab-flows" aria-selected="false">How it works</button>
    <button role="tab" id="tab-files" aria-selected="false">Files</button>
  </nav>
</div>
<main>
  <section class="view on" id="view-overview"><div class="scroll" id="overview"></div></section>
  <section class="view" id="view-reqs"><div class="scroll" id="reqsview"></div></section>
  <section class="view" id="view-questions"><div class="scroll" id="qview"></div></section>
  <section class="view" id="view-flows">
    <aside class="side"><div class="filter"><input type="search" id="ffilter" placeholder="Filter" aria-label="Filter flows" autocomplete="off"></div><div class="list" id="entries"></div></aside>
    <div class="scroll" id="flowscroll"><div class="fpage" id="flow"></div></div>
  </section>
  <section class="view" id="view-files">
    <div class="scroll"><div class="page" id="files"></div></div>
    <aside class="fside" id="panel"></aside>
  </section>
</main>
<div class="lightbox" id="lightbox"><img alt=""></div>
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
  var add = function (parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; };
  var state = { app: 0, tab: "overview", flow: -1, fview: "auto", code: false, slines: false, stack: [], stackFor: "", sstack: [], sFor: "", hl: null, folder: "", sel: null, sort: "name", desc: false, filter: "", closed: {}, pick: null };

  $("repo").textContent = D.repo;
  $("meta").textContent = (D.head ? "@" + D.head + " · " : "") + "indexed " + D.indexed;
  var KIND = { app: "App", library: "Library", cli: "Command-line tool", service: "Service", package: "Package" };
  D.apps.forEach(function (a, i) { var o = el("option", null, a.name); o.value = i; $("app").appendChild(o); });
  if (D.apps.length < 2) $("app").style.display = "none";
  var start = 0;
  D.apps.forEach(function (a, i) { if (a.flows.length > D.apps[start].flows.length) start = i; });
  D.apps.forEach(function (a, i) { if (a.journey && !D.apps[start].journey) start = i; });
  var want = decodeURIComponent((location.hash.match(/app=([^&]+)/) || [])[1] || "");
  D.apps.forEach(function (a, i) { if (a.name === want) start = i; });
  state.app = start; $("app").value = start;

  function app() { return D.apps[state.app]; }
  function rel(p) { var d = app().dir; return d && p.indexOf(d + "/") === 0 ? p.slice(d.length + 1) : p; }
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

  // ---------------------------------------------------------------- plain names
  function words(id) {
    return String(id).replace(/^[#_]+/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  }
  function cap(s) { s = String(s).trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function firstSentence(s) { s = String(s || "").trim(); var m = /^(.{12,}?[.!?])(\s|$)/.exec(s); return m ? m[1] : s; }
  // A flow's title in words: the handler's name for routes (read_items → Read items), the procedure's name, the
  // screen's path. The code name stays underneath.
  function titleOf(f) {
    var e = f.entry, k = e.kind, lab = e.label;
    // a SwiftUI or Compose screen is already named for people: "Players sheet (iOS)"
    if (k === "screen" && /^screen [^/]/.test(lab)) return lab.replace(/^screen /, "");
    // where a native app starts, by its type's name: "App: Party Night", "Android: Main activity"
    var human = function (t) { return t.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2"); };
    var start = /^(app|activity|application|service|receiver) (\w+)$/.exec(lab);
    if (start) {
      var nm = start[2];
      if (start[1] === "app") return "App: " + human(nm.replace(/App$/, "") || nm);
      if (start[1] === "activity") { var a2 = human(nm); return "Android: " + a2.charAt(0) + a2.slice(1).toLowerCase(); }
      return "Android " + start[1] + ": " + human(nm.replace(/(App|Application)$/, "") || nm);
    }
    if (k === "screen") { var p = lab.replace(/^screen\s+/, ""); return p === "/" ? "Home page" : cap(words(p.split("/").filter(function (x) { return x && x.charAt(0) !== ":" && x.charAt(0) !== "["; }).join(" ")) || p) + " page"; }
    if (k === "procedure" || k === "tool" || k === "cli" || k === "job") return cap(words(lab.replace(/^(mutation|query|subscription|tool|cli|job|cron)\s+/, "").split(/[\s.]/).pop()));
    if (k === "route" && f.root && f.root.fid && f.root.name && !/^(anonymous|handler|default|<anonymous>)$/.test(f.root.name)) return cap(words(f.root.name.split(".").pop()));
    return lab;
  }
  function codeName(f) { return f.url || f.entry.label; }
  function sayOf(f) { return (f.chart && f.chart.summary) || f.root.summary || ""; }
  // The part of the product a flow belongs to: its URL's first segment past /api/vN, or its folder.
  // Areas, once per app: a flow alone in its area joins the area most flows from its file are in (login.py's
  // /password-recovery joins /login), so the list isn't a column of one-item groups.
  function areaOf(f) {
    var a = app();
    if (!a._areas) {
      a._areas = a.flows.map(rawArea);
      var count = {}; a._areas.forEach(function (x) { count[x] = (count[x] || 0) + 1; });
      a.flows.forEach(function (fl, i) {
        if (count[a._areas[i]] > 1) return;
        var votes = {};
        a.flows.forEach(function (g, j) { if (j !== i && g.entry.path === fl.entry.path) votes[a._areas[j]] = (votes[a._areas[j]] || 0) + 1; });
        var best = Object.keys(votes).sort(function (x, y) { return votes[y] - votes[x]; })[0];
        if (best) a._areas[i] = best;
      });
    }
    return a._areas[a.flows.indexOf(f)] || rawArea(f);
  }
  function rawArea(f) {
    var e = f.entry;
    if (e.kind === "screen") return "Pages";
    var u = (f.url || e.label).replace(/^\S+\s+/, "");
    if (e.kind === "route" && u.charAt(0) === "/") {
      var segs = u.split("/").filter(function (x) { return x && !/^(api|v\d+|trpc|rest|internal)$/.test(x) && !/^[:{\[]/.test(x); });
      if (segs.length) return cap(words(segs[0]));
      return "Other routes";
    }
    var parts = rel(e.path).split("/"); parts.pop();
    var dir = parts.reverse().filter(function (x) { return !/^(src|server|lib|app|routes?|routers?|mutations?|queries|handlers?|api|graphql|commands?|bulk_mutations)$/.test(x); })[0] || "";
    dir = dir.replace(/[-_](router|routes|mutations|handlers|commands)$/, "");
    return dir ? cap(words(dir)) : ({ cli: "Commands", job: "Background jobs", tool: "Tools", api: "Library" })[e.kind] || "Other";
  }
  function kindWord(f) { return ({ screen: "Page", route: "API", procedure: "API", cli: "Command", job: "Job", tool: "Tool", api: "Function", handler: "Handler" })[f.entry.kind] || f.entry.kind; }

  // ---------------------------------------------------------------- health, in words
  function silentOf(f) { var r = f.readiness; return r ? r.failures.filter(function (x) { return !x.observed && !x.expected && !x.local; }) : []; }
  function status(f) {
    // worst first: an unreported failure, a broken screen, untested code, no success signal
    var r = f.readiness, out = [];
    var silent = silentOf(f).length;
    if (silent) out.push({ c: "bad", t: silent + " unreported failure" + (silent === 1 ? "" : "s") });
    if (f.shot && f.shot.status !== null && !f.shot.ok) out.push({ c: "bad", t: (f.shot.kind === "screen" ? "page " : "returns ") + (f.shot.status || "error") });
    if (f.shot && f.shot.console && f.shot.console.length) out.push({ c: "warn", t: f.shot.console.length + " console error" + (f.shot.console.length === 1 ? "" : "s") });
    if (r && r.tested.functions && r.tested.withTests < r.tested.functions) out.push({ c: r.tested.withTests ? "warn" : "bad", t: r.tested.withTests ? "partly tested" : "untested" });
    return out;
  }
  function worst(f) { var s = status(f); return s.some(function (x) { return x.c === "bad"; }) ? "bad" : s.length ? "warn" : "good"; }

  // ---------------------------------------------------------------- tabs
  function setTab(t) {
    state.tab = t;
    ["overview", "questions", "reqs", "flows", "files"].forEach(function (x) { $("tab-" + x).setAttribute("aria-selected", x === t); $("view-" + x).classList.toggle("on", x === t); });
    if (t === "overview") drawOverview(); else if (t === "questions") drawQuestions(); else if (t === "reqs") drawReqs(); else if (t === "flows") { drawEntries(); drawFlow(); } else drawFiles();
  }
  function openFlow(i) { state.flow = i; state.fview = "auto"; state.sstack = []; state.stack = []; state.hl = null; state.pick = null; setTab("flows"); $("flowscroll").scrollTop = 0; var f = app().flows[i]; if (f && f.key) linkHash("go=" + encodeURIComponent(f.key)); }
  // The address names what's open (#go=<flow or step>, #fn=<function>), so any view can be copied and shared,
  // and cis link and the MCP link tool can point straight at it.
  function linkHash(h) { try { history.replaceState(null, "", "#" + h); } catch (e) {} }
  function subFlowOf(root, fid) {
    var hit = null;
    (function walk(x) {
      if (!x || hit) return;
      if (x.fid === fid) { hit = x; return; }
      (function steps(ss) { (ss || []).forEach(function (s) { (s.targets || []).forEach(function (t) { if (t.flow) walk(t.flow); }); [s.then, s["else"], s.body, s["finally"], s["catch"] && s["catch"].body].forEach(function (b) { if (b) steps(b); }); (s.cases || []).forEach(function (c) { steps(c.body); }); }); })(x.steps);
    })(root);
    return hit;
  }
  /** Open what the address names; false when it names nothing. */
  function fromHash() {
    var q = {};
    location.hash.replace(/^#/, "").split("&").forEach(function (kv) { var i = kv.indexOf("="); if (i > 0) { try { q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) {} } });
    if (q.go) {
      go({ k: q.go.indexOf("#") >= 0 ? "box" : "entry", ref: q.go });
      var f = state.tab === "flows" && app().flows[state.flow];
      if (q.fn && f && f.root && f.root.fid !== q.fn) {
        // a function this entry reaches: its own flow, inside the entry's page (the screenshot stays beside it)
        var sub = subFlowOf(f.root, q.fn);
        if (sub) { state.fview = "chart"; state.stack = [{ name: sub.name + "()", flow: sub }]; state.stackFor = state.app + ":" + state.flow; drawFlow(); }
      }
      // a step inside it (a branch, a control): marked, and brought into view
      if (q.line && state.tab === "flows") {
        state.hlLine = Number(q.line); state.fview = "chart"; drawFlow();
        setTimeout(function () { var x = document.querySelector("svg.chart .n.hl"); if (x) x.scrollIntoView({ block: "center" }); }, 40);
      }
      linkHash(location.hash.replace(/^#/, ""));
      return state.tab === "flows";
    }
    if (q.fn) {
      var path = q.fn.split("::")[0];
      go({ k: "fn", path: path, name: q.fn.split("::")[1] });
      return state.tab === "files";
    }
    return false;
  }
  function flowIndexOf(step) {
    var a = app(), hit = -1;
    a.flows.forEach(function (fl, i) { if (hit < 0 && fl.entry.label === step.entry && (!step.path || fl.entry.path === step.path)) hit = i; });
    return hit;
  }

  // ---------------------------------------------------------------- overview
  function statCard(k, v, d, c) {
    var s = el("div", "card stat"), kk = el("div", "k");
    if (c) kk.appendChild(el("span", "dot " + c));
    kk.appendChild(document.createTextNode(k));
    return add(s, kk, el("div", "v", v), d ? el("div", "d", d) : null);
  }
  function thumb(f, cls) {
    var t = el("div", cls || "thumb");
    if (f && f.shot && f.shot.image) t.style.backgroundImage = "url('" + f.shot.image + "')";
    else if (f && f.shot && f.shot.kind === "api") t.textContent = (f.shot.status || "—") + " " + (f.shot.url || "");
    else t.textContent = "no screenshot";
    return t;
  }
  function drawOverview() {
    var a = app(), box = $("overview"); box.innerHTML = "";
    var p = el("div", "page"); box.appendChild(p);
    var hero = add(el("div", "hero"), el("h1", null, a.name));
    var said = (a.journey && a.journey.summary) || a.summary;
    if (said) hero.appendChild(el("div", "what inferred", firstSentence(said)));
    var kinds = {}; a.flows.forEach(function (f) { var k = kindWord(f); kinds[k] = (kinds[k] || 0) + 1; });
    var facts = el("div", "facts");
    facts.appendChild(el("span", null, (KIND[a.kind] || a.kind || "")));
    var NOUN = { Page: "page", API: "API endpoint", Command: "command", Job: "background job", Tool: "tool", Function: "library function", Handler: "handler" };
    Object.keys(kinds).forEach(function (k) { facts.appendChild(el("span", null, kinds[k] + " " + (NOUN[k] || k.toLowerCase()) + (kinds[k] === 1 ? "" : "s"))); });
    facts.appendChild(el("span", null, a.files.length + " files"));
    hero.appendChild(facts);
    p.appendChild(hero);

    // the main journey, with what each step looks like
    if (a.journey) {
      p.appendChild(el("h2", "section", "The main journey"));
      var row = el("div", "journey");
      var anyImg = a.journey.steps.some(function (s) { var x = a.flows[flowIndexOf(s)]; return x && x.shot && x.shot.image; });
      a.journey.steps.forEach(function (s, i) {
        var idx = flowIndexOf(s), fl = a.flows[idx];
        var c = el("div", "card jstep" + (anyImg ? "" : " noimg"));
        if (anyImg) c.appendChild(thumb(fl));
        else if (fl && fl.shot && fl.shot.status !== null) c.appendChild(el("div", "resp", fl.shot.status + " · " + fl.shot.url));
        var b = el("div", "body");
        add(b, el("div", "n", "Step " + (i + 1)), el("div", "t", cap(s.text)));
        if (fl && sayOf(fl)) b.appendChild(el("div", "s", firstSentence(sayOf(fl))));
        var m = el("div", "marks");
        if (fl) {
          status(fl).slice(0, 2).forEach(function (x) { m.appendChild(el("span", "pill " + x.c, x.t)); });
          var rd = fl.readiness;
          if (rd && rd.success !== "metric" && rd.success !== "event") m.appendChild(el("span", "pill warn", "no success metric"));
          if (!m.childNodes.length) m.appendChild(el("span", "pill good", "looks healthy"));
        }
        b.appendChild(m); c.appendChild(b);
        if (idx >= 0) c.onclick = function () { openFlow(idx); };
        row.appendChild(c);
      });
      p.appendChild(row);
    }

    // at a glance
    if (RQ) {
      var aflows = RQ.flows.filter(function (x) { return x.app === a.name; }), acov = aflows.filter(function (x) { return x.covered; }).length;
      var areqs = RQ.reqs.filter(function (r) { return r.app === a.name || r.flowsFound.some(function (x) { return x.app === a.name; }); });
      var acrit = areqs.reduce(function (s, r) { return s + (r.status === "rejected" ? 0 : r.criteria.length); }, 0), aver = areqs.reduce(function (s, r) { return s + (r.status === "rejected" ? 0 : r.verified); }, 0);
      var waiting = areqs.filter(function (r) { return r.status === "inferred" || r.status === "proposed"; }).length;
      p.appendChild(el("h2", "section", "Requirements"));
      var rs2 = el("div", "stats");
      add(rs2,
        statCard("Flows covered", acov + " of " + aflows.length, "by a requirement people confirmed", aflows.length && acov === aflows.length ? "good" : acov ? "warn" : "bad"),
        statCard("Criteria verified", aver + " of " + acrit, "by tests, captures, or a model checking the code", acrit && aver === acrit ? "good" : "warn"),
        statCard("Waiting for confirmation", String(waiting), waiting ? "drafted from code: confirm, change or reject" : "every requirement is agreed", waiting ? "warn" : "good"));
      rs2.style.cursor = "pointer"; rs2.onclick = function () { setTab("reqs"); };
      p.appendChild(rs2);
      // alarms (#63): what watches the agreed outcomes in production
      var al = RQ.alarms || [];
      if (al.length) {
        var firing = al.filter(function (x) { return x.state === "firing"; }), loose = al.filter(function (x) { return !x.reqs.length && !x.errors; });
        var watched = areqs.filter(function (r) { return (r.alarms || []).length; }).length;
        p.appendChild(el("h2", "section", "Alarms"));
        var as = el("div", "stats");
        add(as,
          statCard("Requirements watched in production", watched + " of " + areqs.length, "an alarm watches what their flows emit", watched === areqs.length ? "good" : "warn"),
          statCard("Firing", String(firing.length), firing.length ? firing.slice(0, 2).map(function (x) { return x.tool + ": " + x.name; }).join("; ") : "every alarm is quiet", firing.length ? "bad" : "good"),
          statCard("Alarms on no requirement", String(loose.length), loose.length ? "they watch something nobody agreed is an outcome" : "each watches an agreed outcome", loose.length ? "warn" : "good"));
        p.appendChild(as);
      }
    }
    p.appendChild(el("h2", "section", "At a glance"));
    var fns = 0, untested = 0; a.files.forEach(function (f) { fns += f.functions; untested += f.untested; });
    var pct = fns ? Math.round(100 * (fns - untested) / fns) : 0;
    var silentFlows = a.flows.filter(function (f) { return silentOf(f).length; }).length;
    var measured = a.flows.filter(function (f) { return f.readiness && (f.readiness.success === "metric" || f.readiness.success === "event"); }).length;
    var shots = a.flows.filter(function (f) { return f.shot && (f.shot.image || f.shot.status !== null); });
    var broken = shots.filter(function (f) { return !f.shot.ok; }).length;
    var st = el("div", "stats");
    add(st,
      statCard("Functions with tests", pct + "%", (fns - untested) + " of " + fns + " public functions", pct >= 80 ? "good" : pct >= 50 ? "warn" : "bad"),
      statCard("Failures nothing reports", silentFlows ? silentFlows + " flow" + (silentFlows === 1 ? "" : "s") : "None", silentFlows ? "an error there leaves no log, report or alert" : "every failure is logged or reported", silentFlows ? "bad" : "good"),
      statCard("Success is measured", measured + " of " + a.flows.length, measured ? "flows that emit a metric or event when they work" : "nothing would show these stopped working", measured ? "good" : "warn"),
      statCard("Live checks", shots.length ? shots.length + " captured" : "None yet", shots.length ? (broken ? broken + " failed" : "all loaded") : "run cis shots with the app running", shots.length ? (broken ? "bad" : "good") : null));
    p.appendChild(st);

    // what needs attention, worst first
    var items = [];
    a.flows.forEach(function (f, i) {
      var silent = silentOf(f);
      if (silent.length) items.push({ c: "bad", w: 3 + silent.length, i: i, t: titleOf(f), d: silent.length + " way" + (silent.length === 1 ? "" : "s") + " to fail that nothing reports, e.g. " + silent[0].what });
      if (f.shot && f.shot.status !== null && !f.shot.ok) items.push({ c: "bad", w: 4, i: i, t: titleOf(f), d: (f.shot.kind === "screen" ? "The page " : "The endpoint ") + "answered " + f.shot.status + (f.shot.note ? ": " + f.shot.note : "") });
      else if (f.shot && f.shot.note && f.shot.image) items.push({ c: "warn", w: 1, i: i, t: titleOf(f), d: cap(f.shot.note) });
      if (f.shot && f.shot.console && f.shot.console.length) items.push({ c: "warn", w: 2, i: i, t: titleOf(f), d: "The page logs " + f.shot.console.length + " error" + (f.shot.console.length === 1 ? "" : "s") + ": " + f.shot.console[0] });
      var r = f.readiness;
      if (r && r.tested.functions && !r.tested.withTests) items.push({ c: "warn", w: 1.5, i: i, t: titleOf(f), d: r.tested.functions === 1 ? "No test reaches its code" : "No test reaches any of its " + r.tested.functions + " functions" });
    });
    items.sort(function (x, y) { return (x.c === y.c ? 0 : x.c === "bad" ? -1 : 1) || y.w - x.w; });
    p.appendChild(el("h2", "section", "Needs attention"));
    if (!items.length) p.appendChild(add(el("div", "card"), el("div", "empty", "Nothing stands out: failures are reported, tests reach every flow.")));
    else {
      var list = el("div", "card attention");
      items.slice(0, state.allAtt ? 200 : 8).forEach(function (it) {
        var r = el("div", "att"); r.appendChild(el("span", "dot " + it.c));
        r.appendChild(add(el("div"), el("div", "t", it.t), el("div", "d", it.d)));
        r.onclick = function () { openFlow(it.i); };
        list.appendChild(r);
      });
      p.appendChild(list);
      if (items.length > 8 && !state.allAtt) { var more = el("a", "small", "Show all " + items.length); more.style.display = "inline-block"; more.style.marginTop = "10px"; more.onclick = function () { state.allAtt = true; drawOverview(); }; p.appendChild(more); }
    }

    // what the pages look like
    var pages = a.flows.map(function (f, i) { return { f: f, i: i }; }).filter(function (x) { return x.f.shot && x.f.shot.image; });
    if (pages.length) {
      p.appendChild(el("h2", "section", "Pages"));
      var g = el("div", "gallery");
      pages.forEach(function (x) {
        var c = el("div", "card g"), img = el("img"); img.src = x.f.shot.image; img.alt = titleOf(x.f); img.loading = "lazy";
        var cap2 = el("div", "c"); cap2.appendChild(el("span", null, titleOf(x.f)));
        cap2.appendChild(el("span", "mono muted", x.f.entry.label.replace(/^screen\s+/, "")));
        add(c, img, cap2); c.onclick = function () { openFlow(x.i); }; g.appendChild(c);
      });
      p.appendChild(g);
    }

    // everything, by area
    var areas = {};
    a.flows.forEach(function (f, i) { var k = areaOf(f); (areas[k] = areas[k] || []).push(i); });
    var names = Object.keys(areas).sort();
    if (names.length) {
      p.appendChild(el("h2", "section", "Everything it does"));
      var grid = el("div", "areas");
      names.forEach(function (n) {
        var idx = areas[n], bad = idx.filter(function (i) { return worst(a.flows[i]) === "bad"; }).length;
        var c = add(el("div", "card area"), el("div", "t", n));
        c.appendChild(el("div", "d", idx.length + " " + (idx.length === 1 ? "flow" : "flows") + (bad ? " · " + bad + " need attention" : "") + " · " + idx.slice(0, 3).map(function (i) { return titleOf(a.flows[i]).toLowerCase(); }).join(", ") + (idx.length > 3 ? "…" : "")));
        c.onclick = function () { state.filter = ""; state.closed = {}; openFlow(idx[0]); };
        grid.appendChild(c);
      });
      p.appendChild(grid);
    }
    if (!a.flows.length) p.appendChild(el("div", "empty", "No entry points found for this app: its code is reached from other apps."));
  }

  // ---------------------------------------------------------------- flows: the list
  function drawEntries() {
    var nav = $("entries"), a = app(), q = state.filter.toLowerCase(); nav.innerHTML = "";
    if (a.journey && !q) {
      var cp = el("div", "item star" + (state.flow === -1 ? " sel" : ""));
      add(cp, el("div", "t", "★ The main journey"), el("div", "s", a.journey.steps.map(function (s) { return s.text; }).join(" → ")));
      cp.onclick = function () { state.flow = -1; state.hl = null; drawEntries(); drawFlow(); };
      nav.appendChild(cp);
    }
    if (!a.flows.length) { nav.appendChild(el("div", "empty", "No entry points in this app.")); return; }
    var groups = {};
    a.flows.forEach(function (f, i) {
      var t = titleOf(f);
      if (q && (t + " " + codeName(f) + " " + f.entry.path).toLowerCase().indexOf(q) < 0) return;
      var k = areaOf(f); (groups[k] = groups[k] || []).push({ f: f, i: i, t: t });
    });
    Object.keys(groups).sort().forEach(function (k) {
      var g = groups[k], closed = state.closed[k] && !q;
      var h = el("div", "grp"); add(h, el("span", null, (closed ? "▸ " : "▾ ") + k), el("span", null, String(g.length)));
      h.onclick = function () { state.closed[k] = !state.closed[k]; drawEntries(); };
      nav.appendChild(h);
      if (closed) return;
      g.sort(function (x, y) { return x.t < y.t ? -1 : 1; }).forEach(function (x) {
        var it = el("div", "item" + (x.i === state.flow ? " sel" : ""));
        var t = el("div", "t", x.t); t.appendChild(el("span", "dot " + worst(x.f))); it.appendChild(t);
        it.appendChild(el("div", "s", codeName(x.f)));
        it.title = sayOf(x.f) || codeName(x.f);
        it.onclick = function () { openFlow(x.i); };
        nav.appendChild(it);
      });
    });
    var sel = nav.querySelector(".item.sel"); if (sel && sel.scrollIntoViewIfNeeded) sel.scrollIntoViewIfNeeded(false);
  }
  $("ffilter").oninput = function () { state.filter = this.value; drawEntries(); };

  // ---------------------------------------------------------------- flows: one flow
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
    if (t.kind === "unknown") { c = el("span", "chip unknown", "?" + callName(t.call)); c.title = "Doesn't resolve: shown, not guessed"; return c; }
    if (t.state === "repeat") { c = el("span", "chip repeat", "↺ " + callName(t.call)); c.title = "Shown above, or recursion"; return c; }
    if (t.state === "expanded" && t.flow) {
      c = el("span", "chip fn", (depth < 1 ? "▾ " : "▸ ") + callName(t.call));
      c.title = "Click to show or hide its flow";
      return c;
    }
    c = el("span", "chip collapsed", "▸ " + callName(t.call)); c.title = "Past the depth: cis flow --depth to open"; return c;
  }
  function stepNode(s, depth) {
    var li = el("li", "step"), node = el("div", "node"), subs = [];
    var targets = s.targets || [];
    var byCall = {}; targets.forEach(function (t) { byCall[t.call] = t; });
    var callChips = function (names, joiner) {
      names.forEach(function (n, i) {
        var t = byCall[n];
        if (i) node.appendChild(el("span", "glyph", joiner || "→"));
        if (!t) { node.appendChild(el("span", null, callName(n))); return; }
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
  function railShot(f) {
    var s = f.shot, c = el("div", "card shot");
    var h = el("h3", null, s && s.kind === "api" ? "Live response" : "What it looks like");
    c.appendChild(h);
    if (!s) {
      var verb = (codeName(f).match(/^([A-Z]+) /) || [])[1];
      // a SwiftUI or Compose screen: its pictures come from its UI tests, not a browser
      if (/\.(swift|kts?)$/.test(f.entry.path)) { c.appendChild(el("div", "in muted", "No screenshot yet. The ones your UI tests save attach with cis shots --from <folder or .xcresult>.")); return c; }
      c.appendChild(el("div", "in muted", f.entry.kind === "route" && verb && verb !== "GET" ? verb + " changes data, so cis shots only calls it when codeistory.shots.json lists it under \"requests\" with a body." : f.entry.kind === "screen" || f.entry.kind === "route" ? "Not captured yet. With the app running, cis shots saves a screenshot of each page and the response of each API route." : "Screenshots are taken of pages and API routes."));
      return c;
    }
    var tests = s.source === "tests", gal = s.gallery || [];
    h.appendChild(el("span", "pill " + (tests || s.ok ? "good" : s.status === null ? "" : "bad"), tests ? "from UI tests" : s.status === null ? "not taken" : String(s.status) + (s.ms != null ? " · " + s.ms + "ms" : "")));
    if (tests && gal.length) {
      // the screenshots the UI tests saved of this screen: the newest large, the others as a strip to switch
      var big = el("img"), capt = el("div", "cap");
      var show = function (g) { big.src = g.image; big.alt = g.name; capt.innerHTML = ""; capt.appendChild(el("span", "mono", g.name)); capt.appendChild(el("span", null, "Saved " + String(g.at || "").slice(0, 16).replace("T", " "))); if (g.test) capt.appendChild(el("span", null, "Taken by " + g.test)); };
      big.onclick = function () { $("lightbox").querySelector("img").src = big.src; $("lightbox").classList.add("on"); };
      c.appendChild(big); show(gal[0]);
      if (gal.length > 1) {
        var strip = el("div", "strip");
        gal.forEach(function (g) { var t = el("img"); t.src = g.image; t.alt = g.name; t.title = g.name; t.loading = "lazy"; t.onclick = function () { show(g); }; strip.appendChild(t); });
        c.appendChild(strip);
      }
      c.appendChild(capt);
      c.appendChild(el("div", "cap muted", gal.length + " screenshot" + (gal.length === 1 ? "" : "s") + " from " + s.url));
      return c;
    }
    if (s.image) {
      var img = el("img"); img.src = s.image; img.alt = "Screenshot of " + titleOf(f);
      img.onclick = function () { $("lightbox").querySelector("img").src = s.image; $("lightbox").classList.add("on"); };
      c.appendChild(img);
    }
    if (s.body) c.appendChild(el("pre", null, s.body));
    var cp = el("div", "cap");
    cp.appendChild(el("span", "mono", s.url));
    if (s.title) cp.appendChild(el("span", null, "Title: " + s.title));
    if (s.signedIn) cp.appendChild(el("span", null, "Taken signed in: the page sends visitors to sign in"));
    if (s.note) cp.appendChild(el("span", null, cap(s.note)));
    (s.console || []).slice(0, 4).forEach(function (m) { var x = el("span", null, "Console error: " + m); x.style.color = "var(--bad)"; cp.appendChild(x); });
    cp.appendChild(el("span", null, "Captured " + String(s.at || "").slice(0, 16).replace("T", " ")));
    c.appendChild(cp);
    return c;
  }
  function railFailures(f) {
    var r = f.readiness, c = el("div", "card");
    c.appendChild(el("h3", null, "What can go wrong"));
    var inn = el("div", "in");
    if (!r || !r.failures.length) { inn.appendChild(el("div", "muted", "Nothing in this flow throws or returns an error.")); c.appendChild(inn); return c; }
    var silent = silentOf(f), shown = silent.length ? silent : [];
    if (!silent.length) inn.appendChild(el("div", null, "Each of its " + r.failures.length + " ways to fail is logged, reported or expected."));
    shown.slice(0, 6).forEach(function (x) {
      var d = el("div", "fail");
      add(d, el("code", null, x.what), el("div", "w", "Nothing reports it · " + x.at.replace(/^.*\//, "") + (x.swallowedAt ? " · caught and dropped at " + x.swallowedAt.replace(/^.*\//, "") : "")));
      inn.appendChild(d);
    });
    if (shown.length > 6) inn.appendChild(el("div", "muted small", "… " + (shown.length - 6) + " more"));
    var exp = r.failures.filter(function (x) { return x.expected; }).length;
    if (exp) { var e2 = el("div", "muted small", exp + " expected (bad input, not found, not allowed): answered with a 4xx, not alerts."); e2.style.marginTop = "8px"; inn.appendChild(e2); }
    c.appendChild(inn);
    return c;
  }
  var MARK_WORDS = { "unreported": "A failure here leaves no log, report or alert.", "never run by tests": "No test runs these lines (coverage report).", "partly run": "Tests run some of these lines.", "untested": "No test reaches this code.", "metric": "Emits a metric when it runs.", "event": "Sends an event when it runs.", "no success metric": "Nothing measures that this worked." };
  function railStep() {
    var c = el("div", "card stepinfo");
    c.appendChild(el("h3", null, "Step"));
    var inn = el("div", "in"), e = state.pick;
    if (!e || !e.step) { inn.appendChild(el("div", "muted", "Point at a box to see the code behind it. Boxes marked ▸ open the steps inside.")); c.appendChild(inn); return c; }
    var p = plainStep(e.step);
    inn.appendChild(el("div", "t", p.text));
    if (p.code) inn.appendChild(el("code", null, p.code));
    var where = e.step.at && e.step.journeyFlow === undefined ? e.step.at : e.step.line ? "line " + e.step.line : "";
    if (where && where.replace(/^.*\//, "") !== p.code) inn.appendChild(el("div", "muted small", where));
    inn.appendChild(el("div", "muted small", p.ai ? "Label written by a model and checked against these lines." : "Label read from the code."));
    if (e.marks && e.marks.length) {
      var m = el("div", "m");
      e.marks.forEach(function (x) { var key = Object.keys(MARK_WORDS).filter(function (k) { return x.t.indexOf(k) >= 0; })[0]; m.appendChild(add(el("div"), el("span", "pill " + x.c, x.t.replace(/^[^\w]+/, "")), key ? el("span", "small muted", "  " + MARK_WORDS[key]) : null)); });
      inn.appendChild(m);
    }
    if (e.open) inn.appendChild(el("div", "small", e.open.detail ? "Click to see the steps inside." : "Click to open " + e.open.call + "."));
    c.appendChild(inn);
    return c;
  }
  function refreshStep() { var old = $("railstep"); if (!old) return; var n = railStep(); n.id = "railstep"; old.replaceWith(n); }
  function statusCards(f) {
    var r = f.readiness, st = el("div", "stats"); st.style.marginTop = "18px";
    if (r) {
      var t = r.tested, all = t.functions, w = t.withTests;
      var cov = null;
      if (r.cov) { var n = 0, ran = 0; Object.keys(r.cov).forEach(function (p) { Object.keys(r.cov[p]).forEach(function (l) { n++; if (r.cov[p][l] > 0) ran++; }); }); cov = Math.round(100 * ran / Math.max(n, 1)); }
      st.appendChild(statCard("Tests", cov != null ? cov + "% of lines run" : all === 1 ? (w ? "Tested" : "Not tested") : w + " of " + all + " functions", cov != null ? "from the coverage report" : "reached by a test", (cov != null ? cov >= 80 : w === all) ? "good" : (cov != null ? cov > 0 : w > 0) ? "warn" : "bad"));
      var silent = silentOf(f).length, exp = r.failures.filter(function (x) { return x.expected; }).length;
      st.appendChild(statCard("Failures", !r.failures.length ? "None" : silent ? silent + " unreported" : "All reported", r.failures.length ? r.failures.length + " ways to fail" + (exp ? ", " + exp + " expected" : "") : "nothing here throws", silent ? "bad" : "good"));
      var sw = { metric: ["Metric", "good"], event: ["Event", "good"], log: ["Only logged", "warn"] }[r.success] || ["None", "warn"];
      st.appendChild(statCard("Success signal", sw[0], sw[1] === "good" ? "you'd see if it stopped working" : "no success metric: nothing alerts if it stops working", sw[1]));
    }
    var s = f.shot;
    var verb2 = (codeName(f).match(/^([A-Z]+) /) || [])[1];
    st.appendChild(statCard("Live check", !s && f.entry.kind === "route" && verb2 && verb2 !== "GET" ? "Not called" : !s ? "Not captured" : s.source === "tests" ? (s.gallery || []).length + " screenshot" + ((s.gallery || []).length === 1 ? "" : "s") : s.status === null ? "Not taken" : s.ok ? (s.kind === "screen" ? "Page loads" : "Answers " + s.status) : "Failed (" + (s.status || "no response") + ")", !s && f.entry.kind === "route" && verb2 && verb2 !== "GET" ? "changes data: only called when configured" : !s ? "cis shots, with the app running" : s.note || (s.console && s.console.length ? s.console.length + " console errors" : s.ms != null ? s.ms + "ms" : ""), !s ? null : s.ok && !(s.console && s.console.length) ? "good" : s.ok ? "warn" : "bad"));
    return st;
  }
  function drawJourney() {
    var a = app(), wrap = $("flow"), j = a.journey;
    var head = el("div", "fhead");
    add(head, el("div", "crumb", "The main journey"), el("h1", null, a.name + ": start to finish"));
    if (j.summary) head.appendChild(el("div", "say inferred", j.summary));
    wrap.appendChild(head);
    var steps = j.steps.map(function (s, i) {
      var idx = flowIndexOf(s), fl = a.flows[idx];
      var said = fl && sayOf(fl);
      var marks = [];
      var rd = fl && fl.readiness;
      if (rd) {
        var silent = silentOf(fl).length;
        if (silent) marks.push({ t: "⚠ " + silent + " unreported", c: "bad" });
        if (rd.success === "metric" || rd.success === "event") marks.push({ t: rd.success === "metric" ? "▲ metric" : "◆ event", c: "good" });
        else marks.push({ t: "no success metric", c: "warn" });
      }
      return { chart: true, k: "do", calls: [], lines: [], label: s.text, at: s.entry + (said ? " · " + said : ""), npath: "j" + i, targets: [], journeyFlow: idx, marks: marks.length ? marks : null };
    });
    var grid = el("div", "fgrid"), card = el("div", "card chartcard");
    card.appendChild(add(el("div", "toolbar"), el("span", "small muted", "Each step is an entry point. Click one to see how it works."), el("span", "hint", "")));
    var box = el("div", "chartwrap");
    box.appendChild(drawChart({ name: a.name, steps: steps }, { code: false, startText: "Start", endText: "Done", onHover: pickBox }, function (t) { if (t.journey >= 0) openFlow(t.journey); }));
    card.appendChild(box);
    var rail = el("div", "rail"), rs = railStep(); rs.id = "railstep"; rail.appendChild(rs);
    add(grid, card, rail);
    wrap.appendChild(grid);
  }
  function pickBox(e) { state.pick = e; refreshStep(); }
  function drawFlow() {
    var a = app(), wrap = $("flow"); wrap.innerHTML = "";
    if (state.flow === -1 && a.journey) { drawJourney(); return; }
    if (state.flow < 0) state.flow = 0;
    var f = a.flows[state.flow];
    if (!f) { wrap.appendChild(el("div", "empty", "Pick something from the list.")); return; }
    var head = el("div", "fhead");
    var crumb = el("div", "crumb");
    if (a.journey) { var back = el("a", null, "The main journey"); back.onclick = function () { state.flow = -1; drawEntries(); drawFlow(); }; add(crumb, back, el("span", null, "›")); }
    crumb.appendChild(el("span", null, areaOf(f)));
    head.appendChild(crumb);
    head.appendChild(el("h1", null, titleOf(f)));
    var id = el("div", "id");
    add(id, el("span", "pill", kindWord(f)), el("span", "mono", codeName(f)), el("span", null, "·"), el("span", "mono", rel(f.entry.path) + ":" + f.entry.line));
    head.appendChild(id);
    if (sayOf(f)) head.appendChild(el("div", "say inferred", sayOf(f)));
    head.appendChild(statusCards(f));
    wrap.appendChild(head);

    var grid = el("div", "fgrid"), card = el("div", "card chartcard"), bar = el("div", "toolbar"), seg = el("div", "seg");
    if (state.fview === "simple" && !f.chart) state.fview = "chart";
    if (state.fview === "auto") state.fview = f.chart ? "simple" : "chart";
    (f.chart ? ["simple", "chart", "outline"] : ["chart", "outline"]).forEach(function (v) {
      var b = el("button", null, v === "simple" ? "Summary" : v === "chart" ? "Every step" : "Outline"); b.setAttribute("aria-selected", state.fview === v);
      b.onclick = function () { state.fview = v; state.pick = null; drawFlow(); }; seg.appendChild(b);
    });
    bar.appendChild(seg);
    var tog = el("label", "toggle"), cb = el("input"); cb.type = "checkbox";
    cb.checked = state.fview === "simple" ? state.slines : state.code;
    cb.onchange = function () { if (state.fview === "simple") state.slines = cb.checked; else state.code = cb.checked; drawFlow(); };
    if (state.fview !== "outline") { add(tog, cb, document.createTextNode(state.fview === "simple" ? "Show lines" : "Show code")); bar.appendChild(tog); }
    bar.appendChild(el("span", "hint", state.fview === "simple" ? "Drawn by a model, checked against the code" : state.fview === "chart" ? "Read straight from the code" : "Every call, as a list"));
    card.appendChild(bar);

    if (state.fview === "outline") {
      var o = el("div", "outline"); o.appendChild(stepList(f.root.steps, 0)); card.appendChild(o);
    } else if (state.fview === "simple") {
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
      var lv = [{ name: titleOf(f), nodes: f.chart.steps, prefix: "" }].concat(state.sstack);
      if (lv.length > 1) {
        var sc = el("div", "levels");
        lv.forEach(function (x, i) {
          if (i) sc.appendChild(el("span", null, "›"));
          var a3 = el(i === lv.length - 1 ? "b" : "a", null, x.name);
          if (i < lv.length - 1) a3.onclick = function () { state.sstack = state.sstack.slice(0, i); state.pick = null; drawFlow(); };
          sc.appendChild(a3);
        });
        card.appendChild(sc);
      }
      var here = lv[lv.length - 1];
      var simple = { name: f.root.name, path: f.root.path, start: f.root.start, summary: sayOf(f), steps: toSteps(here.nodes, here.prefix) };
      var sbox = el("div", "chartwrap");
      sbox.appendChild(drawChart(simple, { code: !!state.slines, title: here.name, startText: here.name, endText: lv.length > 1 ? "Continue" : "Done", onHover: pickBox }, function (t) {
        if (t.detail) { state.sstack = state.sstack.concat([{ name: t.call, nodes: t.detail, prefix: t.npath + ".detail" }]); state.hl = null; state.pick = null; drawFlow(); return; }
        state.fview = "chart"; state.stack = [{ name: callName(t.call), flow: t.flow }]; state.stackFor = state.app + ":" + state.flow; state.pick = null; drawFlow();
      }));
      card.appendChild(sbox);
      if (f.chart.hidden && f.chart.hidden.length) {
        var hid = el("div", "small muted", "Left out as plumbing: " + f.chart.hidden.map(function (h) { return h.what; }).join(" · "));
        hid.style.padding = "0 16px 14px"; card.appendChild(hid);
      }
    } else {
      if (state.stackFor !== state.app + ":" + state.flow) { state.stack = []; state.stackFor = state.app + ":" + state.flow; }
      var levels = [{ name: f.root.fid ? f.root.name + "()" : f.entry.label, flow: f.root }].concat(state.stack);
      if (levels.length > 1) {
        var crumbs = el("div", "levels");
        levels.forEach(function (lv2, i) {
          if (i) crumbs.appendChild(el("span", null, "›"));
          var a2 = el(i === levels.length - 1 ? "b" : "a", null, lv2.name);
          if (i < levels.length - 1) a2.onclick = function () { state.stack = state.stack.slice(0, i); state.pick = null; drawFlow(); };
          crumbs.appendChild(a2);
        });
        card.appendChild(crumbs);
      }
      var cur = levels[levels.length - 1];
      var box = el("div", "chartwrap");
      box.appendChild(drawChart(cur.flow, { code: state.code, title: levels.length === 1 ? titleOf(f) : cur.name, startText: levels.length === 1 ? titleOf(f) : cur.name, ready: f, path: cur.flow.path, onHover: pickBox }, function (t) {
        state.stack = state.stack.concat([{ name: callName(t.call), flow: t.flow }]); state.pick = null; drawFlow();
      }));
      card.appendChild(box);
    }
    var rail = el("div", "rail");
    var rs = railStep(); rs.id = "railstep";
    add(rail, railReqs(f), railShot(f), rs, railFailures(f));
    add(grid, card, rail);
    wrap.appendChild(grid);
  }
  $("lightbox").onclick = function () { this.classList.remove("on"); };

  var NS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, text) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }
  /** save(), or <Cart> for a component that's shown. */
  function callName(c) { return c.charAt(0) === "<" ? c : c + "()"; }
  function plainName(call) {
    if (String(call).charAt(0) === "<") return cap(words(String(call).slice(1, -1)));
    var parts = String(call).split("."), m = parts[parts.length - 1], obj = parts.length > 1 ? parts[parts.length - 2] : "";
    var w = words(m);
    // a bare verb takes its object (prisma.user.create → Create user); a verb with its own noun stands alone
    // (security.create_access_token → Create access token); anything else says where it runs (Info on logger)
    var VERB = /^(get|set|delete|update|create|add|remove|find|save|load|read|write|send|fetch|query|insert|commit|close|open|upsert|count|list|put|post|patch|publish|emit|enqueue|call|run|exec|execute|verify|check|validate|authenticate|authorize)\b/;
    if (obj && obj !== "this" && obj !== "self" && !/^(ctx|context|req|request|res|response|c|db|prisma|tx|client|session|self|cls|api|crud|utils?|helpers?|lib|security|service|services)$/i.test(obj) && /^\w+$/.test(w) && VERB.test(w)) w += " " + words(obj);
    else if (obj && obj !== "this" && obj !== "self" && !VERB.test(w)) w += " on " + words(obj);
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
    else if (s.k === "do") { code = s.calls.length ? s.calls.map(callName).join(", ") : "sets values"; text = s.calls.length ? s.calls.slice(0, 3).map(plainName).join(", then ").replace(/, then (.)/g, function (a, c) { return ", then " + c.toLowerCase(); }) : "Prepare values"; }
    else if (s.k === "return") { code = "return " + s.value; text = handBack(s.value, s.afterCalls); }
    else if (s.k === "throw") { code = "throw " + s.value; m = /\b([45]\d\d)\b/.exec(s.value); var d = /detail\s*=\s*["']([^"']+)/.exec(s.value) || /\(\s*["']([^"']+)/.exec(s.value); text = "Stop" + (m ? " with error " + m[1] : " with an error") + (d ? ": " + d[1] : ""); }
    else if (s.k === "try") { code = "try"; text = "Try the following"; }
    else if (s.k === "jump") { code = s.word; text = s.word === "break" ? "Stop repeating" : "Skip to the next one"; }
    else if (s.k === "defines") { code = "defines " + s.names.join(", "); text = "Set up handlers: " + s.names.map(words).join(", "); }
    else if (s.k === "returnsFn") { code = s.head + " =>"; text = "Hand back a function that runs:"; }
    return { text: s.label ? cap(s.label) + (s.k === "if" && !/\?$/.test(s.label) ? "?" : "") : text, code: code, ai: !!s.label };
  }
  // What a return gives back, in words. The calls it makes are drawn as their own step before it (afterCalls), so
  // this only says what goes back: a status, a message, the fields of an object, a page, a value.
  var SHAPES = /^(new\s+)?(Response|NextResponse|JSONResponse|HTMLResponse|PlainTextResponse|RedirectResponse|StreamingResponse|FileResponse|jsonify|make_response|render|render_template|redirect|HTTPException|Error|json|send|status|text|html|body|end)$/;
  function handBack(v, afterCalls) {
    v = String(v || "").trim().replace(/^await\s+/, "");
    if (!v) return "Finish";
    var m = /\b([1-5]\d\d)\b/.exec(v), msg = /(?:message|detail|error)\s*[=:]\s*["'\x60]([^"'\x60]{3,60})/.exec(v) || /^[\w.]*\(\s*["'\x60]([^"'\x60]{3,60})/.exec(v);
    if (msg) return "Respond: “" + msg[1] + "”";
    if (m) return "Respond with " + m[1];
    if (/^</.test(v) || /^\(\s*</.test(v)) return "Show the page";
    if (/^(true|True)$/.test(v)) return "Hand back yes";
    if (/^(false|False)$/.test(v)) return "Hand back no";
    if (/^(null|None|undefined|nil)$/.test(v)) return "Hand back nothing";
    if (/^\{/.test(v)) {
      var keys = (v.match(/[{,]\s*([A-Za-z_$][\w$]*)\s*[:,}]/g) || []).map(function (k) { return words(k.replace(/[{},:\s]/g, "")); }).filter(function (k, i, all) { return k && all.indexOf(k) === i; });
      return keys.length ? "Hand back " + keys.slice(0, 4).join(", ") + (keys.length > 4 || /…$/.test(v) ? "…" : "") : "Hand back an object";
    }
    if (/^\[/.test(v)) return "Hand back a list";
    var head = /^(new\s+)?([\w$.]+)\s*\(/.exec(v);
    if (head) {
      var name = head[2].split(".").pop();
      if (SHAPES.test(name) || /^(Response|NextResponse)$/.test(head[2].split(".")[0])) return "Send the response";
      // the call it makes is the answer (return await createUser(…)), or the answer wraps it (Token(…))
      if (afterCalls && afterCalls.indexOf(head[2]) >= 0) return "Hand back the result";
      return "Hand back " + words(name);
    }
    return "Hand back " + words(v.replace(/[^\w$. ].*$/, "")).slice(0, 40);
  }
  // Calls in a return or throw that do work (code here, a database, another service), not ones that only shape
  // the answer (new Response, c.json, HTTPException).
  function workOf(s) {
    return (s.targets || []).filter(function (t) { return (t.kind === "fn" || t.kind === "boundary" || t.kind === "package") && !SHAPES.test(String(t.call).split(".").pop()); });
  }
  function wrapText(t, max) {
    var out = [], line = "";
    String(t).split(/\s+/).forEach(function (w) {
      if ((line + " " + w).trim().length > max && line) { out.push(line); line = w; } else line = (line + " " + w).trim();
    });
    if (line) out.push(line);
    return out.slice(0, 4);
  }

  var BOX_W = 272, GAP = 30, GAPX = 52, LINE = 19;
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
    var p = plainStep(s), lines = wrapText(p.text, kind === "dia" ? 26 : 34);
    var showCode = ctx.code && p.code;
    var codeLines = showCode ? wrapText(p.code.length > 70 ? p.code.slice(0, 69) + "…" : p.code, 38).slice(0, 2) : [];
    var marks = s.marks && s.marks.length ? s.marks : null;
    var h = lines.length * LINE + codeLines.length * 14 + 24 + (extra && extra.tag ? 16 : 0) + (marks ? 15 : 0);
    var w = kind === "dia" ? 290 : BOX_W;
    if (kind === "dia") h = Math.max(70, h + 30);
    return { t: kind, x: 0, y: 0, w: w, h: h, lines: lines, code: codeLines, ai: p.ai, step: s, tag: extra && extra.tag, open: extra && extra.open, ends: extra && extra.ends, marks: marks };
  }
  function layStep(s, ctx) {
    var targets = s.targets || [];
    var bound = targets.filter(function (t) { return t.kind === "boundary"; }).map(function (t) { return t.boundary; });
    var opens = targets.filter(function (t) { return t.state === "expanded" && t.flow; });
    var tag = bound.length ? "⇢ " + bound.filter(function (b, i) { return bound.indexOf(b) === i; }).join(", ") : opens.length ? "▸ open " + opens.map(function (t) { return callName(t.call); }).slice(0, 2).join(", ") : null;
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
      var work = s.chart ? [] : workOf(s);
      if (work.length) {
        // return await createUser(…): the call is a step of its own (openable, tagged, marked), then the ending
        var act = layStep({ k: "do", line: s.line, lines: [s.line], calls: work.map(function (x) { return x.call; }), targets: work, health: s.health, marks: s.marks, marksFor: s.marksFor }, ctx);
        var endStep = {}; for (var key in s) endStep[key] = s[key];
        endStep.afterCalls = work.map(function (x) { return x.call; }); endStep.marks = null; endStep.health = null;
        var tail = textBox("end", endStep, ctx, {});
        tail.bad = s.k === "throw" || /\b[45]\d\d\b/.test(s.value);
        var Xa = act.cx, left = Math.min(0, Xa - tail.w / 2), els5 = act.els.slice();
        els5.push({ t: "line", pts: [[Xa, act.h], [Xa, act.h + GAP]], arrow: true });
        els5.push(shift(tail, Xa - tail.w / 2, act.h + GAP));
        return { w: Math.max(act.w, Xa + tail.w / 2) - left, h: act.h + GAP + tail.h, cx: Xa - left, els: left ? els5.map(function (e) { return shift(e, -left, 0); }) : els5, open: false };
      }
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
      var g = sv("g", { "class": "n " + e.t + (e.bad ? " bad" : "") + (e.done ? " done" : "") + (e.bound ? " b-" + e.bound : "") + (e.open ? " opens" : "") + (e.ai ? " ai" : "") + ((e.step && e.step.npath && state.hl && state.hl === e.step.npath) || (e.step && state.hlLine && (e.step.line === state.hlLine || (e.step.lines && e.step.lines.indexOf(state.hlLine) >= 0))) ? " hl" : "") });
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
      if (e.open) tip.push(e.open.detail ? "Click to see the steps inside" : "Click to open " + callName(e.open.call));
      if (tip.length) g.appendChild(sv("title", {}, tip.join("\n")));
      if (ctx.onHover && e.step) g.addEventListener("mouseenter", function () { var prev = g.ownerSVGElement && g.ownerSVGElement.querySelector(".picked"); if (prev) prev.classList.remove("picked"); g.classList.add("picked"); ctx.onHover(e); });
      if (e.open) g.addEventListener("click", function () { onOpen(e.open); });
      svg.appendChild(g);
    });
    return svg;
  }


  // ---------------------------------------------------------------- questions (#64)
  // The import flow's clarify step: what the code can't settle on its own, one question at a time. Each answer
  // is written to reqs/ (a criterion, or a fix the code must meet) and the work it creates shows underneath.
  var QS = { list: null, todos: [], answered: 0, cur: 0, busy: false };
  var KIND_WORDS = { guard: "Missing check", race: "Two at once", silent: "Silent failure", leak: "Left set", untested: "Nothing proves it", unspecified: "Nothing describes it" };
  function loadQuestions(then) {
    fetch("/api/questions").then(function (r) { return r.json(); }).then(function (j) {
      QS.list = j.questions || []; QS.todos = j.todos || []; QS.answered = j.answered || 0; QS.unchecked = j.unchecked || null;
      if (QS.cur >= QS.list.length) QS.cur = 0;
      $("qcount").textContent = QS.list.length ? String(QS.list.length) : "";
      if (then) then();
    }, function () { QS.list = []; if (then) then(); });
  }
  function drawQuestions() {
    var root = $("qview");
    if (!QS.list) { root.innerHTML = ""; root.appendChild(el("div", "qwrap", "Reading the code…")); loadQuestions(drawQuestions); return; }
    root.innerHTML = "";
    var w = el("div", "qwrap");
    root.appendChild(w);
    var total = QS.list.length + QS.answered;
    var prog = el("div", "qprog");
    var bar = el("div", "bar"), fill = el("i");
    fill.style.width = (total ? Math.round(100 * QS.answered / total) : 100) + "%";
    bar.appendChild(fill);
    add(prog, el("span", null, QS.answered + " of " + total + " answered"), bar);
    w.appendChild(prog);
    var q = QS.list[QS.cur];
    if (!q) {
      var done = el("div", "card qcard");
      add(done, el("h2", null, total ? "Every question has an answer." : "No questions: the checks found nothing only you can decide."), el("div", "why", (QS.unchecked ? QS.unchecked + " " : "") + "New ones appear when the code changes. Your answers are in reqs/decisions.json and the requirements they changed."));
      w.appendChild(done);
    } else {
      var card = el("div", "card qcard");
      add(card, el("div", "qkind", (KIND_WORDS[q.kind] || q.kind) + (q.req ? " · " + q.req : "") + " · " + q.at.join(", ")), el("h2", null, q.title), el("div", "why", q.detail));
      if (q.code) card.appendChild(el("pre", null, q.code));
      var note = el("input", "qnote");
      note.id = "qnote"; note.placeholder = "Anything to add? It goes into the criterion (optional)";
      var opts = el("div", "qopts");
      q.choices.forEach(function (c, i) {
        var b = el("button", "qopt" + (c.effect === "later" ? " later" : ""));
        add(b, el("span", null, c.label), el("kbd", null, String(i + 1)));
        if (c.criterion) b.title = "Writes: " + c.criterion;
        b.onclick = function () { answerQ(q, c, note.value); };
        opts.appendChild(b);
      });
      add(card, opts, note);
      w.appendChild(card);
      if (QS.list.length > 1) {
        var nx = el("div", "qnext");
        nx.appendChild(el("div", "sec", "Next"));
        QS.list.forEach(function (o, i) { if (i === QS.cur) return; var d = el("div", null, (KIND_WORDS[o.kind] || o.kind) + ": " + o.title); d.onclick = function () { QS.cur = i; drawQuestions(); }; nx.appendChild(d); });
        w.appendChild(nx);
      }
    }
    if (QS.todos.length) {
      var t = el("div", "card qcard");
      add(t, el("h2", null, "What your answers created"), el("div", "why", "Fixes and tests for your coding agent: /codeistory:build in Claude Code works through them. Each one ticks off when codeistory sees it proved."));
      QS.todos.forEach(function (x) {
        var r = el("div", "todo" + (x.done ? " done" : ""));
        add(r, el("span", "m", x.done ? "✓" : "○"), el("span", null, (x.kind === "fix" ? "Fix: " : x.kind === "test" ? "" : "") + x.text), x.req ? el("span", "mono muted", x.req) : null);
        t.appendChild(r);
      });
      w.appendChild(t);
    }
  }
  function answerQ(q, c, note) {
    if (QS.busy) return;
    QS.busy = true;
    api("/api/questions/" + q.id, { choice: c.id, note: note || undefined }).then(function () {
      QS.busy = false;
      loadQuestions(drawQuestions);
    }, function (e) { QS.busy = false; alert("Not saved: " + e.message); });
  }
  document.addEventListener("keydown", function (e) {
    if (state.tab !== "questions" || !QS.list || !QS.list[QS.cur]) return;
    var t = e.target && e.target.tagName;
    if (t === "INPUT" || t === "TEXTAREA") return;
    var n = Number(e.key);
    var q = QS.list[QS.cur];
    if (n >= 1 && n <= q.choices.length) answerQ(q, q.choices[n - 1], $("qnote") ? $("qnote").value : "");
  });

  // ---------------------------------------------------------------- requirements (#62)
  // What people agreed the code should do, on the flows it governs, with the evidence that it does. Served by
  // cis serve, the page can confirm, change, reject and add requirements: edits are written to reqs/*.md.
  var SERVED = !!window.CIS_SERVE;
  if (SERVED) document.body.classList.add("served");
  var RQ = D.reqs;
  var STATUS_WORDS = { inferred: ["Drafted from code", "warn"], proposed: ["Proposed", ""], confirmed: ["Confirmed", "good"], changed: ["Changed: code must follow", "warn"], rejected: ["Not intended", "bad"] };
  var STATE_MARK = { verified: ["✓", "good"], failing: ["✗", "bad"], unverified: ["·", ""] };
  function reqById(id) { return RQ ? RQ.reqs.filter(function (r) { return r.id === id; })[0] : null; }
  function api(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-cis": "1" }, body: JSON.stringify(body) }).then(function (res) {
      return res.json().then(function (j) { if (!res.ok) throw new Error(j.error || res.statusText); return j; });
    });
  }
  function act(promise) { promise.then(function () { location.reload(); }, function (e) { alert("Not saved: " + e.message); }); }
  function openFlowRef(ref) {
    for (var ai = 0; ai < D.apps.length; ai++) {
      var fi = -1;
      D.apps[ai].flows.forEach(function (f, i) { if (fi < 0 && f.entry.label === ref.label && f.entry.path === ref.path) fi = i; });
      if (fi >= 0) { state.app = ai; $("app").value = ai; openFlow(fi); return; }
    }
  }
  function statusPill(r) { var w = STATUS_WORDS[r.status] || [r.status, ""]; return el("span", "pill " + w[1], w[0]); }
  function criterionRow(c) {
    var row = el("div", "crit"), m = STATE_MARK[c.state] || ["·", ""];
    var head = el("div", "ch");
    add(head, el("span", "cm " + m[1], m[0]), el("b", null, c.id), el("span", null, " " + c.text), el("span", "pill", c.verify));
    row.appendChild(head);
    (c.evidence || []).forEach(function (e) {
      var ev = el("div", "ev " + (e.ok === true ? "good" : e.ok === false ? "bad" : ""));
      ev.appendChild(document.createTextNode((e.kind === "test" ? "Test: " : e.kind === "model" ? "Checked by a model: " : e.kind === "capture" ? "Live: " : e.kind === "metric" ? "Metric: " : "Alert: ") + e.text));
      if (e.at) ev.appendChild(el("span", "mono muted", "  " + e.at));
      row.appendChild(ev);
    });
    if (!(c.evidence || []).length) row.appendChild(el("div", "ev", c.verify === "test" ? "No test names it yet (R-xxx/" + c.id + " in a test's name, or tests: in the file)." : c.verify === "screen" || c.verify === "api" ? "Nothing captured to check yet (cis shots)." : "Not checked yet."));
    return row;
  }
  function editForm(r, onDone) {
    var f = el("div", "rform");
    var t = el("input"); t.value = r ? r.title : ""; t.placeholder = "Title: what someone can do";
    var o = el("textarea"); o.value = r ? r.outcome : ""; o.placeholder = "The outcome, in a sentence or two"; o.rows = 2;
    var cr = el("textarea"); cr.rows = 5; cr.placeholder = "One acceptance criterion per line. End a line with | test, | screen, | api, | code or | metric";
    cr.value = r ? r.criteria.map(function (c) { return c.text + " | " + c.verify; }).join("\n") : "";
    var fl = el("input"); fl.placeholder = "Flows, comma separated (GET /api/items/, screen /items)"; fl.value = r ? r.flows.join(", ") : (state.newFlow || "");
    add(f, el("label", null, "Title"), t, el("label", null, "Outcome"), o, el("label", null, "Acceptance criteria"), cr, el("label", null, "Flows"), fl);
    var save = el("button", "btn primary", r ? "Save change" : "Add requirement"), cancel = el("button", "btn", "Cancel");
    save.onclick = function () {
      var crit = cr.value.split("\n").map(function (l) { return l.trim(); }).filter(Boolean).map(function (l, i) {
        var m = /^(.*?)\s*\|\s*(test|screen|api|code|metric)\s*$/.exec(l), old = r && r.criteria[i];
        return { id: "A" + (i + 1), text: m ? m[1] : l, verify: m ? m[2] : (old ? old.verify : "test"), at: old && old.text === (m ? m[1] : l) ? old.at : [], tests: old && old.text === (m ? m[1] : l) ? old.tests : [] };
      });
      var flows = fl.value.split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      if (r) act(api("/api/reqs/" + r.id, { title: t.value, outcome: o.value, criteria: crit, flows: flows }));
      else act(api("/api/reqs", { title: t.value, outcome: o.value, criteria: crit, flows: flows, app: app().name }));
    };
    cancel.onclick = onDone;
    add(f, add(el("div", "acts"), save, cancel));
    return f;
  }
  function reqCard(r, compact) {
    var c = el("div", "card req" + (r.status === "rejected" ? " dim" : ""));
    var h = el("div", "rh");
    add(h, el("span", "mono muted", r.id), el("b", "rt", r.title), statusPill(r), sourceBadge(r), r.trackerStatus ? el("span", "pill", "tracker: " + r.trackerStatus) : null);
    if (r.drift) h.appendChild(el("span", "pill warn", "code changed since confirmed"));
    var n = r.criteria.length;
    h.appendChild(el("span", "pill " + (r.failing ? "bad" : r.verified === n && n ? "good" : ""), r.verified + "/" + n + " verified"));
    c.appendChild(h);
    if (r.epic) c.appendChild(el("div", "small muted", "Epic: " + r.epic));
    if (r.outcome) c.appendChild(el("div", "ro", r.outcome));
    var fl = el("div", "rflows");
    r.flowsFound.forEach(function (x) { var a = el("a", "chip", x.name); a.onclick = function () { openFlowRef(x); }; fl.appendChild(a); });
    r.flowsMissing.forEach(function (x) { fl.appendChild(el("span", "chip missing", x + " (not built)")); });
    c.appendChild(fl);
    if (!compact) c.appendChild(alarmRow(r));
    if (!compact) r.criteria.forEach(function (cr) { c.appendChild(criterionRow(cr)); });
    else r.criteria.filter(function (cr) { return cr.state !== "verified"; }).slice(0, 3).forEach(function (cr) { c.appendChild(criterionRow(cr)); });
    if (SERVED) {
      var acts = el("div", "acts");
      if (r.status !== "confirmed") { var b1 = el("button", "btn primary", r.status === "changed" ? "Confirm as built" : "Confirm"); b1.title = "Yes: this is what it should do"; b1.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "confirmed" })); }; acts.appendChild(b1); }
      var b2 = el("button", "btn", "Change"); b2.onclick = function () { c.replaceWith(editForm(r, function () { location.reload(); })); }; acts.appendChild(b2);
      if (r.status !== "rejected") { var b3 = el("button", "btn", "Not intended"); b3.title = "The code does this, but it shouldn't: a bug"; b3.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "rejected" })); }; acts.appendChild(b3); }
      c.appendChild(acts);
    }
    c.appendChild(el("div", "mono muted small", r.path));
    return c;
  }
  // ---- the board (#63): where each requirement is, from agreed to verified in production
  var TOOL_WORDS = { github: "GitHub", gitlab: "GitLab", jira: "Jira", linear: "Linear", azure: "Azure Boards", shortcut: "Shortcut" };
  function columnOf(r) {
    if (r.status === "rejected") return "rejected";
    if (r.failing || r.drift || (r.alarms || []).some(function (a) { return a.state === "firing"; })) return "attention";
    if (r.status === "inferred") return "confirm";
    if (!r.flowsFound.length) return "notbuilt";
    if (r.status === "confirmed" && r.criteria.length && r.verified === r.criteria.length) return "done";
    return "progress";
  }
  var COLUMNS = [["notbuilt", "No flow linked", "Not linked to code yet: link it, or build it"], ["confirm", "To confirm", "Drafted from the code: is this what it should do?"], ["progress", "In progress", "Being built, changed, or not verified yet"], ["attention", "Needs attention", "A criterion fails, the code drifted, or an alarm is firing"], ["done", "Done", "Confirmed, and every criterion verified"]];
  function sourceBadge(r) {
    if (!r.source) return null;
    var parts = r.source.split(" "), a = el(r.url ? "a" : "span", "pill src", (TOOL_WORDS[parts[0]] || parts[0]) + " " + parts.slice(1).join(" "));
    if (r.url) { a.href = r.url; a.target = "_blank"; a.rel = "noopener"; }
    return a;
  }
  function alarmRow(r) {
    var al = r.alarms || [];
    var d = el("div", "alarms");
    if (!al.length) { d.appendChild(el("span", "muted small", "In production: no alarm watches it")); return d; }
    d.appendChild(el("span", "small muted", "In production: "));
    al.slice(0, 4).forEach(function (a) { d.appendChild(el("span", "pill " + (a.state === "firing" ? "bad" : a.state === "ok" ? "good" : ""), a.tool + " · " + a.name + (a.state ? " · " + a.state : ""))); });
    return d;
  }
  function boardCard(r) {
    var c = el("div", "card bcard");
    var top = el("div", "rh"); add(top, el("span", "mono muted small", r.id), sourceBadge(r)); c.appendChild(top);
    c.appendChild(el("div", "bt", r.title));
    var meta = el("div", "rh");
    var n = r.criteria.length;
    add(meta, el("span", "pill " + (r.failing ? "bad" : n && r.verified === n ? "good" : ""), n ? r.verified + "/" + n + " verified" : "no criteria"), r.trackerStatus ? el("span", "pill", r.trackerStatus) : null, (r.alarms || []).some(function (a) { return a.state === "firing"; }) ? el("span", "pill bad", "alarm firing") : null, r.drift ? el("span", "pill warn", "drifted") : null);
    c.appendChild(meta);
    if (r.epic) c.appendChild(el("div", "small muted", r.epic));
    c.onclick = function () { state.rview = "list"; state.rfocus = r.id; drawReqs(); };
    return c;
  }
  function drawBoard(p, mine) {
    var b = el("div", "board");
    COLUMNS.forEach(function (col) {
      var items = mine.filter(function (r) { return columnOf(r) === col[0]; });
      var c = el("div", "bcol");
      add(c, add(el("div", "bh"), el("b", null, col[1]), el("span", "muted", String(items.length))), el("div", "small muted bd", col[2]));
      items.forEach(function (r) { c.appendChild(boardCard(r)); });
      b.appendChild(c);
    });
    p.appendChild(b);
    var rej = mine.filter(function (r) { return r.status === "rejected"; });
    if (rej.length) p.appendChild(el("div", "small muted", "Not intended (bugs to remove): " + rej.map(function (r) { return r.id + " " + r.title; }).join(" · ")));
  }
  function sourcesPanel(p) {
    var S = D.sources, c = el("div", "card srcs");
    var h = el("div", "rh"); h.appendChild(el("b", null, "Sources"));
    if (!S) { h.appendChild(el("span", "small muted", "No tracker found for this repo. Sign in to one (gh auth login, or JIRA_*, LINEAR_API_KEY, GITLAB_TOKEN, AZURE_DEVOPS_TOKEN, SHORTCUT_API_TOKEN) and it's found on its own.")); c.appendChild(h); p.appendChild(c); return; }
    S.sources.forEach(function (s) {
      var last = S.last && S.last.results.filter(function (x) { return x.source === s.type; })[0];
      h.appendChild(el("span", "pill " + (last ? (last.ok ? "good" : "bad") : ""), (TOOL_WORDS[s.type] || s.type) + (s.what ? ": " + s.what : "") + (last ? (last.ok ? " · " + last.note : " · " + last.note) : " · not synced")));
    });
    (S.missing || []).forEach(function (m) { h.appendChild(el("span", "pill", (TOOL_WORDS[m.type] || m.type) + ": found (" + m.why + "), set " + m.need)); });
    if (S.last) h.appendChild(el("span", "small muted", "synced " + S.last.at.slice(0, 16).replace("T", " ")));
    if (SERVED) {
      var sync = el("button", "btn", "Sync now");
      sync.onclick = function () { sync.textContent = "Syncing…"; sync.disabled = true; act(api("/api/sync", {})); };
      h.appendChild(sync);
    }
    c.appendChild(h);
    // what the last sync wrote back, and what it couldn't because both sides changed
    var pushed = [], conflicts = [], differs = [], gone = [], posted = 0;
    if (S.last) S.last.results.forEach(function (x) { pushed = pushed.concat(x.pushed || []); conflicts = conflicts.concat(x.conflicts || []); differs = differs.concat(x.differs || []); gone = gone.concat(x.gone || []); posted += x.comments || 0; });
    if (pushed.length || posted) c.appendChild(el("div", "small muted", "Written back: " + (pushed.length ? "criteria of " + pushed.join(", ") : "") + (pushed.length && posted ? "; " : "") + (posted ? posted + " status comment" + (posted === 1 ? "" : "s") + " updated" : "") + "."));
    if (conflicts.length) c.appendChild(el("div", "small bad", "Changed here and in the tracker, so neither was overwritten: " + conflicts.join(", ") + ". Make one side match the other, then sync."));
    if (differs.length) c.appendChild(el("div", "small muted", "Changed here, and the ticket still says the old one: " + differs.join(", ") + ". Only criteria are written back: change it there too."));
    if (gone.length) c.appendChild(el("div", "small muted", "Linked tickets not found (deleted, moved, or this login can't see them): " + gone.join(", ") + "."));
    p.appendChild(c);
  }
  function drawReqs() {
    var box = $("reqsview"); box.innerHTML = "";
    var p = el("div", "page"); box.appendChild(p);
    p.appendChild(add(el("div", "hero"), el("h1", null, "Requirements"), el("div", "what", "What people agreed the code should do, on the flows it governs, with the evidence that it does.")));
    if (!RQ) {
      p.appendChild(add(el("div", "card"), el("div", "empty", "No requirements yet. Draft them from the code with /codeistory:reqs in Claude Code (or cis reqs draft <app>), then confirm or change them here.")));
      return;
    }
    var t = RQ.totals, a = app();
    var mine = RQ.reqs.filter(function (r) { return !r.app || r.app === a.name || r.flowsFound.some(function (x) { return x.app === a.name; }); });
    var flows = RQ.flows.filter(function (f) { return f.app === a.name; });
    var cov = flows.filter(function (f) { return f.covered; }).length;
    var crit = mine.reduce(function (s, r) { return s + (r.status === "rejected" ? 0 : r.criteria.length); }, 0), ver = mine.reduce(function (s, r) { return s + (r.status === "rejected" ? 0 : r.verified); }, 0), fail = mine.reduce(function (s, r) { return s + r.failing; }, 0);
    var st = el("div", "stats");
    add(st,
      statCard("Flows covered", cov + " of " + flows.length, "by a requirement people confirmed", flows.length && cov === flows.length ? "good" : cov ? "warn" : "bad"),
      statCard("Criteria verified", ver + " of " + crit, fail ? fail + " failing" : "by tests, captures, or a model checking the code", fail ? "bad" : crit && ver === crit ? "good" : "warn"),
      statCard("Waiting for confirmation", String(mine.filter(function (r) { return r.status === "inferred" || r.status === "proposed"; }).length), "drafted from code or proposed", null),
      statCard("Changed", String(mine.filter(function (r) { return r.status === "changed" || r.drift; }).length), "the code must follow, or moved since confirmed", mine.some(function (r) { return r.drift; }) ? "warn" : null));
    p.appendChild(st);
    sourcesPanel(p);
    var vt = el("div", "seg"); vt.style.marginTop = "18px";
    [["board", "Board"], ["list", "List"]].forEach(function (v) { var b = el("button", null, v[1]); b.setAttribute("aria-selected", (state.rview || "board") === v[0]); b.onclick = function () { state.rview = v[0]; state.rfocus = null; drawReqs(); }; vt.appendChild(b); });
    p.appendChild(vt);
    if ((state.rview || "board") === "board") { drawBoard(p, mine); return; }
    var filters = [["all", "All"], ["confirm", "Needs confirmation"], ["unverified", "Not verified"], ["changed", "Changed"]];
    var seg = el("div", "seg"); seg.style.marginTop = "22px";
    filters.forEach(function (fl) { var b = el("button", null, fl[1]); b.setAttribute("aria-selected", (state.rfilter || "all") === fl[0]); b.onclick = function () { state.rfilter = fl[0]; drawReqs(); }; seg.appendChild(b); });
    var bar = add(el("div", "toolbar2"), seg);
    if (SERVED) { var nb = el("button", "btn primary", "Add a requirement"); nb.onclick = function () { state.newFlow = ""; p.insertBefore(editForm(null, function () { drawReqs(); }), list); }; bar.appendChild(nb); }
    p.appendChild(bar);
    var shown = mine.filter(function (r) {
      if (state.rfocus) return r.id === state.rfocus;
      var f = state.rfilter || "all";
      return f === "all" || (f === "confirm" && (r.status === "inferred" || r.status === "proposed")) || (f === "unverified" && r.verified < r.criteria.length && r.status !== "rejected") || (f === "changed" && (r.status === "changed" || r.drift));
    });
    var list = el("div", "reqlist");
    shown.forEach(function (r) { list.appendChild(reqCard(r, false)); });
    if (!shown.length) list.appendChild(el("div", "empty", "Nothing here."));
    p.appendChild(list);
    var loose = flows.filter(function (f) { return !f.covered; });
    if (loose.length) {
      p.appendChild(el("h2", "section", "Flows no confirmed requirement covers (" + loose.length + ")"));
      var lc = el("div", "card attention");
      loose.forEach(function (f) {
        var r = el("div", "att"); r.appendChild(el("span", "dot " + (f.reqs.length ? "warn" : "bad")));
        r.appendChild(add(el("div"), el("div", "t mono", f.name), el("div", "d", f.reqs.length ? "Drafted in " + f.reqs.join(", ") + ": confirm or change it" : "No requirement says what it should do: write one, or remove it if nobody needs it")));
        r.onclick = function () { openFlowRef(f); };
        if (SERVED && !f.reqs.length) { var w = el("button", "btn", "Write one"); w.onclick = function (ev) { ev.stopPropagation(); state.newFlow = f.name; p.insertBefore(editForm(null, function () { drawReqs(); }), list); window.scrollTo(0, 0); }; r.appendChild(w); }
        lc.appendChild(r);
      });
      p.appendChild(lc);
    }
  }
  function railReqs(f) {
    var c = el("div", "card");
    c.appendChild(el("h3", null, "Requirements"));
    var inn = el("div", "in");
    var ids = f.reqs || [];
    if (!RQ) inn.appendChild(el("div", "muted", "No requirements yet: draft them from the code with /codeistory:reqs."));
    else if (!ids.length) {
      inn.appendChild(el("div", "muted", "No requirement says what this flow should do."));
      if (SERVED) { var w = el("button", "btn primary", "Write one"); w.onclick = function () { state.newFlow = f.url || f.entry.label; setTab("reqs"); var list = document.querySelector(".reqlist"); if (list) list.parentNode.insertBefore(editForm(null, function () { drawReqs(); }), list); }; inn.appendChild(w); }
    } else ids.map(reqById).filter(Boolean).forEach(function (r) { var rc = reqCard(r, true); rc.classList.add("inrail"); inn.appendChild(rc); });
    c.appendChild(inn);
    return c;
  }

  // ---------------------------------------------------------------- files
  function hierarchy(files) {
    var root = { name: "", path: "", kids: {}, list: [] };
    files.forEach(function (f) {
      var parts = rel(f.path).split("/"), node = root;
      for (var i = 0; i < parts.length - 1; i++) {
        var key = parts[i];
        if (!node.kids[key]) node.kids[key] = { name: key, path: (node.path ? node.path + "/" : "") + key, kids: {}, list: [] };
        node = node.kids[key];
      }
      node.list.push({ name: parts[parts.length - 1], file: f });
    });
    return root;
  }
  function totals(n) {
    var t = { files: 0, lines: 0, functions: 0, untested: 0, fixes: 0, covL: 0, covW: 0 };
    (function sum(x) {
      x.list.forEach(function (it) { var f = it.file; t.files++; t.lines += f.lines; t.functions += f.functions; t.untested += f.untested; t.fixes += f.fixes; if (f.coverage != null) { t.covL += f.coverage * f.lines; t.covW += f.lines; } });
      Object.keys(x.kids).forEach(function (k) { sum(x.kids[k]); });
    })(n);
    return t;
  }
  function bar(frac, c) {
    var b = el("span", "bar"), tr = el("span", "track"), fl = el("span", "fill");
    fl.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + "%"; fl.style.background = "var(--" + c + ")";
    tr.appendChild(fl); add(b, tr, el("span", null, Math.round(frac * 100) + "%"));
    return b;
  }
  function drawFiles() {
    var a = app(), box = $("files"); box.innerHTML = "";
    if (!a.files.length) { box.appendChild(el("div", "empty", "No source files in this app.")); return; }
    var root = hierarchy(a.files), node = root;
    // open on the first folder with more than one thing in it (src/ alone says nothing)
    if (!state.folder) { var n0 = root; while (!n0.list.filter(function (it) { return it.file.functions; }).length && Object.keys(n0.kids).length === 1) n0 = n0.kids[Object.keys(n0.kids)[0]]; if (n0 !== root) state.folder = n0.path; }
    if (state.folder) state.folder.split("/").forEach(function (p) { if (node.kids[p]) node = node.kids[p]; });
    var crumbs = el("div", "crumb"), up = el("a", null, a.name);
    up.onclick = function () { state.folder = ""; drawFiles(); }; crumbs.appendChild(up);
    if (state.folder) {
      var acc = "";
      state.folder.split("/").forEach(function (p) {
        acc = acc ? acc + "/" + p : p;
        crumbs.appendChild(el("span", null, "/"));
        var target = acc, l = el("a", null, p); l.onclick = function () { state.folder = target; drawFiles(); }; crumbs.appendChild(l);
      });
    }
    box.appendChild(crumbs);
    var all = totals(node);
    box.appendChild(add(el("div", "hero"), el("h1", null, state.folder ? node.name + "/" : "Files"), el("div", "facts", null)));
    box.lastChild.lastChild.textContent = all.files + " files · " + all.functions + " functions · " + (all.functions ? Math.round(100 * (all.functions - all.untested) / all.functions) : 0) + "% of public functions tested · " + all.fixes + " fix commits";
    var rows = Object.keys(node.kids).map(function (k) { var t = totals(node.kids[k]); return { dir: true, name: k + "/", path: node.kids[k].path, t: t }; })
      .concat(node.list.map(function (it) { var f = it.file; return { dir: false, name: it.name, file: f, t: { files: 1, lines: f.lines, functions: f.functions, untested: f.untested, fixes: f.fixes, covL: f.coverage != null ? f.coverage * f.lines : 0, covW: f.coverage != null ? f.lines : 0 } }; }));
    var key = function (r) {
      var t = r.t;
      return state.sort === "name" ? r.name.toLowerCase() : state.sort === "lines" ? t.lines : state.sort === "functions" ? t.functions : state.sort === "tested" ? (t.functions ? (t.functions - t.untested) / t.functions : 2) : state.sort === "fixes" ? t.fixes : t.covW ? t.covL / t.covW : -1;
    };
    rows.sort(function (x, y) { if (state.sort === "name" && x.dir !== y.dir) return x.dir ? -1 : 1; var p = key(x), q = key(y); var c = p < q ? -1 : p > q ? 1 : 0; return state.desc ? -c : c; });
    var anyCov = a.files.some(function (f) { return f.coverage != null; });
    var tbl = el("table", "ftable"), thead = el("thead"), hr = el("tr");
    [["name", "Name"], ["lines", "Lines", 1], ["functions", "Functions", 1], ["tested", "Tested"], ["fixes", "Fix commits", 1]].concat(anyCov ? [["coverage", "Line coverage"]] : []).forEach(function (c) {
      var th = el("th", c[2] ? "num" : null, c[1] + (state.sort === c[0] ? (state.desc ? " ↓" : " ↑") : ""));
      th.onclick = function () { if (state.sort === c[0]) state.desc = !state.desc; else { state.sort = c[0]; state.desc = c[0] === "fixes" || c[0] === "lines"; } drawFiles(); };
      hr.appendChild(th);
    });
    thead.appendChild(hr); tbl.appendChild(thead);
    var tb = el("tbody");
    rows.forEach(function (r) {
      var tr = el("tr" , r.file && state.sel === r.file.path ? "sel" : null), t = r.t;
      var nm = el("td"), d = el("div", "nm"); add(d, el("span", "ic", r.dir ? "▸" : "·"), el("span", r.dir ? null : "mono", r.name)); nm.appendChild(d);
      if (r.file && r.file.feature) d.appendChild(el("span", "pill", r.file.feature));
      tr.appendChild(nm);
      tr.appendChild(el("td", "num", String(t.lines)));
      tr.appendChild(el("td", "num", String(t.functions)));
      var tt = el("td"); if (t.functions) { var fr = (t.functions - t.untested) / t.functions; tt.appendChild(bar(fr, fr >= .8 ? "good" : fr >= .4 ? "warn" : "bad")); } else tt.appendChild(el("span", "muted", "—")); tr.appendChild(tt);
      tr.appendChild(el("td", "num", t.fixes ? String(t.fixes) : "—"));
      if (anyCov) { var tc = el("td"); if (t.covW) { var cv = t.covL / t.covW / 100; tc.appendChild(bar(cv, cv >= .8 ? "good" : cv >= .5 ? "warn" : "bad")); } else tc.appendChild(el("span", "muted", "no report")); tr.appendChild(tc); }
      tr.onclick = function () { if (r.dir) { state.folder = r.path; drawFiles(); } else { state.sel = r.file.path; drawFiles(); showFile(r.file); } };
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    box.appendChild(add(el("div", "card"), tbl));
    if (!state.sel) showHistory();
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
    line.setAttribute("points", pts); line.setAttribute("fill", "none"); line.setAttribute("stroke", getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()); line.setAttribute("stroke-width", "1.5");
    svg.appendChild(line);
    return svg;
  }
  function showHistory() {
    var p = $("panel"), tl = app().timeline; p.innerHTML = "";
    p.appendChild(el("h2", null, "Pick a file"));
    p.appendChild(el("div", "sub", "Its functions, tests, and the flows that run through it."));
    if (!tl || !tl.marks.length) return;
    p.appendChild(el("h4", null, "Changes that opened or closed the most gaps"));
    tl.marks.forEach(function (m) {
      var c = el("div", "commit");
      add(c, el("span", "mono", m.sha + " "), document.createTextNode(m.subject.slice(0, 70) + " "), m.opened ? el("span", "up", "+" + m.opened) : null, m.closed ? el("span", "down", " −" + m.closed) : null);
      c.title = m.date;
      c.onclick = function () { showCommit(m); };
      p.appendChild(c);
    });
  }
  function showCommit(m) {
    var p = $("panel"); p.innerHTML = "";
    var b = el("a", "small", "← back"); b.onclick = showHistory; p.appendChild(b);
    p.appendChild(el("h2", null, m.subject));
    p.appendChild(el("div", "sub", m.sha + " · " + m.date + " · opened " + m.opened + " gap" + (m.opened === 1 ? "" : "s") + ", closed " + m.closed));
    p.appendChild(el("pre", "card2", m.card));
  }
  function showFile(f) {
    var p = $("panel"); p.innerHTML = "";
    p.appendChild(el("h2", null, rel(f.path)));
    p.appendChild(el("div", "sub", (f.feature ? f.feature + " · " : "") + f.lines + " lines"));
    var st = el("div", "stats");
    [["functions", f.functions], ["untested", f.untested], ["coverage", f.coverage == null ? "—" : f.coverage + "%"], ["commits", f.commits], ["fix commits", f.fixes], ["no doc", f.undocumented]].forEach(function (s) {
      st.appendChild(add(el("div", "stat"), el("div", "v", String(s[1])), el("div", "k", s[0])));
    });
    p.appendChild(st);
    var hist = history(f);
    if (hist) { p.appendChild(el("h4", null, "Open gaps, last " + app().timeline.periods.length + " weeks")); p.appendChild(hist); }
    var through = [];
    app().flows.forEach(function (fl, i) { if (flowTouches(fl.root, f.path)) through.push(i); });
    if (through.length) {
      p.appendChild(el("h4", null, "Flows through this file"));
      through.slice(0, 12).forEach(function (i) { var l = el("div", "commit", titleOf(app().flows[i])); l.onclick = function () { openFlow(i); }; p.appendChild(l); });
    }
    p.appendChild(el("h4", null, "Functions"));
    f.fns.forEach(function (fn) {
      var d = el("div", "fn"), n = el("div", "n", fn.name + "()");
      n.appendChild(fn.tests ? el("span", "pill good", fn.tests + " test file" + (fn.tests === 1 ? "" : "s")) : fn.gaps.indexOf("no-tests") >= 0 ? el("span", "pill bad", "no tests") : el("span", "pill", "internal"));
      if (fn.callers) n.appendChild(el("span", "pill", fn.callers + " caller" + (fn.callers === 1 ? "" : "s")));
      if (fn.changes) n.appendChild(el("span", "pill", fn.changes + " change" + (fn.changes === 1 ? "" : "s")));
      d.appendChild(n);
      if (fn.summary) d.appendChild(el("div", "sum inferred", fn.summary));
      d.appendChild(el("div", "sum", "lines " + fn.start + "–" + fn.end));
      p.appendChild(d);
    });
  }

  // ---------------------------------------------------------------- search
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
  var hits = [], hitSel = 0;
  function entryLabelOf(key) { return key.replace(/^entry:[^:]*:/, "").replace(/ @ .*$/, ""); }
  function showHits() {
    var box = $("results"); box.innerHTML = "";
    if (!hits.length) { box.classList.toggle("on", !!$("q").value.trim()); if ($("q").value.trim()) box.appendChild(el("div", "hit", "Nothing matches.")); return; }
    hits.forEach(function (r, i) {
      var h = el("div", "hit" + (i === hitSel ? " sel" : ""));
      h.appendChild(el("span", "kind", r.k === "fn" ? "function" : r.k === "box" ? "step" : "entry"));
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
        state.sFor = ai + ":" + fi; state.sstack = []; state.hl = null; state.pick = null;
        if (npath && f.chart) {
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
        linkHash("go=" + encodeURIComponent(npath ? key + "#" + npath : key));
        setTimeout(function () { var x = document.querySelector("svg.chart .n.hl"); if (x) x.scrollIntoView({ block: "center" }); }, 30);
        return;
      }
    }
    for (var aj = 0; aj < D.apps.length; aj++) {
      var file = D.apps[aj].files.filter(function (x) { return x.path === r.path; })[0];
      if (!file) continue;
      state.app = aj; $("app").value = aj; state.sel = r.path;
      var dir = rel(r.path).split("/"); dir.pop(); state.folder = dir.join("/");
      setTab("files"); showFile(file);
      if (r.name) linkHash("fn=" + encodeURIComponent(r.path + "::" + r.name));
      return;
    }
  }
  $("q").oninput = function () { hits = find(this.value); hitSel = 0; showHits(); };
  $("q").onkeydown = function (e) {
    if (e.key === "Escape") { $("results").classList.remove("on"); this.blur(); }
    else if (e.key === "ArrowDown" && hits.length) { hitSel = Math.min(hits.length - 1, hitSel + 1); showHits(); e.preventDefault(); }
    else if (e.key === "ArrowUp" && hits.length) { hitSel = Math.max(0, hitSel - 1); showHits(); e.preventDefault(); }
    else if (e.key === "Enter" && hits[hitSel]) go(hits[hitSel]);
  };
  $("q").onblur = function () { setTimeout(function () { $("results").classList.remove("on"); }, 150); };
  $("q").onfocus = function () { if (hits.length) showHits(); };
  document.addEventListener("keydown", function (e) {
    var t = e.target && e.target.tagName;
    if (e.key === "/" && t !== "INPUT" && t !== "TEXTAREA") { e.preventDefault(); $("q").focus(); }
    if (e.key === "Escape") $("lightbox").classList.remove("on");
  });

  $("tab-overview").onclick = function () { setTab("overview"); };
  $("tab-flows").onclick = function () { setTab("flows"); };
  $("tab-reqs").onclick = function () { setTab("reqs"); };
  $("tab-questions").onclick = function () { setTab("questions"); };
  $("tab-files").onclick = function () { setTab("files"); };
  $("app").onchange = function () { state.app = Number(this.value); state.folder = ""; state.sel = null; state.flow = app().journey ? -1 : 0; state.filter = ""; $("ffilter").value = ""; state.allAtt = false; setTab(state.tab); };
  state.flow = app().journey ? -1 : 0;
  // served: the clarify step is a tab, and opens first while it has questions (cis import)
  if (SERVED) {
    $("tab-questions").hidden = false;
    loadQuestions(function () { if (linked) return; setTab(/questions/.test(location.hash) || (QS.list.length && /import/.test(location.hash)) ? "questions" : state.tab || "overview"); });
  }
  var linked = fromHash();
  if (!linked) setTab("overview");
  window.addEventListener("hashchange", function () { linked = fromHash() || linked; });
})();
</script>
</body>
</html>
`;
