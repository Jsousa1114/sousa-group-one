"use strict";
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core().esc(String(v ?? ""));
  const api = (path, body) => core().api("suppliers/" + path, body);
  const money = (n) =>
    Number(n).toLocaleString("fr-CH", {
      style: "currency",
      currency: "CHF",
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
  let directory = null;
  const everyone = () => [...(directory?.vendors || []), ...(directory?.stores || [])];
  const vendorName = (id) => everyone().find((v) => v.id === id)?.name || id;
  const productMedia = (o) => {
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
    const image = safe(o.image_url, true),
      link = safe(o.produit_url);
    return `${image ? `<img class="supplier-product-image" src="${esc(image)}" alt="${esc(o.designation)}" loading="lazy" referrerpolicy="no-referrer" width="96" height="96">` : '<span class="supplier-no-image">Photo non disponible</span>'}${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Voir chez ${esc(vendorName(o.vendor))} ↗</a>` : ""}`;
  };
  const storeLink = (store, q) => store.search.replace("{q}", encodeURIComponent(q));
  const countArticles = (n) => `${Number(n).toLocaleString("fr-CH")} article${n > 1 ? "s" : ""}`;
  let chosenCompany = "",
    query = "",
    quantity = 1,
    selectedVendor = "",
    offset = 0,
    sequence = 0;
  function companyOptions(selected) {
    return (core().getState().companies || [])
      .filter((x) => x.id !== "group")
      .map(
        (x) =>
          `<option value="${esc(x.id)}" ${selected === x.id ? "selected" : ""}>${esc(x.name)}</option>`,
      )
      .join("");
  }
  async function render(host) {
    if (!host) return;
    const current = ++sequence;
    let request = 0;
    const companies = (core().getState().companies || []).filter(
      (x) => x.id !== "group",
    );
    const c =
      core().getCompany() ||
      chosenCompany ||
      (companies.length === 1 ? companies[0].id : "");
    chosenCompany = companies.some((x) => x.id === c) ? c : "";
    host.className = "supplier-suite";
    host.innerHTML = `<section class="card"><div class="supplier-heading"><div><p class="muted">ACHATS ÉLECTRIQUES</p><h2>Catalogues & comparaison</h2><p>Vos tarifs fournisseurs, réunis par article.</p></div><label>Entreprise<select id="supplierCompany"><option value="">Choisir une entreprise</option>${companyOptions(chosenCompany)}</select></label></div><div id="supplierDirectory" class="supplier-grid"><p>Chargement des fournisseurs…</p></div><p><strong>Connexion personnelle sur le site du fournisseur.</strong> Le bouton ouvre un nouvel onglet où vous saisissez vous-même vos identifiants. Votre session reste sur ce site ; Sousa Group One ne reçoit pas vos mots de passe et ne synchronise pas les prix par cette connexion.</p><p class="muted">Importez le fichier d’articles fourni par votre grossiste (Excel, CSV, Datanorm ou BMEcat), même avec plus de 100 000 articles. Vous le trouvez dans votre compte client (téléchargement de données, liste de prix) ou auprès de votre conseiller. Réimportez-le pour mettre les prix à jour.</p><div class="supplier-actions"><button type="button" class="btn" id="supplierEnable">Ajouter les grossistes à mes fournisseurs</button><button type="button" class="btn" id="supplierTemplate">Modèle CSV</button></div><h3 class="supplier-subtitle">Magasins</h3><p class="muted">OBI, Hornbach, Digitec et Galaxus ne fournissent pas de fichier : cherchez directement sur leur site, et notez un prix pour le retrouver dans la comparaison.</p><div id="supplierStores" class="supplier-stores"></div><p id="supplierStatus" role="status"></p></section><section class="card"><h3>Matériel & prix</h3><form id="supplierSearch" class="supplier-actions"><label>Article, référence, EAN ou numéro E<input name="q" value="${esc(query)}" maxlength="200" placeholder="Ex. cable 3 x 1,5, fil souple, prise triple…"></label><label>Catalogue<select name="vendor"><option value="">Tous les fournisseurs</option><option value="em">Electro-Matériel</option><option value="sonepar">Sonepar Suisse</option><option value="otto-fischer">Otto Fischer</option><optgroup label="Prix notés en magasin"><option value="obi">OBI</option><option value="hornbach">Hornbach</option><option value="digitec">Digitec</option><option value="galaxus">Galaxus</option></optgroup></select></label><label>Quantité souhaitée<input name="quantity" type="number" min="0.001" step="any" max="10000000" value="${esc(quantity)}" required></label><button class="btn primary" type="submit">Rechercher</button></form><p class="muted">CHF hors TVA et frais de livraison. Tarifs nets et publics séparés. Comparaison par GTIN/EAN identique, ou numéro E lorsque le GTIN est absent. Prix de plus de 30 jours à confirmer. Disponibilité et frais supplémentaires à vérifier auprès du fournisseur.</p><p class="muted">Recherche intelligente : mots courants, synonymes et fautes de frappe. Décrivez le matériel ; précisez sa section ou sa référence si vous la connaissez. Les suggestions ne garantissent pas une équivalence technique.</p><p id="supplierSearchHelp" role="status"></p><div id="supplierStoreSearch" class="supplier-store-search" hidden></div><div id="supplierResults" aria-live="polite"></div></section>`;
    const status = (message) => {
      if (host.isConnected)
        host.querySelector("#supplierStatus").textContent = message;
    };
    host.querySelector("#supplierCompany").onchange = (e) => {
      chosenCompany = e.target.value;
      core().setCompany(chosenCompany);
    };
    host.querySelector('#supplierSearch [name="vendor"]').value =
      selectedVendor;
    host.querySelector("#supplierSearch").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      query = String(f.get("q"));
      quantity = Number(f.get("quantity"));
      selectedVendor = String(f.get("vendor"));
      offset = 0;
      await load();
    };
    host.querySelector("#supplierEnable").onclick = async (e) => {
      if (!chosenCompany)
        return status(
          "Choisissez une entreprise pour ajouter ses fournisseurs.",
        );
      e.target.disabled = true;
      try {
        const out = await api("enable", { company: chosenCompany });
        await core().refresh();
        core().toast(
          out.added
            ? `${out.added} fournisseur(s) ajouté(s).`
            : "Les fournisseurs sont déjà présents.",
        );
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
      const blob = new Blob(["\uFEFF" + directory.headers.join(";") + "\r\n"], {
        type: "text/csv;charset=utf-8",
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "modele-tarifs-fournisseurs.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    host.querySelector("#supplierDirectory").innerHTML = directory.vendors
      .map(
        (v) =>
          `<article class="supplier-vendor"><span class="supplier-monogram" aria-hidden="true">${esc(v.id === "em" ? "EM" : v.id === "sonepar" ? "S" : "OF")}</span><h3>${esc(v.name)}</h3><p data-vendor-status="${esc(v.id)}">Aucun tarif chargé</p><a class="btn primary" data-supplier-login="${esc(v.id)}" href="${esc(v.loginUrl || v.url)}" target="_blank" rel="noopener noreferrer" aria-label="Se connecter chez ${esc(v.name)} — nouvel onglet">Se connecter chez ${esc(v.name)} ↗</a><small>${esc(v.loginHelp || "Connectez-vous sur le site officiel du fournisseur.")}</small><a class="btn" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Ouvrir le catalogue officiel ↗</a><button type="button" class="btn" data-import="${esc(v.id)}">Importer le catalogue</button></article>`,
      )
      .join("");
    const stores = host.querySelector("#supplierStores");
    if (stores)
      stores.innerHTML = (directory.stores || [])
        .map(
          (v) =>
            `<article class="supplier-store"><h4>${esc(v.name)}</h4><p data-vendor-status="${esc(v.id)}">Aucun prix noté</p><div class="supplier-store-actions"><a class="btn" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Ouvrir le site ↗</a><button type="button" class="btn" data-note-price="${esc(v.id)}">Noter un prix</button></div></article>`,
        )
        .join("");
    host.querySelectorAll("[data-note-price]").forEach((button) => {
      button.onclick = () => {
        if (!chosenCompany) return status("Choisissez d’abord l’entreprise.");
        noteForm(button.dataset.notePrice, chosenCompany, load, query);
      };
    });
    host.querySelectorAll("[data-import]").forEach((button) => {
      button.onclick = () => {
        if (!chosenCompany)
          return status(
            "Choisissez d’abord l’entreprise à laquelle appartiennent ces tarifs.",
          );
        importForm(
          directory.vendors.find((v) => v.id === button.dataset.import),
          chosenCompany,
          load,
        );
      };
    });
    async function load() {
      const id = ++request;
      const results = host.querySelector("#supplierResults");
      if (!directory) {
        results.textContent = "Chargement des fournisseurs…";
        return;
      }
      if (!chosenCompany) {
        results.textContent =
          "Sélectionnez une entreprise pour consulter ses tarifs.";
        return;
      }
      results.textContent = query
        ? "Recherche du matériel…"
        : "Chargement des tarifs…";
      host.querySelector("#supplierSearchHelp").textContent = "";
      try {
        const out = await api(
          "catalog?" +
            new URLSearchParams({
              company: chosenCompany,
              q: query,
              quantity: String(quantity),
              vendor: selectedVendor,
              offset: String(offset),
            }),
        );
        if (id !== request || !host.isConnected) return;
        const help = host.querySelector("#supplierSearchHelp");
        help.textContent = !query
          ? ""
          : out.search?.mode === "ai"
            ? out.search.alternatives?.length
              ? "Recherche assistée par IA · Interprétations : " +
                out.search.alternatives.join(" · ")
              : "Recherche assistée par IA · Vos termes sont conservés."
            : out.search?.mode === "fallback"
              ? "IA momentanément indisponible · Recherche locale avec synonymes et correction des fautes."
              : "Recherche locale avec synonymes et correction des fautes · IA externe non utilisée.";
        for (const v of everyone()) {
          const catalog = (out.catalogs || []).find((x) => x.vendor === v.id);
          const target = host.querySelector(`[data-vendor-status="${v.id}"]`);
          if (!target) continue;
          const store = (directory.stores || []).some((x) => x.id === v.id);
          target.textContent = catalog && catalog.count
            ? store
              ? `${catalog.count.toLocaleString("fr-CH")} prix noté${catalog.count > 1 ? "s" : ""}`
              : `${countArticles(catalog.count)} · import ${new Date(catalog.importedAt).toLocaleDateString("fr-CH")}`
            : store
              ? "Aucun prix noté"
              : "Aucun tarif chargé";
        }
        // The same search on the stores' own sites.
        const storeSearch = host.querySelector("#supplierStoreSearch");
        if (storeSearch) {
          storeSearch.hidden = !query || !(directory.stores || []).length;
          storeSearch.innerHTML = query
            ? `<span>Chercher « ${esc(query)} » aussi chez :</span>${(directory.stores || []).map((v) => `<a class="btn" href="${esc(storeLink(v, query))}" target="_blank" rel="noopener noreferrer">${esc(v.name)} ↗</a>`).join("")}`
            : "";
        }
        results.innerHTML = !out.groups.length
          ? `<p>Aucun article correspondant dans les catalogues importés. Essayez un nom plus court ou une référence${query && (directory.stores || []).length ? ", ou cherchez dans les magasins ci-dessus" : ""}.</p>`
          : `${out.totalGroups > 200 ? `<p>Articles regroupés ${offset + 1}–${offset + out.groups.length} sur ${out.totalGroups}.</p>` : ""}${out.groups.map((g) => `<article class="supplier-comparison"><div class="supplier-heading"><h4>${esc(everyone().reduce((text, v) => text.replace(new RegExp("^" + v.id + " / "), v.name + " / "), g.identity))} · ${esc(g.unit)}</h4><span class="badge">${g.priceType === "net" ? "Tarif négocié" : "Tarif public"}</span></div>${!g.comparable && !selectedVendor ? '<p class="muted">Comparaison indisponible : au moins deux fournisseurs avec un tarif récent et valide sont nécessaires.</p>' : ""}<div class="supplier-table"><table><thead><tr><th>Fournisseur / article</th><th>Prix unitaire HT</th><th>Quantité facturée</th><th>Total HT</th><th>Date / source</th></tr></thead><tbody>${g.offers.map((o) => `<tr class="${g.comparable && !o.stale && !o.expired && !o.notes_prix && o.total !== null && o.total === g.bestTotal ? "supplier-best" : ""}"><td>${productMedia(o)}<strong>${esc(vendorName(o.vendor))}</strong><br>${esc(o.designation)}<br><small>${esc(o.reference)}</small></td><td>${money(o.unitPrice)} / ${esc(o.unite)}<br><small>${money(o.prix_chf_ht)} pour ${esc(o.prix_pour)}</small></td><td>${o.ordered === null ? "À confirmer" : `${esc(o.ordered)} ${esc(o.unite)}`}<br><small>${o.conditionnement ? `Lot de ${esc(o.conditionnement)}` : "Conditionnement non relevé"}</small></td><td><strong>${o.total === null ? "Non calculable" : money(o.total)}</strong>${g.comparable && !o.stale && !o.expired && !o.notes_prix && o.total !== null && o.total === g.bestTotal ? "<br><span>Meilleur total comparable</span>" : ""}</td><td>${esc(o.date_prix)}${o.expired ? " · Expiré" : o.stale ? " · À confirmer (> 30 jours)" : ""}<br><small>${esc(o.source)}</small>${(directory.stores || []).some((x) => x.id === o.vendor) ? `<br><small>Prix affiché TVA comprise, converti hors TVA (8,1 %).</small><br><button type="button" class="link-btn" data-note-delete="${esc(o.vendor)}" data-reference="${esc(o.reference)}">Supprimer ce prix</button>` : ""}${o.notes_prix ? `<p class="supplier-price-note">${esc(o.notes_prix)}</p>` : ""}${o.valable_jusquau ? "<br>Valable jusqu’au " + esc(o.valable_jusquau) : ""}</td></tr>`).join("")}</tbody></table></div></article>`).join("")}`;
        results.querySelectorAll("[data-note-delete]").forEach((button) => {
          button.onclick = async () => {
            if (!confirm("Supprimer ce prix noté ?")) return;
            try {
              await api("store-price/delete", { company: chosenCompany, store: button.dataset.noteDelete, reference: button.dataset.reference });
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
            placeholder.textContent = "Photo indisponible";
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
            };
            nav.append(button);
          }
          results.append(nav);
        }
      } catch (error) {
        if (id === request && host.isConnected)
          results.textContent = error.message;
      }
    }
    await load();
  }
  // ---- Import of a whole catalogue: read here, sent in parts, then it replaces the previous one ----
  const P = () => window.SGOSupplierParse;
  function importForm(vendor, company, reload) {
    core().modal(
      "Importer le catalogue · " + vendor.name,
      `<form id="supplierImportForm" class="supplier-import"><p>L’import remplace tous les articles précédemment importés pour ce fournisseur et cette entreprise, une fois le fichier entièrement envoyé. Rien ne change si vous annulez.</p><p class="muted">Fichiers acceptés : Excel (.xlsx), CSV ou texte, Datanorm (vous pouvez choisir ensemble les fichiers DATANORM et DATPREIS), BMEcat (.xml). Les colonnes sont reconnues automatiquement ; vous pouvez les corriger avant l’import.</p><label>Fichier(s) du fournisseur<input name="file" type="file" multiple required></label><label>Source du tarif<input name="source" maxlength="200" required placeholder="Ex. Liste de prix EM novembre 2026"></label><button class="btn primary" type="submit">Vérifier le fichier</button><div id="supplierPreview" role="status"></div><div class="supplier-import-actions"><button class="btn primary" type="button" id="supplierConfirm" disabled>Importer</button></div></form>`,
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
              .map((x) => `<tr><td>${esc(x.reference)}</td><td>${esc(x.designation)}</td><td>${esc(x.ean || x.numero_e || "—")}</td><td>${money(x.prix_chf_ht)}${x.prix_pour > 1 ? ` pour ${esc(x.prix_pour)}` : ""}</td><td>${esc(x.unite || "pcs")}</td></tr>`)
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
      if (!source) return (preview.textContent = "Indiquez la source du tarif.");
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
        ({ importId } = await api("import/start", { company, vendor: vendor.id, source }));
        for (let i = 0; i < list.length; i += 2000) {
          const part = list.slice(i, i + 2000).map((x) => ({ ...x, prix_chf_ht: Number(x.prix_chf_ht), prix_pour: Number.isFinite(x.prix_pour) ? x.prix_pour : null, conditionnement: Number.isFinite(x.conditionnement) ? x.conditionnement : null }));
          const out = await api("import/rows", { company, importId, rows: part });
          skipped += out.skipped;
          for (const [k, n] of Object.entries(out.reasons || {})) reasons[k] = (reasons[k] || 0) + n;
          const done = Math.min(list.length, i + part.length);
          progress.querySelector("progress").value = done;
          progress.querySelector("span").textContent = `Envoi : ${done.toLocaleString("fr-CH")} / ${list.length.toLocaleString("fr-CH")}`;
        }
        const out = await api("import/finish", { company, importId });
        core().closeModal(true);
        core().toast(`${countArticles(out.count)} importé${out.count > 1 ? "s" : ""}${skipped ? `, ${skipped} ignorés (${Object.entries(reasons).map(([k, n]) => `${n} ${k}`).join(", ")})` : ""}.`);
        await reload();
      } catch (error) {
        if (importId) await api("import/cancel", { company, importId }).catch(() => {});
        progress.remove();
        preview.insertAdjacentHTML("beforeend", `<p class="error">${esc(error.message)} Rien n’a été remplacé.</p>`);
        confirm.disabled = false;
        form.querySelector('[type="submit"]').disabled = false;
      }
    };
  }
  // ---- A price seen in a store ----
  function noteForm(storeId, company, reload, query = "") {
    const stores = directory?.stores || [];
    const store = stores.find((x) => x.id === storeId) || stores[0];
    core().modal(
      "Noter un prix · " + store.name,
      `<form id="supplierNoteForm" class="supplier-import"><label>Magasin<select name="store">${stores.map((x) => `<option value="${esc(x.id)}" ${x.id === store.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label><label>Désignation<input name="designation" required maxlength="500" value="${esc(query)}" placeholder="Ex. Perceuse-visseuse 18 V"></label><label>Prix affiché CHF (TVA comprise)<input name="priceTtc" type="number" min="0.05" step="0.05" required></label><label>Unité<select name="unite"><option value="pcs">pièce</option><option value="m">mètre</option><option value="kg">kilo</option><option value="l">litre</option></select></label><label>Lien de la page (facultatif)<input name="url" type="url" maxlength="2048" placeholder="https://…"></label><label>Référence ou EAN (facultatif)<input name="reference" maxlength="100"></label><p class="muted">Le prix est enregistré hors TVA (8,1 %) pour être comparé aux tarifs des grossistes.</p><p class="error" id="supplierNoteError" role="alert"></p><div class="supplier-import-actions"><button class="btn primary" type="submit">Enregistrer le prix</button></div></form>`,
    );
    const form = document.querySelector("#supplierNoteForm");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(form));
      const ref = String(v.reference || "").trim();
      try {
        await api("store-price", { company, store: v.store, designation: v.designation, priceTtc: Number(v.priceTtc), unite: v.unite, url: v.url, reference: /^\d{8,14}$/.test(ref) ? "" : ref, ean: /^\d{8,14}$/.test(ref) ? ref : "" });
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
