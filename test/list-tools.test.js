"use strict";
// Long lists: search, sort (most recent first, by amount, date or name), status filters and
// « Afficher plus », kept when the page draws the list again.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const code = fs.readFileSync(require.resolve("../list-tools.js"), "utf8");
const names = ["Dupont", "Rossi", "Martin", "Favre", "Bernard"];
const statuses = ["Émise", "Payée", "En retard"];
function invoicesTable(n = 40) {
  const rows = Array.from({ length: n }, (_, i) => {
    const day = String((i % 28) + 1).padStart(2, "0");
    return `<tr><td data-label="Numéro">F-2026-${String(i + 1).padStart(4, "0")}</td><td data-label="Client">${names[i % 5]}</td><td data-label="Montant">${(i * 37 % 900 + 100).toFixed(2)} CHF</td><td data-label="Échéance">${day}.11.2026</td><td data-label="Statut"><span class="status">${statuses[i % 3]}</span></td><td class="cell-actions"><button class="btn">Ouvrir</button></td></tr>`;
  }).join("");
  return `<article class="card"><div class="table"><table class="data-table"><thead><tr><th>Numéro</th><th>Client</th><th>Montant</th><th>Échéance</th><th>Statut</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></article>`;
}
function page(html = invoicesTable()) {
  const dom = new JSDOM(`<!doctype html><body><main id="content">${html}</main></body>`, { runScripts: "outside-only", pretendToBeVisual: true });
  dom.window.eval(code);
  return dom;
}
const shown = (d) => [...d.querySelectorAll("tbody tr:not(.lt-hidden)")].map((tr) => tr.cells[0].textContent);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("a long list shows its most recent rows first, 25 at a time", () => {
  const dom = page(),
    d = dom.window.document;
  dom.window.SGOListTools.enhance(d.getElementById("content"), "invoices");
  assert.ok(d.querySelector(".lt-bar .lt-q"));
  assert.equal(shown(d).length, 25);
  assert.equal(shown(d)[0], "F-2026-0040", "the last added first");
  assert.match(d.querySelector(".lt-count").textContent, /40 éléments/);
  assert.match(d.querySelector(".lt-more").textContent, /Afficher 15 de plus/);
  d.querySelector(".lt-more").click();
  assert.equal(shown(d).length, 40);
  assert.equal(d.querySelector(".lt-more"), null);
});

test("search, status filter and sorts by amount, date and name", async () => {
  const dom = page(),
    d = dom.window.document;
  dom.window.SGOListTools.enhance(d.getElementById("content"), "invoices");
  const q = d.querySelector(".lt-q");
  q.value = "dupont";
  q.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await wait(200);
  assert.equal(shown(d).length, 8);
  assert.ok([...d.querySelectorAll("tbody tr:not(.lt-hidden)")].every((tr) => tr.cells[1].textContent === "Dupont"));
  assert.match(d.querySelector(".lt-count").textContent, /8 sur 40/);
  // Accents and capitals do not matter; several words must all be found.
  q.value = "RETARD dupont";
  q.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await wait(200);
  assert.ok(shown(d).length > 0 && [...d.querySelectorAll("tbody tr:not(.lt-hidden)")].every((tr) => /retard/i.test(tr.textContent) && /Dupont/.test(tr.textContent)));
  q.value = "personne";
  q.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await wait(200);
  assert.equal(shown(d).length, 0);
  assert.match(d.querySelector(".lt-empty").textContent, /Aucun résultat/);
  d.querySelector(".lt-clear").click();
  assert.equal(shown(d).length, 25);
  // Status chips, with their counts.
  const late = [...d.querySelectorAll("[data-lt-status]")].find((c) => c.dataset.ltStatus === "En retard");
  assert.match(late.textContent, /En retard 13/);
  late.click();
  assert.equal(shown(d).length, 13);
  assert.ok([...d.querySelectorAll("tbody tr:not(.lt-hidden)")].every((tr) => tr.cells[4].textContent === "En retard"));
  d.querySelector('[data-lt-status=""]').click();
  // Amount: largest first.
  const sort = d.querySelector(".lt-sort");
  const option = (label) => [...sort.options].find((o) => o.textContent === label).value;
  sort.value = option("Montant : plus grand");
  sort.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const amounts = [...d.querySelectorAll("tbody tr:not(.lt-hidden)")].map((tr) => parseFloat(tr.cells[2].textContent));
  assert.deepEqual(amounts, [...amounts].sort((a, b) => b - a));
  // Due date: oldest first.
  sort.value = option("Échéance : plus ancien");
  sort.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const days = [...d.querySelectorAll("tbody tr:not(.lt-hidden)")].map((tr) => parseInt(tr.cells[3].textContent, 10));
  assert.deepEqual(days, [...days].sort((a, b) => a - b));
  // A click on a column title: names A → Z, then Z → A.
  const clientTitle = d.querySelectorAll("thead th")[1];
  clientTitle.click();
  assert.equal(d.querySelector("tbody tr:not(.lt-hidden)").cells[1].textContent, "Bernard");
  assert.equal(clientTitle.getAttribute("aria-sort"), "ascending");
  clientTitle.click();
  assert.equal(d.querySelector("tbody tr:not(.lt-hidden)").cells[1].textContent, "Rossi");
  // No sort on the actions column.
  assert.ok(!d.querySelectorAll("thead th")[5].classList.contains("lt-sortable"));
});

test("the choice is kept when the page draws the list again; when the tools appear", () => {
  const dom = page(),
    d = dom.window.document,
    content = d.getElementById("content");
  dom.window.SGOListTools.enhance(content, "invoices");
  d.querySelector('[data-lt-status="Payée"]').click();
  // The page is drawn again (after a change, a refresh…).
  content.innerHTML = invoicesTable();
  dom.window.SGOListTools.enhance(content, "invoices");
  assert.equal(d.querySelector(".lt-chip.active").dataset.ltStatus, "Payée");
  assert.equal(shown(d).length, 13);
  // Enhancing twice does nothing more.
  dom.window.SGOListTools.enhance(content, "invoices");
  assert.equal(d.querySelectorAll(".lt-bar").length, 1);
  // A list page: the tools from 2 rows, most recent first.
  content.innerHTML = invoicesTable(3);
  dom.window.SGOListTools.enhance(content, "payments");
  assert.ok(d.querySelector(".lt-bar"));
  assert.equal(shown(d)[0], "F-2026-0003");
  // One row: nothing to sort.
  content.innerHTML = invoicesTable(1);
  dom.window.SGOListTools.enhance(content, "payments");
  assert.equal(d.querySelector(".lt-bar"), null);
  // Another page (a report): only long tables; never on the home page.
  content.innerHTML = invoicesTable(5);
  dom.window.SGOListTools.enhance(content, "reports");
  assert.equal(d.querySelector(".lt-bar"), null);
  assert.equal(shown(d).length, 5);
  content.innerHTML = invoicesTable(30);
  dom.window.SGOListTools.enhance(content, "dashboard");
  assert.equal(d.querySelector(".lt-bar"), null);
  // A list of a page not in insertion order keeps its order by default.
  content.innerHTML = invoicesTable(12);
  dom.window.SGOListTools.enhance(content, "audit");
  assert.equal(shown(d)[0], "F-2026-0001");
});
