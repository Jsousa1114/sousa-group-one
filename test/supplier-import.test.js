"use strict";
// Whole wholesaler catalogues (Excel, CSV, Datanorm, BMEcat) imported in parts, and prices
// noted in stores (OBI, Hornbach, Digitec, Galaxus).
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const P = require("../supplier-parse");

const file = (name, data) => ({ name, arrayBuffer: async () => (typeof data === "string" ? Buffer.from(data) : data) });
const CP850 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ";
const cp850 = (s) => Buffer.from([...s].map((ch) => (ch.charCodeAt(0) < 128 ? ch.charCodeAt(0) : CP850.indexOf(ch) + 128)));
function xlsx(parts) {
  const local = [],
    central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.from(text),
      data = zlib.deflateRawSync(raw),
      nb = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(nb.length, 26);
    local.push(h, nb, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nb.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nb);
    offset += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

test("a German CSV export (Windows-1252, Swiss numbers) is mapped by its column names", async () => {
  const csv = "Artikel-Nr.;E-Nr.;Bezeichnung;Kurztext 2;EAN;Nettopreis CHF;PE;ME;VPE\r\n100234;123 456 789;Kabel TT 3x1.5mm²;grau;4006381333931;1'234.50;100;m;50\r\n100235;;Schalter UP weiss;;;12,90;1;Stk;10\r\n";
  const r = await P.readFiles([file("em.csv", Buffer.from(csv, "latin1"))]);
  assert.equal(r.format, "CSV");
  assert.equal(r.priceType, "net");
  const rows = P.fromTable(r.rows, r.mapping, r.priceType);
  assert.equal(rows[0].designation, "Kabel TT 3x1.5mm² grau");
  assert.deepEqual([rows[0].reference, rows[0].ean, rows[0].numero_e, rows[0].prix_chf_ht, rows[0].prix_pour, rows[0].unite, rows[0].conditionnement], ["100234", "4006381333931", "123 456 789", 1234.5, 100, "m", 50]);
  assert.equal(rows[1].prix_chf_ht, 12.9);
  // A list price column is recognised as such.
  const fr = await P.readFiles([file("of.csv", 'No article,Désignation,Prix brut,Unité\nA1,"Prise T13, blanc",4.50,pce\n')]);
  assert.equal(fr.priceType, "public");
  assert.equal(P.fromTable(fr.rows, fr.mapping, fr.priceType)[0].designation, "Prise T13, blanc");
});

test("Datanorm 4 (DOS accents): articles, EAN and pack from B records, prices from P records", async () => {
  const dn = [
    "V 060601Elektro Material AG                Preisliste                         CHF",
    "A;N;100234;00;Kabel TT 3x1,5 mm² grau;Ring 100 m;2;2;m;123450;R1;WG1;",
    "B;N;100234;KABELTT;;;0;0;4006381333931;;WG1;;50;",
    "A;N;123456789;00;Schalter UP weiß;;1;0;Stk;1290;R2;WG2;",
    "A;N;OLD-1;00;Ancien article;;1;0;Stk;100;;;",
    "A;L;OLD-1;",
  ].join("\r\n");
  const prices = "P;A;123456789;2;1150;;;;;;";
  const r = await P.readFiles([file("DATANORM.001", cp850(dn)), file("DATPREIS.001", prices)]);
  assert.equal(r.format, "Datanorm");
  assert.equal(r.articles.length, 2);
  const [cable, switchUp] = r.articles;
  assert.equal(cable.designation, "Kabel TT 3x1,5 mm² grau Ring 100 m");
  assert.deepEqual([cable.ean, cable.prix_chf_ht, cable.prix_pour, cable.type_prix, cable.conditionnement], ["4006381333931", 1234.5, 100, "net", 50]);
  assert.equal(switchUp.designation, "Schalter UP weiß");
  assert.deepEqual([switchUp.prix_chf_ht, switchUp.type_prix, switchUp.numero_e], [11.5, "net", "123456789"]);
});

test("BMEcat: the customer net price is preferred; Excel: first sheet, shared texts", async () => {
  const bme = `<?xml version="1.0"?><BMECAT version="2005"><T_NEW_CATALOG><PRODUCT><SUPPLIER_PID>S-1</SUPPLIER_PID><PRODUCT_DETAILS><DESCRIPTION_SHORT>Disjoncteur C16 &amp; neutre</DESCRIPTION_SHORT><INTERNATIONAL_PID type="gtin">4006381333931</INTERNATIONAL_PID></PRODUCT_DETAILS><PRODUCT_ORDER_DETAILS><ORDER_UNIT>C62</ORDER_UNIT><NO_CU_PER_OU>12</NO_CU_PER_OU></PRODUCT_ORDER_DETAILS><PRODUCT_PRICE_DETAILS><PRODUCT_PRICE price_type="net_list"><PRICE_AMOUNT>20.00</PRICE_AMOUNT></PRODUCT_PRICE><PRODUCT_PRICE price_type="net_customer"><PRICE_AMOUNT>14.35</PRICE_AMOUNT></PRODUCT_PRICE></PRODUCT_PRICE_DETAILS></PRODUCT></T_NEW_CATALOG></BMECAT>`;
  const b = await P.readFiles([file("cat.xml", bme)]);
  assert.equal(b.format, "BMEcat");
  assert.deepEqual([b.articles[0].reference, b.articles[0].designation, b.articles[0].prix_chf_ht, b.articles[0].type_prix, b.articles[0].conditionnement], ["S-1", "Disjoncteur C16 & neutre", 14.35, "net", 12]);
  const book = xlsx({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Tarif" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Référence</t></si><si><t>Désignation</t></si><si><t>Prix net</t></si><si><t>R-9</t></si><si><r><t>Câble </t></r><r><t>&amp; gaine</t></r></si></sst>",
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>7.25</v></c></row></sheetData></worksheet>',
  });
  const x = await P.readFiles([file("tarif.xlsx", book)]);
  assert.equal(x.format, "Excel");
  assert.deepEqual(P.fromTable(x.rows, x.mapping, x.priceType).map((a) => [a.reference, a.designation, a.prix_chf_ht]), [["R-9", "Câble & gaine", 7.25]]);
});

test("a catalogue of 12 000 articles is imported in parts and replaces the old one only at the end", async () => {
  const { database } = require("./database"),
    { migrate } = require("../db"),
    { emptyState } = require("../domain");
  const express = require("express"),
    jwt = require("jsonwebtoken");
  process.env.JWT_SECRET = "supplier-import-tests-secret-at-least-32-chars";
  const db = await database();
  let server;
  try {
    await migrate(db);
    await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(emptyState())]);
    const tokens = {};
    for (const [k, role, company] of [
      ["admin", "admin", "group"],
      ["accounting", "accounting", "home"],
      ["client", "client", "home"],
    ]) {
      const u = (await db.query("INSERT INTO users(email,password_hash,role,name,company,avatar) VALUES($1,'x',$2,$3,$4,'') RETURNING id,session_version", [k + "@test.invalid", role, k, company])).rows[0];
      tokens[k] = jwt.sign({ sub: String(u.id), sv: u.session_version }, process.env.JWT_SECRET, { issuer: "sousa-group-one", audience: "sgo-web" });
    }
    const app = express();
    app.use(express.json({ limit: "8mb" }));
    app.use("/", require("../supplier-routes").routes(db));
    app.use((e, req, res, next) => res.status(e.status || 500).json({ error: e.message }));
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const call = async (path, body, who = "admin") => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer " + tokens[who], "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json() };
    };
    const article = (i, extra = {}) => ({ line: i + 2, reference: "EM-" + i, designation: i % 2 ? `Cable TT 3x${(i % 5) + 1}.5 gris` : `Interrupteur encastre blanc ${i}`, ean: "", numero_e: "", unite: i % 2 ? "m" : "Stk", prix_chf_ht: 1 + (i % 100) / 10, prix_pour: 1, conditionnement: NaN, type_prix: "net", ...extra });

    // Rights: reading for accounting, importing for operations only.
    assert.equal((await call("/import/start", { company: "home", vendor: "em", source: "x" }, "accounting")).status, 403);
    assert.equal((await call("/import/start", { company: "home", vendor: "em", source: "x" }, "client")).status, 403);
    assert.equal((await call("/import/start", { company: "home", vendor: "obi", source: "x" })).status, 400);

    // A first, small catalogue.
    let start = (await call("/import/start", { company: "home", vendor: "em", source: "Ancien tarif" })).data;
    await call("/import/rows", { company: "home", importId: start.importId, rows: [article(1, { reference: "OLD-1", designation: "Ancien article" })] });
    assert.equal((await call("/import/finish", { company: "home", importId: start.importId })).data.count, 1);

    // The full one, in three parts; bad lines are set aside, not fatal.
    start = (await call("/import/start", { company: "home", vendor: "em", source: "Catalogue complet EM" })).data;
    const all = Array.from({ length: 12000 }, (_, i) => article(i));
    all[5] = { ...all[5], prix_chf_ht: NaN };
    all[6] = { ...all[6], reference: "" };
    all[7] = { ...all[7], ean: "4006381333931", numero_e: "123.456.789", unite: "Stk", designation: "Interrupteur encastre blanc 7" };
    all[8] = { ...all[8], ean: "1234567890123" }; // wrong check digit: dropped, article kept
    let skipped = 0;
    for (let i = 0; i < all.length; i += 5000) {
      const out = await call("/import/rows", { company: "home", importId: start.importId, rows: all.slice(i, i + 5000).map((x) => ({ ...x, prix_chf_ht: Number.isFinite(x.prix_chf_ht) ? x.prix_chf_ht : null })) });
      assert.equal(out.status, 200, JSON.stringify(out.data));
      skipped += out.data.skipped;
    }
    assert.equal(skipped, 2);
    // Until the end, the old catalogue is the one used.
    assert.equal((await call("/catalog?company=home&vendor=em")).data.totalGroups, 1);
    const done = await call("/import/finish", { company: "home", importId: start.importId });
    assert.equal(done.data.count, 11998);
    const cat = await call("/catalog?company=home&vendor=em");
    assert.equal(cat.data.catalogs.find((x) => x.vendor === "em").count, 11998);
    assert.equal(cat.data.totalGroups, 11998);
    assert.equal(cat.data.groups.length, 200);
    assert.equal(cat.data.groups[0].offers[0].reference, "EM-0");

    // Search: words, typos, identifiers; units read from « Stk ».
    const words = await call("/catalog?company=home&q=" + encodeURIComponent("interrupteur blanc 42"), undefined, "accounting");
    assert.equal(words.status, 200);
    assert.ok(words.data.groups.some((g) => g.offers.some((o) => o.reference === "EM-42" && o.unite === "pcs")));
    const typo = await call("/catalog?company=home&q=" + encodeURIComponent("interupteur encastré"));
    assert.ok(typo.data.groups.length > 0);
    const byEan = await call("/catalog?company=home&q=4006381333931");
    assert.equal(byEan.data.groups[0].offers[0].reference, "EM-7");
    assert.equal(byEan.data.groups[0].offers[0].numero_e, "123456789");
    const badEan = await call("/catalog?company=home&q=EM-8");
    assert.equal(badEan.data.groups[0].offers[0].ean, "");

    // Another wholesaler with the same GTIN: compared side by side.
    start = (await call("/import/start", { company: "home", vendor: "sonepar", source: "Sonepar" })).data;
    await call("/import/rows", { company: "home", importId: start.importId, rows: [{ reference: "SP-77", designation: "Interrupteur encastré blanc", ean: "4006381333931", unite: "pcs", prix_chf_ht: 1.5, prix_pour: 1, type_prix: "net" }] });
    await call("/import/finish", { company: "home", importId: start.importId });
    const both = await call("/catalog?company=home&q=4006381333931");
    assert.deepEqual(both.data.groups[0].offers.map((o) => o.vendor).sort(), ["em", "sonepar"]);

    // A cancelled import leaves everything as it was.
    start = (await call("/import/start", { company: "home", vendor: "sonepar", source: "Erreur" })).data;
    await call("/import/rows", { company: "home", importId: start.importId, rows: [article(1, { reference: "WRONG" })] });
    await call("/import/cancel", { company: "home", importId: start.importId });
    assert.equal((await call("/import/finish", { company: "home", importId: start.importId })).status, 404);
    assert.equal((await call("/catalog?company=home&vendor=sonepar")).data.totalGroups, 1);
    assert.equal((await call("/import/rows", { company: "electricite", importId: start.importId, rows: [article(1)] }, "accounting")).status, 403);

    // Store prices: VAT removed, link only on the store's site, deletable.
    assert.equal((await call("/store-price", { company: "home", store: "hornbach", designation: "Perceuse", priceTtc: 108.1, url: "https://evil.example/x" })).status, 400);
    const noted = await call("/store-price", { company: "home", store: "hornbach", designation: "Perceuse-visseuse 18 V", priceTtc: 108.1, url: "https://www.hornbach.ch/p/perceuse/123" });
    assert.equal(noted.status, 200);
    assert.equal(noted.data.article.prix_chf_ht, 100);
    assert.equal(noted.data.article.type_prix, "public");
    const store = await call("/catalog?company=home&q=perceuse");
    const offer = store.data.groups[0].offers[0];
    assert.equal(offer.vendor, "hornbach");
    assert.equal(offer.produit_url, "https://www.hornbach.ch/p/perceuse/123");
    assert.ok(store.data.stores.some((s) => s.id === "galaxus" && s.search.includes("{q}")));
    assert.equal((await call("/store-price/delete", { company: "home", store: "hornbach", reference: offer.reference })).status, 200);
    assert.equal((await call("/catalog?company=home&q=perceuse")).data.groups.length, 0);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await db.end();
  }
});

