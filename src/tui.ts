/**
 * `cis tui`: the codebase in the terminal, by keyboard (#12).
 *
 * A stack of screens: lists (the map, a file's functions, entry points, apps) and text (a function, its flow,
 * its history, the card). ↑↓ move, Enter opens, ← or Backspace goes back, / filters a list, q quits; letters
 * jump: m map, c card, e entries, a apps, and on a function f flow, h history. Plain text and --json stay the
 * way for CI and agents; this is for people.
 *
 * The screen logic (Tui) is separate from the terminal (runTui), so it can be driven by keys in tests.
 */

import { buildCard, renderCard, resolveRange } from "./card.ts";
import { e2eFlow, renderE2E, type FlowStart } from "./e2e.ts";
import type { DB } from "./store.ts";
import * as views from "./views.ts";

interface ListItem {
  label: string;
  detail?: string;
  open: () => Promise<Screen | null> | Screen | null;
}

type Screen =
  | { kind: "list"; title: string; items: ListItem[]; sel: number; top: number; filter: string; hint?: string; keys?: Record<string, () => Promise<Screen | null> | Screen | null> }
  | { kind: "text"; title: string; lines: string[]; top: number; keys?: Record<string, () => Promise<Screen | null> | Screen | null> };

const clip = (s: string, w: number) => (s.length > w ? s.slice(0, Math.max(0, w - 1)) + "…" : s);

export class Tui {
  stack: Screen[] = [];
  width = 100;
  height = 30;
  searching = false;
  message = "";
  done = false;
  private repo: string;
  private db: DB;

  constructor(repo: string, db: DB) {
    this.repo = repo;
    this.db = db;
  }

  async start() {
    this.stack = [this.home()];
  }

  private top(): Screen {
    return this.stack[this.stack.length - 1];
  }

  private home(): Screen {
    const s = views.status(this.db);
    const items: ListItem[] = [
      { label: "Map", detail: `${s.sourceFiles} files, worst first`, open: () => this.mapScreen() },
      { label: "Card", detail: "what this branch and your uncommitted work do", open: () => this.cardScreen() },
      { label: "Entry points", detail: "routes, screens, handlers, CLIs, jobs", open: () => this.entriesScreen() },
      { label: "Apps", detail: "apps and packages", open: () => this.appsScreen() },
      { label: "Hunt targets", detail: "where bugs are most likely", open: () => this.huntScreen() },
      { label: "Stale docs", detail: "docs older than their code", open: () => this.docsScreen() },
    ];
    return { kind: "list", title: `${(s.repo ?? "").split("/").pop()} · ${s.functions} functions · ${s.functionsWithGaps} with gaps`, items, sel: 0, top: 0, filter: "", hint: "Enter open · m map · c card · e entries · a apps · q quit" };
  }

  private mapScreen(prefix = "", app?: string): Screen {
    const rows = views.fileRows(this.db, prefix, app);
    return {
      kind: "list",
      title: `Map${app ? ` · ${app}` : ""} · worst first`,
      items: rows.map((r) => ({
        label: r.path,
        detail: `score ${r.score} · ${r.functions} fns · ${r.untested} untested${r.coverage !== null ? ` · ${r.coverage}%` : ""} · ${r.fixCommits} fixes${r.trend?.length ? "" : ""}${r.rising ? " · rising" : ""}`,
        open: () => this.fileScreen(r.path),
      })),
      sel: 0,
      top: 0,
      filter: "",
      hint: "Enter: the file's functions · / filter",
    };
  }

  private fileScreen(path: string): Screen {
    const fns = views.findFunctions(this.db, path);
    return {
      kind: "list",
      title: path,
      items: fns.map((f) => {
        const d = views.functionDetail(this.db, f);
        const t = d.tests.length ? `${d.tests.length} test file${d.tests.length === 1 ? "" : "s"}` : d.gaps.includes("no-tests") ? "no tests" : "internal";
        return { label: `${f.name}()`, detail: `${t} · ${d.callers.length} callers${d.summary ? ` · “${d.summary.text}”` : ""}`, open: () => this.functionScreen(f.id) };
      }),
      sel: 0,
      top: 0,
      filter: "",
      hint: "Enter: the function · / filter",
    };
  }

  private functionScreen(id: string): Screen {
    const row = views.findFunctions(this.db, id)[0];
    const d = views.functionDetail(this.db, row);
    return {
      kind: "text",
      title: `${d.name}()`,
      lines: views.renderFunction(d).split("\n"),
      top: 0,
      keys: {
        f: () => this.flowScreen({ app: "", kind: "function", label: `${row.name}()`, path: row.path, line: row.start, targetId: row.id, span: null, module: false }, 1),
        h: () => this.historyScreen(id),
      },
    };
  }

