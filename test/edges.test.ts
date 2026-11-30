/** Edge-case checks (Stage 4). Set but never unset (#42): left on along some path, undone along others. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { leaksOf, eventsOf } = await import("../src/edges.ts");
await initParsers();

const fnIn = (src: string, name: string) => {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => new RegExp(`(function|def|const)\\s+${name}\\b`).test(l)) + 1;
  let end = start;
  while (end < lines.length && !/^(}|\S)/.test(lines[end] ?? "") ) end++;
  if (/^}/.test(lines[end] ?? "")) end++;
  return { id: `f::${name}`, name, start, end };
};
const leaks = (path: string, src: string, name: string) => leaksOf(path, src, fnIn(src, name));

test("events: setters, boolean fields and resource pairs; declarations aren't changes of state", () => {
  assert.deepEqual(eventsOf("  setLoading(true); setError(null)").map((e) => [e.key, e.open]), [["setLoading", true]]);
  assert.deepEqual(eventsOf("    self.busy = False").map((e) => [e.key, e.open]), [["self.busy", false]]);
  assert.deepEqual(eventsOf("  const done = false;"), []);
  assert.deepEqual(eventsOf("  if (x === true) {}"), []);
  assert.deepEqual(eventsOf("  lock.acquire()").map((e) => [e.key, e.open]), [["acquire:lock", true]]);
  assert.deepEqual(eventsOf("  window.removeEventListener('resize', f)").map((e) => [e.key, e.open]), [["listener:window'resize'", false]]);
});

const TS = `
export async function save(form) {
  setLoading(true);
  const res = await api.post(form);
  setLoading(false);
  return res;
}

export async function saveSafely(form) {
  setLoading(true);
  try {
    return await api.post(form);
  } finally {
    setLoading(false);
  }
}

export function submit(form) {
  setBusy(true);
  if (!form.valid) return;
  send(form);
  setBusy(false);
}

export function open() {
  setIsOpen(true);
}

export async function load() {
  setLoading(true);
  try {
    await api.get();
  } catch (e) {
    setLoading(false);
    throw e;
  }
  setLoading(false);
}
`;

test("an awaited call that fails leaves loading on; finally or catch fixes it", () => {
  const save = leaks("a.ts", TS, "save");
  assert.equal(save.length, 1);
  assert.deepEqual([save[0].key, save[0].exit, save[0].setLine, save[0].exitLine, save[0].undoneAt], ["setLoading", "await-fails", 3, 4, [5]]);
  assert.match(save[0].what, /loading is left on/);
  assert.deepEqual(leaks("a.ts", TS, "saveSafely"), [], "finally runs on every way out");
  assert.deepEqual(leaks("a.ts", TS, "load"), [], "the catch undoes it before rethrowing");
});

test("an early return skips the undo; a function that only sets is a toggle, not a leak", () => {
  const submit = leaks("a.ts", TS, "submit");
  assert.equal(submit.length, 1);
  assert.deepEqual([submit[0].key, submit[0].exit, submit[0].exitLine], ["setBusy", "return", 20]);
  assert.deepEqual(submit[0].path_.map((p) => p.took), ["if !form.valid"]);
  assert.deepEqual(leaks("a.ts", TS, "open"), []);
});

const PY = `
def transfer(lock, a, b, amount):
    lock.acquire()
    if a.balance < amount:
        return False
    a.balance -= amount
    b.balance += amount
    lock.release()
    return True

def transfer_safely(lock, a, b, amount):
    lock.acquire()
    try:
        if a.balance < amount:
            return False
        a.balance -= amount
        return True
    finally:
        lock.release()
`;

test("python: a lock released on the happy path but not on the early return", () => {
  const t = leaks("bank.py", PY, "transfer");
  assert.equal(t.length, 1);
  assert.deepEqual([t[0].key, t[0].exit, t[0].exitLine], ["acquire:lock", "return", 5]);
  assert.match(t[0].what, /lock is never released/);
  assert.deepEqual(leaks("bank.py", PY, "transfer_safely"), []);
});

const NOISE = `
export function stream(signal) {
  const read = async function* () {
    signal.addEventListener('abort', stop);
    try {
      while (true) {
        await reader.read();
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
  return read();
}

export function explain(found) {
  let fishy = false;
  if (found) {
    fishy = true;
  }
  return fishy;
}

export function restart() {
  if (this.promise) {
    this.restartPending = true;
    return this.promise;
  }
  this.promise = (async () => {
    this.restartPending = false;
  })();
}
`;

test("not leaks: a nested function's own try/finally, a local flag, an undo that runs later in a callback", () => {
  assert.deepEqual(leaks("n.ts", NOISE, "stream"), [], "the inner generator's lines belong to it");
  assert.deepEqual(leaks("n.ts", NOISE, "explain"), [], "a local boolean ends with the function");
  assert.deepEqual(leaks("n.ts", NOISE, "restart"), [], "the reset inside the async callback isn't on this path");
});
