/**
 * The app's pages in a real browser, with nothing to install: an installed Chrome or Chromium, spoken to over its own
 * debugging protocol. GitHub's machines have one. Where there's none the tests that need it are skipped, except in CI.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function chrome(): string | null {
  const kept = [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")].filter(existsSync).flatMap((d) =>
    readdirSync(d).filter((n) => n.startsWith("chromium_headless_shell-")).sort().reverse().flatMap((n) => readdirSync(join(d, n)).flatMap((p) => ["chrome-headless-shell", "headless_shell"].map((x) => join(d, n, p, x)))));
  return [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ...kept].find((p) => p && existsSync(p)) ?? null;
}
export const noBrowser = (): string | false => (chrome() || process.env.CI ? false : "no Chrome here: set CHROME_BIN");

const until = async <T>(what: string, f: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 30_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`waited ${ms / 1000}s for ${what}`);
};

/** `cis serve` on this repo, and a page open on it. `run` evaluates in the page; an error the page threw fails the test. */
export async function open(repo: string, hash: string, claude = "false") {
  const bin = chrome();
  if (!bin) throw new Error("no Chrome was found: set CHROME_BIN");
  const port = await new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = s.address() as { port: number };
      s.close(() => ok(p));
    });
  });
  const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
  const app = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "-C", repo, "serve", "--no-open", "--port", String(port)], { stdio: "ignore", env: { ...process.env, NODE_TEST_CONTEXT: undefined, CIS_CLAUDE: claude } });
  const profile = mkdtempSync(join(tmpdir(), "cis-chrome-"));
  const web = spawn(bin, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const close = async () => {
    const gone = [app, web].map((p) => (p.exitCode !== null || p.signalCode ? null : new Promise((r) => p.once("exit", r))));
    app.kill();
    web.kill();
    await Promise.all(gone);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    let said = "";
    web.stderr.on("data", (d) => (said += d));
    const address = await until("the browser", () => /DevTools listening on (ws:\S+)/.exec(said)?.[1]);
    await until("cis serve", () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false));
    const ws = new WebSocket(address);
    await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
    const asked = new Map<number, (m: any) => void>();
    const threw: string[] = [];
    let n = 0;
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id) asked.get(m.id)?.(m);
      else if (m.method === "Runtime.exceptionThrown") threw.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    };
    const send = (method: string, params: object, sessionId?: string) =>
      new Promise<any>((ok, no) => {
        asked.set(++n, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
        ws.send(JSON.stringify({ id: n, method, params, sessionId }));
      });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Runtime.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/${hash}` }, sessionId);
    const run = async <T>(js: string): Promise<T> => {
      const r = await send("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true }, sessionId);
      if (threw.length) throw new Error(`the page threw: ${threw.join("\n")}`);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    return {
      run,
      /** What a person sees of an element; nothing for one that isn't shown. */
      text: (css: string) => run<string>(`[...document.querySelectorAll(${JSON.stringify(css)})].filter((e) => e.offsetParent).map((e) => e.innerText.replace(/\\s+/g, " ").trim()).join(" | ")`),
      /** Click the first shown element that has these words. */
      click: (css: string, words = "") =>
        run<void>(`(() => { const all = [...document.querySelectorAll(${JSON.stringify(css)})].filter((e) => e.offsetParent && !e.disabled); const e = all.find((x) => x.innerText.replace(/\\s+/g, " ").includes(${JSON.stringify(words)})); if (!e) throw new Error("nothing to click: " + ${JSON.stringify(`${css} ${words}`)} + ", of " + all.map((x) => x.innerText).join(" / ")); e.click(); })()`),
      wait: (what: string, js: string) => until(what, () => run<boolean>(js).catch((e) => { if (/the page threw/.test(e.message)) throw e; return false; })),
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
