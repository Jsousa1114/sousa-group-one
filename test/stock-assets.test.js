"use strict";
// Material, tools and vehicles: photos on each item; prices of the stock only for
// administration, direction and managers (or a person given the permission).
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "stock-assets-tests-secret-at-least-32-characters";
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
// A small JPEG (the smallest valid header is enough for the store).
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");

test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, employee] of [
    ["admin", "admin", "group", null],
    ["direction", "direction", "home", null],
    ["manager", "manager", "home", null],
    ["foreman", "manager", "home", null],
    ["accounting", "accounting", "home", null],
    ["employee", "employee", "home", "e1"],
    ["other", "employee", "home", "e2"],
  ]) {
    const u = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`sa-${who}@test.invalid`, hash, role, "SA " + who, company, employee])).rows[0];
    ids[who] = u.id;
  }
  const d = D.emptyState();
  d.employees = [
    { id: "e1", name: "Marco", company: "home", status: "Actif", vacation: 20 },
    { id: "e2", name: "Lucas", company: "home", status: "Actif", vacation: 20 },
  ];
  d.inventory = [{ id: "i1", company: "home", sku: "MCN116", name: "Disjoncteur C16", stock: 10, min: 2, unit: "pce", buy: 9.5, sell: 18 }];
  d.tools = [{ id: "t1", company: "home", name: "Perforateur", serial: "SN-1", employeeId: "e1", status: "En service" }];
  d.vehicles = [{ id: "v1", company: "home", plate: "VD 1", brand: "Ford", model: "Transit", km: 1000, employeeId: "e1" }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `sa-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

test("stock prices: administration, direction and managers see them; others not, unless given the permission", async () => {
  const seen = async (who) => {
    const st = (await call("state", who)).data;
    return { profile: st.profile.stock_prices, buy: st.data.inventory[0]?.buy, sell: st.data.inventory[0]?.sell };
  };
  for (const who of ["admin", "direction", "manager"]) assert.deepEqual(await seen(who), { profile: true, buy: 9.5, sell: 18 }, who);
  for (const who of ["accounting", "employee"]) assert.deepEqual(await seen(who), { profile: false, buy: undefined, sell: undefined }, who);
  // A site foreman with the « Responsable » role: the permission is taken away for that person.
  await require("../pro-routes").ensureSchema(db);
  await db.query("INSERT INTO pro_user_permissions(user_id,grants,denials) VALUES($1,ARRAY[]::text[],ARRAY['stock.prices']) ON CONFLICT (user_id) DO UPDATE SET denials=EXCLUDED.denials", [ids.foreman]);
  assert.deepEqual(await seen("foreman"), { profile: false, buy: undefined, sell: undefined });
  // And given to accounting.
  await db.query("INSERT INTO pro_user_permissions(user_id,grants,denials) VALUES($1,ARRAY['stock.prices'],ARRAY[]::text[]) ON CONFLICT (user_id) DO UPDATE SET grants=EXCLUDED.grants", [ids.accounting]);
  assert.deepEqual(await seen("accounting"), { profile: true, buy: 9.5, sell: 18 });
  // The permission is in the list of the Permissions page.
  assert.ok(require("../pro-routes").PERMISSIONS.some(([key]) => key === "stock.prices"));
});

test("photos on material, tools and vehicles: added and seen by those who may see the item", async () => {
  // The revision changes with each write: read it first. Visibility « client » is asked
  // on purpose: photos of items must stay inside the team all the same.
  const write = async (who, kind, id, name) => {
    const rev = (await call("state", who)).data.revision;
    const r = await call("state/documents", who, { action: "document", revision: rev, requestId: require("node:crypto").randomUUID(), payload: { company: "home", assetKind: kind, assetId: id, name, mime: "image/jpeg", content: JPEG, visibility: "client" } });
    return r;
  };
  const first = await write("manager", "inventory", "i1", "disjoncteur.jpg");
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal((await write("employee", "tools", "t1", "perforateur.jpg")).status, 200);
  assert.equal((await write("manager", "vehicles", "v1", "transit.jpg")).status, 200);
  // An employee cannot add a photo to a tool given to someone else, nor to an unknown item.
  assert.equal((await write("other", "tools", "t1", "x.jpg")).status, 403);
  assert.equal((await write("manager", "tools", "nope", "x.jpg")).status, 404);
  const docs = async (who) => (await call("state", who)).data.data.documents.filter((d) => d.assetKind).map((d) => `${d.assetKind}:${d.name}`).sort();
  assert.deepEqual(await docs("manager"), ["inventory:disjoncteur.jpg", "tools:perforateur.jpg", "vehicles:transit.jpg"]);
  // Marco has the tool and the vehicle; Lucas only sees the material.
  assert.deepEqual(await docs("employee"), ["inventory:disjoncteur.jpg", "tools:perforateur.jpg", "vehicles:transit.jpg"]);
  assert.deepEqual(await docs("other"), ["inventory:disjoncteur.jpg"]);
  // Photos of items are never shared with clients.
  const st = (await call("state", "manager")).data.data;
  assert.ok(st.documents.filter((d) => d.assetKind).every((d) => d.visibility === "team"));
});
