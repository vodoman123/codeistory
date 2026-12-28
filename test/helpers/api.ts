/** A small repo on a branch, to compare its API with the main branch's. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareApi, type ApiReading } from "../../src/api.ts";

type Files = Record<string, string | null>; // null: gone
/** What changes between two versions of some files. */
export async function between(before: Files, after: Files): Promise<ApiReading> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-api-")));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (fs: Files) => {
    for (const [p, t] of Object.entries(fs)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      if (t === null) rmSync(join(dir, p));
      else writeFileSync(join(dir, p), t);
    }
  };
  try {
    put({ "package.json": '{"name":"hall","type":"module","dependencies":{"express":"1"}}', ...before });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "Pat");
    git("add", "-A");
    git("commit", "-qm", "start");
    const base = git("rev-parse", "HEAD");
    put(after);
    return await compareApi(dir, base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** Each endpoint that differs, and what's said about it. */
export const said = (r: ApiReading) => Object.fromEntries(r.items.map((i) => [i.endpoint, i.changes.map((c) => c.text)]));
