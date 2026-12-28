/** What a change does to stored data, read from the SQL and the Prisma schema before and after. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { changeView, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { storedChanges } from "../src/stored.ts";
import { shop } from "./helpers/shop.ts";

const DB = (cols: string, more = "") => `export const SCHEMA = \`
  -- CREATE TABLE talked_about (id INTEGER)
  CREATE TABLE IF NOT EXISTS items (${cols});
  CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
\`;
${more}`;

test("stored: new tables, altered and rebuilt ones, and one an old database won't get", async () => {
  await initParsers();
  const s = await shop();
  s.write("src/db.js", DB("id INTEGER, kind TEXT CHECK (kind IN ('a', 'b'))"));
  s.write("schema.prisma", "model Order {\n  id Int @id\n  note String\n}\nmodel Old {\n  id Int @id\n}\n");
  s.git("add", "-A");
  s.git("commit", "-qm", "db");
  s.git("checkout", "-qb", "x");
  const base = s.git("rev-parse", "HEAD").trim();
  const says = () => storedChanges(s.dir, base).map((x) => [x.what, x.existing]);
  s.edit("src/db.js", "export const SCHEMA", "// CREATE TABLE no (id INTEGER)\nexport const SCHEMA");
  assert.deepEqual(says(), [], "the same statements, on other lines");
  s.write("src/db.js", DB("id INTEGER, kind TEXT CHECK (kind IN ('a', 'b', 'c')), size INTEGER", "db.exec(`CREATE TABLE marks (item_id INTEGER, at TEXT, PRIMARY KEY (item_id))`);\ndb.exec(`UPDATE items SET size = 1`);\n"));
  assert.deepEqual(says(), [
    ["The table items is made another way: size is new; kind is “TEXT CHECK (kind IN ('a', 'b', 'c'))”, was “TEXT CHECK (kind IN ('a', 'b'))”. A database that already has it keeps the old one: nothing here alters it", true],
    ["A new table, marks: item_id, at", false],
  ]);
  s.write("src/db.js", DB("id INTEGER, kind TEXT CHECK (kind IN ('a', 'b', 'c'))", "db.exec(`CREATE TABLE items_new (id INTEGER, kind TEXT); INSERT INTO items_new SELECT * FROM items; DROP TABLE items; ALTER TABLE items_new RENAME TO items; ${SCHEMA}`);\n"));
  assert.deepEqual(says(), [["The table items is rebuilt: its rows are copied to a new one, and the old one is dropped", true]]);
  s.git("checkout", "-q", "--", "src/db.js");
  s.write("migrations/2.sql", "alter table people add column mail text;\ndelete from items where kind = 'b';\n");
  s.write("schema.prisma", "model Order {\n  id Int @id\n  note String?\n  size Int\n}\n");
  assert.deepEqual(says().sort(), [
    ["The table people is altered: add column mail text", true],
    ["Rows are deleted from items", true],
    ["The table Order: size is new; note is “String?”, was “String”", true],
    ["The table Old is gone", true],
  ].sort());
  await s.index();
  assert.match(renderChange(await s.using((db) => changeView(s.dir, db))), /What's stored changes\n[^]*! The table people is altered: add column mail text\. {2}migrations\/2\.sql:1/);
});
