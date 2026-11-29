"use strict";
// Supplier articles, one row each: a whole wholesaler catalogue (100 000 articles and more)
// is imported in several parts, then replaces the previous one in one go. Store prices
// (OBI, Hornbach, Digitec, Galaxus) are noted by hand in the same table.
const { randomUUID } = require("node:crypto");
const D = require("./domain");
const { VENDORS, STORES } = require("./supplier-catalog");
const { normalize, STOP } = require("./supplier-search");

const ALL = [...VENDORS, ...STORES];
const COLUMNS = "vendor,reference,position,designation,ean,numero_e,unite,prix_chf_ht,prix_pour,conditionnement,type_prix,date_prix,valable_jusquau,image_url,produit_url,notes_prix";
const schemas = new WeakMap();
function ensureSchema(db) {
  if (!schemas.has(db))
    schemas.set(
      db,
      (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS supplier_catalogs (
          company TEXT NOT NULL, vendor TEXT NOT NULL, articles JSONB NOT NULL,
          source TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          imported_by INTEGER NOT NULL, PRIMARY KEY(company,vendor))`);
        await db.query("ALTER TABLE supplier_catalogs ADD COLUMN IF NOT EXISTS article_count INTEGER");
        await db.query("ALTER TABLE supplier_catalogs ADD COLUMN IF NOT EXISTS last_changes JSONB");
        // What changed at each new import of a catalogue: prices per unit, before and after.
        await db.query(`CREATE TABLE IF NOT EXISTS supplier_price_changes (
          company TEXT NOT NULL, vendor TEXT NOT NULL, import_id TEXT NOT NULL, reference TEXT NOT NULL,
          designation TEXT NOT NULL, unite TEXT NOT NULL, old_price DOUBLE PRECISION NOT NULL, new_price DOUBLE PRECISION NOT NULL,
          changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await db.query("CREATE INDEX IF NOT EXISTS supplier_price_changes_import ON supplier_price_changes(company, vendor, import_id)");
        // import_id '' = the catalogue in use; another value = an import still arriving.
        await db.query(`CREATE TABLE IF NOT EXISTS supplier_articles (
          company TEXT NOT NULL, vendor TEXT NOT NULL, import_id TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0, designation TEXT NOT NULL, ean TEXT NOT NULL DEFAULT '',
          numero_e TEXT NOT NULL DEFAULT '', unite TEXT NOT NULL DEFAULT 'pcs', prix_chf_ht DOUBLE PRECISION NOT NULL,
          prix_pour DOUBLE PRECISION NOT NULL DEFAULT 1, conditionnement DOUBLE PRECISION, type_prix TEXT NOT NULL DEFAULT 'net',
          date_prix TEXT NOT NULL, valable_jusquau TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '',
          produit_url TEXT NOT NULL DEFAULT '', notes_prix TEXT NOT NULL DEFAULT '', search TEXT NOT NULL DEFAULT '',
          noted_by INTEGER, noted_at TIMESTAMPTZ,
          PRIMARY KEY (company, vendor, import_id, reference))`);
        await db.query("CREATE INDEX IF NOT EXISTS supplier_articles_order ON supplier_articles(company, import_id, vendor, position)");
        await db.query("CREATE INDEX IF NOT EXISTS supplier_articles_ean ON supplier_articles(company, ean)");
        await db.query("CREATE INDEX IF NOT EXISTS supplier_articles_enr ON supplier_articles(company, numero_e)");
        await db.query(`CREATE TABLE IF NOT EXISTS supplier_imports (
          id TEXT PRIMARY KEY, company TEXT NOT NULL, vendor TEXT NOT NULL, source TEXT NOT NULL,
          created_by INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          received INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0)`);
      })().catch((e) => {
        schemas.delete(db);
        throw e;
      }),
    );
  return schemas.get(db);
}
const vendorOf = (id) => ALL.find((x) => x.id === id);
const today = () => new Date().toISOString().slice(0, 10);
const searchText = (a) => normalize([a.reference, a.designation, a.ean, a.numero_e].filter(Boolean).join(" "));

