"use strict";
const express = require("express");
const D = require("./domain");
const { auth } = require("./auth-middleware");
const { loadState, persistedState, syncEntityMirror } = require("./db");
const {
  VENDORS,
  HEADERS,
  OPTIONAL_HEADERS,
  validateRows,
  compare,
} = require("./supplier-catalog");
const { rankRows, interpret, score } = require("./supplier-search");
const S = require("./supplier-db");
const { STORES } = require("./supplier-catalog");
const ensureSchema = S.ensureSchema;
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res)).catch(next);
function routes(db) {
  const r = express.Router();
  r.use(auth(db));
  r.use((req, res, next) => {
    if (!D.privileged(req.user, [...D.OPS, "accounting"]))
      return next(new D.AppError("Accès fournisseurs requis.", 403));
    res.set("Cache-Control", "no-store");
    ensureSchema(db).then(() => next(), next);
  });
  async function company(req) {
    const id = String(req.body?.company || req.query.company || "");
    const state = await loadState(db);
    if (
      !id ||
      id === "group" ||
      !D.inCompany(req.user, id) ||
      !state.data.companies.some((x) => x.id === id)
    )
      D.fail("Sélectionnez une entreprise autorisée.", 403);
    return id;
  }
  // For reading: one company, or « all » = every company of this account.
  async function companies(req) {
    const id = String(req.query.company || "");
    if (id !== "all") return { list: [await company(req)], data: (await loadState(db)).data };
    const { data } = await loadState(db);
    const list = data.companies.filter((x) => x.id !== "group" && D.inCompany(req.user, x.id)).map((x) => x.id);
    if (!list.length) D.fail("Aucune entreprise autorisée.", 403);
    return { list, data };
  }
  const editor = (req) => {
    if (!D.privileged(req.user, D.OPS))
      D.fail("Modification fournisseurs non autorisée.", 403);
  };
  function input(req) {
    editor(req);
    if (!VENDORS.some((x) => x.id === req.body?.vendor))
      D.fail("Fournisseur inconnu.");
    const source = String(req.body.source || "").trim();
    if (!source || source.length > 200)
      D.fail("Source du tarif requise (200 caractères maximum).");
    return {
      vendor: req.body.vendor,
      source,
      articles: validateRows(req.body.csv),
    };
  }
  r.get("/directory", (req, res) =>
    res.json({ vendors: VENDORS, stores: STORES, headers: [...HEADERS, ...OPTIONAL_HEADERS] }),
  );
  r.get(
    "/catalog",
    wrap(async (req, res) => {
      const { list: c, data } = await companies(req),
        quantity = Number(req.query.quantity || 1);
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e7)
        D.fail("Quantité invalide.");
      const q = String(req.query.q || "")
        .trim()
        .toLowerCase();
      if (q.length > 200) D.fail("Recherche trop longue.");
      const vendor = String(req.query.vendor || "");
      if (vendor && ![...VENDORS, ...STORES].some((x) => x.id === vendor))
        D.fail("Fournisseur inconnu.");
      const offset = Number(req.query.offset || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) D.fail("Page invalide.");
      const catalogs = await S.catalogs(db, c);
      const sources = new Map(catalogs.map((x) => [x.company + "|" + x.vendor, x]));
      let search = { mode: "local", alternatives: [] },
        groups,
        total;
      if (q) {
        search = await interpret(q, `${req.user.id}:${c.join(",")}`);
        const rows = S.withSource(
          await S.candidates(db, c, { q, alternatives: search.alternatives, vendor }),
          sources,
        );
        const ranked = rankRows(rows, q, search.alternatives).slice(0, 800);
        const matching = ranked.map((x) => x.row);
        // Compare whole identities, so a supplier-specific reference still finds competing offers.
        const key = (x) => x.article.company + "|" + x.vendor + "|" + x.article.reference;
        const all = new Map(matching.map((x) => [key(x), x]));
        if (!vendor)
          for (const x of S.withSource(
            await S.siblings(db, c, matching.map((m) => m.article)),
            sources,
          ))
            if (!all.has(key(x))) all.set(key(x), x);
        groups = compare([...all.values()], quantity);
        const rankByReference = new Map(
          ranked.map((x) => [
            x.row.vendor + "|" + x.row.article.reference,
            x.score,
          ]),
        );
        const groupRank = (g) =>
          Math.max(
            0,
            ...g.offers.map(
              (o) => rankByReference.get(o.vendor + "|" + o.reference) || 0,
            ),
          );
        groups.sort((a, b) => groupRank(b) - groupRank(a));
        total = groups.length;
        groups = groups.slice(offset, offset + 200);
      } else {
        // Browsing: one page of articles at a time, in the order of the supplier's file.
        const out = await S.page(db, c, { vendor, offset });
        total = out.total;
        groups = compare(S.withSource(out.rows, sources), quantity);
      }
      // Matching articles of the company's own stock (« Matériel »), with their prices.
      const stock = q
        ? (data.inventory || [])
            .filter((x) => !x.deletedAt && c.includes(x.company))
            .map((x) => ({ x, s: score({ reference: x.sku || "", designation: x.name || "", ean: x.ean || "", numero_e: "" }, q) }))
            .filter((r) => r.s > 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, 12)
            .map(({ x }) => ({ id: x.id, company: x.company, sku: x.sku || "", name: x.name || "", stock: Number(x.stock) || 0, min: Number(x.min) || 0, unit: x.unit || "", ...(D.stockPricesVisible(req.user) ? { buy: Number(x.buy) || 0, sell: Number(x.sell) || 0 } : {}) }))
        : [];
      res.json({
        search,
        stock,
        companies: c,
        vendors: VENDORS,
        stores: STORES,
        catalogs,
        quantity,
        totalGroups: total,
        offset,
        nextOffset: offset + 200 < total ? offset + 200 : null,
        groups,
      });
    }),
  );
  r.post(
    "/preview",
    wrap(async (req, res) => {
      await company(req);
      const data = input(req);
      res.json({
        count: data.articles.length,
        unmatched: data.articles.filter((x) => !x.ean && !x.numero_e).length,
        sample: data.articles.slice(0, 5),
      });
    }),
  );
  r.post(
    "/import",
    wrap(async (req, res) => {
      const c = await company(req),
        data = input(req);
      await S.migrateLegacy(db);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await S.replaceCatalog(client, c, data.vendor, data.articles, data.source, req.user.id);
        await client.query(
          "INSERT INTO audit_logs(user_email,action,metadata) VALUES($1,$2,$3)",
          [
            req.user.email,
            "supplier.catalog.import",
            JSON.stringify({
              company: c,
              vendor: data.vendor,
              count: data.articles.length,
              source: data.source,
            }),
          ],
        );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      res.json({ ok: true, count: data.articles.length });
    }),
  );
  // A whole catalogue file, read in the browser and sent in parts.
  r.post(
    "/import/start",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json(await S.startImport(db, { company: c, vendor: String(req.body.vendor || ""), source: req.body.source, userId: req.user.id }));
    }),
  );
  r.post(
    "/import/rows",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json(await S.addRows(db, { company: c, importId: req.body.importId, rows: req.body.rows }));
    }),
  );
  r.post(
    "/import/finish",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json(await S.finishImport(db, { company: c, importId: req.body.importId, user: req.user }));
    }),
  );
  r.post(
    "/import/cancel",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json(await S.cancelImport(db, { company: c, importId: req.body.importId }));
    }),
  );
  // The articles whose price changed at the last import of a catalogue.
  r.get(
    "/price-changes",
    wrap(async (req, res) => {
      const c = await company(req);
      const vendor = String(req.query.vendor || "");
      if (!VENDORS.some((x) => x.id === vendor)) D.fail("Fournisseur inconnu.");
      res.json(await S.priceChanges(db, c, vendor));
    }),
  );
  // A price seen in a store (OBI, Hornbach, Digitec, Galaxus).
  r.post(
    "/store-price",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json({ ok: true, article: await S.notePrice(db, { company: c, store: String(req.body.store || ""), body: req.body, userId: req.user.id }) });
    }),
  );
  r.post(
    "/store-price/delete",
    wrap(async (req, res) => {
      editor(req);
      const c = await company(req);
      res.json(await S.removeNoted(db, { company: c, store: String(req.body.store || ""), reference: req.body.reference, userId: req.user.id }));
    }),
  );
  r.post(
    "/enable",
    wrap(async (req, res) => {
      if (!D.privileged(req.user, D.OPS))
        D.fail("Modification fournisseurs non autorisée.", 403);
      const c = await company(req),
        client = await db.connect();
      const vendorId = String(req.body.vendor || "");
      if (vendorId && !VENDORS.some((x) => x.id === vendorId)) {
        client.release();
        D.fail("Fournisseur inconnu.");
      }
      let added = 0;
      try {
        await client.query("BEGIN");
        let { data } = await loadState(client, { forUpdate: true });
        for (const vendor of VENDORS.filter(
          (x) => !vendorId || x.id === vendorId,
        )) {
          const norm = (s) =>
            String(s)
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .toLowerCase()
              .replace(/[^a-z0-9]/g, "");
          if (
            data.suppliers.some(
              (x) =>
                !x.deletedAt &&
                x.company === c &&
                (x.catalogVendor === vendor.id ||
                  norm(x.name).includes(
                    norm(vendor.name.replace(" Suisse", "")),
                  )),
            )
          )
            continue;
          const out = D.applyCommand(data, req.user, {
            action: "create",
            collection: "suppliers",
            payload: {
              company: c,
              name: vendor.name,
              email: "",
              contact: "",
              phone: "",
            },
          });
          data = out.data;
          Object.assign(
            data.suppliers.find((x) => x.id === out.result.id),
            { catalogVendor: vendor.id, website: vendor.url },
          );
          added++;
        }
        if (added) {
          await client.query(
            "UPDATE app_state SET data=$1,revision=revision+1,updated_at=NOW(),updated_by=$2 WHERE id=1",
            [JSON.stringify(persistedState(data)), req.user.email],
          );
          await syncEntityMirror(client, data, ["suppliers"]);
          await client.query(
            "INSERT INTO audit_logs(user_email,action,metadata) VALUES($1,$2,$3)",
            [
              req.user.email,
              "supplier.directory.enable",
              JSON.stringify({ company: c, added }),
            ],
          );
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      res.json({ ok: true, added });
    }),
  );
  return r;
}
module.exports = { routes, ensureSchema };
