"use strict";
// Companies and access accounts: a company's full details (address, phone, e-mail, website,
// VAT number, IBAN), kept when the billing settings are saved, and accounts reactivated.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { randomUUID } = require("node:crypto");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "admin-tests-secret-at-least-32-characters-long";

const admin = { id: 1, role: "admin", company: "group" };
const details = { id: "home", name: "Sousa Home Service", type: "Services", street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", country: "ch", phone: "021 555 00 00", email: "info@sousa.test", website: "www.sousa-home.ch", vatNumber: "CHE-123.456.789 TVA", iban: "CH93 0076 2011 6238 5295 7", paymentDays: "20" };

test("a company's details are saved together, cleaned and checked", () => {
  const d = D.emptyState();
  D.applyCommand(d, admin, { action: "company.update", payload: details });
  const co = d.companies.find((c) => c.id === "home");
  assert.equal(co.name, "Sousa Home Service");
  assert.deepEqual(
    { ...co.billing },
    { street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", vatNumber: "CHE-123.456.789 TVA", country: "CH", email: "info@sousa.test", phone: "021 555 00 00", website: "https://www.sousa-home.ch", iban: "CH9300762011623852957", paymentDays: 20 },
  );
  for (const [key, value, message] of [
    ["phone", "appelez-moi", /téléphone/],
    ["email", "pas-un-email", /e-mail/],
    ["website", "pas un site", /site internet/],
    ["iban", "DE89370400440532013000", /étranger/],
  ])
    assert.throws(() => D.applyCommand(d, admin, { action: "company.update", payload: { ...details, [key]: value } }), message, key);
  // A field left out is kept.
  D.applyCommand(d, admin, { action: "company.update", payload: { id: "home", name: "Sousa Home Service SA" } });
  assert.equal(co.name, "Sousa Home Service SA");
  assert.equal(co.billing.phone, "021 555 00 00");
});

test("only the administration and the direction of that company edit it", () => {
  const d = D.emptyState();
  assert.throws(() => D.applyCommand(d, { id: 2, role: "manager", company: "home" }, { action: "company.update", payload: details }), /Accès refusé/);
  assert.throws(() => D.applyCommand(d, { id: 3, role: "accounting", company: "home" }, { action: "company.update", payload: details }), /Accès refusé/);
  assert.throws(() => D.applyCommand(d, { id: 4, role: "direction", company: "tech" }, { action: "company.update", payload: details }), /non autorisée/);
  D.applyCommand(d, { id: 5, role: "direction", company: "home" }, { action: "company.update", payload: details });
  assert.equal(d.companies.find((c) => c.id === "home").billing.phone, "021 555 00 00");
});

test("the billing settings keep the phone and the website", () => {
  const d = D.emptyState();
  D.applyCommand(d, admin, { action: "company.update", payload: details });
  D.applyCommand(d, { id: 3, role: "accounting", company: "home" }, { action: "finance.settings", payload: { company: "home", street: "Route de Berne", buildingNumber: "12", zip: "1010", city: "Lausanne", country: "CH", vatNumber: "", iban: "CH9300762011623852957", email: "compta@sousa.test", paymentDays: "30", defaultMessage: "Merci", defaultTerms: "" } });
  const b = d.companies.find((c) => c.id === "home").billing;
  assert.equal(b.buildingNumber, "12");
  assert.equal(b.email, "compta@sousa.test");
  assert.equal(b.phone, "021 555 00 00");
  assert.equal(b.website, "https://www.sousa-home.ch");
  assert.equal(b.paymentDays, 30);
});

test("the phone and the website are printed on the quote", async () => {
  const { renderPDF } = require("../finance-pdf");
  const d = D.emptyState();
  D.applyCommand(d, admin, { action: "company.update", payload: details });
  const customer = { id: "c1", company: "home", name: "Famille Dubois", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", country: "CH", email: "dubois@test.invalid", status: "Actif" };
  d.clients = [customer];
  const q = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", lines: [{ description: "Tableau", quantity: 1, unitPrice: 100, vatRate: 8.1 }] } }).result;
  const pdf = await renderPDF(q, "quotes", d.companies.find((c) => c.id === "home"), customer, false);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join(" ");
  assert.match(text, /021 555 00 00/);
  assert.match(text, /www\.sousa-home\.ch/);
  assert.doesNotMatch(text, /https:\/\//);
});

let db, server, url;
const tokens = {},
  ids = {};
async function call(path, who, body) {
  const res = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function post(who, path, payload) {
  const revision = (await call("state", who)).data.revision;
  return call(path, who, { payload, revision, requestId: randomUUID() });
}

test("a disabled account is reactivated by the group administration only, and lists show the last sign-in", async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company] of [["admin", "admin", "group"], ["direction", "direction", "home"], ["client", "client", "home"]])
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,client_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`ad-${who}@test.invalid`, hash, role, "AD " + who, company, role === "client" ? "c1" : null])).rows[0].id;
  const d = D.emptyState();
  d.clients = [{ id: "c1", company: "home", name: "Famille Dubois", city: "Pully", email: "ad-client@test.invalid", status: "Actif" }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  try {
    for (const who of Object.keys(ids)) {
      const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `ad-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
      tokens[who] = (await r.json()).token;
    }
    const list = (await call("state/users", "admin")).data.users;
    assert.ok(list.find((u) => u.id === ids.admin).last_login_at, "last sign-in listed");
    assert.equal((await post("admin", "state/users/disable", { id: ids.client })).status, 200);
    assert.equal((await db.query("SELECT disabled FROM users WHERE id=$1", [ids.client])).rows[0].disabled, true);
    assert.equal((await post("direction", "state/users/enable", { id: ids.client })).status, 403);
    assert.equal((await post("admin", "state/users/enable", { id: ids.client })).status, 200);
    assert.equal((await db.query("SELECT disabled FROM users WHERE id=$1", [ids.client])).rows[0].disabled, false);
    assert.equal((await post("admin", "state/users/enable", { id: 999999 })).status, 404);
  } finally {
    server?.close();
    await db?.end?.();
  }
});
