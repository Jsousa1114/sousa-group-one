"use strict";
// « Relevés »: the team visits a client and notes, room by room, what is to be done (elements,
// quantities, measures, photos, remarks, the time it will take). From a finished survey the
// office prepares the quote in one click: the lines come from the survey, with the prices used
// last time for the same elements; the person checks the draft and sends it as usual.
const express = require("express");
const { randomUUID } = require("node:crypto");
const D = require("./domain");
const { auth } = require("./auth-middleware");
const { loadState, persistedState, syncEntityMirror } = require("./db");
const storage = require("./storage");

const MAX_ZONES = 40,
  MAX_ITEMS = 60,
  MAX_PHOTOS_ZONE = 20,
  MAX_PHOTOS = 200;
const STATUSES = ["En cours", "Terminé", "Devis créé"];
const schemas = new WeakMap();
function ensureSchema(db) {
  if (!schemas.has(db))
    schemas.set(
      db,
      (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS site_surveys (
          id SERIAL PRIMARY KEY, company TEXT NOT NULL, client_id TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '', site TEXT NOT NULL DEFAULT '', survey_date TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'En cours', survey JSONB NOT NULL DEFAULT '{}', quote_id TEXT NOT NULL DEFAULT '',
          created_by INTEGER, created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), done_at TIMESTAMPTZ
        )`);
        await db.query(`CREATE TABLE IF NOT EXISTS site_survey_photos (
          id TEXT PRIMARY KEY, survey_id INTEGER NOT NULL, zone_id TEXT NOT NULL,
          created_by INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
        await db.query("CREATE INDEX IF NOT EXISTS site_survey_photos_survey ON site_survey_photos(survey_id)");
      })().catch((e) => {
        schemas.delete(db);
        throw e;
      }),
    );
  return schemas.get(db);
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const str = (v, max) => String(v ?? "").replace(/\s+$/g, "").trim().slice(0, max);
const live = (list) => (list || []).filter((x) => !x.deletedAt);
// For comparing descriptions: no accents, no capitals, one kind of apostrophe, single spaces.
const norm = (v) =>
  String(v || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’`´]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.:;,]+$/, "")
    .trim();
const swissDate = (v) => (v ? String(v).slice(0, 10).split("-").reverse().join(".") : "");
const round = (n, k = 100) => Math.round(n * k) / k;
function amount(v, min, max, fallback) {
  if (v === "" || v == null) return fallback;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// What the browser sends, kept within bounds. The photos are not part of it: they are stored
// one by one and found by their zone.
function cleanSurvey(input = {}) {
  const zones = (Array.isArray(input.zones) ? input.zones : []).slice(0, MAX_ZONES).map((z, i) => ({
    id: /^[A-Za-z0-9_-]{1,40}$/.test(String(z?.id || "")) ? String(z.id) : `z${Date.now().toString(36)}${i}`,
    name: str(z?.name, 80),
    notes: str(z?.notes, 3000),
    items: (Array.isArray(z?.items) ? z.items : [])
      .slice(0, MAX_ITEMS)
      .map((it) => ({
        description: str(it?.description, 300),
        quantity: amount(it?.quantity, 0, 100000, 1),
        unit: str(it?.unit, 20),
        note: str(it?.note, 300),
      }))
      .filter((it) => it.description || it.note),
  }));
  const p = input.prospect || {};
  return {
    zones,
    notes: str(input.notes, 5000),
    hours: amount(input.hours, 0, 10000, 0),
    people: Math.round(amount(input.people, 1, 50, 1)),
    prospect: {
      name: str(p.name, 120),
      phone: str(p.phone, 40),
      email: str(p.email, 200),
      street: str(p.street, 200),
      zip: str(p.zip, 12),
      city: str(p.city, 100),
    },
  };
}
const clientAddress = (c) => [[c?.street, c?.buildingNumber].filter(Boolean).join(" "), [c?.zip, c?.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

// The prices used last time by the company for each element (its latest quotes and invoices).
function priceBook(data, company) {
  const book = new Map();
  const docs = [...live(data.quotes), ...live(data.invoices)]
    .filter((x) => x.company === company)
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const rates = new Map();
  let labour = null;
  for (const doc of docs)
    for (const l of doc.lines || []) {
      if (!(Number(l.unitPrice) > 0)) continue;
      const entry = { unitPrice: Number(l.unitPrice), vatRate: Number(l.vatRate) || 0, unit: l.unit || "" };
      book.set(norm(l.description), entry);
      rates.set(entry.vatRate, (rates.get(entry.vatRate) || 0) + 1);
      if (/^main[ -]?d'?\s?(oe|œ)uvre/.test(norm(l.description).replace("œ", "oe"))) labour = entry;
    }
  const co = live(data.companies).find((c) => c.id === company);
  const vat = rates.size ? [...rates.entries()].sort((a, b) => b[1] - a[1])[0][0] : co?.billing?.vatNumber ? 8.1 : 0;
  return { book, labour, vat };
}
// The lines of the quote: each element of each room, then the estimated work time.
function quoteLines(survey, prices) {
  const lines = [];
  const named = survey.zones.filter((z) => z.items.some((it) => it.description));
  for (const z of named)
    for (const it of z.items) {
      if (!it.description) continue;
      const known = prices.book.get(norm(it.description));
      lines.push({
        description: it.description,
        details: [z.name, it.note].filter(Boolean).join(" — ").slice(0, 5000),
        quantity: it.quantity > 0 ? it.quantity : 1,
        unit: it.unit || known?.unit || "pce",
        unitPrice: known?.unitPrice ?? 0,
        vatRate: known?.vatRate ?? prices.vat,
        discount: 0,
      });
    }
  if (survey.hours > 0)
    lines.push({
      description: "Main-d’œuvre",
      details: survey.people > 1 ? `Environ ${round(survey.hours)} h à ${survey.people} personnes` : "",
      quantity: round(survey.hours * survey.people),
      unit: "h",
      unitPrice: prices.labour?.unitPrice ?? 0,
      vatRate: prices.labour?.vatRate ?? prices.vat,
      discount: 0,
    });
  return lines;
}

function routes(db) {
  const r = express.Router();
  r.use(auth(db));
  r.use((req, res, next) => {
    if (!D.privileged(req.user, [...D.OPS, ...D.FIN, "employee"])) return next(new D.AppError("Accès refusé.", 403));
    res.set("Cache-Control", "no-store");
    ensureSchema(db).then(() => next(), next);
  });
  async function context(req) {
    const { data } = await loadState(db);
    const user = D.effectiveUser(data, req.user);
    const companies = live(data.companies).filter((c) => c.id !== "group" && D.inCompany(user, c.id));
    return { data, user, companies, ids: companies.map((c) => c.id) };
  }
  const companyOf = (ctx, id) => {
    const c = ctx.companies.find((x) => x.id === String(id || ""));
    if (!c) D.fail("Choisissez l’entreprise.", 403);
    return c;
  };
  async function own(ctx, id) {
    const x = (await db.query("SELECT * FROM site_surveys WHERE id=$1", [Number(id) || 0])).rows[0];
    if (!x || !ctx.ids.includes(x.company)) D.fail("Relevé introuvable.", 404);
    return x;
  }
  const clientOf = (ctx, id) => live(ctx.data.clients).find((c) => D.same(c.id, id));
  async function photosOf(ids) {
    const rows = ids.length ? (await db.query("SELECT id,survey_id,zone_id FROM site_survey_photos WHERE survey_id = ANY($1::int[]) ORDER BY created_at, id", [ids])).rows : [];
    return rows;
  }
  function full(x, ctx, photos) {
    const s = x.survey || {};
    const client = clientOf(ctx, x.client_id);
    return {
      id: x.id,
      company: x.company,
      clientId: x.client_id,
      clientName: client?.name || "",
      title: x.title,
      site: x.site,
      date: x.survey_date,
      status: x.status,
      quoteId: x.quote_id,
      createdBy: x.created_by,
      createdByName: x.created_by_name,
      updatedAt: x.updated_at,
      doneAt: x.done_at,
      notes: s.notes || "",
      hours: s.hours || 0,
      people: s.people || 1,
      prospect: s.prospect || {},
      zones: (s.zones || []).map((z) => ({ ...z, photos: photos.filter((p) => p.zone_id === z.id).map((p) => p.id) })),
    };
  }

  // What the form needs: the companies, their clients (to choose one) and the elements already
  // written in their quotes (suggestions only, without prices).
  r.get(
    "/config",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const clients = live(ctx.data.clients)
        .filter((c) => ctx.ids.includes(c.company))
        .map((c) => ({ id: c.id, name: c.name, company: c.company, address: clientAddress(c), phone: c.phone || "", status: c.status || "" }))
        .sort((a, b) => a.name.localeCompare(b.name, "fr"));
      const seen = new Map();
      for (const doc of [...live(ctx.data.quotes), ...live(ctx.data.invoices)].filter((x) => ctx.ids.includes(x.company)))
        for (const l of doc.lines || []) {
          const d = String(l.description || "").trim();
          if (d && d.length <= 120 && !seen.has(norm(d))) seen.set(norm(d), d);
        }
      res.json({
        companies: ctx.companies.map((c) => ({ id: c.id, name: c.name })),
        clients,
        suggestions: [...seen.values()].slice(-400),
        canQuote: D.privileged(ctx.user, D.FIN),
        canDelete: D.privileged(ctx.user, D.OPS),
        me: req.user.id,
      });
    }),
  );
  r.get(
    "/",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const rows = ctx.ids.length ? (await db.query("SELECT * FROM site_surveys WHERE company = ANY($1::text[]) ORDER BY created_at, id LIMIT 1000", [ctx.ids])).rows : [];
      const photos = await photosOf(rows.map((x) => x.id));
      res.json({
        surveys: rows.map((x) => {
          const s = x.survey || {};
          const client = clientOf(ctx, x.client_id);
          return {
            id: x.id,
            company: x.company,
            companyName: ctx.companies.find((c) => c.id === x.company)?.name || "",
            clientName: client?.name || s.prospect?.name || "",
            prospect: !client && !!s.prospect?.name,
            title: x.title,
            site: x.site,
            date: x.survey_date,
            status: x.status,
            quoteId: x.quote_id,
            createdByName: x.created_by_name,
            zones: (s.zones || []).length,
            items: (s.zones || []).reduce((n, z) => n + (z.items || []).length, 0),
            photos: photos.filter((p) => p.survey_id === x.id).length,
            updatedAt: x.updated_at,
          };
        }),
      });
    }),
  );
  r.get(
    "/photo/:pid",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const p = (await db.query("SELECT * FROM site_survey_photos WHERE id=$1", [String(req.params.pid)])).rows[0];
      if (!p) D.fail("Photo introuvable.", 404);
      await own(ctx, p.survey_id);
      const file = await storage.loadFile(db, p.id);
      if (!file) D.fail("Photo introuvable.", 404);
      res.set("Cache-Control", "private, max-age=86400");
      res.type(file.mime && file.mime !== "application/octet-stream" ? file.mime : "image/jpeg").send(file.content);
    }),
  );
  r.get(
    "/:id",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const x = await own(ctx, req.params.id);
      res.json({ survey: full(x, ctx, await photosOf([x.id])) });
    }),
  );
  // Saved as it is typed (the form saves by itself): a new survey, or the changes to one.
  r.post(
    "/save",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const b = req.body || {};
      const survey = cleanSurvey(b.survey || {});
      const clientId = String(b.clientId || "");
      const title = str(b.title, 160),
        site = str(b.site, 300),
        date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? String(b.date) : new Date().toISOString().slice(0, 10);
      const c = companyOf(ctx, b.company);
      if (clientId) {
        const client = clientOf(ctx, clientId);
        if (!client || client.company !== c.id) D.fail("Ce client n’appartient pas à cette entreprise.");
      }
      if (b.id) {
        const x = await own(ctx, b.id);
        if (x.company !== c.id && x.quote_id) D.fail("Le devis est déjà créé : l’entreprise ne peut plus changer.");
        await db.query("UPDATE site_surveys SET company=$2,client_id=$3,title=$4,site=$5,survey_date=$6,survey=$7,updated_at=NOW() WHERE id=$1", [x.id, c.id, clientId, title, site, date, JSON.stringify(survey)]);
        // The photos of a room that was removed go with it.
        const keep = new Set(survey.zones.map((z) => z.id));
        for (const p of (await photosOf([x.id])).filter((p) => !keep.has(p.zone_id))) {
          await storage.removeFile(db, p.id).catch(() => {});
          await db.query("DELETE FROM site_survey_photos WHERE id=$1", [p.id]);
        }
        const fresh = (await db.query("SELECT * FROM site_surveys WHERE id=$1", [x.id])).rows[0];
        return res.json({ ok: true, survey: full(fresh, ctx, await photosOf([x.id])) });
      }
      const created = (
        await db.query("INSERT INTO site_surveys(company,client_id,title,site,survey_date,survey,created_by,created_by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *", [
          c.id,
          clientId,
          title,
          site,
          date,
          JSON.stringify(survey),
          req.user.id,
          str(req.user.name || req.user.email, 120),
        ])
      ).rows[0];
      res.json({ ok: true, survey: full(created, ctx, []) });
    }),
  );
  // « Terminé »: the people who prepare the quotes are told it is ready.
  r.post(
    "/:id/done",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const x = await own(ctx, req.params.id);
      const s = x.survey || {};
      if (!x.client_id && !s.prospect?.name) D.fail("Indiquez le client (ou son nom s’il n’est pas encore client).");
      if (!(s.zones || []).some((z) => (z.items || []).length || z.notes) && !(s.hours > 0)) D.fail("Le relevé est vide : notez au moins un élément, une remarque ou le temps estimé.");
      if (x.status === "En cours") await db.query("UPDATE site_surveys SET status='Terminé',done_at=NOW(),updated_at=NOW() WHERE id=$1", [x.id]);
      const users = (await db.query("SELECT id,company,role FROM users WHERE role IN ('admin','direction','accounting') AND disabled=false AND deleted_at IS NULL AND id<>$1", [req.user.id])).rows.filter(
        (u) => u.company === "group" || u.company === x.company,
      );
      const who = clientOf(ctx, x.client_id)?.name || s.prospect?.name || "";
      await require("./messaging-routes")
        .notifyUsers(db, users.map((u) => u.id), { category: "finance", title: "Relevé terminé", body: `${x.created_by_name || "L’équipe"} a terminé le relevé${x.title ? " « " + x.title + " »" : ""}${who ? " chez " + who : ""} : il est prêt pour le devis.`, url: "/" })
        .catch(() => {});
      res.json({ ok: true, status: x.status === "En cours" ? "Terminé" : x.status });
    }),
  );
  r.post(
    "/:id/photo",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const x = await own(ctx, req.params.id);
      const zoneId = String(req.body.zoneId || "");
      if (!(x.survey?.zones || []).some((z) => z.id === zoneId)) D.fail("Pièce introuvable : enregistrez le relevé puis réessayez.");
      const img = String(req.body.image || "");
      const m = img.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+=*)$/);
      if (!m || img.length > 6_000_000) D.fail("Photo invalide ou trop lourde.");
      const bytes = Buffer.from(m[2], "base64");
      const ok = m[1] === "jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 : m[1] === "png" ? bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : bytes.toString("ascii", 0, 4) === "RIFF";
      if (!ok) D.fail("Format de photo invalide.");
      const photos = await photosOf([x.id]);
      if (photos.length >= MAX_PHOTOS || photos.filter((p) => p.zone_id === zoneId).length >= MAX_PHOTOS_ZONE) D.fail("Trop de photos pour ce relevé.");
      const id = "svp-" + randomUUID();
      await storage.saveFile(db, id, bytes, "image/" + m[1]);
      await db.query("INSERT INTO site_survey_photos(id,survey_id,zone_id,created_by) VALUES($1,$2,$3,$4)", [id, x.id, zoneId, req.user.id]);
      await db.query("UPDATE site_surveys SET updated_at=NOW() WHERE id=$1", [x.id]);
      res.json({ ok: true, id });
    }),
  );
  r.post(
    "/:id/photo/:pid/delete",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const x = await own(ctx, req.params.id);
      const p = (await db.query("SELECT * FROM site_survey_photos WHERE id=$1 AND survey_id=$2", [String(req.params.pid), x.id])).rows[0];
      if (!p) D.fail("Photo introuvable.", 404);
      await storage.removeFile(db, p.id).catch(() => {});
      await db.query("DELETE FROM site_survey_photos WHERE id=$1", [p.id]);
      res.json({ ok: true });
    }),
  );
  r.post(
    "/:id/delete",
    wrap(async (req, res) => {
      const ctx = await context(req);
      const x = await own(ctx, req.params.id);
      if (!D.privileged(ctx.user, D.OPS) && Number(x.created_by) !== Number(req.user.id)) D.fail("Seule la personne qui l’a fait ou un responsable peut supprimer ce relevé.", 403);
      for (const p of await photosOf([x.id])) await storage.removeFile(db, p.id).catch(() => {});
      await db.query("DELETE FROM site_survey_photos WHERE survey_id=$1", [x.id]);
      await db.query("DELETE FROM site_surveys WHERE id=$1", [x.id]);
      res.json({ ok: true });
    }),
  );
  // The quote: a draft with the elements of the survey (prices used last time, else to fill in),
  // the client created as « Pas encore client » when they were not a client yet.
  r.post(
    "/:id/quote",
    wrap(async (req, res) => {
      const ctx = await context(req);
      if (!D.privileged(ctx.user, D.FIN)) D.fail("Création de devis non autorisée.", 403);
      const x = await own(ctx, req.params.id);
      if (x.quote_id && live(ctx.data.quotes).some((q) => q.id === x.quote_id)) D.fail(`Le devis ${x.quote_id} a déjà été créé pour ce relevé.`);
      const survey = cleanSurvey(x.survey || {});
      if (!x.client_id && !survey.prospect.name) D.fail("Indiquez le client (ou son nom s’il n’est pas encore client).");
      const client = await db.connect();
      let quote;
      try {
        await client.query("BEGIN");
        const st = await loadState(client, { forUpdate: true });
        const user = D.effectiveUser(st.data, req.user);
        const lines = quoteLines(survey, priceBook(st.data, x.company));
        if (!lines.length) D.fail("Le relevé ne contient aucun élément : notez au moins un élément ou le temps estimé.");
        if (lines.length > 100) D.fail("Le relevé contient plus de 100 éléments : un devis en accepte 100 au plus.");
        let clientId = x.client_id;
        if (!clientId || !live(st.data.clients).some((c) => D.same(c.id, clientId))) {
          const p = survey.prospect;
          clientId = D.applyCommand(st.data, user, {
            action: "create",
            collection: "clients",
            payload: { company: x.company, name: p.name, status: "Prospect", phone: p.phone, email: p.email, street: p.street, zip: p.zip, city: p.city, country: "CH" },
          }).result.id;
        }
        const day = new Date().toISOString().slice(0, 10);
        const valid = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
        quote = D.applyCommand(
          st.data,
          user,
          {
            action: "create",
            collection: "quotes",
            payload: {
              company: x.company,
              clientId,
              title: x.title || `Travaux selon relevé du ${swissDate(x.survey_date)}`,
              date: day,
              valid,
              site: x.site,
              lines,
              scope: `Selon le relevé effectué sur place le ${swissDate(x.survey_date)}.`,
            },
          },
          new Date().toISOString(),
          true,
        ).result;
        quote.surveyId = x.id;
        await client.query("UPDATE app_state SET data=$1,revision=revision+1,updated_at=NOW(),updated_by=$2 WHERE id=1", [JSON.stringify(persistedState(st.data)), user.email]);
        await syncEntityMirror(client, st.data, ["quotes", "clients"]);
        await client.query("UPDATE site_surveys SET quote_id=$2,client_id=$3,status='Devis créé',updated_at=NOW() WHERE id=$1", [x.id, quote.id, clientId]);
        await client.query("INSERT INTO audit_logs(user_email,action,metadata) VALUES($1,$2,$3)", [user.email, "Devis créé depuis un relevé", JSON.stringify({ quote: quote.id, survey: x.id, lines: lines.length })]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      res.json({ ok: true, quoteId: quote.id, unpriced: quote.lines.filter((l) => !(Number(l.unitPrice) > 0)).length });
    }),
  );
  return r;
}
module.exports = { routes, ensureSchema, cleanSurvey, quoteLines, priceBook, norm, STATUSES };