  private async flowScreen(start: FlowStart, depth: number): Promise<Screen> {
    const f = await e2eFlow(this.repo, this.db, start, depth, 200);
    return { kind: "text", title: `flow · ${start.label}`, lines: f ? renderE2E(f).split("\n") : ["No flow found."], top: 0 };
  }

  private historyScreen(id: string): Screen {
    const ev = views.historyEvents(this.db, id);
    return { kind: "text", title: `history · ${id.split("::")[1]}`, lines: ev ? views.renderHistory(id, ev).split("\n") : ["No change map yet: run cis index --history."], top: 0 };
  }

  private async cardScreen(): Promise<Screen> {
    try {
      const card = await buildCard(this.repo, resolveRange(this.repo));
      return { kind: "text", title: "card", lines: renderCard(card, true).split("\n"), top: 0 };
    } catch (e) {
      return { kind: "text", title: "card", lines: [e instanceof Error ? e.message : String(e)], top: 0 };
    }
  }

  private entriesScreen(app?: string): Screen {
    const rows = views.entryRows(this.db, app);
    return {
      kind: "list",
      title: `Entry points${app ? ` · ${app}` : ""}`,
      items: rows.map((e) => ({
        label: e.label,
        detail: `${e.app} · ${e.path}:${e.line}${e.tests === null ? "" : e.tests ? ` · ${e.tests} test files` : " · no tests"}`,
        open: () => this.flowScreen(e as FlowStart, 3),
      })),
      sel: 0,
      top: 0,
      filter: "",
      hint: "Enter: its end-to-end flow · / filter",
    };
  }

  private appsScreen(): Screen {
    return {
      kind: "list",
      title: "Apps",
      items: views.appRows(this.db).map((a) => ({
        label: a.name,
        detail: `${a.kind} · ${a.files} files · ${a.functions} fns · ${a.untested} untested`,
        open: () => ({
          kind: "list",
          title: a.name,
          items: [
            { label: "Map", detail: "this app's files", open: () => this.mapScreen("", a.name) },
            { label: "Entry points", detail: "this app's routes, screens, handlers", open: () => this.entriesScreen(a.name) },
          ],
          sel: 0,
          top: 0,
          filter: "",
        }),
      })),
      sel: 0,
      top: 0,
      filter: "",
    };
  }

  private async huntScreen(): Promise<Screen> {
    const { huntTargets } = await import("./hunt.ts");
    return {
      kind: "list",
      title: "Hunt targets · a ranking from facts, not a verdict",
      items: huntTargets(this.db, { limit: 30 }).map((t) => ({ label: `${t.name}()`, detail: t.reasons.join(" · "), open: () => this.functionScreen(t.id) })),
      sel: 0,
      top: 0,
      filter: "",
    };
  }

  private async docsScreen(): Promise<Screen> {
    const { staleDocRows, describeStale } = await import("./docs.ts");
    return {
      kind: "list",
      title: "Docs that may be stale",
      items: staleDocRows(this.db).map((s) => ({ label: s.removed ? `${s.docPath}:${s.docLine}` : s.kind === "comment" ? `${s.name}() doc comment` : `${s.docPath}:${s.docLine}`, detail: describeStale(s), open: () => (s.fid ? this.functionScreen(s.fid) : null) })),
      sel: 0,
      top: 0,
      filter: "",
    };
  }

  private visible(s: Extract<Screen, { kind: "list" }>): ListItem[] {
    const f = s.filter.toLowerCase();
    return f ? s.items.filter((i) => i.label.toLowerCase().includes(f) || (i.detail ?? "").toLowerCase().includes(f)) : s.items;
  }

  private bodyHeight() {
    return Math.max(3, this.height - 4);
  }