test("a new import shows the price changes; « all » searches every company and the stock", async () => {
  const { database } = require("./database"),
    { migrate } = require("../db"),
    { emptyState } = require("../domain");
  const express = require("express"),
    jwt = require("jsonwebtoken");
  process.env.JWT_SECRET = "supplier-import-tests-secret-at-least-32-chars";
  const db = await database();
  let server;
  try {
    await migrate(db);
    const d = emptyState();
    d.inventory = [{ id: "i1", company: "electricite", sku: "MCN116", name: "Disjoncteur C16 Hager", stock: 4, min: 5, unit: "pce", buy: 9.5, sell: 18 }];
    await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
    const u = (await db.query("INSERT INTO users(email,password_hash,role,name,company,avatar) VALUES('a@test.invalid','x','admin','A','group','') RETURNING id,session_version")).rows[0];
    const token = jwt.sign({ sub: String(u.id), sv: u.session_version }, process.env.JWT_SECRET, { issuer: "sousa-group-one", audience: "sgo-web" });
    const app = express();
    app.use(express.json({ limit: "8mb" }));
    app.use("/", require("../supplier-routes").routes(db));
    app.use((e, req, res, next) => res.status(e.status || 500).json({ error: e.message }));
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const call = async (path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, data: await res.json() };
    };
    const load = async (company, rows) => {
      const { importId } = (await call("/import/start", { company, vendor: "em", source: "EM" })).data;
      await call("/import/rows", { company, importId, rows });
      return (await call("/import/finish", { company, importId })).data;
    };
    const a = (reference, prix, designation = "Article " + reference) => ({ reference, designation, unite: "Stk", prix_chf_ht: prix, prix_pour: 1 });
    const first = await load("electricite", [a("A", 10), a("B", 20, "Disjoncteur C16 1P+N"), a("C", 30), a("D", 40)]);
    assert.equal(first.changes, null);
    const second = await load("electricite", [a("A", 10.6), a("B", 19, "Disjoncteur C16 1P+N"), a("C", 30), a("E", 5)]);
    assert.deepEqual({ up: second.changes.up, down: second.changes.down, added: second.changes.added, removed: second.changes.removed }, { up: 1, down: 1, added: 1, removed: 1 });
    const changes = await call("/price-changes?company=electricite&vendor=em");
    assert.deepEqual(changes.data.rows.map((r) => [r.reference, r.old_price, r.new_price]), [["A", 10, 10.6], ["B", 20, 19]]);
    // Another company has its own catalogue; « all » sees both, and the stock.
    await load("home", [a("H1", 7, "Disjoncteur C16 Home")]);
    const all = await call("/catalog?company=all&q=disjoncteur");
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.companies.sort(), ["electricite", "events", "home", "moving", "solar", "tech"].filter((c) => all.data.companies.includes(c)).sort());
    const offers = all.data.groups.flatMap((g) => g.offers.map((o) => o.company + ":" + o.reference)).sort();
    assert.deepEqual(offers, ["electricite:B", "home:H1"]);
    assert.deepEqual(all.data.stock.map((x) => x.sku), ["MCN116"]);
    assert.equal(all.data.catalogs.find((x) => x.company === "electricite").lastChanges.up, 1);
    // One company only: the other one's offers are not shown.
    const one = await call("/catalog?company=home&q=disjoncteur");
    assert.deepEqual(one.data.groups.flatMap((g) => g.offers.map((o) => o.reference)), ["H1"]);
    assert.deepEqual(one.data.stock, []);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await db.end();
  }
});
