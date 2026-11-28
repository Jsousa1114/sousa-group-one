"use strict";
// Expenses: entered VAT included, excluding VAT or without VAT, and corrected afterwards.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../domain");
const P = require("../profit");

const admin = { id: 1, role: "admin", company: "group" };
function state() {
  const d = D.emptyState();
  d.clients = [{ id: "c1", company: "home", name: "Client", email: "c@test.invalid", city: "Nyon" }];
  d.employees = [{ id: "e1", name: "Employé", company: "home", status: "Actif", vacation: 20 }];
  d.projects = [
    { id: "P1", company: "home", clientId: "c1", title: "Cuisine", cost: 0, team: [] },
    { id: "P2", company: "home", clientId: "c1", title: "Salle de bain", cost: 0, team: [] },
    { id: "PX", company: "solar", clientId: "c1", title: "Toiture", cost: 0, team: [] },
  ];
  return d;
}
const create = (d, payload, user = admin) => D.applyCommand(d, user, { action: "create", collection: "expenses", payload: { company: "home", supplier: "Elektro", date: "2026-11-02", ...payload } }).result;
const update = (d, payload, user = admin) => D.applyCommand(d, user, { action: "expense.update", payload }).result;

test("the three VAT choices give what is paid, excluding VAT and the VAT", () => {
  const d = state();
  const included = create(d, { amount: 1081, vatMode: "included", vatRate: 8.1 });
  assert.deepEqual([included.amount, included.amountHT, included.vat, included.vatRate, included.vatMode], [1081, 1000, 81, 8.1, "included"]);
  const excluded = create(d, { amount: 1000, vatMode: "excluded", vatRate: 2.6 });
  assert.deepEqual([excluded.amount, excluded.amountHT, excluded.vat, excluded.vatRate], [1026, 1000, 26, 2.6]);
  const none = create(d, { amount: 49.9, vatMode: "none", vatRate: 8.1 });
  assert.deepEqual([none.amount, none.amountHT, none.vat, none.vatRate], [49.9, 49.9, 0, 0]);
  assert.throws(() => create(d, { amount: 10, vatMode: "maybe" }), /Choix de TVA invalide/);
  assert.throws(() => create(d, { amount: 10, vatMode: "included", vatRate: 50 }), /TVA invalide/);
  // Older forms (no choice sent) keep working as before.
  const old = create(d, { amount: 200 });
  assert.equal(old.amount, 200);
  assert.equal(old.vatMode, undefined);
});

test("an expense can be corrected: amounts, VAT and the project costs follow", () => {
  const d = state();
  const x = create(d, { project: "P1", amount: 1000, vatMode: "excluded", vatRate: 8.1 });
  assert.equal(d.projects[0].cost, 1081);
  // Wrong amount and wrong project.
  const fixed = update(d, { id: x.id, project: "P2", supplier: "Elektro SA", reference: "F-12", amount: 500, vatMode: "excluded", vatRate: 8.1, date: "2026-11-03" });
  assert.equal(fixed.supplier, "Elektro SA");
  assert.equal(fixed.reference, "F-12");
  assert.equal(fixed.date, "2026-11-03");
  assert.deepEqual([fixed.amount, fixed.amountHT, fixed.vat], [540.5, 500, 40.5]);
  assert.deepEqual(d.projects.map((p) => p.cost), [0, 540.5, 0]);
  // The previous values are kept.
  assert.equal(fixed.corrections.length, 1);
  assert.deepEqual([fixed.corrections[0].before.supplier, fixed.corrections[0].before.amount, fixed.corrections[0].before.project], ["Elektro", 1081, "P1"]);
  // The VAT was in fact included, then there was none.
  update(d, { id: x.id, amount: 540.5, vatMode: "included", vatRate: 8.1 });
  assert.deepEqual([fixed.amount, fixed.amountHT, fixed.vat], [540.5, 500, 40.5]);
  update(d, { id: x.id, amount: 540.5, vatMode: "none" });
  assert.deepEqual([fixed.amount, fixed.amountHT, fixed.vat, fixed.vatRate], [540.5, 540.5, 0, 0]);
  // Detached from any project.
  update(d, { id: x.id, project: "" });
  assert.equal(fixed.project, "");
  assert.deepEqual(d.projects.map((p) => p.cost), [0, 0, 0]);
  assert.equal(d.expenses.length, 1);
  // A deleted expense, a project of another company, and an employee are refused.
  assert.throws(() => update(d, { id: x.id, project: "PX" }), /Chantier incompatible/);
  assert.throws(() => update(d, { id: x.id, amount: 10 }, { id: 9, role: "employee", company: "home", employee_id: "e1" }), /non autorisée/);
  const after = D.applyCommand(d, admin, { action: "record.delete", payload: { kind: "expenses", id: x.id } }).data;
  assert.throws(() => update(after, { id: x.id, amount: 10 }), /supprimée|introuvable/i);
});

test("an older expense (VAT not chosen) gets its choice when corrected", () => {
  const d = state();
  d.expenses = [{ id: "old", company: "home", project: "P1", supplier: "Ancien", amount: 108.1, date: "2026-10-01", status: "Enregistrée" }];
  d.projects[0].cost = 108.1;
  const x = update(d, { id: "old", amount: 108.1, vatMode: "included", vatRate: 8.1 });
  assert.deepEqual([x.amount, x.amountHT, x.vat, x.vatMode], [108.1, 100, 8.1, "included"]);
  assert.equal(d.projects[0].cost, 108.1);
});

test("profitability counts the amount excluding VAT of the expense", () => {
  const d = state();
  create(d, { project: "P1", amount: 1000, vatMode: "excluded", vatRate: 8.1 });
  create(d, { project: "P1", amount: 50, vatMode: "none" });
  create(d, { project: "P1", amount: 102.6, vatMode: "included", vatRate: 2.6 });
  const r = P.projectProfit(d, d.projects[0]);
  assert.equal(r.costs.purchases, 1150);
  assert.equal(r.warnings.some((w) => /sans taux de TVA/.test(w)), false);
});
