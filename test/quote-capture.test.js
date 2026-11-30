"use strict";
// A quote from a dictation or from photos of a sheet written by hand, with a fake AI provider:
// what was read is returned, prices only come from what was said / written, the client is
// recognised among the existing ones or proposed as a new one (created as « Pas encore client »).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcryptjs");
const { randomUUID } = require("node:crypto");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");
const { emptyState } = require("../domain");

process.env.JWT_SECRET = process.env.JWT_SECRET || "quote-capture-tests-secret-at-least-32-chars";
const ENV = ["AI_API_URL", "AI_API_KEY", "OPENAI_API_KEY", "AI_MODEL", "AI_FALLBACK_MODEL", "AI_REASONING_EFFORT", "AI_DAILY_LIMIT"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let db, server, provider, url, providerUrl;
const tokens = {};
const requests = [];
let answer = {};
// A tiny valid JPEG-like data URL (the provider is fake: only the format is checked).
const PHOTO = "data:image/jpeg;base64," + Buffer.from("fake photo of a handwritten sheet").toString("base64");

async function call(path, who, body) {
  const response = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
}
const draft = (who, body) => call("operations/p3/quote-draft", who, { company: "home", vatRate: 8.1, language: "fr", ...body });

test.before(async () => {
  provider = http
    .createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        requests.push(JSON.parse(raw));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
      });
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => provider.once("listening", r));
  providerUrl = "http://127.0.0.1:" + provider.address().port + "/v1/chat/completions";
  Object.assign(process.env, { AI_API_URL: providerUrl, AI_API_KEY: "fake", AI_MODEL: "fake-model", AI_REASONING_EFFORT: "" });
  delete process.env.AI_FALLBACK_MODEL;
  delete process.env.AI_DAILY_LIMIT;
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company] of [["admin", "admin", "group"], ["manager", "manager", "home"]])
    await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES($1,$2,$3,$4,'',$5)", [`qc-${who}@test.invalid`, hash, role, "QC " + who, company]);
  const d = emptyState();
  d.clients = [
    { id: "c1", name: "Famille Dubois", company: "home", email: "dubois@example.invalid", city: "Pully", status: "Actif" },
    { id: "c2", name: "Régie du Lac SA", company: "home", email: "gerance@regie.invalid", phone: "021 555 12 12", city: "Lausanne", status: "Actif" },
  ];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of ["admin", "manager"]) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `qc-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  provider?.close();
  await db?.end?.();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

test("a photo of a handwritten sheet: what was read, its prices only, and a new client", async () => {
  answer = {
    title: "Prises du salon",
    transcript: "Mme Rossi - ch. des Vignes 5, 1009 Pully\n3 prises T13 encastrées 85.-\n15 m câble",
    client: { name: "Mme Rossi", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", phone: null, email: "pas-un-email" },
    lines: [
      { description: "Prise T13 encastrée", quantity: 3, unit: "pce", unitPrice: 85, priceSource: "brief" },
      { description: "Câble", quantity: 15, unit: "m", unitPrice: 4.5, priceSource: "brief" },
    ],
  };
  requests.length = 0;
  const out = await draft("admin", { images: [PHOTO] });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal(out.data.mode, "ai");
  assert.match(out.data.transcript, /3 prises T13 encastrées 85/);
  assert.equal(out.data.draft.lines[0].unitPrice, 85, "the price written on the sheet is kept");
  assert.equal(out.data.draft.lines[1].unitPrice, 0, "a price not on the sheet is set back to 0");
  assert.equal(out.data.clientMatch, "");
  assert.deepEqual({ ...out.data.clientGuess }, { name: "Mme Rossi", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", phone: "", email: "" });
  // The photo went to the provider, with the instructions to read the sheet.
  const sent = requests.at(-1).messages;
  assert.match(sent[0].content, /feuille/);
  assert.ok(sent.at(-1).content.some((part) => part.type === "image_url" && part.image_url.url === PHOTO));
});

test("a dictation naming an existing client: the client is recognised", async () => {
  answer = { title: "Tableau", client: { name: "M. et Mme Dubois", city: "Pully" }, lines: [{ description: "Remplacement du tableau", quantity: 1, unit: "forfait", unitPrice: 1450 }] };
  const byName = await draft("admin", { brief: "Devis pour la famille Dubois à Pully : remplacer le tableau, 1450 francs." });
  assert.equal(byName.status, 200, JSON.stringify(byName.data));
  assert.equal(byName.data.clientMatch, "c1");
  assert.equal(byName.data.clientGuess, null);
  assert.equal(byName.data.draft.lines[0].unitPrice, 1450);
  answer = { client: { name: "La gérance", phone: "+41 21 555 12 12" }, lines: [{ description: "Contrôle", quantity: 1, unitPrice: 0 }] };
  const byPhone = await draft("admin", { brief: "La gérance au 021 555 12 12 veut un contrôle." });
  assert.equal(byPhone.data.clientMatch, "c2");
  // A chosen client is kept as it is.
  answer = { client: { name: "Quelqu’un d’autre" }, lines: [{ description: "Contrôle", quantity: 1, unitPrice: 0 }] };
  const chosen = await draft("admin", { clientId: "c2", brief: "Contrôle OIBT" });
  assert.equal(chosen.data.clientId, "c2");
  assert.equal(chosen.data.clientGuess, null);
});

test("limits: rights, nothing to read, too many photos, a broken photo, a client of another company", async () => {
  assert.equal((await draft("manager", { brief: "Prises" })).status, 403);
  assert.equal((await draft("admin", {})).status, 400);
  assert.equal((await draft("admin", { images: [PHOTO, PHOTO, PHOTO, PHOTO, PHOTO] })).status, 400);
  assert.equal((await draft("admin", { images: ["data:text/html;base64,PHNjcmlwdD4="] })).status, 400);
  assert.equal((await draft("admin", { brief: "x", clientId: "nope" })).status, 403);
});

test("without the AI: a photo cannot be read, and the client must be chosen", async () => {
  delete process.env.AI_API_URL;
  try {
    const photo = await draft("admin", { images: [PHOTO] });
    assert.equal(photo.status, 424);
    assert.match(photo.data.error, /photo demande l’assistant IA/);
    const noClient = await draft("admin", { brief: "Poser 3 prises à 85.-" });
    assert.equal(noClient.status, 400);
    assert.match(noClient.data.error, /Choisissez le client/);
    const local = await draft("admin", { clientId: "c1", brief: "Poser 3 prises à 85.-" });
    assert.equal(local.status, 200);
    assert.equal(local.data.mode, "local");
  } finally {
    process.env.AI_API_URL = providerUrl;
  }
});

test("the new client is created as « Pas encore client », without e-mail if none was given", async () => {
  const revision = (await call("state", "admin")).data.revision;
  const out = await call("state/command", "admin", { action: "create", collection: "clients", payload: { company: "home", name: "Mme Rossi", status: "Prospect", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", country: "CH", phone: "", email: "" }, revision, requestId: randomUUID() });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  const client = (await call("state", "admin")).data.data.clients.find((c) => c.name === "Mme Rossi");
  assert.equal(client.status, "Prospect");
  assert.equal(client.email, "");
  // A regular client still needs an e-mail.
  const revision2 = (await call("state", "admin")).data.revision;
  const regular = await call("state/command", "admin", { action: "create", collection: "clients", payload: { company: "home", name: "Sans e-mail", city: "Morges", email: "" }, revision: revision2, requestId: randomUUID() });
  assert.equal(regular.status, 400);
});
