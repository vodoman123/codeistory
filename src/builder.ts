/**
 * "Build this", from the page (#71). The local server runs the person's own Claude Code, headless, in the repo:
 * `claude -p "/codeistory:build R-004" --output-format stream-json`. It uses their own login and subscription;
 * codeistory never sees a key. The page shows the agent's steps as they happen, and each criterion turns green
 * only when codeistory's own re-check (re-check on save, #68) proves it, never on the agent's word.
 *
 * Permission modes:
 *   acceptEdits  (default) it edits files; codeistory runs the tests behind the criteria on each save
 *   auto         Claude Code's auto mode: it can also run commands, with Claude Code's own safety checks
 * One build at a time. Its log is kept in .codeistory/build.json, so the page can show it after a reload.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadReqs } from "./reqs.ts";
import { UserError } from "./store.ts";

const BUILD_FILE = join(".codeistory", "build.json");
export const MODES = ["acceptEdits", "auto"] as const;
export type Mode = (typeof MODES)[number];

export interface Build {
  req: string;
  mode: Mode;
  command: string[];
  started: string;
  ended: string | null;
  status: "running" | "done" | "failed" | "stopped";
  steps: { at: string; kind: "say" | "tool" | "result"; text: string }[];
  result: string | null;
  /** Build all (#72): the requirements still to build after this one, each started when the one before is done. */
  queue?: string[];
}

let child: ChildProcess | null = null;
let current: Build | null = null; // the running build, as its process sees it
let queue: { rest: string[]; mode: Mode; onChange: (b: Build) => void; env: NodeJS.ProcessEnv } | null = null;

/** Build several requirements in order, one at a time; a build that fails or is stopped ends the run. */
export function startQueue(repo: string, ids: string[], mode: Mode, onChange: (b: Build) => void, env: NodeJS.ProcessEnv = process.env): Build {
  const list = [...new Set(ids)];
  if (!list.length) throw new UserError("nothing to build");
  if (child) throw new UserError("a build is already running: stop it first");
  queue = { rest: list.slice(1), mode, onChange, env };
  try {
    return startBuild(repo, list[0], mode, onChange, env);
  } catch (e) {
    queue = null;
    throw e;
  }
}
function next(repo: string, b: Build) {
  const q = queue;
  if (!q) return;
  if (b.status !== "done" || !q.rest.length) {
    queue = null;
    return;
  }
  const id = q.rest.shift()!;
  try {
    startBuild(repo, id, q.mode, q.onChange, q.env);
  } catch (e) {
    queue = null;
    b.result = `${b.result ?? ""}\nNot started ${id}: ${(e as Error).message}`.trim();
    save(repo, b);
    q.onChange(b);
  }
}

/** The Claude Code to run: CIS_CLAUDE, else `claude` on PATH, else its default local install. */
export function claudeBin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CIS_CLAUDE) return env.CIS_CLAUDE;
  for (const dir of (env.PATH ?? "").split(":")) if (dir && existsSync(join(dir, "claude"))) return join(dir, "claude");
  const local = join(env.HOME ?? homedir(), ".claude", "local", "claude");
  return existsSync(local) ? local : null;
}

export function commandFor(id: string, mode: Mode, bin = "claude"): string[] {
  return [bin, "-p", `/codeistory:build ${id}`, "--output-format", "stream-json", "--verbose", "--permission-mode", mode];
}

export function loadBuild(repo: string): Build | null {
  try {
    const b = JSON.parse(readFileSync(join(repo, BUILD_FILE), "utf8")) as Build;
    // a build that was running when the server stopped didn't finish
    if (b.status === "running" && !child) {
      b.status = "stopped";
      b.ended = b.ended ?? new Date().toISOString();
    }
    return b;
  } catch {
    return null;
  }
}
function save(repo: string, b: Build) {
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, BUILD_FILE), JSON.stringify(b, null, 1));
}

/** One line of Claude Code's stream-json, as steps a person can follow. */
export function stepsOf(line: string): Build["steps"] {
  let m: any;
  try {
    m = JSON.parse(line);
  } catch {
    return [];
  }
  const at = new Date().toISOString();
  const out: Build["steps"] = [];
  if (m.type === "assistant") {
    for (const c of m.message?.content ?? []) {
      if (c.type === "text" && c.text?.trim()) out.push({ at, kind: "say", text: c.text.trim().split("\n")[0].slice(0, 240) });
      if (c.type === "tool_use") {
        const i = c.input ?? {};
        const what = i.file_path ?? i.path ?? i.command ?? i.pattern ?? i.id ?? i.description ?? "";
        const name = String(c.name ?? "").replace(/^mcp__[^_]+__/, "");
        out.push({ at, kind: "tool", text: `${name}${what ? ` ${String(what).split("\n")[0].slice(0, 160)}` : ""}` });
      }
    }
  } else if (m.type === "result") {
    out.push({ at, kind: "result", text: String(m.result ?? (m.is_error ? "failed" : "done")).trim().slice(0, 2000) });
  }
  return out;
}

/** Start building a requirement with the person's Claude Code; calls back on every change to the build. */
export function startBuild(repo: string, id: string, mode: Mode, onChange: (b: Build) => void, env: NodeJS.ProcessEnv = process.env): Build {
  if (child) throw new UserError("a build is already running: stop it first");
  if (!MODES.includes(mode)) throw new UserError(`mode is one of ${MODES.join(", ")}`);
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  if (r.status === "inferred" || r.status === "rejected") throw new UserError(`${id} is ${r.status === "inferred" ? "a draft: confirm it first" : "marked not intended"}`);
  const bin = claudeBin(env);
  if (!bin) throw new UserError("Claude Code isn't installed here (https://claude.com/claude-code), or set CIS_CLAUDE to it");
  const command = commandFor(id, mode, bin);
  const b: Build = { req: id, mode, command, started: new Date().toISOString(), ended: null, status: "running", steps: [], result: null, queue: queue ? [...queue.rest] : undefined };
  save(repo, b);
  current = b;
  const p = spawn(command[0], command.slice(1), { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  child = p;
  let buf = "";
  let err = "";
  p.stdout!.on("data", (d) => {
    buf += String(d);
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const steps = stepsOf(line);
      if (!steps.length) continue;
      for (const s of steps) {
        if (s.kind === "result") b.result = s.text;
        else b.steps.push(s);
      }
      b.steps = b.steps.slice(-200);
      save(repo, b);
      onChange(b);
    }
  });
  p.stderr!.on("data", (d) => (err = (err + String(d)).slice(-2000)));
  p.on("close", (code) => {
    child = null;
    if (b.status === "running") b.status = code === 0 ? "done" : "failed";
    if (b.status === "failed" && !b.result) b.result = err.trim().split("\n").slice(-3).join(" ") || `exited with ${code}`;
    b.ended = new Date().toISOString();
    save(repo, b);
    onChange(b);
    next(repo, b);
  });
  p.on("error", (e) => {
    child = null;
    b.status = "failed";
    b.result = e.message;
    b.ended = new Date().toISOString();
    save(repo, b);
    onChange(b);
    queue = null;
  });
  onChange(b);
  return b;
}

export function stopBuild(repo: string): Build | null {
  const b = current;
  queue = null;
  if (!child || !b) return loadBuild(repo);
  b.status = "stopped";
  save(repo, b);
  try {
    process.kill(-child.pid!, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  return b;
}
