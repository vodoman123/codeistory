/**
 * The app (#66): an inbox of what needs a person, and one page per requirement with its proof beside each
 * criterion. Served by `cis serve` (data from /api/app); the code map is one click away at /map.
 * Written without template literals or "${" so it can live inside String.raw.
 */
export const APP_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>codeistory</title>
<style>
:root{
  --deck:#f6f6f7;--bg:#fff;--bg-2:#fafafa;--bg-3:#f2f2f4;--line:#e6e6ea;--line-2:#efeff2;
  --text:#18181b;--text-2:#52525b;--text-3:#8b8b94;
  --accent:#5b5bd6;--accent-soft:#eeeefd;--accent-line:#d6d6fa;
  --green:#18794e;--green-soft:#e9f6ef;--green-line:#c6e8d4;
  --red:#cd2b31;--red-soft:#fdeeee;--red-line:#f6caca;
  --code:#f6f6f8;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI Variable","Segoe UI",system-ui,Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
}
@media (prefers-color-scheme: dark){:root{
  --deck:#0e0e10;--bg:#141417;--bg-2:#18181c;--bg-3:#1f1f24;--line:#2a2a31;--line-2:#222228;
  --text:#ededf0;--text-2:#a8a8b3;--text-3:#72727d;
  --accent:#8a8af2;--accent-soft:#23233d;--accent-line:#34345a;
  --green:#4cc38a;--green-soft:#14261d;--green-line:#1f3d2d;
  --red:#ff6369;--red-soft:#2e1517;--red-line:#4a2226;--code:#1b1b20;color-scheme:dark}}
*{box-sizing:border-box}
[hidden]{display:none!important}
.count:empty{display:none}
html,body{margin:0;height:100%}
body{background:var(--deck);color:var(--text);font:14px/1.5 var(--sans);-webkit-font-smoothing:antialiased;display:flex;flex-direction:column}
a{color:inherit;text-decoration:none}
button{font:inherit;color:inherit}
code,.mono{font-family:var(--mono);font-size:12px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.top{height:52px;display:flex;align-items:center;gap:18px;padding:0 20px;border-bottom:1px solid var(--line);background:var(--bg);flex:none}
.brand{display:flex;align-items:center;gap:8px;font-weight:650}
.logo{width:20px;height:20px;border-radius:6px;background:var(--text);position:relative}
.logo:after{content:"";position:absolute;left:5px;top:5px;width:10px;height:10px;border-radius:50%;border:2px solid var(--bg);border-right-color:transparent;transform:rotate(-45deg)}
.repo{color:var(--text-2);font-size:13px}
.nav{display:flex;gap:2px}
.nav a{font-size:13px;color:var(--text-2);padding:6px 10px;border-radius:6px;display:flex;gap:6px;align-items:center}
.nav a.on{color:var(--text);background:var(--bg-3);font-weight:550}
.count{font-size:11px;font-weight:650;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--accent);color:#fff;display:inline-flex;align-items:center;justify-content:center}
.count.red{background:var(--red)}
.spacer{flex:1}
.find{width:240px;height:30px;border:1px solid var(--line);border-radius:8px;padding:0 10px;background:var(--bg);font-size:13px}
main{flex:1;min-height:0;display:flex}
.state{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:550;padding:2px 8px 2px 7px;border-radius:999px;white-space:nowrap;line-height:18px}
.state:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.st-needs{color:var(--accent);background:var(--accent-soft)}
.st-progress{color:var(--text-2);background:var(--bg-3)}
.st-done{color:var(--green);background:var(--green-soft)}
.st-broken{color:var(--red);background:var(--red-soft)}
.btn{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);font-weight:550;font-size:13px;cursor:pointer;white-space:nowrap}
.btn:hover{border-color:var(--text-3)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.ghost{border-color:transparent;background:transparent;color:var(--text-2)}
.btn.sm{height:26px;padding:0 9px;font-size:12px}
.kbd{font-size:11px;border:1px solid currentColor;border-radius:4px;padding:0 4px;opacity:.6}
.muted{color:var(--text-3)}
.sec{font-size:11px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);margin:0 0 10px}
.scroll{overflow:auto;flex:1;min-width:0}
/* inbox */
.ib{display:grid;grid-template-columns:400px 1fr;flex:1;min-height:0}
.ib-list{border-right:1px solid var(--line);background:var(--bg);overflow:auto}
.ib-head{padding:18px 18px 8px;display:flex;align-items:baseline;gap:10px}
.ib-head h1{font-size:17px;margin:0}
.ib-group{font-size:11px;font-weight:650;color:var(--text-3);letter-spacing:.05em;text-transform:uppercase;padding:14px 18px 6px}
.ib-item{display:grid;grid-template-columns:22px 1fr;gap:10px;padding:11px 18px;border-left:2px solid transparent;cursor:pointer;width:100%;text-align:left;background:none;border-top:0;border-right:0;border-bottom:0}
.ib-item:hover{background:var(--bg-2)}
.ib-item.sel{background:var(--accent-soft);border-left-color:var(--accent)}
.ic{width:22px;height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}
.ic.broken{color:var(--red);background:var(--red-soft)}
.ic.needs{color:var(--accent);background:var(--accent-soft)}
.ib-t{font-size:13.5px;font-weight:550;line-height:1.35}
.ib-s{font-size:12px;color:var(--text-3);margin-top:3px}
.ib-done{margin:18px;padding:12px 14px;border-radius:10px;background:var(--bg-2);border:1px solid var(--line-2);font-size:12.5px;color:var(--text-3)}
.ib-detail{padding:28px 36px 40px;overflow:auto;background:var(--bg)}
.empty{padding:80px 40px;text-align:center;color:var(--text-3)}
.empty h2{color:var(--text);font-size:20px;margin:0 0 6px}
/* requirement page */
.rq{display:grid;grid-template-columns:minmax(0,1fr) 320px;flex:1;min-height:0}
.rq-main{padding:28px 36px 60px;overflow:auto;background:var(--bg)}
.rq-side{padding:28px 24px;background:var(--bg-2);border-left:1px solid var(--line);overflow:auto}
.crumbs{font-size:12.5px;color:var(--text-3);display:flex;gap:8px;align-items:center}
.crumbs a{color:var(--text-2)}
.title{display:flex;align-items:center;gap:12px;margin:10px 0 6px;flex-wrap:wrap}
.title h1{font-size:24px;letter-spacing:-.02em;margin:0;text-wrap:balance}
.outcome{font-size:15.5px;color:var(--text-2);line-height:1.6;margin:14px 0;max-width:680px}
.meta{display:flex;flex-wrap:wrap;gap:16px;font-size:12.5px;color:var(--text-3)}
.banner{display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:10px;border:1px solid var(--accent-line);background:var(--accent-soft);margin:20px 0;font-size:13.5px;flex-wrap:wrap}
.banner.red{border-color:var(--red-line);background:var(--red-soft)}
.banner .acts{margin-left:auto;display:flex;gap:8px}
.crit{display:grid;grid-template-columns:26px minmax(0,1fr) minmax(0,300px);gap:14px;padding:16px 0;border-top:1px solid var(--line-2)}
.crit:last-child{border-bottom:1px solid var(--line-2)}
.cs{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}
.cs.done{color:var(--green);background:var(--green-soft)}
.cs.broken{color:var(--red);background:var(--red-soft)}
.cs.progress,.cs.needs{color:var(--text-3);border:1.5px dashed var(--line)}
.ctext{font-size:14px;line-height:1.5}
.cid{font:650 11.5px var(--mono);color:var(--text-3);margin-right:6px}
.cwhy{font-size:12px;color:var(--text-3);margin-top:4px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:2px 8px;border-radius:6px;font-size:12px;border:1px solid var(--line);color:var(--text-2);max-width:100%}
.chip code{font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip.ok{color:var(--green);border-color:var(--green-line);background:var(--green-soft)}
.chip.bad{color:var(--red);border-color:var(--red-line);background:var(--red-soft)}
.chip.model{border-style:dashed}
.chip .tag{font-size:10px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--text-3)}
.proof{display:flex;flex-direction:column;gap:8px;min-width:0}
.shot{border-radius:8px;overflow:hidden;border:1px solid var(--line);display:block;position:relative;background:#000;cursor:zoom-in}
.shot img{display:block;width:100%}
.shot span{position:absolute;left:6px;bottom:6px;font-size:10.5px;color:#fff;background:rgba(0,0,0,.6);padding:1px 6px;border-radius:4px}
.resp{border:1px solid var(--line);border-radius:8px;background:var(--code);overflow:hidden;font:11.5px/1.5 var(--mono)}
.resp-h{display:flex;gap:8px;align-items:center;padding:5px 10px;border-bottom:1px solid var(--line);font-size:11px;color:var(--text-3);font-family:var(--sans)}
.http{font:650 11px var(--mono);padding:1px 6px;border-radius:4px;color:var(--green);background:var(--green-soft)}
.http.bad{color:var(--red);background:var(--red-soft)}
.resp pre{margin:0;padding:8px 10px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow:auto}
.side-card{margin-bottom:26px}
.node{display:flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font-size:12px;margin-bottom:6px}
.node img{width:56px;border-radius:4px}
.kv{display:flex;justify-content:space-between;font-size:12.5px;color:var(--text-2);padding:4px 0;gap:10px}
.kv b{color:var(--text);font-weight:550}
.edit{width:100%;border:1px solid var(--accent);border-radius:8px;padding:8px 10px;font:inherit;font-size:14px;background:var(--bg);color:var(--text);resize:vertical}
.row-acts{display:flex;gap:6px;margin-top:8px}
.node.bad{border-color:var(--red-line)}.node .d{width:7px;height:7px;border-radius:50%;background:var(--green);margin-left:auto;flex:none}.node.bad .d{background:var(--red)}.node .d.none{background:var(--line)}
.node .m{font:650 10px var(--mono);color:var(--text-3);min-width:40px}.node > div{flex:1;min-width:0}.node code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left}
.wire{margin-left:18px;border-left:1.5px solid var(--line);padding:4px 0 0 12px}
.tl{list-style:none;margin:0;padding:0}
.tl li{position:relative;padding:0 0 12px 18px;font-size:12.5px;color:var(--text-2);line-height:1.45}
.tl li:before{content:"";position:absolute;left:2px;top:6px;width:7px;height:7px;border-radius:50%;background:var(--line)}
.tl li:after{content:"";position:absolute;left:5px;top:15px;bottom:0;width:1px;background:var(--line)}
.tl li:last-child:after{display:none}
.tl li.agreed:before,.tl li.built:before{background:var(--green)}.tl li.changed:before,.tl li.answered:before{background:var(--accent)}.tl li.rejected:before,.tl li.sent:before{background:var(--red)}
.tl small{display:block;color:var(--text-3);font-size:11.5px}
.ans{display:grid;grid-template-columns:18px minmax(0,1fr);gap:10px;padding:10px 0;border-top:1px solid var(--line-2);font-size:13px}
.ans small{display:block;color:var(--text-3);font-size:12px}
/* requirements list */
.list{max-width:1100px;margin:0 auto;padding:28px 32px 60px;width:100%}
.list h1{font-size:22px;margin:0 0 4px}
.tabs{display:flex;gap:6px;margin:18px 0 12px;flex-wrap:wrap}
.tabs button{border:1px solid var(--line);background:var(--bg);border-radius:999px;padding:4px 12px;font-size:12.5px;cursor:pointer;color:var(--text-2)}
.tabs button.on{border-color:var(--text);color:var(--text);font-weight:550}
.rrow{display:grid;grid-template-columns:64px minmax(0,1fr) 160px 110px;gap:14px;align-items:center;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--bg);margin-bottom:8px;cursor:pointer}
.rrow:hover{border-color:var(--text-3)}
.rrow .why{font-size:12px;color:var(--text-3)}
.bar{height:6px;border-radius:3px;background:var(--bg-3);overflow:hidden;display:flex}
.bar i{display:block;height:100%;background:var(--green)}
.bar i.bad{background:var(--red)}
/* questions */
.q{border:1px solid var(--accent-line);border-radius:12px;overflow:hidden;margin-top:16px}
.q pre{margin:0;padding:10px 14px;font:12px/1.55 var(--mono);background:var(--code);overflow:auto;border-bottom:1px solid var(--line)}
.opts{display:flex;flex-direction:column;gap:8px;padding:14px}
.opt{text-align:left;border:1px solid var(--line);background:var(--bg);border-radius:9px;padding:10px 12px;font-size:14px;cursor:pointer;display:flex;justify-content:space-between;gap:10px}
.opt:hover{border-color:var(--accent);background:var(--accent-soft)}
.opt .kbd{align-self:flex-start;flex:none}
.opt small{display:block;color:var(--text-3);font-size:12px;margin-top:2px}
.note{margin:0 14px 14px;width:calc(100% - 28px);border:1px solid var(--line);border-radius:8px;padding:8px 10px;font:inherit;font-size:13px;background:var(--bg);color:var(--text)}
.lightbox{position:fixed;inset:0;background:rgba(0,0,0,.8);display:none;align-items:center;justify-content:center;z-index:9;cursor:zoom-out;padding:24px}
.lightbox.on{display:flex}
.lightbox img{max-width:100%;max-height:100%;border-radius:8px}
.lightbox.full{align-items:flex-start;overflow:auto}.lightbox.full img{max-height:none}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--text);color:var(--bg);padding:8px 14px;border-radius:8px;font-size:13px;display:none;z-index:10}
/* build this */
.bpanel{border:1px solid var(--accent-line);border-radius:12px;background:var(--bg);margin:18px 0;overflow:hidden}
.bpanel-h{display:flex;align-items:center;gap:10px;padding:11px 14px;background:var(--accent-soft);font-size:13.5px;flex-wrap:wrap}
.bpanel-h .acts{margin-left:auto;display:flex;gap:8px}
.bpanel-b{padding:12px 14px;font-size:13px}
.modes{display:flex;flex-direction:column;gap:8px;margin:8px 0 12px}
.modes label{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line);border-radius:9px;padding:9px 12px;cursor:pointer}
.modes small{display:block;color:var(--text-3)}
.steps{font:12px/1.7 var(--mono);color:var(--text-2);max-height:220px;overflow:auto}
.steps .t{color:var(--text-3);margin-right:8px}
.steps .say{color:var(--text);font-family:var(--sans);font-size:13px}
.live{display:inline-flex;align-items:center;gap:6px;color:var(--green);font-weight:550;font-size:12.5px}
.live:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--green);animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live:before{animation:none}}
/* accept a build */
.says{font-size:14px;line-height:2;margin:4px 0}.says del,.says ins{text-decoration:none;padding:2px 7px;border-radius:5px;margin-right:2px;box-decoration-break:clone;-webkit-box-decoration-break:clone}.says del{color:var(--red);background:var(--red-soft)}.says ins{color:var(--green);background:var(--green-soft)}
.wdiff{font-size:15.5px;line-height:1.6;margin:4px 0 12px}
.wdiff del{color:var(--red);background:var(--red-soft);padding:0 2px;border-radius:3px}
.wdiff .whole{background:none;color:inherit;padding:0;text-decoration:none}.wdiff del.whole{color:var(--text-2)}
.wdiff ins{color:var(--green);background:var(--green-soft);text-decoration:none;padding:0 2px;border-radius:3px}
.chg{margin-top:26px}
.chg-h{display:flex;gap:10px;align-items:baseline;margin-bottom:4px}
.tag2{font-size:11px;font-weight:650;color:var(--accent);background:var(--accent-soft);padding:1px 7px;border-radius:5px}
.ba{display:grid;grid-template-columns:1fr 1fr;gap:14px}.change .ba.one{grid-template-columns:minmax(0,680px)}.change .ba.wide{grid-template-columns:minmax(0,1fr)}
.ba-l{font-size:12px;color:var(--text-3);margin-bottom:6px}.ba-l b{color:var(--text)}
.folded{margin-top:26px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;font-size:13px;color:var(--text-2);background:var(--bg)}
@media (max-width:900px){.ba{grid-template-columns:1fr}}
.change h2.grp{font-size:18px;margin:40px 0 2px;padding-top:22px;border-top:1px solid var(--line)}
.change h2.bad{color:var(--red)}
.change .chg{margin-top:20px}.change .chg.rule{margin-top:14px}.change .chg.rule .link{font-size:12.5px;color:var(--text-3)}.chips[hidden]{display:none}
.code{margin-top:14px}.codefile{margin:12px 0 18px}.codehead{margin-bottom:6px;overflow-wrap:anywhere}.codelines{border-collapse:collapse;width:100%;margin:0 0 8px;border:1px solid var(--line);font:12px/1.6 ui-monospace,Menlo,monospace}.codelines td{padding:0 8px;vertical-align:top}.codelines .ln{color:var(--text-3);text-align:right;width:1%;user-select:none}.codelines .op{width:1%;padding:0;user-select:none}.codelines .src{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--text)}.codelines .came{background:color-mix(in srgb,var(--green) 11%,transparent)}.codelines .went{background:color-mix(in srgb,var(--red) 10%,transparent)}.tdiff{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;line-height:1.6;margin:6px 0}.tdiff del,.tdiff ins{display:block;text-decoration:none;background:none}.tdiff del{color:var(--red)}.tdiff ins{color:var(--green)}
.inwords{margin:12px 0;padding:14px 18px;border:1px solid var(--line);border-radius:10px;line-height:1.55}.inwords p{margin:8px 0}.inwords ul{margin:8px 0;padding-left:20px}.inwords .warn{color:var(--red)}.inwords label{display:block;margin:2px 0 8px;font-weight:600}.inwords .note{display:block;margin:0;width:100%;resize:vertical}.inwords .send{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin-top:10px}.inwords .send .cwhy{flex:1 1 280px}.inwords summary{cursor:pointer}
.settle{margin:18px 0 6px;padding:14px 18px;border:1px solid var(--line);border-radius:10px}.settle ol{margin:8px 0;padding-left:20px;line-height:1.7}.settle .link{text-align:left}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px;margin-top:16px}.tile{display:flex;flex-direction:column;gap:3px;text-align:left;padding:0 0 10px;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:none;font:inherit;font-size:13px;color:inherit;cursor:pointer}.tile[aria-expanded=true]{outline:2px solid var(--accent)}.tile.done{opacity:.65}.tile b,.tile .cwhy{padding:0 10px}.tpic{display:block;aspect-ratio:1/.62;overflow:hidden;border-bottom:1px solid var(--line);margin-bottom:6px}.tpic img{width:100%;height:100%;object-fit:cover;object-position:top;display:block}
.short{list-style:none;margin:16px 0 0;padding:0;font-size:14px}.short li{padding:4px 0}
.link{background:none;border:0;padding:0;font:inherit;font-weight:600;color:var(--accent);cursor:pointer;text-align:left}
.change h3.part{font-size:15px;margin:28px 0 2px}.change h3.part .muted{font-weight:400;font-size:13px}.tried{margin:6px 0;padding-left:18px;line-height:1.6}.tried .bad{color:var(--red)}.tech{margin-top:40px;padding-top:22px;border-top:1px solid var(--line)}.tech summary{cursor:pointer;font-size:14px}.tech summary b{font-size:18px}.tech h3{font-size:15px;margin:26px 0 2px}
.crop{display:block;position:relative;overflow:hidden;width:100%;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--bg);cursor:zoom-in}
.crop img{display:block;width:100%}
.ep{font-family:ui-monospace,Menlo,monospace;font-size:14px}
.apid{list-style:none;margin:8px 0;padding:0}
.apid li{padding:3px 0}
.apid li>span{font-weight:500}
.apid li.gone>span{color:var(--red)}
.apid li.new>span{color:var(--green)}
.uses .bad{color:var(--red);font-weight:500}
.around{position:absolute;outline:2px solid var(--red);outline-offset:5px;border-radius:3px;pointer-events:none}
.change .ba-l{margin:10px 0 4px}
.answer{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
.answer.more .note{flex-basis:100%}
.askhead,.askdone{flex-basis:100%;font-size:13px}.askdone{display:flex;gap:8px;align-items:baseline;cursor:pointer}
.answer .note{flex:1;min-width:220px;margin:0;width:auto}
.said{font-weight:600;font-size:13.5px}.said.ok{color:var(--green)}.said.no{color:var(--red)}
.saidwas{margin-top:10px;font-size:13.5px;color:var(--text-2)}
.shoterr{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;max-height:180px;overflow:auto;margin:0;flex-basis:100%}
@media (min-width:600px) and (max-width:900px){.change .ba{grid-template-columns:1fr 1fr}}
#nav-change{white-space:nowrap}
/* new project and the build track */
.np{max-width:1180px;margin:0 auto;padding:28px 32px 120px;width:100%}
.stepper{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--text-3);margin-bottom:22px}
.stepper .n{width:22px;height:22px;border-radius:50%;border:1px solid var(--line);display:inline-flex;align-items:center;justify-content:center;font-size:11.5px;font-weight:650;margin-right:6px}
.stepper .on{color:var(--text);font-weight:550}.stepper .on .n{background:var(--accent);border-color:var(--accent);color:#fff}
.stepper .dn .n{background:var(--green-soft);border-color:var(--green-line);color:var(--green)}
.stepper .ln{width:36px;height:1px;background:var(--line)}
.big{width:100%;min-height:200px;border:1px solid var(--accent);box-shadow:0 0 0 3px var(--accent-soft);border-radius:12px;padding:16px 18px;font:15.5px/1.7 var(--sans);background:var(--bg);color:var(--text);resize:vertical}
.cmd{display:flex;align-items:center;gap:10px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--bg);margin-top:12px;flex-wrap:wrap}
.cmd code{font-size:13px;flex:1;min-width:0}
.np-grid{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:28px;align-items:start}
.journey{margin-bottom:22px}.journey .walk{margin:-2px 0 10px;font-size:13px}
.journey h3{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);margin:0 0 8px}
.jreqs{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.jcard{border:1px solid var(--line);border-radius:12px;padding:12px 14px;background:var(--bg)}
.jcard h4{margin:2px 0 2px;font-size:14.5px}
.jcard .out{font-size:12.5px;color:var(--text-3);margin:0 0 8px}
.jcard ul{list-style:none;margin:0;padding:0}
.jcard li{font-size:12.5px;color:var(--text-2);padding:5px 0;border-top:1px solid var(--line-2)}
.jcard li.added{color:var(--accent)}
.mq{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin-bottom:10px;background:var(--bg)}
.mq .qq{font-size:13.5px;font-weight:550;margin-bottom:8px}
.mq .ch{display:flex;flex-wrap:wrap;gap:6px}
.mq .ch button{font-size:12px;border:1px solid var(--line);border-radius:7px;padding:4px 9px;background:var(--bg);color:var(--text-2);cursor:pointer;text-align:left}
.mq .ch button.on{border-color:var(--accent);background:var(--accent-soft);color:var(--accent);font-weight:550}
.mq.done{background:var(--bg-2)}
.foot{position:sticky;bottom:0;background:var(--bg-2);border-top:1px solid var(--line);padding:14px 32px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.strip{display:flex;gap:14px;overflow-x:auto;padding:12px 0 10px;scroll-snap-type:x proximity}.jstep{flex:0 0 260px;scroll-snap-align:start;min-width:0}.strip.phone .jstep{flex-basis:170px}.jstep.two{flex-basis:380px}.strip.phone .jstep.two{flex-basis:300px}.jstep .jt{font-size:13px;line-height:1.4;margin-bottom:8px;min-height:2.8em}.jstep .jt b{color:var(--text-3);font-weight:600;margin-right:4px}.jpic{display:block;width:100%;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--bg);cursor:zoom-in;overflow:hidden;height:180px}.strip.phone .jpic{height:300px}.jpic img{display:block;width:100%}.jwords{margin-top:6px;font-size:12.5px;line-height:1.6}.jwords del{color:var(--red)}.jwords ins{color:var(--green);text-decoration:none}.jstep.stops>.jpic,.jstep.stops .jpair>div:last-child .jpic{border:2px solid var(--red)}.jstep.stops .jt{color:var(--red)}.jnone{display:flex;align-items:center;justify-content:center;height:180px;border:1px dashed var(--line);border-radius:8px;color:var(--text-3);font-size:12.5px;text-align:center;padding:12px}.strip.phone .jnone{height:300px}.strip.wide{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:20px 14px}.strip.wide:has(.two){grid-template-columns:repeat(auto-fill,minmax(min(480px,100%),1fr))}.strip.wide .jpic,.strip.wide .jnone{height:210px}.jpic{display:flex;align-items:flex-start}.jpic img{max-width:none;flex:none}@media(max-width:600px){.strip.wide .jpair{grid-template-columns:1fr}}.saved summary{cursor:pointer}.jpair{display:grid;grid-template-columns:1fr 1fr;gap:8px}.jrow{border:1px solid var(--line);border-radius:12px;background:var(--bg);padding:20px 22px 22px;margin:18px 0}.jrow h2{margin:0;font-size:18px}.jrow h2 .tag2{margin-left:8px;vertical-align:2px}.stopnote{margin:8px 0 0}.stopnote b{color:var(--red)}
.track{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.tcard{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--bg);display:flex;flex-direction:column;gap:6px;cursor:pointer}
.tcard.next{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.tcard img{width:100%;max-height:230px;object-fit:cover;object-position:top;border-radius:6px;border:1px solid var(--line)}
.tcard .ghost{border:1.5px dashed var(--line);border-radius:6px;height:70px;display:flex;align-items:center;justify-content:center;font-size:11.5px;color:var(--text-3);text-align:center;padding:0 8px}
.meter{display:flex;align-items:center;gap:14px;border:1px solid var(--line);border-radius:12px;padding:16px 18px;background:var(--bg-2);margin-top:22px}
.meter .bar{flex:1;height:10px;border-radius:5px}
.ready{display:grid;grid-template-columns:170px minmax(0,1fr);gap:28px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:20px 24px;margin-top:26px;background:var(--bg-2)}
.ring{width:140px;height:140px;position:relative;margin:0 auto}
.ring svg{width:140px;height:140px;transform:rotate(-90deg)}
.ring .lbl{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.ring .lbl b{font-size:28px;font-weight:650;letter-spacing:-.02em}.ring .lbl span{font-size:12px;color:var(--text-3)}
.rcheck{display:grid;grid-template-columns:20px minmax(0,1fr);gap:10px;padding:8px 0;font-size:13px;color:var(--text-2);border-top:1px solid var(--line-2)}
.rcheck:first-of-type{border-top:0}.rcheck b{color:var(--text);font-weight:550;display:block}
.rcheck .ok{color:var(--green)}.rcheck .no{color:var(--text-3)}
@media (max-width:700px){.ready{grid-template-columns:1fr}}
/* import (#72) */
.found{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;margin:18px 0 26px}
.fitem{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.fitem .ft{font-size:13.5px;font-weight:600}.fitem .fs{font-size:12.5px;color:var(--text-3);margin-top:2px;line-height:1.45}
.fitem .fh{font-size:12px;color:var(--accent);margin-top:4px}
.fitem .y{color:var(--green)}.fitem .n{color:var(--text-3)}
.headline{display:flex;align-items:baseline;gap:12px;margin:6px 0 14px;flex-wrap:wrap}.headline b{font-size:30px;letter-spacing:-.02em}
.drow{display:grid;grid-template-columns:64px minmax(0,1fr) 140px 104px;gap:12px;align-items:center;padding:9px 0;border-top:1px solid var(--line-2);font-size:13px}
.drow .n{font-size:12px;color:var(--text-3);text-align:right}
.iq{display:grid;grid-template-columns:300px minmax(0,1fr);flex:1;min-height:0}
.iq-rail{padding:20px 14px;border-right:1px solid var(--line);background:var(--bg-2);overflow:auto}
.ri{display:grid;grid-template-columns:18px minmax(0,1fr);gap:8px;padding:8px 10px;border-radius:8px;font-size:12.5px;line-height:1.4;color:var(--text-2);cursor:pointer;width:100%;text-align:left;background:none;border:0}
.ri:hover{background:var(--bg-3)}.ri.on{background:var(--accent-soft);color:var(--text);font-weight:550}
.ri .k{font-size:10.5px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--text-3);display:block}
.iq-main{padding:26px 36px 40px;overflow:auto;background:var(--bg)}
.todo{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:10px;padding:10px 0;border-top:1px solid var(--line-2);font-size:13px;line-height:1.45}
.todo small{display:block;color:var(--text-3);font-size:12px}.todo .tag2{align-self:start;white-space:nowrap}
.res{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:28px;align-items:start}
@media (max-width:900px){.iq{grid-template-columns:1fr}.iq-rail{border-right:0;border-bottom:1px solid var(--line);max-height:200px}.res{grid-template-columns:1fr}.drow{grid-template-columns:56px minmax(0,1fr) 60px}.drow .bar{display:none}}
@media (max-width:900px){.np-grid{grid-template-columns:1fr}}
@media (max-width:900px){
  .ib{grid-template-columns:1fr}.ib-detail{display:none}
  .ib-inline{margin:0 12px 10px;border:1px solid var(--line);border-radius:14px;padding:14px;background:var(--bg-2)}
  .ib-inline h2{display:none}.ib-inline .crumbs{display:none}
  .ib-inline .row-acts,.ib-inline .opts{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .ib-inline .btn,.ib-inline .opt{height:auto;min-height:44px;justify-content:center;font-size:14px}
  .ib-inline .crit{grid-template-columns:1fr;padding:10px 0}.ib-inline .crit .cs{display:none}.ib-inline .crit .proof{grid-column:1}
  .ib-inline .proof > *:nth-child(n+2){display:none}
  .ib-item{padding:14px 18px}
  .ib-inline > .muted{display:none}.ib-inline .opts{grid-template-columns:1fr}.ib-inline .opt{justify-content:flex-start;text-align:left}.ib-inline .kbd{display:none}
  .ib-inline .q pre{max-height:120px}
  .repo,.nav a[href="/map"]{display:none}.top{gap:10px;padding:0 12px}.nav{overflow-x:auto;scrollbar-width:none}
  .rq{grid-template-columns:1fr}.rq-side{border-left:0;border-top:1px solid var(--line)}
  .crit{grid-template-columns:26px minmax(0,1fr)}.crit .proof{grid-column:2}
  .find{display:none}.rrow{grid-template-columns:56px minmax(0,1fr) 90px}.rrow .bar{display:none}
}
</style>
</head>
<body>
<header class="top">
  <a class="brand" href="#inbox"><span class="logo"></span>codeistory</a>
  <span class="repo" id="repo"></span>
  <nav class="nav">
    <a id="nav-inbox" href="#inbox">Inbox <span class="count" id="ncount"></span></a>
    <a id="nav-change" href="#change" hidden>This change <span class="count" id="ccount"></span></a>
    <a id="nav-reqs" href="#reqs">Requirements</a>
    <a id="nav-build" href="#build" hidden>Build</a>
    <a id="nav-new" href="#new" hidden>New project</a>
    <a id="nav-journeys" href="#journeys" hidden>Journeys <span class="count" id="jcount"></span></a>
    <a id="nav-import" href="#import" hidden>Import</a>
    <a href="/map">Code map</a>
  </nav>
  <span class="spacer"></span>
  <input class="find" id="find" type="search" placeholder="Search requirements: titles, criteria" aria-label="Find a requirement" autocomplete="off">
</header>
<main id="main"><div class="empty" style="flex:1">Reading the requirements…</div></main>
<div class="lightbox" id="lightbox"><img alt="" id="lbimg"></div>
<div class="toast" id="toast"></div>
<script>
(function () {
  var openInline = false, D = null, sel = 0, filter = "all", findText = "", editing = null;
  var WORDS = { needs: "Needs you", progress: "In progress", done: "Done", broken: "Broken" };
  var MARK = { done: "✓", broken: "✗", progress: "", needs: "" };
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function provedText(r) { return !r.proved && r.of && !r.checked ? "not checked yet: no test results" : r.proved + " of " + r.of + " proved"; }
  // where someone is asked to agree: a passing test says it works as written, not that it's what they want
  function testedText(r) { return !r.proved ? provedText(r) : r.proved === r.of ? (r.of === 1 ? "its rule passes" : "all " + r.of + " rules pass") + " a test" : r.proved + " of " + r.of + " rules pass a test"; }
  /** The same, naming the rules that don't when they're few: a count alone leaves someone looking for them. */
  function testedSays(r, ids) {
    var t = testedText(r), not = r.criteria.filter(function (c) { return c.state !== "done"; }).map(function (c) { return c.id; });
    if (!r.proved || r.proved === r.of || not.length !== r.of - r.proved || not.length > 4) return t;
    var moved = not.filter(function (id) { return ids.indexOf(id) >= 0; }), yet = not.filter(function (id) { return ids.indexOf(id) < 0; });
    return t + (moved.length ? "; " + moved.join(", ") + (moved.length === 1 ? ": its test was changed here" : ": their tests were changed here") : "") + (yet.length ? "; not proved yet: " + yet.join(", ") : "");
  }
  function add(p) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) p.appendChild(arguments[i]); return p; }
  function state(s, why) { var e = el("span", "state st-" + s, s === "progress" && /^not built yet/.test(why || "") ? "Not built" : WORDS[s]); if (why) e.title = why; return e; }
  function toast(t) { var x = $("toast"); x.textContent = t; x.style.display = "block"; clearTimeout(toast.t); toast.t = setTimeout(function () { x.style.display = "none"; }, 2600); }
  var saving = 0; // answers on their way: closing the page now could lose them
  window.addEventListener("beforeunload", function (e) { if (saving) { e.preventDefault(); e.returnValue = ""; } });
  function api(path, body) {
    saving++;
    var text = JSON.stringify(body);
    // an answer on its way arrives even when the page is closed or loaded again
    return fetch(path, { method: "POST", keepalive: text.length < 6000, headers: { "content-type": "application/json", "x-cis": "1" }, body: text }).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; });
    }).then(function (j) { saving--; return j; }, function (e) { saving--; throw e; });
  }
  function load(then) {
    return fetch("/api/app").then(function (r) { return r.json(); }).then(function (d) { D = d; $("repo").textContent = d.repo; var n = d.inbox.length; $("ncount").textContent = n ? String(n) : ""; $("ncount").className = "count" + (d.inbox.some(function (i) { return i.group === "broken"; }) ? " red" : ""); if (then) then(); });
  }
  function act(p, done) { p.then(function () { toast(done); load(route); }, function (e) { toast("Not saved: " + e.message); }); }
  function reqById(id) { return D.reqs.filter(function (r) { return r.id === id; })[0]; }
  function zoom(src, full) { $("lbimg").src = src; $("lightbox").className = "lightbox on" + (full ? " full" : ""); }
  $("lightbox").onclick = function () { this.classList.remove("on"); };

  // ---------------------------------------------------------------- proof
  function proofOf(c) {
    var box = el("div", "proof");
    c.proof.forEach(function (p) {
      if (p.kind === "screen") {
        var a = el("a", "shot"); var img = el("img"); img.src = "/shots/" + encodeURIComponent(p.image); img.alt = p.title || p.url; img.loading = "lazy";
        add(a, img, el("span", null, p.url.replace(/^https?:\/\/[^/]+/, "") || "/")); a.onclick = function () { zoom(img.src); }; box.appendChild(a);
      } else if (p.kind === "response") {
        var r = el("div", "resp"), h = el("div", "resp-h");
        add(h, el("span", "http" + (p.ok ? "" : " bad"), p.status == null ? "—" : String(p.status)), el("span", "mono", p.url.replace(/^https?:\/\/[^/]+/, "")));
        r.appendChild(h); if (p.body) r.appendChild(el("pre", null, p.body.slice(0, 600))); box.appendChild(r);
      }
    });
    return box.childNodes.length ? box : null;
  }
  function chipsOf(c) {
    var w = el("div", "chips");
    c.proof.forEach(function (p) {
      if (p.kind === "test") { var t = el("span", "chip " + (p.ok === true ? "ok" : p.ok === false ? "bad" : "")); add(t, el("span", null, p.ok === true ? "✓" : p.ok === false ? "✗" : "·"), el("code", null, p.name)); if (p.note && p.ok == null) t.title = p.note; w.appendChild(t); }
      else if (p.kind === "model") { var m = el("span", "chip model"); add(m, el("span", "tag", "Model's reading"), el("span", null, p.text.length > 120 ? p.text.slice(0, 118) + "…" : p.text)); m.title = p.text + (p.at ? " (" + p.at + ")" : ""); w.appendChild(m); }
      else if (p.kind === "metric" || p.kind === "alert") w.appendChild(el("span", "chip " + (p.ok === true ? "ok" : p.ok === false ? "bad" : ""), p.text));
    });
    return w.childNodes.length ? w : null;
  }

  // ---------------------------------------------------------------- inbox
  function inbox() {
    var m = $("main"); m.innerHTML = "";
    var wrap = el("div", "ib"), list = el("div", "ib-list"), det = el("div", "ib-detail");
    add(wrap, list, det); m.appendChild(wrap);
    var head = el("div", "ib-head"); add(head, el("h1", null, "Inbox"), el("span", "muted", D.inbox.length ? D.inbox.length + " to decide" : "")); list.appendChild(head);
    // broken first; then decisions; then questions only the owner can answer
    var groups = [["broken", "Broken", function (i) { return i.group === "broken"; }], ["needs", "Needs you", function (i) { return i.group === "needs" && i.kind !== "question"; }], ["questions", "Questions", function (i) { return i.kind === "question"; }]];
    var flat = [], narrow = window.matchMedia && matchMedia("(max-width:900px)").matches;
    groups.forEach(function (g) {
      var items = D.inbox.filter(g[2]);
      if (!items.length) return;
      list.appendChild(el("div", "ib-group", g[1]));
      items.forEach(function (it) {
        var idx = flat.length; flat.push(it);
        var b = el("button", "ib-item" + (idx === sel ? " sel" : ""));
        var ic = el("span", "ic " + it.group, it.kind === "question" ? "?" : it.kind === "alarm" ? "!" : it.group === "broken" ? "✗" : "✓");
        var tx = el("div"); add(tx, el("div", "ib-t", it.title), el("div", "ib-s", it.sub));
        add(b, ic, tx);
        b.onclick = function () { if (narrow && sel === idx && openInline) { openInline = false; } else { sel = idx; openInline = true; } inbox(); };
        list.appendChild(b);
        // on a phone the item opens in place, with one piece of proof and thumb-sized buttons
        if (narrow && idx === sel && openInline) { var inl = el("div", "ib-inline"); list.appendChild(inl); detail(inl, it, null); }
      });
    });
    var c = D.counts;
    list.appendChild(el("div", "ib-done", c.done + " Done · " + c.progress + " in progress · " + D.flows.covered + " of " + D.flows.total + " flows covered by a requirement"));
    if (!flat.length) { det.appendChild(add(el("div", "empty"), el("h2", null, "Nothing needs you."), el("div", null, "New items appear when something breaks or only you can decide."))); return; }
    if (sel >= flat.length) sel = 0;
    if (!narrow) detail(det, flat[sel], flat);
  }
  function detail(det, it, flat) {
    var r = it.req ? reqById(it.req) : null;
    var cr = el("div", "crumbs"); cr.appendChild(state(it.group === "broken" ? "broken" : "needs"));
    if (r) { var a = el("a", null, r.id + " " + r.title); a.href = "#r/" + r.id; cr.appendChild(a); if (it.criterion) cr.appendChild(el("span", null, "› " + it.criterion)); }
    det.appendChild(cr);
    det.appendChild(add(el("h2", null, it.title)));
    det.lastChild.style.cssText = "font-size:21px;line-height:1.3;margin:10px 0 6px;letter-spacing:-.015em";
    det.appendChild(el("div", "muted", it.sub));
    if (it.kind === "question") return question(det, it);
    if (it.kind === "change") { var see = el("a", "btn primary", "Look at the change"); see.href = "#change"; det.appendChild(add(el("div", "row-acts"), see)).style.marginTop = "18px"; return; }
    if (r && it.criterion) {
      var c = r.criteria.filter(function (x) { return x.id === it.criterion; })[0];
      if (c) det.appendChild(critRow(r, c, false));
      var acts = el("div", "row-acts"); acts.style.marginTop = "18px";
      var open = el("a", "btn primary", "Open " + r.id); open.href = "#r/" + r.id;
      var ch = el("button", "btn", "Change the criterion instead"); ch.onclick = function () { editing = r.id + "/" + it.criterion; location.hash = "#r/" + r.id; };
      add(acts, open, ch); det.appendChild(acts);
      return;
    }
    if (r) {
      if (r.outcome) det.appendChild(add(el("p", "outcome", r.outcome)));
      r.criteria.forEach(function (c) { det.appendChild(critRow(r, c, false)); });
      var bar = el("div", "row-acts"); bar.style.marginTop = "18px";
      if (it.kind === "accept") {
        var rv = el("a", "btn primary", "Review the change"); rv.href = "#accept/" + r.id; bar.appendChild(rv);
      } else if (it.kind === "draft") {
        var yes = el("button", "btn primary"); add(yes, el("span", null, "Confirm"), el("span", "kbd", "Y"));
        yes.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "confirmed" }), r.id + " confirmed"); };
        var no = el("button", "btn", "Not intended"); no.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "rejected" }), r.id + " marked not intended"); };
        var ed = el("a", "btn ghost", "Change it"); ed.href = "#r/" + r.id;
        add(bar, yes, no, ed);
      } else { var o = el("a", "btn primary", "Open " + r.id); o.href = "#r/" + r.id; bar.appendChild(o); }
      det.appendChild(bar);
    }
  }
  function question(det, it) {
    var q = it.ask; if (!q) return;
    (function () {
      var box = el("div", "q");
      if (q.code) box.appendChild(el("pre", null, q.code));
      var opts = el("div", "opts"), note = el("input", "note"); note.placeholder = "Anything to add? It goes into the criterion (optional)"; note.id = "qnote";
      q.choices.forEach(function (c, i) {
        var b = el("button", "opt"), l = el("span"); l.appendChild(document.createTextNode(c.label));
        if (c.criterion) l.appendChild(el("small", null, (c.effect === "fix" ? "Becomes a fix: " : "Becomes a criterion: ") + c.criterion));
        add(b, l, el("span", "kbd", String(i + 1)));
        b.onclick = function () { act(api("/api/questions/" + it.question, { choice: c.id, note: note.value || undefined }), c.effect === "later" ? "Asked again later" : "Answered: " + c.label); };
        opts.appendChild(b);
      });
      add(box, opts, note); det.appendChild(box);
      det.appendChild(el("div", "muted", q.at.join(", "))).style.cssText = "font-size:12px;margin-top:10px";
    })();
  }

  // ---------------------------------------------------------------- one requirement
  function critRow(r, c, editable) {
    var row = el("div", "crit");
    row.appendChild(el("div", "cs " + c.state, MARK[c.state]));
    var mid = el("div");
    var key = r.id + "/" + c.id;
    if (editable && editing === key) {
      var ta = el("textarea", "edit"); ta.value = c.text; ta.rows = 2; ta.id = "edit-" + c.id;
      var acts = el("div", "row-acts"), save = el("button", "btn primary sm", "Save"), cancel = el("button", "btn ghost sm", "Cancel"), del = el("button", "btn ghost sm", "Remove");
      save.onclick = function () { editing = null; act(api("/api/reqs/" + r.id + "/criterion", { id: c.id, text: ta.value }), c.id + " changed: the code must follow"); };
      cancel.onclick = function () { editing = null; route(); };
      del.onclick = function () { editing = null; act(api("/api/reqs/" + r.id + "/criterion", { id: c.id, remove: true }), c.id + " removed"); };
      add(acts, save, cancel, del); add(mid, ta, acts);
      setTimeout(function () { ta.focus(); }, 0);
    } else {
      var t = el("div", "ctext"); add(t, el("span", "cid", c.id), document.createTextNode(c.text));
      if (editable) { t.style.cursor = "text"; t.title = "Click to change"; t.onclick = function () { editing = key; route(); }; }
      add(mid, t, el("div", "cwhy", c.why), chipsOf(c));
    }
    add(row, mid, proofOf(c) || el("div"));
    return row;
  }
  function page(id) {
    var r = reqById(id), m = $("main"); m.innerHTML = "";
    if (!r) { m.appendChild(add(el("div", "empty"), el("h2", null, "No requirement " + id))); return; }
    var wrap = el("div", "rq"), main = el("div", "rq-main"), side = el("div", "rq-side");
    add(wrap, main, side); m.appendChild(wrap);
    var cr = el("div", "crumbs"), back = el("a", null, "Requirements"); back.href = "#reqs"; add(cr, back, el("span", null, "› " + r.id)); main.appendChild(cr);
    /** A title or outcome that's edited where it stands. */
    function words(what, node, rows) {
      var key = r.id + "/" + what;
      if (editing !== key) { node.style.cursor = "text"; node.title = "Click to change"; node.onclick = function () { editing = key; route(); }; return node; }
      var box = el("div"), ta = el("textarea", "edit"), save = el("button", "btn primary sm", "Save"), no = el("button", "btn ghost sm", "Cancel"); ta.value = r[what] || ""; ta.rows = rows; ta.setAttribute("aria-label", what === "title" ? "Title" : "Outcome");
      save.onclick = function () { var v = ta.value.trim(); if (!v && what === "title") { ta.focus(); return; } editing = null; var b = {}; b[what] = v; act(api("/api/reqs/" + r.id, b), (what === "title" ? "Title" : "Outcome") + " changed"); };
      no.onclick = function () { editing = null; route(); };
      setTimeout(function () { ta.focus(); }, 0); box.style.width = "100%";
      return add(box, ta, add(el("div", "row-acts"), save, no));
    }
    var t = el("div", "title"); add(t, words("title", el("h1", null, r.title), 1), state(r.state, r.why)); main.appendChild(t);
    var buildable = r.state !== "done" && r.status !== "inferred" && r.status !== "rejected" && r.of > 0;
    var mine = BUILD && BUILD.build && BUILD.build.req === r.id;
    if (buildable && !mine) {
      var bt = el("button", "btn primary sm", "Build this"); bt.style.marginLeft = "auto";
      if (r.asks.length) { bt.disabled = true; bt.style.opacity = ".5"; bt.title = "Answer the open questions first"; }
      bt.onclick = function () { bt.remove(); t.parentNode.insertBefore(buildPanel(r), t.nextSibling); }; t.appendChild(bt);
    }
    main.appendChild(words("outcome", el("p", "outcome" + (r.outcome ? "" : " muted"), r.outcome || "Say who can do what now, and why it matters"), 3));
    if (mine) main.appendChild(buildPanel(r));
    var meta = el("div", "meta"); meta.appendChild(el("span", null, r.why));
    if (r.ticket) { var tk = el("a", null, r.ticket.source); if (r.ticket.url) { tk.href = r.ticket.url; tk.target = "_blank"; tk.rel = "noopener"; } meta.appendChild(tk); }
    meta.appendChild(el("code", null, r.file));
    main.appendChild(meta);
    if (r.state === "needs" && r.status === "changed") {
      var cb = el("div", "banner"); cb.appendChild(el("span", null, "A change is built and every criterion is proved."));
      var rvb = el("a", "btn primary sm", "Review the change"); rvb.href = "#accept/" + r.id; add(cb, add(el("span", "acts"), rvb)); main.appendChild(cb);
    } else if (r.state === "needs" && r.of) {
      var b = el("div", "banner"); b.appendChild(el("span", null, r.why));
      var acts = el("span", "acts"), yes = el("button", "btn primary sm", "Confirm"), no = el("button", "btn sm", "Not intended");
      yes.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "confirmed" }), r.id + " confirmed"); };
      no.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "rejected" }), r.id + " marked not intended"); };
      add(acts, yes, no); b.appendChild(acts); main.appendChild(b);
    }
    if (r.editedTests.length && !r.unagreed.length) {
      var eb = el("div", "banner"); eb.appendChild(el("span", null, "A test was edited and the words it proves weren't. " + r.editedTests.join(". ") + "."));
      var ea = el("button", "btn sm", "Agree to the new test"); ea.onclick = function () { act(api("/api/reqs/" + r.id + "/status", { status: "confirmed" }), r.id + " agreed with its tests as they are now"); };
      eb.appendChild(add(el("span", "acts"), ea)); main.appendChild(eb);
    }
    if (r.asks.length) {
      // the agent builds what was decided (#74): answer here, without leaving the page
      var qb = el("div", "banner"); qb.appendChild(el("span", null, (buildable ? "Build this waits on " : "") + r.asks.length + " open question" + (r.asks.length === 1 ? "" : "s") + (buildable ? ": the agent builds what was decided, not what it guesses." : " about it.")));
      main.appendChild(qb);
      r.asks.forEach(function (a) {
        var it = D.inbox.filter(function (i) { return i.question === a.id; })[0]; if (!it) return;
        var box = el("div"); box.appendChild(el("div", null, a.title)).style.cssText = "font-weight:550;margin-top:14px";
        question(box, it); main.appendChild(box);
      });
    }
    if (r.rechecking) { var rb = el("div", "banner"); rb.appendChild(el("span", null, "Its code changed since it was agreed. Run the tests (cis reqs verify --junit …) to re-prove the criteria; only a criterion that then fails is Broken.")); main.appendChild(rb); }
    var head = el("div", "sec", "Acceptance criteria · " + r.proved + " of " + r.of + " proved"); head.style.marginTop = "26px"; main.appendChild(head);
    r.criteria.forEach(function (c) { main.appendChild(critRow(r, c, true)); });
    var addBtn = el("button", "btn ghost sm", "+ Add a criterion"); addBtn.style.marginTop = "12px";
    addBtn.onclick = function () {
      var ta = el("textarea", "edit"); ta.rows = 2; ta.placeholder = "One thing it must do, that someone could check";
      var s = el("button", "btn primary sm", "Add"); s.onclick = function () { if (ta.value.trim()) act(api("/api/reqs/" + r.id + "/criterion", { text: ta.value }), "Criterion added"); };
      addBtn.replaceWith(add(el("div"), ta, add(el("div", "row-acts"), s))); ta.focus();
    };
    main.appendChild(addBtn);
    if (r.answers.length) {
      var ah = el("div", "sec", "Decided · " + r.answers.length); ah.style.marginTop = "30px"; main.appendChild(ah);
      r.answers.forEach(function (a) { var row = el("div", "ans"); add(row, el("span", "muted", "✓"), add(el("div"), el("div", null, a.question), el("small", null, a.choice + (a.criterion ? " · " + a.criterion : "") + " · " + a.at))); main.appendChild(row); });
    }
    // where it lives, and how it's doing in production
    var w = el("div", "side-card"); w.appendChild(el("div", "sec", "Where it lives"));
    if (!r.flows.length) w.appendChild(el("div", "muted", r.flowsMissing.length ? "Not built yet: " + r.flowsMissing.join(", ") : "No flow linked yet"));
    var PAGES = { page: 1, screen: 1, component: 1, layout: 1 }, wire = null, anyPage = r.flows.some(function (f) { return PAGES[f.kind]; });
    r.flows.forEach(function (f) {
      var n = el("div", "node" + (f.bad ? " bad" : ""));
      if (f.screen) { var img = el("img"); img.src = "/shots/" + encodeURIComponent(f.screen); img.alt = ""; img.onclick = function () { zoom(img.src); }; n.appendChild(img); }
      var method = /^([A-Z]+) /.exec(f.name);
      if (!PAGES[f.kind]) n.appendChild(el("span", "m", method ? method[1] : f.kind));
      var tx = el("div"); tx.style.minWidth = "0"; add(tx, el("div", null, method ? f.name.slice(method[0].length) : f.name), el("code", "muted", f.path + ":" + f.line)); n.appendChild(tx);
      n.appendChild(el("span", "d" + (r.state === "done" || f.bad ? "" : " none"))); n.title = f.bad ? "A failing criterion's lines are here" : r.state === "done" ? "Every criterion proved" : "Not proved yet";
      // pages on top; what they call wired beneath them
      if (PAGES[f.kind] || !anyPage) { w.appendChild(n); wire = null; }
      else { if (!wire) { wire = el("div", "wire"); w.appendChild(wire); } wire.appendChild(n); }
    });
    side.appendChild(w);
    if (D.track) {
      // where it comes in the order things are built
      var jc = el("div", "side-card"), pick = el("select"), at = D.track.journeys.filter(function (j) { return j.reqs.indexOf(r.id) >= 0; })[0]; jc.appendChild(el("div", "sec", "Journey"));
      pick.setAttribute("aria-label", "Journey"); pick.appendChild(new Option("Not in one", ""));
      D.track.journeys.forEach(function (j) { pick.appendChild(new Option(j.name, j.name)); }); pick.value = at ? at.name : "";
      pick.onchange = function () { act(api("/api/reqs/" + r.id + "/journey", { journey: pick.value }), pick.value ? "Built last in " + pick.value : "Taken out of its journey"); };
      jc.appendChild(pick); side.appendChild(jc);
    }
    var pr = el("div", "side-card"); pr.appendChild(el("div", "sec", "In production"));
    if (r.metric) add(pr, add(el("div", "kv"), el("span", null, "Signal it happens"), el("code", null, r.metric)));
    if (!r.alarms.length) pr.appendChild(el("div", "muted", "No alarm watches what its flows emit."));
    r.alarms.forEach(function (a) { var k = el("div", "kv"); add(k, el("span", null, a.name + " (" + a.tool + ")"), el("b", null, a.state ? a.state.toUpperCase() : "—")); if (a.state === "firing") k.lastChild.style.color = "var(--red)"; pr.appendChild(k); });
    side.appendChild(pr);
    if (r.ticket) {
      var tc = el("div", "side-card"); tc.appendChild(el("div", "sec", "Ticket"));
      add(tc, add(el("div", "kv"), el("span", null, r.ticket.source), el("b", null, r.ticket.status || "")));
      if (r.ticket.epic) tc.appendChild(el("div", "muted", r.ticket.epic));
      if (r.ticket.url) { var op = el("a", "btn sm", "Open " + r.ticket.source.split(" ").slice(1).join(" ")); op.href = r.ticket.url; op.target = "_blank"; op.rel = "noopener"; op.style.margin = "6px 0"; tc.appendChild(op); }
      tc.appendChild(el("div", "muted", "Its criteria and state are written back on each sync, as one comment kept up to date.")).style.fontSize = "12px";
      side.appendChild(tc);
    }
    var hc = el("div", "side-card"); hc.appendChild(el("div", "sec", "History")); var tl = el("ul", "tl"); hc.appendChild(tl); side.appendChild(hc);
    fetch("/api/history/" + encodeURIComponent(r.id)).then(function (x) { return x.json(); }).then(function (evs) {
      if (!evs.length) { tl.appendChild(el("li", null, "Not committed yet.")); return; }
      evs.slice(0, 12).forEach(function (e) { var li = el("li", e.kind.split(" ")[0]); add(li, document.createTextNode(e.text), el("small", null, [e.who, e.at.length === 10 ? e.at : new Date(e.at).toLocaleDateString(), e.ref].filter(Boolean).join(" · "))); tl.appendChild(li); });
    });
  }

  // ---------------------------------------------------------------- all requirements
  function reqs() {
    var m = $("main"); m.innerHTML = "";
    var sc = el("div", "scroll"), w = el("div", "list"); sc.appendChild(w); m.appendChild(sc);
    add(w, el("h1", null, "Requirements"), el("div", "muted", D.reqs.length + " requirements · " + D.flows.covered + " of " + D.flows.total + " flows covered"));
    var fresh = el("button", "btn sm", "+ New requirement"); fresh.style.marginTop = "12px";
    fresh.onclick = function () {
      var box = el("div"), ti = el("input", "edit"), ou = el("textarea", "edit"), go = el("button", "btn primary sm", "Add"); box.style.marginTop = "12px";
      ti.placeholder = "What someone can do"; ti.setAttribute("aria-label", "Title"); ou.placeholder = "Who can do what now, and why it matters"; ou.setAttribute("aria-label", "Outcome"); ou.rows = 2;
      go.onclick = function () { if (!ti.value.trim()) { ti.focus(); return; } go.disabled = true; api("/api/reqs", { title: ti.value, outcome: ou.value }).then(function (q) { return load(function () { location.hash = "#r/" + q.id; toast(q.id + " added: say what it must do"); }); }, function (e) { go.disabled = false; toast("Not saved: " + e.message); }); };
      fresh.replaceWith(add(box, ti, ou, add(el("div", "row-acts"), go))); ti.focus();
    };
    w.appendChild(fresh);
    var tabs = el("div", "tabs");
    [["all", "All"], ["broken", "Broken"], ["needs", "Needs you"], ["progress", "In progress"], ["done", "Done"]].forEach(function (t) {
      var n = t[0] === "all" ? D.reqs.length : D.counts[t[0]];
      var b = el("button", filter === t[0] ? "on" : "", t[1] + " · " + n); b.onclick = function () { filter = t[0]; reqs(); }; tabs.appendChild(b);
    });
    w.appendChild(tabs);
    var order = { broken: 0, needs: 1, progress: 2, done: 3 };
    D.reqs.filter(function (r) { return (filter === "all" || r.state === filter) && (!findText || (r.id + " " + r.title + " " + r.outcome).toLowerCase().indexOf(findText) >= 0); })
      .sort(function (a, b) { return order[a.state] - order[b.state] || a.id.localeCompare(b.id, undefined, { numeric: true }); })
      .forEach(function (r) {
        var row = el("a", "rrow"); row.href = "#r/" + r.id;
        var mid = el("div"); add(mid, el("div", null, r.title), el("div", "why", r.why));
        var bar = el("div", "bar"), g = el("i"), bad = el("i", "bad");
        g.style.width = (r.of ? 100 * r.proved / r.of : 0) + "%"; bad.style.width = (r.of ? 100 * r.criteria.filter(function (c) { return c.state === "broken"; }).length / r.of : 0) + "%";
        add(bar, g, bad);
        add(row, el("code", "muted", r.id), mid, bar, state(r.state, r.why));
        w.appendChild(row);
      });
  }


  // ---------------------------------------------------------------- a new project (#67)
  function copyable(text) {
    var row = el("div", "cmd"), b = el("button", "btn sm", "Copy");
    b.onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { b.textContent = "Copied"; }, function () { var r = document.createRange(); r.selectNodeContents(row.firstChild); var sl = getSelection(); sl.removeAllRanges(); sl.addRange(r); }); };
    add(row, el("code", null, text), b);
    return row;
  }
  function stepper(at) {
    var s = el("div", "stepper");
    ["Describe", "Clarify and confirm", "Build"].forEach(function (w, i) {
      if (i) s.appendChild(el("span", "ln"));
      var st = el("span", i < at ? "dn" : i === at ? "on" : ""); add(st, el("span", "n", i < at ? "✓" : String(i + 1)), document.createTextNode(w)); s.appendChild(st);
    });
    return s;
  }
  var poll = null;
  function newProject() {
    var m0 = $("main"); m0.innerHTML = ""; clearTimeout(poll);
    // a column: the page scrolls, the confirm bar stays under it
    var m = el("div"); m.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;min-height:0"; m0.appendChild(m);
    var sc = el("div", "scroll"), w = el("div", "np"); sc.appendChild(w); m.appendChild(sc);
    var d = D.draft;
    if (!d) {
      if (D.track) { location.hash = "#build"; return; }
      w.appendChild(stepper(0));
      add(w, el("h1", null, "What should people be able to do?"), el("p", "muted", "A few sentences is enough: outcomes, not screens. Or paste a PRD or a list of issues."));
      w.querySelector("h1").style.cssText = "font-size:24px;margin:0 0 4px";
      var ta = el("textarea", "big"); ta.id = "describe"; ta.placeholder = "A shared shopping list. People sign up with email, create lists and add items. They can share a list with a link so family can add and tick things off. If they stop sharing, the link stops working.";
      var name = el("input", "find"); name.id = "pname"; name.placeholder = "Project name (optional)"; name.style.cssText = "margin:12px 0;width:280px;display:block";
      var stack = el("input", "find"); stack.id = "pstack"; stack.placeholder = "What to build it with (optional): Next.js and Postgres, say"; stack.style.cssText = "margin:0 0 12px;width:480px;max-width:100%;display:block";
      var go = el("button", "btn primary", "Save and draft requirements");
      go.onclick = function () { act(api("/api/new/describe", { description: ta.value, name: name.value, stack: stack.value }), "Saved. Draft it in Claude Code"); };
      add(w, ta, name, stack, go);
      return;
    }
    if (!d.journeys) {
      w.appendChild(stepper(0));
      add(w, el("h1", null, d.name), el("p", "outcome", d.description));
      w.appendChild(el("div", "sec", "Draft the requirements in Claude Code"));
      w.appendChild(el("p", "muted", "Your own Claude Code session turns the description into journeys, requirements and a few questions. This page fills in when it's done."));
      w.appendChild(copyable("/codeistory:new"));
      poll = setTimeout(function () { if (location.hash === "#new") load(route); }, 4000);
      return;
    }
    w.appendChild(stepper(1));
    var nreq = 0, ncrit = 0; d.journeys.forEach(function (j) { nreq += j.reqs.length; j.reqs.forEach(function (r) { ncrit += r.criteria.length; }); });
    add(w, el("h1", null, d.name + " · " + many(d.journeys.length, "journey") + ", " + many(nreq, "requirement") + ", " + (ncrit === 1 ? "1 criterion" : ncrit + " criteria")), el("p", "muted", "Drafted by a model from your description. Answer the questions; nothing is written until you confirm."));
    w.querySelector("h1").style.cssText = "font-size:22px;margin:0 0 4px";
    var grid = el("div", "np-grid"), left = el("div"), right = el("div"); add(grid, left, right); w.appendChild(grid);
    d.journeys.forEach(function (j, ji) {
      var jb = el("div", "journey"); jb.appendChild(el("h3", null, (ji + 1) + ". " + j.name));
      var g = el("div", "jreqs");
      j.reqs.forEach(function (r) {
        var c = el("div", "jcard"); add(c, el("code", "muted", r.key), el("h4", null, r.title), el("p", "out", r.outcome));
        var ul = el("ul"); r.criteria.forEach(function (x, n) {
          var li = el("li", x.added ? "added" : "", x.text); ul.appendChild(li);
          if (x.added) { li.title = "From an answer: change it there"; return; }
          li.style.cursor = "text"; li.title = "Click to change"; li.onclick = function () { draftEdit(li, r.key, n, x.text); };
        });
        var more = el("li", "muted", "+ Add one"); more.style.cursor = "pointer"; more.onclick = function () { draftEdit(more, r.key, 99, ""); }; ul.appendChild(more);
        c.appendChild(ul); g.appendChild(c);
      });
      jb.appendChild(g); left.appendChild(jb);
    });
    var answered = d.questions.filter(function (q) { return q.answer !== undefined && q.answer !== null; }).length;
    right.appendChild(el("div", "sec", "Questions · " + answered + " of " + d.questions.length + " answered"));
    d.questions.forEach(function (q) {
      var b = el("div", "mq" + (q.answer != null ? " done" : "")); var about = d.journeys.reduce(function (a, j) { return a.concat(j.reqs); }, []).filter(function (r) { return r.key === q.req; })[0];
      if (about) b.appendChild(el("div", "small muted", about.title));
      b.appendChild(el("div", "qq", q.text));
      var ch = el("div", "ch");
      q.choices.forEach(function (c, i) {
        var x = el("button", q.answer === i ? "on" : "", c.label); if (c.criterion) x.title = "Adds: " + c.criterion;
        x.onclick = function () { act(api("/api/new/answer", { id: q.id, choice: i }), "Answered"); };
        ch.appendChild(x);
      });
      var mine = el("button", q.answer === -1 ? "on" : "", "Something else…");
      mine.onclick = function () {
        var ta = el("textarea", "edit"), sv = el("button", "btn primary sm", "Save"); ta.rows = 2; ta.value = q.own || ""; ta.placeholder = "What should happen, in your words";
        sv.onclick = function () { if (ta.value.trim()) act(api("/api/new/answer", { id: q.id, own: ta.value }), "Answered"); };
        mine.replaceWith(add(el("div"), ta, add(el("div", "row-acts"), sv))); ta.focus();
      };
      ch.appendChild(mine); b.appendChild(ch);
      var got = q.answer === -1 ? q.own : q.answer != null ? (q.choices[q.answer] || {}).criterion : null;
      if (got) b.appendChild(el("div", "small muted", "Will say: " + got)).style.marginTop = "8px";
      right.appendChild(b);
    });
    if (!d.questions.length) right.appendChild(el("p", "muted", "No questions: the description settled everything that changes a criterion."));
    var foot = el("div", "foot"), ok = el("button", "btn primary", "Confirm and write reqs/");
    ok.onclick = function () { ok.disabled = true; api("/api/new/confirm", {}).then(function (r) { toast(r.commit ? "Committed " + r.commit + ": the agreement, before any code" : "Written to reqs/ (commit it when you're ready)"); location.hash = "#build"; load(route); }, function (e) { ok.disabled = false; toast("Not saved: " + e.message); }); };
    add(foot, ok, el("span", "muted", "Writes " + many(nreq, "requirement") + ", the journey order and your description, and makes the first commit. No code yet." + (answered < d.questions.length ? " Unanswered questions take the first choice." : "")));
    m.appendChild(foot);
  }
  function many(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
  /** Reword a drafted criterion where it stands, or add one. */
  function draftEdit(li, key, n, was) {
    var ta = el("textarea", "edit"), sv = el("button", "btn primary sm", "Save"), no = el("button", "btn ghost sm", "Cancel"), box = el("li");
    ta.rows = 2; ta.value = was; ta.placeholder = "One thing it must do, that someone could check";
    sv.onclick = function () { act(api("/api/new/criterion", { key: key, n: n, text: ta.value }), "Changed"); };
    no.onclick = function () { box.replaceWith(li); };
    add(box, ta, add(el("div", "row-acts"), sv, no)); li.replaceWith(box); ta.focus();
  }
  function buildTrack() {
    var m = $("main"); m.innerHTML = "";
    var sc = el("div", "scroll"), w = el("div", "np"); sc.appendChild(w); m.appendChild(sc);
    var t = D.track;
    if (!t) { w.appendChild(add(el("div", "empty"), el("h2", null, "No build track"), el("div", null, "Projects started with cis new get one: their journeys, in the order to build them."))); return; }
    w.appendChild(stepper(2));
    var head = el("div", "title"); add(head, el("h1", null, t.name), el("span", "muted", t.proved + " of " + t.criteria + " criteria proved")); w.appendChild(head);
    if (t.next) {
      var nr = reqById(t.next.id);
      w.appendChild(el("div", "sec", "Build next"));
      add(w, el("p", null, nr ? nr.id + " " + nr.title + ": " + nr.why : t.next.id), copyable("/codeistory:build " + t.next.id));
      var bn = el("a", "btn primary", "Build it here"); bn.href = "#r/" + t.next.id; bn.style.marginTop = "10px"; w.appendChild(bn);
      w.lastChild.style.marginBottom = "22px";
    } else w.appendChild(add(el("div", "banner"), el("span", null, "Every requirement is proved. Next: the launch review (cis launch).")));
    t.journeys.forEach(function (j, ji) {
      var jb = el("div", "journey"); jb.appendChild(el("h3", null, (ji + 1) + ". " + j.name));
      t.walks.filter(function (x) { return x.name === j.name; }).forEach(function (x) {
        var a = el("a", "link", x.stops ? "It can't be finished: it stops at “" + x.stops + "”" : !x.ran ? "Its steps changed and have no pictures yet" : x.state === "right" ? "See it clicked through" : x.state === "sent back" ? "Clicked through, and sent back" : "Clicked through: is it right?");
        a.href = "#journeys"; jb.appendChild(add(el("p", "walk"), a));
      });
      var tr = el("div", "track");
      j.reqs.forEach(function (id) {
        var r = reqById(id); if (!r) return;
        var c = el("a", "tcard" + (t.next && t.next.id === id ? " next" : "")); c.href = "#r/" + id;
        var shot = r.flows.filter(function (f) { return f.screen; })[0];
        var pic; if (t.pictures[id] || shot) { pic = el("img"); pic.src = t.pictures[id] ? "/journeys/" + encodeURIComponent(t.pictures[id]) : "/shots/" + encodeURIComponent(shot.screen); pic.alt = ""; } else pic = el("div", "ghost", r.state === "done" ? "Proved" : "Screen appears when it's captured");
        add(c, el("code", "muted", id), el("b", null, r.title), pic, add(el("div"), state(r.state, r.why)), el("span", "muted", r.why + (t.unseen.some(function (u) { return u.id === id; }) ? ", and no journey shows it yet" : "")));
        c.lastChild.style.fontSize = "12px";
        tr.appendChild(c);
      });
      jb.appendChild(tr); w.appendChild(jb);
    });
    // launch readiness (#75): proved, reported, watched
    var pct = t.criteria ? Math.round(100 * t.proved / t.criteria) : 0, rd = el("div", "ready"), ring = el("div", "ring");
    var NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", "0 0 140 140");
    [["var(--bg-3)", 100], [t.ready && t.ready.ready ? "var(--green)" : "var(--accent)", pct]].forEach(function (c) {
      var ci = document.createElementNS(NS, "circle"); ci.setAttribute("cx", "70"); ci.setAttribute("cy", "70"); ci.setAttribute("r", "60"); ci.setAttribute("fill", "none"); ci.setAttribute("stroke-width", "12"); ci.setAttribute("stroke-linecap", "round");
      ci.style.stroke = c[0]; var len = 2 * Math.PI * 60; ci.setAttribute("stroke-dasharray", (len * c[1] / 100) + " " + len); svg.appendChild(ci);
    });
    add(ring, svg, add(el("div", "lbl"), el("b", null, pct + "%"), el("span", null, "proved")));
    var rl = el("div"); rl.appendChild(el("div", "sec", t.ready && t.ready.ready ? "Ready to ship" : "Ready to ship when"));
    (t.ready ? t.ready.checks : []).forEach(function (c) { add(rl, add(el("div", "rcheck"), el("span", c.ok ? "ok" : "no", c.ok ? "✓" : "○"), add(el("div"), el("b", null, c.label), el("span", null, c.detail)))); });
    if (!t.ready) rl.appendChild(el("p", "muted", "Every requirement proved, every failure reported, and alarms watching (cis launch)."));
    add(rd, ring, rl); w.appendChild(rd);
  }


  // ---------------------------------------------------------------- journeys: what people do, a picture for each step
  /** The widest of what some pictures show, so that they're all cut alike. */
  function widest(some) { some = some.filter(Boolean); return some.length ? [Math.min.apply(null, some.map(function (p) { return p[0]; })), Math.max.apply(null, some.map(function (p) { return p[1]; }))] : null; }
  function jpic(src, alt, box, span) { var b = el("button", "jpic"), g = el("img"); g.src = src; g.alt = alt; g.loading = "lazy"; b.title = "See the whole screen"; b.onclick = function () { zoom(src, true); };
    // down to what changed, when that's below what fits
    g.onload = function () { var W = g.naturalWidth, k = b.clientWidth / W;
      // a wide screen without its empty sides, and never larger than it is
      if (span) { var need = Math.min(W, Math.max(span[1] - span[0] + 24, b.clientWidth)), x = Math.max(0, Math.min(W - need, (span[0] + span[1] - need) / 2)); k = b.clientWidth / need; g.style.width = W / need * 100 + "%"; g.style.marginLeft = -x / need * 100 + "%"; }
      if (!box) return; var down = (box.y + box.height) * k - b.clientHeight + 24; if (down > 0) g.style.marginTop = -Math.min(down, box.y * k, Math.max(0, g.naturalHeight * k - b.clientHeight)) + "px"; };
    return add(b, g); }
  function journeysPage() {
    var m = $("main"); m.innerHTML = ""; clearTimeout(poll);
    var sc = el("div", "scroll"), w = el("div", "np"); sc.appendChild(w); m.appendChild(sc);
    fetch("/api/journeys").then(function (r) { return r.json(); }).then(function (v) {
      if (location.hash !== "#journeys") return;
      if (v.error) { w.appendChild(el("p", "muted", v.error)); return; }
      var h = el("h1", null, "Journeys"); h.style.cssText = "font-size:24px;margin:0 0 4px"; w.appendChild(h);
      w.appendChild(el("p", "muted", "What people do in the app, from start to finish. Say whether each is how it should work. After that, a change that alters one shows it before and after."));
      if (v.wrong) { w.appendChild(add(el("div", "banner red"), el("span", null, v.wrong))); return; }
      if (v.has) return noJourneys(w, v.has);
      if (v.run && v.run.sent.length) w.appendChild(add(el("div", "banner"), el("span", null, "While clicking through, the app tried to send something to another service and was stopped: " + v.run.sent.join(", ") + ".")));
      v.journeys.forEach(function (j) {
        var c = el("section", "jrow"), t = el("h2", null, j.name); c.dataset.journey = j.name;
        var stop = j.steps.filter(function (s) { return s.stopped; })[0];
        var tag = t.appendChild(el("span", "tag2", !j.ran ? "No pictures yet" : stop ? "Can't be finished" : j.state === "right" ? "Right, says " + j.by : j.state === "sent back" ? "Not right, says " + j.by : j.back ? "Is it right now?" : "Is this right?"));
        c.appendChild(t);
        var more = j.steps.filter(function (s) { return s.added; }).length;
        if (more || j.gone) c.appendChild(el("p", "muted", "You agreed to this journey before. " + (more ? many(more, "step") + (more === 1 ? " is" : " are") + " new or changed, and marked." : "") + (j.gone ? (more ? " " : "") + many(j.gone, "step") + " you agreed to " + (j.gone === 1 ? "isn't" : "aren't") + " there now." : "")));
        if (j.back) { var nd = j.steps.filter(function (s) { return s.differs; }).length; c.appendChild(el("p", "muted", j.back + " sent this back, and " + many(nd, "step") + (nd === 1 ? " looks" : " look") + " different since.")); }
        if (stop) c.appendChild(add(el("p", "stopnote"), el("b", null, "It stops at “" + stop.say + "”: "), document.createTextNode(stop.stopped + ".")));
        var st = el("div", "strip" + (j.phone ? " phone" : " wide")), cutTo = widest(j.steps.map(function (s) { return s.span; }));
        j.steps.forEach(function (s) {
          var x = el("div", "jstep" + (s.stopped ? " stops" : "")), say = el("div", "jt"); add(say, el("b", null, String(s.n)), document.createTextNode(s.say)); if (s.added || s.differs) say.appendChild(el("span", "tag2", s.added ? "New" : "Different now")).style.marginLeft = "6px"; x.appendChild(say);
          x.appendChild(s.image ? jpic("/journeys/" + encodeURIComponent(s.image) + "?v=" + v.run.id, s.say, null, cutTo) : el("div", "jnone", s.missed ? "Not reached" : "No picture"));
          if (!s.steady && !s.stopped) x.appendChild(el("div", "cwhy", "Looks different each time"));
          if (s.nothing) x.appendChild(el("div", "cwhy", "Looks the same as the step before"));
          (s.asked || []).forEach(function (a) { x.appendChild(el("div", "cwhy", "Asked “" + a + "”, answered OK")); });
          st.appendChild(x);
        });
        c.appendChild(st);
        if (!j.ran || j.state !== "open") j.asks.forEach(function (a) { c.appendChild(el("div", "cwhy", "To put right: “" + a + "”")); });
        if (!j.ran) c.appendChild(add(el("div", "cwhy"), document.createTextNode("Its steps changed since it was last clicked through. Run "), el("code", null, "cis journeys"), document.createTextNode(".")));
        else {
          var say = function (d, done) { return function (note, met) { return api("/api/journeys/say", { name: j.name, run: v.run.id, decision: d, note: note || undefined, met: met }).then(function (r) { toast(done); load(null); tag.textContent = r.state === "right" ? "Right, says " + r.by : "Not right, says " + r.by; return r; }); }; };
          c.appendChild(answerRow("j " + j.name + v.run.id, j.state === "right" ? "agreed" : j.state, j.by, say("right", "Saved: " + j.name + " is right"), say("wrong", "Sent to the agent"), j.asks));
        }
        w.appendChild(c);
      });
      if (v.run && (v.run.unwalked.length || v.run.stale)) {
        w.appendChild(el("div", "folded", (v.run.unwalked.length ? "No journey reaches: " + v.run.unwalked.join(", ") + ". " : "") + (v.run.stale ? "The pictures are from before the latest changes to the code." : "")));
      }
    });
  }
  function noJourneys(w, s) {
    w.appendChild(el("div", "sec", "Set them up"));
    w.appendChild(el("p", null, "Claude Code picks the few that matter most, makes demo data, and clicks through them in a copy of the app. You then say here whether each is right."));
    w.appendChild(copyable("/codeistory:journeys"));
    w.appendChild(el("div", "sec", "What's here to start from")).style.marginTop = "26px";
    var g = el("div", "found");
    [["Tests that click through the app", s.tests.length ? many(s.tests.length, "file") + (s.pictures ? ", with " + many(s.pictures, "picture") + " to reuse" : "") : "none found"],
     ["Demo data", s.data.length ? s.data.slice(0, 4).join(", ") : "none found: it will be made"],
     ["Screens", s.screens.length ? many(s.screens.length, "screen") : "none found"],
     ["Real services it's connected to", s.outside.length ? "Kept out of it until each has a demo stand-in, or you say it's safe: " + s.outside.join("; ") : "no setting points at one"]].forEach(function (x, i) {
      var ok = i === 3 ? !s.outside.length : x[1].indexOf("none") !== 0;
      g.appendChild(add(el("div", "fitem"), el("span", ok ? "y" : "n", ok ? "✓" : "○"), add(el("div"), el("div", "ft", x[0]), el("div", "fs", x[1]))));
    });
    w.appendChild(g);
  }
  /** On a change: each journey it alters or breaks, both ways side by side. */
  function journeyChanges(w, js) {
    var cut = function (t) { return t.length > 90 ? t.slice(0, 90).replace(/\s+\S*$/, "") + "…" : t; };
    js.forEach(function (j) {
      var c = el("div", "chg"), hd = el("div", "chg-h"); c.dataset.journey = j.name;
      var odd = j.steps.filter(function (s) { return s.how !== "same"; });
      add(hd, el("b", null, j.name), el("span", "tag2", j.stops ? (j.stops.now ? "Can't be finished now" : "Can't be finished") : odd.every(function (s) { return s.how === "new"; }) ? many(odd.length, "new step") : many(odd.length, "step") + (odd.length === 1 ? " looks" : " look") + " different")); c.appendChild(hd);
      if (j.stops) { c.appendChild(add(el("p", "stopnote"), el("b", null, "It stops at “" + j.stops.say + "”"), document.createTextNode((j.stops.now ? ", and didn't before: " : ": ") + j.stops.why + "."))); if (j.stops.now) c.appendChild(el("div", "cwhy", "Either people can't get through any more, or the step has to be done another way now. The agent has to put one of them right.")); }
      var cutTo = widest(odd.map(function (s) { return s.span; })), st = el("div", "strip" + (cutTo ? " wide" : ""));
      odd.forEach(function (s) {
        var two = s.how !== "new" && s.how !== "missed", x = el("div", "jstep" + (two ? " two" : "") + (s.how === "stops" ? " stops" : "")), say = el("div", "jt"); add(say, el("b", null, String(s.n)), document.createTextNode(s.say)); x.appendChild(say);
        var ver = "?v=" + encodeURIComponent(s.print || s.say), pic = function (f, label) { return add(el("div"), el("div", "ba-l", label), f ? jpic("/before-after/" + encodeURIComponent(f) + ver, s.say + ", " + label.toLowerCase(), s.how === "changed" ? s.box : null, cutTo) : el("div", "jnone", s.how === "missed" ? "Not reached now" : "No picture")); };
        x.appendChild(two ? add(el("div", "jpair"), pic(s.before, "Before"), pic(s.after, s.how === "stops" ? "Stops here" : "After")) : s.how === "missed" ? pic(null, "After") : pic(s.after, "New"));
        if (s.gone.length + s.came.length && s.how !== "stops") { var ws = el("div", "jwords"); s.gone.slice(0, 2).forEach(function (l) { add(ws, el("del", null, cut(l)), document.createTextNode(" ")); }); s.came.slice(0, 2).forEach(function (l) { add(ws, el("ins", null, cut(l)), document.createTextNode(" ")); }); x.appendChild(ws); }
        if (s.whole) { var jl = el("a", "link", "Say under Journeys whether it's right"); jl.href = "#journeys"; x.appendChild(add(el("div", "cwhy"), jl)); }
        else if (s.under) x.appendChild(el("div", "cwhy", "The same difference as " + s.under + ": answered there"));
        else if (s.how === "changed" || s.how === "new" || s.how === "removed") x.appendChild(el("div", "cwhy", "Answered below"));
        st.appendChild(x);
      });
      c.appendChild(st);
      var same = j.steps.length - odd.length; if (same) c.appendChild(el("div", "cwhy", many(same, "other step") + (same === 1 ? " looks" : " look") + " the same"));
      w.appendChild(c);
    });
  }

  // ---------------------------------------------------------------- import an existing project (#72)
  var impStep = null, IMP = null, qsel = 0;
  function steps3(names, at, go) {
    var s = el("div", "stepper");
    names.forEach(function (w, i) {
      if (i) s.appendChild(el("span", "ln"));
      var st = el("a", i < at ? "dn" : i === at ? "on" : ""); st.href = "#import"; st.onclick = function (e) { e.preventDefault(); go(i); };
      add(st, el("span", "n", i < at ? "✓" : String(i + 1)), document.createTextNode(w)); s.appendChild(st);
    });
    return s;
  }
  function importPage() {
    var m0 = $("main"); m0.innerHTML = ""; clearTimeout(poll);
    var m = el("div"); m.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;min-height:0"; m0.appendChild(m);
    var sc = el("div", "scroll"), w = el("div", "np"); sc.appendChild(w); m.appendChild(sc);
    w.appendChild(el("div", "muted", "Reading what's here…"));
    fetch("/api/import").then(function (r) { return r.json(); }).then(function (v) {
      IMP = v;
      var qs = D.inbox.filter(function (i) { return i.kind === "question"; });
      if (impStep == null) impStep = !v.reqs ? 0 : qs.length ? 1 : 2;
      var go = function (i) { impStep = i; importPage(); };
      if (impStep === 1 && !qs.length) impStep = 2;
      if (impStep === 1) return importClarify(m0, qs, v, go);
      w.innerHTML = ""; w.appendChild(steps3(["Map", "Clarify", "Result"], impStep, go));
      if (impStep === 0) importMap(m, w, v, qs, go); else importResult(m, w, v, qs, go);
    });
  }
  function importMap(m, w, v, qs, go) {
    add(w, el("h1", null, D.repo + ": what codeistory found"), el("p", "muted", "Nothing is written to the repo until you confirm a draft. Anything missing has a way to connect it; none of it blocks."));
    w.querySelector("h1").style.cssText = "font-size:24px;margin:0 0 4px";
    var g = el("div", "found");
    v.found.forEach(function (f) {
      var it = el("div", "fitem"), tx = el("div");
      add(tx, el("div", "ft", f.title), el("div", "fs", f.detail), f.hint ? el("div", "fh", f.hint) : null);
      add(it, el("span", f.ok ? "y" : "n", f.ok ? "✓" : "○"), tx); g.appendChild(it);
    });
    w.appendChild(g);
    var acts = el("div", "row-acts"); acts.style.marginBottom = "24px";
    var rt = el("button", "btn", "Run the tests behind the criteria");
    rt.onclick = function () { rt.disabled = true; rt.textContent = "Running…"; api("/api/import/tests", {}).then(function (r) { toast(r.ran ? "Ran " + r.ran + " tests" : (r.note || "Nothing to run")); load(route); }, function (e) { rt.disabled = false; toast(e.message); }); };
    var cs = el("button", "btn", "Capture pages");
    cs.onclick = function () { cs.disabled = true; cs.textContent = "Capturing…"; api("/api/import/shots", {}).then(function (r) { toast("Captured " + r.captured + " (" + r.ok + " answered)"); load(route); }, function (e) { cs.disabled = false; cs.textContent = "Capture pages"; toast(e.message); }); };
    if (v.reqs) acts.appendChild(rt);
    if (v.found.some(function (f) { return f.key === "servers" && f.ok; })) acts.appendChild(cs);
    if (acts.childNodes.length) w.appendChild(acts);
    if (!v.reqs) {
      w.appendChild(el("div", "sec", "Next: draft requirements from the code"));
      w.appendChild(el("p", "muted", "Your own Claude Code reads the flows and writes one draft per outcome, each criterion citing the lines that do it. This page fills in as they arrive."));
      w.appendChild(copyable("/codeistory:reqs"));
      poll = setTimeout(function () { if (location.hash === "#import") load(route); }, 5000);
      return;
    }
    var hl = el("div", "headline"); add(hl, el("b", null, v.criteria.proved + " of " + v.criteria.of), el("span", "muted", "criteria already proved by your tests, across " + v.reqs + " requirements" + (v.drafts.length ? " (" + v.drafts.length + " still drafts)" : "")));
    w.appendChild(hl);
    v.drafts.slice(0, 40).forEach(function (d) {
      var row = el("a", "drow"); row.href = "#r/" + d.id;
      var bar = el("div", "bar"), gi = el("i"); gi.style.width = (d.of ? 100 * d.proved / d.of : 0) + "%"; bar.appendChild(gi);
      add(row, el("code", "muted", d.id), add(el("div"), document.createTextNode(d.title), d.asked ? el("span", "tag2", "question") : null), bar, el("span", "n", d.proved + "/" + d.of));
      if (d.asked) row.querySelector(".tag2").style.marginLeft = "8px";
      w.appendChild(row);
    });
    var foot = el("div", "foot"), nx = el("button", "btn primary", qs.length ? "Next: " + qs.length + " question" + (qs.length === 1 ? "" : "s") + " only you can answer" : "Next: the result");
    nx.onclick = function () { go(qs.length ? 1 : 2); };
    add(foot, nx, el("span", "muted", v.confirmable.length ? (v.confirmable.length === 1 ? "1 draft is" : v.confirmable.length + " drafts are") + " fully proved and nobody asked about " + (v.confirmable.length === 1 ? "it" : "them") + ": confirmed together after the questions." : ""));
    m.appendChild(foot);
  }
  function importClarify(m0, qs, v, go) {
    m0.innerHTML = "";
    var col = el("div"); col.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;min-height:0"; m0.appendChild(col);
    var top = el("div"); top.style.cssText = "padding:18px 32px 0;background:var(--bg);border-bottom:1px solid var(--line)"; top.appendChild(steps3(["Map", "Clarify", "Result"], 1, go)); col.appendChild(top);
    var wrap = el("div", "iq"), rail = el("div", "iq-rail"), main = el("div", "iq-main"); add(wrap, rail, main); col.appendChild(wrap);
    if (qsel >= qs.length) qsel = 0;
    rail.appendChild(el("div", "sec", qs.length + " open · " + v.answered + " answered"));
    var KIND = { guard: "Missing guard", race: "Race", silent: "Fails silently", leak: "Leaks", untested: "Nothing proves it", unspecified: "Unspecified" };
    qs.forEach(function (q, i) {
      var b = el("button", "ri" + (i === qsel ? " on" : "")), kind = (q.question || "").split("-")[0];
      add(b, el("span", "muted", i === qsel ? "●" : "○"), add(el("span"), el("span", "k", KIND[kind] || kind), document.createTextNode(q.title)));
      b.onclick = function () { qsel = i; importClarify(m0, qs, v, go); }; rail.appendChild(b);
    });
    var q = qs[qsel];
    var cr = el("div", "crumbs"); if (q.req) { var a = el("a", null, q.req); a.href = "#r/" + q.req; cr.appendChild(a); } main.appendChild(cr);
    main.appendChild(el("h2", null, q.title)).style.cssText = "font-size:21px;line-height:1.3;margin:8px 0 6px;letter-spacing:-.015em";
    main.appendChild(el("div", "muted", q.sub));
    question(main, q);
    var foot = el("div", "foot"), conf = el("button", "btn primary", "Confirm " + v.confirmable.length + " proved draft" + (v.confirmable.length === 1 ? "" : "s"));
    conf.disabled = !v.confirmable.length;
    conf.onclick = function () { conf.disabled = true; api("/api/import/confirm", {}).then(function (r) { toast("Confirmed " + r.confirmed.length + ": their proof is already green"); load(route); }, function (e) { conf.disabled = false; toast(e.message); }); };
    var nx = el("button", "btn", "Next: the result"); nx.onclick = function () { go(2); };
    add(foot, conf, nx, el("span", "muted", "Drafts nobody asked about whose every criterion is proved. The rest stay in your inbox."));
    col.appendChild(foot);
  }
  function importResult(m, w, v, qs, go) {
    add(w, el("h1", null, D.repo + " as outcomes"), el("p", "muted", v.reqs + " requirements · " + v.criteria.proved + " of " + v.criteria.of + " criteria proved · from here on every change is re-checked against them"));
    w.querySelector("h1").style.cssText = "font-size:24px;margin:0 0 4px";
    var grid = el("div", "res"), left = el("div"), right = el("div"); add(grid, left, right); w.appendChild(grid);
    var order = { broken: 0, needs: 1, progress: 2, done: 3 };
    D.reqs.slice().sort(function (a, b) { return order[a.state] - order[b.state] || a.id.localeCompare(b.id, undefined, { numeric: true }); }).forEach(function (r) {
      var row = el("a", "drow"); row.href = "#r/" + r.id;
      var bar = el("div", "bar"), gi = el("i"); gi.style.width = (r.of ? 100 * r.proved / r.of : 0) + "%"; bar.appendChild(gi);
      add(row, el("code", "muted", r.id), el("div", null, r.title), bar, state(r.state, r.why)); left.appendChild(row);
    });
    var open = v.todos.filter(function (x) { return !x.done; });
    right.appendChild(el("div", "sec", "From your answers · " + open.length + " to do"));
    if (!v.todos.length) right.appendChild(el("p", "muted", qs.length ? "Answer the questions; fixes and missing tests land here." : "Nothing: your answers kept the code as it is."));
    v.todos.forEach(function (x) { right.appendChild(todoRow(x)); });
    var ids = []; open.forEach(function (x) { var id = x.req && x.req.split("/")[0]; if (id && ids.indexOf(id) < 0) ids.push(id); });
    var b = BUILD && BUILD.build;
    if (b && b.status === "running") {
      var live = el("div", "banner"); add(live, el("span", "live", "Building " + b.req), el("span", "muted", b.queue && b.queue.length ? "then " + b.queue.join(", ") : "the last one"));
      var lk = el("a", "btn sm", "Watch it"); lk.href = "#r/" + b.req; add(live, add(el("span", "acts"), lk)); right.appendChild(live);
    } else if (ids.length) {
      var all = el("button", "btn primary", ids.length === 1 ? "Build " + ids[0] + " with Claude Code" : "Build all " + ids.length + " with Claude Code"); all.style.marginTop = "14px";
      all.onclick = function () { all.disabled = true; api("/api/build/queue", { reqs: ids, mode: "acceptEdits" }).then(function () { toast("Building " + ids[0] + (ids.length > 1 ? ", then " + (ids.length - 1) + " more" : "")); loadBuild(route); }, function (e) { all.disabled = false; toast("Not started: " + e.message); }); };
      add(right, all, el("p", "muted", "One requirement at a time, edits only; each starts when the one before is done. Each criterion turns green only when codeistory re-runs its tests."));
      right.lastChild.style.fontSize = "12px";
    }
    if (qs.length) { var back = el("button", "btn ghost sm", qs.length + " question" + (qs.length === 1 ? "" : "s") + " still open"); back.onclick = function () { go(1); }; right.appendChild(back); }
  }


  // ---------------------------------------------------------------- what this branch changes: words and screens
  var drafts = {}; // what's being typed, kept while the page redraws or is loaded again
  try { drafts = JSON.parse(sessionStorage.getItem("cis-drafts")) || {}; } catch (e) {}
  function keepDrafts() { try { sessionStorage.setItem("cis-drafts", JSON.stringify(drafts)); } catch (e) {} }
  /** Agree, or say what's wrong. After an answer, a way to change it. */
  /** One to-do, with its ticket or a way to make one. */
  function todoRow(x) {
    var row = el("div", "todo"), tag = el("span", "tag2", x.kind === "fix" ? "Fix" : x.kind === "test" ? "Test to add" : "Remove"), sm = el("small", null, (x.req ? x.req + " · " : "") + x.why), right = el("span");
    if (x.ticket) {
      var a = el("a", null, x.ticket.key + " " + x.ticket.status); if (/^https?:/.test(x.ticket.url)) { a.href = x.ticket.url; a.target = "_blank"; a.rel = "noopener"; }
      add(sm, document.createTextNode(" · "), a);
    }
    add(right, tag);
    if (x.about) {
      var ok = el("button", "btn ghost sm", "It's put right"); ok.title = "For when it was dealt with somewhere else";
      ok.onclick = function () { ok.disabled = true; api("/api/todo/put-right", { id: x.id }).then(function () { toast("Taken off the list"); load(route); }, function (e) { ok.disabled = false; toast("Not saved: " + e.message); }); };
      right.insertBefore(ok, tag);
    }
    if (!x.ticket && !x.done) {
      var mk = el("button", "btn ghost sm", "Create a ticket"); mk.title = "In the tracker this repo uses";
      mk.onclick = function () { mk.disabled = true; api("/api/todo/ticket", { id: x.id }).then(function (w) { toast("Created " + w.source + " " + w.key); load(route); }, function (e) { mk.disabled = false; toast("No ticket: " + e.message); }); };
      right.insertBefore(mk, tag);
    }
    add(row, el("span", x.done ? "muted" : "", x.done && !x.about ? "✓" : "○"), add(el("div"), el("div", null, x.text), sm), right);
    if (x.done && x.about) sm.appendChild(document.createTextNode(" · it's different since: is this done?"));
    if (x.done && !x.about) row.style.opacity = ".55";
    return row;
  }
  function answerRow(key, st, by, agree, back, asks, notes) {
    var box = el("div", "answer");
    function ask() {
      box.innerHTML = "";
      var some = asks || [], done = drafts[key + " done"] = drafts[key + " done"] || {}, yes = el("button", "btn primary", some.length ? "Yes, it's right now" : "Agree"), later = some.length ? el("button", "btn", "Agree, but that's still to do") : null, no = el("button", "btn", "Not this"), note = el("input", "note");
      note.placeholder = notes ? "What's wrong, or still missing? The agent gets it as its next instruction" : "What's wrong? The agent gets it as its next instruction"; note.setAttribute("aria-label", "What's wrong"); note.value = drafts[key] || "";
      note.oninput = function () { drafts[key] = note.value; keepDrafts(); };
      function met() { return some.filter(function (n) { return done[n]; }); }
      function send(p) { box.innerHTML = ""; var s = el("span", "said", "Saving…"); s.setAttribute("role", "status"); box.appendChild(s); return p.then(function (r) { s.textContent = "Saved"; delete drafts[key]; delete drafts[key + " done"]; keepDrafts(); return r; }, function () { ask(); }); }
      yes.onclick = function () {
        if (note.value.trim() && !notes) { note.focus(); toast("What you wrote goes with Not this. To agree, clear it first"); return; }
        send(agree(note.value.trim() || null, some));
      };
      if (later) { later.title = "It's fine as it is, and what isn't ticked stays on the to-do list"; later.onclick = function () { send(agree(note.value.trim() || null, met())); }; }
      no.onclick = function () { if (!note.value.trim()) { note.focus(); toast("Say what's wrong first"); return; } send(back(note.value, met())); };
      note.onkeydown = function (e) { if (e.key === "Enter") no.click(); };
      some.forEach(function (n) {
        var l = el("label", "askdone"), c = el("input"); c.type = "checkbox"; c.checked = !!done[n];
        c.onchange = function () { done[n] = c.checked; keepDrafts(); };
        box.appendChild(add(l, c, el("span", null, "Done: “" + n + "”")));
      });
      if (some.length) { box.insertBefore(el("div", "muted askhead", "You asked for this before. Is it right now?" + (some.length > 1 ? " If only part of it is, tick that part." : "")), box.firstChild); box.classList.add("more"); }
      add(box, yes, later, no, note);
    }
    if (st === "open") { ask(); return box; }
    var ch = el("button", "btn ghost sm", "Change"); ch.onclick = ask;
    add(box, el("span", st === "agreed" ? "said ok" : "said no", (st === "agreed" ? "✓ Agreed" : "✗ Sent back") + (by ? " by " + by : "")), ch);
    return box;
  }
  function answered(p, done) { return p.then(function () { toast(done); if (!saving) load(route); }, function (e) { toast("Not saved: " + e.message); if (!saving) load(route); throw e; }); }
  /** Show the part of a screen that changed, with some of what's around it and a line round it. */
  function closeUp(c, g, box, web) {
    var W = g.naturalWidth, H = g.naturalHeight, pad = Math.max(24, W * 0.02);
    var w = Math.min(W, Math.max(box.width + pad * 2, W * 0.3)), x = Math.max(0, Math.min(W - w, box.x + box.width / 2 - w / 2));
    var y = Math.max(0, box.y - w * 0.22), h = Math.min(Math.max(H, box.y + box.height) - y, box.y - y + box.height + pad, w * 1.1);
    c.style.aspectRatio = w + " / " + h;
    if (web) c.style.maxWidth = Math.round(w * 1.1) + "px"; // about its own size, not blown up
    g.style.cssText = "position:absolute;max-width:none;width:" + (W / w * 100) + "%;left:" + (-x / w * 100) + "%;top:" + (-y / h * 100) + "%";
    var o = el("span", "around"); o.style.cssText = "left:" + ((box.x - x) / w * 100) + "%;top:" + ((box.y - y) / h * 100) + "%;width:" + (box.width / w * 100) + "%;height:" + (box.height / h * 100) + "%"; c.appendChild(o);
  }
  /** What was asked of it: just now, or before and not done yet. */
  function saidBefore(b, x) {
    if (x.note) b.appendChild(el("div", "saidwas", "“" + x.note + "”"));
    if (x.state !== "open") x.asks.forEach(function (n) { b.appendChild(el("div", "saidwas", (x.state === "agreed" ? "Still to do: " : "You asked before for: ") + "“" + n + "”")); });
  }
  /** The changed code, closed until somebody wants it, and only then fetched. */
  var codeOpen = {}; // which were open, as the page is drawn anew
  function codeDrop(key, title, code, at, tip) {
    var d = el("details", "cwhy also code"), sm = el("summary", null, title), box = el("div"), drawn = false;
    d.dataset.code = key; add(d, sm, tip ? el("p", "muted", tip) : null, box);
    function draw() {
      if (drawn) return; drawn = true;
      at.forEach(function (f) {
        var one = el("div", "codefile"), h = el("div", "codehead"), body = el("div");
        add(h, el("code", null, f.path), el("span", "muted", " +" + f.plus + " −" + f.minus), f.also.length ? el("span", "muted", " · also run by " + f.also.join(", ")) : null, f.why ? el("div", "muted", f.why) : null);
        add(box, add(one, h, body)); body.appendChild(el("div", "muted", "Reading…"));
        fetch("/api/change/code?key=" + encodeURIComponent(code.key) + "&path=" + encodeURIComponent(f.path)).then(function (r) { return r.json(); }).then(function (r) {
          body.innerHTML = "";
          if (r.error) { body.appendChild(el("div", "muted", r.error)); return; }
          if (!f.parts.length) { body.appendChild(el("div", "muted", r.unread || "No lines to show.")); return; }
          f.parts.forEach(function (n) {
            var t = el("table", "codelines"), tb = el("tbody"); t.appendChild(tb);
            r.parts[n].forEach(function (l) { var tr = el("tr", l.op === "+" ? "came" : l.op === "-" ? "went" : null); add(tr, el("td", "ln", String(l.now || l.old)), el("td", "op", l.op === "+" ? "+" : l.op === "-" ? "−" : ""), el("td", "src", l.t)); tb.appendChild(tr); });
            body.appendChild(t);
          });
        }, function () { body.innerHTML = ""; body.appendChild(el("div", "muted", "It couldn't be read: reload the page.")); });
      });
    }
    d.ontoggle = function () { codeOpen[key] = d.open; if (d.open) draw(); };
    if (codeOpen[key]) d.open = true;
    return d;
  }
  /** What a requirement's screens and endpoints run that changed: its own, and apart from that what other rules here run too. */
  function codeUnder(key, code, at) {
    if (!at || !at.length) return null;
    var files = function (some) { var n = {}; some.forEach(function (f) { n[f.path] = 1; }); n = Object.keys(n).length; return n + (n === 1 ? " file" : " files"); };
    var own = at.filter(function (f) { return !f.also.length; }), shared = at.filter(function (f) { return f.also.length; });
    var inner = shared.length ? codeDrop(key + " shared", (own.length ? "Also changed: code it shares with other rules here (" : "See the code it shares with other rules here (") + files(shared) + ")", code, shared) : null;
    if (!own.length) return inner;
    return add(codeDrop(key, "See the code (" + files(own) + ")", code, own), inner);
  }
  /** Screens that serve this requirement too, and are shown under another. */
  function alsoShown(items, id) {
    var there = items.filter(function (i) { return i.asked.indexOf(id) > 0; });
    if (!there.length) return null;
    var p = el("details", "cwhy also"); p.appendChild(el("summary", null, "Also changes " + there.length + (there.length === 1 ? " screen" : " screens") + ", shown under another requirement"));
    there.forEach(function (i) {
      var go = el("button", "btn ghost sm", i.called || i.screen);
      go.onclick = function () { [].forEach.call(document.querySelectorAll('.tile[aria-expanded="false"]'), function (t) { if (t.dataset.tile === i.subject) t.click(); }); [].forEach.call(document.querySelectorAll(".chg[data-screen]"), function (c) { if (c.dataset.screen === i.subject) { c.style.scrollMarginTop = "70px"; c.scrollIntoView(); } }); };
      add(p, add(el("div"), go, document.createTextNode(" under " + i.asked[0])));
    });
    return p;
  }
  function screenCard(s, stale, was) {
    var b = el("div", "chg"), h = el("div", "chg-h");
    add(h, el("b", null, s.called || s.screen), s.called ? el("code", "muted", s.screen) : null, el("span", "tag2", s.verdict === "new" ? "New screen" : s.verdict === "removed" ? "Removed" : s.dataOnly ? "Demo data" : "Changed"), el("span", "cwhy", s.verdict === "changed" ? (s.gone.length + s.came.length ? s.what.replace(/^[\d.]+% of it changed(; )?/, "") : s.what) : s.what.replace(/^(new|removed)(; )?/, "").replace(/^before: .* answered 404$/, ""))); b.appendChild(h);
    b.dataset.screen = s.subject;
    if (!s.asked.length) b.appendChild(el("div", "cwhy", s.why + "."));
    if (s.asked.length > 1) { var too = el("div", "cwhy", "Also in " + s.asked.slice(1).join(", ")); too.title = s.why; b.appendChild(too); }
    var ver = "?v=" + encodeURIComponent(s.print || s.screen);
    var ba = el("div", "ba"), whole = s.picture ? "/before-after/" + encodeURIComponent(s.picture) + ver : null;
    if (s.verdict === "new") ba.className = "ba one";
    // side by side, a wide part would shrink until it can't be read: one above the other
    else if (s.web && s.box && s.box.width > 820) ba.className = "ba wide";
    [s.before, s.after].forEach(function (f, i) {
      if (s.verdict === "new" && !i) { // nothing was there
        if (was && was.picture) { ba.className = "ba"; var oc = el("button", "crop"), og = el("img"), os = "/answered/" + was.picture; og.src = os; og.alt = (s.called || s.screen) + " when it was answered"; oc.title = "See the whole screen"; oc.onclick = function () { zoom(os, s.web); }; ba.appendChild(add(el("div"), el("div", "ba-l", "When you answered"), add(oc, og))); }
        return;
      }
      var col = add(el("div"), s.verdict === "new" ? (was && was.picture ? el("div", "ba-l", "Now") : null) : el("div", "ba-l", i ? "After" : "Before")); ba.appendChild(col);
      if (!f) { col.appendChild(el("div", "muted", s.verdict === "new" && !i ? "Not there before." : s.verdict === "removed" && i ? "Gone." : "No picture.")); return; }
      var c = el("button", "crop"), g = el("img"), src = "/before-after/" + encodeURIComponent(f) + ver;
      c.title = "See the whole screen"; g.alt = (s.called || s.screen) + (i ? " after" : " before");
      g.onload = function () { if (s.box) closeUp(c, g, s.box, s.web); };
      g.src = src; c.onclick = function () { zoom(s.web || s.verdict === "new" ? src : whole || src, s.web); }; col.appendChild(add(c, g));
    });
    if (s.dataOnly) b.appendChild(el("div", "says", "Looks as it did before when the demo data is as it was. Only something that shows with the new data could be new here."));
    [["No longer says", s.gone, "del"], ["Now says", s.came, "ins"], ["Now says, with the new demo data", s.dataCame, "span"]].forEach(function (x) {
      if (!x[1].length) return;
      var p = el("div", "says"); p.appendChild(el("span", "muted", x[0] + " "));
      var put = function (l) { p.appendChild(el(x[2], null, x[2] === "span" ? "“" + l + "”" : l)); p.appendChild(document.createTextNode(" ")); };
      var most = x[2] === "span" ? 4 : 12; x[1].slice(0, most).forEach(put);
      if (x[1].length > most) { var more = el("button", "btn ghost sm", "and " + (x[1].length - most) + " more"); more.onclick = function () { more.remove(); x[1].slice(most).forEach(put); }; p.appendChild(more); }
      b.appendChild(p);
    });
    b.appendChild(ba);
    if (was && was.picture && s.verdict !== "new") { var wb = el("button", "link cwhy", "See how it was when you answered"); wb.onclick = function () { zoom("/answered/" + was.picture, s.web); }; b.appendChild(wb); }
    if (was && !s.asks.length) b.appendChild(el("div", "cwhy", was.why + "."));
    saidBefore(b, s);
    if (stale) return b;
    function say(decision, done) { return function (note, met) { return answered(api("/api/change/screen", { subject: s.subject, print: s.print, decision: decision, note: note || undefined, met: met }), decision === "agreed" && note ? done + ". Your note is on the to-do list" : done); }; }
    b.appendChild(answerRow("s " + s.subject + s.print, s.state, s.by, say("agreed", "Agreed to " + (s.called || s.screen)), say("sent back", "Sent back to the agent"), s.asks, true));
    return b;
  }
  function usesOf(us, most) {
    var s = el("span", "uses");
    us.slice(0, most).forEach(function (u, i) {
      if (i) s.appendChild(document.createTextNode(", "));
      if (u.screen) s.appendChild(document.createTextNode("the " + u.screen + " screen, "));
      s.appendChild(el("code", null, u.path + ":" + u.line));
      if (u.still) s.appendChild(el("b", "bad", " and still named there, line " + u.still)); else if (u.still === null) s.appendChild(document.createTextNode(" (no longer)"));
    });
    if (us.length > most) s.appendChild(document.createTextNode(" and " + (us.length - most) + " more"));
    return s;
  }
  /** One endpoint: what's different in what it answers and takes, and who in the repo uses that. */
  function apiCard(a, ref) {
    var b = el("div", "chg"), h = el("div", "chg-h"); b.dataset.api = a.subject;
    add(h, el("b", "ep", a.endpoint), el("span", "tag2", a.verdict === "new" ? "New endpoint" : a.verdict === "removed" ? "Removed" : "Changed"), el("span", "cwhy", a.at + (a.source !== "code" ? ", as that file declares it" : ""))); b.appendChild(h);
    if (!a.asked.length) b.appendChild(el("div", "cwhy", a.why + "."));
    if (a.asked.length) b.appendChild(el("div", "cwhy", a.why + "."));
    if (a.shape && a.shape.length) { var sh = el("ul", "apid"); a.shape.forEach(function (t) { sh.appendChild(el("li", null, t)); }); b.appendChild(sh); }
    if (a.verdict === "changed") {
      var ul = el("ul", "apid"), all = a.changes.slice().sort(function (x, y) { return (y.users.length ? 1 : 0) - (x.users.length ? 1 : 0); }), most = 8;
      var line = function (c) { var li = el("li", c.op); add(li, el("span", null, (c.op === "gone" ? "− " : c.op === "new" ? "+ " : "~ ") + c.text)); if (c.users.length) add(li, add(el("div", "cwhy", "Read on " + ref + " by "), usesOf(c.users, 3))); return li; };
      all.slice(0, most).forEach(function (c) { ul.appendChild(line(c)); });
      if (all.length > most) { var more = el("button", "btn ghost sm", "Show " + (all.length - most) + " more"); more.onclick = function () { more.remove(); all.slice(most).forEach(function (c) { ul.appendChild(line(c)); }); }; }
      add(b, ul, more || null);
    }
    if (a.callers.length) b.appendChild(add(el("div", "cwhy", a.verdict === "removed" ? "Still called from " : "Called from "), usesOf(a.callers, 4)));
    else b.appendChild(el("div", "cwhy", a.verdict === "removed" ? "No call to it was found here." : "What calls it couldn't be read from the code: the address may be put together from parts, or the caller may be in another repo."));
    saidBefore(b, a);
    function say(decision, done) { return function (note, met) { return answered(api("/api/change/api", { subject: a.subject, print: a.print, decision: decision, note: note || undefined, met: met }), decision === "agreed" && note ? done + ". Your note is on the to-do list" : done); }; }
    b.appendChild(answerRow("a " + a.subject + a.print, a.state, a.by, say("agreed", "Agreed to " + a.endpoint), say("sent back", "Sent back to the agent"), a.asks, true));
    return b;
  }
  function diffLine(id, tag, words, why) {
    var b = el("div", "chg"), h = el("div", "chg-h"); add(h, el("span", "cid", id), el("span", "tag2", tag), why ? el("span", "cwhy", why) : null); b.appendChild(h);
    if (words.length === 2 && words[0].op === "-" && words[1].op === "+") {
      // written anew: each whole, to be read
      ["It said", "Now it says"].forEach(function (t, i) { add(b, el("div", "ba-l", t), add(el("p", "wdiff"), el(i ? "ins" : "del", "whole", words[i].t))); });
      return b;
    }
    var p = el("p", "wdiff"); words.forEach(function (x) { p.appendChild(x.op === "=" ? document.createTextNode(x.t) : el(x.op === "+" ? "ins" : "del", null, x.t)); }); b.appendChild(p);
    return b;
  }
  /** One requirement's words, before and after, with the proof there is. */
  function wordsCard(v, ref, broken, retested) {
    var r = v.req, w = el("div");
    // only what the button is about: the rest goes on waiting
    function agreeTo(ids) { return api("/api/reqs/" + r.id + "/accept", { only: ids ? ids.map(function (k) { return k === "Title" || k === "Outcome" ? k.toLowerCase() : k; }) : undefined, seen: { title: r.title, outcome: r.outcome, criteria: r.criteria.map(function (c) { return { id: c.id, text: c.text }; }) } }); }
    if (broken && broken.length) w.appendChild(el("p", "bad", broken.join(", ") + (broken.length === 1 ? " doesn't" : " don't") + " hold now: see the top of the page."));
    if (retested && retested.length) w.appendChild(el("p", "muted", retested.join(", ") + (retested.length === 1 ? "'s test was" : "' tests were") + " changed here: see the top of the page. Agree covers the new test too."));
    // agreed to before, and more came: which is which, and what differs from what was agreed
    var sinceOf = function (id) { return v.since.filter(function (x) { return x.id === id; })[0]; }, tagOf = function (id, t) { var x = sinceOf(id); return !v.since.length ? t : x ? (x.reworded ? "Reworded since you agreed" : "New since you agreed") : "Agreed before"; }, saysOf = function (c) { var x = sinceOf(c.id); return x && x.reworded ? x.words : c.words; };
    if (v.since.length) w.appendChild(el("p", "muted", "You agreed to these rules before. What's new or reworded since then: " + v.since.map(function (x) { return x.id; }).join(", ") + ". The rest is as you agreed to it."));
    v.about.forEach(function (c) { w.appendChild(diffLine(c.id, v.since.length ? tagOf(c.id) : c.words.length === 1 && c.words[0].op === "+" ? "New" : "Changed", saysOf(c))); });
    v.changed.forEach(function (c) {
      var fine = c.after.proof.length && c.after.proof.every(function (p) { return p.kind !== "test" || p.ok === true; }), ch = chipsOf(c.after);
      var b = diffLine(c.id, tagOf(c.id, c.kind === "added" ? "Added" : "Changed"), saysOf(c), fine && ch ? null : c.after.why); b.classList.add("rule");
      if (fine && ch) { var pb = el("button", "link cwhy", c.after.why); pb.title = "What proves it"; pb.setAttribute("aria-expanded", "false"); ch.hidden = true; pb.onclick = function () { ch.hidden = !ch.hidden; pb.setAttribute("aria-expanded", ch.hidden ? "false" : "true"); }; b.firstChild.appendChild(pb); }
      // screens have their pictures below; what an endpoint answered is only here
      var api1 = c.before.filter(function (p) { return p.kind === "response"; }), api2 = c.after.proof.filter(function (p) { return p.kind === "response"; });
      if (api1.length || api2.length) {
        var ba = el("div", "ba"), l = el("div"), rr = el("div");
        add(l, el("div", "ba-l", "Before"), api1.length ? proofOf({ proof: api1 }) : el("div", "muted", "Nothing captured before this change."));
        add(rr, el("div", "ba-l", "After"), api2.length ? proofOf({ proof: api2 }) : el("div", "muted", "Nothing captured yet (cis shots)."));
        b.appendChild(add(ba, l, rr));
      }
      if (ch) b.appendChild(ch);
      if (c.warn) { var wn = el("div", "banner"); wn.style.cssText = "margin:10px 0 0;font-size:13px"; wn.appendChild(el("span", null, c.warn)); b.appendChild(wn); }
      w.appendChild(b);
    });
    v.removed.forEach(function (c) { w.appendChild(diffLine(c.id, "Removed", [{ op: "-", t: c.text }])); });
    if (v.waiting.length) {
      var box = w, many0 = v.waiting.length + (v.waiting.length === 1 ? " rule" : " rules");
      if (v.changed.length + v.removed.length + v.about.length) { box = el("details", "cwhy also"); box.appendChild(el("summary", null, many0 + " already on " + ref + " that nobody has agreed to")); w.appendChild(box); }
      else w.appendChild(el("p", "muted", "Not changed here: already on " + ref + ", and nobody has agreed to it as it is now."));
      v.waiting.forEach(function (c) { box.appendChild(diffLine(c.id, "Not agreed yet", c.words)); });
      if (box !== w && r.of) {
        var olds = el("button", "btn", v.waiting.length === 1 ? "Agree to this rule from before" : "Agree to these " + v.waiting.length + " from before");
        olds.onclick = function () { olds.disabled = true; answered(agreeTo(v.waiting.map(function (c) { return c.id; })), "Agreed to " + many0 + " from before").then(null, function () { olds.disabled = false; }); };
        box.appendChild(add(el("div", "answer"), olds));
      }
    }
    if (!v.changed.length && !v.removed.length && !v.about.length && !v.waiting.length) w.appendChild(el("p", "muted", "Its words are the same as on " + ref + "."));
    else if (v.unchanged.length) w.appendChild(el("p", "muted", v.unchanged.map(function (c) { return c.id; }).join(", ") + (v.unchanged.length === 1 ? ": its words are unchanged" : ": their words are unchanged")));
    // a test changed since is a reason to be asked again
    var again = retested && retested.length, st = v.agreed && !again ? "agreed" : v.sentBack ? "sent back" : v.newAgreed && !again ? "agreed" : "open";
    if (v.sentBack) w.appendChild(el("div", "saidwas", "“" + v.sentBack.note + "”"));
    if (!r.of) { var none = el("p", "muted", "It doesn't say what it must do yet: "), go = el("a", null, "add a criterion"); go.href = "#r/" + r.id; w.appendChild(add(none, go, document.createTextNode(" to agree to it."))); return w; }
    var newN = v.changed.length + v.removed.length + v.about.length;
    if (v.waiting.length && newN) w.appendChild(el("p", "muted", (st === "agreed" ? "You've agreed to what's new here. " : "Agree covers what's new here. ") + (v.waiting.length === 1 ? "The rule from before is folded above, with a button of its own." : "The " + v.waiting.length + " rules from before are folded above, with a button of their own.")));
    w.appendChild(answerRow("r " + r.id, st, (v.agreed || v.newAgreed) && r.agreedBy ? r.agreedBy.by + " on " + r.agreedBy.at.slice(0, 10) : "", function () { return answered(agreeTo(newN && v.waiting.length ? v.changed.concat(v.removed, v.about).map(function (c) { return c.id; }) : null), "Agreed to " + r.id); }, function (note) { return answered(api("/api/reqs/" + r.id + "/sendback", { note: note }), "Sent back to the agent"); }));
    return w;
  }
  var changeAt = 0; // only the newest request draws
  var tileAt = {}, tileOpen = {}, lookedAt = {}; // which small pictures are open, and which were opened, as they are now
  var techOpen = false, oldOpen = false; // the folded parts, as they were left
  var asking = null; // what's typed as asked for, kept while the page is drawn again
  var wording = false;
  /** The change in a few plain sentences, written by the person's own Claude Code when they ask for it. */
  function inWords(v) {
    var x = v.explained, l = x.last, b = el("div", "inwords"), t = (v.tickets || []).map(function (k) { return k.title; }).filter(Boolean).join("; ");
    if (l) {
      b.appendChild(el("b", null, l.old ? "In plain words, before the latest changes" : "In plain words"));
      var ul = null;
      (l.old ? "" : l.text).split("\n").forEach(function (s) {
        s = s.replace(/\*\*/g, "").trim(); if (!s) { ul = null; return; }
        if (/^[-•] /.test(s)) { if (!ul) { ul = el("ul"); b.appendChild(ul); } ul.appendChild(el("li", null, s.slice(2))); } else { ul = null; b.appendChild(el("p", null, s)); }
      });
      if (l.old) b.appendChild(el("p", "muted", "The change is different now, so what was written isn't shown. Write it again to read about the change as it is."));
      else {
        if (l.unfound.length) b.appendChild(el("p", "warn", "Check this: it quotes words that weren't in what it was given: “" + l.unfound.join("”, “") + "”."));
        b.appendChild(el("p", "cwhy", "Written by AI from what's listed on this page. It can be wrong or miss something: what's below is what was found, and your answers go there."));
      }
    }
    var reading = v.api.state === "old"; // the page is drawn again once it's read
    var d = el(l && !l.old ? "details" : "div", "ask"), i = el("textarea", "note"), go = el("button", "btn sm", wording ? "Writing…" : reading ? "Reading the change…" : l ? "Write it again" : "Say it in plain words");
    if (d.tagName === "DETAILS") { d.open = wording; d.appendChild(el("summary", "muted", "Write it again")); }
    if (!x.claude) { if (!l) { b.appendChild(el("span", "muted", "With Claude Code installed, this page can also say the change in plain words.")); return b; } return b; }
    i.rows = 2; i.id = "asked-for"; i.value = asking !== null ? asking : l ? l.asked : t; i.oninput = function () { asking = i.value; }; i.disabled = wording; go.disabled = wording || reading;
    var lb = el("label", null, "What did you ask for? In your own words, so it can tell you what you didn't"); lb.htmlFor = i.id;
    go.onclick = function () {
      wording = true; i.disabled = go.disabled = true; go.textContent = "Writing…";
      var done = function () { wording = false; changePage(); };
      api("/api/change/explain", { asked: i.value }).then(function () { asking = null; done(); }, function (e) { done(); toast(e.message); });
    };
    add(d, lb, i, add(el("div", "send"), go, el("span", "cwhy", "Uses your own Claude account. It gets what's found on this page: the words on your screens, your rules, and names from the code. Not your code, pictures or anyone's answers.")));
    return add(b, d);
  }
  function changePage() {
    var m = $("main"), was = m.querySelector(".change") ? m.firstChild.scrollTop : 0, mine = ++changeAt;
    if (!m.querySelector(".change")) { m.innerHTML = ""; m.appendChild(add(el("div", "scroll"), add(el("div", "np change"), el("div", "muted", "Reading the change…")))); }
    fetch("/api/change").then(function (r) { return r.json(); }).then(function (v) {
      if (mine !== changeAt || location.hash.indexOf("#change") && location.hash.indexOf("#accept/")) return;
      var sc = el("div", "scroll"), w = el("div", "np change"); sc.appendChild(w);
      m.innerHTML = ""; m.appendChild(sc);
      if (v.error) { w.appendChild(el("div", "empty", v.error)); return; }
      var toBuild = v.decided.filter(function (x) { return x.todo && !x.todo.done; }), builtNow = v.decided.filter(function (x) { return x.todo && x.todo.done; }), leftBe = v.decided.filter(function (x) { return !x.answer; });
      var openApi = v.api.items.filter(function (i) { return i.state === "open"; }).length, mineN = v.open - openApi - v.openBefore - v.openOlder, firstN = v.leftOpen.filter(function (x) { return x.first; }).length, S = v.screens, A = v.api, stale = S.state !== "ready", partToo = openApi;
      var many = function (n, a) { return n + " " + a + (n === 1 ? "" : "s"); };
      var cut = function (t) { return t.length > 260 ? t.slice(0, 260).replace(/\s+\S*$/, "") + "…" : t; };
      var goTo = function (key) {
        var all = Array.prototype.slice.call(w.querySelectorAll("[data-at],[data-screen],[data-api],[data-tile]")), by1 = function (k) { return all.filter(function (x) { return x.dataset[k] === key; })[0]; }, t = by1("at") || by1("screen") || by1("api"), small = by1("tile");
        if (!t && small) { small.click(); return; } // opens it, and goes there
        if (!t) return; for (var d = t; d && d !== w; d = d.parentNode) if (d.tagName === "DETAILS") d.open = true; t.scrollIntoView(); };
      add(w, add(el("div", "title"), el("h1", null, v.base.branch && v.base.ref.split(" ")[0] === v.base.branch ? "What changed on " + v.base.branch : "What this change does")), el("p", "muted", (v.base.branch && v.base.ref.split(" ")[0] === v.base.branch ? "Compared with " + v.base.ref : (v.base.branch && v.base.branch !== "HEAD" ? "“" + v.base.branch + "”, compared" : "Compared") + " with the app without it (" + v.base.ref + ")") + (v.open || v.settle.length ? "" : " · nothing waiting for an answer")), v.open ? add(el("details", "muted saved"), el("summary", null, "Your answers are saved on this computer, under the name " + v.as + ". Nobody else sees them yet"), el("p", null, "They reach others with the change itself. For whoever sends it on: they're files in reqs/agreed/ and in the requirements, so commit those with the code. The name is the one git has here.")) : null);
      var settle = el("div", "settle"), rest = [mineN ? mineN + " to agree to" : "", v.leftOpen.length > firstN ? many(v.leftOpen.length - firstN, "question") + " left open" : "", D.journeys && D.journeys.open ? many(D.journeys.open, "journey") + " to look at, under Journeys" : "", partToo ? partToo + " for an engineer" : "", v.openBefore + v.openOlder ? "older rules in " + many(v.openBefore + v.openOlder, "requirement") : ""].filter(Boolean);
      var forYou = v.settle.filter(function (x) { return x.who === "you"; }), building = v.settle.filter(function (x) { return x.who === "builder"; });
      var settleList = function (title, some) { if (title) settle.appendChild(add(el("div"), el("b", null, title))); if (!some.length) return; var sl = el("ol"); some.forEach(function (x) { var li = el("li"), b = el("button", "link", x.what); b.onclick = function () { goTo(x.at); }; sl.appendChild(add(li, b)); }); settle.appendChild(sl); };
      if (v.back.length) {
        settle.appendChild(add(el("div"), el("b", null, "Back for you to check")));
        var bl = el("ol"); v.back.forEach(function (x) { var li = el("li"), b = el("button", "link", x.name); b.onclick = function () { goTo(x.at); }; add(li, b, el("span", "muted", " " + x.why + ".")); x.asked.forEach(function (t) { li.appendChild(el("div", "saidwas", "“" + cut(t) + "”")); }); bl.appendChild(li); }); settle.appendChild(bl);
      }
      settleList(forYou.length ? "Before it goes out, settle " + (forYou.length === 1 ? "this" : "these " + forYou.length) : building.length ? (v.back.length ? "Nothing else here" : "Nothing here") + " is left for you to settle before it goes out" : (v.back.length ? "Nothing else here" : "Nothing here") + " is marked as having to be settled before it goes out", forYou);
      if (building.length) settleList("Not finished yet, for whoever builds it", building);
      if (rest.length) settle.appendChild(el("div", "cwhy", "Also waiting: " + rest.join(", ") + ". " + "Nobody marked those as having to come first, and this page doesn't stop a release while they wait."));
      w.appendChild(settle);
      w.appendChild(inWords(v));
      if (v.tickets) {
        var asked = el("p", "muted"); asked.id = "asked-in"; asked.appendChild(document.createTextNode(v.tickets.length ? "Asked for in " : "No ticket is named for this change."));
        v.tickets.forEach(function (t, i) {
          if (i) asked.appendChild(document.createTextNode(", "));
          var a = el(t.url && /^https?:/.test(t.url) ? "a" : "span", null, t.key + (t.title ? " " + t.title : "")); if (a.tagName === "A") { a.href = t.url; a.target = "_blank"; a.rel = "noopener"; } asked.appendChild(a);
        });
        w.appendChild(asked);
      }
      // in short: what changed, the most first, each a click away
      var loose = S.items.filter(function (i) { return !i.asked.length; }), looseApi = A.items.filter(function (i) { return !i.asked.length && !i.refuses; }), refuse = A.items.filter(function (i) { return !i.asked.length && i.refuses; });
      var part = A.items.filter(function (i) { return i.asked.length; }), partOpen = part.filter(function (i) { return i.state === "open"; }).length, existing = v.stored.filter(function (x) { return x.existing; }).length;
      var screensOf = function (id) { return S.items.filter(function (i) { return i.asked[0] === id; }).length; };
      var ruleCount = function (x) { return x.changed.length + x.removed.length + x.about.length; }; // what was already there comes last
      var techSays = [v.stored.length ? (existing ? "changes data that's already stored" : many(v.stored.length, "new table") + ", nothing already stored changes") : "", v.setup ? many(v.setup.tests.length, "test") + " to look at" : "", part.length ? many(part.length, "endpoint") + (partOpen ? ", " + partOpen + " to answer" : "") : ""].filter(Boolean).join(" · ");
      var words = v.words.slice().sort(function (x, y) { return (x.agreed ? 1 : 0) - (y.agreed ? 1 : 0) || ruleCount(y) - ruleCount(x); });
      var old = words.filter(function (x) { return !x.agreed && !ruleCount(x); }), told = words.filter(function (x) { return old.indexOf(x) < 0; });
      var wordOf = function (id) { return v.words.filter(function (x) { return x.req.id === id; })[0]; };
      var ruleText = function (c) { return c.words.map(function (p) { return p.op === "-" ? "" : p.t; }).join(""); };
      var missed = v.shared.reduce(function (a, x) { return a.concat(x.tried || !x.since ? [] : x.missed); }, []).filter(function (t, i, all) { return all.indexOf(t) === i; });
      var by = v.by, asks = by ? by.asks : [], under = function (n) { return S.items.filter(function (i) { return by.screens[i.subject] && by.screens[i.subject].ask === n; }); };
      var askOfOpen = function (x) { return by ? by.open[x.req + "\t" + x.text] : undefined; }, openOf = function (n) { return v.leftOpen.filter(function (x) { return !x.first && askOfOpen(x) === n; }); };
      var short = el("ul", "short"), jump = function (name, says, key) { var li = el("li"), b = el("button", "link", name); b.onclick = function () { goTo(key); }; short.appendChild(add(li, b, el("span", "muted", " " + says))); return li; };
      var standing = function (a, n) {
        var ws = a.reqs.map(wordOf).filter(function (x) { return x && old.indexOf(x) < 0; }), all = ws.length + under(n).length, sent = ws.filter(function (x) { return x.sentBack; }).length + under(n).filter(function (i) { return i.state === "sent back"; }).length;
        var left = ws.filter(function (x) { return !x.agreed && !x.newAgreed && !x.sentBack; }).length + under(n).filter(function (i) { return i.state === "open"; }).length;
        return [left === all ? "" : left ? left + " of " + all + " still to agree to" : sent ? "" : "✓ agreed", sent ? sent + " sent back" : ""].filter(Boolean).join(" · ");
      };
      var sayRules = function (li, cs) { cs.slice(0, 2).forEach(function (c) { li.appendChild(el("div", "cwhy", "New: " + cut(ruleText(c)))); }); };
      if (asks.length) {
        var mineToo = asks.filter(function (a) { return a.decided; }).length; w.appendChild(el("p", null, (asks.length - mineToo) + (asks.length - mineToo === 1 ? " thing was" : " things were") + " asked for" + (mineToo ? ", and " + (mineToo === 1 ? "one part comes" : mineToo + " parts come") + " from what you decided since" : "") + ":"));
        asks.forEach(function (a, n) {
          var cs = a.reqs.concat(a.also.map(function (y) { return y.req; })).reduce(function (all, id) { var x = wordOf(id), y = a.also.filter(function (z) { return z.req === id; })[0]; return all.concat(x ? x.changed.filter(function (c) { return !y || y.criteria.indexOf(c.id) >= 0; }) : []); }, []), sc = under(n).length;
          var added = cs.filter(function (c) { return c.kind === "added"; });
          sayRules(jump(a.title, [added.length ? many(added.length, "new rule") : "", cs.length > added.length ? many(cs.length - added.length, "rule") + " reworded" : "", sc ? many(sc, "screen") : "", openOf(n).length ? many(openOf(n).length, "question") + " for you" : "", a.decided ? "from what you decided" : "", standing(a, n)].filter(Boolean).join(" · "), "ask" + n), added);
        });
        if (v.tried.length || v.shared.length || under(-1).length) jump("How they meet", [under(-1).length ? many(under(-1).length, "screen") : "", v.tried.length ? many(v.tried.length, "test") + " tried them together" : "no test tries them together", missed.length ? "not tried together: " + missed.join(", ") : ""].filter(Boolean).join(" · "), "meet");
      } else if (told.length + v.built.length > 1) {
        told.forEach(function (x) {
          var n = function (k) { return x.changed.filter(function (c) { return c.kind === k; }).length; }, sc = screensOf(x.req.id);
          sayRules(jump(x.req.title, [n("added") ? many(n("added"), "new rule") : "", n("changed") ? many(n("changed"), "rule") + " reworded" : "", x.removed.length ? many(x.removed.length, "rule") + " removed" : "", sc ? many(sc, "screen") : "", x.agreed || x.newAgreed ? "words agreed" : x.sentBack ? "sent back" : "words waiting for you"].filter(Boolean).join(" · "), x.req.id), x.changed.filter(function (c) { return c.kind === "added"; }));
        });
      }
      if (short.childNodes.length) {
        v.built.forEach(function (b) { var sc = screensOf(b.id); if (sc) jump(b.title, "agreed before, built here · " + many(sc, "screen"), b.id); });
        if (refuse.length) jump("Now also refused", many(refuse.length, "thing") + " people could do before, for a reason no rule here gives", "refuse");
        if (asks.length && looseApi.length) jump(many(looseApi.length, "endpoint") + (looseApi.length === 1 ? " changes" : " change") + " that no rule here covers", "for an engineer", "tech");
        if (techSays) jump("For an engineer", techSays, "tech");
        if (v.stored.length && !existing) short.lastChild.appendChild(el("div", "cwhy", "If it has to be taken back: nothing already stored was changed, so the code from before should still run on the same data (try that on a copy first). What was saved in the new tables stays there, unused."));
        if (v.decided.length) jump("What you decided", [toBuild.length ? toBuild.length + " not built yet" : "", builtNow.length ? builtNow.length + " built" : "", leftBe.length ? leftBe.length + " left as " + (leftBe.length === 1 ? "it is" : "they are") : ""].filter(Boolean).join(" · "), "decided");
        if (old.length) jump("From before this change", many(old.length, "requirement") + " nobody has agreed to", "old");
        w.appendChild(short);
      }
      // where the pictures stand, and a way to take them
      var sh = v.shooting, bar = el("div", "banner" + (sh.error ? " red" : "")), acts = el("span", "acts");
      if (sh.running) { bar.id = "shooting"; add(bar, el("span", "live", "Taking the pictures"), el("span", "muted", sh.say)); w.appendChild(bar); }
      else if (stale && (S.touched || S.items.length)) {
        var msg = el("span", null, sh.error ? "The pictures couldn't be taken. " : (S.why + (S.state === "stale" ? " Take them again to answer." : S.state === "unset" ? " In Claude Code, ask for before and after pictures: it works out how." : " Take them to see what changed.")));
        bar.appendChild(msg);
        if (sh.error) { var pre = el("pre", "shoterr", sh.error); bar.appendChild(pre); }
        if (S.state !== "unset") { var go = el("button", "btn primary sm", S.items.length || sh.error ? "Take them again" : "Take the pictures"); go.onclick = function () { go.disabled = true; api("/api/change/shoot", {}).then(changePage, function (e) { go.disabled = false; toast(e.message); }); }; acts.appendChild(go); bar.appendChild(acts); }
        w.appendChild(bar);
      }
      function section(title, sub, cls, key) { var h = el("h2", "grp" + (cls ? " " + cls : ""), title); if (key) h.dataset.at = key; w.appendChild(h); if (sub) w.appendChild(el("p", "muted", sub)); }
      // "POST /api/items/[id]/on-us" → "on us": the last part of the address that's a word
      function doing(e) { return (e.split(" ")[1].split("/").filter(function (x) { return x && !/^[:\[{<]/.test(x); }).pop() || e).replace(/[-_]/g, " "); }
      function openCard(x) {
        var c = add(el("div", "chg"), el("div", null, x.says), el("div", "cwhy", x.title));
        var row = el("div", "answer"), what = el("input", "note"), send = el("button", "btn", "Send"), leave = el("button", "btn ghost", "Leave it as it is");
        what.placeholder = "What should happen? The agent gets it as its next instruction"; what.setAttribute("aria-label", "What should happen: " + x.says);
        var say = function (text, done) { send.disabled = leave.disabled = true; answered(api("/api/reqs/" + x.req + "/open", { item: x.text, answer: text }), done); };
        send.onclick = function () { if (!what.value.trim()) { what.focus(); return; } say(what.value.trim(), "Saved for the agent to build"); };
        leave.onclick = function () { say("", "Left as it is"); };
        return add(c, add(row, send, leave, what));
      }
      function openList(some, title, sub) { if (!some.length) return; add(w, el("h3", "part", title), sub ? el("p", "muted", sub) : null); some.forEach(function (x) { w.appendChild(openCard(x)); }); }
      /** Screens where exactly the same words changed are one thing to look at: the first is shown, the others are a click away. */
      function putScreens(items) {
        var seen = {}, tiny = items.filter(function (i) { return i.verdict === "changed" && /^less than/.test(i.what); });
        var heads = items.filter(function (i) { return tiny.indexOf(i) < 0; }).filter(function (i) {
          var k = i.verdict === "changed" && !i.dataOnly && !i.dataCame.length && i.gone.length + i.came.length ? JSON.stringify([i.gone, i.came]) : null;
          if (k && seen[k]) { seen[k].push(i); return false; }
          if (k) seen[k] = [];
          return true;
        });
        var rest = Object.keys(seen).filter(function (k) { return seen[k].length; }).map(function (k) { return folded("The same words changed on " + many(seen[k].length, "more screen"), seen[k]); });
        if (heads.length > 2) w.appendChild(tiles(heads)); else heads.forEach(function (i) { w.appendChild(shown(i)); });
        rest.forEach(function (d) { w.appendChild(d); });
        if (tiny.length) w.appendChild(folded(many(tiny.length, "screen") + " barely changed", tiny));
      }
      function shown(i) {
        var its = codeUnder("s " + i.subject, v.code, v.code.screens[i.subject]);
        var c = screenCard(i, stale, v.back.filter(function (x) { return x.kind === "screen" && x.at === i.subject; })[0]), at = by && by.screens[i.subject];
        if (at && at.too.length) c.insertBefore(el("div", "cwhy", "Also changed by “" + at.too.map(function (n) { return asks[n].title; }).join("” and “") + "”"), c.children[1] || null);
        if (its) c.appendChild(its);
        return c;
      }
      /** Many screens, small: each opens below, where it's answered. */
      function tiles(items) {
        // answered ones stay where they were
        items.forEach(function (i) { if (!(i.subject in tileAt)) tileAt[i.subject] = Object.keys(tileAt).length; });
        items = items.slice().sort(function (x, y) { return tileAt[x.subject] - tileAt[y.subject]; });
        var box = el("div"), g = el("div", "tiles"), open = el("div"), said = el("span", "muted");
        var count = function () { var left = items.filter(function (i) { return i.state === "open"; }), seen = left.filter(function (i) { return lookedAt[i.subject + i.print]; }).length; said.textContent = "You've opened " + (seen ? seen : "none") + " of them"; };
        items.forEach(function (i) {
          var t = el("button", "tile" + (i.state === "open" ? "" : " done")), pic = el("span", "tpic"), f = i.after || i.before, name = i.called || i.screen, card = null;
          if (f) { var im = el("img"); im.loading = "lazy"; im.alt = ""; im.onload = function () { if (i.box) im.style.objectPosition = "0 " + Math.min(100, Math.max(0, Math.round((i.box.y - 40) / Math.max(1, im.naturalHeight - im.naturalWidth * 0.62) * 100))) + "%"; }; im.src = "/before-after/" + encodeURIComponent(f) + "?v=" + encodeURIComponent(i.print || i.screen); pic.appendChild(im); } else pic.appendChild(el("span", "muted", "No picture"));
          var now = i.came.concat(i.dataCame)[0];
          add(t, pic, el("b", null, name), el("span", "cwhy", (i.verdict === "new" ? "New screen" : i.verdict === "removed" ? "Removed" : i.dataOnly ? "Demo data" : "Changed") + (i.state === "open" ? "" : i.state === "agreed" ? " · agreed" : " · sent back")), now && i.verdict === "changed" ? el("span", "cwhy", "Now says “" + (now.length > 70 ? now.slice(0, 70).replace(/\s+\S*$/, "") + "…" : now) + "”") : null);
          t.dataset.tile = i.subject; t.title = "Open it to see and answer it";
          var put = function (on) { tileOpen[i.subject] = on; t.setAttribute("aria-expanded", on ? "true" : "false"); if (on && !card) { card = shown(i); lookedAt[i.subject + i.print] = 1; open.appendChild(card); } else if (!on && card) { card.remove(); card = null; } count(); };
          t.onclick = function () { put(!card); if (card) { card.style.scrollMarginTop = "20px"; card.scrollIntoView(); } };
          g.appendChild(t); put(!!tileOpen[i.subject]);
        });
        add(box, g);
        var left = items.filter(function (i) { return i.state === "open"; });
        if (left.length > 1 && !stale) { var all = agreeAll(left); box.appendChild(add(el("div", "answer"), all, said)); }
        return add(box, open);
      }
      function agreeAll(left) {
        var all = el("button", "btn", "Agree to all " + left.length);
        all.onclick = function () { all.disabled = true; answered(left.reduce(function (p, i) { return p.then(function () { return api("/api/change/screen", { subject: i.subject, print: i.print, decision: "agreed" }); }); }, Promise.resolve()), "Agreed to " + left.length + " screens"); };
        return all;
      }
      /** Screens a click away, with one answer for them all. */
      function folded(title, items) {
        var d = el("details", "cwhy also"), says = items.reduce(function (a, i) { return a.concat(i.came); }, []).filter(function (t, n, all) { return all.indexOf(t) === n; });
        d.appendChild(el("summary", null, title + ": " + items.map(function (i) { return i.called || i.screen; }).join("; ") + (says.length ? ". Now " + (items.length === 1 ? "says" : "say") + " “" + cut(says.slice(0, 3).join("” “")) + "”" : "")));
        var left = items.filter(function (i) { return i.state === "open"; });
        if (left.length > 1 && !stale) {
          var all = agreeAll(left);
          d.appendChild(add(el("div", "answer"), all));
        }
        items.forEach(function (i) { d.appendChild(shown(i)); });
        return d;
      }
      var jMoved = S.journeys.filter(function (j) { return j.stops || j.steps.some(function (s) { return s.how !== "same"; }); }).sort(function (a, b) { return (b.stops && b.stops.now ? 1 : 0) - (a.stops && a.stops.now ? 1 : 0); });
      if (jMoved.length) {
        var jst = jMoved.filter(function (j) { return j.stops && j.stops.now; }).length;
        section(jst ? (jst === 1 ? "A journey can't be finished now" : jst + " journeys can't be finished now") : "Journeys this changes", "What people do from start to finish, clicked through before and after.", jst ? "red" : null, "journeys");
        journeyChanges(w, jMoved);
      }
      if (v.broken.length) {
        var kind = function (b) { return b.retested ? 1 : b.fresh ? 2 : 0; };
        v.broken.slice().sort(function (x, y) { return kind(x) - kind(y); }).forEach(function (b, n, all) {
          if (!n || kind(all[n - 1]) !== kind(b)) section(["Agreed, and doesn't hold now", "Agreed, and the test for it was changed", "Written here, and doesn't work yet"][kind(b)], b.retested ? "A test is an automatic check that a rule is kept. This rule passes only the changed one. If it's still kept, agree to the requirement again, further down; if not, send it back." : null, "bad", ["broken", "retested", "fresh"][kind(b)]);
          var a = el("a", null, b.req + " " + b.title); a.href = "#r/" + b.req; 
          var c = add(el("div", "chg"), add(el("div", "chg-h"), a), el("div", null, b.why)); b.because.forEach(function (t) { c.appendChild(el("div", "cwhy", t)); });
          b.tests.forEach(function (t) {
            c.appendChild(el("div", "cwhy", t.says));
            var td = el("details", "cwhy also"), pre = el("pre", "tdiff"); td.appendChild(el("summary", null, "See the code of the test"));
            t.was.forEach(function (l) { pre.appendChild(el("del", null, "− " + l)); }); t.now.forEach(function (l) { pre.appendChild(el("ins", null, "+ " + l)); });
            c.appendChild(add(td, pre));
          }); if (b.unagreed) c.appendChild(el("div", "cwhy", b.unagreed));
          var row = el("div", "answer"), what = el("input", "note"), no = el("button", "btn", "Not this"), lk = b.retested ? el("button", "btn ghost", "Go to its Agree button") : el("a", "btn ghost", "It's meant to change"); if (b.retested) lk.onclick = function () { goTo(b.req); }; else lk.href = "#r/" + b.req; lk.title = "See the requirement: change its words, or agree to the new test";
          what.placeholder = "What's wrong? The agent gets it as its next instruction"; what.value = b.retested ? "" : (b.fresh ? "Doesn't work yet: " : "Agreed before and broken here: ") + b.why; what.setAttribute("aria-label", "What's wrong");
          no.onclick = function () { if (!what.value.trim()) { what.focus(); return; } no.disabled = true; answered(api("/api/reqs/" + b.req + "/sendback", { note: what.value.trim() }), "Sent back to the agent"); };
          w.appendChild(add(c, add(row, no, lk, what))); });
      }
      if (existing) { section("This changes data that's already stored", null, null, "stored"); w.appendChild(el("p", null, "Putting the old code back doesn't undo it. Before it goes out, ask whether it was tried on a copy of the real data. What it does is under For an engineer, below.")); }
      var firsts = v.leftOpen.filter(function (x) { return x.first; }), later = v.leftOpen.filter(function (x) { return !x.first; });
      if (firsts.length) { section("Decide before it goes out", "Whoever built it says these would hurt people who already use it.", "bad", "first"); firsts.forEach(function (x) { w.appendChild(openCard(x)); }); }
      var unplaced = later.filter(function (x) { return askOfOpen(x) === undefined; });
      if (unplaced.length) { section("Left open for you", firsts.length ? "These can wait: it works as each one says until you answer." : "What came up while this was built, and wasn't decided."); unplaced.forEach(function (x) { w.appendChild(openCard(x)); }); }
      if (refuse.length) {
        section("Now also refused", "What people could do before, and is now turned down in some cases. No rule here says so.", null, "refuse");
        var bySays = {}; refuse.forEach(function (i) { var k = i.refuses.join("” or “"); (bySays[k] = bySays[k] || []).push(i); });
        Object.keys(bySays).forEach(function (k) {
          var c = el("div", "chg"), d = el("details", "cwhy also"), some = bySays[k], open1 = some.filter(function (i) { return i.state === "open"; });
          add(c, el("div", null, k ? "“" + k + "”" : "Its words couldn't be read."), el("div", "cwhy", some.map(function (i) { return doing(i.endpoint); }).join(", ")));
          if (open1.length > 1) { var all = el("button", "btn", "Agree to all " + open1.length); all.onclick = function () { all.disabled = true; answered(open1.reduce(function (p, i) { return p.then(function () { return api("/api/change/api", { subject: i.subject, print: i.print, decision: "agreed" }); }); }, Promise.resolve()), "Agreed to " + open1.length + " endpoints"); }; c.appendChild(add(el("div", "answer"), all)); }
          d.appendChild(el("summary", null, some.length === 1 ? "Answer it, or see where it is in the code" : "One by one")); some.forEach(function (i) { d.appendChild(apiCard(i, v.base.ref)); }); w.appendChild(add(c, d));
        });
      }
      if (v.decided.length) {
        section("What you decided", toBuild.length ? "The agent builds from this list: ask it to go on. Each stays here until a rule says it and a test proves that rule." : null, null, "decided");
        var decidedCard = function (x) {
          var again = el("button", "btn ghost sm", "Ask me again"), c = el("div", "chg");
          again.onclick = function () { again.disabled = true; answered(api("/api/reqs/" + x.req + "/open", { item: x.question, again: true }), "It's open again"); };
          return add(c, el("div", "cwhy", x.question), el("div", null, x.answer || "Left as it is."), x.says.length ? add(el("div", "cwhy"), el("span", null, x.todo && x.todo.done ? "Now the rule, with a test that passes: " : "The rule for it, not proved yet: "), el("span", null, x.says.map(function (t) { return "“" + t + "”"; }).join(" "))) : null, add(el("div", "cwhy", x.by + ", " + x.at + (x.rules.length ? " · " + x.rules.map(function (t) { return t.indexOf("/") > 0 ? t : x.req + "/" + t; }).join(", ") : "") + " "), again));
        };
        toBuild.forEach(function (x) { w.appendChild(decidedCard(x)); });
        [[builtNow, " built"], [leftBe, " left as " + (leftBe.length === 1 ? "it is" : "they are")]].forEach(function (p) { if (!p[0].length) return; var d = el("details", "cwhy also"); d.appendChild(el("summary", null, p[0].length + p[1])); p[0].forEach(function (x) { d.appendChild(decidedCard(x)); }); w.appendChild(d); });
      }
      if (loose.length || (looseApi.length && !asks.length)) { section(S.opened ? "Nobody asked for this" : "Not part of a changed requirement"); putScreens(loose); if (!asks.length) looseApi.forEach(function (i) { w.appendChild(apiCard(i, v.base.ref)); }); }
      // drawn differently, and every rule that covers it was there before: never only inside a fold
      var oldIds = old.map(function (x) { return x.req.id; }), oldScreens = S.items.filter(function (i) { return oldIds.indexOf(i.asked[0]) >= 0 && !(by && by.screens[i.subject]); });
      if (oldScreens.length) { section("Changed, under words from before this change", "What asks for these screens isn't new here, and nobody has agreed to it."); putScreens(oldScreens); }
      function idsOf(f) { return v.broken.filter(f).reduce(function (a, b) { return a.concat(b.ids); }, []); }
      function reqPart(x, items, head) {
        var changedTests = idsOf(function (b) { return b.retested && b.req === x.req.id; }), asksFirst = x.agreed || x.newAgreed ? [] : firsts.filter(function (o) { return o.req === x.req.id; });
        if (head) { var h = el("h3", "part", x.req.title); h.dataset.at = x.req.id; h.appendChild(el("span", "muted", " " + x.req.id + " · " + (x.req.of ? testedSays(x.req, changedTests) : "New"))); w.appendChild(h); }
        else section(x.req.id + " " + x.req.title, (x.req.of ? testedSays(x.req, changedTests) : "New") + (x.agreed || x.newAgreed ? "" : " · its words are waiting for you"), null, x.req.id);
        x.twice.forEach(function (t) { w.appendChild(el("div", "banner", t)); });
        x.elsewhere.forEach(function (e) {
          var bn = el("div", "banner"), tx = el("div", null, e.line); bn.appendChild(tx); bn.style.display = "block";
          if (e.changes.length) {
            var dt = el("details"); dt.appendChild(el("summary", "muted", "What it says there"));
            e.changes.forEach(function (c) { add(dt, el("div", "ba-l", c.id + (c.number ? ", a different one with the same number" : c.clash ? ", changed here too" : "")), el("p", "wdiff", c.now === null ? "Removed." : c.now)); });
            bn.appendChild(dt);
          }
          w.appendChild(bn);
        });
        asksFirst.forEach(function (o) { w.appendChild(el("div", "banner", "Still to decide, at the top: “" + cut(o.says) + "” The rules here are as it works now. Answer it before you agree to them.")); });
        var soon = toBuild.filter(function (o) { return o.req === x.req.id; }), back = S.items.filter(function (i) { return i.state === "sent back" && i.asked.indexOf(x.req.id) >= 0; });
        if (!x.agreed && !x.newAgreed && soon.length + back.length) w.appendChild(el("div", "banner", [soon.length ? (soon.length === 1 ? "Something you decided about this isn't" : soon.length + " things you decided about this aren't") + " built yet, so these rules may still change." : "", back.length ? "You sent back " + back.map(function (i) { return i.called || i.screen; }).join("; ") + ", which these rules are about." : "", "You can agree now, and you'll be asked again about any rule that changes."].filter(Boolean).join(" ")));
        var its = codeUnder(x.req.id, v.code, v.code.reqs[x.req.id]);
        w.appendChild(wordsCard(x, v.base.ref, idsOf(function (b) { return !b.retested && b.req === x.req.id; }), changedTests));
        putScreens(items);
        if (its) w.appendChild(its);
      }
      var shownReqs = {};
      asks.forEach(function (a, n) {
        section(a.title, null, null, "ask" + n);
        openList(openOf(n), "Left open for you", "It works as each one says until you answer.");
        var mine = under(n);
        a.reqs.forEach(function (id) { var x = wordOf(id); if (!x || old.indexOf(x) >= 0) return; shownReqs[id] = 1; reqPart(x, mine.filter(function (i) { return by.screens[i.subject].req === id; }), true); });
        a.also.forEach(function (y) {
          var x = wordOf(y.req); if (!x) return;
          x.changed.filter(function (c) { return y.criteria.indexOf(c.id) >= 0; }).forEach(function (c) { w.appendChild(add(el("div", "chg"), el("div", null, ruleText(c)), el("div", "cwhy", c.id + " of " + x.req.title + ", which you agree to as a whole under “" + (asks.filter(function (o) { return o.reqs.indexOf(y.req) >= 0; })[0] || {}).title + "”"))); });
        });
        putScreens(mine.filter(function (i) { return !by.screens[i.subject].req; }));
      });
      var joined = later.filter(function (x) { return askOfOpen(x) === -1; });
      var met = asks.length ? under(-1) : [];
      if (asks.length && (v.tried.length || v.shared.length || joined.length || met.length)) {
        section("How they meet", "Each was built by itself. This is what happens when more than one applies.", null, "meet");
        if (met.length) { w.appendChild(el("h3", "part", "Screens")); putScreens(met); }
        if (v.tried.length) {
          add(w, el("h3", "part", "Tried together"));
          var list = el("ul", "tried"); w.appendChild(list);
          v.tried.forEach(function (t) { list.appendChild(add(el("li"), el("span", null, t.name), el("span", t.status === "fail" ? "bad" : "muted", t.status === "pass" ? " · passes" : t.status === "fail" ? " · fails" : t.status ? " · skipped" : " · not run yet"))); });
        }
        if (v.notCommitted.length) w.appendChild(el("p", "muted", v.notCommitted.join(", ") + (v.notCommitted.length === 1 ? " has" : " have") + " changes that aren't committed. What's tried together there is counted once they are."));
        openList(joined, "Left open for you", "It works as each one says until you answer.");
        if (v.shared.length) add(w, el("h3", "part", "Code that more than one of them changed"));
      }
      if (v.shared.length) {
        if (!asks.length) section("Two features changed the same code", "Each was written by itself. Say what should happen when both apply, if it matters.");
        var fineToo = [];
        v.shared.slice().sort(function (x, y) { return (x.tried ? 1 : 0) - (y.tried ? 1 : 0); }).forEach(function (x) {
          var c = add(el("div", "chg"), add(el("div"), el("b", null, x.sides[0].name), el("span", null, " and "), el("b", null, x.sides[1].name)), el("div", "cwhy", x.line), add(el("details", "cwhy also"), el("summary", null, "The code"), el("code", "muted", x.fns.map(function (f) { return f.name + " " + f.at; }).join(", "))));
          if (x.tried || !x.since) { fineToo.push(c); return; }
          var row = el("div", "answer"), what = el("input", "note"), no = el("button", "btn", "Send");
          what.placeholder = (x.missed.length ? "What should " + x.missed.join(", ") + " do when both apply?" : "What should happen when both apply?") + " The agent gets it as its next instruction"; what.setAttribute("aria-label", "What should happen when both apply");
          no.onclick = function () { if (!what.value.trim()) { what.focus(); return; } no.disabled = true; answered(api("/api/reqs/" + x.sides[0].id + "/sendback", { note: "Where it meets " + x.sides[1].name + " (" + x.fns.map(function (f) { return f.name; }).join(", ") + "): " + what.value.trim() }), "Sent to the agent"); };
          w.appendChild(add(c, add(row, no, what)));
        });
        if (fineToo.length) { var ft = el("details", "cwhy also"); ft.appendChild(el("summary", null, many(fineToo.length, "pair") + (fineToo.length === 1 ? " that tests try together, or that was" : " that tests try together, or that were") + " built one on the other")); fineToo.forEach(function (c) { ft.appendChild(c); }); w.appendChild(ft); }
      }
      if (v.meet.length) {
        section("Nobody has tried these together", "Two features that are new here: one reads what the other saves, and no test was found that uses the second after the first. Say what should happen, if it matters.");
        var step = doing;
        v.meet.forEach(function (m) {
          var c = add(el("div", "chg"), add(el("div", null, "First "), el("b", null, step(m.first)), el("span", null, " (" + m.reqs[0].title + "), then "), el("b", null, step(m.then)), el("span", null, " (" + m.reqs[1].title + ")")), el("code", "muted", m.first + ", then " + m.then));
          var row = el("div", "answer"), what = el("input", "note"), no = el("button", "btn", "Send");
          what.placeholder = "What should happen? The agent gets it as its next instruction"; what.setAttribute("aria-label", "What should happen");
          no.onclick = function () { if (!what.value.trim()) { what.focus(); return; } no.disabled = true; answered(api("/api/reqs/" + m.reqs[1].id + "/sendback", { note: "After " + m.first + ", " + m.then + ": " + what.value.trim() }), "Sent to the agent"); };
          w.appendChild(add(c, add(row, no, what)));
        });
      }
      if (v.values.length) {
        section("Values that changed in the code", "Limits, prices, times and switches. They may not show on any screen.");
        v.values.forEach(function (x) {
          var c = el("div", "chg"), h = el("div", "chg-h");
          add(h, el("b", null, x.name || x.line), el("span", null, x.was + " → " + x.now)); add(c, h, x.used ? el("div", "muted", "Used by " + x.used + ".") : null, el("code", "muted", x.path + ":" + x.at)); w.appendChild(c);
          if (!x.reqs.length) return;
          var row = el("div", "answer"), what = el("input", "note"), no = el("button", "btn", "Not this");
          what.placeholder = "What should it be? The agent gets it as its next instruction"; what.setAttribute("aria-label", "What's wrong");
          no.onclick = function () { if (!what.value.trim()) { what.focus(); return; } no.disabled = true; answered(api("/api/reqs/" + x.reqs[0].id + "/sendback", { note: (x.name || x.line) + " is " + x.now + ", was " + x.was + ": " + what.value.trim() }), "Sent back to the agent"); };
          c.appendChild(add(row, no, what));
        });
      }
      told.forEach(function (x) { if (shownReqs[x.req.id]) return; reqPart(x, S.items.filter(function (i) { return i.asked[0] === x.req.id && !(by && by.screens[i.subject]); })); if (!by) add(w, alsoShown(S.items, x.req.id)); });
      v.built.forEach(function (b) {
        if (!S.items.some(function (i) { return i.asked[0] === b.id; })) return; // only endpoints: below, with the rest
        section(b.id + " " + b.title, "Agreed before, built here · " + provedText(b), null, b.id);
        putScreens(S.items.filter(function (i) { return i.asked[0] === b.id; }));
        add(w, alsoShown(S.items, b.id));
      });
      if (old.length) {
        var was0 = el("details", "tech"), os = el("summary"); was0.dataset.at = "old"; add(os, el("b", null, "From before this change"), el("span", "muted", " " + many(old.length, "requirement") + " nobody has agreed to. This change leaves their words as they are.")); was0.appendChild(os);
        was0.open = oldOpen; was0.ontoggle = function () { oldOpen = was0.open; };
        var page0 = w; page0.appendChild(was0); w = was0;
        old.forEach(function (x) { reqPart(x, [], true); });
        w = page0;
      }
      if (v.stored.length || part.length || v.setup || (asks.length && looseApi.length)) {
        var tech = el("details", "tech"), sum = el("summary"); tech.dataset.at = "tech"; tech.open = techOpen; tech.ontoggle = function () { techOpen = tech.open; };
        add(sum, el("b", null, "For an engineer"), el("span", "muted", " " + techSays)); tech.appendChild(sum); w.appendChild(tech);
        if (v.setup) {
          add(tech, el("h3", null, "Tests that pass only with a changed setup"), el("p", "muted", v.setup.line));
          v.setup.tests.forEach(function (t) { tech.appendChild(add(el("div", "chg"), el("div", null, t.name), t.said ? el("div", "cwhy", "It stopped at: " + t.said) : null)); });
        }
        if (v.stored.length) {
          add(tech, el("h3", null, "What's stored changes"), el("p", "muted", existing ? "This touches tables that already hold data. Try it on a copy first." : "New tables only: nothing already stored changes."));
          v.stored.forEach(function (x) { tech.appendChild(add(el("div", "chg"), el("div", null, x.what + "."), el("code", "muted", x.path + ":" + x.at))); });
        }
        if (asks.length && looseApi.length) { add(tech, el("h3", null, "Endpoints that change, and no rule here covers"), el("p", "muted", "A question left open above may be about it. If not, either a rule should say it, or nobody asked for it.")); looseApi.forEach(function (i) { tech.appendChild(apiCard(i, v.base.ref)); }); }
        if (part.length) { tech.appendChild(el("h3", null, "What the API takes and answers")); part.forEach(function (i) { tech.appendChild(apiCard(i, v.base.ref)); }); }
      }
      var lost = A.unread.filter(function (u) { return u.touched; });
      if (S.unread.length || lost.length) { section("Couldn't be compared"); lost.forEach(function (u) { w.appendChild(add(el("div", "chg"), add(el("div", "chg-h"), el("b", "ep", u.endpoint)), el("div", "muted", "Its code changed. " + u.why))); }); S.unread.forEach(function (u) { w.appendChild(add(el("div", "chg"), add(el("div", "chg-h"), el("b", null, u.called || u.screen)), el("div", "muted", u.what))); }); }
      if (v.todos.length) { section("Sent back, to put right", "It stays here until the code shows it's done. What you decided is under What you decided.", null, "todo"); v.todos.forEach(function (x) { w.appendChild(todoRow(x)); }); }
      if (v.code.rest.length) w.appendChild(codeDrop("rest", "Changed code that no rule here is about (" + many(v.code.rest.length, "file") + ")", v.code, v.code.rest, "As far as it can be read, no screen or endpoint of the rules on this page runs it, and no test that proves them is in it."));
      var jSame = S.journeys.filter(function (j) { return !j.stops && !j.steps.some(function (s) { return s.how !== "same"; }); });
      if (jSame.length) w.appendChild(el("div", "folded", many(jSame.length, "journey") + (jSame.length === 1 ? " looks" : " look") + " the same at every step: " + jSame.map(function (j) { return j.name; }).join(", ") + "."));
      if (S.same.length) w.appendChild(el("div", "folded", (S.items.length || S.unread.length ? "" : "All ") + S.same.length + " screen" + (S.same.length === 1 ? " looks" : "s look") + " the same" + (S.opened ? " when opened" : "") + ": " + S.same.join(", ") + "." + (S.leftOut ? " " + S.leftOut : "") + (S.opened ? (S.journeys.length ? " Anything else that shows after a click or a tap wasn't looked at." : " Anything that only shows after a click or a tap wasn't looked at.") : "")));
      if (A.state === "old") w.appendChild(el("p", "live", "Reading what the API answers"));
      else if (v.apiLine) w.appendChild(add(el("details", "folded"), el("summary", null, "For an engineer: what the API answers, where no difference was found"), el("p", null, v.apiLine)));
      if (S.only) w.appendChild(el("p", "muted", "Only " + S.only.join(", ") + " was looked at."));
      S.notes.forEach(function (n) { w.appendChild(el("p", "muted", n)); });
      if (!v.words.length && !S.items.length && !v.broken.length && !S.unread.length && !S.touched && !A.items.length) w.appendChild(el("div", "empty", "No words or app code changed here."));
      sc.scrollTop = was;
      var at = /^#accept\/(R-\d+)/.exec(location.hash); if (at && !was) { var to = w.querySelector('[data-at="' + at[1] + '"]'); for (var d = to; d && d !== w; d = d.parentNode) if (d.tagName === "DETAILS") d.open = true; if (to) to.scrollIntoView(); }
    });
  }

  // ---------------------------------------------------------------- build this (#71)
  var BUILD = null;
  function loadBuild(then) { fetch("/api/build").then(function (r) { return r.json(); }).then(function (b) { BUILD = b; if (then) then(); }, function () {}); }
  function ago(iso) { var s = Math.round((Date.now() - new Date(iso).getTime()) / 1000); return s < 60 ? s + "s" : Math.round(s / 60) + " min"; }
  function buildPanel(r) {
    var p = el("div", "bpanel"), h = el("div", "bpanel-h"), body = el("div", "bpanel-b");
    add(p, h, body);
    var b = BUILD && BUILD.build && BUILD.build.req === r.id ? BUILD.build : null;
    if (b) {
      h.appendChild(b.status === "running" ? el("span", "live", "Building with Claude Code") : el("b", null, b.status === "done" ? "Claude Code finished" : b.status === "stopped" ? "Stopped" : "The build failed"));
      h.appendChild(el("span", "muted", (b.status === "running" ? "started " + ago(b.started) + " ago" : "ran for " + Math.max(1, Math.round((new Date(b.ended).getTime() - new Date(b.started).getTime()) / 60000)) + " min") + " · " + (b.mode === "auto" ? "auto mode" : "edits only")));
      var acts = el("span", "acts");
      if (b.status === "running") { var stop = el("button", "btn sm", "Stop"); stop.onclick = function () { api("/api/build/stop", {}).then(function () { loadBuild(route); }); }; acts.appendChild(stop); }
      else { var again = el("button", "btn sm", "Build again"); again.onclick = function () { b = null; BUILD.build = null; page(r.id); }; acts.appendChild(again); }
      h.appendChild(acts);
      var st = el("div", "steps");
      b.steps.slice(-12).forEach(function (x) { var l = el("div", x.kind === "say" ? "say" : ""); add(l, el("span", "t", new Date(x.at).toLocaleTimeString()), document.createTextNode(x.text)); st.appendChild(l); });
      if (!b.steps.length) st.appendChild(el("div", "muted", "Starting…"));
      body.appendChild(st);
      if (b.result && b.status !== "running") body.appendChild(el("p", null, b.result.split("\n")[0])).style.cssText = "margin:10px 0 0;color:var(--text-2)";
      body.appendChild(el("p", "muted", "Each criterion turns green only when codeistory re-runs its tests itself, not when the agent says it's done.")).style.cssText = "margin:8px 0 0;font-size:12px";
      return p;
    }
    add(h, el("b", null, "Build this with Claude Code"), el("span", "muted", "on this machine, with your own Claude Code"));
    if (!BUILD || !BUILD.claude) { body.appendChild(el("p", null, "Claude Code isn't installed here. Install it, or run /codeistory:build " + r.id + " in your coding agent.")); return p; }
    var modes = el("div", "modes"), pick = "acceptEdits";
    [["acceptEdits", "Edits only (recommended)", "It changes files; codeistory runs the tests behind the criteria on every save."], ["auto", "Auto", "Claude Code's auto mode: it can also run commands, with its own safety checks."]].forEach(function (m) {
      var l = el("label"), i = el("input"); i.type = "radio"; i.name = "mode"; i.value = m[0]; i.checked = m[0] === pick; i.onchange = function () { pick = m[0]; cmd.textContent = "claude -p \"/codeistory:build " + r.id + "\" --permission-mode " + pick; };
      var t = el("span"); add(t, el("b", null, m[1]), el("small", null, m[2])); add(l, i, t); modes.appendChild(l);
    });
    var cmd = el("code", "muted", "claude -p \"/codeistory:build " + r.id + "\" --permission-mode " + pick);
    var go = el("button", "btn primary", "Start building");
    go.onclick = function () { go.disabled = true; api("/api/build", { req: r.id, mode: pick }).then(function () { loadBuild(route); }, function (e) { go.disabled = false; toast("Not started: " + e.message); }); };
    add(body, el("div", null, "Runs in this repo:"), cmd, modes, go);
    return p;
  }

  // ---------------------------------------------------------------- routing and keys
  function route() {
    var h = location.hash.replace(/^#/, "");
    $("nav-inbox").className = (h === "" && !D.draft && D.reqs.length) || h === "inbox" ? "on" : "";
    $("nav-reqs").className = h === "reqs" || h.indexOf("r/") === 0? "on" : "";
    $("nav-change").hidden = !D.change; $("nav-change").className = h === "change" || h.indexOf("accept/") === 0 ? "on" : ""; $("ccount").textContent = D.change && D.change.open ? String(D.change.open) : "";
    $("nav-build").hidden = !D.track; $("nav-build").className = h === "build" ? "on" : "";
    // an empty project (no requirements, no draft) starts by describing it
    var fresh = !D.reqs.length && !D.track && !D.flows.total;
    if (h === "" && (D.draft || fresh)) h = "new";
    // code but no requirements yet: import it (#72)
    if (h === "" && !D.reqs.length && !D.track) h = "import";
    $("nav-new").hidden = !D.draft && !fresh; $("nav-new").className = h === "new" ? "on" : "";
    $("nav-journeys").hidden = !D.journeys; $("nav-journeys").className = h === "journeys" ? "on" : ""; $("jcount").textContent = D.journeys && D.journeys.open ? String(D.journeys.open) : "";
    $("nav-import").hidden = !!D.track || fresh || !!D.draft; $("nav-import").className = h === "import" ? "on" : "";
    if (h !== "import") impStep = null;
    if (h === "new") newProject();
    else if (h === "import") importPage();
    else if (h === "journeys") journeysPage();
    else if (h === "build") buildTrack();
    else if (h.indexOf("accept/") === 0) changePage();
    else if (h === "change") changePage();
    else if (h.indexOf("r/") === 0) page(decodeURIComponent(h.slice(2)));
    else if (h === "reqs") reqs();
    else inbox();
  }
  window.addEventListener("hashchange", function () { editing = editing && location.hash.indexOf(editing.split("/")[0]) > 0 ? editing : null; route(); });
  $("find").oninput = function () { findText = this.value.toLowerCase(); if (location.hash !== "#reqs") location.hash = "#reqs"; else reqs(); };
  document.addEventListener("keydown", function (e) {
    var t = e.target && e.target.tagName;
    if (t === "INPUT" || t === "TEXTAREA") { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === "Escape") $("lightbox").classList.remove("on");
    if (e.key === "/") { e.preventDefault(); $("find").focus(); }
    var h = location.hash.replace(/^#/, "");
    if (h !== "" && h !== "inbox") return;
    if (e.key === "j" || e.key === "ArrowDown") { sel = Math.min(sel + 1, D.inbox.length - 1); inbox(); }
    if (e.key === "k" || e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); inbox(); }
    var n = Number(e.key);
    if (n >= 1 && n <= 9) { var b = document.querySelectorAll(".opt")[n - 1]; if (b) b.click(); }
    if (e.key === "y") { var y = document.querySelector(".ib-detail .btn.primary"); if (y && y.tagName === "BUTTON") y.click(); }
  });
  // re-check on save (#68): the page refreshes itself and says what changed
  if (window.EventSource) {
    var es = new EventSource("/api/events");
    es.addEventListener("recheck", function (e) {
      var r = JSON.parse(e.data), broke = r.changes.filter(function (c) { return c.to === "broken"; }), back = r.changes.filter(function (c) { return c.to === "done"; });
      toast(broke.length ? "✗ " + broke.map(function (c) { return c.req + " " + c.criterion; }).join(", ") + " broke after your edit" : back.length ? "✓ " + back.map(function (c) { return c.req + " " + c.criterion; }).join(", ") + " proved" : r.ran ? "Re-checked: " + r.ran + " test" + (r.ran === 1 ? "" : "s") + ", everything still holds" : (r.note || "Re-checked"));
      if (!editing) load(route);
    });
  }
  if (window.EventSource) es.addEventListener("api", function () { load(location.hash.indexOf("#change") === 0 || location.hash.indexOf("#accept/") === 0 || !location.hash || location.hash === "#inbox" ? route : null); });
  if (window.EventSource) es.addEventListener("shoot", function (e) {
    var s = JSON.parse(e.data), b = $("shooting");
    if (s.running && b) { b.lastChild.textContent = s.say; return; }
    if (!s.running) { toast(s.error ? "The pictures couldn't be taken" : "The pictures are ready"); load(route); }
  });
  if (window.EventSource) es.addEventListener("build", function (e) {
    var b = JSON.parse(e.data); BUILD = BUILD || {}; BUILD.build = b;
    if ((location.hash === "#r/" + b.req || location.hash === "#import") && !editing) route();
    if (b.status !== "running") toast(b.status === "done" ? "Claude Code finished " + b.req : b.status === "stopped" ? "Build stopped" : "The build of " + b.req + " failed");
  });
  loadBuild(function () { load(route); });
})();
</script>
</body>
</html>
`;