  async key(k: string): Promise<void> {
    this.message = "";
    const s = this.top();
    if (this.searching && s.kind === "list") {
      if (k === "enter" || k === "escape") this.searching = false;
      else if (k === "backspace") s.filter = s.filter.slice(0, -1);
      else if (k.length === 1) s.filter += k;
      s.sel = 0;
      s.top = 0;
      return;
    }
    const push = async (next: Promise<Screen | null> | Screen | null) => {
      const n = await next;
      if (n) this.stack.push(n);
      else this.message = "nothing to open";
    };
    if (k === "q" || k === "ctrl-c") {
      this.done = true;
      return;
    }
    if (k === "left" || k === "backspace" || k === "escape") {
      if (this.stack.length > 1) this.stack.pop();
      return;
    }
    const jumps: Record<string, () => Promise<Screen | null> | Screen | null> = { m: () => this.mapScreen(), c: () => this.cardScreen(), e: () => this.entriesScreen(), a: () => this.appsScreen() };
    if (s.keys?.[k]) return push(s.keys[k]());
    if (jumps[k]) return push(jumps[k]());
    const page = this.bodyHeight();
    if (s.kind === "list") {
      const items = this.visible(s);
      if (k === "/") this.searching = true;
      else if (k === "down" || k === "j") s.sel = Math.min(items.length - 1, s.sel + 1);
      else if (k === "up" || k === "k") s.sel = Math.max(0, s.sel - 1);
      else if (k === "pagedown" || k === " ") s.sel = Math.min(items.length - 1, s.sel + page);
      else if (k === "pageup") s.sel = Math.max(0, s.sel - page);
      else if ((k === "enter" || k === "right") && items[s.sel]) return push(items[s.sel].open());
      if (s.sel < s.top) s.top = s.sel;
      if (s.sel >= s.top + page) s.top = s.sel - page + 1;
    } else {
      const max = Math.max(0, s.lines.length - page);
      if (k === "down" || k === "j") s.top = Math.min(max, s.top + 1);
      else if (k === "up" || k === "k") s.top = Math.max(0, s.top - 1);
      else if (k === "pagedown" || k === " ") s.top = Math.min(max, s.top + page);
      else if (k === "pageup") s.top = Math.max(0, s.top - page);
    }
  }

  /** The screen as lines of plain text, exactly `height` long. */
  render(): string[] {
    const s = this.top();
    const w = this.width;
    const page = this.bodyHeight();
    const crumbs = this.stack.map((x) => x.title.split(" · ")[0]).join(" › ");
    const out = [clip(crumbs, w), "─".repeat(Math.min(w, 200))];
    if (s.kind === "list") {
      const items = this.visible(s);
      if (!items.length) out.push(s.filter ? `  no match for “${s.filter}”` : "  (empty)");
      items.slice(s.top, s.top + page).forEach((it, i) => {
        const idx = s.top + i;
        const mark = idx === s.sel ? "›" : " ";
        const label = clip(it.label, Math.min(60, w - 4));
        const rest = it.detail ? `  ${it.detail}` : "";
        out.push(clip(`${mark} ${label}${rest}`, w));
      });
    } else {
      for (const l of s.lines.slice(s.top, s.top + page)) out.push(clip(l, w));
    }
    while (out.length < this.height - 1) out.push("");
    const help =
      this.message ||
      (this.searching && s.kind === "list" ? `/ ${s.filter}▏ (Enter to keep, Esc to stop)` : s.kind === "list" ? (s.hint ?? "Enter open · ← back · / filter · q quit") : `↑↓ scroll · ← back${s.keys?.f ? " · f flow" : ""}${s.keys?.h ? " · h history" : ""} · q quit`);
    out.push(clip(help, w));
    return out.slice(0, this.height);
  }
}

const KEYS: Record<string, string> = {
  "\u001b[A": "up", "\u001b[B": "down", "\u001b[C": "right", "\u001b[D": "left", "\u001b[5~": "pageup", "\u001b[6~": "pagedown",
  "\r": "enter", "\n": "enter", "\u007f": "backspace", "\b": "backspace", "\u001b": "escape", "\u0003": "ctrl-c",
};

/** Run in the terminal: alternate screen, raw keys, redraw on every key and on resize. */
export async function runTui(repo: string, db: DB): Promise<void> {
  const out = process.stdout;
  const inp = process.stdin;
  if (!inp.isTTY || !out.isTTY) throw new Error("cis tui needs an interactive terminal (use cis map / cis flow / --json elsewhere)");
  const tui = new Tui(repo, db);
  await tui.start();
  const draw = () => {
    tui.width = out.columns || 100;
    tui.height = out.rows || 30;
    const lines = tui.render();
    out.write("\u001b[H" + lines.map((l, i) => (i === 0 ? `\u001b[1m${l}\u001b[0m` : i === lines.length - 1 ? `\u001b[2m${l}\u001b[0m` : l) + "\u001b[K").join("\r\n") + "\u001b[J");
  };
  out.write("\u001b[?1049h\u001b[?25l");
  inp.setRawMode(true);
  inp.resume();
  const restore = () => {
    inp.setRawMode(false);
    inp.pause();
    out.write("\u001b[?25h\u001b[?1049l");
  };
  out.on("resize", draw);
  draw();
  await new Promise<void>((resolve) => {
    inp.on("data", async (buf: Buffer) => {
      const raw = buf.toString("utf8");
      const k = KEYS[raw] ?? raw;
      try {
        await tui.key(k);
      } catch (e) {
        tui.message = e instanceof Error ? e.message : String(e);
      }
      if (tui.done) {
        restore();
        resolve();
      } else draw();
    });
  });
}
