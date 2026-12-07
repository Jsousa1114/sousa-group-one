"use strict";

(() => {
  let host = null;
  let activeTab = "overview";
  let planMode = "week";
  let planDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zurich",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  let cache = {};
  let searchTimer = null;
  let configLoadedAt = 0;

  const core = () => window.SGOChatCore;
  const state = () => core()?.getState?.() || {};
  const profile = () => core()?.getProfile?.() || {};
  const esc = (value) => core()?.esc?.(value) ?? String(value ?? "");
  const api = (path, body) => core().api("pro/" + path, body);
  const money = (value) => new Intl.NumberFormat("fr-CH", { style: "currency", currency: "CHF" }).format(Number(value) || 0);
  const fmtDate = (value) => value ? new Date(String(value).length === 10 ? value + "T12:00:00" : value).toLocaleDateString("fr-CH") : "—";
  const fmtDateTime = (value) => value ? new Date(value).toLocaleString("fr-CH", { timeZone: "Europe/Zurich" }) : "—";
  const privileged = () => ["admin", "direction", "hr", "manager", "accounting"].includes(profile().role);
  const direction = () => ["admin", "direction"].includes(profile().role);
  const proCan = (key) => direction() || (cache.workspaceConfig?.permissions || []).includes(key);
  const company = () => core()?.getCompany?.() || "";
  const visible = (kind) => (state()[kind] || []).filter((x) => !x.deletedAt && (!company() || !x.company || String(x.company) === String(company())));
  const person = (id) => (state().employees || []).find((x) => String(x.id) === String(id))?.name || id || "—";
  const projectName = (id) => (state().projects || []).find((x) => String(x.id) === String(id))?.title || id || "—";

  function button(label, action, attrs = "", kind = "") {
    return `<button type="button" class="btn ${kind}" data-pro-action="${esc(action)}" ${attrs}>${esc(label)}</button>`;
  }
  function card(title, body, actions = "") {
    return `<article class="card pro-card"><div class="pro-card-head"><h3>${esc(title)}</h3><div>${actions}</div></div>${body}</article>`;
  }
  function empty(text) {
    return `<p class="muted">${esc(text)}</p>`;
  }
  function tabsMarkup() {
    const tabs = [
      ["overview", "À traiter"],
      ["projects", "Fiches chantier"],
      ["planning", "Planning Pro"],
      ["activity", "Activité"],
      ...(privileged() ? [["trash", "Corbeille"]] : []),
      ...(direction() ? [["permissions", "Permissions"], ["settings", "Vente / White-label"]] : []),
    ];
    if (!tabs.some(([id]) => id === activeTab)) activeTab = "overview";
    return `<div class="pro-tabs">${tabs.map(([id, label]) => `<button class="${activeTab === id ? "active" : ""}" data-pro-tab="${id}">${esc(label)}</button>`).join("")}</div>`;
  }
  function shell() {
    return `<section class="pro-suite">
      <div class="pro-hero">
        <div><span>CENTRE DE GESTION</span><h2>Un seul cockpit pour ${esc(core()?.appName?.() || "Sousa Group One")}</h2><p>Actions urgentes, chantiers, planning, activité, sécurité et configuration commerciale.</p></div>
        <div class="pro-hero-actions">${button("Recherche globale", "search", "", "primary")}</div>
      </div>
      ${tabsMarkup()}
      <div id="proBody"></div>
    </section>`;
  }

  const modulePageMap = {
    dashboard: "dashboard",
    employees: "employees",
    time: "time",
    planning: "planning",
    absences: "absences",
    projects: "projects",
    clients: "crm",
    quotes: "quotes",
    invoices: "invoices",
    payments: "payments",
    expenses: "invoices",
    inventory: "inventory",
    suppliers: "inventory",
    vehicles: "vehicles",
    tools: "tools",
    maintenance: "maintenance",
    documents: "documents",
    messages: "messaging",
    reports: "reports",
    pilotage: "crm",
    advanced: "dashboard",
    pro: "dashboard",
  };
  async function applyWorkspaceConfig(force = false) {
    if (!profile()?.id) return;
    if (!force && Date.now() - configLoadedAt < 60000 && cache.workspaceConfig) {
      applyConfigToUi(cache.workspaceConfig);
      return;
    }
    const cfg = await api("config");
    cache.workspaceConfig = cfg;
    configLoadedAt = Date.now();
    applyConfigToUi(cfg);
  }
  function applyConfigToUi(cfg) {
    if (!cfg) return;
    // In a Myri space, the product's name (or the client's own) leads; the company's name follows.
    const product = core()?.platformName?.() || "";
    document.title = product
      ? cfg.companyName && cfg.companyName !== product ? `${cfg.companyName} — ${product}` : product
      : cfg.companyName || "Sousa Group One";
    if (cfg.accentColor) document.documentElement.style.setProperty("--accent", cfg.accentColor);
    if (cfg.primaryColor) document.documentElement.style.setProperty("--brand-primary", cfg.primaryColor);
    if (cfg.logoUrl) {
      document.querySelectorAll(".brand-logo").forEach((img) => { img.src = cfg.logoUrl; });
    }
    document.querySelectorAll(".brand b").forEach((el) => {
      if (product) el.textContent = product;
      else if (cfg.companyName) el.textContent = String(cfg.companyName).replace(/\s+One$/i, "");
    });
    const modules = cfg.modules || {};
    document.querySelectorAll("#nav [data-page]").forEach((button) => {
      const moduleKey = modulePageMap[button.dataset.page];
      button.hidden = !!moduleKey && modules[moduleKey] === false;
    });
  }

  function actionKpi(label, value, action, kind = "") {
    return `<button type="button" class="pro-kpi ${kind}" data-pro-action="${esc(action)}"><b>${esc(value)}</b><span>${esc(label)}</span></button>`;
  }

  async function loadDashboard() {
    return api("dashboard" + (company() ? "?company=" + encodeURIComponent(company()) : ""));
  }

  async function renderOverview() {
    const out = await loadDashboard();
    cache.dashboard = out;
    const a = out.actions || {};
    const finance = out.finance;
    host.innerHTML = `
      <div class="pro-kpi-grid">
        ${actionKpi("Salariés au travail", a.workingNow || 0, "goto-time")}
        ${actionKpi("Chantiers actifs", a.activeProjects || 0, "goto-projects")}
        ${actionKpi("Chantiers en retard", a.overdueProjects || 0, "goto-projects", (a.overdueProjects || 0) ? "danger" : "")}
        ${actionKpi("Heures à valider", a.pendingTime || 0, "goto-time", (a.pendingTime || 0) ? "warning" : "")}
        ${actionKpi("Absences à valider", a.pendingAbsences || 0, "goto-absences", (a.pendingAbsences || 0) ? "warning" : "")}
        ${actionKpi("Rendez-vous aujourd'hui", a.appointmentsToday || 0, "goto-planning")}
        ${actionKpi("Factures échues", a.overdueInvoices || 0, "goto-invoices", (a.overdueInvoices || 0) ? "danger" : "")}
        ${actionKpi("Devis sans réponse", a.pendingQuotes || 0, "goto-quotes")}
        ${actionKpi("Stock faible", a.lowStock || 0, "goto-inventory", (a.lowStock || 0) ? "warning" : "")}
        ${actionKpi("Interventions urgentes", a.urgentWork || 0, "goto-projects", (a.urgentWork || 0) ? "danger" : "")}
        ${actionKpi("Notifications non lues", a.unreadNotifications || 0, "tab-activity")}
      </div>
      ${finance ? `<div class="pro-finance-grid">
        <article><span>CA facturé (hors TVA)</span><b>${money(finance.revenue)}</b></article>
        <article><span>Marge${finance.marginPct == null ? "" : ` · ${finance.marginPct} %`}</span><b>${money(finance.margin)}</b></article>
        <article><span>Coûts des chantiers</span><b>${money(finance.projectCost)}</b></article>
        <article><span>Impayés</span><b>${money(finance.outstanding)}</b></article>
        <article><span>Heures productives</span><b>${Number(finance.productiveHours || 0).toFixed(2)} h</b></article>
      </div>` : ""}
      ${finance?.byCompany?.length ? `<div class="pro-grid-2">
        ${card("Rentabilité par entreprise", simpleRows(finance.byCompany, (x) => `<button type="button" data-pro-action="company-profit" data-company="${esc(x.company)}"><span><b>${esc((state().companies || []).find((c) => String(c.id) === String(x.company))?.name || x.company)}</b><small>CA hors TVA ${money(x.revenue)} · coûts ${money(x.projectCost)} · impayés ${money(x.outstanding)}</small></span><strong>${money(x.margin)}${x.marginPct == null ? "" : ` · ${x.marginPct} %`}</strong></button>`))}
        ${card("Rentabilité par chantier", simpleRows((finance.byProject || []).slice(0, 12), (x) => `<button type="button" data-pro-action="project-central" data-id="${esc(x.id)}"><span><b>${esc(x.title || x.id)}</b><small>${esc(x.id)} · CA hors TVA ${money(x.revenue)} · coûts ${money(x.cost)} · ${Number(x.productiveHours || 0).toFixed(1)} h</small></span><strong>${money(x.margin)}${x.marginPct == null ? "" : ` · ${x.marginPct} %`}</strong></button>`))}
      </div>` : ""}
      <div class="pro-grid-2">
        ${card("Chantiers en retard", `<div class="pro-list">${(out.lists?.overdueProjects || []).map((x) => `<button type="button" data-pro-action="project-central" data-id="${esc(x.id)}"><span><b>${esc(x.title)}</b><small>${esc(x.id)} · prévu ${fmtDate(x.end)}</small></span><strong>Ouvrir</strong></button>`).join("") || empty("Aucun chantier en retard.")}</div>`)}
        ${card("Factures échues", `<div class="pro-list">${(out.lists?.overdueInvoices || []).map((x) => `<button type="button" data-pro-action="goto-invoice" data-id="${esc(x.id)}"><span><b>${esc(x.id)}</b><small>Échéance ${fmtDate(x.due)} · solde ${money(Number(x.amount || 0) - Number(x.paid || 0))}</small></span><strong>Ouvrir</strong></button>`).join("") || empty("Aucune facture échue.")}</div>`)}
        ${card("Stock faible", `<div class="pro-list">${(out.lists?.lowStock || []).map((x) => `<div><span><b>${esc(x.name)}</b><small>Stock ${esc(x.stock)} · minimum ${esc(x.min)}</small></span></div>`).join("") || empty("Aucune alerte stock.")}</div>`)}
        ${card("Interventions urgentes", `<div class="pro-list">${(out.lists?.urgentWork || []).map((x) => `<button type="button" data-pro-action="project-central" data-id="${esc(x.project_id || "")}"><span><b>${esc(x.title)}</b><small>${fmtDateTime(x.scheduled_at)} · ${esc(x.status)}</small></span><strong>Ouvrir</strong></button>`).join("") || empty("Aucune intervention urgente.")}</div>`)}
      </div>`;
  }

  async function renderProjects() {
    const projects = visible("projects").sort((a, b) => String(b.createdAt || b.start || "").localeCompare(String(a.createdAt || a.start || "")));
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Fiche chantier centrale</h3><p class="muted">Le chantier devient le centre de toutes les données opérationnelles.</p></div><label class="pro-filter">Filtrer<input id="proProjectFilter" placeholder="N°, client, adresse, titre…"></label></div>
      <div id="proProjectList" class="pro-project-list">${projectCards(projects)}</div>`;
  }
  function projectCards(projects) {
    return projects.map((p) => {
      const client = (state().clients || []).find((x) => String(x.id) === String(p.clientId));
      return `<article class="card pro-project-card" data-search="${esc([p.id, p.title, p.address, client?.name, p.status].filter(Boolean).join(" ").toLowerCase())}">
        <div><span class="status neutral">${esc(p.status || "—")}</span><h3>${esc(p.title)}</h3><p>${esc(p.id)} · ${esc(client?.name || "Client")}</p><small>${esc(p.address || "")}</small></div>
        <div class="pro-project-progress"><b>${esc(p.progress || 0)}%</b><span><i data-pct="${Math.max(0, Math.min(100, Number(p.progress) || 0))}"></i></span></div>
        ${button("Ouvrir la fiche centrale", "project-central", `data-id="${esc(p.id)}"`, "primary")}
      </article>`;
    }).join("") || `<article class="card empty">Aucun chantier accessible.</article>`;
  }

  function section(title, body) {
    return `<section class="pro-project-section"><h3>${esc(title)}</h3>${body}</section>`;
  }
  function simpleRows(rows, renderer, none = "Aucun élément.") {
    return `<div class="pro-list">${rows.map(renderer).join("") || empty(none)}</div>`;
  }

  // The profitability of the project (profit.js): what was sold, what it cost, the margin.
  function profitHtml(f) {
    const pct = (v) => (v == null ? "" : ` · ${v} %`);
    const line = (label, value, note = "") => `<div class="profit-line"><span>${label}${note ? `<small>${note}</small>` : ""}</span><b>${value}</b></div>`;
    const tone = f.margin < 0 ? "danger" : f.marginPct != null && f.marginPct < 10 ? "warning" : "ok";
    return `<div class="profit">
      <div class="profit-head"><article class="profit-margin ${tone}"><span>Marge à ce jour${pct(f.marginPct)}</span><b>${money(f.margin)}</b><small>Ventes moins coûts, sans la TVA</small></article>${
        f.forecast ? `<article class="profit-forecast"><span>Marge prévue en fin de chantier${pct(f.forecast.marginPct)}</span><b>${money(f.forecast.margin)}</b><small>Prix ${money(f.forecast.priceHT)} − coût prévu ${money(f.forecast.plannedCost)}${f.forecast.hoursUsedPct != null ? ` · ${f.forecast.hoursUsedPct} % des heures prévues utilisées` : ""}</small></article>` : ""
      }</div>
      <div class="pro-grid-2">
        <section class="profit-col"><h4>Ventes</h4>${line("Facturé", money(f.sales.invoicedHT))}${f.sales.creditedHT ? line("Avoirs", "− " + money(f.sales.creditedHT)) : ""}${line("<b>Ventes</b>", `<b>${money(f.sales.salesHT)}</b>`)}${line("Prix convenu", money(f.sales.priceHT), "devis acceptés + plus-values acceptées")}${line("Reste à facturer", money(f.sales.remainingToInvoiceHT))}${line("Encaissé", money(f.sales.paid), "argent reçu, TVA comprise")}</section>
        <section class="profit-col"><h4>Coûts</h4>${line("Main-d’œuvre", money(f.costs.labour), `${f.costs.labourHours} h validées`)}${line("Matériel du stock", money(f.costs.material), `${f.costs.materialLines.length} article${f.costs.materialLines.length > 1 ? "s" : ""} sorti${f.costs.materialLines.length > 1 ? "s" : ""}`)}${line("Achats et dépenses", money(f.costs.purchases), `${f.costs.purchasesCount} dépense${f.costs.purchasesCount > 1 ? "s" : ""}, TVA déduite`)}${line("<b>Coûts</b>", `<b>${money(f.costs.total)}</b>`)}</section>
      </div>
      ${f.costs.people.length ? `<details class="profit-details"><summary>Détail de la main-d’œuvre</summary>${f.costs.people.map((x) => line(esc(x.name || "Salarié"), money(x.cost), `${x.hours} h`)).join("")}</details>` : ""}
      ${f.costs.materialLines.length ? `<details class="profit-details"><summary>Détail du matériel</summary>${f.costs.materialLines.map((x) => line(esc(x.name), money(x.cost), `${x.quantity} ${esc(x.unit)}`)).join("")}</details>` : ""}
      ${f.warnings.length ? `<ul class="profit-warnings">${f.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      <p class="muted profit-note">Coût horaire = salaire + charges patronales, réparti sur les heures réellement travaillées dans l’année. <button type="button" class="link-btn" data-pro-action="profit-settings">Réglages des coûts</button></p>
    </div>`;
  }
  // « Réglages des coûts »: how an hour of work is valued, per company.
  let profitCfg = null;
  async function profitSettings(companyId) {
    core().modal("Réglages des coûts", '<p class="muted">Chargement…</p>');
    try {
      profitCfg = await core().api("profit/settings");
    } catch (error) {
      return (document.getElementById("modalBody").textContent = error.message);
    }
    const c = profitCfg.companies.find((x) => x.id === companyId) || profitCfg.companies[0];
    if (!c) return (document.getElementById("modalBody").textContent = "Aucune entreprise.");
    const s = c.settings;
    const ro = profitCfg.canEdit ? "" : "disabled";
    const field = (name, label, value, min, max, step, help) => `<label>${label}<input type="number" name="${name}" value="${esc(value)}" min="${min}" max="${max}" step="${step}" required ${ro}>${help ? `<small class="muted">${help}</small>` : ""}</label>`;
    document.getElementById("modalBody").innerHTML = `<form id="profitSettingsForm" class="trade-form">${
      profitCfg.companies.length > 1 ? `<label>Entreprise<select name="company" id="profitCompany">${profitCfg.companies.map((x) => `<option value="${esc(x.id)}" ${x.id === c.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : `<input type="hidden" name="company" value="${esc(c.id)}">`
    }<p class="muted">Le coût d’une heure de travail = salaire annuel + charges patronales, divisé par les heures réellement travaillées dans l’année.</p><div class="mv-grid">${field("chargesPercent", "Charges patronales (%)", s.chargesPercent, 0, 100, 0.5, "AVS/AI/APG, AC, LPP, LAA… en plus du salaire")}${field("salariesPerYear", "Salaires par an", s.salariesPerYear, 12, 14, 1, "13 avec le 13e salaire")}${field("weeksPerYear", "Semaines travaillées par an", s.weeksPerYear, 30, 52, 1, "52 moins vacances et jours fériés")}${field("fullTimeHours", "Heures par semaine à plein temps", s.fullTimeHours, 20, 60, 0.5, "si l’horaire du salarié n’est pas indiqué")}${field("purchaseVat", "TVA des achats sans taux (%)", s.purchaseVat, 0, 30, 0.1, "pour les dépenses saisies sans taux")}</div>${
      profitCfg.showRates && c.employees.length
        ? `<h4>Coût horaire par salarié</h4><p class="muted">Calculé depuis le salaire. Pour un sous-traitant ou un cas particulier, indiquez un coût fixe (laisser vide pour le calcul).</p><div class="profit-rates">${c.employees
            .map((e) => `<div class="profit-rate"><span><b>${esc(e.name)}</b><small>${e.source === "missing" ? "Salaire non renseigné" : `Calculé : ${money(e.rate)} / h`}</small></span><input type="number" min="0" max="999" step="0.5" name="rate_${esc(e.id)}" value="${esc(e.fixed || "")}" placeholder="Coût fixe / h" ${ro} aria-label="Coût horaire fixe de ${esc(e.name)}"></div>`)
            .join("")}</div>`
        : ""
    }${profitCfg.canEdit ? '<div class="trade-form-actions"><button type="submit" class="btn primary">Enregistrer</button></div>' : ""}</form>`;
    document.getElementById("profitCompany")?.addEventListener("change", (e) => profitSettings(e.target.value));
  }
  document.addEventListener("submit", async (event) => {
    if (event.target.id !== "profitSettingsForm") return;
    event.preventDefault();
    const form = event.target;
    const v = Object.fromEntries(new FormData(form));
    const rates = {};
    for (const [k, val] of Object.entries(v)) if (k.startsWith("rate_")) rates[k.slice(5)] = val === "" ? "" : Number(val);
    try {
      await core().api("profit/settings", { company: v.company, chargesPercent: Number(v.chargesPercent), salariesPerYear: Number(v.salariesPerYear), weeksPerYear: Number(v.weeksPerYear), fullTimeHours: Number(v.fullTimeHours), purchaseVat: Number(v.purchaseVat), rates });
      core().toast("Réglages des coûts enregistrés.");
      core().closeModal(true);
    } catch (error) {
      core().toast(error.message);
    }
  });
  // ---- The full project sheet: a header, the key figures, the actions, then one tab per subject ----
  const icon = (name) => window.SGOIcon?.(name) || "";
  const statusBadge = (s) => (s ? core().badge?.(s) || `<span class="status neutral">${esc(s)}</span>` : "");
  const validated = (t) => t?.status === "Validé" || t?.status === "Validée";
  const isPhotoDoc = (d) => /^image\//.test(d?.mime || "") || /\.(jpe?g|png|webp)$/i.test(d?.name || "");
  const hours = (n) => `${Number(n || 0).toLocaleString("fr-CH", { maximumFractionDigits: 2 })} h`;
  const tile = (label, name, attrs, kind = "") => `<button type="button" class="pj-action${kind ? " " + kind : ""}" ${attrs}>${icon(name)}<span>${esc(label)}</span></button>`;
  const rowList = (rows, render, none) => (rows.length ? `<ul class="pj-list">${rows.map(render).join("")}</ul>` : `<p class="muted">${esc(none)}</p>`);
  const row = (iconName, title, sub, end = "") => `<li><span class="pj-file-icon">${icon(iconName)}</span><span class="pj-list-main"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span>${end}</li>`;
  const block = (title, body, extra = "") => `<section class="pj-section"><div class="pj-section-head"><h3>${title}</h3>${extra}</div>${body}</section>`;
  const count = (n) => `<span class="pj-count">${n}</span>`;
  const PROJECT_TABS = [
    ["overview", "Aperçu"],
    ["files", "Photos & documents"],
    ["work", "Heures & achats"],
    ["money", "Finances"],
    ["handover", "Réception"],
    ["history", "Historique"],
  ];
  function showProjectTab(root, tab) {
    for (const b of root.querySelectorAll("[data-project-tab]")) {
      const on = b.dataset.projectTab === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
    for (const panel of root.querySelectorAll("[data-project-panel]")) panel.hidden = panel.dataset.projectPanel !== tab;
    cache.projectTab = tab;
  }
  async function openProject(id, wantTab = "") {
    if (!id) throw new Error("Chantier introuvable.");
    const out = await api("project/" + encodeURIComponent(id));
    // A repair opens on its report (« bon de dépannage »).
    const repair = out.project.kind === "repair" && window.SGORepair;
    if (cache.project?.project?.id !== out.project.id) cache.projectTab = repair ? "repair" : "overview";
    if (wantTab) cache.projectTab = wantTab;
    cache.project = out;
    const p = out.project;
    const finance = out.finance;
    const team = out.team || [];
    const time = (out.time || []).slice().sort((a, b) => String(b.date || b.startedAt || "").localeCompare(String(a.date || a.startedAt || "")));
    const docs = out.documents || [];
    const photos = docs.filter(isPhotoDoc);
    const others = docs.filter((d) => !isPhotoDoc(d));
    const expenses = (out.expenses || []).slice().sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const work = out.workOrders || [];
    const role = profile().role;
    const staff = privileged();
    const canApprove = ["admin", "direction", "hr", "manager"].includes(role);
    const canDeleteDoc = (d) => ["admin", "direction", "manager", "hr", "accounting"].includes(role) || (role === "employee" && String(d.uploadedBy) === String(profile().id));
    const progress = Math.max(0, Math.min(100, Number(p.progress) || 0));
    const doneHours = time.filter(validated).reduce((n, x) => n + Number(x.hours || 0), 0);
    const waitingHours = time.filter((x) => !validated(x)).reduce((n, x) => n + Number(x.hours || 0), 0);
    const spent = expenses.reduce((n, x) => n + Number(x.amount || 0), 0);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
    const upcoming = [...(out.planning || []).map((x) => ({ when: x.date, text: `${fmtDate(x.date)} · ${esc(x.start || "")}–${esc(x.end || "")}`, who: person(x.employeeId), title: x.title || x.location || "Intervention" })), ...(out.appointments || []).map((x) => ({ when: String(x.starts_at || "").slice(0, 10), text: fmtDateTime(x.starts_at), who: x.status || "", title: x.title || "Rendez-vous" }))]
      .filter((x) => !x.when || x.when >= today)
      .sort((a, b) => String(a.when).localeCompare(String(b.when)))
      .slice(0, 8);
    const C = window.SGOContacts;
    const phone = out.client && C ? C.phones(out.client)[0]?.number : out.client?.phone;
    const email = out.client && C ? C.emails(out.client)[0]?.address : out.client?.email;

    const actions = [
      !["Terminé", "Payé", "Archivé"].includes(p.status) && staff ? tile(repair ? "Terminer et facturer" : "Terminer le chantier", "check", `data-pro-action="finish-project" data-id="${esc(p.id)}"`, "main") : "",
      out.conversation
        ? tile("Discussion", "message", `data-pro-action="open-conversation" data-key="thread:${esc(out.conversation.id)}"`)
        : ["admin", "direction", "manager"].includes(role) ? tile("Créer la discussion", "message", `data-action="chat-create-project" data-id="${esc(p.id)}"`) : "",
      p.address ? tile("Y aller", "go", `data-action="go-to" data-id="${esc(p.address)}"`) : "",
      ["admin", "direction", "manager"].includes(role) ? tile("Modifier le suivi", "edit", `data-action="project-edit" data-id="${esc(p.id)}"`) : "",
    ].filter(Boolean);
    const kpi = (label, value, extra = "", cls = "") => `<div class="pj-kpi${cls ? " " + cls : ""}"><span>${label}</span><b>${value}</b>${extra ? `<small>${extra}</small>` : ""}</div>`;
    const kpis = [
      kpi("Heures validées", hours(doneHours), waitingHours ? `${hours(waitingHours)} à valider` : "Tout est validé", waitingHours ? "tone-warning" : ""),
      kpi("Achats", money(spent), `${expenses.length} achat${expenses.length > 1 ? "s" : ""}`),
      kpi("Photos & documents", String(docs.length), `${photos.length} photo${photos.length > 1 ? "s" : ""}`),
      finance ? kpi("Marge (hors TVA)", money(finance.margin), finance.marginPct == null ? "" : finance.marginPct + " %", finance.margin < 0 ? "tone-danger" : finance.marginPct != null && finance.marginPct < 10 ? "tone-warning" : "tone-ok") : "",
    ].join("");

    const overview = `<div class="pj-infos">
        <div class="pj-info"><span class="pj-label">${icon("user")} Client</span><b>${esc(out.client?.name || "—")}</b>${phone ? `<a href="tel:${esc(String(phone).replace(/[^\d+]/g, ""))}">${esc(phone)}</a>` : ""}${email ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : ""}</div>
        <div class="pj-info"><span class="pj-label">${icon("pin")} Lieu du chantier</span>${p.address ? `<b>${esc(p.address)}</b>` : '<span class="muted">Adresse non indiquée</span>'}</div>
        <div class="pj-info"><span class="pj-label">${icon("calendar")} Dates</span><b>${p.start || p.end ? `${fmtDate(p.start)} → ${fmtDate(p.end)}` : "Non planifiées"}</b><small class="muted">${esc(out.company?.name || p.company || "")}</small></div>
        <div class="pj-info"><span class="pj-label">${icon("users")} Équipe</span>${team.length ? `<ul class="pj-team">${team.map((x) => `<li><span class="pj-initial" aria-hidden="true">${esc(String(x.name || "?").trim().slice(0, 1).toUpperCase())}</span>${esc(x.name)}</li>`).join("")}</ul>` : '<span class="muted">Personne n’est encore affecté.</span>'}${p.managerName || p.responsible ? `<small class="muted">Responsable : ${esc(p.managerName || p.responsible)}</small>` : ""}</div>
      </div>
      ${p.description ? `<p class="pj-description preserve-lines">${esc(p.description)}</p>` : ""}
      ${block("Prochaines interventions", rowList(upcoming, (x) => row("calendar", esc(x.title), `${x.text}${x.who ? " · " + esc(x.who) : ""}`), "Rien de planifié."))}
      <div class="pf-grid-3">
        ${block(`Tâches ${count((out.tasks || []).length)}`, rowList(out.tasks || [], (x) => row("check", esc(x.title), `${esc(x.status || "")}${x.due_date ? " · " + fmtDate(x.due_date) : ""}`), "Aucune tâche."))}
        ${block(`Jalons ${count((out.milestones || []).length)}`, rowList(out.milestones || [], (x) => row("pin", esc(x.title), `${esc(x.status || "")}${x.due_date ? " · " + fmtDate(x.due_date) : ""}`), "Aucun jalon."))}
        ${block(`Checklist ${count((out.checklist || []).length)}`, rowList(out.checklist || [], (x) => row(x.completed ? "check" : "clock", esc(x.label), x.completed ? "Fait" : "À faire"), "Aucun point de contrôle."))}
      </div>`;

    const filesPanel = `${block(`Photos ${count(photos.length)}`, photos.length ? `<ul class="pj-photos">${photos.map((d) => `<li><button type="button" class="pj-photo" data-action="photo-open" data-id="${esc(d.id)}" title="${esc(d.name)}"><img data-doc-thumb="${esc(d.id)}" alt="${esc(d.name)}"></button>${canDeleteDoc(d) ? `<button type="button" class="pj-icon-btn pj-photo-del" data-action="record-delete" data-id="documents:${esc(d.id)}" title="Supprimer ${esc(d.name)}" aria-label="Supprimer ${esc(d.name)}">${icon("trash")}</button>` : ""}</li>`).join("")}</ul>` : '<p class="muted">Aucune photo. Utilisez « Photos » ci-dessus pour en ajouter plusieurs d’un coup.</p>')}
      ${block(`Documents ${count(others.length)}`, rowList(others, (d) => row("file", esc(d.name), [d.createdAt ? fmtDate(d.createdAt) : "", d.size ? Math.ceil(d.size / 1024) + " Ko" : "", d.visibility === "client" ? "partagé avec le client" : ""].filter(Boolean).join(" · "), `<span class="pj-list-actions"><button type="button" class="btn secondary" data-action="download" data-id="${esc(d.id)}">Télécharger</button>${canDeleteDoc(d) ? `<button type="button" class="pj-icon-btn" data-action="record-delete" data-id="documents:${esc(d.id)}" title="Supprimer ${esc(d.name)}" aria-label="Supprimer ${esc(d.name)}">${icon("trash")}</button>` : ""}</span>`), "Aucun document."))}
      ${(out.reports || []).length ? block(`Rapports journaliers ${count(out.reports.length)}`, rowList(out.reports, (x) => row("file", `Rapport du ${fmtDate(x.report_date)}`, esc(x.summary || ""))), "") : ""}
      ${(out.photoMeta || []).length ? block("Albums photo", rowList(out.photoMeta, (x) => row("image", esc(x.album), `${esc(x.note || "")}${(x.annotation || []).length ? ` · ${(x.annotation || []).length} annotation(s)` : ""}`)), "") : ""}`;

    const workPanel = `${block(`Heures ${count(time.length)}`, rowList(time, (x) => row("clock", esc(person(x.employeeId)), `${fmtDate((x.date || x.startedAt || "").slice(0, 10))}${x.start && x.end ? ` · ${esc(x.start)}–${esc(x.end)}` : ""}`, `<b class="pj-amount">${hours(x.hours)}</b>${statusBadge(x.status)}${canApprove && !validated(x) ? `<button type="button" class="btn primary" data-pro-action="approve-time" data-id="${esc(x.id)}" data-project="${esc(p.id)}">Valider</button>` : ""}`), "Aucune heure saisie pour ce chantier."), `<span class="muted">${hours(doneHours)} validées${waitingHours ? ` · ${hours(waitingHours)} à valider` : ""}</span>`)}
      ${block(`Achats ${count(expenses.length)}`, rowList(expenses, (x) => row("receipt", esc(x.supplier || "Achat"), [fmtDate(x.date), x.reference ? "N° " + esc(x.reference) : "", x.vatMode === "none" ? "sans TVA" : x.amountHT !== undefined ? "HT " + money(x.amountHT) : ""].filter(Boolean).join(" · "), `<b class="pj-amount">${money(x.amount)}</b>${staff ? `<button type="button" class="btn secondary" data-action="expense-edit" data-id="${esc(x.id)}" data-project="${esc(p.id)}" data-return="full">Modifier</button>` : ""}`), "Aucun achat. Utilisez « Achat » ci-dessus pour enregistrer un ticket ou une facture."), expenses.length ? `<span class="muted">${money(spent)} payés</span>` : "")}
      ${block(`Matériel du stock ${count((out.materialMovements || []).length)}`, rowList(out.materialMovements || [], (x) => row("archive", esc(x.item_name || x.inventory_id), `${Number(x.quantity) < 0 ? "Sorti pour le chantier" : "Rentré en stock"} · ${esc(Math.abs(Number(x.quantity)))} ${esc(x.item_unit || "")}${x.created_at ? " · " + fmtDate(x.created_at) : ""}`), "Aucun matériel sorti du stock pour ce chantier."))}`;

    const moneyPanel = `${finance ? block("Rentabilité <small class=\"muted\">hors TVA</small>", profitHtml(finance)) : ""}
      <div class="pf-grid-3">
        ${block(`Devis ${count((out.quotes || []).length)}`, rowList(out.quotes || [], (x) => row("file", esc(x.id), `${money(x.amount)}${x.title ? " · " + esc(x.title) : ""}`, `${statusBadge(x.status)}<button type="button" class="btn secondary" data-pro-action="open-finance" data-kind="quotes" data-id="${esc(x.id)}">Ouvrir</button>`), "Aucun devis."))}
        ${block(`Factures ${count((out.invoices || []).length)}`, rowList(out.invoices || [], (x) => row("file", esc(x.id), `${money(x.amount)}${x.title ? " · " + esc(x.title) : ""}`, `${statusBadge(x.status)}<button type="button" class="btn secondary" data-pro-action="open-finance" data-kind="invoices" data-id="${esc(x.id)}">Ouvrir</button>`), "Aucune facture."))}
        ${block(`Paiements ${count((out.payments || []).length)}`, rowList(out.payments || [], (x) => row("check", money(x.amount), `${fmtDate(x.date)}${x.method ? " · " + esc(x.method) : ""}${x.kind === "credit" ? " · avoir" : ""}`), "Aucun paiement."))}
      </div>
      ${block(`Plus-values ${count((out.changeOrders || []).length)}`, rowList(out.changeOrders || [], (x) => row("plus", `${esc(x.title)} · ${money(x.amount)}`, `${esc(x.status || "")}${x.client_signature ? ` · signé par ${esc(x.client_signature)}` : ""}`), "Aucune plus-value."))}`;

    const acceptance = out.acceptance
      ? `<div class="pj-infos"><div class="pj-info"><span class="pj-label">${icon("check")} Statut</span><b>Réception signée</b><small class="muted">${fmtDateTime(out.acceptance.signed_at)}</small></div><div class="pj-info"><span class="pj-label">${icon("user")} Signataire</span><b>${esc(out.acceptance.signer_name)}</b>${out.acceptance.notes ? `<small class="muted">${esc(out.acceptance.notes)}</small>` : ""}</div></div><div class="pf-buttons"><a class="btn secondary" href="/api/pro/project/${encodeURIComponent(p.id)}/acceptance.pdf">Télécharger le PV</a>${proCan("project.acceptance") ? button("Refaire la signature", "project-acceptance", `data-id="${esc(p.id)}"`) : ""}</div>`
      : `<div class="pf-empty"><p class="muted">Aucune réception signée pour ce chantier.</p>${proCan("project.acceptance") || role === "client" ? button("Faire signer la réception", "project-acceptance", `data-id="${esc(p.id)}"`, "primary") : ""}</div>`;
    const handoverPanel = `${block("Réception du chantier", acceptance)}
      ${block(`Réserves ${count((out.punch || []).length)}`, rowList(out.punch || [], (x) => row("alert", esc(x.title), `${esc(x.severity || "")}`, statusBadge(x.status)), "Aucune réserve."))}
      ${block(`Interventions & signatures ${count(work.length)}`, rowList(work, (x) => row("briefcase", esc(x.title), `${fmtDateTime(x.scheduled_at)}${x.customer_signature ? ` · signé par ${esc(x.customer_signature)}` : " · signature en attente"}`, `${statusBadge(x.status)}<a class="btn secondary" href="/api/pro/intervention/${encodeURIComponent(x.id)}.pdf">PDF</a>`), "Aucun bon d’intervention."))}`;
    const historyPanel = block("Historique des modifications", rowList(out.history || [], (x) => row("clock", esc(x.event_type), `${fmtDateTime(x.created_at)}${x.entity_type ? " · " + esc(x.entity_type) : ""}`), "Aucune activité enregistrée."));

    // A repair shows its report first (on a phone, right under the title); the figures go to
    // « Aperçu », the actions and « Ajouter » under the report.
    const kpiBlock = `<div class="pj-kpis">${kpis}</div>`;
    const actionBlock = `${actions.length ? `<nav class="pj-actions" aria-label="Actions du chantier">${actions.join("")}</nav>` : ""}${core().projectAddBar?.(p.id, "full") || ""}`;
    const panels = { ...(repair ? { repair: window.SGORepair.panel(out) + actionBlock } : {}), overview: repair ? kpiBlock + overview : overview, files: filesPanel, work: workPanel, money: moneyPanel, handover: handoverPanel, history: historyPanel };
    const tab = cache.projectTab && panels[cache.projectTab] ? cache.projectTab : "overview";
    const tabCount = { files: docs.length, work: time.length + expenses.length };
    core().modal(p.title || `Chantier ${p.id}`, `<div class="pj-sheet pf-sheet" data-project="${esc(p.id)}">
      <header class="pj-head">
        <div class="pj-tags">${statusBadge(p.status)}${repair ? `<span class="pj-ref pj-kind">${icon("repair")} Dépannage</span>` : ""}<span class="pj-ref">${esc(p.id)}</span>${out.company?.name ? `<span class="pj-ref">${esc(out.company.name)}</span>` : ""}</div>
        <div class="pj-progress"><div><span>Avancement</span><b>${progress} %</b></div><progress max="100" value="${progress}" aria-label="Avancement ${progress} %"></progress></div>
      </header>
      ${repair ? "" : kpiBlock + actionBlock}
      <div class="pf-tabs" role="tablist" aria-label="Rubriques du chantier">${[...(repair ? [["repair", "Bon de dépannage"]] : []), ...PROJECT_TABS].filter(([k]) => k !== "money" || role !== "employee").map(([k, label]) => `<button type="button" role="tab" data-pro-action="project-tab" data-project-tab="${k}" class="${k === tab ? "active" : ""}" aria-selected="${k === tab}">${esc(label)}${tabCount[k] ? ` <span class="pj-count">${tabCount[k]}</span>` : ""}</button>`).join("")}</div>
      ${Object.entries(panels).map(([k, html]) => `<div class="pf-panel" role="tabpanel" data-project-panel="${k}"${k === tab ? "" : " hidden"}>${html}</div>`).join("")}
    </div>`);
  }

  function projectAcceptanceForm(projectId) {
    const project = (state().projects || []).find((x) => String(x.id) === String(projectId)) || cache.project?.project || {};
    const existing = cache.project?.project?.id === projectId ? cache.project?.acceptance : null;
    core().modal("Réception du chantier", `<form id="proForm" data-kind="project-acceptance" data-project-id="${esc(projectId)}">
      <p><b>${esc(project.title || projectId)}</b></p>
      <label>Nom du signataire<input name="signerName" required maxlength="200" value="${esc(existing?.signer_name || profile().name || "")}"></label>
      <label>Signature électronique<input name="signature" required maxlength="2000" autocomplete="off" placeholder="Nom / validation électronique" value="${esc(existing?.signature || "")}"></label>
      <label>Observations / réserves<textarea name="notes" maxlength="3000" placeholder="Facultatif">${esc(existing?.notes || "")}</textarea></label>
      <label class="pro-check"><input type="checkbox" name="confirmed" required> Je confirme que le signataire valide la réception du chantier et les observations ci-dessus.</label>
      <p class="muted">La signature, l'utilisateur et l'horodatage sont conservés dans l'historique du chantier. Un PV PDF est généré automatiquement.</p>
      <p id="formError" class="error"></p><button class="btn primary" type="submit">Signer la réception</button>
    </form>`);
  }

  function shiftDate(value, days) {
    const d = new Date(value + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  function weekDates(value) {
    const d = new Date(value + "T12:00:00Z");
    const day = d.getUTCDay();
    const start = shiftDate(value, -((day + 6) % 7));
    return Array.from({ length: 7 }, (_, i) => shiftDate(start, i));
  }
  function monthDates(value) {
    const d = new Date(value + "T12:00:00Z");
    const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    const start = shiftDate(first.toISOString().slice(0, 10), -((first.getUTCDay() + 6) % 7));
    const end = shiftDate(last.toISOString().slice(0, 10), (7 - ((last.getUTCDay() + 6) % 7) - 1));
    const dates = [];
    for (let x = start; x <= end; x = shiftDate(x, 1)) dates.push(x);
    return dates;
  }
  function planningRows() {
    return visible("planning").slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  }
  function conflict(row, all) {
    return all.some((x) => String(x.id) !== String(row.id) && String(x.employeeId) === String(row.employeeId) && x.date === row.date && x.start < row.end && x.end > row.start);
  }
  function shiftHtml(row, all) {
    const vehicle = (state().vehicles || []).find((x) => String(x.id) === String(row.vehicleId || "")),
      equipment = (row.toolIds || []).length,
      companyClass = "company-" + String(row.company || "group").replace(/[^a-z0-9_-]/gi, "").toLowerCase();
    return `<article class="pro-shift ${companyClass} ${conflict(row, all) ? "conflict" : ""}" draggable="true" data-pro-shift="${esc(row.id)}"><b>${esc(row.start)}–${esc(row.end)}</b><span>${esc(person(row.employeeId))}</span><small>${esc(projectName(row.project))}</small>${vehicle || equipment ? `<small>🚐 ${esc(vehicle?.plate || "—")} · 🧰 ${equipment}</small>` : ""}</article>`;
  }
  async function renderPlanning() {
    const all = planningRows();
    const dates = planMode === "day" ? [planDate] : planMode === "month" ? monthDates(planDate) : weekDates(planDate);
    const body = planMode === "day"
      ? `<div class="pro-day-plan pro-drop-zone" data-pro-drop-date="${esc(planDate)}">${all.filter((x) => x.date === planDate).map((x) => shiftHtml(x, all)).join("") || empty("Aucune affectation ce jour.")}</div>`
      : `<div class="${planMode === "month" ? "pro-month-plan" : "pro-week-plan"}">${dates.map((date) => `<section class="pro-plan-day pro-drop-zone ${date === planDate ? "selected" : ""}" data-pro-drop-date="${esc(date)}"><header><b>${fmtDate(date)}</b></header>${all.filter((x) => x.date === date).map((x) => shiftHtml(x, all)).join("")}</section>`).join("")}</div>`;
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Planning visuel</h3><p class="muted">Glissez une affectation sur une autre date. Les conflits salariés, véhicules et équipements sont contrôlés.</p></div><div class="pro-planning-controls">${button("Nouvelle affectation", "plan-new", "", "primary")}${button("‹", "plan-prev")}<input id="proPlanDate" type="date" value="${esc(planDate)}">${button("Aujourd'hui", "plan-today")}${button("›", "plan-next")}<select id="proPlanMode"><option value="day" ${planMode === "day" ? "selected" : ""}>Jour</option><option value="week" ${planMode === "week" ? "selected" : ""}>Semaine</option><option value="month" ${planMode === "month" ? "selected" : ""}>Mois</option></select></div></div>${body}`;
  }

  function planningBulkForm() {
    const projects = visible("projects"),
      employees = visible("employees"),
      vehicles = visible("vehicles"),
      tools = visible("tools");
    core().modal("Nouvelle affectation planning", `<form id="proForm" data-kind="planning-bulk">
      <label>Chantier<select name="projectId" required>${projects.map((x) => `<option value="${esc(x.id)}">${esc(x.id)} · ${esc(x.title)}</option>`).join("")}</select></label>
      <label>Salariés <small class="muted">Ctrl/Cmd ou appui multiple</small><select name="employeeIds" multiple size="7" required>${employees.map((x) => `<option value="${esc(x.id)}">${esc(x.name)} · ${esc(x.job || "")}</option>`).join("")}</select></label>
      <div class="pro-grid-3">
        <label>Date<input type="date" name="date" required value="${esc(planDate)}"></label>
        <label>Début<input type="time" name="start" required value="07:30"></label>
        <label>Fin<input type="time" name="end" required value="16:30"></label>
      </div>
      <label>Lieu<input name="location" maxlength="300" placeholder="Adresse chantier ou autre lieu"></label>
      <label>Véhicule<select name="vehicleId"><option value="">Aucun véhicule</option>${vehicles.map((x) => `<option value="${esc(x.id)}">${esc(x.plate || x.id)} · ${esc([x.brand,x.model].filter(Boolean).join(" "))}</option>`).join("")}</select></label>
      <label>Équipements / outillage<select name="toolIds" multiple size="6">${tools.map((x) => `<option value="${esc(x.id)}">${esc(x.name || x.id)}</option>`).join("")}</select></label>
      <p class="muted">Les absences et les collisions de salarié, véhicule ou équipement sont bloquées avant enregistrement.</p>
      <p id="formError" class="error"></p><button class="btn primary" type="submit">Planifier</button>
    </form>`);
  }

  async function renderActivity() {
    const out = await api("activity");
    cache.activity = out;
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Centre de notifications & activités</h3><p class="muted">Tout ce qui change dans l'application, au même endroit.</p></div><div>${proCan("notification.manage") ? button("Préférences", "notification-prefs") : ""} ${button("Tout marquer comme lu", "read-all")}</div></div>
      <div class="pro-grid-2">
        ${card("Notifications", simpleRows(out.notifications || [], (x) => `<button type="button" class="${x.read_at ? "" : "unread"}" data-pro-action="read-notification" data-id="${esc(x.id)}"><span><b>${esc(x.title)}</b><small>${esc(x.body || "")} · ${fmtDateTime(x.created_at)}</small></span>${x.read_at ? "" : "<i>●</i>"}</button>`, "Aucune notification."))}
        ${card("Activité du groupe", simpleRows(out.events || [], (x) => `<div><span><b>${esc(x.event_type)}</b><small>${fmtDateTime(x.created_at)} · ${esc(x.company || "Groupe")}${x.project_id ? ` · ${esc(x.project_id)}` : ""}</small></span></div>`, "Aucune activité."))}
      </div>`;
  }

  async function notificationPreferencesForm() {
    const out = await api("notification-preferences");
    const labels = {
      messages: "Messages",
      planning: "Planning",
      projects: "Chantiers",
      finance: "Devis, factures & paiements",
      crm: "CRM / relances",
      stock: "Stock faible / achats",
      maintenance: "Maintenance / échéances",
      hr: "RH / absences / heures",
      system: "Système / sécurité",
    };
    core().modal("Préférences de notifications", `<form id="proForm" data-kind="notification-preferences">
      <div class="pro-module-grid">${Object.entries(out.categories || {}).map(([key, enabled]) => `<label><input type="checkbox" name="category:${esc(key)}" ${enabled ? "checked" : ""}> ${esc(labels[key] || key)}</label>`).join("")}</div>
      <hr>
      <label class="pro-check"><input type="checkbox" name="quietEnabled" ${out.quietHours?.enabled ? "checked" : ""}> Activer les heures silencieuses</label>
      <div class="pro-grid-2"><label>Début<input type="time" name="quietStart" value="${esc(out.quietHours?.start || "21:00")}"></label><label>Fin<input type="time" name="quietEnd" value="${esc(out.quietHours?.end || "07:00")}"></label></div>
      <p class="muted">Les préférences servent de filtre central pour les alertes ciblées. Les alertes système critiques restent visibles dans le centre d'activité.</p>
      <p id="formError" class="error"></p><button class="btn primary" type="submit">Enregistrer</button>
    </form>`);
  }

  async function renderTrash() {
    const out = await api("trash");
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Corbeille 30 jours</h3><p class="muted">Les éléments importants peuvent être restaurés avant suppression définitive.</p></div></div>
      <div class="pro-list pro-trash">${(out.items || []).map((x) => `<article class="card"><span><b>${esc(x.label || x.entity_id)}</b><small>${esc(({ invoices: "Facture", quotes: "Devis", clients: "Client", projects: "Chantier", documents: "Document", inventory: "Article du stock", suppliers: "Fournisseur", vehicles: "Véhicule", tools: "Outil", maintenance: "Maintenance" })[x.entity_type] || x.entity_type)} · supprimé ${fmtDateTime(x.deleted_at)} · purge prévue ${fmtDateTime(x.purge_after)}</small></span><div>${button("Restaurer", "restore-trash", `data-id="${esc(x.id)}"`, "primary")} ${direction() ? button("Supprimer définitivement", "purge-trash", `data-id="${esc(x.id)}"`, "danger") : ""}</div></article>`).join("") || `<article class="card empty">La corbeille est vide.</article>`}</div>`;
  }

  async function renderPermissions() {
    const [out, roleOut] = await Promise.all([api("permissions"), api("roles")]);
    cache.permissions = out;
    cache.roleTemplates = roleOut;
    const roleName = (id) => (roleOut.roles || []).find((role) => String(role.id) === String(id))?.name || "";
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Permissions fines</h3><p class="muted">Au-delà des rôles : salaires, factures, marges, RH, exports, suppressions, etc.</p></div></div>
      <div class="pro-permission-users">${(out.users || []).map((u) => `<article class="card"><div><b>${esc(u.name)}</b><small>${esc(u.role)} · ${esc(u.company)}${u.role_template_id ? " · profil : " + esc(roleName(u.role_template_id)) : ""}</small></div>${button("Configurer", "permission-user", `data-id="${esc(u.id)}"`, "primary")}</article>`).join("")}</div>`;
  }
  function openPermission(userId) {
    const out = cache.permissions || {};
    const user = (out.users || []).find((x) => String(x.id) === String(userId));
    if (!user) return;
    const row = (key, label) => `<tr><td>${esc(label)}</td><td><input type="checkbox" name="grants" value="${esc(key)}" ${(user.grants || []).includes(key) ? "checked" : ""}></td><td><input type="checkbox" name="denials" value="${esc(key)}" ${(user.denials || []).includes(key) ? "checked" : ""}></td></tr>`;
    const roles = cache.roleTemplates?.roles || [];
    core().modal("Permissions · " + user.name, `<form id="proForm" data-kind="permissions" data-user-id="${esc(user.id)}"><p class="muted">Vous pouvez appliquer un profil réutilisable ou rester en réglage manuel.</p><label>Profil personnalisé<select name="roleTemplateId"><option value="">Réglage manuel</option>${roles.map((role) => `<option value="${esc(role.id)}" ${String(user.role_template_id || "") === String(role.id) ? "selected" : ""}>${esc(role.name)}</option>`).join("")}</select></label><div class="table"><table><thead><tr><th>Permission</th><th>Autoriser</th><th>Refuser</th></tr></thead><tbody>${(out.catalog || []).map((x) => row(x.key, x.label)).join("")}</tbody></table></div><button class="btn primary" type="submit">Enregistrer</button><p id="formError" class="error"></p></form>`);
  }

  async function renderSettings() {
    const [out, roleOut] = await Promise.all([api("settings"), api("roles")]);
    cache.settings = out;
    cache.roleTemplates = roleOut;
    const moduleLabels = { dashboard: "Tableau de bord", employees: "RH / salariés", time: "Pointage", planning: "Planning", absences: "Absences", projects: "Chantiers", crm: "CRM", quotes: "Devis", invoices: "Factures", payments: "Paiements", inventory: "Stock", vehicles: "Véhicules", tools: "Outillage", maintenance: "Maintenance", documents: "Documents", messaging: "Messagerie", reports: "Rapports", clientPortal: "Portail client" };
    host.innerHTML = `<div class="pro-toolbar"><div><h3>Préparation à la vente</h3><p class="muted">Chaque futur client peut avoir sa marque, ses modules et une base de données isolée.</p></div></div>
      <form id="proForm" data-kind="settings" class="pro-settings">
        ${card("Marque / White-label", `<label>Nom de l'application<input name="companyName" value="${esc(out.companyName)}"></label><label>Clé client / tenant<input name="tenantKey" value="${esc(out.tenantKey)}"></label><label>Logo URL<input name="logoUrl" value="${esc(out.logoUrl)}"></label><div class="pro-grid-2"><label>Couleur principale<input name="primaryColor" value="${esc(out.primaryColor)}"></label><label>Couleur accent<input name="accentColor" value="${esc(out.accentColor)}"></label></div><label>Domaine personnalisé<input name="customDomain" value="${esc(out.whiteLabel?.customDomain || "")}" placeholder="app.client.ch"></label><label>E-mail support<input name="supportEmail" value="${esc(out.whiteLabel?.supportEmail || "")}"></label><label>Coordonnées bancaires / IBAN<textarea name="bankCoordinates" maxlength="1000">${esc(out.whiteLabel?.bankCoordinates || "")}</textarea></label><label>Mode TVA<select name="vatMode"><option value="configurable" ${(out.whiteLabel?.vatMode || "configurable") === "configurable" ? "selected" : ""}>Configurable par client</option><option value="taxable" ${out.whiteLabel?.vatMode === "taxable" ? "selected" : ""}>Assujetti TVA</option><option value="non-taxable" ${out.whiteLabel?.vatMode === "non-taxable" ? "selected" : ""}>Non assujetti</option></select></label>`)}
        ${card("Modules activables", `<div class="pro-module-grid">${Object.entries(out.modules || {}).map(([key, enabled]) => `<label><input type="checkbox" name="module:${esc(key)}" ${enabled ? "checked" : ""}> ${esc(moduleLabels[key] || key)}</label>`).join("")}</div>`)}
        ${card("Rôles personnalisés", `<div class="pro-card-head"><p class="muted">Créez des profils réutilisables avec permissions et modules propres.</p>${button("Nouveau rôle", "role-new", "", "primary")}</div><div class="pro-list">${(roleOut.roles || []).map((role) => `<div><span><b>${esc(role.name)}</b><small>${esc(role.description || "")} · ${(role.permissions || []).length} permission(s)</small></span><div>${button("Modifier", "role-edit", `data-id="${esc(role.id)}"`)} ${button("Archiver", "role-archive", `data-id="${esc(role.id)}"`, "danger")}</div></div>`).join("") || "<p>Aucun rôle personnalisé.</p>"}</div>`)}
        ${card("Abonnement", `<div class="pro-grid-3"><label>Plan<input name="plan" value="${esc(out.billing?.plan || "internal")}"></label><label>Statut<input name="billingStatus" value="${esc(out.billing?.status || "active")}"></label><label>Utilisateurs / sièges<input type="number" min="1" name="seats" value="${esc(out.billing?.seats || "")}"></label></div><p class="muted">Isolation prévue : <b>${esc(out.isolation)}</b>. Pour les clients externes, le modèle recommandé est une base PostgreSQL + stockage fichiers séparés par client.</p>`)}
        <button class="btn primary" type="submit">Enregistrer la configuration</button><p id="formError" class="error"></p>
      </form>`;
  }

  function roleTemplateForm(roleId="") {
    const out=cache.roleTemplates || {roles:[],catalog:[],modules:{}};
    const role=(out.roles||[]).find((item)=>String(item.id)===String(roleId)) || {id:"",name:"",description:"",permissions:[],modules:{}};
    const moduleLabels = { dashboard: "Tableau de bord", employees: "RH / salariés", time: "Pointage", planning: "Planning", absences: "Absences", projects: "Chantiers", crm: "CRM", quotes: "Devis", invoices: "Factures", payments: "Paiements", inventory: "Stock", vehicles: "Véhicules", tools: "Outillage", maintenance: "Maintenance", documents: "Documents", messaging: "Messagerie", reports: "Rapports", clientPortal: "Portail client" };
    core().modal(role.id ? "Modifier le rôle" : "Nouveau rôle", `<form id="proForm" data-kind="role-template" data-role-id="${esc(role.id)}"><label>Nom du rôle<input name="name" required maxlength="120" value="${esc(role.name)}" placeholder="Chef d'équipe, secrétaire…"></label><label>Description<textarea name="description" maxlength="1000">${esc(role.description||"")}</textarea></label><h4>Permissions</h4><div class="pro-module-grid">${(out.catalog||[]).map((item)=>`<label><input type="checkbox" name="rolePermission" value="${esc(item.key)}" ${(role.permissions||[]).includes(item.key)?"checked":""}> ${esc(item.label)}</label>`).join("")}</div><h4>Modules visibles</h4><div class="pro-module-grid">${Object.keys(out.modules||{}).map((key)=>`<label><input type="checkbox" name="roleModule" value="${esc(key)}" ${role.modules?.[key]!==false?"checked":""}> ${esc(moduleLabels[key]||key)}</label>`).join("")}</div><p id="formError" class="error"></p><button class="btn primary" type="submit">Enregistrer le rôle</button></form>`);
  }

  async function renderCurrent() {
    if (!host) return;
    host.innerHTML = `<article class="card"><p>Chargement…</p></article>`;
    try {
      if (activeTab === "overview") await renderOverview();
      else if (activeTab === "projects") await renderProjects();
      else if (activeTab === "planning") await renderPlanning();
      else if (activeTab === "activity") await renderActivity();
      else if (activeTab === "trash") await renderTrash();
      else if (activeTab === "permissions") await renderPermissions();
      else if (activeTab === "settings") await renderSettings();
    } catch (error) {
      host.innerHTML = `<article class="card empty"><b>Impossible de charger le centre de gestion.</b><p>${esc(error.message)}</p></article>`;
    }
  }

  async function render(root) {
    host = root;
    root.innerHTML = shell();
    host = root.querySelector("#proBody");
    await renderCurrent();
  }

  async function showSearch(query = "") {
    core().modal("Recherche globale", `<div class="pro-global-search"><input id="proGlobalSearchInput" autocomplete="off" placeholder="Martin, facture 1023, Lausanne, chantier…" value="${esc(query)}"><div id="proGlobalSearchResults">${empty("Tapez au moins 2 caractères.")}</div></div>`);
    const input = document.getElementById("proGlobalSearchInput");
    input?.focus();
    if (query.length >= 2) await runSearch(query);
  }
  async function runSearch(query) {
    const target = document.getElementById("proGlobalSearchResults");
    if (!target) return;
    if (String(query).trim().length < 2) {
      target.innerHTML = empty("Tapez au moins 2 caractères.");
      return;
    }
    target.innerHTML = `<p class="muted">Recherche…</p>`;
    try {
      const out = await api("search?q=" + encodeURIComponent(query) + (company() ? "&company=" + encodeURIComponent(company()) : ""));
      target.innerHTML = `<div class="pro-search-results">${(out.results || []).map((x) => `<button type="button" data-pro-action="search-result" data-type="${esc(x.type)}" data-id="${esc(x.id)}" data-page="${esc(x.page || "")}" data-project="${esc(x.projectId || "")}" data-conversation="${esc(x.conversationKey || "")}"><span><b>${esc(x.title)}</b><small>${esc(x.type)} · ${esc(x.subtitle || "")}</small></span><strong>Ouvrir</strong></button>`).join("") || empty("Aucun résultat.")}</div>`;
    } catch (error) {
      target.innerHTML = `<p class="error">${esc(error.message)}</p>`;
    }
  }

  async function dashboardEnhance() {
    if (core()?.getPage?.() !== "dashboard") return;
    const content = document.getElementById("content");
    // The home page has its own « À faire » list: this block would repeat it.
    if (!content || content.querySelector(".pro-action-dashboard") || content.querySelector(".home-todo")) return;
    try {
      const out = await loadDashboard();
      // Another drawing of the page may have added it meanwhile.
      if (content.querySelector(".pro-action-dashboard") || !content.isConnected) return;
      const a = out.actions || {};
      const role = profile()?.role;
      // Singular for 0 and 1, plural above, as in French; highlighted when something needs attention.
      const count = (value, one, many, alert = false) => {
        const n = Number(value || 0);
        return `<span class="${alert && n ? "attention" : ""}"><b>${esc(n)}</b> ${n > 1 ? many : one}</span>`;
      };
      const items = role === "client"
        ? [
            count(a.unpaidInvoices, "facture à payer", "factures à payer", true),
            count(a.overdueInvoices, "facture échue", "factures échues", true),
            count(a.unreadNotifications, "notification non lue", "notifications non lues"),
          ]
        : [
            `<span><b>${esc(a.workingNow || 0)}</b> au travail</span>`,
            count(a.overdueProjects, "chantier en retard", "chantiers en retard", true),
            count(a.pendingTime, "saisie d’heures à valider", "saisies d’heures à valider", true),
            ...(role === "employee" ? [] : [count(a.overdueInvoices, "facture échue", "factures échues", true)]),
            count(a.unreadNotifications, "notification", "notifications"),
          ];
      const primary = role === "client"
        ? button("Voir mes factures", "goto-invoices", "", "primary")
        : button("Ouvrir le centre", "open-center", "", "primary");
      content.insertAdjacentHTML("afterbegin", `<section class="pro-action-dashboard card"><div class="pro-card-head"><div><p class="eyebrow">CENTRE D'ACTIONS</p><h3>À traiter maintenant</h3></div>${primary}</div><div class="pro-mini-kpis">${items.join("")}</div></section>`);
    } catch {}
  }

  function ensureTopActions() {
    const top = document.querySelector(".top-actions");
    if (!top || top.querySelector("[data-pro-action='search']")) return;
    top.insertAdjacentHTML("afterbegin", `<button class="icon" type="button" data-pro-action="search" aria-label="Recherche globale" title="Recherche globale · Ctrl/⌘ K">${window.SGOIcon?.("search") || "⌕"}</button><button class="icon" type="button" data-pro-action="open-activity" aria-label="Notifications et activité" title="Notifications">${window.SGOIcon?.("bell") || "🔔"}</button>`);
  }

  async function afterRender() {
    if (!profile()?.id) return;
    ensureTopActions();
    await applyWorkspaceConfig().catch(() => {});
    await dashboardEnhance();
  }

  document.addEventListener("click", async (event) => {
    const tab = event.target.closest("[data-pro-tab]");
    if (tab) {
      activeTab = tab.dataset.proTab;
      const shellEl = tab.closest(".pro-suite");
      shellEl.querySelector(".pro-tabs").outerHTML = tabsMarkup();
      host = shellEl.querySelector("#proBody");
      await renderCurrent();
      return;
    }
    const b = event.target.closest("[data-pro-action]");
    if (!b) return;
    const action = b.dataset.proAction;
    try {
      if (action === "search") await showSearch();
      else if (action === "open-center") { core().closeModal?.(true); core().setPage("pro"); }
      else if (action === "open-activity") { activeTab = "activity"; core().setPage("pro"); }
      else if (action === "tab-activity") { activeTab = "activity"; await renderCurrent(); }
      else if (action === "goto-time") core().setPage("time");
      else if (action === "goto-invoices") core().setPage("invoices");
      else if (action === "goto-projects") { activeTab = "projects"; if (core().getPage() === "pro") await renderCurrent(); else core().setPage("pro"); }
      else if (action === "goto-absences") core().setPage("absences");
      else if (action === "goto-planning") core().setPage("planning");
      else if (action === "goto-invoices") core().setPage("invoices");
      else if (action === "goto-quotes") core().setPage("quotes");
      else if (action === "goto-inventory") core().setPage("inventory");
      else if (action === "goto-invoice") { core().setPage("invoices"); setTimeout(() => core().documentModal("invoices", b.dataset.id), 0); }
      else if (action === "project-central") await openProject(b.dataset.id || b.dataset.projectId);
      else if (action === "project-tab") showProjectTab(b.closest(".pf-sheet"), b.dataset.projectTab);
      else if (action === "approve-time") {
        const done = await core().mutate("time.approve", { id: b.dataset.id });
        if (done) await openProject(b.dataset.project);
      }
      else if (action === "profit-settings") await profitSettings();
      else if (action === "open-conversation") { core().closeModal(true); core().selectConversation(b.dataset.key); }
      else if (action === "open-finance") core().documentModal(b.dataset.kind, b.dataset.id);
      else if (action === "finish-project") {
        if (!confirm(cache.project?.project?.kind === "repair" ? "Terminer ce dépannage et préparer sa facture (à compléter avec vos prix) ?" : "Terminer ce chantier et préparer sa facturation ?")) return;
        await core().mutate("project.finish", { id: b.dataset.id });
        await openProject(b.dataset.id);
      }
      else if (action === "project-acceptance") projectAcceptanceForm(b.dataset.id);
      else if (action === "notification-prefs") await notificationPreferencesForm();
      else if (action === "role-new") roleTemplateForm();
      else if (action === "role-edit") roleTemplateForm(b.dataset.id);
      else if (action === "role-archive") {
        if (!confirm("Archiver ce rôle personnalisé ?")) return;
        await api("roles/" + encodeURIComponent(b.dataset.id) + "/archive", {});
        await renderSettings();
        core().toast("Rôle archivé.");
      }
      else if (action === "company-profit") { core().setCompany(b.dataset.company || ""); activeTab = "overview"; await renderOverview(); }
      else if (action === "read-all") { await api("notifications/read", { all: true }); await renderActivity(); }
      else if (action === "read-notification") { await api("notifications/read", { id: b.dataset.id }); await renderActivity(); }
      else if (action === "restore-trash") { await api("trash/" + encodeURIComponent(b.dataset.id) + "/restore", {}); await core().refresh(false); await renderTrash(); core().toast("Élément restauré."); }
      else if (action === "purge-trash") {
        if (!confirm("Supprimer définitivement cet élément ? Cette action est irréversible.")) return;
        const r = await core().authFetch("/api/pro/trash/" + encodeURIComponent(b.dataset.id), { method: "DELETE" });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Suppression impossible.");
        await core().refresh(false); await renderTrash(); core().toast("Élément supprimé définitivement.");
      }
      else if (action === "permission-user") openPermission(b.dataset.id);
      else if (action === "plan-new") planningBulkForm();
      else if (action === "plan-prev") { planDate = shiftDate(planDate, planMode === "month" ? -28 : planMode === "week" ? -7 : -1); await renderPlanning(); }
      else if (action === "plan-next") { planDate = shiftDate(planDate, planMode === "month" ? 28 : planMode === "week" ? 7 : 1); await renderPlanning(); }
      else if (action === "plan-today") { planDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); await renderPlanning(); }
      else if (action === "search-result") {
        const type = b.dataset.type;
        core().closeModal(true);
        if (type === "project") await openProject(b.dataset.project || b.dataset.id);
        else if (type === "message" && b.dataset.conversation) core().selectConversation(b.dataset.conversation);
        else if (b.dataset.page) core().setPage(b.dataset.page);
      }
    } catch (error) {
      core().notice(error.message);
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.id === "proProjectFilter") {
      const q = event.target.value.trim().toLowerCase();
      document.querySelectorAll(".pro-project-card").forEach((el) => { el.hidden = q && !String(el.dataset.search || "").includes(q); });
    }
    if (event.target.id === "proGlobalSearchInput") {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(event.target.value), 180);
    }
  });

  document.addEventListener("change", async (event) => {
    if (event.target.id === "proPlanDate") { planDate = event.target.value || planDate; await renderPlanning(); }
    if (event.target.id === "proPlanMode") { planMode = event.target.value; await renderPlanning(); }
  });

  let draggedShift = "";
  document.addEventListener("dragstart", (event) => {
    const el = event.target.closest("[data-pro-shift]");
    if (!el) return;
    draggedShift = el.dataset.proShift;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedShift);
  });
  document.addEventListener("dragover", (event) => {
    const zone = event.target.closest("[data-pro-drop-date]");
    if (!zone || !draggedShift) return;
    event.preventDefault();
    zone.classList.add("drag-over");
  });
  document.addEventListener("dragleave", (event) => event.target.closest("[data-pro-drop-date]")?.classList.remove("drag-over"));
  document.addEventListener("drop", async (event) => {
    const zone = event.target.closest("[data-pro-drop-date]");
    if (!zone || !draggedShift) return;
    event.preventDefault();
    zone.classList.remove("drag-over");
    const id = draggedShift;
    draggedShift = "";
    try {
      await api("planning/" + encodeURIComponent(id) + "/move", { date: zone.dataset.proDropDate });
      await core().refresh(false);
      await renderPlanning();
      core().toast("Planning déplacé.");
    } catch (error) { core().notice(error.message); }
  });
  document.addEventListener("dragend", () => { draggedShift = ""; document.querySelectorAll(".drag-over").forEach((x) => x.classList.remove("drag-over")); });

  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (form.id !== "proForm") return;
    event.preventDefault();
    const fd = new FormData(form);
    try {
      if (form.dataset.kind === "project-acceptance") {
        await api("project/" + encodeURIComponent(form.dataset.projectId) + "/acceptance", {
          signerName: fd.get("signerName"),
          signature: fd.get("signature"),
          notes: fd.get("notes"),
        });
        core().closeModal(true);
        await openProject(form.dataset.projectId);
        core().toast("Réception signée et PV généré.");
      } else if (form.dataset.kind === "notification-preferences") {
        const categories = {};
        for (const key of ["messages", "planning", "projects", "finance", "crm", "stock", "maintenance", "hr", "system"])
          categories[key] = fd.get("category:" + key) === "on";
        await api("notification-preferences", {
          categories,
          quietHours: { enabled: fd.get("quietEnabled") === "on", start: fd.get("quietStart"), end: fd.get("quietEnd") },
        });
        core().closeModal(true);
        core().toast("Préférences de notifications enregistrées.");
      } else if (form.dataset.kind === "planning-bulk") {
        await api("planning/bulk", {
          projectId: fd.get("projectId"),
          employeeIds: fd.getAll("employeeIds"),
          date: fd.get("date"),
          start: fd.get("start"),
          end: fd.get("end"),
          location: fd.get("location"),
          vehicleId: fd.get("vehicleId"),
          toolIds: fd.getAll("toolIds"),
        });
        await core().refresh(false);
        core().closeModal(true);
        await renderPlanning();
        core().toast("Affectation ajoutée au planning.");
      } else if (form.dataset.kind === "permissions") {
        const roleTemplateId=fd.get("roleTemplateId");
        if(roleTemplateId) await api("roles/" + encodeURIComponent(roleTemplateId) + "/apply/" + encodeURIComponent(form.dataset.userId), {});
        else await api("permissions/" + encodeURIComponent(form.dataset.userId), { grants: fd.getAll("grants"), denials: fd.getAll("denials") });
        core().closeModal(true);
        await renderPermissions();
        core().toast(roleTemplateId ? "Profil personnalisé appliqué." : "Permissions enregistrées.");
      } else if (form.dataset.kind === "role-template") {
        const modules={};
        for(const key of Object.keys(cache.roleTemplates?.modules||{})) modules[key]=fd.getAll("roleModule").includes(key);
        await api("roles", {id:form.dataset.roleId||undefined,name:fd.get("name"),description:fd.get("description"),permissions:fd.getAll("rolePermission"),modules});
        core().closeModal(true);
        await renderSettings();
        core().toast("Rôle personnalisé enregistré.");
      } else if (form.dataset.kind === "settings") {
        const modules = {};
        for (const key of Object.keys(cache.settings?.modules || {})) modules[key] = fd.get("module:" + key) === "on";
        await api("settings", {
          companyName: fd.get("companyName"), tenantKey: fd.get("tenantKey"), logoUrl: fd.get("logoUrl"), primaryColor: fd.get("primaryColor"), accentColor: fd.get("accentColor"), modules,
          billing: { plan: fd.get("plan"), status: fd.get("billingStatus"), seats: fd.get("seats") },
          whiteLabel: { customDomain: fd.get("customDomain"), supportEmail: fd.get("supportEmail"), bankCoordinates: fd.get("bankCoordinates"), vatMode: fd.get("vatMode") || "configurable" },
        });
        core().toast("Configuration enregistrée.");
        await applyWorkspaceConfig(true);
        await renderSettings();
      }
    } catch (error) {
      const target = form.querySelector("#formError");
      if (target) target.textContent = error.message; else core().notice(error.message);
    }
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      showSearch().catch((error) => core().notice(error.message));
    }
  });

  window.SGOProSuite = { render, afterRender, openProject, showSearch };
  setTimeout(() => afterRender().catch(() => {}), 0);
})();
