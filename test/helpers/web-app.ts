/** A small generic web shop (Express), for tests of entry points, flows and "how does X work" questions. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { build } = await import("../../src/indexer.ts");

export const SERVER = `import express from "express";
import { signup, login, resetPassword, deleteAccount } from "./accounts";
import { listProducts, getProduct } from "./catalog";
import { addToCart, checkout, getOrder, handleStripeEvent } from "./orders";
import { wifiHelp, kickGuest } from "./guests";

const app = express();
app.post("/signup", signup);
app.post("/login", login);
app.post("/password-reset", resetPassword);
app.delete("/account", deleteAccount);
app.get("/products", listProducts);
app.get("/products/:id", getProduct);
app.post("/cart/items", addToCart);
app.post("/checkout", checkout);
app.get("/orders/:id", getOrder);
app.post("/webhooks/stripe", handleStripeEvent);
app.get("/health", (req, res) => res.send("ok"));
app.get("/guest", (req, res) => res.sendFile("guest.html", { root: "public" }));
app.get("/help/wifi", wifiHelp);
app.post("/guests/:id/kick", kickGuest);
app.listen(3000);
`;

export const ACCOUNTS = `import { db } from "./db";
import { mailer } from "./mail";

/** Creates an account and sends the welcome email. */
export async function signup(req, res) {
  if (!validEmail(req.body.email)) return res.status(400).send("bad email");
  const hash = await hashPassword(req.body.password);
  const user = await db.users.insert({ email: req.body.email, hash });
  await sendWelcomeEmail(user);
  res.json(user);
}

export async function login(req, res) {
  const user = await db.users.findByEmail(req.body.email);
  if (!user || !(await checkPassword(req.body.password, user.hash))) return res.status(401).send("wrong email or password");
  res.json({ token: issueToken(user) });
}

/** Emails a link to choose a new password. */
export async function resetPassword(req, res) {
  const user = await db.users.findByEmail(req.body.email);
  if (user) await mailer.send(user.email, "Reset your password", resetLink(user));
  res.status(204).end();
}

export async function deleteAccount(req, res) {
  await db.orders.anonymize(req.user.id);
  await db.users.remove(req.user.id);
  res.status(204).end();
}

function validEmail(e) { return /@/.test(e); }
async function hashPassword(p) { return bcrypt.hash(p, 12); }
async function checkPassword(p, h) { return bcrypt.compare(p, h); }
function issueToken(user) { return jwt.sign({ id: user.id }); }
function resetLink(user) { return "https://shop.example/reset?u=" + user.id; }
async function sendWelcomeEmail(user) { await mailer.send(user.email, "Welcome!", "Thanks for joining"); }
`;

export const CATALOG = `import { db } from "./db";

/** Lists products, filtered by a search query when there is one. */
export async function listProducts(req, res) {
  const q = req.query.q;
  const rows = q ? await searchProducts(q) : await db.products.all();
  res.json(rows);
}

export async function getProduct(req, res) {
  const p = await db.products.get(req.params.id);
  if (!p) return res.status(404).send("no such product");
  res.json(p);
}

async function searchProducts(q) { return db.products.where("name ilike ?", "%" + q + "%"); }
`;

export const ORDERS = `import { db } from "./db";
import { stripe } from "./stripe";

export async function addToCart(req, res) {
  const cart = await db.carts.forUser(req.user.id);
  await db.carts.addItem(cart.id, req.body.productId, req.body.quantity ?? 1);
  res.status(201).end();
}

/** Charges the card for the cart and creates the order. */
export async function checkout(req, res) {
  const cart = await db.carts.forUser(req.user.id);
  if (!cart.items.length) return res.status(400).send("empty cart");
  const charge = await chargeCard(cart, req.body.paymentMethod);
  const order = await db.orders.insert({ user: req.user.id, charge: charge.id, status: "pending" });
  res.json(order);
}

export async function getOrder(req, res) {
  res.json(await db.orders.get(req.params.id));
}

/** Stripe's webhook: a payment that succeeded marks its order paid. */
export async function handleStripeEvent(req, res) {
  const event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"]);
  if (event.type === "payment_intent.succeeded") await markOrderPaid(event.data.object.id);
  res.status(200).end();
}

async function chargeCard(cart, method) { return stripe.paymentIntents.create({ amount: total(cart), payment_method: method, confirm: true }); }
function total(cart) { return cart.items.reduce((s, i) => s + i.price * i.quantity, 0); }
async function markOrderPaid(chargeId) { await db.orders.update({ charge: chargeId }, { status: "paid" }); }
`;

export const GUEST_PAGE = `<!doctype html>
<html><body><div id="app"></div>
<script>
// Draws whatever the server says this phone should see.
function render(s) {
  if (s.kind === "join") {
    app.innerHTML = '<input id="name"><button>Join</button>';
    app.querySelector("button").onclick = () => send({ name: app.querySelector("#name").value });
  } else if (s.kind === "vote") {
    app.innerHTML = s.options.map((o) => "<button>" + o + "</button>").join("");
  } else if (s.kind === "results") {
    app.innerHTML = "<h1>" + s.winner + "</h1>";
  }
}
function send(body) { return fetch("/answer", { method: "POST", body: JSON.stringify(body) }); }
</script></body></html>
`;

export const GUESTS = `/** Explains how to connect to the guest Wi-Fi before opening the page. */
export function wifiHelp(req, res) { res.send("Connect to the host's guest Wi-Fi"); }

/** Removes a guest from the room. Their page goes back to the join screen. */
export function kickGuest(req, res) { rooms.remove(req.params.id); res.status(204).end(); }
`;

export function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

export async function makeWebRepo(): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), "cis-web-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", '{"name":"shop","dependencies":{"express":"4"}}');
  write(r, "src/server.ts", SERVER);
  write(r, "src/accounts.ts", ACCOUNTS);
  write(r, "src/catalog.ts", CATALOG);
  write(r, "src/orders.ts", ORDERS);
  write(r, "public/guest.html", GUEST_PAGE);
  write(r, "src/guests.ts", GUESTS);
  write(r, "scripts/e2e-shop.mjs", `import { chromium } from "playwright";
/** A shopper adds a product to the cart and checks out with a card. */
export async function shopperChecksOut(page) {
  await page.goto("http://localhost:3000/products");
  await page.click("text=Add to cart");
  await page.click("text=Check out");
}
`);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  return r;
}
