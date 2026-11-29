"use strict";
// The stock: an article changed, entries, take-outs and counts kept in the history; material added
// to a job or a repair from the stock or bought for it.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "stock-tests-secret-at-least-32-characters-long";
let db, server, url;
const tokens = {},
  ids = {};
const uuid = () => require("node:crypto").randomUUID();
async function call(path, who, body, method) {
  const res = await fetch(url + "/api/" + path, {
    method: method || (body ? "POST" : "GET"),
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function command(who, action, payload) {
  const revision = (await call("state", who)).data.revision;
  return call("state/command", who, { action, payload, revision, requestId: uuid() });
}
const state = async (who = "manager") => (await call("state", who)).data.data;
const item = async (id = "i1", who = "manager") => (await state(who)).inventory.find((x) => x.id === id);

test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, employee] of [
    ["manager", "manager", "home", null],
    ["tech", "employee", "home", "e1"],
    ["other", "employee", "home", "e2"],
  ])
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`st-${who}@test.invalid`, hash, role, "ST " + who, company, employee])).rows[0].id;
  const d = D.emptyState();
  d.employees = [
    { id: "e1", name: "Marco", company: "home", status: "Actif", vacation: 20 },
    { id: "e2", name: "Lucas", company: "home", status: "Actif", vacation: 20 },
  ];
  d.clients = [{ id: "c1", name: "Régie du Lac SA", company: "home", city: "Lausanne", status: "Prospect" }];
  d.inventory = [
    { id: "i1", company: "home", sku: "T13-3", name: "Prise 3× T13 encastrée", category: "Appareillage", stock: 10, min: 3, unit: "pce", buy: 12.5, sell: 24 },
    { id: "i2", company: "home", sku: "MCN116", name: "Disjoncteur C16", category: "Protection", stock: 4, min: 2, unit: "pce", buy: 9.5, sell: 18 },
  ];
  d.projects = [{ id: "HOME-2026-0001", company: "home", clientId: "c1", kind: "repair", title: "Dépannage — Rue du Lac 3", address: "Rue du Lac 3, 1003 Lausanne", start: "2026-11-29", end: "2026-11-29", status: "En cours", team: ["e1"], budget: 0, cost: 0, repair: { date: "2026-11-29", arrival: "09:00", departure: "10:00", work: "Remplacement de prises", signedAt: "2026-11-29T10:05:00Z", signerName: "Mme Rossi", documentId: "doc1" } }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `st-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

test("an article is changed: name, minimum, prices; the reference stays unique", async () => {
  const out = await command("manager", "inventory.update", { id: "i1", name: "Prise 3× T13 blanche", min: 5, buy: 13, sell: 25 });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  const it = await item();
  assert.deepEqual([it.name, it.min, it.buy, it.sell, it.stock, it.sku], ["Prise 3× T13 blanche", 5, 13, 25, 10, "T13-3"]);
  assert.equal((await command("manager", "inventory.update", { id: "i1", sku: "MCN116" })).status, 400);
  assert.equal((await command("tech", "inventory.update", { id: "i1", min: 1 })).status, 403);
});

test("entries, take-outs and counts change the stock and are kept in the history", async () => {
  const move = (who, body, id = "i1") => call(`stock/${id}/move`, who, body);
  let r = await move("manager", { type: "in", quantity: 20, note: "Livraison Électromatériel" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.stock, 30);
  r = await move("manager", { type: "out", quantity: 2.5 });
  assert.equal(r.data.stock, 27.5);
  r = await move("manager", { type: "out", quantity: 100 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Stock insuffisant : il reste 27,5 pce/);
  r = await move("manager", { type: "count", quantity: 26 });
  assert.equal(r.data.delta, -1.5);
  assert.equal((await move("manager", { type: "count", quantity: 26 })).status, 400);
  assert.equal((await move("manager", { type: "in", quantity: 0 })).status, 400);
  assert.equal((await move("manager", { type: "in", quantity: "abc" })).status, 400);
  // An employee takes out only for a job of theirs.
  assert.equal((await move("tech", { type: "in", quantity: 1 })).status, 403);
  assert.equal((await move("tech", { type: "out", quantity: 1 })).status, 403);
  assert.equal((await move("other", { type: "out", quantity: 1, projectId: "HOME-2026-0001" })).status, 404);
  assert.equal((await move("tech", { type: "out", quantity: 1, projectId: "HOME-2026-0001" })).status, 200);
  assert.equal((await item()).stock, 25);
  const history = (await call("stock/i1/movements", "manager")).data.movements;
  assert.deepEqual(history.map((m) => [m.type, m.quantity]), [["out", -1], ["adjustment", -1.5], ["out", -2.5], ["in", 20]]);
  assert.equal(history[3].note, "Livraison Électromatériel");
  assert.equal(history[3].who, "ST manager");
  assert.equal(history[0].project.id, "HOME-2026-0001");
});

test("material for a repair: from the stock or bought; listed on the report; removed", async () => {
  const add = (who, body) => call("stock/project/HOME-2026-0001/material", who, body);
  let r = await add("tech", { source: "stock", inventoryId: "i1", quantity: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await item()).stock, 22);
  // The signed report asks for a new signature.
  let p = (await state()).projects[0];
  assert.equal(p.repair.signedAt, "");
  assert.equal(p.repair.items[0].name, "Prise 3× T13 blanche");
  assert.equal(p.repair.items[0].cost, 13);
  // The technician does not see the prices.
  const techView = (await state("tech")).projects[0].repair.items[0];
  assert.equal(techView.cost, undefined);
  assert.equal(techView.sell, undefined);
  assert.equal(techView.quantity, 3);
  // Too many: refused with what is left.
  assert.match((await add("tech", { source: "stock", inventoryId: "i2", quantity: 9 })).data.error, /il reste 4 pce/);
  // Bought for it: only the management records a purchase.
  assert.equal((await add("tech", { source: "purchase", name: "Disjoncteur différentiel 40 A", quantity: 1, cost: 85 })).status, 403);
  r = await add("manager", { source: "purchase", name: "Disjoncteur différentiel 40 A", quantity: 1, unit: "pce", cost: 85, supplier: "Électromatériel" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let st = await state();
  const expense = st.expenses.find((x) => x.project === "HOME-2026-0001");
  assert.equal(expense.supplier, "Électromatériel");
  assert.equal(expense.amountHT, 85);
  assert.equal(expense.amount, 91.89);
  p = st.projects[0];
  assert.deepEqual(p.repair.items.map((x) => [x.source, x.name, x.quantity]), [["stock", "Prise 3× T13 blanche", 3], ["purchase", "Disjoncteur différentiel 40 A", 1]]);
  // The report lists them.
  const pdf = await fetch(url + "/api/pro/project/HOME-2026-0001/repair.pdf", { headers: { Authorization: "Bearer " + tokens.manager } });
  assert.equal(pdf.status, 200);
  // Removed: back in the stock / the purchase removed.
  const stockLine = p.repair.items[0].id;
  assert.equal((await call(`stock/project/HOME-2026-0001/material/${stockLine}`, "tech", null, "DELETE")).status, 200);
  assert.equal((await item()).stock, 25);
  const purchaseLine = p.repair.items[1].id;
  assert.equal((await call(`stock/project/HOME-2026-0001/material/${purchaseLine}`, "tech", null, "DELETE")).status, 403);
  assert.equal((await call(`stock/project/HOME-2026-0001/material/${purchaseLine}`, "manager", null, "DELETE")).status, 200);
  st = await state();
  assert.equal(st.expenses.filter((x) => x.project === "HOME-2026-0001").length, 0);
  assert.equal(st.projects[0].repair.items.length, 0);
});

test("the repair's invoice gets its material, at the sale price (stock) or the purchase price (bought)", async () => {
  const add = (body) => call("stock/project/HOME-2026-0001/material", "manager", body);
  await add({ source: "stock", inventoryId: "i2", quantity: 2 });
  await add({ source: "purchase", name: "Boîte de dérivation", quantity: 3, unit: "pce", cost: 4.2 });
  const fin = await command("manager", "project.finish", { id: "HOME-2026-0001" });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  // Invoices are for administration, direction and accounting: read from the stored data.
  const row = (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;
  const inv = (typeof row === "string" ? JSON.parse(row) : row).invoices.find((i) => i.project === "HOME-2026-0001");
  const material = inv.lines.slice(2).map((l) => [l.description, l.quantity, l.unit, l.unitPrice, l.cost, l.markup]);
  assert.deepEqual(material, [
    ["Disjoncteur C16", 2, "pce", 18, 9.5, 89.5],
    ["Boîte de dérivation", 3, "pce", 4.2, 4.2, 0],
  ]);
  assert.equal(inv.lines[1].description, "Main-d’œuvre sur place (09:00–10:00)");
});
