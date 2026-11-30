"use strict";
// « Personnaliser le menu »: the order of the menu's sections and of the pages in each section,
// their names, the pages kept out of sight, the sections of the phone bar and the buttons of the
// home page. Each person may arrange their own; the group administration also sets the menu
// everyone starts from. Presentation only: what a person may open is still decided by their role.
const express = require("express");
const D = require("./domain");
const { auth } = require("./auth-middleware");

const schemas = new WeakMap();
function ensureSchema(db) {
  if (!schemas.has(db))
    schemas.set(
      db,
      db
        .query(
          `CREATE TABLE IF NOT EXISTS ui_layouts (
            scope TEXT PRIMARY KEY, layout JSONB NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`,
        )
        .catch((e) => {
          schemas.delete(db);
          throw e;
        }),
    );
  return schemas.get(db);
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const ID = /^[a-z][A-Za-z0-9_-]{0,39}$/;
const ids = (list, max) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((x) => ID.test(x)))].slice(0, max);
const label = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 40);

// What is kept: identifiers and short names only, within bounds.
function cleanLayout(input) {
  if (!input || typeof input !== "object") D.fail("Menu invalide.");
  const seen = new Set();
  const sections = [];
  for (const s of (Array.isArray(input.sections) ? input.sections : []).slice(0, 24)) {
    const id = String(s?.id || "");
    if (!ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    sections.push({ id, label: label(s.label), custom: s.custom === true, pages: ids(s.pages, 60) });
  }
  const quick = Array.isArray(input.quick?.order) || Array.isArray(input.quick?.hidden)
    ? {
        order: (Array.isArray(input.quick.order) ? input.quick.order : []).map(label).filter(Boolean).slice(0, 40),
        hidden: (Array.isArray(input.quick.hidden) ? input.quick.hidden : []).map(label).filter(Boolean).slice(0, 40),
      }
    : null;
  return {
    sections,
    hidden: ids(input.hidden, 80).filter((p) => p !== "dashboard"),
    bottom: ids(input.bottom, 4),
    ...(quick ? { quick } : {}),
  };
}
// « Personnaliser l'accueil »: the blocks of one's home page, in one's order, the ones kept out of
// sight, and whether each takes the whole width or half of it.
function cleanHome(input) {
  if (!input || typeof input !== "object") D.fail("Accueil invalide.");
  const size = {};
  for (const [id, v] of Object.entries(input.size && typeof input.size === "object" ? input.size : {}).slice(0, 20))
    if (ID.test(id) && ["wide", "large", "half", "small"].includes(v)) size[id] = v;
  return { order: ids(input.order, 20), hidden: ids(input.hidden, 20), size };
}
const isGroupAdmin = (u) => u.role === "admin" && u.company === "group";

function routes(db) {
  const r = express.Router();
  r.use(auth(db));
  r.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    ensureSchema(db).then(() => next(), next);
  });
  const read = async (scope) => (await db.query("SELECT layout FROM ui_layouts WHERE scope=$1", [scope])).rows[0]?.layout || null;
  r.get(
    "/",
    wrap(async (req, res) => {
      res.json({ mine: await read("user:" + req.user.id), shared: await read("shared"), canShare: isGroupAdmin(req.user), home: await read("home:" + req.user.id) });
    }),
  );
  // scope « mine » (the person's own menu) or « shared » (the menu everyone starts from);
  // layout null: back to the menu of the application (or to the shared one, for « mine »).
  r.post(
    "/",
    wrap(async (req, res) => {
      // One's home page: kept apart from the menu, so that saving one never undoes the other.
      if (req.body?.scope === "home") {
        const key = "home:" + req.user.id;
        if (req.body.layout === null) await db.query("DELETE FROM ui_layouts WHERE scope=$1", [key]);
        else
          await db.query(
            "INSERT INTO ui_layouts(scope,layout,updated_by,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(scope) DO UPDATE SET layout=EXCLUDED.layout,updated_by=EXCLUDED.updated_by,updated_at=NOW()",
            [key, JSON.stringify(cleanHome(req.body.layout)), String(req.user.email || "")],
          );
        return res.json({ ok: true, home: await read(key) });
      }
      const scope = req.body?.scope === "shared" ? "shared" : "mine";
      if (scope === "shared" && !isGroupAdmin(req.user)) D.fail("Seule l’administration du groupe choisit le menu de tout le monde.", 403);
      const key = scope === "shared" ? "shared" : "user:" + req.user.id;
      if (req.body?.layout === null) {
        await db.query("DELETE FROM ui_layouts WHERE scope=$1", [key]);
      } else {
        const layout = cleanLayout(req.body?.layout);
        await db.query(
          "INSERT INTO ui_layouts(scope,layout,updated_by,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(scope) DO UPDATE SET layout=EXCLUDED.layout,updated_by=EXCLUDED.updated_by,updated_at=NOW()",
          [key, JSON.stringify(layout), String(req.user.email || "")],
        );
      }
      if (scope === "shared")
        await db.query("INSERT INTO audit_logs(user_email,action,metadata) VALUES($1,$2,$3)", [req.user.email, req.body?.layout === null ? "Menu par défaut rétabli" : "Menu de tout le monde modifié", "{}"]);
      res.json({ ok: true, mine: await read("user:" + req.user.id), shared: await read("shared") });
    }),
  );
  return r;
}
module.exports = { routes, cleanLayout, cleanHome, ensureSchema };
