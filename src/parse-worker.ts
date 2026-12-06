/**
 * Parses file versions off the main thread, for replaying history (#57): parsing is most of a replay's time, and
 * every version parses independently. Receives [key, path, text | null] batches, returns [key, facts] pairs in the
 * same shape the facts cache stores.
 */

import { parentPort } from "node:worker_threads";
import { initParsers, langFor, parseFile } from "./parse.ts";

await initParsers();
parentPort!.on("message", (batch: [string, string, string | null][]) => {
  const out: [string, string, boolean][] = [];
  for (const [key, path, text] of batch) {
    let stored: object = { lang: langFor(path), functions: [], fileCalls: [], imports: [], reexports: [], entries: [], bindings: [] };
    let parsed = false;
    if (text !== null) {
      const ff = parseFile(path, text);
      if (ff) stored = { lang: ff.lang, functions: ff.functions, fileCalls: ff.fileCalls, imports: ff.imports, reexports: ff.reexports, entries: ff.entries, defaultExport: ff.defaultExport, bindings: ff.bindings };
      parsed = true;
    }
    out.push([key, JSON.stringify(stored), parsed]);
  }
  parentPort!.postMessage(out);
});
