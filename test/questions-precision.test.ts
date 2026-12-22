/** Import questions worth answering: no framework false alarms, readable wording, honest about unread code. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const Q = await import("../src/questions.ts");

before(() => initParsers());

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

const FILES: Record<string, string> = {
  "package.json": '{"name":"notes","dependencies":{"expo-router":"*","@tanstack/react-query":"*","swr":"*"}}',
  "lib/api.ts": `import { supabase } from "./supabase";
export async function fetchNotes() {
  const { data, error } = await supabase.from("notes").select("*");
  if (error) throw error;
  return data;
}
export async function fetchTags() {
  const res = await fetch("/tags");
  if (!res.ok) throw new Error("tags failed");
  return res.json();
}
export async function saveNote(n: string) {
  const res = await fetch("/notes", { method: "POST", body: n });
  if (!res.ok) throw new Error("save failed");
}
export async function uploadPhoto(uri: string) {
  const res = await fetch(uri);
  if (!res.ok) throw new Error("upload failed");
}
`,
  "app/index.tsx": `import { useQuery, useMutation } from "@tanstack/react-query";
import useSWR from "swr";
import { useState } from "react";
import { fetchNotes, fetchTags, saveNote, uploadPhoto } from "../lib/api";
import { supabase } from "../lib/supabase";

export default function Home() {
  const notes = useQuery({ queryKey: ["notes"], queryFn: fetchNotes });
  const tags = useSWR("tags", fetchTags);
  const save = useMutation({ mutationFn: (n: string) => saveNote(n) });
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  async function onRefresh() {
    setRefreshing(true);
    await Promise.all([notes.refetch(), notes.refetch()]);
    setRefreshing(false);
  }
  async function onSignIn() {
    setLoading(true);
    const { error } = await supabase.auth.signInWithOtp({ email: "a@b.c" });
    setLoading(false);
  }
  async function onPublish() {
    setSaving(true);
    await fetch("/publish", { method: "POST" });
    setSaving(false);
  }
  async function onPhoto() {
    try { await uploadPhoto("file://x"); }
    catch { /* optional: the note saves without a photo */ }
  }
  if (!notes.data) throw new Error("no notes yet");
  return null;
}

export function ErrorBoundary() { return null; }
`,
  "lib/supabase.ts": `export const supabase: any = {};\n`,
};

async function makeRepo(): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), "cis-q-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(FILES)) write(r, p, t);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  return r;
}

test("framework-handled failures aren't questions; the real ones are, in plain sentences", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const qs = Q.questions(r, db);
  const titles = qs.map((q) => q.title);
  // TanStack Query (queryFn, mutationFn), SWR, an error boundary for a render throw, a commented catch: no question
  assert.ok(!titles.some((t) => /fetchNotes|tags failed|save failed|no notes yet|upload failed|throw error/.test(t)), titles.join("\n"));
  // supabase reports in its result; refetches resolve: no "stays on"
  assert.ok(!titles.some((t) => /refreshing|loading stays/.test(t)), titles.join("\n"));
  // a real one, worded as a sentence
  assert.deepEqual(titles.filter((t) => /saving/.test(t)), ["Home.onPublish: saving stays on if fetch fails. Fix it?"]);
  db.close();
});

test("question wording, kind by kind", () => {
  const files = new Map<string, string[]>([["a.ts", ["", "  await api.save(x);"]]]);
  assert.equal(Q.leakTitle("/nope", { name: "Form.submit", key: "setBusy", what: "busy is left on", path: "a.ts", exit: "await-fails", exitLine: 2 }, files), "Form.submit: busy stays on if save fails. Fix it?");
  assert.equal(Q.leakTitle("/nope", { name: "Job.run", key: "this.lock", what: "this.lock is left held", path: "a.ts", exit: "throw", exitLine: 1 }, files), "Job.run: this.lock stays held if it throws. Fix it?");
  assert.equal(Q.leakTitle("/nope", { name: "f", key: "flag", what: "flag is left set", path: "a.ts", exit: "return", exitLine: 1 }, files), "f: flag stays set if it returns early. Fix it?");
  assert.match(Q.renderQuestions([]), /^No open questions: the checks found nothing only you can decide\.$/);
  assert.match(Q.renderQuestions([], 20, "The checks behind these questions don't read Swift or Kotlin yet, so they say nothing about 3 Swift files."), /^No open questions in the code the checks read\. The checks .* 3 Swift files\.$/);
});

test("a throw a caller catches and logs isn't a question; with one caller that doesn't, it names that path", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-q2-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", '{"name":"jobs"}');
  write(r, "functions/sync/index.ts", `async function fetchPage(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("page failed " + res.status);
  return res.json();
}
Deno.serve(async (req) => {
  for (const url of ["a", "b"]) {
    try {
      await fetchPage(url);
    } catch (err) {
      console.error("failed for", url, err);
    }
  }
  return new Response("ok");
});
`);
  write(r, "functions/digest/index.ts", `async function loadFeed(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("feed failed " + res.status);
  return res.json();
}
async function viaLoggedCaller() {
  try { return await loadFeed("x"); } catch (e) { console.error(e); return null; }
}
async function viaQuietCaller() {
  return await loadFeed("y");
}
Deno.serve(async (req) => {
  await viaLoggedCaller();
  await viaQuietCaller();
  return new Response("ok");
});
`);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  const db = connect(r);
  const qs = Q.questions(r, db).filter((q) => q.kind === "silent");
  assert.ok(!qs.some((q) => /page failed/.test(q.title)), "fetchPage's only call is inside a try that logs");
  const feed = qs.find((q) => /feed failed/.test(q.title));
  assert.ok(feed, "loadFeed is also reached by a caller that doesn't log");
  assert.match(feed!.detail, /Unlogged on: .*viaQuietCaller\(\) → loadFeed\(\)\./);
  db.close();
});