// A link is kept only on the supplier's own site (HTTPS, no credentials).
function siteURL(value, vendor, image = false) {
  if (!value) return "";
  try {
    const u = new URL(String(value).trim());
    const hosts = [...(vendor?.domains || []), ...(image ? vendor?.imageDomains || [] : [])];
    if (u.protocol === "https:" && !u.username && !u.password && !u.port && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))) {
      // Images are only shown from hosts the page allows.
      if (image && !(vendor?.imageDomains || []).some((h) => u.hostname === h) && !u.hostname.endsWith("elektro-material.ch")) return "";
      return u.href.length <= 2048 ? u.href : "";
    }
  } catch {}
  return "";
}
function unitOf(value) {
  const k = String(value || "").toLowerCase().replace(/[^a-z]/g, "");
  if (["m", "mtr", "meter", "metre", "metres", "lm", "laufmeter", "lfm", "rm", "mt"].includes(k)) return "m";
  if (["kg", "kgm", "kilo", "kilogramm", "kilogramme"].includes(k)) return "kg";
  if (["l", "ltr", "liter", "litre", "lt"].includes(k)) return "l";
  return "pcs";
}
const gtin = (s) => {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(s)) return "";
  const d = s.split("").map(Number),
    check = d.pop();
  return (10 - (d.reverse().reduce((t, n, k) => t + n * (k % 2 ? 1 : 3), 0) % 10)) % 10 === check ? s.padStart(14, "0") : "";
};
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && Number.isFinite(Date.parse(v)) ? String(v) : "");
// One line of a supplier file, already read in the browser: kept, corrected or set aside.
function normalizeArticle(raw, vendor, day = today()) {
  const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const reference = text(raw?.reference, 100);
  if (!reference) return { skip: "référence manquante" };
  const designation = text(raw?.designation, 500) || reference;
  const price = Number(raw?.prix_chf_ht);
  if (!(price > 0 && price <= 1e8)) return { skip: "prix manquant ou invalide" };
  const unite = unitOf(raw?.unite);
  let per = Number(raw?.prix_pour);
  if (!(per > 0 && per <= 1e6)) per = 1;
  if (unite === "pcs") per = Math.max(1, Math.round(per));
  let pack = Number(raw?.conditionnement);
  if (!(pack > 0 && pack <= 1e6)) pack = null;
  else if (unite === "pcs") pack = Math.max(1, Math.round(pack));
  const enr = String(raw?.numero_e ?? "").replace(/[ .-]/g, "");
  const datePrix = isoDay(raw?.date_prix) && raw.date_prix <= day ? raw.date_prix : day;
  const until = isoDay(raw?.valable_jusquau) && raw.valable_jusquau >= datePrix ? raw.valable_jusquau : "";
  const article = {
    reference,
    designation,
    ean: gtin(String(raw?.ean ?? "").replace(/\D/g, "")),
    numero_e: /^\d{9}$/.test(enr) ? enr : "",
    unite,
    prix_chf_ht: Math.round(price * 10000) / 10000,
    prix_pour: per,
    conditionnement: pack,
    type_prix: raw?.type_prix === "public" ? "public" : "net",
    date_prix: datePrix,
    valable_jusquau: until,
    image_url: siteURL(raw?.image_url, vendor, true),
    produit_url: siteURL(raw?.produit_url, vendor),
    notes_prix: text(raw?.notes_prix, 1000),
  };
  return { article };
}
const asArticle = (r) => ({
  company: r.company,
  reference: r.reference,
  designation: r.designation,
  ean: r.ean,
  numero_e: r.numero_e,
  unite: r.unite,
  prix_chf_ht: Number(r.prix_chf_ht),
  prix_pour: Number(r.prix_pour),
  conditionnement: r.conditionnement == null ? null : Number(r.conditionnement),
  type_prix: r.type_prix,
  date_prix: r.date_prix,
  valable_jusquau: r.valable_jusquau,
  image_url: r.image_url,
  produit_url: r.produit_url,
  notes_prix: r.notes_prix,
});

