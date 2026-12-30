/**
 * `cis serve`: the page, with editing (#62). Product owners and developers confirm, change or reject
 * requirements on the flows they govern, edit their criteria, and add new ones; every edit is written to the
 * requirement's Markdown file in reqs/, so it goes through review like code.
 *
 * Local only: it listens on 127.0.0.1, and writes need an `x-cis` header, which a page on another site can't
 * send without a CORS preflight this server never answers.
 */

import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { editReq, loadReqs, newReq, setStatus, STATUSES, type Status } from "./reqs.ts";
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

/** One criterion changed, added or removed; the others keep their cited lines and tests. */
function editCriterion(repo: string, id: string, b: { id?: string; text?: string; remove?: boolean }) {
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  let criteria = r.criteria.map((c) => ({ ...c }));
  const text = String(b.text ?? "").trim();
  if (b.id) {
    const c = criteria.find((x) => x.id === b.id);
    if (!c) throw new UserError(`${id} has no ${b.id}`);
    if (b.remove) criteria = criteria.filter((x) => x !== c);
    else {
      if (!text) throw new UserError("the criterion's words");
      if (text !== c.text) {
        c.text = text;
        // what it cited proved the old words, not these
        c.at = [];
      }
    }
  } else {
    if (!text) throw new UserError("the criterion's words");
    const n = Math.max(0, ...criteria.map((x) => Number(x.id.slice(1)) || 0)) + 1;
    criteria.push({ id: `A${n}`, text, verify: "test", at: [], tests: [] });
  }
  return editReq(repo, id, { criteria });
}

