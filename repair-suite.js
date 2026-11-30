"use strict";
// Repairs (« dépannages »): open one in a minute, even for a régie that is not a client yet;
// fill in the report on site; the resident signs with a finger on the phone; the signed PDF
// is kept in the documents of the job and can be sent to the régie.
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core()?.esc?.(v) ?? String(v ?? "");
  const state = () => core()?.getState?.() || {};
  const profile = () => core()?.getProfile?.() || {};
  const icon = (name) => window.SGOIcon?.(name) || "";
  const OPS = ["admin", "direction", "manager"];
  const canOpen = () => OPS.includes(profile().role);
  const live = (list) => (list || []).filter((x) => !x.deletedAt);
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
  const clock = () => new Intl.DateTimeFormat("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  const swissDate = (v) => (v ? String(v).slice(0, 10).split("-").reverse().join(".") : "");
  const when = (v) => (v ? new Date(v).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  const badge = (s) => core()?.badge?.(s) || `<span class="status neutral">${esc(s)}</span>`;
  const tel = (n) => String(n || "").replace(/[^\d+]/g, "");
  function duration(a, b) {
    if (!a || !b) return "";
    const m = Number(b.slice(0, 2)) * 60 + Number(b.slice(3)) - (Number(a.slice(0, 2)) * 60 + Number(a.slice(3)));
    return m > 0 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : "";
  }
  const openSheet = (id) => window.SGOProSuite?.openProject?.(id, "repair");
  const showError = (form, error) => {
    const target = form?.querySelector(".error");
    if (target) target.textContent = error.message;
    else core().notice(error.message);
  };

  // ---- Opening a repair ----
  function companies() {
    return live(state().companies).filter((c) => c.id !== "group");
  }
  function defaultCompany() {
    const list = companies();
    // The workspace chosen at the top, else the company of the person's own employee card.
    const own = live(state().employees).find((e) => String(e.id) === String(profile().employee_id))?.company;
    const current = core().getCompany?.() || own || profile().company;
    return list.find((c) => c.id === current)?.id || list[0]?.id || "";
  }
  function clientOptions(companyId, selected = "") {
    const list = live(state().clients)
      .filter((c) => !c.company || c.company === companyId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "fr"));
    return `<option value="">+ Nouvelle régie / pas encore cliente</option>${list.length ? `<optgroup label="Déjà dans mon carnet">${list.map((c) => `<option value="${esc(c.id)}"${c.id === selected ? " selected" : ""}>${esc(c.name)}${c.status === "Prospect" ? " (pas encore client)" : ""}${c.city ? " · " + esc(c.city) : ""}</option>`).join("")}</optgroup>` : ""}`;
  }
  function technicianOptions(companyId) {
    const mine = profile().employee_id;
    const list = live(state().employees).filter((e) => e.company === companyId || (e.companies || []).includes(companyId));
    return `<option value="">—</option>${list.map((e) => `<option value="${esc(e.id)}"${String(e.id) === String(mine) ? " selected" : ""}>${esc(e.name)}</option>`).join("")}`;
  }
  function newForm() {
    if (!canOpen()) return core().notice("Seuls l’administration, la direction et les responsables ouvrent un dépannage.");
    const co = defaultCompany();
    const list = companies();
    core().modal(
      "Nouveau dépannage",
      `<form id="repairNew" class="rp-form" novalidate>
        ${list.length > 1 ? `<label>Entreprise<select name="company" id="repairCompany">${list.map((c) => `<option value="${esc(c.id)}"${c.id === co ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>` : `<input type="hidden" name="company" value="${esc(co)}">`}
        <fieldset class="rp-block"><legend>${icon("building")} Qui vous envoie ?</legend>
          <label>Régie ou donneur d’ordre<select name="clientId" id="repairClient">${clientOptions(co)}</select></label>
          <div class="rp-new" id="repairNewRequester">
            <p class="muted">Elle n’a pas besoin d’être déjà cliente : elle sera notée « pas encore client » et deviendra cliente à sa première facture.</p>
            <label>Nom de la régie<input name="requesterName" maxlength="200" autocomplete="organization" placeholder="Ex. Régie du Lac SA"></label>
            <div class="rp-grid-2">
              <label>Téléphone<input name="requesterPhone" type="tel" maxlength="40" placeholder="021 555 12 12"></label>
              <label>E-mail<input name="requesterEmail" type="email" maxlength="254" placeholder="gerance@regie.ch"></label>
            </div>
            <label>Localité<input name="requesterCity" maxlength="100" placeholder="Lausanne"></label>
          </div>
          <div class="rp-grid-2">
            <label>Personne de contact<input name="requesterContact" maxlength="200" placeholder="Ex. Mme Martin, gérance"></label>
            <label>Référence de la régie<input name="requesterReference" maxlength="120" placeholder="N° d’ordre, de bon…"></label>
          </div>
        </fieldset>
        <fieldset class="rp-block"><legend>${icon("pin")} Où ?</legend>
          <label>Adresse du dépannage<input name="address" required maxlength="300" autocomplete="street-address" placeholder="Rue et n°, NPA localité" list="repairAddresses"></label>
          <datalist id="repairAddresses"></datalist>
          <p class="muted rp-hint" id="repairAddressHint" hidden>Les immeubles de cette régie et de ses clients sont proposés en tapant dans le champ.</p>
          <label>Appartement / étage<input name="unit" maxlength="120" placeholder="Ex. 3e étage, appartement 12"></label>
        </fieldset>
        <fieldset class="rp-block"><legend>${icon("user")} Chez qui ?</legend>
          <div class="rp-grid-2">
            <label>Locataire / résident<input name="residentName" maxlength="200" placeholder="Nom"></label>
            <label>Son téléphone<input name="residentPhone" type="tel" maxlength="40" placeholder="079 123 45 67"></label>
          </div>
        </fieldset>
        <fieldset class="rp-block"><legend>${icon("alert")} La panne</legend>
          <label>Problème signalé<textarea name="problem" rows="3" maxlength="3000" placeholder="Ce que la régie ou le locataire vous a dit"></textarea></label>
          <div class="rp-grid-2">
            <label>Date<input name="date" type="date" value="${today()}" required></label>
            <label>Technicien<select name="technician" id="repairTechnician">${technicianOptions(co)}</select></label>
          </div>
        </fieldset>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-action="close-modal">Annuler</button><button type="submit" class="btn primary">${icon("repair")} Ouvrir le dépannage</button></div>
      </form>`,
    );
  }
  async function createRepair(form) {
    const f = new FormData(form);
    const v = (k) => String(f.get(k) || "").trim();
    if (!v("address")) throw new Error("Indiquez l’adresse du dépannage.");
    if (!v("clientId") && !v("requesterName")) throw new Error("Indiquez le nom de la régie (ou choisissez-la dans la liste).");
    const payload = {
      company: v("company"),
      requesterContact: v("requesterContact"),
      requesterReference: v("requesterReference"),
      address: v("address"),
      unit: v("unit"),
      residentName: v("residentName"),
      residentPhone: v("residentPhone"),
      problem: v("problem"),
      date: v("date"),
      team: v("technician") ? [v("technician")] : [],
    };
    if (v("clientId")) payload.clientId = v("clientId");
    else payload.requester = { name: v("requesterName"), phone: v("requesterPhone"), email: v("requesterEmail"), city: v("requesterCity") };
    const result = await core().command("repair.create", payload);
    core().closeModal(true);
    await openSheet(result.project.id);
    core().toast("Dépannage ouvert.");
  }

  // ---- The report, in the job's sheet ----
  function panel(out) {
    const p = out.project;
    const r = p.repair || {};
    const client = out.client;
    const C = window.SGOContacts;
    const phone = client && C ? C.phones(client)[0]?.number : client?.phone;
    const email = client && C ? C.emails(client)[0]?.address : client?.email;
    const signed = !!r.signedAt;
    const ops = canOpen();
    const fin = ["admin", "direction", "accounting"].includes(profile().role);
    // The invoice of the repair: made from the report, then completed and issued from here.
    const invoices = (out.invoices || []).filter((i) => !i.deletedAt);
    const done = ["Terminé", "Payé", "Archivé"].includes(p.status);
    const invoiceBlock =
      ops || fin
        ? `<div class="rp-invoice${signed ? " is-ready" : ""}">
            <span class="rp-invoice-title">${icon("receipt")} Facture</span>
            ${
              invoices.length
                ? invoices
                    .map(
                      (i) =>
                        `<div class="rp-invoice-row"><span><b>${esc(i.id)}</b> ${badge(i.status)}<small class="muted">${esc(new Intl.NumberFormat("fr-CH", { style: "currency", currency: "CHF" }).format(Number(i.amount) || 0))}</small></span>${fin ? `<button type="button" class="btn ${i.status === "Brouillon" ? "primary" : "secondary"}" data-repair-action="invoice-open" data-id="${esc(i.id)}" data-draft="${i.status === "Brouillon" ? "1" : ""}">${i.status === "Brouillon" ? "Compléter les prix" : "Voir la facture"}</button>` : ""}</div>`,
                    )
                    .join("")
                : done && !fin
                  ? '<p class="muted">Facture préparée : l’administration ou la comptabilité la complète et l’émet.</p>'
                  : `<p class="muted">${signed ? "Le bon est signé : la facture reprend tout ce qu’il contient (lieu, résident, heures, matériel)." : "La facture reprendra tout le bon : lieu, résident, heures et matériel."}</p><button type="button" class="btn ${signed ? "primary" : "secondary"}" data-repair-action="invoice-make">${icon("receipt")} Faire la facture</button>`
            }
          </div>`
        : "";
    const status = signed
      ? `${badge("Signé")}<span>par <b>${esc(r.signerName)}</b> le ${esc(when(r.signedAt))}</span>`
      : `${badge("À faire signer")}<span>${r.work ? "Le bon est prêt : faites signer le résident." : "Décrivez le travail effectué, puis faites signer le résident."}</span>`;
    const info = (label, iconName, body) => `<div class="pj-info"><span class="pj-label">${icon(iconName)} ${label}</span>${body}</div>`;
    const field = (name, label, value, attrs = "") => `<label>${label}<input name="${name}" value="${esc(value || "")}" ${attrs}></label>`;
    const area = (name, label, value, rows, placeholder) => `<label>${label}<textarea name="${name}" rows="${rows}" maxlength="5000" placeholder="${esc(placeholder)}">${esc(value || "")}</textarea></label>`;
    // Once signed, the PDF and the sending come first.
    const docs = `<div class="rp-docs">
        ${signed && r.documentId ? `<button type="button" class="btn primary" data-action="download" data-id="${esc(r.documentId)}">${icon("download")} Bon signé (PDF)</button>` : ""}
        ${signed && ops ? `<button type="button" class="btn secondary" data-repair-action="mail">${icon("mail")} Envoyer par e-mail</button>` : ""}
        ${signed ? `<button type="button" class="btn secondary" data-repair-action="sign">Faire signer à nouveau</button>` : ""}
        <a class="btn secondary" href="/api/pro/project/${encodeURIComponent(p.id)}/repair.pdf" target="_blank" rel="noopener">${icon("file")} Bon à imprimer</a>
      </div>`;
    const now = (target) => `<button type="button" class="link-btn rp-now" data-repair-action="now" data-target="${target}">Maintenant</button>`;
    return `<div class="rp-panel" data-repair-project="${esc(p.id)}">
      <p class="rp-status${signed ? " is-signed" : ""}">${status}</p>
      ${signed ? docs : ""}
      ${signed ? invoiceBlock : ""}
      <div class="pj-infos">
        ${p.request ? info("Demande", "alert", `<b>${p.request.urgent ? '<span class="status danger">Urgent</span> ' : ""}Reçue le ${esc(when(p.request.at))}</b><small>${esc(p.request.name || "")} via l’espace client</small>${p.request.access ? `<small>Accès : ${esc(p.request.access)}</small>` : ""}`) : ""}
        ${info("Donneur d’ordre", "building", `<b>${esc(client?.name || "—")}</b>${client?.status === "Prospect" ? badge("Pas encore client") : ""}${r.requesterContact ? `<small>${esc(r.requesterContact)}</small>` : ""}${phone ? `<a href="tel:${esc(tel(phone))}">${esc(phone)}</a>` : ""}${email ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : ""}${r.requesterReference ? `<small class="muted">Référence : ${esc(r.requesterReference)}</small>` : ""}`)}
        ${info("Lieu", "pin", `<b>${esc(p.address || "—")}</b>${r.unit ? `<small>${esc(r.unit)}</small>` : ""}`)}
        ${info("Résident", "user", `<b>${esc(r.residentName || "—")}</b>${r.residentPhone ? `<a href="tel:${esc(tel(r.residentPhone))}">${esc(r.residentPhone)}</a>` : ""}`)}
        ${r.problem ? info("Problème signalé", "alert", `<span class="preserve-lines">${esc(r.problem)}</span>`) : ""}
      </div>
      <form id="repairReport" class="rp-form rp-report" data-project="${esc(p.id)}" novalidate>
        <h3 class="rp-title">${icon("edit")} Bon de dépannage</h3>
        <div class="rp-grid-3">
          ${field("date", "Date", r.date || p.start, 'type="date"')}
          <div class="rp-time"><span class="rp-time-head"><label for="rpArrival">Arrivée</label>${now("arrival")}</span><input id="rpArrival" name="arrival" type="time" value="${esc(r.arrival || "")}"></div>
          <div class="rp-time"><span class="rp-time-head"><label for="rpDeparture">Départ</label>${now("departure")}</span><input id="rpDeparture" name="departure" type="time" value="${esc(r.departure || "")}"></div>
        </div>
        ${duration(r.arrival, r.departure) ? `<p class="muted rp-duration">Durée sur place : <b>${duration(r.arrival, r.departure)}</b></p>` : ""}
        ${area("work", "Travail effectué", r.work, 4, "Ce que vous avez constaté et réparé")}
        ${window.SGOStock ? window.SGOStock.repairItems(p) : ""}
        ${area("materials", window.SGOStock ? "Autre matériel (texte libre)" : "Matériel utilisé", r.materials, 2, "Ce qui n’est ni dans le stock ni acheté, ex. petit matériel")}
        ${area("remarks", "Remarques / suite à donner", r.remarks, 2, "Ex. tableau vétuste, devis à faire…")}
        <details class="rp-more"><summary>Modifier le résident, l’appartement ou la référence</summary>
          <div class="rp-grid-2">${field("residentName", "Résident", r.residentName, 'maxlength="200"')}${field("residentPhone", "Téléphone du résident", r.residentPhone, 'type="tel" maxlength="40"')}</div>
          <div class="rp-grid-2">${field("unit", "Appartement / étage", r.unit, 'maxlength="120"')}${field("requesterReference", "Référence de la régie", r.requesterReference, 'maxlength="120"')}</div>
          ${field("requesterContact", "Personne de contact à la régie", r.requesterContact, 'maxlength="200"')}
        </details>
        ${signed ? '<p class="muted">Une modification du bon après la signature demande une nouvelle signature (le bon déjà signé reste dans les documents).</p>' : ""}
        <p class="error" role="alert"></p>
        <div class="rp-actions">
          <button type="submit" class="btn secondary">Enregistrer</button>
          ${signed ? "" : `<button type="button" class="btn primary rp-sign-btn" data-repair-action="sign">${icon("edit")} Faire signer le résident</button>`}
        </div>
      </form>
      ${signed ? "" : docs}
      ${signed ? "" : invoiceBlock}
    </div>`;
  }
  function reportPayload(form) {
    const f = new FormData(form);
    const out = { id: form.dataset.project };
    for (const k of ["date", "arrival", "departure", "work", "materials", "remarks", "residentName", "residentPhone", "unit", "requesterReference", "requesterContact"])
      if (f.has(k)) out[k] = String(f.get(k) || "");
    return out;
  }
  async function saveReport(form) {
    await core().command("repair.update", reportPayload(form));
  }

  // ---- The signature, with a finger on the phone ----
  let pad = null;
  function signForm(projectId) {
    const p = live(state().projects).find((x) => String(x.id) === String(projectId));
    if (!p) return;
    const r = p.repair || {};
    const d = duration(r.arrival, r.departure);
    core().modal(
      "Signature du résident",
      `<form id="repairSign" class="rp-form" data-project="${esc(p.id)}" novalidate>
        <div class="rp-recap">
          <p><b>${esc(p.address)}</b>${r.unit ? " · " + esc(r.unit) : ""}</p>
          <p class="muted">${esc(swissDate(r.date))}${r.arrival ? " · " + esc(r.arrival) + (r.departure ? "–" + esc(r.departure) : "") : ""}${d ? " · " + esc(d) : ""}</p>
          <p class="preserve-lines">${esc(r.work || "")}</p>
          ${(r.items || []).length || r.materials ? `<p class="muted preserve-lines">${esc([...(r.items || []).map((it) => `${Number(it.quantity).toLocaleString("fr-CH", { maximumFractionDigits: 3 })} ${it.unit || ""} — ${it.name}`), r.materials].filter(Boolean).join("\n"))}</p>` : ""}
        </div>
        <label>Nom de la personne qui signe<input name="signerName" required maxlength="200" autocomplete="off" value="${esc(r.residentName || r.signerName || "")}"></label>
        <div class="rp-pad"><canvas id="repairPad" aria-label="Zone de signature : signez avec le doigt"></canvas><span class="rp-pad-hint" aria-hidden="true">Signez ici avec le doigt</span></div>
        <div class="rp-pad-tools"><button type="button" class="link-btn" data-repair-action="pad-clear">${icon("eraser")} Effacer et recommencer</button></div>
        <label class="pro-check rp-confirm"><input type="checkbox" name="confirmed"> Je confirme que l’intervention décrite ci-dessus a été effectuée.</label>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-repair-action="back" data-project="${esc(p.id)}">Retour</button><button type="submit" class="btn primary">Valider la signature</button></div>
      </form>`,
    );
    pad = startPad(document.getElementById("repairPad"));
  }
  function startPad(canvas) {
    if (!canvas) return null;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const box = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(box.width * ratio));
    canvas.height = Math.max(1, Math.round(box.height * ratio));
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0f172a";
    const state = { strokes: 0, length: 0, last: null, drawing: false };
    const point = (e) => {
      const b = canvas.getBoundingClientRect();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      canvas.setPointerCapture?.(e.pointerId);
      state.drawing = true;
      state.last = point(e);
      state.strokes++;
      ctx.beginPath();
      ctx.arc(state.last.x, state.last.y, 1.2, 0, Math.PI * 2);
      ctx.fillStyle = "#0f172a";
      ctx.fill();
      canvas.parentElement.classList.add("has-ink");
      const error = canvas.closest("form")?.querySelector(".error");
      if (error) error.textContent = "";
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!state.drawing) return;
      e.preventDefault();
      const p = point(e);
      ctx.beginPath();
      ctx.moveTo(state.last.x, state.last.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      state.length += Math.hypot(p.x - state.last.x, p.y - state.last.y);
      state.last = p;
    });
    const stop = () => (state.drawing = false);
    canvas.addEventListener("pointerup", stop);
    canvas.addEventListener("pointercancel", stop);
    canvas.addEventListener("pointerleave", stop);
    return {
      state,
      clear() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        state.strokes = 0;
        state.length = 0;
        canvas.parentElement.classList.remove("has-ink");
      },
      // A PNG of the drawing (at most 1000 px wide).
      png() {
        const scale = Math.min(1, 1000 / canvas.width);
        const out = document.createElement("canvas");
        out.width = Math.round(canvas.width * scale);
        out.height = Math.round(canvas.height * scale);
        out.getContext("2d").drawImage(canvas, 0, 0, out.width, out.height);
        return out.toDataURL("image/png");
      },
    };
  }
  async function sign(form) {
    const f = new FormData(form);
    const name = String(f.get("signerName") || "").trim();
    if (!name) throw new Error("Indiquez le nom de la personne qui signe.");
    if (!pad || pad.state.length < 25) throw new Error("La signature est vide : demandez à la personne de signer dans le cadre.");
    if (f.get("confirmed") !== "on") throw new Error("Cochez la case de confirmation.");
    const id = form.dataset.project;
    await core().api("pro/project/" + encodeURIComponent(id) + "/repair/sign", { signerName: name, image: pad.png(), confirmed: true });
    await core().refresh(false);
    core().closeModal(true);
    await openSheet(id);
    core().toast("Bon signé. Le PDF est rangé dans les documents du dépannage.");
  }

  // ---- Sending the signed report ----
  function mailForm(projectId) {
    const p = live(state().projects).find((x) => String(x.id) === String(projectId));
    if (!p) return;
    const client = live(state().clients).find((c) => String(c.id) === String(p.clientId));
    const C = window.SGOContacts;
    const emails = client && C ? C.emails(client).map((e) => e.address) : [client?.email].filter(Boolean);
    const r = p.repair || {};
    const day = swissDate(r.date);
    const text = `Bonjour,\n\nVeuillez trouver ci-joint le bon de dépannage signé pour notre intervention${day ? " du " + day : ""} à l’adresse ${p.address}${r.unit ? " (" + r.unit + ")" : ""}${r.residentName ? ", chez " + r.residentName : ""}.${r.requesterReference ? "\nVotre référence : " + r.requesterReference + "." : ""}\n\nNous restons à votre disposition pour toute question.`;
    core().modal(
      "Envoyer le bon signé",
      `<form id="repairMail" class="rp-form" data-project="${esc(p.id)}" novalidate>
        <label>À<input name="to" type="text" inputmode="email" required maxlength="1200" value="${esc(emails[0] || "")}" placeholder="gerance@regie.ch"></label>
        ${emails.length > 1 ? `<p class="muted">Autres adresses de la fiche : ${emails.slice(1).map(esc).join(", ")}</p>` : ""}
        <p class="muted">Plusieurs adresses : séparez-les par une virgule. Le bon signé (PDF) est joint ; votre signature et le logo sont ajoutés.</p>
        <label>Message<textarea name="text" rows="8" maxlength="8000">${esc(text)}</textarea></label>
        <p class="error" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn secondary" data-repair-action="back" data-project="${esc(p.id)}">Retour</button><button type="submit" class="btn primary">${icon("send")} Envoyer</button></div>
      </form>`,
    );
  }
  async function sendMail(form) {
    const f = new FormData(form);
    const id = form.dataset.project;
    const out = await core().api("mail/repair/" + encodeURIComponent(id), { to: String(f.get("to") || ""), text: String(f.get("text") || "") });
    core().closeModal(true);
    await openSheet(id);
    core().toast(`Bon envoyé à ${out.to}.`);
  }

  // ---- The invoice, from the report ----
  async function makeInvoice(button, id) {
    const p = live(state().projects).find((x) => String(x.id) === String(id));
    if (!p) return;
    const signed = !!p.repair?.signedAt;
    if (!confirm(signed ? "Terminer le dépannage et faire sa facture ?" : "Le bon n’est pas encore signé. Terminer le dépannage et faire la facture quand même ?")) return;
    button.disabled = true;
    // What was typed in the report is kept first.
    const report = document.getElementById("repairReport");
    if (report) await saveReport(report);
    const done = await core().command("project.finish", { id });
    const invoiceId = done?.invoiceIds?.[0];
    if (invoiceId && ["admin", "direction", "accounting"].includes(profile().role)) {
      core().editInvoice?.(invoiceId);
      core().toast("Facture préparée : vérifiez les prix, puis enregistrez.");
    } else {
      await openSheet(id);
      core().toast("Facture préparée : l’administration ou la comptabilité la complète et l’émet.");
    }
  }

  // ---- Events ----
  document.addEventListener("click", async (event) => {
    const b = event.target.closest("[data-repair-action]");
    if (!b) return;
    const action = b.dataset.repairAction;
    const form = b.closest("form");
    try {
      if (action === "new") newForm();
      else if (action === "now") {
        const input = b.closest("form")?.querySelector(`[name="${b.dataset.target}"]`);
        if (input) input.value = clock();
      } else if (action === "sign") {
        const report = document.getElementById("repairReport");
        const id = report?.dataset.project || b.closest("[data-repair-project]")?.dataset.repairProject;
        if (report) {
          if (!String(new FormData(report).get("work") || "").trim()) throw new Error("Décrivez d’abord le travail effectué.");
          b.disabled = true;
          await saveReport(report);
        }
        signForm(id);
      } else if (action === "pad-clear") pad?.clear();
      else if (action === "back") {
        core().closeModal(true);
        await openSheet(b.dataset.project);
      } else if (action === "mail") mailForm(b.closest("[data-repair-project]")?.dataset.repairProject);
      else if (action === "invoice-make") await makeInvoice(b, b.closest("[data-repair-project]")?.dataset.repairProject);
      else if (action === "invoice-open") {
        if (b.dataset.draft) core().editInvoice?.(b.dataset.id);
        else core().documentModal("invoices", b.dataset.id);
      }
    } catch (error) {
      b.disabled = false;
      showError(form || document.getElementById("repairReport"), error);
    }
  });
  // A message about a mistake goes away as soon as it is being corrected.
  document.addEventListener("input", (event) => {
    const form = event.target.closest?.("#repairNew, #repairReport, #repairSign, #repairMail");
    const error = form?.querySelector(".error");
    if (error) error.textContent = "";
  });
  document.addEventListener("change", (event) => {
    const t = event.target;
    if (t.closest?.("#repairSign") && t.name === "confirmed") document.querySelector("#repairSign .error").textContent = "";
    if (t.id === "repairClient") {
      document.getElementById("repairNewRequester").hidden = !!t.value;
      buildingChoices(t.value);
    }
    if (t.id === "repairCompany") {
      document.getElementById("repairClient").innerHTML = clientOptions(t.value);
      document.getElementById("repairTechnician").innerHTML = technicianOptions(t.value);
      document.getElementById("repairNewRequester").hidden = false;
    }
  });
  // The buildings of the chosen régie (its intervention addresses, and its managed clients'),
  // offered while typing the address of the repair.
  function buildingChoices(clientId) {
    const list = document.getElementById("repairAddresses");
    const hint = document.getElementById("repairAddressHint");
    if (!list) return;
    const C = window.SGOContacts;
    const all = live(state().clients);
    const regie = all.find((c) => String(c.id) === String(clientId));
    const owners = regie ? all.filter((c) => String(c.regieId || "") === String(regie.id)) : [];
    const out = [];
    for (const c of regie ? [regie, ...owners] : []) {
      for (const x of C ? C.sites(c) : []) out.push([C.siteText(x), [x.label, c === regie ? "" : c.name].filter(Boolean).join(" · ")]);
      if (c !== regie && C) out.push([C.billingText(c), c.name]);
    }
    const seen = new Set();
    list.innerHTML = out
      .filter(([text]) => text && !seen.has(text) && seen.add(text))
      .map(([text, label]) => `<option value="${esc(text)}"${label ? ` label="${esc(label)}"` : ""}></option>`)
      .join("");
    if (hint) hint.hidden = !list.children.length;
  }
  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!["repairNew", "repairReport", "repairSign", "repairMail"].includes(form.id)) return;
    event.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    if (submit) submit.disabled = true;
    const error = form.querySelector(".error");
    if (error) error.textContent = "";
    try {
      if (form.id === "repairNew") await createRepair(form);
      else if (form.id === "repairReport") {
        await saveReport(form);
        await openSheet(form.dataset.project);
        core().toast("Bon de dépannage enregistré.");
      } else if (form.id === "repairSign") await sign(form);
      else if (form.id === "repairMail") await sendMail(form);
    } catch (e) {
      showError(form, e);
    } finally {
      if (submit?.isConnected) submit.disabled = false;
    }
  });

  // The report as typed, saved before leaving it (to add material, for instance).
  async function saveOpenReport() {
    const form = document.getElementById("repairReport");
    if (form) await saveReport(form);
  }
  window.SGORepair = { newForm, panel, signForm, saveOpenReport };
})();
