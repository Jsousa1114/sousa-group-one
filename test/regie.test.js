"use strict";
// Régies (property managers): a client file of type « Régie », the clients it manages, what its
// accounts see (their jobs, quotes and invoices too, never other clients'), the signed repair
// reports, and the intervention requests sent from the régie's space.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../domain");

const admin = { id: 1, role: "admin", company: "group", email: "admin@test.invalid" };
const accounting = { id: 5, role: "accounting", company: "home" };
const regieUser = { id: 7, role: "client", company: "home", client_id: "r1", name: "Mme Martin" };
const ownerUser = { id: 8, role: "client", company: "home", client_id: "c1", name: "M. Dubois" };
const now = "2026-11-30T09:00:00Z";
const run = (d, u, action, payload, collection) => D.applyCommand(d, u, { action, payload, collection }, now);
function fixture() {
  const d = D.emptyState();
  d.clients = [
    { id: "r1", name: "Régie du Lac SA", type: "Régie", company: "home", email: "gerance@lac.test", city: "Lausanne", status: "Actif", sites: [{ label: "Immeuble Gare", street: "Avenue de la Gare", number: "12", zip: "1003", city: "Lausanne" }] },
    { id: "c1", name: "PPE Les Tilleuls", type: "Propriétaire / PPE", company: "home", email: "ppe@test.invalid", city: "Pully", status: "Actif" },
    { id: "c2", name: "Famille Rossi", company: "home", email: "rossi@test.invalid", city: "Lutry", status: "Actif" },
    { id: "x1", name: "Client Électricité", company: "electricite", email: "x@test.invalid", city: "Morges", status: "Actif" },
  ];
  d.projects = [
    { id: "SH-1", title: "Cage d’escalier Tilleuls", company: "home", clientId: "c1", team: [], status: "En cours" },
    { id: "SH-2", title: "Salon Rossi", company: "home", clientId: "c2", team: [], status: "En cours" },
    { id: "SH-3", title: "Dépannage — Gare 12", kind: "repair", company: "home", clientId: "r1", team: [], status: "Terminé", repair: { signedAt: now, documentId: "doc1" } },
  ];
  d.quotes = [
    { id: "D-1", company: "home", clientId: "c1", title: "Éclairage", status: "Émise", amount: 500, lines: [] },
    { id: "D-2", company: "home", clientId: "c1", title: "Brouillon", status: "Brouillon", amount: 100, lines: [] },
    { id: "D-3", company: "home", clientId: "c2", title: "Rossi", status: "Émise", amount: 200, lines: [] },
  ];
  d.invoices = [{ id: "F-1", company: "home", clientId: "r1", title: "Dépannage", status: "Émise", amount: 180, lines: [] }];
  d.maintenance = [{ id: "m1", company: "home", clientId: "c1", title: "Contrôle annuel" }];
  d.documents = [
    { id: "doc1", name: "Bon signé.pdf", company: "home", project: "SH-3", category: "repair-report", visibility: "team" },
    { id: "doc2", name: "Plan interne.pdf", company: "home", project: "SH-3", category: "plan", visibility: "team" },
  ];
  return d;
}
const ids = (list) => list.map((x) => x.id).sort();

test("a client is put under a régie; a régie is managed by nobody; same company only", () => {
  const d = fixture();
  run(d, admin, "client.update", { id: "c1", name: "PPE Les Tilleuls", email: "ppe@test.invalid", city: "Pully", type: "Propriétaire / PPE", regieId: "r1" });
  assert.equal(d.clients.find((c) => c.id === "c1").regieId, "r1");
  assert.throws(() => run(d, admin, "client.update", { id: "c2", name: "Famille Rossi", email: "rossi@test.invalid", city: "Lutry", regieId: "c1" }), /Régie introuvable/);
  assert.throws(() => run(d, admin, "client.update", { id: "x1", name: "Client Électricité", email: "x@test.invalid", city: "Morges", regieId: "r1" }), /autre entreprise/);
  // A new client created directly under the régie.
  const created = run(d, admin, "create", { company: "home", name: "Immeuble Gare 12", type: "Propriétaire / PPE", email: "gare12@test.invalid", city: "Lausanne", regieId: "r1" }, "clients").result;
  assert.equal(created.regieId, "r1");
  // Turned into a régie: it stops being managed.
  run(d, admin, "client.update", { id: "c1", name: "PPE Les Tilleuls", email: "ppe@test.invalid", city: "Pully", type: "Régie" });
  assert.equal(d.clients.find((c) => c.id === "c1").regieId, "");
});

test("from the régie's card: clients added and removed; never a régie, never another company", () => {
  const d = fixture();
  const out = run(d, accounting, "regie.clients", { regieId: "r1", add: ["c1", "c2"] }).result;
  assert.deepEqual(out.clients.sort(), ["c1", "c2"]);
  run(d, accounting, "regie.clients", { regieId: "r1", remove: ["c2"] });
  assert.equal(d.clients.find((c) => c.id === "c2").regieId, "");
  assert.throws(() => run(d, accounting, "regie.clients", { regieId: "c2", add: ["c1"] }), /pas une régie/);
  assert.throws(() => run(d, accounting, "regie.clients", { regieId: "r1", add: ["x1"] }), /autre entreprise/);
  assert.throws(() => run(d, regieUser, "regie.clients", { regieId: "r1", add: ["c2"] }), /non autorisée/);
});

