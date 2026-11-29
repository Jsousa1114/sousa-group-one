"use strict";
// A client writes only to the people who handle their file: whoever prepared their quotes,
// invoices or projects, and whoever has already written to them. Not to the whole company.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { randomUUID } = require("node:crypto");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "client-contacts-tests-secret-at-least-32-chars";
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
async function revision(who) {
  return (await call("state", who)).data.revision;
}
async function command(who, body) {
  return call("state/command", who, { ...body, revision: await revision(who), requestId: randomUUID() });
}
async function send(who, recipientId, text) {
  return call("state/messages", who, { payload: { recipientId, text }, revision: await revision(who), requestId: randomUUID() });
}
const contactNames = async (who) => (await call("state", who)).data.contacts.map((c) => c.name).sort();

test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, employee, client] of [
    ["admin", "admin", "group", null, null],
    ["direction", "direction", "home", null, null],
    ["manager", "manager", "home", null, null],
    ["ana", "accounting", "home", null, null],
    ["tech", "employee", "home", "e1", null],
    ["client", "client", "home", null, "c1"],
    ["other", "client", "home", null, "c2"],
  ])
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id,client_id) VALUES($1,$2,$3,$4,'',$5,$6,$7) RETURNING id", [`cc-${who}@test.invalid`, hash, role, "CC " + who, company, employee, client])).rows[0].id;
  const d = D.emptyState();
  d.employees = [{ id: "e1", name: "CC tech", company: "home", status: "Actif", vacation: 20 }];
  d.clients = [
    { id: "c1", name: "Famille Dubois", company: "home", email: "dubois@test.invalid", city: "Pully", status: "Actif" },
    { id: "c2", name: "Famille Rossi", company: "home", email: "rossi@test.invalid", city: "Lausanne", status: "Actif" },
  ];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `cc-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

test("a new client sees nobody to write to, and cannot write to the company's staff", async () => {
  assert.deepEqual(await contactNames("client"), []);
  for (const who of ["admin", "direction", "manager", "ana", "tech"]) {
    const out = await send("client", ids[who], "Bonjour");
    assert.equal(out.status, 403, who);
  }
  // Staff still sees the client and can write first.
  assert.ok((await contactNames("direction")).includes("CC client"));
});

test("the person who prepared the quote becomes the client's contact, and only that person", async () => {
  const out = await command("ana", { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", lines: [{ description: "Tableau", quantity: 1, unitPrice: 1450, vatRate: 8.1 }] } });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  const state = (await call("state", "ana")).data.data;
  const quote = state.quotes.find((q) => q.clientId === "c1");
  assert.equal(String(quote.createdBy), String(ids.ana));
  assert.deepEqual(await contactNames("client"), ["CC ana"]);
  assert.equal((await send("client", ids.ana, "J’ai une question sur le devis.")).status, 200);
  assert.equal((await send("client", ids.direction, "Bonjour")).status, 403);
  // Another client of the same company is not affected.
  assert.deepEqual(await contactNames("other"), []);
});

test("someone who writes to the client can be answered", async () => {
  assert.equal((await send("direction", ids.client, "Bonjour, je passe jeudi.")).status, 200);
  assert.deepEqual(await contactNames("client"), ["CC ana", "CC direction"]);
  assert.equal((await send("client", ids.direction, "Parfait, merci.")).status, 200);
  assert.equal((await send("client", ids.manager, "Bonjour")).status, 403);
});

test("an employee writes to a client only when they handle the file", async () => {
  assert.equal((await send("tech", ids.client, "Bonjour")).status, 403);
  const data = (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;
  const d = D.normalize(data);
  // A repair opened by the manager: the manager becomes a contact; the employee does not.
  D.applyCommand(d, { id: ids.manager, role: "manager", company: "home" }, { action: "repair.create", payload: { company: "home", clientId: "c1", address: "Chemin des Vignes 5, 1009 Pully", problem: "Disjoncteur", team: ["e1"] } });
  assert.ok(D.clientContactIds(d, { id: ids.client, client_id: "c1" }).has(String(ids.manager)));
  assert.equal(D.canContact({ id: ids.tech, role: "employee", company: "home", employee_id: "e1" }, { id: ids.client, role: "client", company: "home", client_id: "c1" }, d), false);
  // A project prepared by an employee: they may write to that client.
  d.projects.push({ id: "P-1", company: "home", clientId: "c1", title: "Prises", createdBy: ids.tech, status: "En cours", team: ["e1"] });
  assert.equal(D.canContact({ id: ids.tech, role: "employee", company: "home", employee_id: "e1" }, { id: ids.client, role: "client", company: "home", client_id: "c1" }, d), true);
});

test("the creator stays when a draft is edited, and goes to the invoice of an accepted quote", () => {
  const d = D.emptyState();
  d.clients = [{ id: "c1", name: "Famille Dubois", company: "home", email: "dubois@test.invalid", city: "Pully", status: "Actif" }];
  const ana = { id: 4, role: "accounting", company: "home" },
    admin = { id: 1, role: "admin", company: "group" };
  const lines = [{ description: "Tableau", quantity: 1, unitPrice: 100, vatRate: 8.1 }];
  const q = D.applyCommand(d, ana, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", lines } }).result;
  assert.equal(q.createdBy, 4);
  D.applyCommand(d, admin, { action: "finance.update", payload: { kind: "quotes", id: q.id, company: "home", clientId: "c1", title: "Cuisine (v2)", date: "2026-11-20", valid: "2026-12-20", lines } });
  assert.equal(d.quotes[0].createdBy, 4);
  D.applyCommand(d, admin, { action: "quote.issue", payload: { id: q.id } });
  D.applyCommand(d, admin, { action: "quote.decide", payload: { id: q.id, status: "Accepté", note: "Signé par téléphone" } });
  assert.equal(d.projects[0].createdBy, 4);
  const inv = D.applyCommand(d, admin, { action: "quote.convert", payload: { id: q.id, date: "2026-11-29", due: "2026-12-29" } }).result;
  assert.equal(inv.createdBy, 4);
});
