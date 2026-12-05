"use strict";
// Payment reminders of an invoice: 1st, 2nd, then the last one, noted on the invoice; their PDF
// carries the reminder heading and the QR slip of what is still due.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { renderPDF } = require("../finance-pdf");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "invoice-reminder-tests-secret-at-least-32-chars";
const admin = { id: 1, role: "admin", company: "group" };
const employee = { id: 2, role: "employee", company: "home", employee_id: "e1" };
const billing = { street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", country: "CH", iban: "CH9300762011623852957", vatNumber: "CHE-123.456.789 TVA" };

function setup() {
  const d = D.emptyState();
  d.clients = [{ id: "c1", company: "home", name: "Mme Rossi", street: "Rue du Lac", buildingNumber: "8", zip: "1095", city: "Lutry", country: "CH", email: "rossi@test.invalid" }];
  d.employees = [{ id: "e1", name: "Marco", company: "home" }];
  d.companies.find((c) => c.id === "home").billing = billing;
  const make = (title, due) => D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title, date: "2026-10-01", due, lines: [{ description: "Intervention", quantity: 1, unitPrice: 280, vatRate: 8.1 }] } }).result;
  const late = make("Dépannage éclairage", "2026-10-31");
  D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: late.id } });
  const draft = make("Brouillon", "2026-10-31");
  return { d, late, draft };
}

test("three reminders are noted on an unpaid invoice, then no more", () => {
  const { d, late } = setup();
  for (const [i, method] of [[1, "pdf"], [2, "email"], [3, "post"]]) {
    const r = D.applyCommand(d, admin, { action: "invoice.reminder", payload: { id: late.id, method, date: "2026-11-1" + i } }).result;
    assert.equal(r.reminders.length, i);
    assert.deepEqual({ level: r.reminders[i - 1].level, method: r.reminders[i - 1].method, date: r.reminders[i - 1].date }, { level: i, method, date: "2026-11-1" + i });
  }
  assert.throws(() => D.applyCommand(d, admin, { action: "invoice.reminder", payload: { id: late.id } }), /dernier rappel/i);
});

test("no reminder for a draft, a paid invoice, or without finance rights", () => {
  const { d, late, draft } = setup();
  assert.throws(() => D.applyCommand(d, admin, { action: "invoice.reminder", payload: { id: draft.id } }), /Émettez la facture/);
  assert.throws(() => D.applyCommand(d, employee, { action: "invoice.reminder", payload: { id: late.id } }), /Accès refusé/);
  D.applyCommand(d, admin, { action: "create", collection: "payments", payload: { invoice: late.id, amount: late.amount, date: "2026-11-20", method: "Virement" } });
  assert.throws(() => D.applyCommand(d, admin, { action: "invoice.reminder", payload: { id: late.id } }), /payée/);
});

test("the reminder PDF renders for each level, with its QR slip", async () => {
  const { d, late } = setup();
  const issuer = { ...d.companies.find((c) => c.id === "home"), billing };
  const customer = d.clients[0];
  const plain = await renderPDF(late, "invoices", issuer, customer, true);
  for (const reminder of [1, 2, 3]) {
    const pdf = await renderPDF(late, "invoices", issuer, customer, true, { reminder });
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.notEqual(pdf.length, plain.length, "the reminder changes the document");
  }
});

test("the download route gives the reminder PDF, and refuses it for a draft", async () => {
  const db = await database();
  await migrate(db);
  await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES('rem@test.invalid',$1,'admin','R','','group')", [await bcrypt.hash("A-Strong-Test-Password", 4)]);
  const { d, late, draft } = setup();
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  const server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = "http://127.0.0.1:" + server.address().port;
  try {
    const token = (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "rem@test.invalid", password: "A-Strong-Test-Password" }) })).json()).token;
    const get = (path) => fetch(url + "/api/" + path, { headers: { Authorization: "Bearer " + token } });
    const ok = await get(`state/finance/invoices/${late.id}.pdf?qr=auto&reminder=2`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-disposition"), new RegExp(`${late.id}-rappel-2\\.pdf`));
    assert.equal(Buffer.from(await ok.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    const refused = await get(`state/finance/invoices/${draft.id}.pdf?reminder=1`);
    assert.equal(refused.status, 400);
  } finally {
    server.close();
    await db.end?.();
  }
});
