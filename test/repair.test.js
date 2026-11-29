"use strict";
// Repairs (« dépannages »): a job at a tenant's for a régie that is not a client yet, a report
// filled on site, the resident's signature drawn on the phone and the signed PDF.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const zlib = require("node:zlib");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "repair-tests-secret-at-least-32-characters-long";
let db, server, url;
const tokens = {},
  ids = {};
const uuid = () => require("node:crypto").randomUUID();
async function call(path, who, body, raw = false) {
  const res = await fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + tokens[who], ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (raw) return { status: res.status, type: res.headers.get("content-type"), bytes: Buffer.from(await res.arrayBuffer()) };
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function command(who, action, payload) {
  const revision = (await call("state", who)).data.revision;
  return call("state/command", who, { action, payload, revision, requestId: uuid() });
}
// A real PNG (a short dark stroke on a transparent background), as a signature pad gives.
function signaturePng() {
  const w = 300,
    h = 100,
    rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) if (Math.abs(y - 50 - Math.round(Math.sin(x / 9) * 30 + Math.cos(x / 4) * 6)) < 3) row.writeUInt32BE(0x1e293bff, 1 + x * 4);
    rows.push(row);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

test.before(async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, employee] of [
    ["admin", "admin", "group", null],
    ["manager", "manager", "home", null],
    ["accounting", "accounting", "home", null],
    ["tech", "employee", "home", "e1"],
    ["other", "employee", "home", "e2"],
  ]) {
    ids[who] = (await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id) VALUES($1,$2,$3,$4,'',$5,$6) RETURNING id", [`rp-${who}@test.invalid`, hash, role, "RP " + who, company, employee])).rows[0].id;
  }
  const d = D.emptyState();
  d.employees = [
    { id: "e1", name: "Marco Silva", company: "home", status: "Actif", vacation: 20 },
    { id: "e2", name: "Lucas", company: "home", status: "Actif", vacation: 20 },
  ];
  d.clients = [{ id: "c1", name: "Régie Léman SA", company: "home", email: "info@regie.test", city: "Lausanne", status: "Actif" }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  for (const who of Object.keys(ids)) {
    const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `rp-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
    tokens[who] = (await r.json()).token;
  }
});
test.after(async () => {
  server?.close();
  await db?.end?.();
});

const opening = {
  company: "home",
  requester: { name: "Régie du Lac SA", phone: "021 555 12 12", email: "", city: "Lausanne" },
  requesterContact: "Mme Martin",
  requesterReference: "OT-4471",
  address: "Avenue de la Gare 12, 1003 Lausanne",
  unit: "3e étage, appartement 12",
  residentName: "Mme Rossi",
  residentPhone: "079 123 45 67",
  problem: "Plus de courant dans la cuisine",
  team: ["e1"],
};

test("a repair opens for a régie that is not a client yet", async () => {
  // Only administration, direction and managers open one.
  assert.equal((await command("tech", "repair.create", opening)).status, 403);
  assert.equal((await command("accounting", "repair.create", opening)).status, 403);
  const out = await command("manager", "repair.create", opening);
  assert.equal(out.status, 200, JSON.stringify(out.data));
  const st = (await call("state", "manager")).data.data;
  const client = st.clients.find((c) => c.name === "Régie du Lac SA");
  assert.equal(client.status, "Prospect");
  assert.equal(client.type, "Régie");
  assert.equal(client.email, "");
  const project = st.projects.find((p) => p.kind === "repair");
  assert.equal(project.clientId, client.id);
  assert.equal(project.status, "En cours");
  assert.equal(project.title, "Dépannage — Avenue de la Gare 12, 1003 Lausanne");
  assert.deepEqual(
    { unit: project.repair.unit, resident: project.repair.residentName, phone: project.repair.residentPhone, problem: project.repair.problem, ref: project.repair.requesterReference },
    { unit: "3e étage, appartement 12", resident: "Mme Rossi", phone: "079 123 45 67", problem: "Plus de courant dans la cuisine", ref: "OT-4471" },
  );
  ids.repair = project.id;
  ids.regie = client.id;
  // With an existing client.
  const known = await command("admin", "repair.create", { ...opening, requester: undefined, clientId: "c1", address: "Rue du Midi 3, 1003 Lausanne" });
  assert.equal(known.status, 200, JSON.stringify(known.data));
  assert.equal((await call("state", "admin")).data.data.clients.filter((c) => c.status === "Prospect").length, 1);
  // The technician of the job sees it; another employee does not.
  assert.ok((await call("state", "tech")).data.data.projects.some((p) => p.id === ids.repair));
  assert.ok(!(await call("state", "other")).data.data.projects.some((p) => p.id === ids.repair));
  // A missing address is refused.
  assert.equal((await command("manager", "repair.create", { ...opening, address: "" })).status, 400);
});

test("the report is filled on site, the resident signs, the signed PDF is kept", async () => {
  // The printable report before the signature.
  const blank = await call(`pro/project/${ids.repair}/repair.pdf`, "tech", null, true);
  assert.equal(blank.status, 200);
  assert.equal(blank.bytes.subarray(0, 5).toString(), "%PDF-");
  // Signing before describing the work is refused.
  const png = "data:image/png;base64," + signaturePng().toString("base64");
  const early = await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "Mme Rossi", image: png, confirmed: true });
  assert.equal(early.status, 400);
  assert.match(early.data.error, /travail effectué/);
  // Another employee cannot fill it in.
  assert.equal((await command("other", "repair.update", { id: ids.repair, work: "x" })).status, 403);
  assert.equal((await command("tech", "repair.update", { id: ids.repair, arrival: "10:15", departure: "09:00" })).status, 400);
  const filled = await command("tech", "repair.update", { id: ids.repair, work: "Remplacement du disjoncteur différentiel 40 A.\nContrôle des circuits de la cuisine.", arrival: "09:10", departure: "10:40", materials: "1 disjoncteur différentiel 40 A/30 mA", remarks: "Prévoir le remplacement du tableau (vétuste)." });
  assert.equal(filled.status, 200, JSON.stringify(filled.data));
  // Without the confirmation or a name, or with something that is not a drawing: refused.
  assert.equal((await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "Mme Rossi", image: png })).status, 400);
  assert.equal((await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "", image: png, confirmed: true })).status, 400);
  assert.equal((await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "Mme Rossi", image: "data:image/png;base64,QUJD", confirmed: true })).status, 400);
  assert.equal((await call(`pro/project/${ids.repair}/repair/sign`, "other", { signerName: "Mme Rossi", image: png, confirmed: true })).status, 404);
  const signed = await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "Mme Rossi", image: png, confirmed: true });
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  const st = (await call("state", "manager")).data.data;
  const project = st.projects.find((p) => p.id === ids.repair);
  assert.equal(project.repair.signerName, "Mme Rossi");
  assert.ok(project.repair.signedAt);
  const doc = st.documents.find((d) => d.id === project.repair.documentId);
  assert.equal(doc.name, `Bon de dépannage ${ids.repair} signé.pdf`);
  assert.equal(doc.visibility, "team");
  const file = await call(`state/documents/${doc.id}`, "manager", null, true);
  assert.equal(file.status, 200);
  assert.equal(file.bytes.subarray(0, 5).toString(), "%PDF-");
  assert.ok(file.bytes.length > blank.bytes.length, "the signed PDF holds the drawing");
  // Changing the report afterwards asks for a new signature (the signed PDF stays).
  await command("tech", "repair.update", { id: ids.repair, remarks: "Tableau à remplacer rapidement." });
  const after = (await call("state", "manager")).data.data;
  const again = after.projects.find((p) => p.id === ids.repair);
  assert.equal(again.repair.signedAt, "");
  assert.equal(again.repair.previousDocumentId, doc.id);
  assert.ok(after.documents.some((d) => d.id === doc.id));
  // Signed again.
  assert.equal((await call(`pro/project/${ids.repair}/repair/sign`, "tech", { signerName: "Mme Rossi", image: png, confirmed: true })).status, 200);
  // Sending needs a configured Gmail account and a valid address.
  const sent = await call(`mail/repair/${ids.repair}`, "manager", { to: "pas-une-adresse" });
  assert.ok([400, 503].includes(sent.status));
  assert.equal((await call(`mail/repair/${ids.repair}`, "tech", { to: "info@regie.test" })).status, 403);
});

test("a finished repair prepares its invoice; the first invoice makes the régie a client", async () => {
  const fin = await command("manager", "project.finish", { id: ids.repair });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  let st = (await call("state", "admin")).data.data;
  const invoice = st.invoices.find((i) => i.project === ids.repair);
  assert.equal(invoice.status, "Brouillon");
  assert.equal(invoice.clientId, ids.regie);
  assert.match(invoice.lines[0].description, /^Dépannage du \d\d\.\d\d\.\d{4} — Remplacement du disjoncteur/);
  assert.equal(invoice.lines[1].description, "Main-d’œuvre sur place (09:10–10:40)");
  assert.equal(invoice.lines[1].quantity, 1.5);
  assert.equal(invoice.site, "Avenue de la Gare 12, 1003 Lausanne, 3e étage, appartement 12, Résident : Mme Rossi");
  assert.match(invoice.scope, /Votre référence : OT-4471/);
  // The work is already described: no « Récapitulatif du chantier » on a repair's invoice.
  assert.equal(invoice.workSummary, undefined);
  assert.equal(st.clients.find((c) => c.id === ids.regie).status, "Prospect");
  // Prices are added, then the invoice is issued: the régie becomes a client.
  const lines = invoice.lines.map((l, i) => ({ ...l, unitPrice: i === 0 ? 80 : 95, vatRate: 8.1 }));
  const upd = await command("admin", "finance.update", { ...invoice, kind: "invoices", lines });
  assert.equal(upd.status, 200, JSON.stringify(upd.data));
  const issued = await command("admin", "invoice.issue", { id: invoice.id });
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  st = (await call("state", "admin")).data.data;
  assert.equal(st.clients.find((c) => c.id === ids.regie).status, "Actif");
});

test("a prospect can be edited without an e-mail, and changed by hand", async () => {
  const d = D.emptyState();
  d.clients = [{ id: "p1", name: "Régie X", company: "home", email: "", emails: [], phones: [], city: "", status: "Prospect" }];
  const admin = { id: 1, role: "admin", company: "group" };
  const out = D.applyCommand(d, admin, { action: "client.update", payload: { id: "p1", name: "Régie X SA", city: "Vevey" } });
  assert.equal(out.result.name, "Régie X SA");
  assert.equal(out.result.status, "Prospect");
  const active = D.applyCommand(out.data, admin, { action: "client.update", payload: { id: "p1", status: "Actif", email: "info@x.test", city: "Vevey" } });
  assert.equal(active.result.status, "Actif");
  assert.throws(() => D.applyCommand(active.data, admin, { action: "client.update", payload: { id: "p1", status: "Ancien" } }), /Statut du client invalide/);
});

test("a repair's invoice takes the last prices used for travel and labour", () => {
  const d = D.emptyState();
  d.clients = [{ id: "c1", name: "Régie", company: "home", city: "Lausanne", status: "Actif" }];
  const admin = { id: 1, role: "admin", company: "group" };
  // An earlier invoice of the company: travel 80.–, labour 95.– per hour.
  d.invoices = [{ id: "F-2026-0001", company: "home", clientId: "c1", date: "2026-11-01", status: "Émise", lines: [{ description: "Dépannage du 01.11.2026", unitPrice: 80 }, { description: "Main-d’œuvre sur place (08:00–09:00)", unitPrice: 95 }] }];
  const { project } = D.applyCommand(d, admin, { action: "repair.create", payload: { company: "home", clientId: "c1", address: "Rue du Lac 3, Lausanne", arrival: "09:00", departure: "10:30", work: "Réparation" } }).result;
  D.applyCommand(d, admin, { action: "project.finish", payload: { id: project.id } });
  const inv = d.invoices.find((i) => i.project === project.id);
  assert.deepEqual(inv.lines.slice(0, 2).map((l) => [l.unitPrice, l.quantity]), [[80, 1], [95, 1.5]]);
  assert.equal(inv.amount, 222.5);
});
