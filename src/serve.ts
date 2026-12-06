/**
 * `cis serve`: the page, with editing (#62). Product owners and developers confirm, change or reject
 * requirements on the flows they govern, edit their criteria, and add new ones; every edit is written to the
 * requirement's Markdown file in reqs/, so it goes through review like code.
 *
 * Local only: it listens on 127.0.0.1, and writes need an `x-cis` header, which a page on another site can't
 * send without a CORS preflight this server never answers.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { editReq, newReq, setStatus, STATUSES, type Status } from "./reqs.ts";
import { connect, UserError } from "./store.ts";
import { SHOTS_DIR } from "./shots.ts";

const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };

function body(req: IncomingMessage): Promise<any> {
  return new Promise((ok, fail) => {
    let s = "";
    req.on("data", (c) => {
      s += c;
      if (s.length > 1_000_000) fail(new UserError("too large"));
    });
    req.on("end", () => {
      try {
        ok(s ? JSON.parse(s) : {});
      } catch {
        fail(new UserError("not JSON"));
      }
    });
  });
}

export async function serve(repo: string, port: number, app?: string, opts: { open?: string } = {}): Promise<void> {
  const { buildView } = await import("./viewer.ts");
  const send = (res: ServerResponse, code: number, type: string, data: string | Buffer) => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(data);
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && url.pathname === "/") {
        const db = connect(repo);
        const v = await buildView(repo, db, { app });
        db.close();
        // the page turns on its editing controls when it's served
        return send(res, 200, "text/html; charset=utf-8", v.html.replace("<script id=\"data\"", "<script>window.CIS_SERVE = true;</script>\n<script id=\"data\""));
      }
      if (req.method === "GET" && url.pathname.startsWith("/shots/")) {
        const rel = normalize(decodeURIComponent(url.pathname.slice("/shots/".length)));
        const p = join(repo, SHOTS_DIR, rel);
        if (rel.startsWith("..") || !existsSync(p)) return send(res, 404, "text/plain", "not found");
        return send(res, 200, TYPES[extname(p)] ?? "application/octet-stream", readFileSync(p));
      }
      if (req.method === "GET" && url.pathname === "/api/questions") {
        // the import flow's clarify step: open questions, and the work earlier answers created
        const Q = await import("./questions.ts");
        const db = connect(repo);
        try {
          return send(res, 200, "application/json", JSON.stringify({ questions: Q.questions(repo, db, { app }), todos: Q.todos(repo, db), answered: Object.keys(Q.loadDecisions(repo)).length }));
        } finally {
          db.close();
        }
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/")) {
        if (req.headers["x-cis"] !== "1") return send(res, 403, "text/plain", "missing x-cis header");
        const b = await body(req);
        const db = connect(repo);
        try {
          const m = /^\/api\/reqs\/(R-\d+)(\/status)?$/.exec(url.pathname);
          if (m && m[2]) {
            if (!STATUSES.includes(b.status)) throw new UserError(`status is one of ${STATUSES.join(", ")}`);
            return send(res, 200, "application/json", JSON.stringify(setStatus(repo, db, m[1], b.status as Status)));
          }
          if (m) return send(res, 200, "application/json", JSON.stringify(editReq(repo, m[1], b)));
          const qa = /^\/api\/questions\/([a-z]+-[0-9a-f]{8})$/.exec(url.pathname);
          if (qa) {
            const Q = await import("./questions.ts");
            return send(res, 200, "application/json", JSON.stringify(Q.answer(repo, db, qa[1], String(b.choice ?? ""), b.note ? String(b.note) : undefined)));
          }
          if (url.pathname === "/api/sync") {
            // read the trackers in codeistory.reqs.json with this machine's credentials, and write the files
            const { syncRequirements } = await import("./trackers.ts");
            return send(res, 200, "application/json", JSON.stringify(await syncRequirements(repo, db)));
          }
          if (url.pathname === "/api/reqs") {
            if (!String(b.title ?? "").trim()) throw new UserError("a title");
            return send(res, 200, "application/json", JSON.stringify(newReq(repo, b)));
          }
        } finally {
          db.close();
        }
      }
      return send(res, 404, "text/plain", "not found");
    } catch (e) {
      return send(res, e instanceof UserError ? 400 : 500, "application/json", JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) => fail(e.code === "EADDRINUSE" ? new UserError(`port ${port} is in use (another cis serve?): pass --port`) : e));
    server.listen(port, "127.0.0.1", ok);
  });
  const url = `http://127.0.0.1:${port}/${opts.open ? `#${opts.open}` : ""}`;
  process.stderr.write(`codeistory at ${url} (edits write to reqs/; Ctrl-C to stop)\n`);
  if (opts.open !== undefined) {
    const { spawn } = await import("node:child_process");
    spawn(process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  }
  await new Promise(() => {});
}
