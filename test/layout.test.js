"use strict";
// « Personnaliser le menu »: each person keeps their own arrangement; the group administration
// alone sets the one everyone starts from; what is stored is kept within bounds.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");
const { cleanLayout, cleanHome } = require("../layout-routes");

process.env.JWT_SECRET = process.env.JWT_SECRET || "layout-tests-secret-at-least-32-characters";
let db, server, url;
const tokens = {};
async function call(who, body) {
  const res = await fetch(url + "/api/layout", {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: await res.json() };
}
test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company] of [
    ["admin", "admin", "group"],
    ["director", "direction", "home"],
    ["client", "client", "home"],
  ])
    await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES($1,$2,$3,$4,'',$5)", [`lay-${who}@test.invalid`, hash, role, "Lay " + who, company]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of ["admin", "director", "client"]) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `lay-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

const mine = { sections: [{ id: "work", label: "Terrain", pages: ["surveys", "projects", "clients"] }, { id: "home", pages: ["dashboard"] }], hidden: ["maintenance"], bottom: ["work", "home"] };

test("each person keeps their own menu; the administration sets everyone's", async () => {
  assert.deepEqual((await call("director")).data, { mine: null, shared: null, canShare: false, home: null });
  const saved = await call("director", { scope: "mine", layout: mine });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.mine.sections[0], { id: "work", label: "Terrain", custom: false, pages: ["surveys", "projects", "clients"] });
  assert.deepEqual((await call("director")).data.mine.hidden, ["maintenance"]);
  // A client may arrange their own menu too, but nobody else's.
  assert.equal((await call("client", { scope: "mine", layout: { sections: [], bottom: ["money"] } })).status, 200);
  assert.equal((await call("director", { scope: "shared", layout: mine })).status, 403);
  assert.equal((await call("client", { scope: "shared", layout: mine })).status, 403);
  // The group administration: the menu everyone starts from.
  assert.equal((await call("admin")).data.canShare, true);
  const shared = await call("admin", { scope: "shared", layout: { sections: [{ id: "money", pages: ["invoices", "quotes"] }] } });
  assert.equal(shared.status, 200);
  const seen = (await call("director")).data;
  assert.deepEqual(seen.shared.sections[0].pages, ["invoices", "quotes"]);
  assert.equal(seen.mine.sections[0].label, "Terrain", "one's own menu is kept");
  // Back to the start: one's own menu removed; the shared one removed by the administration.
  assert.equal((await call("director", { scope: "mine", layout: null })).data.mine, null);
  assert.equal((await call("admin", { scope: "shared", layout: null })).data.shared, null);
  const log = (await db.query("SELECT action FROM audit_logs WHERE action LIKE 'Menu%' ORDER BY id")).rows.map((r) => r.action);
  assert.deepEqual(log, ["Menu de tout le monde modifié", "Menu par défaut rétabli"]);
});

test("what is stored is kept within bounds", () => {
  const out = cleanLayout({
    sections: [
      { id: "work", label: "  Le   terrain  ", pages: ["projects", "projects", "<script>", "clients"] },
      { id: "work", label: "Doublon" },
      { id: "BAD ID", label: "x" },
      { id: "c1", custom: true, label: "x".repeat(80), pages: ["surveys"] },
    ],
    hidden: ["dashboard", "maintenance", "x y"],
    bottom: ["home", "work", "money", "team", "stock"],
    quick: { order: ["Nouveau relevé", ""], hidden: ["Appeler"] },
  });
  assert.deepEqual(out.sections.map((s) => [s.id, s.label, s.pages]), [
    ["work", "Le terrain", ["projects", "clients"]],
    ["c1", "x".repeat(40), ["surveys"]],
  ]);
  assert.equal(out.sections[1].custom, true);
  assert.deepEqual(out.hidden, ["maintenance"], "the home page cannot be hidden");
  assert.deepEqual(out.bottom, ["home", "work", "money", "team"]);
  assert.deepEqual(out.quick, { order: ["Nouveau relevé"], hidden: ["Appeler"] });
  assert.throws(() => cleanLayout("nope"));
});

test("one's home page: its blocks in one's order, hidden ones, half or whole width; the menu is kept", async () => {
  await call("director", { scope: "mine", layout: mine });
  const saved = await call("director", { scope: "home", layout: { order: ["today", "quick", "todo"], hidden: ["quotes"], size: { today: "wide", todo: "half", quick: "big" } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.home, { order: ["today", "quick", "todo"], hidden: ["quotes"], size: { today: "wide", todo: "half" } });
  const seen = (await call("director")).data;
  assert.deepEqual(seen.home.order, ["today", "quick", "todo"]);
  assert.equal(seen.mine.sections[0].label, "Terrain", "the menu is not touched");
  // Someone else's home is their own.
  assert.equal((await call("admin")).data.home, null);
  assert.equal((await call("director", { scope: "home", layout: null })).data.home, null);
  assert.equal((await call("director", { scope: "mine", layout: null })).status, 200);
  assert.equal((await call("client", { scope: "home", layout: "nope" })).status, 400);
});

test("what is stored for the home page is kept within bounds", () => {
  assert.deepEqual(cleanHome({ order: ["quick", "quick", "<b>", "today"], hidden: "x", size: { quick: "half", quotes: "large", today: "small", "bad id": "wide", todo: "huge" } }), { order: ["quick", "today"], hidden: [], size: { quick: "half", quotes: "large", today: "small" } });
  assert.throws(() => cleanHome(null));
});