// Rows written in one statement (one JSON parameter, any number of articles).
async function insert(client, company, vendor, importId, articles, start = 0) {
  if (!articles.length) return;
  const rows = articles.map((a, i) => ({ ...a, position: start + i, search: searchText(a) }));
  await client.query(
    `INSERT INTO supplier_articles(company,import_id,${COLUMNS},search)
     SELECT $1,$3,$2,x.reference,x.position,x.designation,x.ean,x.numero_e,x.unite,x.prix_chf_ht,x.prix_pour,x.conditionnement,x.type_prix,x.date_prix,x.valable_jusquau,x.image_url,x.produit_url,x.notes_prix,x.search
     FROM jsonb_to_recordset($4::jsonb) AS x(reference text, position int, designation text, ean text, numero_e text, unite text,
       prix_chf_ht float8, prix_pour float8, conditionnement float8, type_prix text, date_prix text, valable_jusquau text,
       image_url text, produit_url text, notes_prix text, search text)
     ON CONFLICT (company,vendor,import_id,reference) DO UPDATE SET position=EXCLUDED.position, designation=EXCLUDED.designation,
       ean=EXCLUDED.ean, numero_e=EXCLUDED.numero_e, unite=EXCLUDED.unite, prix_chf_ht=EXCLUDED.prix_chf_ht, prix_pour=EXCLUDED.prix_pour,
       conditionnement=EXCLUDED.conditionnement, type_prix=EXCLUDED.type_prix, date_prix=EXCLUDED.date_prix,
       valable_jusquau=EXCLUDED.valable_jusquau, image_url=EXCLUDED.image_url, produit_url=EXCLUDED.produit_url,
       notes_prix=EXCLUDED.notes_prix, search=EXCLUDED.search`,
    [company, vendor, importId, JSON.stringify(rows)],
  );
}
async function summary(client, company, vendor, source, userId) {
  const count = (await client.query("SELECT COUNT(*)::int AS n FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=''", [company, vendor])).rows[0].n;
  await client.query(
    `INSERT INTO supplier_catalogs(company,vendor,articles,source,imported_by,article_count) VALUES($1,$2,'[]'::jsonb,$3,$4,$5)
     ON CONFLICT(company,vendor) DO UPDATE SET articles='[]'::jsonb, source=EXCLUDED.source, imported_by=EXCLUDED.imported_by, imported_at=NOW(), article_count=EXCLUDED.article_count`,
    [company, vendor, source, userId, count],
  );
  return count;
}
async function transaction(db, work) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const out = await work(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Catalogues saved before (one JSON list per supplier) become rows, once.
async function migrateLegacy(db) {
  await ensureSchema(db);
  const legacy = (
    await db.query("SELECT company,vendor,articles,source,imported_by FROM supplier_catalogs WHERE jsonb_typeof(articles)='array' AND jsonb_array_length(articles) > 0")
  ).rows;
  for (const row of legacy)
    await transaction(db, async (client) => {
      await client.query("DELETE FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=''", [row.company, row.vendor]);
      const seen = new Map();
      const day = today();
      for (const a of row.articles)
        if (a?.reference && Number(a.prix_chf_ht) > 0)
          seen.set(String(a.reference), {
            reference: String(a.reference),
            designation: String(a.designation || a.reference),
            ean: a.ean || "",
            numero_e: a.numero_e || "",
            unite: a.unite || "pcs",
            prix_chf_ht: Number(a.prix_chf_ht),
            prix_pour: Number(a.prix_pour) > 0 ? Number(a.prix_pour) : 1,
            conditionnement: a.conditionnement ?? null,
            type_prix: a.type_prix === "public" ? "public" : "net",
            date_prix: a.date_prix || day,
            valable_jusquau: a.valable_jusquau || "",
            image_url: a.image_url || "",
            produit_url: a.produit_url || "",
            notes_prix: a.notes_prix || "",
          });
      const list = [...seen.values()];
      for (let i = 0; i < list.length; i += 2000) await insert(client, row.company, row.vendor, "", list.slice(i, i + 2000), i);
      await summary(client, row.company, row.vendor, row.source, row.imported_by);
    });
}
// The whole catalogue of a supplier at once (the CSV model of « Importer »).
async function replaceCatalog(client, company, vendor, articles, source, userId) {
  await client.query("DELETE FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=''", [company, vendor]);
  for (let i = 0; i < articles.length; i += 2000) await insert(client, company, vendor, "", articles.slice(i, i + 2000), i);
  return summary(client, company, vendor, source, userId);
}

// ---- Import in parts: start, rows (up to 5 000 a time), finish (or cancel) ----
async function startImport(db, { company, vendor, source, userId }) {
  await migrateLegacy(db);
  if (!VENDORS.some((x) => x.id === vendor)) D.fail("Fournisseur inconnu.");
  source = String(source || "").trim();
  if (!source || source.length > 200) D.fail("Source du tarif requise (200 caractères maximum).");
  // Imports left unfinished for a day are removed.
  const old = (await db.query("SELECT id FROM supplier_imports WHERE created_at < NOW() - INTERVAL '1 day'")).rows.map((x) => x.id);
  if (old.length) {
    await db.query("DELETE FROM supplier_articles WHERE import_id = ANY($1::text[])", [old]);
    await db.query("DELETE FROM supplier_imports WHERE id = ANY($1::text[])", [old]);
  }
  const id = randomUUID();
  await db.query("INSERT INTO supplier_imports(id,company,vendor,source,created_by) VALUES($1,$2,$3,$4,$5)", [id, company, vendor, source, userId]);
  return { importId: id };
}
async function openImport(db, company, importId) {
  const row = (await db.query("SELECT * FROM supplier_imports WHERE id=$1 AND company=$2", [String(importId || ""), company])).rows[0];
  if (!row) D.fail("Import introuvable ou expiré : recommencez.", 404);
  return row;
}
async function addRows(db, { company, importId, rows }) {
  const imp = await openImport(db, company, importId);
  if (!Array.isArray(rows) || !rows.length || rows.length > 5000) D.fail("Envoyez entre 1 et 5 000 articles à la fois.");
  const vendor = vendorOf(imp.vendor);
  const day = today();
  const kept = new Map(),
    reasons = {};
  let skipped = 0;
  const examples = [];
  for (const raw of rows) {
    const out = normalizeArticle(raw, vendor, day);
    if (out.skip) {
      skipped++;
      reasons[out.skip] = (reasons[out.skip] || 0) + 1;
      if (examples.length < 5) examples.push({ line: Number(raw?.line) || null, reference: String(raw?.reference || "").slice(0, 40), reason: out.skip });
      continue;
    }
    kept.set(out.article.reference, out.article);
  }
  const duplicates = rows.length - skipped - kept.size;
  await insert(db, company, imp.vendor, imp.id, [...kept.values()], imp.received);
  await db.query("UPDATE supplier_imports SET received=received+$2, skipped=skipped+$3 WHERE id=$1", [imp.id, kept.size, skipped]);
  return { accepted: kept.size, skipped, duplicates, reasons, examples };
}
async function finishImport(db, { company, importId, user }) {
  const imp = await openImport(db, company, importId);
  return transaction(db, async (client) => {
    const staged = (await client.query("SELECT COUNT(*)::int AS n FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=$3", [company, imp.vendor, imp.id])).rows[0].n;
    if (!staged) D.fail("Aucun article valide dans ce fichier : rien n’a été remplacé.");
    // Price changes against the catalogue in use (price per unit, so « pour 100 » compares).
    const before = (await client.query("SELECT COUNT(*)::int AS n FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=''", [company, imp.vendor])).rows[0].n;
    let changes = null;
    if (before) {
      await client.query(
        `INSERT INTO supplier_price_changes(company,vendor,import_id,reference,designation,unite,old_price,new_price)
         SELECT n.company, n.vendor, $3, n.reference, n.designation, n.unite, o.prix_chf_ht / o.prix_pour, n.prix_chf_ht / n.prix_pour
         FROM supplier_articles n JOIN supplier_articles o ON o.company=n.company AND o.vendor=n.vendor AND o.reference=n.reference AND o.import_id=''
         WHERE n.company=$1 AND n.vendor=$2 AND n.import_id=$3 AND ABS(o.prix_chf_ht / o.prix_pour - n.prix_chf_ht / n.prix_pour) >= 0.00005`,
        [company, imp.vendor, imp.id],
      );
      const c = (
        await client.query(
          `SELECT COUNT(*) FILTER (WHERE new_price > old_price)::int AS up, COUNT(*) FILTER (WHERE new_price < old_price)::int AS down
           FROM supplier_price_changes WHERE company=$1 AND vendor=$2 AND import_id=$3`,
          [company, imp.vendor, imp.id],
        )
      ).rows[0];
      const added = (
        await client.query(
          "SELECT COUNT(*)::int AS n FROM supplier_articles n WHERE n.company=$1 AND n.vendor=$2 AND n.import_id=$3 AND NOT EXISTS (SELECT 1 FROM supplier_articles o WHERE o.company=n.company AND o.vendor=n.vendor AND o.reference=n.reference AND o.import_id='')",
          [company, imp.vendor, imp.id],
        )
      ).rows[0].n;
      changes = { importId: imp.id, at: new Date().toISOString(), up: c.up, down: c.down, added, removed: before - (staged - added) };
      await client.query("DELETE FROM supplier_price_changes WHERE changed_at < NOW() - INTERVAL '400 days'");
    }
    await client.query("DELETE FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id=''", [company, imp.vendor]);
    await client.query("UPDATE supplier_articles SET import_id='' WHERE company=$1 AND vendor=$2 AND import_id=$3", [company, imp.vendor, imp.id]);
    const count = await summary(client, company, imp.vendor, imp.source, user.id);
    await client.query("UPDATE supplier_catalogs SET last_changes=$3 WHERE company=$1 AND vendor=$2", [company, imp.vendor, changes ? JSON.stringify(changes) : null]);
    await client.query("DELETE FROM supplier_imports WHERE id=$1", [imp.id]);
    await client.query("INSERT INTO audit_logs(user_email,action,metadata) VALUES($1,$2,$3)", [
      user.email,
      "supplier.catalog.import",
      JSON.stringify({ company, vendor: imp.vendor, count, skipped: imp.skipped, source: imp.source }),
    ]);
    return { count, skipped: imp.skipped, changes };
  });
}
// The articles whose price changed at the last import, biggest changes first.
async function priceChanges(db, company, vendor) {
  await ensureSchema(db);
  const row = (await db.query("SELECT last_changes FROM supplier_catalogs WHERE company=$1 AND vendor=$2", [company, vendor])).rows[0];
  const last = row?.last_changes;
  if (!last?.importId) return { changes: null, rows: [] };
  const rows = (
    await db.query(
      `SELECT reference,designation,unite,old_price,new_price FROM supplier_price_changes WHERE company=$1 AND vendor=$2 AND import_id=$3
       ORDER BY ABS(new_price - old_price) / NULLIF(old_price, 0) DESC NULLS LAST LIMIT 300`,
      [company, vendor, last.importId],
    )
  ).rows.map((r) => ({ ...r, old_price: Number(r.old_price), new_price: Number(r.new_price) }));
  return { changes: last, rows };
}
async function cancelImport(db, { company, importId }) {
  const imp = await openImport(db, company, importId);
  await db.query("DELETE FROM supplier_articles WHERE import_id=$1", [imp.id]);
  await db.query("DELETE FROM supplier_imports WHERE id=$1", [imp.id]);
  return { ok: true };
}

// ---- Prices noted in a store (shelf price with VAT, kept excluding VAT like the others) ----
async function notePrice(db, { company, store, body, userId }) {
  await migrateLegacy(db);
  const vendor = STORES.find((x) => x.id === store);
  if (!vendor) D.fail("Magasin inconnu.");
  const ttc = Number(body?.priceTtc);
  if (!(ttc > 0 && ttc <= 1e6)) D.fail("Prix affiché requis.");
  const raw = {
    reference: String(body?.reference || "").trim() || "NOTE-" + randomUUID().slice(0, 8).toUpperCase(),
    designation: body?.designation,
    ean: body?.ean,
    unite: body?.unite,
    prix_chf_ht: Math.round((ttc / 1.081) * 10000) / 10000,
    prix_pour: 1,
    conditionnement: 1, // bought one at a time in a store
    type_prix: "public",
    produit_url: body?.url,
  };
  if (!String(body?.designation || "").trim()) D.fail("Désignation requise.");
  if (body?.url && !siteURL(body.url, vendor)) D.fail(`Le lien doit être une page ${vendor.domains[0]}.`);
  const out = normalizeArticle(raw, vendor);
  if (out.skip) D.fail("Prix invalide : " + out.skip + ".");
  return transaction(db, async (client) => {
    await insert(client, company, vendor.id, "", [out.article], Date.now() % 2e9);
    await client.query("UPDATE supplier_articles SET noted_by=$4, noted_at=NOW() WHERE company=$1 AND vendor=$2 AND import_id='' AND reference=$3", [company, vendor.id, out.article.reference, userId]);
    await summary(client, company, vendor.id, "Prix notés en magasin", userId);
    return out.article;
  });
}
async function removeNoted(db, { company, store, reference, userId }) {
  await ensureSchema(db);
  if (!STORES.some((x) => x.id === store)) D.fail("Magasin inconnu.");
  const out = await db.query("DELETE FROM supplier_articles WHERE company=$1 AND vendor=$2 AND import_id='' AND reference=$3", [company, store, String(reference || "")]);
  if (!out.rowCount) D.fail("Prix introuvable.", 404);
  await summary(db, company, store, "Prix notés en magasin", userId);
  return { ok: true };
}

// ---- Reading ----
const ROW = `company,vendor,${COLUMNS.split(",").filter((c) => c !== "vendor").join(",")}`;
const list = (company) => (Array.isArray(company) ? company : [company]);
async function catalogs(db, company) {
  await migrateLegacy(db);
  return (await db.query("SELECT company,vendor,source,imported_at,COALESCE(article_count,0) AS count,last_changes FROM supplier_catalogs WHERE company = ANY($1::text[]) ORDER BY vendor, company", [list(company)])).rows.map((x) => ({
    company: x.company,
    vendor: x.vendor,
    lastChanges: x.last_changes || null,
    count: Number(x.count),
    source: x.source,
    importedAt: x.imported_at,
  }));
}
// sources: catalogues by « company|vendor ».
const withSource = (rows, sources) =>
  rows.map((r) => {
    const s = sources.get(r.company + "|" + r.vendor);
    return { vendor: r.vendor, source: s?.source || "", imported_at: s?.importedAt || null, article: asArticle(r) };
  });
const terms = (text) =>
  normalize(text)
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .slice(0, 8);
// Articles that may answer a search: all the words (of the request or of its reformulations),
// else words that start the same way (typos, plurals). The ranking is done afterwards.
async function candidates(db, company, { q, alternatives = [], vendor = "" }) {
  const base = ["company = ANY($1::text[])", "import_id=''"],
    params = [list(company)];
  if (vendor) {
    params.push(vendor);
    base.push(`vendor=$${params.length}`);
  }
  const found = new Map();
  const run = async (extra, values, limit) => {
    const rows = (await db.query(`SELECT ${ROW} FROM supplier_articles WHERE ${[...base, extra].join(" AND ")} LIMIT ${limit}`, [...params, ...values])).rows;
    for (const r of rows) found.set(r.company + "|" + r.vendor + "|" + r.reference, r);
  };
  const exact = String(q || "").trim();
  if (exact) {
    const n = params.length + 1;
    await run(`(reference=$${n} OR ean=$${n + 1} OR numero_e=$${n + 2})`, [exact, exact.replace(/\D/g, "").padStart(14, "0"), exact.replace(/[ .-]/g, "")], 50);
  }
  for (const text of [q, ...alternatives]) {
    const words = terms(text);
    if (words.length) await run(`search LIKE ALL($${params.length + 1}::text[])`, [words.map((w) => `%${w}%`)], 800);
  }
  if (found.size < 40) {
    const stems = [...new Set([q, ...alternatives].flatMap(terms).map((w) => (/\d/.test(w) || w.length <= 4 ? w : w.slice(0, 4))).filter((w) => w.length >= 3 || /\d/.test(w)))];
    if (stems.length) await run(`search LIKE ANY($${params.length + 1}::text[])`, [stems.map((w) => `%${w}%`)], 1500);
  }
  return [...found.values()];
}
// The same article at the other suppliers (same GTIN or Swiss E number).
async function siblings(db, company, rows) {
  const eans = [...new Set(rows.map((r) => r.ean).filter(Boolean))],
    enrs = [...new Set(rows.map((r) => r.numero_e).filter(Boolean))];
  if (!eans.length && !enrs.length) return [];
  return (
    await db.query(`SELECT ${ROW} FROM supplier_articles WHERE company = ANY($1::text[]) AND import_id='' AND (ean = ANY($2::text[]) OR numero_e = ANY($3::text[])) LIMIT 2000`, [list(company), eans, enrs])
  ).rows;
}
async function page(db, company, { vendor = "", offset = 0, size = 200 }) {
  const params = [list(company)];
  let where = "company = ANY($1::text[]) AND import_id=''";
  if (vendor) {
    params.push(vendor);
    where += " AND vendor=$2";
  }
  const total = (await db.query(`SELECT COUNT(*)::int AS n FROM supplier_articles WHERE ${where}`, params)).rows[0].n;
  const rows = (await db.query(`SELECT ${ROW} FROM supplier_articles WHERE ${where} ORDER BY vendor, company, position, reference LIMIT ${size} OFFSET ${Number(offset) || 0}`, params)).rows;
  return { total, rows };
}
// For the assistant's quotes: purchase prices of articles whose text contains these words.
async function hintRows(db, company, words, limit = 2000) {
  await migrateLegacy(db);
  const terms = words.map((w) => normalize(w)).filter((w) => w.length >= 3).slice(0, 12);
  if (!terms.length) return [];
  return (
    await db.query(`SELECT vendor,reference,designation,unite,prix_chf_ht,prix_pour FROM supplier_articles WHERE company = ANY($1::text[]) AND import_id='' AND search LIKE ANY($2::text[]) LIMIT ${Number(limit)}`, [
      list(company),
      terms.map((w) => `%${w}%`),
    ])
  ).rows;
}

module.exports = {
  ensureSchema,
  migrateLegacy,
  normalizeArticle,
  unitOf,
  siteURL,
  replaceCatalog,
  startImport,
  addRows,
  finishImport,
  cancelImport,
  priceChanges,
  notePrice,
  removeNoted,
  catalogs,
  candidates,
  siblings,
  page,
  withSource,
  hintRows,
  asArticle,
};
