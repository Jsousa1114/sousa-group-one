"use strict";
// Stock: entries, take-outs and counts of an article (each kept in the history), and material
// added to a job or a repair, from the stock or bought for it.
const express = require("express");
const { randomUUID } = require("node:crypto");
const D = require("./domain");
const { auth } = require("./auth-middleware");

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const round3 = (n) => Math.round(n * 1000) / 1000;
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function quantityOf(v, { zero = false } = {}) {
  const n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || (!zero && n === 0) || n > 1e7 || Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6)
    D.fail("Quantité invalide.");
  return n;
}
const shown = (n, unit) => `${Number(n).toLocaleString("fr-CH", { maximumFractionDigits: 3 })}${unit ? " " + unit : ""}`;
const zurichDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());

// The article, as this person may see it.
function article(data, user, id) {
  const item = (data.inventory || []).find((x) => D.same(x.id, id) && !x.deletedAt);
  if (!item || !D.viewState(data, user).inventory.some((x) => D.same(x.id, id))) D.fail("Article inaccessible.", 404);
  return item;
}
// A job this person may add material to: management, or an employee of its team.
function jobFor(data, user, id) {
  const project = (data.projects || []).find((x) => D.same(x.id, id));
  if (!project || user.role === "client" || !D.canProject(data, user, project) || !(D.privileged(user, D.OPS) || user.role === "employee"))
    D.fail("Chantier inaccessible.", 404);
  return project;
}
async function record(client, item, user, quantity, type, { projectId = null, note = "" } = {}) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO inventory_movements(id,inventory_id,company,location_id,project_id,employee_id,quantity,movement_type,note,created_by)
     VALUES($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9)`,
    [id, String(item.id), item.company, projectId ? String(projectId) : null, user.employee_id || null, quantity, type, note || null, user.id],
  );
  return id;
}
// Taken out of the stock (for a job or not): never below zero.
function takeOut(item, quantity) {
  const stock = Number(item.stock || 0);
  if (quantity > stock + 1e-9) D.fail(`Stock insuffisant : il reste ${shown(stock, item.unit)} de « ${item.name} ».`);
  item.stock = round3(stock - quantity);
}
// A repair's report lists its material; a change after the signature asks for a new one.
function touchRepair(project, now) {
  if (project.kind !== "repair") return;
  project.repair = project.repair || {};
  if (project.repair.signedAt) {
    project.repair.previousDocumentId = project.repair.documentId || "";
    project.repair.signedAt = "";
    project.repair.signedBy = null;
    project.repair.documentId = "";
  }
  project.updatedAt = now;
}

function routes(db) {
  const { withStateWrite } = require("./pro-routes");
  const r = express.Router();
  r.use(auth(db));

  // An entry (« in »), a take-out (« out »), or the stock counted (« count »).
  r.post(
    "/:id/move",
    wrap(async (req, res) => {
      const type = String(req.body?.type || "");
      if (!["in", "out", "count"].includes(type)) D.fail("Mouvement invalide.");
      const quantity = quantityOf(req.body?.quantity, { zero: type === "count" });
      const note = text(req.body?.note, 300);
      const result = await withStateWrite(db, req.user.id, "stock." + type, async (client, data, user) => {
        const item = article(data, user, req.params.id);
        const projectId = req.body?.projectId ? String(req.body.projectId) : "";
        if (type !== "out" || !projectId) {
          if (!D.privileged(user, D.OPS)) D.fail("Seuls l’administration, la direction et les responsables gèrent le stock.", 403);
        }
        const project = projectId ? jobFor(data, user, projectId) : null;
        if (project && project.company !== item.company) D.fail("Le chantier et l’article ne sont pas de la même entreprise.");
        const before = Number(item.stock || 0);
        let delta;
        if (type === "in") delta = quantity;
        else if (type === "out") {
          takeOut(item, quantity);
          delta = -quantity;
        } else {
          delta = round3(quantity - before);
          if (!delta) D.fail(`Le stock est déjà de ${shown(before, item.unit)}.`);
        }
        if (type !== "out") item.stock = round3(before + delta);
        const movementId = await record(client, item, user, delta, type === "count" ? "adjustment" : type, { projectId: project?.id, note });
        return { data, changed: ["inventory"], result: { id: String(item.id), stock: item.stock, delta, movementId }, audit: { inventoryId: item.id, type, delta, projectId: project?.id || null } };
      });
      res.json({ ok: true, ...result.result });
    }),
  );

  // The history of an article: what came in and went out, when, by whom, for which job.
  r.get(
    "/:id/movements",
    wrap(async (req, res) => {
      const { stateContext } = require("./pro-routes");
      const { data } = await stateContext(db, req.user);
      const item = article(data, req.user, req.params.id);
      const rows = (
        await db.query(
          `SELECT m.id,m.quantity,m.movement_type,m.project_id,m.note,m.created_at,u.name AS who
           FROM inventory_movements m LEFT JOIN users u ON u.id=m.created_by
           WHERE m.inventory_id=$1 ORDER BY m.created_at DESC,m.id DESC LIMIT 60`,
          [String(item.id)],
        )
      ).rows;
      const view = D.viewState(data, req.user);
      res.json({
        movements: rows.map((m) => {
          const project = view.projects.find((p) => D.same(p.id, m.project_id));
          return { id: m.id, quantity: Number(m.quantity), type: m.movement_type, note: m.note || "", at: m.created_at, who: m.who || "", project: project ? { id: project.id, title: project.title } : m.project_id ? { id: m.project_id, title: "" } : null };
        }),
      });
    }),
  );

  // Material for a job or a repair: from the stock (taken out, counted in the job's cost) or bought
  // for it (recorded as a purchase of the job). A repair's report lists it.
  r.post(
    "/project/:id/material",
    wrap(async (req, res) => {
      const b = req.body || {};
      const source = String(b.source || "");
      if (!["stock", "purchase"].includes(source)) D.fail("Choisissez « du stock » ou « acheté ».");
      const quantity = quantityOf(b.quantity);
      const result = await withStateWrite(db, req.user.id, "project.material", async (client, data, user) => {
        const project = jobFor(data, user, req.params.id);
        const now = new Date().toISOString();
        let entry;
        if (source === "stock") {
          const item = article(data, user, b.inventoryId);
          if (item.company !== project.company) D.fail("Cet article est dans le stock d’une autre entreprise.");
          takeOut(item, quantity);
          const movementId = await record(client, item, user, -quantity, "out", { projectId: project.id, note: text(b.note, 300) || "Pour " + (project.title || project.id) });
          entry = { id: randomUUID(), source, inventoryId: String(item.id), name: item.name, sku: item.sku || "", unit: item.unit || "", quantity, cost: Number(item.buy) || 0, sell: Number(item.sell) || 0, movementId, at: now, by: user.id };
        } else {
          if (!D.privileged(user, [...D.OPS, "accounting"])) D.fail("Seuls l’administration, la direction et les responsables enregistrent un achat.", 403);
          const name = text(b.name, 200);
          if (!name) D.fail("Indiquez ce qui a été acheté.");
          const unit = text(b.unit, 20) || "pce";
          const cost = Number(String(b.cost ?? "").replace(",", "."));
          if (!(cost >= 0) || cost > 1e6) D.fail("Prix d’achat invalide.");
          const supplier = text(b.supplier, 120);
          const vatRate = b.vatRate === undefined || b.vatRate === "" ? 8.1 : Number(b.vatRate);
          const created = D.applyCommand(
            data,
            user,
            {
              action: "create",
              collection: "expenses",
              payload: { company: project.company, project: project.id, supplier: supplier || name, reference: "", amount: (Math.round(cost * quantity * 100) / 100).toFixed(2), vatMode: "excluded", vatRate, date: zurichDay() },
            },
            now,
          );
          Object.assign(data, created.data);
          const expense = created.result;
          expense.note = `${shown(quantity, unit)} ${name}`;
          entry = { id: randomUUID(), source, name, unit, quantity, cost, supplier, expenseId: expense.id, at: now, by: user.id };
        }
        if (project.kind === "repair") {
          touchRepair(project, now);
          project.repair.items = [...(project.repair.items || []), entry];
        }
        return { data, changed: ["inventory", "expenses", "projects"], result: entry, audit: { projectId: project.id, source, name: entry.name, quantity } };
      });
      res.json({ ok: true, item: result.result });
    }),
  );

  // A line of a repair's material removed: back in the stock, or the purchase removed.
  r.delete(
    "/project/:id/material/:itemId",
    wrap(async (req, res) => {
      const result = await withStateWrite(db, req.user.id, "project.material.remove", async (client, data, user) => {
        const project = jobFor(data, user, req.params.id);
        const items = project.repair?.items || [];
        const entry = items.find((x) => D.same(x.id, req.params.itemId));
        if (!entry) D.fail("Ligne introuvable.", 404);
        const now = new Date().toISOString();
        if (entry.source === "stock") {
          const item = (data.inventory || []).find((x) => D.same(x.id, entry.inventoryId));
          if (item && !item.deletedAt) {
            item.stock = round3(Number(item.stock || 0) + Number(entry.quantity));
            await record(client, item, user, Number(entry.quantity), "in", { projectId: project.id, note: "Retour de " + (project.title || project.id) });
          }
        } else {
          if (!D.privileged(user, [...D.OPS, "accounting"])) D.fail("Seuls l’administration, la direction et les responsables retirent un achat.", 403);
          if (entry.expenseId && (data.expenses || []).some((x) => D.same(x.id, entry.expenseId) && !x.deletedAt))
            Object.assign(data, D.applyCommand(data, user, { action: "record.delete", payload: { kind: "expenses", id: entry.expenseId } }, now).data);
        }
        touchRepair(project, now);
        project.repair.items = items.filter((x) => !D.same(x.id, entry.id));
        return { data, changed: ["inventory", "expenses", "projects"], result: { id: entry.id }, audit: { projectId: project.id, removed: entry.name } };
      });
      res.json({ ok: true, ...result.result });
    }),
  );
  return r;
}

module.exports = { routes };
