"use strict";
// An issued invoice corrected (back to draft, same number, next version) or deleted (to the
// trash for 30 days, with its reason), with the rules that keep the accounts right.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "invoice-edit-delete-tests-secret-at-least-32-chars";
const admin = { id: 1, role: "admin", company: "group" };
const lines = [{ description: "Tableau électrique", quantity: 1, unitPrice: 2000, vatRate: 8.1 }];
function fixture() {
  const d = D.emptyState();
  d.companies.find((c) => c.id === "home").billing = { street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", country: "CH", iban: "CH9300762011623852957" };
  d.clients = [{ id: "c1", company: "home", name: "Famille Dubois", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", country: "CH", status: "Actif" }];
  return d;
}
const cmd = (d, action, payload, u = admin) => D.applyCommand(d, u, { action, payload }).result;
function issuedInvoice(d) {
  const inv = D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", due: "2026-12-20", lines } }).result;
  cmd(d, "invoice.issue", { id: inv.id });
  return inv;
}
// A quote with a 30 % deposit received, accepted, converted and issued (the deposit is carried).
function invoiceWithDeposit(d) {
  const q = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", depositPercent: 30, lines } }).result;
  cmd(d, "quote.issue", { id: q.id });
  cmd(d, "quote.deposit", { id: q.id, amount: 648.6, date: "2026-11-25", method: "Virement" });
  cmd(d, "quote.decide", { id: q.id, status: "Accepté", note: "Signé" });
  const inv = cmd(d, "quote.convert", { id: q.id, date: "2026-11-29", due: "2026-12-29" });
  cmd(d, "invoice.issue", { id: inv.id });
  return { q, inv };
}

test("an issued invoice is corrected: back to draft, same number, version 2, then issued again", () => {
  const d = fixture();
  const inv = issuedInvoice(d);
  const client = { id: 9, role: "client", company: "home", client_id: "c1" };
  assert.equal(D.viewState(d, client).invoices.length, 1);
  cmd(d, "invoice.reopen", { id: inv.id });
  assert.equal(inv.status, "Brouillon");
  assert.equal(inv.version, 2);
  assert.equal(inv.issuer, undefined, "issued again with that day's details");
  assert.equal(inv.history.at(-1).action, "Remise en brouillon pour modification");
  assert.equal(D.viewState(d, client).invoices.length, 0, "out of the client area while it is corrected");
  cmd(d, "finance.update", { kind: "invoices", id: inv.id, company: "home", clientId: "c1", title: "Cuisine (corrigée)", date: "2026-11-20", due: "2026-12-20", lines: [{ ...lines[0], unitPrice: 2100 }] });
  assert.equal(inv.title, "Cuisine (corrigée)");
  assert.equal(inv.amount, 2270.1);
  cmd(d, "invoice.issue", { id: inv.id });
  assert.equal(inv.status, "Émise");
  assert.equal(d.invoices.length, 1, "the same invoice, not a new one");
  // A draft that was issued before is not deleted for good.
  cmd(d, "invoice.reopen", { id: inv.id });
  assert.throws(() => cmd(d, "finance.delete", { kind: "invoices", id: inv.id }), /déjà été émise/);
});

test("not once money or a credit note is recorded; the deposit of its quote stays and counts", () => {
  const d = fixture();
  const paid = issuedInvoice(d);
  D.applyCommand(d, admin, { action: "create", collection: "payments", payload: { invoice: paid.id, amount: 100, date: "2026-11-25", method: "Virement" } });
  assert.throws(() => cmd(d, "invoice.reopen", { id: paid.id }), /paiement ou un avoir/);
  const credited = issuedInvoice(d);
  D.applyCommand(d, admin, { action: "create", collection: "payments", payload: { invoice: credited.id, amount: 50, date: "2026-11-25", method: "Avoir", kind: "credit", creditNote: "AV-1" } });
  assert.throws(() => cmd(d, "invoice.reopen", { id: credited.id }), /paiement ou un avoir/);
  assert.throws(() => cmd(d, "invoice.reopen", { id: issuedInvoice(d).id }, { id: 5, role: "hr", company: "home" }), /Accès refusé/);

  const { inv } = invoiceWithDeposit(fixture());
  const d2 = fixture();
  const { inv: withDeposit } = invoiceWithDeposit(d2);
  assert.equal(inv.status, "Partiellement payée");
  assert.ok(d2.payments[0].fromQuoteDeposit, "the carried deposit is marked");
  cmd(d2, "invoice.reopen", { id: withDeposit.id });
  const update = (unitPrice) => cmd(d2, "finance.update", { kind: "invoices", id: withDeposit.id, company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-29", due: "2026-12-29", lines: [{ ...lines[0], unitPrice }] });
  assert.throws(() => update(500), /inférieur à ce qui est déjà reçu/);
  update(2200);
  assert.equal(withDeposit.paid, 648.6, "the deposit received is kept");
  cmd(d2, "invoice.issue", { id: withDeposit.id });
  assert.equal(withDeposit.status, "Partiellement payée");
  assert.equal(d2.payments.length, 1, "the deposit is not carried twice");
});

test("an issued invoice goes to the trash with its reason, frees its quote, and comes back", async () => {
  const db = await database();
  await migrate(db);
  await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES('fin@test.invalid',$1,'admin','Fin','','group'),('boss@test.invalid',$1,'manager','Boss','','home')", [await bcrypt.hash("A-Strong-Test-Password", 4)]);
  const d = fixture();
  const q = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", lines } }).result;
  cmd(d, "quote.issue", { id: q.id });
  cmd(d, "quote.decide", { id: q.id, status: "Accepté", note: "Signé" });
  const inv = cmd(d, "quote.convert", { id: q.id, date: "2026-11-29", due: "2026-12-29" });
  cmd(d, "invoice.issue", { id: inv.id });
  const withPayment = issuedInvoice(d);
  D.applyCommand(d, admin, { action: "create", collection: "payments", payload: { invoice: withPayment.id, amount: 10, date: "2026-11-25", method: "Virement" } });
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  const server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = "http://127.0.0.1:" + server.address().port;
  const login = async (email) => (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "A-Strong-Test-Password" }) })).json()).token;
  try {
    const token = await login("fin@test.invalid");
    const post = (path, body, t = token) => fetch(url + "/api/" + path, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const state = async () => (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;
    assert.equal((await post("pro/trash", { kind: "invoices", id: inv.id })).status, 400, "the reason is asked for");
    assert.equal((await post("pro/trash", { kind: "invoices", id: withPayment.id, reason: "Erreur" })).status, 400, "not with a payment");
    assert.equal((await post("pro/trash", { kind: "invoices", id: inv.id, reason: "Facture faite en double" }, await login("boss@test.invalid"))).status, 403);
    const out = await post("pro/trash", { kind: "invoices", id: inv.id, reason: "Facture faite en double" });
    assert.equal(out.status, 200);
    const { trashId } = await out.json();
    let s = await state();
    const trashed = s.invoices.find((x) => x.id === inv.id);
    assert.ok(trashed.deletedAt);
    assert.equal(trashed.deleteReason, "Facture faite en double");
    assert.equal(s.quotes.find((x) => x.id === q.id).invoiceId, undefined, "the quote may be invoiced again");
    const label = (await db.query("SELECT label FROM pro_trash WHERE id=$1", [trashId])).rows[0].label;
    assert.match(label, /Facture faite en double/);
    // Back from the trash: the quote points to it again.
    assert.equal((await post(`pro/trash/${trashId}/restore`, {})).status, 200);
    s = await state();
    assert.equal(s.invoices.find((x) => x.id === inv.id).deletedAt, undefined);
    assert.equal(s.quotes.find((x) => x.id === q.id).invoiceId, inv.id);
    // Trashed again, the quote invoiced anew: the old one cannot come back over it.
    const again = await (await post("pro/trash", { kind: "invoices", id: inv.id, reason: "Doublon" })).json();
    const sd = await state();
    const second = D.applyCommand(sd, admin, { action: "quote.convert", payload: { id: q.id, date: "2026-11-30", due: "2026-12-30" } }).result;
    await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(sd)]);
    assert.notEqual(second.id, inv.id, "a new number");
    assert.equal((await post(`pro/trash/${again.trashId}/restore`, {})).status, 400);
  } finally {
    server.close();
    await db.end();
  }
});
