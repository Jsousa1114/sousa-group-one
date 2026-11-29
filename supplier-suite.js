"use strict";
// « Fournisseurs »: find a product (wholesalers' catalogues, own stock, prices noted in stores),
// manage the catalogues, and the address book of suppliers.
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core().esc(String(v ?? ""));
  const api = (path, body) => core().api("suppliers/" + path, body);
  const icon = (name) => window.SGOIcon?.(name) || "";
  const money = (n) =>
    Number(n).toLocaleString("fr-CH", {
      style: "currency",
      currency: "CHF",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  // Centimes, except for very small unit prices (cable per metre, screws…).
  const unitMoney = (n) =>
    Number(n).toLocaleString("fr-CH", {
      style: "currency",
      currency: "CHF",
      minimumFractionDigits: 2,
      maximumFractionDigits: Math.abs(Number(n)) < 1 ? 4 : 2,
    });
  const day = (v) => (v ? new Date(String(v).length === 10 ? v + "T12:00:00" : v).toLocaleDateString("fr-CH") : "");
  const countArticles = (n) => `${Number(n).toLocaleString("fr-CH")} article${n > 1 ? "s" : ""}`;
  const UNIT = { pcs: "pièce", m: "mètre", kg: "kg", l: "litre" };
  const unitName = (u) => UNIT[u] || u || "pièce";
  const soldBy = (u) => ({ pcs: "à la pièce", m: "au mètre", kg: "au kilo", l: "au litre" })[u] || "à la pièce";

  let directory = null,
    chosenCompany = "",
    query = "",
    quantity = 1,
    selectedVendor = "",
    offset = 0,
    tab = "search",
    sequence = 0,
    lastCatalogs = [];
  const everyone = () => [...(directory?.vendors || []), ...(directory?.stores || [])];
  const vendorName = (id) => everyone().find((v) => v.id === id)?.name || id;
  const isStore = (id) => (directory?.stores || []).some((x) => x.id === id);
  const companies = () => (core().getState().companies || []).filter((x) => x.id !== "group");
  const companyName = (id) => companies().find((x) => x.id === id)?.name || id;
  const storeLink = (store, q) => store.search.replace("{q}", encodeURIComponent(q));
  // A link or picture is shown only from the supplier's own site.
  function productMedia(o) {
    const vendor = everyone().find((v) => v.id === o.vendor);
    const safe = (value, image = false) => {
      try {
        const u = new URL(value);
        const hosts = image ? ["elektro-material.ch", "emagpim-1d1da.kxcdn.com"] : vendor?.domains || ["elektro-material.ch"];
        return u.protocol === "https:" && !u.username && !u.password && !u.port && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h)) ? u.href : "";
      } catch {
        return "";
      }
    };
    return { image: safe(o.image_url, true), link: safe(o.produit_url) };
  }

  async function render(host) {
    if (!host) return;
    const current = ++sequence;
    let request = 0;
    const list = companies();
    const selected = core().getCompany?.() || "";
    chosenCompany = list.some((x) => x.id === selected) ? selected : list.length === 1 ? list[0].id : "all";
    host.className = "supplier-suite sp";
    host.innerHTML = `<section class="card sp-card">
      <div class="sp-head">
        <div><h2>Trouver un produit</h2><p class="muted">Catalogues de vos grossistes, votre stock et les prix notés en magasin, au même endroit.</p></div>
        <label class="sp-company">Entreprise<select id="supplierCompany">${list.length > 1 ? `<option value="all" ${chosenCompany === "all" ? "selected" : ""}>Toutes les entreprises</option>` : ""}${list.map((x) => `<option value="${esc(x.id)}" ${chosenCompany === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
      </div>
      <div class="sp-tabs" role="tablist" aria-label="Fournisseurs">
        <button type="button" role="tab" data-sp-tab="search">${icon("search")}<span>Rechercher</span></button>
        <button type="button" role="tab" data-sp-tab="catalogs">${icon("folder")}<span>Catalogues & prix</span></button>
        <button type="button" role="tab" data-sp-tab="contacts">${icon("users")}<span>Carnet d’adresses</span></button>
      </div>
      <div data-sp-panel="search">
        <form id="supplierSearch" class="sp-search" role="search">
          <div class="sp-search-bar">${icon("search")}<input name="q" value="${esc(query)}" maxlength="200" autocomplete="off" aria-label="Produit, référence, EAN ou numéro E" placeholder="Ex. câble 3x1.5, prise T13, disjoncteur C16, numéro E…"><button class="btn primary" type="submit">Rechercher</button></div>
          <div class="sp-filters">
            <label>Où chercher<select name="vendor"><option value="">Partout</option><optgroup label="Grossistes"><option value="em">Electro-Matériel</option><option value="sonepar">Sonepar Suisse</option><option value="otto-fischer">Otto Fischer</option></optgroup><optgroup label="Prix notés en magasin"><option value="obi">OBI</option><option value="hornbach">Hornbach</option><option value="digitec">Digitec</option><option value="galaxus">Galaxus</option></optgroup></select></label>
            <label>Quantité<input name="quantity" type="number" min="0.001" step="any" max="10000000" value="${esc(quantity)}" required></label>
          </div>
        </form>
        <p id="supplierSearchHelp" class="sp-help-line" role="status"></p>
        <div id="supplierStoreSearch" class="supplier-store-search"></div>
        <div id="supplierResults" aria-live="polite"></div>
      </div>
      <div data-sp-panel="catalogs" hidden>
        <div class="sp-section-head"><h3>Grossistes</h3><span class="muted">Fichier d’articles avec vos prix nets</span></div>
        <div id="supplierDirectory" class="sp-rows"><p class="muted">Chargement…</p></div>
        <details class="sp-explain"><summary>Où trouver le fichier de mon grossiste ?</summary><p>Dans votre compte client sur le site du grossiste (rubrique « téléchargement de données », « liste de prix », « Datanorm » ou « export »), ou demandez-le à votre conseiller : Excel, CSV, Datanorm et BMEcat sont acceptés. Réimportez le nouveau fichier pour mettre les prix à jour : l’application vous montre ensuite les prix qui ont changé.</p><p>La connexion au site du grossiste se fait dans un nouvel onglet ; vos mots de passe ne passent jamais par l’application.</p></details>
        <div class="supplier-actions"><button type="button" class="btn" id="supplierEnable">Ajouter les grossistes au carnet d’adresses</button><button type="button" class="btn" id="supplierTemplate">Modèle CSV</button></div>
        <div class="sp-section-head"><h3>Magasins</h3><span class="muted">Sans fichier : recherche sur leur site et prix notés</span></div>
        <div id="supplierStores" class="sp-rows"></div>
      </div>
      <p id="supplierStatus" class="sp-status" role="status"></p>
    </section>`;
    const status = (message) => {
      if (host.isConnected) host.querySelector("#supplierStatus").textContent = message;
    };
    // The address book is the table the page shows after this block.
    const contactParts = () => {
      const out = [];
      for (let n = host.nextElementSibling; n; n = n.nextElementSibling) out.push(n);
      // « Ajouter » and « Exporter CSV » of the page header belong to the address book.
      const head = host.previousElementSibling;
      if (head?.classList.contains("section-head")) out.push(...head.querySelectorAll(".actions, .head-more"));
      return out;
    };
    const showTab = (next) => {
      tab = next;
      host.querySelectorAll("[data-sp-tab]").forEach((b) => {
        b.classList.toggle("active", b.dataset.spTab === tab);
        b.setAttribute("aria-selected", b.dataset.spTab === tab ? "true" : "false");
      });
      host.querySelectorAll("[data-sp-panel]").forEach((p) => (p.hidden = p.dataset.spPanel !== tab));
      for (const n of contactParts()) n.classList.toggle("sp-hidden", tab !== "contacts");
    };
    host.querySelectorAll("[data-sp-tab]").forEach((b) => (b.onclick = () => showTab(b.dataset.spTab)));
    showTab(tab);
    host.querySelector("#supplierCompany").onchange = (e) => {
      chosenCompany = e.target.value;
      offset = 0;
      core().setCompany(chosenCompany === "all" ? "" : chosenCompany);
    };
    host.querySelector('#supplierSearch [name="vendor"]').value = selectedVendor;
    host.querySelector("#supplierSearch").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      query = String(f.get("q") || "").trim();
      quantity = Number(f.get("quantity")) || 1;
      selectedVendor = String(f.get("vendor") || "");
      offset = 0;
      await load();
    };
    host.querySelector("#supplierEnable").onclick = async (e) => {
      const target = chosenCompany === "all" ? list[0]?.id : chosenCompany;
      if (!target) return status("Choisissez une entreprise.");
      e.target.disabled = true;
      try {
        const out = await api("enable", { company: target });
        await core().refresh();
        core().toast(out.added ? `${out.added} fournisseur(s) ajouté(s).` : "Les grossistes sont déjà dans le carnet d’adresses.");
      } catch (error) {
        status(error.message);
      } finally {
        e.target.disabled = false;
      }
    };
    try {
      directory = await api("directory");
    } catch (error) {
      status(error.message);
      return;
    }
    if (current !== sequence || !host.isConnected) return;
    host.querySelector("#supplierTemplate").onclick = () => {
      const blob = new Blob(["﻿" + directory.headers.join(";") + "\r\n"], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "modele-tarifs-fournisseurs.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    renderCatalogs();

    function renderCatalogs() {
      const byVendor = (id) => lastCatalogs.filter((x) => x.vendor === id && x.count);
      const statusOf = (id) => {
        const rows = byVendor(id);
        if (!rows.length) return isStore(id) ? "Aucun prix noté" : "Aucun catalogue importé";
        const total = rows.reduce((t, x) => t + x.count, 0);
        if (isStore(id)) return `${total.toLocaleString("fr-CH")} prix noté${total > 1 ? "s" : ""}`;
        const latest = rows.map((x) => x.importedAt).sort().pop();
        return `${countArticles(total)} · mis à jour le ${day(latest)}${rows.length > 1 || chosenCompany === "all" ? ` · ${rows.map((x) => companyName(x.company)).join(", ")}` : ""}`;
      };
      const changesOf = (id) =>
        byVendor(id)
          .filter((x) => x.lastChanges)
          .map((x) => {
            const c = x.lastChanges;
            const parts = [c.up ? `${c.up.toLocaleString("fr-CH")} hausse${c.up > 1 ? "s" : ""}` : "", c.down ? `${c.down.toLocaleString("fr-CH")} baisse${c.down > 1 ? "s" : ""}` : "", c.added ? `${c.added.toLocaleString("fr-CH")} nouveau${c.added > 1 ? "x" : ""}` : "", c.removed ? `${c.removed.toLocaleString("fr-CH")} retiré${c.removed > 1 ? "s" : ""}` : ""].filter(Boolean);
            return `<button type="button" class="link-btn sp-changes" data-price-changes="${esc(id)}" data-company="${esc(x.company)}">${parts.length ? "Dernière mise à jour : " + parts.join(", ") : "Aucun prix changé à la dernière mise à jour"}${chosenCompany === "all" ? ` (${esc(companyName(x.company))})` : ""}</button>`;
          })
          .join("");
      const monogram = (id) => (id === "em" ? "EM" : id === "sonepar" ? "S" : id === "otto-fischer" ? "OF" : String(id).slice(0, 2).toUpperCase());
      host.querySelector("#supplierDirectory").innerHTML = directory.vendors
        .map(
          (v) =>
            `<article class="supplier-vendor sp-row"><span class="supplier-monogram" aria-hidden="true">${esc(monogram(v.id))}</span><div class="sp-row-main"><h4>${esc(v.name)}</h4><p data-vendor-status="${esc(v.id)}">${esc(statusOf(v.id))}</p>${changesOf(v.id)}</div><div class="sp-row-actions"><button type="button" class="btn primary" data-import="${esc(v.id)}">Importer le catalogue</button><a class="btn" data-supplier-login="${esc(v.id)}" href="${esc(v.loginUrl || v.url)}" target="_blank" rel="noopener noreferrer" title="${esc(v.loginHelp || "")}">Mon compte ↗</a></div></article>`,
        )
        .join("");
      host.querySelector("#supplierStores").innerHTML = (directory.stores || [])
        .map(
          (v) =>
            `<article class="supplier-store sp-row"><span class="supplier-monogram sp-store-mark" aria-hidden="true">${esc(monogram(v.id))}</span><div class="sp-row-main"><h4>${esc(v.name)}</h4><p data-vendor-status="${esc(v.id)}">${esc(statusOf(v.id))}</p></div><div class="sp-row-actions"><button type="button" class="btn" data-note-price="${esc(v.id)}">Noter un prix</button><a class="btn" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Site ↗</a></div></article>`,
        )
        .join("");
      const catalogTab = host.querySelector('[data-sp-tab="catalogs"] span');
      const loaded = directory.vendors.filter((v) => byVendor(v.id).length).length;
      if (catalogTab) catalogTab.textContent = `Catalogues & prix${loaded ? ` (${loaded}/${directory.vendors.length})` : ""}`;
      host.querySelectorAll("[data-import]").forEach((button) => {
        button.onclick = () =>
          importForm(
            directory.vendors.find((v) => v.id === button.dataset.import),
            chosenCompany,
            load,
          );
      });
      host.querySelectorAll("[data-note-price]").forEach((button) => {
        button.onclick = () => noteForm(button.dataset.notePrice, chosenCompany, load, query);
      });
      host.querySelectorAll("[data-price-changes]").forEach((button) => {
        button.onclick = () => changesModal(button.dataset.priceChanges, button.dataset.company);
      });
    }

    function storeRow() {
      const stores = directory.stores || [];
      const box = host.querySelector("#supplierStoreSearch");
      if (!box) return;
      box.hidden = !stores.length;
      box.innerHTML = query
        ? `<span>Chercher « ${esc(query)} » aussi en ligne :</span>${stores.map((v) => `<a class="btn" href="${esc(storeLink(v, query))}" target="_blank" rel="noopener noreferrer">${esc(v.name)} ↗</a>`).join("")}`
        : `<span>Magasins en ligne :</span>${stores.map((v) => `<a class="btn" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(v.name)} ↗</a>`).join("")}`;
    }
    function offerRow(o, g, many) {
      const best = g.comparable && !o.stale && !o.expired && !o.notes_prix && o.total !== null && o.total === g.bestTotal;
      const { link } = productMedia(o);
      return `<li class="sp-offer${best ? " supplier-best" : ""}"><div class="sp-offer-vendor"><strong>${esc(vendorName(o.vendor))}</strong>${many ? `<small>${esc(companyName(o.company))}</small>` : ""}${best ? '<span class="sp-best">Meilleur prix</span>' : ""}</div><div class="sp-offer-price"><b>${unitMoney(o.unitPrice)}</b><small>par ${esc(unitName(o.unite))}${o.prix_pour > 1 ? ` · ${unitMoney(o.prix_chf_ht)} les ${esc(o.prix_pour)}` : ""}</small></div><div class="sp-offer-total"><b>${o.total === null ? "—" : money(o.total)}</b><small>${o.ordered === null ? "conditionnement à confirmer" : `pour ${esc(o.ordered)} ${esc(o.unite)}${o.conditionnement > 1 ? ` (lot de ${esc(o.conditionnement)})` : ""}`}</small></div><div class="sp-offer-meta"><small>${esc(day(o.date_prix))}${o.expired ? " · expiré" : o.stale ? " · à confirmer" : ""} · ${o.type_prix === "net" ? "prix net" : "prix public"}${isStore(o.vendor) ? " · noté en magasin, hors TVA" : ""}</small>${o.notes_prix ? `<small class="supplier-price-note">${esc(o.notes_prix)}</small>` : ""}<span class="sp-offer-links">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Voir chez ${esc(vendorName(o.vendor))} ↗</a>` : ""}${isStore(o.vendor) ? `<button type="button" class="link-btn" data-note-delete="${esc(o.vendor)}" data-reference="${esc(o.reference)}" data-company="${esc(o.company)}">Supprimer ce prix</button>` : ""}</span></div></li>`;
    }
    function productCard(g, many) {
      const first = g.offers[0] || {};
      const media = g.offers.map(productMedia).find((m) => m.image);
      const ids = [first.reference ? "Réf. " + first.reference : "", first.ean ? "EAN " + first.ean.replace(/^0+(?=\d{13})/, "") : "", first.numero_e ? "N° E " + first.numero_e : ""].filter(Boolean);
      return `<article class="sp-product supplier-comparison"><div class="sp-product-media">${media ? `<img class="supplier-product-image" src="${esc(media.image)}" alt="${esc(first.designation)}" loading="lazy" referrerpolicy="no-referrer" width="88" height="88">` : `<span class="supplier-no-image" aria-hidden="true">${icon("archive")}</span>`}</div><div class="sp-product-main"><h4>${esc(first.designation)}</h4><p class="sp-ids">${ids.map(esc).join(" · ")}${ids.length ? " · " : ""}vendu ${esc(soldBy(g.unit))}</p><ul class="sp-offers">${g.offers.map((o) => offerRow(o, g, many)).join("")}</ul></div></article>`;
    }
    function stockCard(x, many) {
      const low = x.min && x.stock <= x.min;
      return `<li class="sp-stock-item"><span class="pj-file-icon">${icon("archive")}</span><div class="sp-row-main"><b>${esc(x.name)}</b><small>${[x.sku ? "Réf. " + x.sku : "", many ? companyName(x.company) : ""].filter(Boolean).map(esc).join(" · ")}</small></div><div class="sp-stock-qty${low ? " low" : ""}"><b>${esc(x.stock)} ${esc(x.unit)}</b><small>${low ? "stock bas" : "en stock"}</small></div><div class="sp-stock-price"><b>${x.buy ? money(x.buy) : "—"}</b><small>prix d’achat</small></div></li>`;
    }

    async function load() {
      const id = ++request;
      const results = host.querySelector("#supplierResults");
      const help = host.querySelector("#supplierSearchHelp");
      storeRow();
      results.innerHTML = `<p class="muted">${query ? "Recherche…" : "Chargement…"}</p>`;
      help.textContent = "";
      try {
        const out = await api(
          "catalog?" +
            new URLSearchParams({
              company: chosenCompany || "all",
              q: query,
              quantity: String(quantity),
              vendor: selectedVendor,
              offset: String(offset),
            }),
        );
        if (id !== request || !host.isConnected) return;
        lastCatalogs = out.catalogs || [];
        renderCatalogs();
        const many = (out.companies || []).length > 1;
        const imported = lastCatalogs.filter((x) => x.count && !isStore(x.vendor)).reduce((t, x) => t + x.count, 0);
        help.textContent = query
          ? out.search?.mode === "ai" && out.search.alternatives?.length
            ? "Recherche élargie par l’assistant : " + out.search.alternatives.join(" · ")
            : imported
              ? `Recherche dans ${countArticles(imported)} des grossistes, votre stock et vos prix notés.`
              : "Recherche dans votre stock et vos prix notés."
          : imported
            ? `${countArticles(imported)} de grossistes disponibles. Tapez ce que vous cherchez.`
            : "";
        const stock = out.stock || [];
        const groups = out.groups || [];
        const noCatalog = !imported;
        const importHint = noCatalog
          ? `<div class="sp-empty-catalog">${icon("folder")}<div><b>Aucun catalogue de grossiste importé pour l’instant.</b><p>La recherche ne trouve donc que votre stock et les prix notés en magasin. Importez le fichier d’articles d’Electro-Matériel, Sonepar ou Otto Fischer pour chercher dans tous leurs produits.</p><button type="button" class="btn primary" data-go-catalogs>Importer un catalogue</button></div></div>`
          : "";
        const parts = [];
        if (stock.length) parts.push(`<section class="sp-block"><h3>Dans votre stock</h3><ul class="sp-stock">${stock.map((x) => stockCard(x, many)).join("")}</ul></section>`);
        if (groups.length)
          parts.push(
            `<section class="sp-block"><h3>${query ? "Chez vos fournisseurs" : "Articles de vos catalogues"}</h3>${out.totalGroups > 200 ? `<p class="muted">${(offset + 1).toLocaleString("fr-CH")}–${(offset + groups.length).toLocaleString("fr-CH")} sur ${Number(out.totalGroups).toLocaleString("fr-CH")}</p>` : ""}${groups.map((g) => productCard(g, many)).join("")}</section>`,
          );
        results.innerHTML =
          importHint +
          (parts.join("") ||
            (query
              ? `<div class="sp-nothing">${icon("search")}<p><b>Rien trouvé pour « ${esc(query)} ».</b> Essayez un mot plus court (« prise » plutôt que « prises encastrées »), une référence ou un numéro E, ou cherchez dans les magasins en ligne ci-dessus.</p></div>`
              : noCatalog
                ? ""
                : ""));
        results.querySelector("[data-go-catalogs]")?.addEventListener("click", () => showTab("catalogs"));
        results.querySelectorAll("[data-note-delete]").forEach((button) => {
          button.onclick = async () => {
            if (!confirm("Supprimer ce prix noté ?")) return;
            try {
              await api("store-price/delete", { company: button.dataset.company, store: button.dataset.noteDelete, reference: button.dataset.reference });
              core().toast("Prix supprimé.");
              await load();
            } catch (error) {
              status(error.message);
            }
          };
        });
        results.querySelectorAll(".supplier-product-image").forEach((img) => {
          img.onerror = () => {
            const placeholder = document.createElement("span");
            placeholder.className = "supplier-no-image";
            placeholder.innerHTML = icon("archive");
            img.replaceWith(placeholder);
          };
          if (img.complete && !img.naturalWidth) img.onerror();
        });
        if (offset || out.nextOffset != null) {
          const nav = document.createElement("nav");
          nav.className = "supplier-actions";
          nav.setAttribute("aria-label", "Pages du catalogue");
          for (const [label, next] of [
            ["Précédent", offset ? Math.max(0, offset - 200) : null],
            ["Suivant", out.nextOffset],
          ]) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn";
            button.textContent = label;
            button.disabled = next == null;
            button.onclick = async () => {
              offset = next;
              await load();
              host.querySelector("#supplierResults")?.scrollIntoView({ block: "start" });
            };
            nav.append(button);
          }
          results.append(nav);
        }
      } catch (error) {
        if (id === request && host.isConnected) results.innerHTML = `<p class="error">${esc(error.message)}</p>`;
      }
    }
    await load();
  }

  // A company to work on: the one chosen, or asked in the form when « all » are shown.
  const companyField = (company) =>
    company && company !== "all"
      ? ""
      : `<label>Entreprise<select name="company" required>${companies()
          .map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`)
          .join("")}</select></label>`;
  const formCompany = (form, company) => (company && company !== "all" ? company : form.elements.company?.value || "");

  // ---- Import of a whole catalogue: read here, sent in parts, then it replaces the previous one ----
  const P = () => window.SGOSupplierParse;
  function importForm(vendor, company, reload) {
    core().modal(
      "Importer le catalogue · " + vendor.name,
      `<form id="supplierImportForm" class="supplier-import"><p>L’import remplace tous les articles précédemment importés pour ce fournisseur et cette entreprise, une fois le fichier entièrement envoyé. Rien ne change si vous annulez. Les prix qui ont changé vous sont montrés à la fin.</p><p class="muted">Fichiers acceptés : Excel (.xlsx), CSV ou texte, Datanorm (vous pouvez choisir ensemble les fichiers DATANORM et DATPREIS), BMEcat (.xml). Les colonnes sont reconnues automatiquement ; vous pouvez les corriger avant l’import.</p>${companyField(company)}<label>Fichier(s) du fournisseur<input name="file" type="file" multiple required></label><label>Source du tarif<input name="source" maxlength="200" required placeholder="Ex. Liste de prix EM novembre 2026"></label><button class="btn primary" type="submit">Vérifier le fichier</button><div id="supplierPreview" role="status"></div><div class="supplier-import-actions"><button class="btn primary" type="button" id="supplierConfirm" disabled>Importer</button></div></form>`,
    );
    const form = document.querySelector("#supplierImportForm"),
      preview = form.querySelector("#supplierPreview"),
      confirm = form.querySelector("#supplierConfirm");
    let parsed = null,
      articles = null;
    const reset = (message) => {
      articles = null;
      confirm.disabled = true;
      confirm.textContent = "Importer";
      if (message) preview.textContent = message;
    };
    form.elements.file.onchange = () => {
      parsed = null;
      const file = form.elements.file.files[0];
      if (file && !form.elements.source.value) form.elements.source.value = `${file.name} · ${new Date().toLocaleDateString("fr-CH")}`;
      reset("Fichier choisi : cliquez sur « Vérifier le fichier ».");
    };
    form.elements.source.oninput = () => {
      if (articles) confirm.disabled = !form.elements.source.value.trim();
    };
    const show = () => {
      const list = articles || [];
      const priced = list.filter((x) => x.reference && Number(x.prix_chf_ht) > 0);
      const missing = list.length - priced.length;
      const mapping = parsed.needsMapping
        ? `<details class="supplier-mapping" open><summary>Colonnes reconnues (${esc(parsed.format)})</summary><div class="supplier-mapping-grid">${P()
            .FIELDS.map(
              (f) =>
                `<label>${esc(P().LABELS[f])}<select data-map="${f}"><option value="">—</option>${parsed.header.map((h, i) => `<option value="${i}" ${String(parsed.mapping[f]) === String(i) ? "selected" : ""}>${esc(h || "Colonne " + (i + 1))}</option>`).join("")}</select></label>`,
            )
            .join("")}<label>Les prix sont<select data-price-type><option value="net" ${parsed.priceType === "net" ? "selected" : ""}>vos prix nets</option><option value="public" ${parsed.priceType === "public" ? "selected" : ""}>des prix publics (catalogue)</option></select></label></div></details>`
        : `<p class="muted">Format reconnu : ${esc(parsed.format)}.</p>`;
      preview.innerHTML = `${mapping}<p><strong>${countArticles(priced.length)} prêt${priced.length > 1 ? "s" : ""} à importer.</strong>${missing ? ` ${missing.toLocaleString("fr-CH")} ligne${missing > 1 ? "s" : ""} sans référence ou sans prix seront ignorées.` : ""} ${priced.filter((x) => !x.ean && !x.numero_e).length.toLocaleString("fr-CH")} sans EAN ni numéro E (pas de comparaison entre grossistes pour ceux-là).</p>${
        priced.length
          ? `<div class="supplier-table"><table><thead><tr><th>Référence</th><th>Désignation</th><th>EAN / n° E</th><th>Prix HT</th><th>Unité</th></tr></thead><tbody>${priced
              .slice(0, 8)
              .map((x) => `<tr><td>${esc(x.reference)}</td><td>${esc(x.designation)}</td><td>${esc(x.ean || x.numero_e || "—")}</td><td>${unitMoney(x.prix_chf_ht)}${x.prix_pour > 1 ? ` pour ${esc(x.prix_pour)}` : ""}</td><td>${esc(x.unite || "pcs")}</td></tr>`)
              .join("")}</tbody></table></div>`
          : '<p class="error">Aucun article avec une référence et un prix : vérifiez les colonnes ci-dessus.</p>'
      }`;
      preview.querySelectorAll("[data-map], [data-price-type]").forEach((select) => {
        select.onchange = () => {
          if (select.dataset.map) parsed.mapping[select.dataset.map] = select.value === "" ? undefined : Number(select.value);
          else parsed.priceType = select.value;
          articles = P().fromTable(parsed.rows, parsed.mapping, parsed.priceType);
          show();
        };
      });
      confirm.disabled = !priced.length || !form.elements.source.value.trim();
      confirm.textContent = priced.length ? `Importer ${countArticles(priced.length)}` : "Importer";
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      reset("Lecture du fichier…");
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      try {
        if (!P()) throw new Error("Lecteur de fichiers indisponible : rechargez la page.");
        parsed = await P().readFiles(form.elements.file.files);
        articles = parsed.articles || P().fromTable(parsed.rows, parsed.mapping, parsed.priceType);
        show();
      } catch (error) {
        reset(error.message);
      } finally {
        button.disabled = false;
      }
    };
    confirm.onclick = async () => {
      const list = (articles || []).filter((x) => x.reference && Number(x.prix_chf_ht) > 0);
      if (!list.length) return;
      const source = form.elements.source.value.trim();
      const target = formCompany(form, company);
      if (!source) return (preview.textContent = "Indiquez la source du tarif.");
      if (!target) return (preview.textContent = "Choisissez l’entreprise.");
      confirm.disabled = true;
      form.querySelector('[type="submit"]').disabled = true;
      const progress = document.createElement("div");
      progress.className = "supplier-progress";
      progress.innerHTML = `<progress max="${list.length}" value="0"></progress><span>Envoi : 0 / ${list.length.toLocaleString("fr-CH")}</span>`;
      preview.append(progress);
      let importId = "";
      const reasons = {};
      let skipped = 0;
      try {
        ({ importId } = await api("import/start", { company: target, vendor: vendor.id, source }));
        for (let i = 0; i < list.length; i += 2000) {
          const part = list.slice(i, i + 2000).map((x) => ({ ...x, prix_chf_ht: Number(x.prix_chf_ht), prix_pour: Number.isFinite(x.prix_pour) ? x.prix_pour : null, conditionnement: Number.isFinite(x.conditionnement) ? x.conditionnement : null }));
          const out = await api("import/rows", { company: target, importId, rows: part });
          skipped += out.skipped;
          for (const [k, n] of Object.entries(out.reasons || {})) reasons[k] = (reasons[k] || 0) + n;
          const done = Math.min(list.length, i + part.length);
          progress.querySelector("progress").value = done;
          progress.querySelector("span").textContent = `Envoi : ${done.toLocaleString("fr-CH")} / ${list.length.toLocaleString("fr-CH")}`;
        }
        const out = await api("import/finish", { company: target, importId });
        const c = out.changes;
        core().closeModal(true);
        core().toast(
          `${countArticles(out.count)} importé${out.count > 1 ? "s" : ""}${skipped ? `, ${skipped} ignoré${skipped > 1 ? "s" : ""} (${Object.entries(reasons).map(([k, n]) => `${n} ${k}`).join(", ")})` : ""}.${c ? ` Prix changés : ${c.up} hausse${c.up > 1 ? "s" : ""}, ${c.down} baisse${c.down > 1 ? "s" : ""}.` : ""}`,
        );
        await reload();
        if (c && c.up + c.down) changesModal(vendor.id, target);
      } catch (error) {
        if (importId) await api("import/cancel", { company: target, importId }).catch(() => {});
        progress.remove();
        preview.insertAdjacentHTML("beforeend", `<p class="error">${esc(error.message)} Rien n’a été remplacé.</p>`);
        confirm.disabled = false;
        form.querySelector('[type="submit"]').disabled = false;
      }
    };
  }
  // ---- The prices that changed at the last import ----
  async function changesModal(vendorId, company) {
    core().modal("Changements de prix · " + vendorName(vendorId), '<p class="muted">Chargement…</p>');
    try {
      const out = await api("price-changes?" + new URLSearchParams({ company, vendor: vendorId }));
      const c = out.changes;
      const body = document.getElementById("modalBody");
      if (!c) return (body.innerHTML = '<p class="muted">Pas encore de comparaison : elle apparaît à partir du deuxième import de ce catalogue.</p>');
      const pct = (r) => (r.old_price ? ((r.new_price - r.old_price) / r.old_price) * 100 : 0);
      body.innerHTML = `<div class="sp-changes-summary"><span class="status warning">${c.up.toLocaleString("fr-CH")} hausse${c.up > 1 ? "s" : ""}</span><span class="status ok">${c.down.toLocaleString("fr-CH")} baisse${c.down > 1 ? "s" : ""}</span><span class="status neutral">${c.added.toLocaleString("fr-CH")} nouveau${c.added > 1 ? "x" : ""}</span><span class="status neutral">${c.removed.toLocaleString("fr-CH")} retiré${c.removed > 1 ? "s" : ""}</span><span class="muted">Import du ${esc(day(c.at))}</span></div>${
        out.rows.length
          ? `<div class="supplier-table"><table><thead><tr><th>Article</th><th>Avant</th><th>Maintenant</th><th>Écart</th></tr></thead><tbody>${out.rows
              .map((r) => {
                const p = pct(r);
                return `<tr><td><b>${esc(r.designation)}</b><br><small>${esc(r.reference)}</small></td><td>${unitMoney(r.old_price)} / ${esc(unitName(r.unite))}</td><td>${unitMoney(r.new_price)}</td><td class="${p > 0 ? "sp-up" : "sp-down"}">${p > 0 ? "+" : ""}${p.toFixed(1)} %</td></tr>`;
              })
              .join("")}</tbody></table></div><p class="muted">Les 300 plus gros écarts, prix par unité hors TVA.</p>`
          : '<p class="muted">Aucun prix n’a changé.</p>'
      }`;
    } catch (error) {
      document.getElementById("modalBody").textContent = error.message;
    }
  }
  // ---- A price seen in a store ----
  function noteForm(storeId, company, reload, query = "") {
    const stores = directory?.stores || [];
    const store = stores.find((x) => x.id === storeId) || stores[0];
    core().modal(
      "Noter un prix · " + store.name,
      `<form id="supplierNoteForm" class="supplier-import">${companyField(company)}<label>Magasin<select name="store">${stores.map((x) => `<option value="${esc(x.id)}" ${x.id === store.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label><label>Désignation<input name="designation" required maxlength="500" value="${esc(query)}" placeholder="Ex. Perceuse-visseuse 18 V"></label><label>Prix affiché CHF (TVA comprise)<input name="priceTtc" type="number" min="0.05" step="0.05" required></label><label>Unité<select name="unite"><option value="pcs">pièce</option><option value="m">mètre</option><option value="kg">kilo</option><option value="l">litre</option></select></label><label>Lien de la page (facultatif)<input name="url" type="url" maxlength="2048" placeholder="https://…"></label><label>Référence ou EAN (facultatif)<input name="reference" maxlength="100"></label><p class="muted">Le prix est enregistré hors TVA (8,1 %) pour être comparé aux tarifs des grossistes.</p><p class="error" id="supplierNoteError" role="alert"></p><div class="supplier-import-actions"><button class="btn primary" type="submit">Enregistrer le prix</button></div></form>`,
    );
    const form = document.querySelector("#supplierNoteForm");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(form));
      const ref = String(v.reference || "").trim();
      try {
        await api("store-price", { company: formCompany(form, company), store: v.store, designation: v.designation, priceTtc: Number(v.priceTtc), unite: v.unite, url: v.url, reference: /^\d{8,14}$/.test(ref) ? "" : ref, ean: /^\d{8,14}$/.test(ref) ? ref : "" });
        core().closeModal(true);
        core().toast("Prix noté.");
        await reload();
      } catch (error) {
        form.querySelector("#supplierNoteError").textContent = error.message;
      }
    };
  }
  window.SGOSuppliers = { render };
})();
