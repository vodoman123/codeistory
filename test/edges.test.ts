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

const RACES = `
def register(session, user_in):
    user = crud.get_user_by_email(session=session, email=user_in.email)
    if user:
        raise HTTPException(status_code=400, detail="exists")
    user = crud.create_user(session=session, user_create=user_in)
    return user

def buy(session, item_id, qty):
    item = session.get(Item, item_id)
    if item.stock < qty:
        raise HTTPException(status_code=409)
    item.stock -= qty
    session.add(item)
    session.commit()

def buy_locked(session, item_id, qty):
    item = session.exec(select(Item).where(Item.id == item_id).with_for_update()).one()
    if item.stock < qty:
        raise HTTPException(status_code=409)
    item.stock -= qty
    session.commit()

def rename(session, item_id, name):
    item = session.get(Item, item_id)
    if not item:
        raise HTTPException(status_code=404)
    item.name = name
    session.add(item)

def memo(cache, key):
    value = cache.get(key)
    if value is None:
        return None
    seen.add(key)
`;

test("check-then-act (#44): a duplicate after an existence check, an oversell after a stock check; locks and plain saves aren't races", async () => {
  const { racesOf } = await import("../src/edges.ts");
  const r = (name: string) => racesOf("shop.py", RACES, fnIn(RACES, name));
  const reg = r("register");
  assert.equal(reg.length, 1);
  assert.deepEqual([reg[0].kind, reg[0].read, reg[0].write, reg[0].readLine, reg[0].checkLine, reg[0].writeLine], ["duplicate", "crud.get_user_by_email", "crud.create_user", 3, 4, 6]);
  const buy = r("buy");
  assert.equal(buy.length, 1);
  assert.equal(buy[0].kind, "lost-update");
  assert.deepEqual(r("buy_locked"), [], "with_for_update makes the check and the write one step");
  assert.deepEqual(r("rename"), [], "saving what was read, with no arithmetic on it, isn't a race");
  assert.deepEqual(r("memo"), [], "an in-memory cache isn't shared storage");
});

const REDIRECT = `
export async function submit(form) {
  setIsSubmitting(true);
  try {
    await onSubmit(form);
  } catch {
    setIsSubmitting(false);
  }
  // Do not reset to false since we do a redirect.
}

export async function verify(token) {
  setIsLoading(true);
  try {
    await api.verify(token);
  } catch (err) {
    await navigate('/verify');
  }
  setIsLoading(false);
}
`;

test("not leaks: left on after success on purpose (the page navigates away), or a failure while handling a failure", () => {
  assert.deepEqual(leaks("r.ts", REDIRECT, "submit"), [], "undone only on failure: success keeps it on deliberately");
  assert.deepEqual(leaks("r.ts", REDIRECT, "verify"), [], "an await inside the catch failing isn't a new path");
});

test("races: a transaction alone isn't protection, a lock is; a lock held by every caller counts", async () => {
  const { races } = await import("../src/edges.ts");
  const { build } = await import("../src/indexer.ts");
  const { connect } = await import("../src/store.ts");
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const r = mkdtempSync(join(tmpdir(), "cis-races-lock-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const w = (rel: string, t: string) => (mkdirSync(dirname(join(r, rel)), { recursive: true }), writeFileSync(join(r, rel), t));
  w(
    "shop/orders.py",
    [
      "def create_order(checkout):",
      "    order = Order.objects.filter(token=checkout.token).first()",
      "    if order is not None:",
      "        return order",
      "    return Order.objects.create(token=checkout.token)",
      "",
      "def complete(pk):",
      "    with transaction.atomic():",
      "        checkout = Checkout.objects.select_for_update().filter(pk=pk).first()",
      "        return create_order(checkout)",
      "",
      "def redeem(code):",
      "    with transaction.atomic():",
      "        voucher = Voucher.objects.filter(code=code).first()",
      "        if voucher is not None:",
      "            raise ValueError('used')",
      "        return Voucher.objects.create(code=code)",
      "",
    ].join("\n"),
  );
  await build(r);
  const db = connect(r);
  const found = races(r, db).map((x) => x.name);
  db.close();
  assert.deepEqual(found, ["redeem"], "create_order is only reached under complete()'s row lock; redeem's transaction doesn't stop two redeems");
});