test("the régie's accounts see its own files and those of the clients it manages, nothing else", () => {
  const d = fixture();
  run(d, admin, "regie.clients", { regieId: "r1", add: ["c1"] });
  const v = D.viewState(d, regieUser);
  assert.deepEqual(ids(v.clients), ["c1", "r1"]);
  assert.deepEqual(ids(v.projects), ["SH-1", "SH-3"]);
  assert.deepEqual(ids(v.quotes), ["D-1"], "no draft, no other client");
  assert.deepEqual(ids(v.invoices), ["F-1"]);
  assert.deepEqual(ids(v.maintenance), ["m1"]);
  assert.deepEqual(ids(v.documents), ["doc1"], "the signed repair report, not the team's documents");
  // The managed client's own account sees only its own files.
  const own = D.viewState(d, ownerUser);
  assert.deepEqual(ids(own.clients), ["c1"]);
  assert.deepEqual(ids(own.projects), ["SH-1"]);
  // No longer managed: no longer seen.
  run(d, admin, "regie.clients", { regieId: "r1", remove: ["c1"] });
  assert.deepEqual(ids(D.viewState(d, regieUser).projects), ["SH-3"]);
});

test("an intervention request from the régie's space: a repair to plan, with the tenant and the problem", () => {
  const d = fixture();
  const r = run(d, regieUser, "repair.request", {
    address: "Avenue de la Gare 12, 1003 Lausanne",
    unit: "3e étage, app. 12",
    residentName: "M. Keller",
    residentPhone: "079 555 44 33",
    problem: "Plus de courant dans la cuisine",
    urgent: true,
    access: "Clé chez le concierge",
    requesterReference: "BON-2026-118",
  }).result;
  assert.equal(r.kind, "repair");
  assert.equal(r.status, "Planifié");
  assert.equal(r.clientId, "r1");
  assert.equal(r.company, "home");
  assert.equal(r.title, "Dépannage — Avenue de la Gare 12, 1003 Lausanne");
  assert.deepEqual([r.repair.unit, r.repair.residentName, r.repair.problem, r.repair.requesterReference, r.repair.requesterContact], ["3e étage, app. 12", "M. Keller", "Plus de courant dans la cuisine", "BON-2026-118", "Mme Martin"]);
  assert.deepEqual([r.request.urgent, r.request.access, r.request.clientName, r.request.by], [true, "Clé chez le concierge", "Régie du Lac SA", 7]);
  assert.ok(D.viewState(d, regieUser).projects.some((p) => p.id === r.id), "the régie follows it");
  assert.throws(() => run(d, regieUser, "repair.request", { address: "Gare 12", problem: "  " }), /Décrivez le problème/);
  assert.throws(() => run(d, regieUser, "repair.request", { address: "", problem: "Panne" }), /Adresse/);
  assert.throws(() => run(d, admin, "repair.request", { address: "Gare 12", problem: "Panne" }), /espace client/);
});

test("an intervention asked through the server: saved, and whoever plans the work is told", async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "regie-tests-secret-at-least-32-characters";
  const bcrypt = require("bcryptjs");
  const { randomUUID } = require("node:crypto");
  const { database } = require("./database");
  const { migrate } = require("../db");
  const { createApp } = require("../server");
  const db = await database();
  await migrate(db);
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(fixture())]);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  const people = [
    ["admin", "admin", "group", null],
    ["manager", "manager", "home", null],
    ["other", "manager", "electricite", null],
    ["employee", "employee", "home", null],
    ["regie", "client", "home", "r1"],
  ];
  const ids = {};
  for (const [who, role, company, client] of people)
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,client_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`rg-${who}@test.invalid`, hash, role, "Rg " + who, company, client])).rows[0].id;
  const server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = "http://127.0.0.1:" + server.address().port;
  try {
    const login = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "rg-regie@test.invalid", password: "A-Strong-Test-Password" }) });
    const token = (await login.json()).token;
    const auth = { Authorization: "Bearer " + token };
    const { revision } = await (await fetch(url + "/api/state", { headers: auth })).json();
    const res = await fetch(url + "/api/state/command", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "repair.request", payload: { address: "Avenue de la Gare 12, 1003 Lausanne", unit: "4e", problem: "Plus de courant", urgent: true }, revision, requestId: randomUUID() }),
    });
    const out = await res.json();
    assert.equal(res.status, 200, JSON.stringify(out));
    assert.equal(out.result.kind, "repair");
    assert.equal(out.result.request.urgent, true);
    // The notification is sent in the background.
    let rows = [];
    for (let i = 0; i < 50 && rows.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 20));
      rows = (await db.query("SELECT user_id,title,body FROM user_notifications WHERE title LIKE 'Demande d’intervention%' ORDER BY user_id")).rows;
    }
    assert.deepEqual(rows.map((r) => r.user_id).sort(), [ids.admin, ids.manager].sort(), "the group administration and the company's manager, not another company's nor an employee");
    assert.equal(rows[0].title, "Demande d’intervention URGENTE");
    assert.match(rows[0].body, /Régie du Lac SA : Avenue de la Gare 12, 1003 Lausanne — Plus de courant/);
  } finally {
    server.close();
    await db.end?.();
  }
});
