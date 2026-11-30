"use strict";
// Hours made simpler: several periods of a day at once, the planned hours taken over in one go
// (each planned slot once), and the expenses of the day (meal allowance, kilometres, others) with
// the company's rates.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../domain");

const admin = { id: 1, role: "admin", company: "group", email: "admin@test.invalid" };
const manager = { id: 4, role: "manager", company: "home", email: "manager@test.invalid" };
const employee = { id: 2, role: "employee", company: "home", employee_id: "e1" };
const now = "2026-09-16T18:00:00Z";
function fixture() {
  const d = D.emptyState();
  d.employees = [
    { id: "e1", name: "Marco", salary: 5000, vacation: 20, company: "home" },
    { id: "e2", name: "Luca", salary: 5000, vacation: 20, company: "home" },
  ];
  d.clients = [{ id: "c1", name: "Client 1", company: "home" }];
  d.projects = [
    { id: "p1", title: "Cuisine Dubois", company: "home", clientId: "c1", team: ["e1", "e2"], hours: 0, cost: 0, budget: 1000 },
    { id: "p2", title: "Villa Rossi", company: "home", clientId: "c1", team: ["e1", "e2"], hours: 0, cost: 0, budget: 1000 },
  ];
  d.planning = [
    { id: "pl1", employeeId: "e1", project: "p1", date: "2026-09-15", start: "07:30", end: "12:00" },
    { id: "pl2", employeeId: "e1", project: "p2", date: "2026-09-15", start: "13:00", end: "16:30" },
    { id: "pl3", employeeId: "e2", project: "p1", date: "2026-09-15", start: "07:30", end: "16:30" },
  ];
  return d;
}
const run = (d, u, action, payload) => D.applyCommand(d, u, { action, payload }, now);

test("a day on two jobs in one go, with its meal allowance; all or nothing", () => {
  const d = fixture();
  const out = run(d, employee, "time.batch", {
    entries: [
      { project: "p1", date: "2026-09-15", start: "07:30", end: "12:00", break: 15, allowances: [{ type: "meal", rate: 18 }] },
      { project: "p2", date: "2026-09-15", start: "13:00", end: "16:30", break: 0 },
    ],
  });
  const [morning, afternoon] = out.result;
  assert.equal(morning.hours, 4.25);
  assert.equal(afternoon.hours, 3.5);
  assert.equal(morning.employeeId, "e1");
  assert.deepEqual(morning.allowances, [{ type: "meal", label: "Panier repas", qty: 1, rate: 18, amount: 18 }]);
  assert.equal(afternoon.allowances, undefined);
  assert.equal(out.data.time.length, 2);
  // Overlapping periods: the command fails, so nothing is saved.
  const d2 = fixture();
  assert.throws(
    () =>
      run(d2, employee, "time.batch", {
        entries: [
          { project: "p1", date: "2026-09-15", start: "08:00", end: "12:00" },
          { project: "p2", date: "2026-09-15", start: "11:00", end: "14:00" },
        ],
      }),
    /créneau/,
  );
  // (The server saves the data only when the whole command succeeds.)
  assert.throws(() => run(fixture(), employee, "time.batch", { entries: [] }), /entre 1 et 80/);
});

test("the planned hours of the team taken over once; an employee only takes their own", () => {
  const d = fixture();
  const out = run(d, manager, "time.batch", {
    entries: d.planning.map((x) => ({ employeeId: x.employeeId, project: x.project, date: x.date, start: x.start, end: x.end, break: 0, planningId: x.id })),
  });
  assert.deepEqual(out.result.map((t) => [t.employeeId, t.source, t.planningId, t.hours]), [
    ["e1", "planning", "pl1", 4.5],
    ["e1", "planning", "pl2", 3.5],
    ["e2", "planning", "pl3", 9],
  ]);
  assert.throws(() => run(out.data, manager, "time.batch", { entries: [{ employeeId: "e2", project: "p1", date: "2026-09-14", start: "08:00", end: "09:00", planningId: "pl3" }] }), /déjà été reprises/);
  // An employee cannot take a colleague's slot.
  assert.throws(() => run(fixture(), employee, "time.batch", { entries: [{ project: "p1", date: "2026-09-15", start: "07:30", end: "16:30", planningId: "pl3" }] }), /autre salarié/);
});

test("expenses: company rates, kilometres, others; changed afterwards until validated", () => {
  const d = fixture();
  run(d, admin, "company.allowanceRates", { company: "home", meal: "20", km: "0.75" });
  assert.deepEqual(d.companies.find((c) => c.id === "home").allowanceRates, { meal: 20, km: 0.75 });
  assert.throws(() => run(d, employee, "company.allowanceRates", { company: "home", meal: 50 }), /Accès refusé/);
  const t = run(d, employee, "time.add", {
    project: "p1",
    date: "2026-09-15",
    start: "08:00",
    end: "17:00",
    break: 60,
    allowances: [{ type: "meal", rate: 99 }, { type: "km", qty: 42, note: "Lausanne – Pully aller-retour" }, { type: "other", amount: 6.5, note: "Parking" }],
  }).result;
  assert.deepEqual(t.allowances.map((a) => [a.type, a.qty, a.rate, a.amount]), [
    ["meal", 1, 20, 20],
    ["km", 42, 0.75, 31.5],
    ["other", 1, 6.5, 6.5],
  ], "the company's rate wins over the one typed");
  assert.throws(() => run(d, employee, "time.allowances", { id: t.id, allowances: [{ type: "other", amount: 10 }] }), /Motif/);
  assert.throws(() => run(d, employee, "time.allowances", { id: t.id, allowances: [{ type: "bonus", amount: 10 }] }), /Type de frais/);
  run(d, employee, "time.allowances", { id: t.id, allowances: [{ type: "meal" }] });
  assert.deepEqual(t.allowances.map((a) => a.amount), [20]);
  run(d, manager, "time.approve", { id: t.id });
  assert.throws(() => run(d, employee, "time.allowances", { id: t.id, allowances: [] }), /déjà validées/);
  run(d, manager, "time.allowances", { id: t.id, allowances: [] });
  assert.equal(t.allowances, undefined, "a manager may still change them");
  // Without a rate set, the meal allowance needs its amount.
  assert.throws(() => run(fixture(), employee, "time.add", { project: "p1", date: "2026-09-15", start: "08:00", end: "12:00", allowances: [{ type: "meal" }] }), /panier repas/);
});
