"use strict";
// « Relevés »: an employee notes on site, room by room, what is to be done (with photos), finishes
// the survey (the office is told), and the office makes the quote from it in one click: the
// elements become lines with the prices used last time, the client is created if they were not one.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");
const D = require("../domain");
const S = require("../survey-routes");

process.env.JWT_SECRET = process.env.JWT_SECRET || "surveys-tests-secret-at-least-32-characters";
let db, server, url;
const tokens = {},
  ids = {};
// A tiny JPEG (only its first bytes are checked).
const PHOTO = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("photo of a kitchen wall")]).toString("base64");

async function call(path, who, body) {
  const res = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, type, data: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const state = async () => (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;

test.before(async () => {
  db = await database();
  await migrate(db);
  const d = D.emptyState();
  d.employees = [
    { id: "e1", name: "Marco Silva", email: "marco@test.invalid", company: "home", vacation: 20 },
    { id: "e2", name: "Luca Bianchi", email: "luca@test.invalid", company: "home", vacation: 20 },
  ];
  d.clients = [{ id: "c1", company: "home", name: "Famille Dubois", email: "dubois@test.invalid", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", status: "Actif" }];
  // What the company charged before: these prices come back on the quote.
  d.quotes = [
    {
      id: "D-2026-0001",
      company: "home",
      clientId: "c1",
      title: "Salon",
      date: "2026-10-01",
      valid: "2026-10-31",
      status: "Accepté",
      amount: 500,
      lines: [
        { description: "Prise T13 encastrée", quantity: 4, unit: "pce", unitPrice: 85, vatRate: 8.1 },
        { description: "Main-d’œuvre électricien", quantity: 3, unit: "h", unitPrice: 95, vatRate: 8.1 },
      ],
    },
  ];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, employee] of [
    ["admin", "admin", "group", null],
    ["manager", "manager", "home", null],
    ["marco", "employee", "home", "e1"],
    ["luca", "employee", "home", "e2"],
    ["tech", "manager", "tech", null],
    ["client", "client", "home", null],
  ])
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id,client_id) VALUES($1,$2,$3,$4,'',$5,$6,$7) RETURNING id", [`sv-${who}@test.invalid`, hash, role, "SV " + who, company, employee, role === "client" ? "c1" : null])).rows[0].id;
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `sv-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

let surveyId;
test("an employee fills in a survey on site: rooms, elements, photo, time; then finishes it", async () => {
  const config = await call("surveys/config", "marco");
  assert.equal(config.status, 200, JSON.stringify(config.data));
  assert.deepEqual(config.data.companies.map((c) => c.id), ["home"]);
  assert.equal(config.data.canQuote, false);
  assert.ok(config.data.suggestions.includes("Prise T13 encastrée"), "the elements already quoted are suggested");
  assert.ok(!JSON.stringify(config.data).includes("85"), "no price is shown to the team");
  assert.equal(config.data.clients[0].address, "Chemin des Vignes 5, 1009 Pully");

  const created = await call("surveys/save", "marco", {
    company: "home",
    title: "Cuisine et salle de bain",
    site: "Chemin des Vignes 5, 1009 Pully",
    date: "2026-11-30",
    survey: {
      prospect: { name: "Mme Rossi", phone: "079 555 12 12", street: "Chemin des Vignes 5", zip: "1009", city: "Pully" },
      zones: [
        { id: "zk", name: "Cuisine", notes: "Mur de 3,20 m", items: [{ description: "prise t13 encastrée", quantity: "3", unit: "", note: "" }, { description: "Spot LED encastré", quantity: 6, unit: "pce", note: "Plafond" }, { description: "", quantity: 1 }] },
        { id: "zb", name: "Salle de bain", items: [{ description: "Ventilateur", quantity: 1, unit: "pce" }] },
      ],
      hours: 6,
      people: 2,
      notes: "Accès par le garage",
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  surveyId = created.data.survey.id;
  assert.equal(created.data.survey.status, "En cours");
  assert.equal(created.data.survey.zones[0].items.length, 2, "an empty element is not kept");
  assert.equal(created.data.survey.createdByName, "SV marco");

  // A photo of the kitchen, then it can be seen by the team.
  const photo = await call(`surveys/${surveyId}/photo`, "marco", { zoneId: "zk", image: PHOTO });
  assert.equal(photo.status, 200, JSON.stringify(photo.data));
  const seen = await call(`surveys/photo/${photo.data.id}`, "luca");
  assert.equal(seen.status, 200);
  assert.match(seen.type, /image\/jpeg/);
  assert.equal(seen.data[0], 0xff);
  assert.equal((await call(`surveys/${surveyId}/photo`, "marco", { zoneId: "nope", image: PHOTO })).status, 400);
  assert.equal((await call(`surveys/${surveyId}/photo`, "marco", { zoneId: "zk", image: "data:image/jpeg;base64,PHNjcmlwdD4=" })).status, 400);

  const one = await call(`surveys/${surveyId}`, "luca");
  assert.deepEqual(one.data.survey.zones[0].photos, [photo.data.id]);
  assert.equal(one.data.survey.prospect.name, "Mme Rossi");

  const list = await call("surveys", "manager");
  assert.equal(list.data.surveys.length, 1);
  assert.deepEqual({ zones: list.data.surveys[0].zones, items: list.data.surveys[0].items, photos: list.data.surveys[0].photos, prospect: list.data.surveys[0].prospect }, { zones: 2, items: 3, photos: 1, prospect: true });

  // Finished: the office is told.
  const done = await call(`surveys/${surveyId}/done`, "marco", {});
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.status, "Terminé");
  const told = (await db.query("SELECT user_id,title FROM user_notifications WHERE title='Relevé terminé'")).rows.map((r) => Number(r.user_id));
  assert.ok(told.includes(Number(ids.admin)), "the administration is told");
  assert.ok(!told.includes(Number(ids.marco)));
});

test("the office makes the quote from the survey: elements, last prices, hours, new client", async () => {
  assert.equal((await call(`surveys/${surveyId}/quote`, "marco", {})).status, 403, "the team does not make quotes");
  assert.equal((await call(`surveys/${surveyId}/quote`, "manager", {})).status, 403);
  const out = await call(`surveys/${surveyId}/quote`, "admin", {});
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal(out.data.unpriced, 2, "the spots and the fan have no price yet");
  const d = await state();
  const q = d.quotes.find((x) => x.id === out.data.quoteId);
  assert.equal(q.status, "Brouillon");
  assert.equal(q.surveyId, surveyId);
  assert.equal(q.title, "Cuisine et salle de bain");
  assert.equal(q.site, "Chemin des Vignes 5, 1009 Pully");
  assert.deepEqual(
    q.lines.map((l) => [l.description, l.details, l.quantity, l.unit, l.unitPrice, l.vatRate]),
    [
      ["prise t13 encastrée", "Cuisine", 3, "pce", 85, 8.1],
      ["Spot LED encastré", "Cuisine — Plafond", 6, "pce", 0, 8.1],
      ["Ventilateur", "Salle de bain", 1, "pce", 0, 8.1],
      ["Main-d’œuvre", "Environ 6 h à 2 personnes", 12, "h", 95, 8.1],
    ],
  );
  const client = d.clients.find((c) => c.id === q.clientId);
  assert.equal(client.name, "Mme Rossi");
  assert.equal(client.status, "Prospect");
  const row = (await call(`surveys/${surveyId}`, "admin")).data.survey;
  assert.equal(row.status, "Devis créé");
  assert.equal(row.quoteId, q.id);
  assert.equal(row.clientId, client.id);
  const again = await call(`surveys/${surveyId}/quote`, "admin", {});
  assert.equal(again.status, 400);
  assert.match(again.data.error, /déjà été créé/);
});

test("limits: other companies, clients, empty surveys, removing a room and deleting", async () => {
  assert.equal((await call(`surveys/${surveyId}`, "tech")).status, 404, "another company does not see it");
  assert.equal((await call("surveys", "tech")).data.surveys.length, 0);
  assert.equal((await call("surveys", "client")).status, 403);
  assert.equal((await call("surveys/save", "marco", { company: "tech", survey: {} })).status, 403);
  // An empty survey cannot be finished nor quoted.
  const empty = await call("surveys/save", "luca", { company: "home", clientId: "c1", survey: {} });
  assert.equal(empty.status, 200);
  const emptyId = empty.data.survey.id;
  assert.equal((await call(`surveys/${emptyId}/done`, "luca", {})).status, 400);
  assert.equal((await call(`surveys/${emptyId}/quote`, "admin", {})).status, 400);
  // A room removed takes its photos with it.
  const withPhoto = await call("surveys/save", "luca", { id: emptyId, company: "home", clientId: "c1", survey: { zones: [{ id: "za", name: "Cave", items: [{ description: "Lampe" }] }] } });
  assert.equal(withPhoto.status, 200);
  const photo = (await call(`surveys/${emptyId}/photo`, "luca", { zoneId: "za", image: PHOTO })).data.id;
  await call("surveys/save", "luca", { id: emptyId, company: "home", clientId: "c1", survey: { zones: [] } });
  assert.equal((await db.query("SELECT 1 FROM site_survey_photos WHERE id=$1", [photo])).rows.length, 0);
  assert.equal((await call(`surveys/photo/${photo}`, "luca")).status, 404);
  // Deleting: the person who made it or a manager; not another employee.
  assert.equal((await call(`surveys/${emptyId}/delete`, "marco", {})).status, 403);
  assert.equal((await call(`surveys/${emptyId}/delete`, "luca", {})).status, 200);
  assert.equal((await call(`surveys/${emptyId}`, "luca")).status, 404);
  // The quote stays when its survey is deleted.
  const quoteId = (await call(`surveys/${surveyId}`, "admin")).data.survey.quoteId;
  assert.equal((await call(`surveys/${surveyId}/delete`, "manager", {})).status, 200);
  assert.ok((await state()).quotes.some((q) => q.id === quoteId));
});

test("the lines of the quote and the prices of the company, without a server", () => {
  const d = D.emptyState();
  d.invoices = [{ id: "F1", company: "home", date: "2026-01-01", lines: [{ description: "Main d'oeuvre", unitPrice: 90, vatRate: 8.1 }, { description: "Prise", unitPrice: 20, vatRate: 8.1 }] }];
  d.quotes = [{ id: "D1", company: "home", date: "2026-06-01", lines: [{ description: "Prise ", unitPrice: 25, vatRate: 8.1, unit: "pce" }] }];
  const prices = S.priceBook(d, "home");
  assert.equal(prices.book.get("prise").unitPrice, 25, "the latest price");
  assert.equal(prices.labour.unitPrice, 90);
  const survey = S.cleanSurvey({ zones: [{ name: "Salon", items: [{ description: "PRISE", quantity: "2,5" }] }], hours: "3", people: "1" });
  assert.deepEqual(
    S.quoteLines(survey, prices).map((l) => [l.description, l.quantity, l.unitPrice, l.details]),
    [
      ["PRISE", 2.5, 25, "Salon"],
      ["Main-d’œuvre", 3, 90, ""],
    ],
  );
  // A company with no history: no price, the VAT of a company with a VAT number.
  const fresh = D.emptyState();
  fresh.companies.find((c) => c.id === "home").billing = { vatNumber: "CHE-123.456.789 TVA" };
  assert.equal(S.priceBook(fresh, "home").vat, 8.1);
});
