"use strict";
// The screens in another language: fixed texts, texts with numbers, user content left alone,
// confirmation windows, French values kept for the server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { JSDOM } = require("jsdom");

async function page(lang, html, { noCalendar = false } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: "http://localhost/", runScripts: "outside-only" });
  const w = dom.window;
  w.localStorage.setItem("sgo_lang", lang);
  const confirms = [];
  w.confirm = (m) => (confirms.push(m), true);
  w.fetch = async (url) => {
    const m = String(url).match(/\/i18n\/([a-z]{2})\.json/);
    const body = m ? fs.readFileSync(`i18n/${m[1]}.json`, "utf8") : "{}";
    return { ok: !!m, json: async () => JSON.parse(body) };
  };
  // a browser without calendar names for the language (Albanian in some browsers)
  if (noCalendar) w.eval("Intl.DateTimeFormat.supportedLocalesOf = () => [];");
  w.eval(fs.readFileSync("i18n.js", "utf8"));
  await w.SGOI18n.load(lang);
  await new Promise((r) => setTimeout(r, 0));
  return { w, d: w.document, confirms };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("fixed texts, attributes and buttons are shown in the chosen language", async () => {
  const { d } = await page("de", `<h2>Tableau de bord</h2><button title="Enregistrer">Enregistrer</button><input placeholder="Rechercher" />`);
  assert.equal(d.querySelector("h2").textContent, "Dashboard");
  assert.equal(d.querySelector("button").textContent, "Speichern");
  assert.equal(d.querySelector("button").title, "Speichern");
  assert.notEqual(d.querySelector("input").placeholder, "Rechercher");
});

test("texts added later, with numbers, plurals and « · » parts are translated", async () => {
  const { w, d } = await page("en", "");
  d.body.insertAdjacentHTML("beforeend", `<p id="a">2 rapports de sécurité à enregistrer</p><p id="b">1 rapport de sécurité à enregistrer</p><p id="c">Rénovation cuisine · Brouillon · 389.16 CHF</p><p id="d">vu 05.12 10:51</p><p id="e">Prise T13 · stock 4 / minimum 10</p>`);
  await tick();
  assert.equal(d.getElementById("a").textContent, "2 safety reports to record");
  assert.equal(d.getElementById("b").textContent, "1 safety report to record");
  assert.equal(d.getElementById("c").textContent, "Rénovation cuisine · Draft · 389.16 CHF");
  assert.equal(d.getElementById("d").textContent, "seen 05.12 10:51");
  assert.equal(d.getElementById("e").textContent, "Prise T13 · stock 4 / minimum 10");
  assert.equal(w.SGOI18n.t("Marco Silva"), "Marco Silva");
  // dates written in French words before the language was known, and phone table column names
  assert.match(w.SGOI18n.t("samedi 5 décembre 2026"), /^Saturday,? 5 December 2026$/);
  assert.match(w.SGOI18n.t("Samedi 5 décembre"), /^Saturday,? 5 December$/);
  assert.equal(w.SGOI18n.t("lundi"), "Monday");
  assert.equal(w.SGOI18n.t("mardi 01.12"), "Tuesday 01.12");
  assert.match(w.SGOI18n.t("SOUSA HOME SERVICE · samedi 5 décembre"), /^SOUSA HOME SERVICE · Saturday,? 5 December$/);
  d.body.insertAdjacentHTML("beforeend", `<table><tr><td id="f" data-label="Montant">12</td></tr></table>`);
  await tick();
  assert.equal(d.getElementById("f").dataset.label, "Amount");
});

test("what people write is not translated, and options keep their French value", async () => {
  const { d } = await page("it", `<div class="prewrap">Enregistrer</div><textarea placeholder="Écrire un message">Enregistrer</textarea><span translate="no">Enregistrer</span><select><option>Brouillon</option><option value="Payée">Payée</option></select>`);
  assert.equal(d.querySelector(".prewrap").textContent, "Enregistrer");
  assert.equal(d.querySelector("textarea").value, "Enregistrer");
  assert.equal(d.querySelector("textarea").placeholder, "Scrivi un messaggio", "the field's label is the app's own words");
  assert.equal(d.querySelector("[translate=no]").textContent, "Enregistrer");
  const [draft, paid] = d.querySelectorAll("option");
  assert.equal(draft.textContent, "Bozza");
  assert.equal(draft.value, "Brouillon");
  assert.equal(paid.value, "Payée");
});

test("confirmation windows and French elision before a tag", async () => {
  const { w, d, confirms } = await page("en", `<p>Recopiez ci-dessous l’<b>x</b></p>`);
  w.confirm("Supprimer cette affectation ?");
  assert.equal(confirms[0], "Delete this assignment?");
  assert.ok(!/\S$/.test(d.querySelector("p").firstChild.nodeValue), "a space before the tag");
});

test("dates in words are in the language even when the browser has no calendar names for it", async () => {
  const { w, d } = await page("sq", "", { noCalendar: true });
  const written = new w.Date(Date.UTC(2026, 11, 5, 12)).toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  assert.equal(written, "samedi 5 décembre", "the browser writes French, not its own default language");
  d.body.insertAdjacentHTML("beforeend", `<p id="a">${written}</p><p id="b">Sam 05.12.2026</p><p id="c">Rappel programmé le samedi 5 décembre à 10:00.</p>`);
  await tick();
  assert.equal(d.getElementById("a").textContent, "e shtunë, 5 dhjetor");
  assert.equal(d.getElementById("b").textContent, "Sht 05.12.2026");
  assert.equal(d.getElementById("c").textContent, "Rithirrja u planifikua më e shtunë, 5 dhjetor në 10:00.");
});

test("French stays as written", async () => {
  const { d } = await page("fr", `<h2>Tableau de bord</h2>`);
  assert.equal(d.querySelector("h2").textContent, "Tableau de bord");
});