export async function serve(repo: string, port: number, app?: string, opts: { open?: string; watch?: boolean } = {}): Promise<void> {
  // pages listening for re-checks (#68)
  const listeners = new Set<ServerResponse>();
  // what the answers were about is noted once, after the last of them
  let noting: NodeJS.Timeout | undefined;
  const noteSoon = () => {
    clearTimeout(noting);
    noting = setTimeout(() => {
      const db = connect(repo);
      void import("./change.ts").then((C) => C.noteSettled(repo, db)).finally(() => db.close()).catch((e) => process.stderr.write(`Couldn't note what was answered: ${(e as Error).message}\n`));
    }, 250);
  };
  const { buildView } = await import("./viewer.ts");
  const send = (res: ServerResponse, code: number, type: string, data: string | Buffer) => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(data);
  };
  // the API is read in a process of its own, so the page keeps answering; pages hear when it's done
  let reading = false;
  const readApi = () => {
    if (reading) return;
    reading = true;
    const cli = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./cli.ts" : "./cli.js", import.meta.url));
    execFile(process.execPath, [...process.execArgv, cli, "-C", repo, "change", "--read"], { timeout: 300_000 }, (err) => {
      reading = false;
      if (err) process.stderr.write(`The API couldn't be read: ${err.message.split("\n")[0]}\n`);
      else for (const l of listeners) l.write("event: api\ndata: {}\n\n");
    });
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && url.pathname === "/") {
        // the app: an inbox and a page per requirement (#66)
        const { APP_PAGE } = await import("./app-page.ts");
        return send(res, 200, "text/html; charset=utf-8", APP_PAGE);
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(": listening\n\n");
        listeners.add(res);
        req.on("close", () => listeners.delete(res));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/build") {
        // what "Build this" would run, and the build running or last run (#71)
        const B = await import("./builder.ts");
        const bin = B.claudeBin();
        return send(res, 200, "application/json", JSON.stringify({ claude: bin, modes: B.MODES, build: B.loadBuild(repo) }));
      }
      if (req.method === "GET" && url.pathname === "/api/change") {
        // everything this branch does that a person can see, to agree to or send back
        const C = await import("./change.ts");
        const db = connect(repo);
        try {
          const v = await C.changeView(repo, db);
          if (v.api.state === "old") readApi();
          return send(res, 200, "application/json", JSON.stringify({ ...v, shooting: C.shooting(repo), explained: (await import("./explain.ts")).explained(repo, v) }));
        } finally {
          db.close();
        }
      }
      if (req.method === "GET" && url.pathname === "/api/change/code") {
        // one changed file's lines, when somebody opens them
        const C = await import("./code.ts");
        const { baseOf } = await import("./basetests.ts");
        const parts = C.partsOf(repo, baseOf(repo).sha, url.searchParams.get("key") ?? "", url.searchParams.get("path") ?? "");
        return parts ? send(res, 200, "application/json", JSON.stringify(parts)) : send(res, 409, "application/json", JSON.stringify({ error: "The code changed since you opened the page: reload it." }));
      }
      const hv = /^\/api\/history\/(R-\d+)$/.exec(url.pathname);
      if (req.method === "GET" && hv) {
        // who agreed to what, and when (#73)
        const { historyOf } = await import("./history.ts");
        return send(res, 200, "application/json", JSON.stringify(historyOf(repo, hv[1])));
      }
      if (req.method === "GET" && url.pathname === "/api/import") {
        // an existing project in three steps: what was found, the questions, the work they made (#72)
        const I = await import("./importer.ts");
        const Q = await import("./questions.ts");
        const db = connect(repo);
        try {
          return send(res, 200, "application/json", JSON.stringify({ ...(await I.importView(repo, db, { app })), todos: Q.todos(repo, db), answered: Object.keys(Q.loadDecisions(repo)).length }));
        } finally {
          db.close();
        }
      }
      if (req.method === "GET" && url.pathname === "/api/app") {
        const { appData } = await import("./app.ts");
        const db = connect(repo);
        try {
          const d = await appData(repo, db, { app });
          if (d.change?.api === "old") readApi();
          return send(res, 200, "application/json", JSON.stringify(d));
        } finally {
          db.close();
        }
      }
      if (req.method === "GET" && url.pathname === "/map") {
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
      if (req.method === "GET" && url.pathname.startsWith("/before-after/")) {
        const name = decodeURIComponent(url.pathname.slice("/before-after/".length));
        const p = join(repo, ".codeistory", "before-after", name);
        if (!/^[\w.-]+\.(png|jpe?g)$/i.test(name) || !existsSync(p)) return send(res, 404, "text/plain", "not found");
        return send(res, 200, TYPES[extname(p).toLowerCase()] ?? "image/jpeg", readFileSync(p));
      }
      if (req.method === "GET" && url.pathname === "/api/journeys") {
        const J = await import("./journeyrun.ts");
        const db = connect(repo);
        try {
          return send(res, 200, "application/json", JSON.stringify(J.journeysView(repo, db)));
        } finally {
          db.close();
        }
      }
      if (req.method === "GET" && url.pathname.startsWith("/journeys/")) {
        const name = decodeURIComponent(url.pathname.slice("/journeys/".length));
        const p = join(repo, ".codeistory", "journeys", name);
        if (!/^\d+-\d+\.(png|jpe?g|heic)$/.test(name) || !existsSync(p)) return send(res, 404, "text/plain", "not found");
        return send(res, 200, TYPES[extname(p)] ?? "image/jpeg", readFileSync(p));
      }
      if (req.method === "GET" && url.pathname.startsWith("/answered/")) {
        // a screen as it was when a person answered it
        const name = url.pathname.slice("/answered/".length);
        const p = join(repo, ".codeistory", "answered", name);
        if (!/^[0-9a-f]+\.(png|jpe?g)$/i.test(name) || !existsSync(p)) return send(res, 404, "text/plain", "not found");
        return send(res, 200, TYPES[extname(p).toLowerCase()] ?? "image/jpeg", readFileSync(p));
      }
      if (req.method === "GET" && url.pathname === "/api/questions") {
        // the import flow's clarify step: open questions, and the work earlier answers created
        const Q = await import("./questions.ts");
        const db = connect(repo);
        try {
          return send(res, 200, "application/json", JSON.stringify({ questions: Q.questions(repo, db, { app }), todos: Q.todos(repo, db), answered: Object.keys(Q.loadDecisions(repo)).length, unchecked: Q.uncheckedCode(db) }));
        } finally {
          db.close();
        }
      }
      if (req.method === "POST" && url.pathname.startsWith("/api/")) {
        if (req.headers["x-cis"] !== "1") return send(res, 403, "text/plain", "missing x-cis header");
        const b = await body(req);
        const db = connect(repo);
        try {
          if (url.pathname === "/api/build") {
            const B = await import("./builder.ts");
            // the agent builds what was decided: open questions about it are answered first (#74)
            if (!b.force) {
              const Q = await import("./questions.ts");
              const id = String(b.req ?? "");
              const open = Q.openFor(repo, db, id);
              if (open.length) throw new UserError(`${open.length} open question${open.length === 1 ? "" : "s"} about ${id}: answer ${open.length === 1 ? "it" : "them"} first`);
            }
            const push = (bd: unknown) => {
              for (const l of listeners) l.write(`event: build\ndata: ${JSON.stringify(bd)}\n\n`);
            };
            return send(res, 200, "application/json", JSON.stringify(B.startBuild(repo, String(b.req ?? ""), (b.mode ?? "acceptEdits") as never, push)));
          }
          if (url.pathname === "/api/build/queue") {
            // build all: one requirement at a time, each once the one before is done; none with open questions
            const B = await import("./builder.ts");
            const Q = await import("./questions.ts");
            const ids: string[] = Array.isArray(b.reqs) ? b.reqs.map(String) : [];
            const blocked = ids.filter((id) => Q.openFor(repo, db, id).length);
            if (blocked.length) throw new UserError(`answer the open questions about ${blocked.join(", ")} first`);
            const push = (bd: unknown) => {
              for (const l of listeners) l.write(`event: build\ndata: ${JSON.stringify(bd)}\n\n`);
            };
            return send(res, 200, "application/json", JSON.stringify(B.startQueue(repo, ids, (b.mode ?? "acceptEdits") as never, push)));
          }
          if (url.pathname.startsWith("/api/import/")) {
            const I = await import("./importer.ts");
            const what = url.pathname.slice("/api/import/".length);
            if (what === "confirm") return send(res, 200, "application/json", JSON.stringify({ confirmed: await I.confirmProved(repo, db) }));
            if (what === "tests") return send(res, 200, "application/json", JSON.stringify(await I.runProvingTests(repo, db)));
            if (what === "shots") {
              const S = await import("./shots.ts");
              const r = await S.takeShots(repo, db, {});
              return send(res, 200, "application/json", JSON.stringify({ captured: r.shots.length, ok: r.shots.filter((s) => s.ok).length }));
            }
          }
          if (url.pathname === "/api/journeys/say") {
            const J = await import("./journeyrun.ts");
            const said = J.decideJourney(repo, db, { name: String(b.name ?? ""), run: String(b.run ?? ""), decision: String(b.decision ?? ""), note: b.note ? String(b.note) : undefined, met: Array.isArray(b.met) ? b.met.map(String) : undefined });
            noteSoon();
            return send(res, 200, "application/json", JSON.stringify(said));
          }
          if (url.pathname === "/api/change/screen") {
            const S = await import("./screens.ts");
            const said = S.decideScreen(repo, db, { subject: String(b.subject ?? ""), print: b.print ?? null, decision: String(b.decision ?? ""), note: b.note ? String(b.note) : undefined, met: Array.isArray(b.met) ? b.met.map(String) : undefined });
            noteSoon();
            return send(res, 200, "application/json", JSON.stringify(said));
          }
          if (url.pathname === "/api/change/api") {
            const A = await import("./api.ts");
            const said = A.decideApi(repo, db, { subject: String(b.subject ?? ""), print: b.print ?? null, decision: String(b.decision ?? ""), note: b.note ? String(b.note) : undefined, met: Array.isArray(b.met) ? b.met.map(String) : undefined });
            noteSoon();
            return send(res, 200, "application/json", JSON.stringify(said));
          }
          if (url.pathname === "/api/change/explain") {
            // only when a person asks: it sends what was found to their own Claude Code
            const C = await import("./change.ts");
            const E = await import("./explain.ts");
            return send(res, 200, "application/json", JSON.stringify(await E.explain(repo, await C.changeView(repo, db), String(b.asked ?? ""))));
          }
          if (url.pathname === "/api/change/shoot") {
            const C = await import("./change.ts");
            return send(res, 200, "application/json", JSON.stringify(C.shoot(repo, (s) => {
              for (const l of listeners) l.write(`event: shoot\ndata: ${JSON.stringify(s)}\n\n`);
            })));
          }
          if (url.pathname === "/api/build/stop") {
            const B = await import("./builder.ts");
            return send(res, 200, "application/json", JSON.stringify(B.stopBuild(repo)));
          }
          const ab = /^\/api\/reqs\/(R-\d+)\/(accept|sendback|open)$/.exec(url.pathname);
          if (ab) {
            const A = await import("./accept.ts");
            const said = ab[2] === "accept" ? A.accept(repo, db, ab[1], b.seen, b.only) : ab[2] === "open" ? b.again ? A.askAgain(repo, ab[1], String(b.item ?? "")) : A.settleOpen(repo, db, ab[1], String(b.item ?? ""), String(b.answer ?? "")) : A.sendBack(repo, db, ab[1], String(b.note ?? ""));
            noteSoon();
            return send(res, 200, "application/json", JSON.stringify(said));
          }
          const ce = /^\/api\/reqs\/(R-\d+)\/criterion$/.exec(url.pathname);
          if (ce) return send(res, 200, "application/json", JSON.stringify(editCriterion(repo, ce[1], b)));
          const jo = /^\/api\/reqs\/(R-\d+)\/journey$/.exec(url.pathname);
          if (jo) {
            const N = await import("./newproject.ts");
            return send(res, 200, "application/json", JSON.stringify(N.putInJourney(repo, jo[1], String(b.journey ?? ""))));
          }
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
          if (url.pathname.startsWith("/api/new/")) {
            // a project started from requirements (#67)
            const N = await import("./newproject.ts");
            const what = url.pathname.slice("/api/new/".length);
            if (what === "describe") return send(res, 200, "application/json", JSON.stringify(N.describe(repo, b)));
            if (what === "answer") return send(res, 200, "application/json", JSON.stringify(N.answerNew(repo, String(b.id ?? ""), Number(b.choice ?? -1), b.note ? String(b.note) : undefined, b.own ? String(b.own) : undefined)));
            if (what === "criterion") return send(res, 200, "application/json", JSON.stringify(N.editDraft(repo, String(b.key ?? ""), Number(b.n), String(b.text ?? ""))));
            if (what === "confirm") return send(res, 200, "application/json", JSON.stringify(N.confirmNew(repo)));
          }
          if (url.pathname === "/api/todo/put-right") {
            const { putRight } = await import("./questions.ts");
            const r = putRight(repo, db, String(b.id ?? ""));
            noteSoon();
            return send(res, 200, "application/json", JSON.stringify(r));
          }
          if (url.pathname === "/api/todo/ticket") {
            const { pushTodo } = await import("./trackers.ts");
            return send(res, 200, "application/json", JSON.stringify(await pushTodo(repo, db, String(b.id ?? ""))));
          }
          if (url.pathname === "/api/sync") {
            // read the trackers in codeistory.reqs.json with this machine's credentials, and write the files
            const { syncRequirements } = await import("./trackers.ts");
            return send(res, 200, "application/json", JSON.stringify(await syncRequirements(repo, db)));
          }
          if (url.pathname === "/api/reqs") {
            if (!String(b.title ?? "").trim()) throw new UserError("a title");
            // in a repo whose requirements are all one app's, that's whose this one is
            const apps = [...new Set(loadReqs(repo).map((r) => r.app))];
            return send(res, 200, "application/json", JSON.stringify(newReq(repo, { ...b, app: b.app ?? (apps.length === 1 ? apps[0] : null) })));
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
  // links (`cis link`, the MCP link tool) point at this server while it runs
  (await import("./deeplink.ts")).recordServe(repo, port);
  const url = `http://127.0.0.1:${port}/${opts.open ? `#${opts.open}` : ""}`;
  process.stderr.write(`codeistory at ${url} (edits write to reqs/; Ctrl-C to stop)\n`);
  if (opts.watch !== false) {
    // re-check on save: run the tests behind the criteria a change touches, and tell the page
    const W = await import("./watch.ts");
    W.watchRepo(repo, (r) => {
      process.stderr.write(W.renderRecheck(r) + "\n");
      for (const l of listeners) l.write(`event: recheck\ndata: ${JSON.stringify(r)}\n\n`);
    });
    process.stderr.write("Re-checking on save: the tests behind the criteria each change touches (--no-watch to stop)\n");
  }
  if (opts.open !== undefined) {
    const { spawn } = await import("node:child_process");
    spawn(process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  }
  await new Promise(() => {});
}
