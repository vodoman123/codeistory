/**
 * Tickets for work, as opposed to tickets that asked for something. A requirement says what was agreed and links to the
 * ticket it came from; a to-do (a screen sent back, a missing test) is work towards it. When a person asks, a to-do gets
 * a ticket of its own, remembered here so that a teammate's copy knows it too and a sync doesn't import it back as a
 * new requirement.
 *
 *   reqs/tickets/fix-1a2b3c4d.json
 *   { "item": "fix-1a2b3c4d", "text": "/cart: the total is cut off", "source": "github", "key": "#12",
 *     "url": "https://…", "status": "open", "at": "2026-12-28" }
 *
 * One file per to-do, so two people doing this at once don't conflict. The tracker owns the status; whether the work is
 * done is what codeistory sees in the code, so the two can differ and both are shown.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join("reqs", "tickets");
export interface WorkTicket {
  item: string;
  text: string;
  source: string;
  key: string;
  url: string;
  status: string;
  at: string;
}

/** The same to-do has the same id on every computer. */
export const todoId = (kind: string, ...parts: string[]) => `${kind}-${createHash("sha1").update(parts.join("\t")).digest("hex").slice(0, 8)}`;

export function loadWorkTickets(repo: string): Map<string, WorkTicket> {
  const out = new Map<string, WorkTicket>();
  let names: string[] = [];
  try {
    names = readdirSync(join(repo, DIR)).filter((n) => n.endsWith(".json"));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const t = JSON.parse(readFileSync(join(repo, DIR, n), "utf8")) as WorkTicket;
      if (t.item && t.source && t.key) out.set(t.item, t);
    } catch {}
  }
  return out;
}
export function saveWorkTicket(repo: string, t: WorkTicket): void {
  mkdirSync(join(repo, DIR), { recursive: true });
  writeFileSync(join(repo, DIR, `${t.item}.json`), `${JSON.stringify(t, null, 2)}\n`);
}
