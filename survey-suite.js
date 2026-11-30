"use strict";
// « Relevés » (Chantiers › Relevés): on site, the team notes room by room what is to be done —
// elements and quantities, measures and remarks, photos, the time it will take. The form saves by
// itself as it is filled in. From a survey, « Créer le devis » prepares the draft quote with the
// prices used last time; the person checks it and sends it as usual.
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core()?.esc?.(v) ?? String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const icon = (name) => window.SGOIcon?.(name) || "";
  const api = (path, body) => core().api("surveys" + path, body);
  const ROOMS = ["Cuisine", "Salon", "Salle à manger", "Chambre", "Salle de bain", "WC", "Entrée", "Bureau", "Cave", "Garage", "Buanderie", "Combles", "Extérieur", "Tableau électrique"];
  const UNITS = ["pce", "m", "m²", "m³", "h", "forfait", "lot", "kg", "l"];
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
  const clock = () => new Intl.DateTimeFormat("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  const swiss = (v) => (v ? String(v).slice(0, 10).split("-").reverse().join(".") : "");
  const uid = () => "z" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

  let config = null,
    list = [],
    root = null,
    draft = null,
    lastSaved = "",
    saving = null,
    again = false,
    saveTimer = 0,
    observer = null,
    recognition = null,
    busy = false;

  // ---- The list ----
  async function load() {
    const [c, l] = await Promise.all([api("/config"), api("/")]);
    config = c;
    list = l.surveys || [];
  }
  async function render(el) {
    root = el;
    try {
      await load();
    } catch (e) {
      if (root?.isConnected) root.innerHTML = `<article class="card"><p class="error">${esc(e.message)}</p></article>`;
      return;
    }
    draw();
  }
  function companyName(id) {
    return config?.companies.find((c) => c.id === id)?.name || "";
  }
  function draw() {
    if (!root?.isConnected || !config) return;
    const workspace = core().getCompany?.() || "";
    const rows = list.filter((s) => !workspace || workspace === "group" || s.company === workspace);
    const multi = config.companies.length > 1 && (!workspace || workspace === "group");
    const head = `<div class="section-head no-title"><h3 class="sr-only">Relevés</h3><div class="actions"><button type="button" class="btn primary" data-survey-action="new">${icon("plus")}<span>Nouveau relevé</span></button></div></div>`;
    const intro = `<p class="muted sv-intro">Sur place, notez pièce par pièce ce qu’il faut faire : éléments, quantités, mesures, photos. ${
      config.canQuote ? "Ensuite, « Créer le devis » reprend tout le relevé avec vos derniers prix." : "Une fois le relevé terminé, le bureau est prévenu et en fait le devis."
    }</p>`;
    if (!rows.length) {
      root.innerHTML = head + intro + `<article class="card empty sv-empty"><p>Aucun relevé pour l’instant.</p><button type="button" class="btn primary" data-survey-action="new">${icon("plus")}<span>Faire un premier relevé</span></button></article>`;
      return;
    }
    const content = (s) =>
      [s.zones ? plural(s.zones, "pièce", "pièces") : "", s.items ? plural(s.items, "élément", "éléments") : "", s.photos ? plural(s.photos, "photo", "photos") : "", s.quoteId ? "devis " + s.quoteId : ""].filter(Boolean).join(" · ") || "Vide";
    root.innerHTML =
      head +
      intro +
      `<div class="table"><table class="data-table sv-table"><thead><tr><th>Date</th><th>Client</th><th>Objet</th>${multi ? "<th>Entreprise</th>" : ""}<th>Adresse</th><th>Contenu</th><th>Fait par</th><th>Statut</th><th></th></tr></thead><tbody>${rows
        .map(
          (s) =>
            `<tr><td data-label="Date">${esc(swiss(s.date))}</td><td data-label="Client">${esc(s.clientName || "—")}${s.prospect ? ' <span class="status warning">Pas encore client</span>' : ""}</td><td data-label="Objet">${esc(s.title || "—")}</td>${
              multi ? `<td data-label="Entreprise">${esc(s.companyName)}</td>` : ""
            }<td data-label="Adresse">${esc(s.site || "—")}</td><td data-label="Contenu">${esc(content(s))}</td><td data-label="Fait par">${esc(s.createdByName || "—")}</td><td data-label="Statut">${core().badge(s.status)}</td><td class="cell-actions"><button type="button" class="btn secondary" data-survey-action="open" data-id="${esc(s.id)}">Ouvrir</button></td></tr>`,
        )
        .join("")}</tbody></table></div>`;
  }
  async function refreshList() {
    if (!root?.isConnected) return;
    try {
      await load();
      draw();
    } catch {
      /* the list stays as it was */
    }
  }

  // ---- The survey being filled in ----
  function defaultCompany() {
    const workspace = core().getCompany?.() || "";
    return config.companies.find((c) => c.id === workspace)?.id || config.companies[0]?.id || "";
  }
  function emptyZone(name = "") {
    return { id: uid(), name, notes: "", items: [{ description: "", quantity: 1, unit: "", note: "" }], photos: [] };
  }
  async function newSurvey(preset = {}) {
    if (!config) await load();
    if (!config.companies.length) return core().notice("Aucune entreprise disponible pour un relevé.");
    const client = config.clients.find((c) => String(c.id) === String(preset.clientId || ""));
    draft = {
      id: null,
      company: client?.company || defaultCompany(),
      clientId: client ? String(client.id) : "",
      title: "",
      site: client?.address || "",
      siteAuto: !!client,
      date: today(),
      status: "En cours",
      quoteId: "",
      createdBy: config.me,
      createdByName: "",
      zones: [],
      notes: "",
      hours: "",
      people: 1,
      prospect: {},
    };
    lastSaved = "";
    openEditor();
  }
  async function openSurvey(id) {
    try {
      if (!config) await load();
      const out = await api("/" + encodeURIComponent(id));
      draft = { ...out.survey, clientId: out.survey.clientId ? String(out.survey.clientId) : "", hours: out.survey.hours || "", siteAuto: false };
      lastSaved = JSON.stringify(payload());
      openEditor();
    } catch (e) {
      core().notice(e.message);
    }
  }
  function openEditor() {
    const who = draft.clientId ? config.clients.find((c) => String(c.id) === draft.clientId)?.name : draft.prospect?.name;
    core().modal(draft.id ? `Relevé${who ? " — " + who : ""}` : "Nouveau relevé", '<div id="svForm" class="sv-form"></div>');
    drawEditor();
    watchClose();
  }
  // When the window is closed (by any means), what was typed last is saved.
  function watchClose() {
    observer?.disconnect();
    const body = document.getElementById("modalBody");
    if (!body) return;
    observer = new MutationObserver(() => {
      if (document.getElementById("svForm")) return;
      observer.disconnect();
      observer = null;
      closed();
    });
    observer.observe(body, { childList: true });
  }
  async function closed() {
    stopListening();
    const d = draft;
    if (d) await save().catch(() => {});
    if (draft === d) draft = null;
    refreshList();
  }

  const opt = (value, label, selected) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const field = (id, label, value, attrs = "") => `<label for="${id}">${label}<input id="${id}" value="${esc(value ?? "")}" ${attrs}></label>`;
  function zoneHtml(z) {
    const items = z.items
      .map(
        (it, i) =>
          `<div class="sv-item" data-i="${i}"><input class="sv-desc" data-f="description" list="svSuggest" value="${esc(it.description)}" placeholder="Élément (ex. Prise T13 encastrée)" aria-label="Élément" maxlength="300"><input class="sv-qty" data-f="quantity" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.quantity ?? "")}" aria-label="Quantité"><input class="sv-unit" data-f="unit" list="svUnits" value="${esc(it.unit)}" placeholder="pce" aria-label="Unité" maxlength="20"><input class="sv-note" data-f="note" value="${esc(it.note)}" placeholder="Remarque (facultatif)" aria-label="Remarque" maxlength="300"><button type="button" class="sv-icon-btn" data-survey-action="item-remove" aria-label="Retirer cet élément" title="Retirer cet élément">${icon("x")}</button></div>`,
      )
      .join("");
    const photos = (z.photos || [])
      .map(
        (p, i) =>
          `<figure class="sv-photo"><a href="/api/surveys/photo/${esc(p)}" target="_blank" rel="noopener"><img src="/api/surveys/photo/${esc(p)}" alt="Photo ${i + 1} — ${esc(z.name || "pièce")}" loading="lazy"></a><button type="button" class="sv-icon-btn" data-survey-action="photo-remove" data-id="${esc(p)}" aria-label="Retirer la photo ${i + 1}" title="Retirer la photo">${icon("trash")}</button></figure>`,
      )
      .join("");
    return `<article class="sv-zone" data-z="${esc(z.id)}"><div class="sv-zone-head"><input class="sv-zone-name" data-f="name" value="${esc(z.name)}" placeholder="Pièce ou zone (ex. Cuisine)" aria-label="Nom de la pièce" maxlength="80" list="svRooms"><button type="button" class="sv-icon-btn" data-survey-action="zone-remove" aria-label="Retirer cette pièce" title="Retirer cette pièce">${icon(
      "trash",
    )}</button></div><div class="sv-items-head" aria-hidden="true"><span>Élément</span><span>Qté</span><span>Unité</span><span>Remarque</span></div><div class="sv-items">${items}</div><button type="button" class="btn secondary sv-add-item" data-survey-action="item-add">${icon(
      "plus",
    )}<span>Ajouter un élément</span></button><label class="sv-zone-notes">Mesures et remarques<span class="sv-with-mic"><textarea data-f="notes" rows="2" maxlength="3000" placeholder="Ex. mur de 3,20 m, hauteur 2,50 m, accès par la cave…">${esc(
      z.notes,
    )}</textarea><button type="button" class="sv-icon-btn sv-mic" data-survey-action="dictate" aria-label="Dicter les remarques de cette pièce" title="Dicter">${icon("mic")}</button></span></label><div class="sv-photos">${photos}<label class="btn secondary sv-photo-add">${icon(
      "camera",
    )}<span>${z.photos?.length ? "Ajouter des photos" : "Prendre des photos"}</span><input type="file" accept="image/*" multiple data-zone="${esc(z.id)}" class="sv-file"></label></div></article>`;
  }
  function drawEditor(focus) {
    const box = document.getElementById("svForm");
    if (!box || !draft) return;
    const scroller = box.closest(".modal");
    const top = scroller?.scrollTop || 0;
    const companies = config.companies;
    const clients = config.clients.filter((c) => c.company === draft.company);
    const p = draft.prospect || {};
    const canDelete = draft.id && (config.canDelete || Number(draft.createdBy) === Number(config.me));
    const state = draft.id
      ? `<p class="sv-state">${core().badge(draft.status)}${draft.createdByName ? ` <span class="muted">Fait par ${esc(draft.createdByName)}</span>` : ""}${draft.quoteId ? ` <span class="muted">· devis ${esc(draft.quoteId)}</span>` : ""}</p>`
      : "";
    const actions = [
      draft.status === "En cours" ? `<button type="button" class="btn primary" data-survey-action="done">${icon("check")}<span>Terminer le relevé</span></button>` : "",
      config.canQuote && !draft.quoteId ? `<button type="button" class="btn ${draft.status === "En cours" ? "secondary" : "primary"}" data-survey-action="quote">${icon("file")}<span>Créer le devis</span></button>` : "",
      config.canQuote && draft.quoteId ? `<button type="button" class="btn secondary" data-survey-action="open-quote">${icon("file")}<span>Ouvrir le devis ${esc(draft.quoteId)}</span></button>` : "",
    ].join("");
    box.innerHTML = `${state}<p id="svSaved" class="sv-saved muted" role="status" aria-live="polite">${draft.id ? "Enregistré" : "Le relevé s’enregistre tout seul pendant que vous le remplissez."}</p>
<datalist id="svSuggest">${(config.suggestions || []).map((s) => `<option value="${esc(s)}">`).join("")}</datalist><datalist id="svUnits">${UNITS.map((u) => `<option value="${esc(u)}">`).join("")}</datalist><datalist id="svRooms">${ROOMS.map((r) => `<option value="${esc(r)}">`).join("")}</datalist>
<section class="sv-block"><h4>Client et chantier</h4>
${companies.length > 1 ? `<label for="svCompany">Entreprise<select id="svCompany"${draft.quoteId ? " disabled" : ""}>${companies.map((c) => opt(c.id, c.name, c.id === draft.company)).join("")}</select></label>` : ""}
<label for="svClient">Client<select id="svClient">${opt("", "Pas encore client — nouveau", !draft.clientId)}${clients.map((c) => opt(c.id, c.name, String(c.id) === draft.clientId)).join("")}</select></label>
<div class="sv-grid sv-prospect"${draft.clientId ? " hidden" : ""}>${field("svPName", "Nom du client", p.name, 'maxlength="120" placeholder="Ex. Mme Rossi"')}${field("svPPhone", "Téléphone", p.phone, 'type="tel" maxlength="40"')}${field("svPEmail", "E-mail (facultatif)", p.email, 'type="email" maxlength="200"')}${field("svPStreet", "Rue et n°", p.street, 'maxlength="200"')}${field("svPZip", "NPA", p.zip, 'maxlength="12" inputmode="numeric"')}${field("svPCity", "Localité", p.city, 'maxlength="100"')}</div>
${field("svTitle", "Objet", draft.title, 'maxlength="160" placeholder="Ex. Rénovation électrique de la cuisine"')}
<div class="sv-grid">${field("svSite", "Adresse du chantier", draft.site, 'maxlength="300" placeholder="Rue, n°, NPA, localité"')}${field("svDate", "Date du relevé", draft.date, 'type="date"')}</div>
</section>
<section class="sv-block"><h4>Pièces et zones</h4>
<div id="svZones">${draft.zones.map(zoneHtml).join("") || '<p class="muted sv-none">Ajoutez la première pièce ci-dessous.</p>'}</div>
<p class="sv-add-label">Ajouter une pièce :</p><div class="sv-rooms">${ROOMS.map((r) => `<button type="button" class="sv-chip" data-survey-action="zone-add" data-name="${esc(r)}">${esc(r)}</button>`).join("")}<button type="button" class="sv-chip" data-survey-action="zone-add" data-name="">${icon("plus")} Autre</button></div>
</section>
<section class="sv-block"><h4>Temps de travail estimé</h4><div class="sv-grid sv-time">${field("svHours", "Heures", draft.hours, 'type="number" min="0" step="0.5" inputmode="decimal" placeholder="Ex. 6"')}${field("svPeople", "Personnes", draft.people, 'type="number" min="1" max="50" step="1" inputmode="numeric"')}</div><p class="muted sv-hint">Repris sur le devis comme ligne « Main-d’œuvre » (heures × personnes).</p></section>
<section class="sv-block"><h4>Remarques générales</h4><label for="svNotes" class="sr-only">Remarques générales</label><span class="sv-with-mic"><textarea id="svNotes" rows="4" maxlength="5000" placeholder="Accès, horaires, souhaits du client, matériel à prévoir…">${esc(draft.notes)}</textarea><button type="button" class="sv-icon-btn sv-mic" data-survey-action="dictate" data-target="svNotes" aria-label="Dicter les remarques générales" title="Dicter">${icon("mic")}</button></span></section>
<p id="svError" class="error" role="alert"></p>
${actions ? `<div class="sv-actions">${actions}</div>` : ""}
${canDelete ? `<p class="sv-delete"><button type="button" class="btn danger" data-survey-action="delete">${icon("trash")}<span>Supprimer le relevé</span></button></p>` : ""}`;
    if (scroller) scroller.scrollTop = top;
    if (focus) {
      const el = typeof focus === "string" ? box.querySelector(focus) : focus;
      el?.focus();
      el?.scrollIntoView?.({ block: "nearest" });
    }
  }

  // ---- Saving (by itself, a moment after the last change) ----
  function payload() {
    return {
      id: draft.id || undefined,
      company: draft.company,
      clientId: draft.clientId,
      title: draft.title,
      site: draft.site,
      date: draft.date,
      survey: {
        zones: draft.zones.map((z) => ({ id: z.id, name: z.name, notes: z.notes, items: z.items })),
        notes: draft.notes,
        hours: draft.hours,
        people: draft.people,
        prospect: draft.prospect,
      },
    };
  }
  function setSaved(text, error = false) {
    const el = document.getElementById("svSaved");
    if (el) {
      el.textContent = text;
      el.classList.toggle("error", error);
    }
  }
  function changed() {
    clearTimeout(saveTimer);
    setSaved("Modifications en cours…");
    saveTimer = setTimeout(() => save().catch(() => {}), 900);
  }
  // A new survey is created on the server only once something is written in it.
  const hasContent = (d) => !!(d.clientId || d.title || d.prospect?.name || d.zones.length || d.notes || Number(d.hours) > 0);
  function save() {
    clearTimeout(saveTimer);
    if (!draft || (!draft.id && !hasContent(draft))) return Promise.resolve();
    if (saving) {
      again = true;
      return saving;
    }
    const d = draft;
    const body = payload();
    const snapshot = JSON.stringify(body);
    if (d.id && snapshot === lastSaved) return Promise.resolve();
    setSaved("Enregistrement…");
    saving = api("/save", body)
      .then((out) => {
        d.id = out.survey.id;
        d.status = out.survey.status;
        d.quoteId = out.survey.quoteId;
        if (!d.createdByName) d.createdByName = out.survey.createdByName;
        if (draft === d) lastSaved = JSON.stringify(payload());
        setSaved(`Enregistré à ${clock()}`);
      })
      .catch((e) => {
        setSaved(`Pas encore enregistré : ${e.message} Nouvel essai dans quelques secondes.`, true);
        if (draft === d) saveTimer = setTimeout(() => save().catch(() => {}), 8000);
        throw e;
      })
      .finally(() => {
        saving = null;
        if (again) {
          again = false;
          if (draft === d) save().catch(() => {});
        }
      });
    return saving;
  }
  async function saveNow() {
    if (saving) await saving.catch(() => {});
    await save();
    if (saving) await saving;
  }

  // ---- Typing in the form ----
  const TOP = { svTitle: "title", svSite: "site", svDate: "date", svHours: "hours", svPeople: "people", svNotes: "notes" };
  const PROSPECT = { svPName: "name", svPPhone: "phone", svPEmail: "email", svPStreet: "street", svPZip: "zip", svPCity: "city" };
  const zoneOf = (el) => draft?.zones.find((z) => z.id === el.closest(".sv-zone")?.dataset.z);
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (!draft || !t.closest?.("#svForm") || t.type === "file") return;
    const zone = zoneOf(t);
    if (zone && t.dataset.f) {
      const row = t.closest(".sv-item");
      if (row) zone.items[Number(row.dataset.i)][t.dataset.f] = t.value;
      else zone[t.dataset.f] = t.value;
    } else if (TOP[t.id]) {
      draft[TOP[t.id]] = t.value;
      if (t.id === "svSite") draft.siteAuto = false;
    } else if (PROSPECT[t.id]) {
      draft.prospect = { ...(draft.prospect || {}), [PROSPECT[t.id]]: t.value };
      // The address of a new client is also where the work is, unless typed otherwise.
      if (["svPStreet", "svPZip", "svPCity"].includes(t.id) && (draft.siteAuto || !draft.site)) {
        const q = draft.prospect;
        draft.site = [q.street, [q.zip, q.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        draft.siteAuto = true;
        const site = document.getElementById("svSite");
        if (site) site.value = draft.site;
      }
    } else return;
    changed();
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!draft || !t.closest?.("#svForm")) return;
    if (t.id === "svCompany") {
      draft.company = t.value;
      if (draft.clientId && !config.clients.some((c) => String(c.id) === draft.clientId && c.company === draft.company)) draft.clientId = "";
      drawEditor();
      changed();
    } else if (t.id === "svClient") {
      draft.clientId = t.value;
      const client = config.clients.find((c) => String(c.id) === t.value);
      if (client && (draft.siteAuto || !draft.site)) {
        draft.site = client.address || "";
        draft.siteAuto = true;
      }
      drawEditor(t.value ? "#svTitle" : "#svPName");
      changed();
    } else if (t.classList.contains("sv-file")) {
      const files = [...(t.files || [])];
      t.value = "";
      addPhotos(t.dataset.zone, files);
    }
  });

  // ---- Photos: made smaller in the browser (1600 px, JPEG), sent one by one ----
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, ko) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => ko(new Error(`« ${file.name || "photo"} » : photo illisible.`));
        i.src = url;
      });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * k);
      c.height = Math.round(img.naturalHeight * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function addPhotos(zoneId, files) {
    const zone = draft?.zones.find((z) => z.id === zoneId);
    if (!zone || !files.length) return;
    const d = draft;
    try {
      await saveNow();
    } catch {
      return core().toast("Le relevé n’a pas pu être enregistré : réessayez les photos dans un instant.");
    }
    let sent = 0;
    for (const [i, file] of files.entries()) {
      setSaved(`Envoi de la photo ${i + 1} sur ${files.length}…`);
      try {
        const out = await api(`/${d.id}/photo`, { zoneId, image: await shrink(file) });
        zone.photos = [...(zone.photos || []), out.id];
        sent++;
      } catch (e) {
        core().toast(e.message);
      }
    }
    if (draft === d) {
      drawEditor();
      setSaved(sent ? `${plural(sent, "photo ajoutée", "photos ajoutées")} à ${clock()}` : "Aucune photo ajoutée.", !sent);
    }
  }

  // ---- Dictation (the phone's own speech recognition) ----
  function stopListening() {
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        /* already stopped */
      }
      recognition = null;
    }
    document.querySelectorAll(".sv-mic.is-on").forEach((b) => b.classList.remove("is-on"));
  }
  function dictate(button) {
    if (recognition) return stopListening();
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return core().toast("La dictée n’est pas disponible dans ce navigateur : utilisez le micro du clavier.");
    const target = button.dataset.target ? document.getElementById(button.dataset.target) : button.closest(".sv-with-mic")?.querySelector("textarea");
    if (!target) return;
    recognition = new Speech();
    recognition.lang = "fr-CH";
    recognition.continuous = true;
    recognition.interimResults = true;
    let finalText = target.value ? target.value.trim() + " " : "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const text = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) finalText += text.trim() + " ";
        else interim += text;
      }
      target.value = (finalText + interim).trim();
      target.dispatchEvent(new Event("input", { bubbles: true }));
    };
    recognition.onerror = (event) => {
      if (event?.error === "not-allowed") core().toast("Autorisez le micro pour dicter.");
    };
    recognition.onend = () => {
      recognition = null;
      button.classList.remove("is-on");
    };
    recognition.start();
    button.classList.add("is-on");
  }

  // ---- Buttons ----
  function error(text) {
    const el = document.getElementById("svError");
    if (el) el.textContent = text || "";
    if (text) el?.scrollIntoView?.({ block: "nearest" });
  }
  async function act(a, b) {
    const zone = b.closest(".sv-zone") ? zoneOf(b) : null;
    if (a === "new") return newSurvey({ clientId: b.dataset.client || "" });
    if (a === "open") return openSurvey(b.dataset.id);
    if (!draft) return;
    if (a === "zone-add") {
      const z = emptyZone(b.dataset.name || "");
      draft.zones.push(z);
      drawEditor(`.sv-zone[data-z="${z.id}"] ${z.name ? ".sv-desc" : ".sv-zone-name"}`);
      return changed();
    }
    if (a === "zone-remove" && zone) {
      const filled = zone.items.some((it) => it.description) || zone.photos?.length || zone.notes;
      if (filled && !confirm(`Retirer « ${zone.name || "cette pièce"} » avec ses éléments${zone.photos?.length ? " et ses photos" : ""} ?`)) return;
      draft.zones = draft.zones.filter((z) => z !== zone);
      drawEditor();
      return changed();
    }
    if (a === "item-add" && zone) {
      zone.items.push({ description: "", quantity: 1, unit: "", note: "" });
      drawEditor(`.sv-zone[data-z="${zone.id}"] .sv-item:last-child .sv-desc`);
      return changed();
    }
    if (a === "item-remove" && zone) {
      const i = Number(b.closest(".sv-item").dataset.i);
      zone.items.splice(i, 1);
      drawEditor();
      return changed();
    }
    if (a === "photo-remove" && zone) {
      if (!confirm("Retirer cette photo ?")) return;
      try {
        await api(`/${draft.id}/photo/${encodeURIComponent(b.dataset.id)}/delete`, {});
        zone.photos = zone.photos.filter((p) => p !== b.dataset.id);
        drawEditor();
      } catch (e) {
        core().toast(e.message);
      }
      return;
    }
    if (a === "dictate") return dictate(b);
    if ((a === "done" || a === "quote") && !draft.id && !hasContent(draft)) return error("Le relevé est vide : indiquez le client et ajoutez au moins une pièce.");
    if (a === "done") {
      error("");
      try {
        await saveNow();
        await api(`/${draft.id}/done`, {});
        draft.status = "Terminé";
        core().toast(config.canQuote ? "Relevé terminé." : "Relevé terminé : le bureau est prévenu pour le devis.");
        drawEditor();
      } catch (e) {
        error(e.message);
      }
      return;
    }
    if (a === "quote") {
      error("");
      try {
        await saveNow();
        const out = await api(`/${draft.id}/quote`, {});
        draft.quoteId = out.quoteId;
        draft.status = "Devis créé";
        await core().refresh?.();
        core().toast(out.unpriced ? `Devis ${out.quoteId} créé : ${plural(out.unpriced, "ligne", "lignes")} sans prix à compléter.` : `Devis ${out.quoteId} créé avec vos derniers prix : vérifiez-le.`);
        core().editQuote?.(out.quoteId);
      } catch (e) {
        error(e.message);
      }
      return;
    }
    if (a === "open-quote") return core().documentModal("quotes", draft.quoteId);
    if (a === "delete") {
      if (!confirm("Supprimer ce relevé et ses photos ? Le devis déjà créé, lui, reste.")) return;
      try {
        await api(`/${draft.id}/delete`, {});
        draft = null;
        core().closeModal?.();
        core().toast("Relevé supprimé.");
        refreshList();
      } catch (e) {
        core().toast(e.message);
      }
    }
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest?.("[data-survey-action]");
    if (!b || busy) return;
    e.preventDefault();
    busy = ["done", "quote", "delete", "open", "new"].includes(b.dataset.surveyAction);
    try {
      await act(b.dataset.surveyAction, b);
    } finally {
      busy = false;
    }
  });

  window.SGOSurveys = { render, open: openSurvey, newSurvey };
})();
