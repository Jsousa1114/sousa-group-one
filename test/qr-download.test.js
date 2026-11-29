"use strict";
// Downloading an invoice: its QR slip is included when it can be made; otherwise the PDF comes
// without it and the reason is given (header X-QR-Problem).
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "qr-download-tests-secret-at-least-32-chars";
let db, server, url, token;
const admin = { id: 1, role: "admin", company: "group" };
const get = async (path) => {
  const res = await fetch(url + "/api/" + path, { headers: { Authorization: "Bearer " + token } });
  return { status: res.status, problem: decodeURIComponent(res.headers.get("x-qr-problem") || ""), bytes: Buffer.from(await res.arrayBuffer()) };
};
const ids = {};

test.before(async () => {
  db = await database();
  await migrate(db);
  await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES('qr@test.invalid',$1,'admin','QR','','group')", [await bcrypt.hash("A-Strong-Test-Password", 4)]);
  const d = D.emptyState();
  // A client known only by name and town (a régie met through a repair).
  d.clients = [{ id: "c1", company: "home", name: "Régie du Lac SA", city: "Lausanne", country: "CH", email: "" }];
  d.companies.find((c) => c.id === "home").billing = { street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", country: "CH", iban: "CH9300762011623852957" };
  const make = (title) => D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title, date: "2026-11-20", due: "2026-12-20", lines: [{ description: "Dépannage", quantity: 1, unitPrice: 150, vatRate: 8.1 }] } }).result;
  const issued = make("Émise");
  D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: issued.id } });
  ids.issued = issued.id;
  ids.draft = make("Brouillon").id;
  const quote = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Devis", date: "2026-11-20", valid: "2026-12-20", lines: [{ description: "x", quantity: 1, unitPrice: 100, vatRate: 8.1 }] } }).result;
  ids.quote = quote.id;
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  token = (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "qr@test.invalid", password: "A-Strong-Test-Password" }) })).json()).token;
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

test("an issued invoice is downloaded with its QR slip, even for a client without full address", async () => {
  const withQr = await get(`state/finance/invoices/${ids.issued}.pdf?qr=auto`);
  const plain = await get(`state/finance/invoices/${ids.issued}.pdf`);
  assert.equal(withQr.status, 200);
  assert.equal(withQr.problem, "");
  assert.equal(withQr.bytes.subarray(0, 5).toString(), "%PDF-");
  assert.ok(withQr.bytes.length > plain.bytes.length, "the slip is in the PDF");
});

test("a draft, a quote or a company without address: the PDF comes without the slip, and says why", async () => {
  const draft = await get(`state/finance/invoices/${ids.draft}.pdf?qr=auto`);
  assert.equal(draft.status, 200);
  assert.match(draft.problem, /une fois la facture émise/);
  const quote = await get(`state/finance/quotes/${ids.quote}.pdf?qr=auto`);
  assert.equal(quote.status, 200);
  // A quote in draft: its deposit slip (if it asks for one) comes once it is issued.
  assert.match(quote.problem, /une fois le devis émis/);
  // The company's address removed: the issued invoice still downloads, the reason is given.
  const row = (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;
  const data = typeof row === "string" ? JSON.parse(row) : row;
  data.companies.find((c) => c.id === "home").billing.street = "";
  data.invoices.find((i) => i.id === ids.issued).issuer.billing.street = "";
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(data)]);
  const noAddress = await get(`state/finance/invoices/${ids.issued}.pdf?qr=auto`);
  assert.equal(noAddress.status, 200);
  assert.match(noAddress.problem, /adresse de votre entreprise : indiquez la rue/);
  // Asked explicitly (qr=1), the error is returned.
  assert.equal((await get(`state/finance/invoices/${ids.issued}.pdf?qr=1`)).status, 400);
});
