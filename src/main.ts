/** codeistory / cis command line. Loaded by cli.ts after warnings are filtered. */

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import * as gitlog from "./gitlog.ts";
import { build } from "./indexer.ts";
import { connect, NoIndexError } from "./store.ts";
import * as views from "./views.ts";

const HELP = `cis — code is story: a per-function map of your codebase

Usage: cis [-C <repo>] <command> [options]

Commands:
  index [--coverage <report>]...   build or refresh the index (only changed files are redone)
  map [path] [--limit N]           files ranked worst first
  show <function|file> [--all]     everything known about one function
  status                           what the index holds

Every command takes --json. -C picks the repository (default: current directory).
`;

function repoOf(arg: string | undefined): string {
  const dir = arg ?? process.cwd();
  try {
    return gitlog.repoRoot(dir);
  } catch {
    fail(`${dir} is not inside a git repository`);
  }
}

function fail(msg: string, code = 1): never {
  process.stderr.write(`cis: ${msg}\n`);
  process.exit(code);
}

const print = (s: string) => process.stdout.write(s + "\n");
const printJson = (v: unknown) => print(JSON.stringify(v, null, 2));

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      C: { type: "string", short: "C" },
      json: { type: "boolean", default: false },
      coverage: { type: "string", multiple: true },
      limit: { type: "string" },
      all: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    print(HELP);
    return cmd || values.help ? 0 : 2;
  }
  const repo = repoOf(values.C);
  const limit = values.limit !== undefined ? Number(values.limit) : undefined;

  switch (cmd) {
    case "index": {
      const say = values.json ? undefined : (m: string) => process.stderr.write(`  ${m}\n`);
      if (say) process.stderr.write(`Indexing ${repo}\n`);
      const stats = await build(repo, { reports: values.coverage?.map((p) => resolve(p)), progress: say });
      if (values.json) printJson(stats);
      else {
        print(
          `Indexed ${stats.functions} functions in ${stats.files} files (${stats.testFiles} test files) in ${stats.seconds}s. ` +
            `Coverage: ${stats.coverageReports.join(", ") || "none"}.`,
        );
        print("Next: `cis map` for the worst files, `cis show <function>` for one function.");
      }
      return 0;
    }
    case "map": {
      const rows = views.fileRows(connect(repo), rest[0] ?? "");
      if (values.json) printJson(limit ? rows.slice(0, limit) : rows);
      else print(views.renderMap(rows, limit ?? 20));
      return 0;
    }
    case "show": {
      const query = rest[0];
      if (!query) fail("show needs a function name, id or file path", 2);
      const db = connect(repo);
      const matches = views.findFunctions(db, query);
      if (!matches.length) fail(`no function matches '${query}'`);
      const all = values.all || matches.every((m) => m.path === query); // a file path asks for all its functions
      if (matches.length > 1 && !all) {
        if (values.json) printJson(matches.map((m) => m.id));
        else {
          print(`${matches.length} functions match '${query}'; pick one by id or pass --all:`);
          for (const m of matches.slice(0, 25)) print(`  ${m.id}`);
        }
        return 2;
      }
      const details = matches.map((m) => views.functionDetail(db, m));
      if (values.json) printJson(all ? details : details[0]);
      else print(details.map(views.renderFunction).join("\n\n"));
      return 0;
    }
    case "status": {
      const s = views.status(connect(repo));
      if (values.json) printJson(s);
      else {
        for (const [k, v] of Object.entries(s)) {
          const label = k.replace(/[A-Z]/g, (c) => " " + c.toLowerCase());
          print(`${label.padEnd(22)} ${Array.isArray(v) ? v.join(", ") || "—" : v}`);
        }
      }
      return 0;
    }
    default:
      fail(`unknown command '${cmd}'\n\n${HELP}`, 2);
  }
}

export function run() {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => fail(e instanceof NoIndexError ? e.message : (e?.stack ?? String(e))),
  );
}
