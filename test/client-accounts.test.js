"use strict";
// The accounts of a client: several people may belong to one client (a régie's manager and its
// accountant), and an account is tied to — or moved to — a client file by the group administration.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { randomUUID } = require("node:crypto");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "client-accounts-tests-secret-at-least-32-chars";
let db, server, url;
const tokens = {},
  ids = {};
async function call(path, token, body) {
  const res = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function post(who, path, payload) {
  const revision = (await call("state", tokens[who])).data.revision;
  return call(path, tokens[who], { payload, revision, requestId: randomUUID() });
}
async function login(email) {
  const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "A-Strong-Test-Password" }) });
  return (await r.json()).token;
}

test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, clientId] of [
    ["admin", "admin", "group", null],
    ["direction", "direction", "home", null],
    ["manager", "manager", "home", null],
    ["old", "client", "home", "c2"],
    ["orphan", "client", "home", null],
  ])
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,client_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`ca-${who}@test.invalid`, hash, role, "CA " + who, company, clientId])).rows[0].id;
  const d = D.emptyState();
  d.clients = [
    { id: "c1", company: "home", name: "Régie du Lac SA", email: "gerance@regie.test", city: "Lausanne", status: "Actif" },
    { id: "c2", company: "home", name: "Famille Rossi", email: "rossi@test.invalid", city: "Pully", status: "Actif" },
    { id: "c3", company: "tech", name: "Client Tech", email: "tech@test.invalid", city: "Genève", status: "Actif" },
  ];
  d.quotes = [{ id: "D-2026-0001", company: "home", clientId: "c1", title: "Cage d’escalier", date: "2026-11-20", valid: "2026-12-20", amount: 500, status: "Émise", lines: [] }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) tokens[who] = await login(`ca-${who}@test.invalid`);
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

test("two people of the same régie each get an account on its client file, and both see its quotes", async () => {
  const person = (name, email) => ({ name, email, password: "A-Strong-Test-Password", company: "home", role: "client", clientId: "c1", isEmployee: "no" });
  const first = await post("admin", "state/users", person("Mme Martin (gérance)", "martin@regie.test"));
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const second = await post("admin", "state/users", person("M. Favre (comptabilité)", "favre@regie.test"));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const accounts = (await db.query("SELECT email FROM users WHERE client_id='c1' AND deleted_at IS NULL ORDER BY email")).rows.map((r) => r.email);
  assert.deepEqual(accounts, ["favre@regie.test", "martin@regie.test"]);
  for (const email of accounts) {
    const view = (await call("state", await login(email))).data.data;
    assert.deepEqual(view.quotes.map((q) => q.id), ["D-2026-0001"], email);
  }
});

test("an account is tied to a client file, or moved to another one, by the group administration only", async () => {
  // The orphan client account is tied to the régie.
  const tie = await post("admin", "state/users/link-client", { id: ids.orphan, clientId: "c1" });
  assert.equal(tie.status, 200, JSON.stringify(tie.data));
  let row = (await db.query("SELECT client_id,company FROM users WHERE id=$1", [ids.orphan])).rows[0];
  assert.deepEqual({ ...row }, { client_id: "c1", company: "home" });
  assert.deepEqual((await call("state", await login("ca-orphan@test.invalid"))).data.data.quotes.map((q) => q.id), ["D-2026-0001"]);
  // Moved to a client of another company: the account follows that company.
  const move = await post("admin", "state/users/link-client", { id: ids.old, clientId: "c3" });
  assert.equal(move.status, 200, JSON.stringify(move.data));
  row = (await db.query("SELECT client_id,company FROM users WHERE id=$1", [ids.old])).rows[0];
  assert.deepEqual({ ...row }, { client_id: "c3", company: "tech" });
  // Not for the direction; not a staff account; not an unknown file.
  assert.equal((await post("direction", "state/users/link-client", { id: ids.orphan, clientId: "c2" })).status, 403);
  const staff = await post("admin", "state/users/link-client", { id: ids.manager, clientId: "c1" });
  assert.equal(staff.status, 400);
  assert.match(staff.data.error, /Seul un compte client/);
  assert.equal((await post("admin", "state/users/link-client", { id: ids.orphan, clientId: "nope" })).status, 404);
  assert.equal((await post("admin", "state/users/link-client", { id: 999999, clientId: "c1" })).status, 404);
});
