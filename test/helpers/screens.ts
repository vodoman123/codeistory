/** The shop with screens, on a branch, and a stand-in for running the app to photograph them. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { report } from "../../src/beforeafter.ts";
import { resolveRange } from "../../src/card.ts";
import { changeView } from "../../src/change.ts";
import { initParsers } from "../../src/parse.ts";
import { writePng } from "../../src/png.ts";
import * as R from "../../src/reqs.ts";
import { decideScreen } from "../../src/screens.ts";
import { shop } from "./shop.ts";

export const page = (name: string, says: string) => `export default function ${name}() {\n  return <p>${says}</p>;\n}\n`;
const LIST = `---
id: R-002
title: See your items
status: confirmed
flows:
  - screen /items
---
You see your items.

## Acceptance

- **A1** Every item is on the list.
  - verify: test
`;

/** The shop with three screens: / nobody describes, /items is R-002's, /remove is R-001's. On a branch, all three change. */
export async function change() {
  await initParsers();
  const s = await shop();
  s.write("pages/index.tsx", page("Home", "Welcome"));
  s.write("pages/items.tsx", page("Items", "Your items"));
  s.write("pages/remove.tsx", page("Remove", "Sure?"));
  s.write("reqs/shop/R-002-list.md", LIST);
  s.edit(s.REQ, "  - DELETE /items/:id", "  - DELETE /items/:id\n  - screen /remove");
  s.write("codeistory.shots.json", JSON.stringify({ apps: { shop: "http://localhost:1" }, compare: { start: "npm start", app: "shop" } }));
  await s.index();
  s.using((db) => ["R-001", "R-002"].forEach((id) => R.setStatus(s.dir, db, id, "confirmed")));
  s.git("add", "-A");
  s.git("commit", "-qm", "screens");
  s.git("checkout", "-qb", "x");
  /** Stand in for running the app: each screen is a flat grey, before and after. */
  const shoot = (greys: Record<string, [number | null, number | null]>, only?: string[], words: Record<string, [string[], string[]]> = {}) => {
    const side = (i: 0 | 1) =>
      Object.entries(greys).filter(([, g]) => g[i] !== null).map(([screen, g]) => {
        const file = join(s.dir, ".codeistory", `t${screen.replace(/\W/g, "_")}${i}.png`);
        writeFileSync(file, writePng({ width: 20, height: 20, data: Buffer.alloc(1600, g[i]!) }));
        return { screen, file, status: 200, words: words[screen]?.[i] };
      });
    return report(s.dir, resolveRange(s.dir), [side(0), side(1)], { start: "npm start" }, [], Date.now(), { app: "shop", only });
  };
  const view = () => s.using((db) => changeView(s.dir, db));
  const decide = async (screen: string, decision: "agreed" | "sent back", note?: string, met?: string[]) => {
    const item = (await view()).screens.items.find((x) => x.screen === screen)!;
    return s.using((db) => decideScreen(s.dir, db, { subject: item.subject, print: item.print, decision, note, met }));
  };
  const asked = async () => (await view()).screens.items.map((x) => [x.screen, x.asked.join(), x.state]);
  return { ...s, shoot, view, decide, asked };
}
