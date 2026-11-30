// Run from a hono checkout's parent: deno test --sloppy-imports --allow-read --allow-write symlink_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { Hono } from "../repos/hono/src/hono.ts";
import { serveStatic } from "../repos/hono/src/adapter/deno/serve-static.ts";

Deno.test("serveStatic serves index.html for a symlinked directory, like a real one", async () => {
  const root = await Deno.makeTempDir();
  await Deno.mkdir(`${root}/real`);
  await Deno.writeTextFile(`${root}/real/index.html`, "<h1>index</h1>");
  await Deno.symlink(`${root}/real`, `${root}/link`);
  const app = new Hono();
  app.use("/*", serveStatic({ root }));
  const real = await app.request("/real/");
  assertEquals([real.status, await real.text()], [200, "<h1>index</h1>"]);
  const link = await app.request("/link/");
  // Actual: 200, and reading the body throws IsADirectory (lstatSync doesn't follow the link)
  assertEquals([link.status, await link.text().catch((e) => `read error: ${e.name}`)], [200, "<h1>index</h1>"]);
});
