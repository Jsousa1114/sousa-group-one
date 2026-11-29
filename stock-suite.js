"use strict";
// The stock in « Matériel »: an article's quantity (entries, take-outs, counts) with its history,
// the article changed; and material added to a job or a repair, from the stock or bought for it.
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core()?.esc?.(v) ?? String(v ?? "");
  const state = () => core()?.getState?.() || {};
  const profile = () => core()?.getProfile?.() || {};
  const icon = (name) => window.SGOIcon?.(name) || "";
  const live = (list) => (list || []).filter((x) => !x.deletedAt);
  const manages = () => ["admin", "direction", "manager"].includes(profile().role);
  const buys = () => ["admin", "direction", "manager", "accounting"].includes(profile().role);
  const qty = (n) => Number(n || 0).toLocaleString("fr-CH", { maximumFractionDigits: 3 });
  const money = (n) => new Intl.NumberFormat("fr-CH", { style: "currency", currency: "CHF" }).format(Number(n) || 0);
  const when = (v) => (v ? new Date(v).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  const itemOf = (id) => live(state().inventory).find((x) => String(x.id) === String(id));
  const projectOf = (id) => live(state().projects).find((x) => String(x.id) === String(id));
  const backToItem = (id) => core().assetModal?.("inventory", id);
  const showError = (form, error) => {
    const target = form?.querySelector(".error");
    if (target) target.textContent = error.message;
    else core().notice(error.message);
  };

  // ---- In the article's sheet ----
  function block(r) {
    const low = Number(r.min) > 0 && Number(r.stock) < Number(r.min);
    const id = esc(r.id);
    return `<section class="pj-section stock-block" data-stock-item="${id}">
      <div class="stock-now${low ? " is-low" : ""}"><span>En stock</span><b>${esc(qty(r.stock))} <small>${esc(r.unit || "")}</small></b>${Number(r.min) > 0 ? `<small>${low ? icon("alert") + " Sous le minimum de " : "Minimum "}${esc(qty(r.min))} ${esc(r.unit || "")}</small>` : ""}</div>
      <div class="stock-buttons">
        ${manages() ? `<button type="button" class="btn primary" data-stock-action="in" data-id="${id}">${icon("plus")} Entrée</button>` : ""}
        <button type="button" class="btn secondary" data-stock-action="out" data-id="${id}">− Sortie</button>
        ${manages() ? `<button type="button" class="btn secondary" data-stock-action="count" data-id="${id}">Corriger (inventaire)</button><button type="button" class="btn secondary" data-stock-action="edit" data-id="${id}">${icon("edit")} Modifier l’article</button>` : ""}
      </div>
      <div class="pj-section-head"><h3>Historique</h3></div>
      <ul class="pj-list stock-history" data-stock-history="${id}"><li class="muted">Chargement…</li></ul>
    </section>`;
  }
  const TYPES = { in: "Entrée", out: "Sortie", adjustment: "Inventaire" };
  async function loadHistory(id) {
    const list = document.querySelector(`[data-stock-history="${CSS.escape(String(id))}"]`);
    if (!list) return;
    try {
      const out = await core().api("stock/" + encodeURIComponent(id) + "/movements");
      const item = itemOf(id);
      list.innerHTML = out.movements.length
        ? out.movements
            .map((m) => {
              const sign = m.quantity > 0 ? "+" : "−";
              return `<li><span class="pj-file-icon">${icon(m.quantity > 0 ? "plus" : "archive")}</span><span class="pj-list-main"><b>${esc(TYPES[m.type] || "Mouvement")} ${sign}${esc(qty(Math.abs(m.quantity)))} ${esc(item?.unit || "")}</b><small>${esc(when(m.at))}${m.who ? " · " + esc(m.who) : ""}${m.project ? " · " + esc(m.project.title || m.project.id) : ""}${m.note ? " · " + esc(m.note) : ""}</small></span></li>`;
            })
            .join("")
        : '<li class="muted">Aucun mouvement pour l’instant.</li>';
    } catch (e) {
      list.innerHTML = `<li class="muted">${esc(e.message)}</li>`;
    }
  }

  // ---- Entry, take-out, count ----
  function jobOptions(company, selected = "") {
    const jobs = live(state().projects)
      .filter((p) => p.company === company && !["Terminé", "Payé", "Archivé"].includes(p.status))
      .sort((a, b) => String(b.start || "").localeCompare(String(a.start || "")));
    return `<option value="">— Aucun —</option>${jobs.map((p) => `<option value="${esc(p.id)}"${String(p.id) === String(selected) ? " selected" : ""}>${esc(p.title || p.id)}</option>`).join("")}`;
  }
  function moveForm(id, type) {
    const r = itemOf(id);
    if (!r) return;
    const titles = { in: "Entrée en stock", out: "Sortie du stock", count: "Corriger le stock (inventaire)" };
    const labels = { in: "Quantité reçue", out: "Quantité sortie", count: "Quantité comptée" };
    const helps = {
      in: "Ce que vous avez reçu ou rapporté : il s’ajoute au stock.",
      out: "Ce que vous prenez : il est retiré du stock. Choisissez le chantier pour le compter dans son coût.",
      count: "Ce que vous avez vraiment compté : le stock est remplacé par ce nombre.",
    };
    core().modal(
      titles[type],
      `<form id="stockMove" class="rp-form" data-id="${esc(id)}" data-type="${type}" novalidate>
        <p class="stock-title"><b>${esc(r.name)}</b><small class="muted">${esc(r.sku || "")} · en stock ${esc(qty(r.stock))} ${esc(r.unit || "")}</small></p>
        <p class="muted">${helps[type]}</p>
        <label>${labels[type]} (${esc(r.unit || "pce")})<input name="quantity" type="number" min="0" step="0.001" inputmode="decimal" required autofocus></label>
        <p class="stock-preview muted" data-stock-preview></p>
        ${type === "out" ? `<label>Pour un chantier ou un dépannage${manages() ? " (facultatif)" : ""}<select name="projectId">${jobOptions(r.company)}</select></label>` : ""}
        <label>Note (facultatif)<input name="note" maxlength="300" placeholder="${type === "in" ? "Ex. livraison Électromatériel" : type === "out" ? "Ex. casse, prêt…" : "Ex. inventaire de fin d’année"}"></label>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-stock-action="back" data-id="${esc(id)}">Retour</button><button type="submit" class="btn primary">Enregistrer</button></div>
      </form>`,
    );
  }
  function preview(form) {
    const r = itemOf(form.dataset.id);
    const out = form.querySelector("[data-stock-preview]");
    if (!r || !out) return;
    const n = Number(form.elements.quantity.value);
    if (!(n >= 0) || form.elements.quantity.value === "") return (out.textContent = "");
    const before = Number(r.stock || 0);
    const after = form.dataset.type === "in" ? before + n : form.dataset.type === "out" ? before - n : n;
    out.textContent = after < 0 ? `Il n’en reste que ${qty(before)} ${r.unit || ""}.` : `Stock : ${qty(before)} → ${qty(Math.round(after * 1000) / 1000)} ${r.unit || ""}`;
    out.classList.toggle("is-error", after < 0);
  }
  async function saveMove(form) {
    const f = new FormData(form);
    const id = form.dataset.id;
    const out = await core().api("stock/" + encodeURIComponent(id) + "/move", {
      type: form.dataset.type,
      quantity: String(f.get("quantity") || ""),
      projectId: String(f.get("projectId") || ""),
      note: String(f.get("note") || ""),
    });
    await core().refresh(false);
    backToItem(id);
    core().toast(`Stock de « ${itemOf(id)?.name || ""} » : ${qty(out.stock)} ${itemOf(id)?.unit || ""}.`);
  }

  // ---- The article changed ----
  function editForm(id) {
    const r = itemOf(id);
    if (!r) return;
    const prices = !!profile().stock_prices;
    const field = (name, label, value, attrs = "") => `<label>${label}<input name="${name}" value="${esc(value ?? "")}" ${attrs}></label>`;
    core().modal(
      "Modifier l’article",
      `<form id="stockEdit" class="rp-form" data-id="${esc(id)}" novalidate>
        ${field("name", "Nom", r.name, 'required maxlength="200"')}
        <div class="rp-grid-2">${field("sku", "Référence", r.sku, 'required maxlength="60"')}${field("category", "Catégorie", r.category, 'maxlength="100"')}</div>
        <div class="rp-grid-2">${field("unit", "Unité", r.unit, 'required maxlength="20" placeholder="pce, m, kg…"')}${field("min", "Stock minimum", r.min ?? 0, 'type="number" min="0" step="0.001" inputmode="decimal"')}</div>
        ${prices ? `<div class="rp-grid-2">${field("buy", "Prix d’achat HT", r.buy ?? 0, 'type="number" min="0" step="0.01" inputmode="decimal"')}${field("sell", "Prix de vente HT", r.sell ?? 0, 'type="number" min="0" step="0.01" inputmode="decimal"')}</div>` : ""}
        <p class="muted">La quantité en stock se change avec « Entrée », « Sortie » ou « Corriger » : chaque changement est gardé dans l’historique.</p>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-stock-action="back" data-id="${esc(id)}">Retour</button><button type="submit" class="btn primary">Enregistrer</button></div>
      </form>`,
    );
  }
  async function saveEdit(form) {
    const f = new FormData(form);
    const payload = { id: form.dataset.id };
    for (const k of ["name", "sku", "category", "unit", "min", "buy", "sell"]) if (f.has(k)) payload[k] = String(f.get(k) ?? "");
    await core().command("inventory.update", payload);
    backToItem(form.dataset.id);
    core().toast("Article enregistré.");
  }

  // ---- Material for a job or a repair ----
  function materialForm(projectId, back = "") {
    const p = projectOf(projectId);
    if (!p) return;
    const items = live(state().inventory)
      .filter((x) => x.company === p.company)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "fr"));
    const options = items.map((x) => `<option value="${esc(x.id)}" data-search="${esc(`${x.name} ${x.sku || ""} ${x.category || ""}`.toLowerCase())}"${Number(x.stock) > 0 ? "" : " disabled"}>${esc(x.name)}${x.sku ? " · " + esc(x.sku) : ""} — reste ${esc(qty(x.stock))} ${esc(x.unit || "")}</option>`).join("");
    core().modal(
      "Ajouter du matériel",
      `<form id="projectMaterial" class="rp-form" data-project="${esc(p.id)}" data-back="${esc(back)}" novalidate>
        <p class="stock-title"><b>${esc(p.title || p.id)}</b></p>
        <div class="stock-switch" role="radiogroup" aria-label="D’où vient le matériel">
          <label><input type="radio" name="source" value="stock" checked> Du stock</label>
          ${buys() ? '<label><input type="radio" name="source" value="purchase"> Acheté pour ce travail</label>' : ""}
        </div>
        <div data-source-part="stock">
          ${items.length ? `<label>Chercher<input type="search" data-material-filter placeholder="Nom, référence…" autocomplete="off"></label><label>Article<select name="inventoryId" size="6">${options}</select></label>` : '<p class="muted">Aucun article dans le stock de cette entreprise : ajoutez-le d’abord dans Matériel.</p>'}
        </div>
        <div data-source-part="purchase" hidden>
          <label>Ce qui a été acheté<input name="name" maxlength="200" placeholder="Ex. Disjoncteur différentiel 40 A"></label>
          <div class="rp-grid-2"><label>Fournisseur<input name="supplier" maxlength="120" placeholder="Ex. Électromatériel, Hornbach…"></label><label>TVA %<input name="vatRate" type="number" min="0" max="30" step="0.1" value="8.1" inputmode="decimal"></label></div>
          <div class="rp-grid-2"><label>Unité<input name="unit" maxlength="20" value="pce"></label><label>Prix d’achat HT par unité<input name="cost" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Ex. 85"></label></div>
          <p class="muted">Enregistré aussi comme achat du chantier (le ticket peut être ajouté avec « Achat »).</p>
        </div>
        <label>Quantité<input name="quantity" type="number" min="0" step="0.001" value="1" inputmode="decimal" required></label>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-stock-action="back-project" data-id="${esc(p.id)}">Retour</button><button type="submit" class="btn primary">Ajouter</button></div>
      </form>`,
    );
  }
  async function saveMaterial(form) {
    const f = new FormData(form);
    const source = String(f.get("source") || "stock");
    const id = form.dataset.project;
    const body = { source, quantity: String(f.get("quantity") || "") };
    if (source === "stock") {
      body.inventoryId = String(f.get("inventoryId") || "");
      if (!body.inventoryId) throw new Error("Choisissez l’article dans la liste.");
    } else for (const k of ["name", "supplier", "vatRate", "unit", "cost"]) body[k] = String(f.get(k) ?? "");
    const out = await core().api("stock/project/" + encodeURIComponent(id) + "/material", body);
    await core().refresh(false);
    await openJob(id);
    core().toast(`Ajouté : ${qty(out.item.quantity)} ${out.item.unit || ""} ${out.item.name}.`);
  }
  async function removeMaterial(projectId, itemId) {
    if (!confirm("Retirer cette ligne ? Le matériel du stock y retourne ; un achat est supprimé.")) return;
    const res = await core().authFetch("/api/stock/project/" + encodeURIComponent(projectId) + "/material/" + encodeURIComponent(itemId), { method: "DELETE" });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "Retrait impossible.");
    await core().refresh(false);
    await openJob(projectId);
    core().toast("Ligne retirée.");
  }
  // Back to the job's sheet: a repair on its report, another job on « Heures & achats ».
  function openJob(id) {
    const p = projectOf(id);
    return window.SGOProSuite?.openProject?.(id, p?.kind === "repair" ? "repair" : "work");
  }
  // The material of a repair, in its report.
  function repairItems(p) {
    const items = p.repair?.items || [];
    const canRemove = (it) => it.source === "stock" || buys();
    return `<div class="rp-items">
      <div class="rp-items-head"><b>Matériel utilisé</b><button type="button" class="btn secondary" data-stock-action="material" data-id="${esc(p.id)}">${icon("plus")} Ajouter du matériel</button></div>
      ${
        items.length
          ? `<ul class="pj-list">${items
              .map(
                (it) =>
                  `<li><span class="pj-file-icon">${icon(it.source === "stock" ? "archive" : "receipt")}</span><span class="pj-list-main"><b>${esc(qty(it.quantity))} ${esc(it.unit || "")} — ${esc(it.name)}</b><small>${it.source === "stock" ? "Du stock" : "Acheté" + (it.supplier ? " · " + esc(it.supplier) : "")}${it.cost !== undefined && buys() ? " · achat " + esc(money(it.cost)) : ""}</small></span>${canRemove(it) ? `<span class="pj-list-actions"><button type="button" class="pj-icon-btn" data-stock-action="material-remove" data-id="${esc(p.id)}" data-item="${esc(it.id)}" title="Retirer" aria-label="Retirer ${esc(it.name)}">${icon("trash")}</button></span>` : ""}</li>`,
              )
              .join("")}</ul>`
          : '<p class="muted">Rien pour l’instant : ajoutez ce que vous prenez du stock ou ce que vous avez acheté.</p>'
      }
    </div>`;
  }

  // ---- Events ----
  document.addEventListener("click", async (event) => {
    const b = event.target.closest("[data-stock-action]");
    if (!b) return;
    const action = b.dataset.stockAction;
    try {
      if (["in", "out", "count"].includes(action)) moveForm(b.dataset.id, action);
      else if (action === "edit") editForm(b.dataset.id);
      else if (action === "back") backToItem(b.dataset.id);
      else if (action === "back-project") await openJob(b.dataset.id);
      else if (action === "material") {
        // What was typed in the repair's report is kept.
        await window.SGORepair?.saveOpenReport?.();
        materialForm(b.dataset.id);
      }
      else if (action === "material-remove") await removeMaterial(b.dataset.id, b.dataset.item);
    } catch (e) {
      core().notice(e.message);
    }
  });
  document.addEventListener("input", (event) => {
    const form = event.target.closest?.("#stockMove, #stockEdit, #projectMaterial");
    if (!form) return;
    const error = form.querySelector(".error");
    if (error) error.textContent = "";
    if (form.id === "stockMove" && event.target.name === "quantity") preview(form);
    if (event.target.matches("[data-material-filter]")) {
      const q = event.target.value.trim().toLowerCase();
      const select = form.querySelector("[name=inventoryId]");
      for (const o of select.options) o.hidden = !!q && !String(o.dataset.search || "").includes(q);
      const first = [...select.options].find((o) => !o.hidden && !o.disabled);
      if (first && (select.selectedOptions[0]?.hidden || !select.value)) select.value = first.value;
    }
  });
  document.addEventListener("change", (event) => {
    const form = event.target.closest?.("#projectMaterial");
    if (form && event.target.name === "source")
      for (const part of form.querySelectorAll("[data-source-part]")) part.hidden = part.dataset.sourcePart !== event.target.value;
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!["stockMove", "stockEdit", "projectMaterial"].includes(form.id)) return;
    event.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    if (submit) submit.disabled = true;
    try {
      if (form.id === "stockMove") await saveMove(form);
      else if (form.id === "stockEdit") await saveEdit(form);
      else await saveMaterial(form);
    } catch (e) {
      showError(form, e);
    } finally {
      if (submit?.isConnected) submit.disabled = false;
    }
  });

  window.SGOStock = { block, loadHistory, materialForm, repairItems };
})();
