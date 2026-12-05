"use strict";
// « Heures » (Équipe › Heures), made simple:
// - the clock (« pointage »): the job planned today is chosen already, a running timer, pause,
//   another job, finish — then the expenses of the day in one touch;
// - « Ajouter des heures »: a day, one or several periods (morning on one job, afternoon on
//   another), the planned hours taken in one touch, and the expenses (meal allowance, kilometres,
//   others);
// - « Reprendre le planning »: the planned hours of a day or a week (one's own, or the team's for a
//   manager) become hours in one go, each planned slot once;
// - the list, easier to read, with the expenses.
(() => {
  const core = () => window.SGOChatCore;
  const esc = (v) => core()?.esc?.(v) ?? String(v ?? "");
  const icon = (name) => window.SGOIcon?.(name) || "";
  const state = () => core()?.getState?.() || {};
  const profile = () => core()?.getProfile?.() || {};
  const live = (list) => (list || []).filter((x) => !x.deletedAt);
  const same = (a, b) => a != null && b != null && String(a) === String(b);
  const HR = ["admin", "direction", "hr"];
  const canManage = () => [...HR, "manager"].includes(profile().role);
  const canAdd = () => canManage() || profile().role === "employee";
  const canRates = () => HR.includes(profile().role);
  const zurich = (d, opts) => new Intl.DateTimeFormat("fr-CH", { timeZone: "Europe/Zurich", ...opts }).format(d);
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
  const shift = (day, n) => {
    const d = new Date(day + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const monday = (day) => shift(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
  const dayName = (day) => new Intl.DateTimeFormat("fr-CH", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
  const shortDay = (day) => new Intl.DateTimeFormat("fr-CH", { weekday: "short", timeZone: "UTC" }).format(new Date(day + "T12:00:00Z")).replace(".", "");
  const swiss = (day) => (day ? String(day).slice(0, 10).split("-").reverse().join(".") : "");
  const chf = (n) => "CHF " + (Number(n) || 0).toFixed(2);
  const minutes = (hhmm) => {
    const [h, m] = String(hhmm || "").split(":").map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
  };
  const duration = (mins) => {
    if (!Number.isFinite(mins) || mins <= 0) return "—";
    return `${Math.floor(mins / 60)} h ${String(Math.round(mins % 60)).padStart(2, "0")}`;
  };
  const hoursText = (h) => duration(Math.round(Number(h || 0) * 60));
  const hhmm = (iso) => (iso ? zurich(new Date(iso), { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
  const nameOf = (k, id) => live(state()[k]).find((x) => same(x.id, id))?.[k === "projects" ? "title" : "name"] || "";
  const allowanceTotal = (t) => (t.allowances || []).reduce((n, a) => n + Number(a.amount || 0), 0);
  const ratesOf = (company) => {
    const r = live(state().companies).find((c) => c.id === company)?.allowanceRates || {};
    return { meal: Number(r.meal) || 0, km: r.km == null || r.km === "" ? 0.7 : Number(r.km) || 0 };
  };
  const remember = (key, value) => {
    try {
      if (value === undefined) return localStorage.getItem("sgo.time." + key) || "";
      localStorage.setItem("sgo.time." + key, value);
    } catch {
      return "";
    }
    return "";
  };

  // ---- Who, which jobs, what was planned ----
  const me = () => profile().employee_id;
  function employees() {
    if (!canManage()) return [];
    return live(state().employees).sort((a, b) => String(a.name).localeCompare(String(b.name), "fr"));
  }
  function companiesOf(employeeId) {
    const e = live(state().employees).find((x) => same(x.id, employeeId));
    return e ? [e.company, ...(e.companies || [])].filter(Boolean) : null;
  }
  function projectsFor(employeeId, day) {
    const cos = companiesOf(employeeId);
    const plannedIds = new Set(planned(employeeId, day).map((x) => String(x.project)));
    const rank = (p) => (plannedIds.has(String(p.id)) ? 0 : p.status === "En cours" ? 1 : p.status === "Planifié" ? 2 : 3);
    return live(state().projects)
      .filter((p) => !cos || cos.includes(p.company))
      .sort((a, b) => rank(a) - rank(b) || String(a.title).localeCompare(String(b.title), "fr"));
  }
  function planned(employeeId, day) {
    return live(state().planning)
      .filter((x) => same(x.employeeId, employeeId) && x.date === day)
      .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }
  const taken = (planId) => live(state().time).some((t) => same(t.planningId, planId));

  // ---- The page ----
  let root = null,
    timer = 0;
  function render(el) {
    root = el;
    if (!root) return;
    const t = live(state().time);
    const rows = t
      .map((x) => {
        const frais = allowanceTotal(x);
        const own = same(x.employeeId, me());
        const editable = canManage() || (own && x.status !== "Validé");
        return `<tr><td data-label="Salarié">${esc(nameOf("employees", x.employeeId) || "—")}</td><td data-label="Date">${esc(swiss(x.date || x.startedAt?.slice(0, 10)))}</td><td data-label="Chantier">${esc(nameOf("projects", x.project) || "—")}</td><td data-label="Horaire">${esc(
          x.startedAt ? `${hhmm(x.startedAt)}–${hhmm(x.endedAt)}` : `${x.start || ""}–${x.end || ""}`,
        )}${x.source === "clock" || x.source === "clock-switch" ? ' <span class="tm-tag">pointage</span>' : x.source === "planning" ? ' <span class="tm-tag">planning</span>' : ""}</td><td data-label="Pause">${esc(Number(x.break || 0))} min</td><td data-label="Heures"><b>${esc(Number(x.hours || 0).toFixed(2))}</b></td><td data-label="Frais">${
          frais ? `<span title="${esc((x.allowances || []).map((a) => `${a.label} ${chf(a.amount)}`).join(", "))}">${esc(chf(frais))}</span>` : "—"
        }</td><td data-label="Statut">${core().badge(x.status)}</td><td class="cell-actions">${canManage() && x.status !== "Validé" ? `<button type="button" class="btn secondary" data-action="time.approve" data-id="${esc(x.id)}">Valider</button>` : ""}${
          editable ? `<button type="button" class="btn secondary" data-tm="frais" data-id="${esc(x.id)}">Frais</button>` : ""
        }${core().deleteRecordButton?.("time", x) || ""}</td></tr>`;
      })
      .join("");
    const actions = [
      canAdd() ? `<button type="button" class="btn primary" data-action="time-add">${icon("plus")}<span>Ajouter des heures</span></button>` : "",
      canAdd() ? `<button type="button" class="btn secondary" data-tm="planning">${icon("calendar")}<span>Reprendre le planning</span></button>` : "",
      canRates() ? `<button type="button" class="btn secondary" data-tm="rates">${icon("settings")}<span>Montants des frais</span></button>` : "",
      `<button type="button" class="btn secondary" data-action="export" data-id="time">${icon("download")}<span>Exporter CSV</span></button>`,
    ].join("");
    root.innerHTML = `${clockCard()}${weekCard()}<div class="section-head no-title"><h3 class="sr-only">Heures enregistrées</h3><div class="actions tm-actions">${actions}</div></div>${
      rows
        ? `<div class="table"><table class="data-table tm-table"><thead><tr><th>Salarié</th><th>Date</th><th>Chantier</th><th>Horaire</th><th>Pause</th><th>Heures</th><th>Frais</th><th>Statut</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<article class="card empty">${icon("clock")}<strong>Aucune heure pour l’instant.</strong><span>Pointez au début du travail, ou « Ajouter des heures » à la fin de la journée.</span></article>`
    }`;
    tick();
    clearInterval(timer);
    timer = setInterval(() => (root?.isConnected ? tick() : clearInterval(timer)), 1000);
  }

  // The clock: the job planned now is chosen already; a running timer.
  const myClock = () => (state().clocks || []).find((c) => !me() || same(c.employeeId, me())) || null;
  function clockCard() {
    if (!me()) return "";
    const c = myClock();
    const day = today();
    if (c) {
      const others = projectsFor(me(), day).filter((p) => !same(p.id, c.project));
      return `<section class="card tm-clock is-on"><div class="tm-clock-top"><div><span class="tm-clock-state ${c.pauseAt ? "paused" : ""}">${c.pauseAt ? "En pause" : "Pointage en cours"}</span><h3>${esc(nameOf("projects", c.project))}</h3><p class="muted">Commencé à ${esc(
        hhmm(c.startedAt),
      )}</p></div><span class="tm-timer" data-tm-timer data-start="${esc(c.startedAt)}" data-break="${esc(c.breakMs || 0)}" data-pause="${esc(c.pauseAt || "")}">0:00:00</span></div><div class="tm-clock-actions"><button type="button" class="btn secondary tm-big" data-tm="${c.pauseAt ? "clock.resume" : "clock.pause"}">${
        c.pauseAt ? "Reprendre" : "Pause"
      }</button><button type="button" class="btn danger tm-big" data-tm="clock.stop">Terminer</button></div>${
        others.length
          ? `<details class="tm-switch"><summary>Changer de chantier</summary><div class="tm-switch-row"><select id="tmSwitchProject" aria-label="Autre chantier">${others.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join("")}</select><button type="button" class="btn secondary" data-tm="clock.switch">Changer</button></div></details>`
          : ""
      }</section>`;
    }
    const plan = planned(me(), day);
    const nowMin = minutes(hhmm(new Date().toISOString()));
    const current = plan.find((x) => minutes(x.end) > nowMin) || plan[0];
    const list = projectsFor(me(), day);
    const chosen = current?.project || remember("lastProject") || list[0]?.id;
    return `<section class="card tm-clock"><div class="tm-clock-top"><div><span class="tm-clock-state off">Pointage</span><h3>${plan.length ? "Prévu aujourd’hui" : "Commencer le travail"}</h3>${
      plan.length ? `<p class="muted">${plan.map((x) => `${esc(x.start)}–${esc(x.end)} · ${esc(nameOf("projects", x.project))}`).join("<br>")}</p>` : `<p class="muted">Choisissez le chantier, puis « Commencer ».</p>`
    }</div></div>${
      list.length
        ? `<label for="tmClockProject">Chantier</label><select id="tmClockProject">${list.map((p) => `<option value="${esc(p.id)}"${same(p.id, chosen) ? " selected" : ""}>${esc(p.title)}</option>`).join("")}</select><button type="button" class="btn primary tm-big tm-start" data-tm="clock.start">${icon("clock")}<span>Commencer</span></button>`
        : '<p class="muted">Aucun chantier accessible pour pointer.</p>'
    }</section>`;
  }
  function tick() {
    for (const el of document.querySelectorAll("[data-tm-timer]")) {
      const start = Date.parse(el.dataset.start);
      const pause = el.dataset.pause ? Date.parse(el.dataset.pause) : 0;
      const end = pause || Date.now();
      const ms = Math.max(0, end - start - Number(el.dataset.break || 0));
      const s = Math.floor(ms / 1000);
      el.textContent = `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    }
  }
  // This week: one's own days (and expenses); for a manager, what waits for validation.
  function weekCard() {
    const t = live(state().time);
    const start = monday(today());
    const days = Array.from({ length: 7 }, (_, i) => shift(start, i));
    const mine = me() ? t.filter((x) => same(x.employeeId, me()) && days.includes(x.date)) : [];
    const waiting = canManage() ? t.filter((x) => x.status === "À valider") : [];
    const parts = [];
    if (me()) {
      const total = mine.reduce((n, x) => n + Number(x.hours || 0), 0);
      const frais = mine.reduce((n, x) => n + allowanceTotal(x), 0);
      parts.push(
        `<div class="tm-week-days">${days
          .map((d) => {
            const h = mine.filter((x) => x.date === d).reduce((n, x) => n + Number(x.hours || 0), 0);
            return `<span class="tm-day${d === today() ? " today" : ""}${h ? " has" : ""}"><small>${esc(shortDay(d))}</small><b>${h ? esc(hoursText(h)) : "—"}</b></span>`;
          })
          .join("")}</div><p class="tm-week-total">Cette semaine : <b>${esc(hoursText(total))}</b>${frais ? ` · frais <b>${esc(chf(frais))}</b>` : ""}</p>`,
      );
    }
    if (waiting.length) parts.push(`<p class="tm-waiting">${icon("alert")} <b>${waiting.length}</b> période${waiting.length > 1 ? "s" : ""} à valider (${esc(hoursText(waiting.reduce((n, x) => n + Number(x.hours || 0), 0)))}).</p>`);
    return parts.length ? `<section class="card tm-week"><h3>${me() ? "Ma semaine" : "Heures de l’équipe"}</h3>${parts.join("")}</section>` : "";
  }

  // ---- The expenses of a day ----
  function allowanceFields(company, current = [], prefix = "tm") {
    const rates = ratesOf(company);
    const meal = current.find((a) => a.type === "meal");
    const km = current.find((a) => a.type === "km");
    const others = current.filter((a) => a.type === "other");
    const mealRate = rates.meal || Number(meal?.rate) || Number(remember("mealRate")) || "";
    return `<fieldset class="tm-allow" data-company="${esc(company || "")}"><legend>Frais du jour</legend>
<label class="tm-check"><input type="checkbox" name="${prefix}Meal"${meal ? " checked" : ""}> <span>Panier repas</span>${
      rates.meal ? `<b>${esc(chf(rates.meal))}</b>` : `<span class="tm-inline">CHF <input type="number" name="${prefix}MealRate" min="0" max="200" step="0.05" inputmode="decimal" value="${esc(mealRate)}" aria-label="Montant du panier repas"></span>`
    }</label>
<label class="tm-km">Kilomètres en voiture privée<span class="tm-inline"><input type="number" name="${prefix}Km" min="0" max="3000" step="1" inputmode="numeric" value="${esc(km?.qty ?? "")}" placeholder="0"> km × ${esc(chf(rates.km))}</span></label>
<div class="tm-others">${others.map((a) => otherRow(a)).join("")}</div>
<button type="button" class="btn secondary tm-add-other" data-tm="other-add">${icon("plus")}<span>Autre frais (parking, billet…)</span></button></fieldset>`;
  }
  const otherRow = (a = {}) =>
    `<div class="tm-other"><input type="text" class="tm-other-note" maxlength="200" placeholder="Motif (ex. parking)" value="${esc(a.note || "")}" aria-label="Motif des frais"><span class="tm-inline">CHF <input type="number" class="tm-other-amount" min="0" max="5000" step="0.05" inputmode="decimal" value="${esc(
      a.amount ?? "",
    )}" aria-label="Montant"></span><button type="button" class="tm-x" data-tm="other-remove" aria-label="Retirer ces frais">${icon("x")}</button></div>`;
  function readAllowances(box, prefix = "tm") {
    const out = [];
    const f = (n) => box.querySelector(`[name="${prefix}${n}"]`);
    if (f("Meal")?.checked) {
      const rate = f("MealRate")?.value;
      if (rate) remember("mealRate", rate);
      out.push({ type: "meal", qty: 1, ...(rate ? { rate } : {}) });
    }
    if (Number(f("Km")?.value) > 0) out.push({ type: "km", qty: f("Km").value });
    for (const row of box.querySelectorAll(".tm-other")) {
      const amount = row.querySelector(".tm-other-amount").value;
      const note = row.querySelector(".tm-other-note").value.trim();
      if (amount || note) out.push({ type: "other", amount, note });
    }
    return out;
  }
  function allowancePreview(box, prefix = "tm") {
    const company = box.querySelector(".tm-allow")?.dataset.company;
    const rates = ratesOf(company);
    return readAllowances(box, prefix).reduce((n, a) => n + (a.type === "meal" ? rates.meal || Number(a.rate) || 0 : a.type === "km" ? Number(a.qty) * rates.km : Number(a.amount) || 0), 0);
  }

  // ---- « Ajouter des heures »: a day, its periods, its expenses ----
  function periodRow(employeeId, day, x = {}) {
    const list = projectsFor(employeeId, day);
    const pauses = [0, 15, 30, 45, 60, 90, 120];
    const pause = Number(x.break ?? 0);
    return `<div class="tm-period"${x.planningId ? ` data-planning="${esc(x.planningId)}"` : ""}><label class="tm-project">Chantier<select name="project">${list
      .map((p) => `<option value="${esc(p.id)}"${same(p.id, x.project) ? " selected" : ""}>${esc(p.title)}</option>`)
      .join("")}</select></label><div class="tm-times"><label>Début<input type="time" name="start" value="${esc(x.start || "07:30")}" step="300" required></label><label>Fin<input type="time" name="end" value="${esc(x.end || "12:00")}" step="300" required></label><label>Pause<select name="break">${[
      ...new Set([...pauses, pause]),
    ]
      .sort((a, b) => a - b)
      .map((m) => `<option value="${m}"${m === pause ? " selected" : ""}>${m} min</option>`)
      .join("")}</select></label></div><span class="tm-dur" aria-live="polite"></span><button type="button" class="tm-x" data-tm="period-remove" aria-label="Retirer cette période">${icon("x")}</button></div>`;
  }
  function addHours(preset = {}) {
    if (!canAdd()) return;
    const employeeId = preset.employeeId || me() || employees()[0]?.id || "";
    const day = preset.date || today();
    const people = employees();
    const company = projectsFor(employeeId, day)[0]?.company || "";
    core().modal(
      "Ajouter des heures",
      `<form id="tmDayForm" class="tm-form" novalidate>
${people.length ? `<label for="tmEmployee">Salarié<select id="tmEmployee" name="employeeId">${people.map((e) => `<option value="${esc(e.id)}"${same(e.id, employeeId) ? " selected" : ""}>${esc(e.name)}</option>`).join("")}</select></label>` : ""}
<div class="tm-dayline"><span class="tm-label">Jour</span><div class="tm-chips"><button type="button" class="tm-chip" data-tm="day" data-day="${today()}">Aujourd’hui</button><button type="button" class="tm-chip" data-tm="day" data-day="${shift(today(), -1)}">Hier</button></div><input type="date" id="tmDate" name="date" value="${esc(day)}" max="${today()}" aria-label="Jour"></div>
<div id="tmPlanned"></div>
<div id="tmPeriods">${periodRow(employeeId, day, preset.period)}</div>
<button type="button" class="btn secondary" data-tm="period-add">${icon("plus")}<span>Ajouter une période (autre chantier, après-midi…)</span></button>
<div id="tmAllow">${allowanceFields(company)}</div>
<label for="tmNote">Commentaire (facultatif)</label><textarea id="tmNote" name="note" rows="2" maxlength="1000"></textarea>
<p class="tm-total" id="tmTotal"></p>
<p id="formError" class="error" role="alert"></p>
<div class="form-actions"><button type="button" class="btn secondary" data-action="close-modal">Annuler</button><button type="submit" class="btn primary">Enregistrer</button></div>
</form>`,
    );
    refreshDay();
  }
  const dayForm = () => document.getElementById("tmDayForm");
  const formEmployee = () => dayForm()?.querySelector("#tmEmployee")?.value || me();
  // The planned slots of that day; the chips; the durations and the total.
  function refreshDay() {
    const f = dayForm();
    if (!f) return;
    const day = f.querySelector("#tmDate").value;
    f.querySelectorAll('[data-tm="day"]').forEach((b) => b.classList.toggle("active", b.dataset.day === day));
    const plan = planned(formEmployee(), day);
    const box = f.querySelector("#tmPlanned");
    box.innerHTML = plan.length
      ? `<div class="tm-planned"><div><b>Prévu au planning</b><span>${plan.map((x) => `${esc(x.start)}–${esc(x.end)} · ${esc(nameOf("projects", x.project))}${taken(x.id) ? " (déjà repris)" : ""}`).join("<br>")}</span></div>${
          plan.some((x) => !taken(x.id)) ? `<button type="button" class="btn secondary" data-tm="use-planning">Reprendre ces horaires</button>` : ""
        }</div>`
      : "";
    let total = 0;
    for (const row of f.querySelectorAll(".tm-period")) {
      const m = minutes(row.querySelector('[name="end"]').value) - minutes(row.querySelector('[name="start"]').value) - Number(row.querySelector('[name="break"]').value || 0);
      row.querySelector(".tm-dur").textContent = duration(m);
      if (m > 0) total += m;
    }
    f.querySelectorAll('[data-tm="period-remove"]').forEach((b) => (b.hidden = f.querySelectorAll(".tm-period").length < 2));
    const frais = allowancePreview(f);
    f.querySelector("#tmTotal").textContent = `Total : ${duration(total)}${frais ? ` · frais ${chf(frais)}` : ""}`;
  }
  async function saveDay(f) {
    const employeeId = formEmployee();
    const date = f.querySelector("#tmDate").value;
    const allowances = readAllowances(f);
    const note = f.querySelector("#tmNote").value.trim();
    const entries = [...f.querySelectorAll(".tm-period")].map((row, i) => ({
      employeeId,
      date,
      project: row.querySelector('[name="project"]').value,
      start: row.querySelector('[name="start"]').value,
      end: row.querySelector('[name="end"]').value,
      break: Number(row.querySelector('[name="break"]').value || 0),
      ...(row.dataset.planning ? { planningId: row.dataset.planning } : {}),
      ...(i === 0 && allowances.length ? { allowances } : {}),
      ...(i === 0 && note ? { note } : {}),
    }));
    if (entries[0]?.project) remember("lastProject", entries[0].project);
    const out = await core().mutate("time.batch", { entries }, null, undefined, f);
    if (out) core().toast(`${entries.length > 1 ? entries.length + " périodes enregistrées" : "Heures enregistrées"} : à valider par votre responsable.`);
  }

  // ---- « Reprendre le planning »: the planned slots of a day or a week, ticked, then saved ----
  let importRange = "yesterday",
    importWho = "";
  function rangeDays() {
    const t = today();
    if (importRange === "today") return [t];
    if (importRange === "yesterday") return [shift(t, -1)];
    const start = importRange === "week" ? monday(t) : shift(monday(t), -7);
    return Array.from({ length: 7 }, (_, i) => shift(start, i));
  }
  function planningImport() {
    if (!canAdd()) return;
    // It opens on the day there is something to take: today once a slot is over, else yesterday,
    // else today's slots still to come, else the week.
    const who = canManage() ? importWho : me();
    const t = today();
    const has = (d, overOnly) =>
      live(state().planning).some((x) => x.date === d && (!who || same(x.employeeId, who)) && (!overOnly || Date.parse(`${x.date}T${x.end}:00`) <= Date.now() + 60000));
    importRange = has(t, true) ? "today" : has(shift(t, -1)) ? "yesterday" : has(t) ? "today" : "week";
    core().modal("Reprendre le planning", '<form id="tmImport" class="tm-form" novalidate></form>');
    drawImport();
  }
  function drawImport() {
    const f = document.getElementById("tmImport");
    if (!f) return;
    const days = rangeDays();
    const now = Date.now();
    const people = employees();
    const who = canManage() ? importWho : me();
    const slots = live(state().planning)
      .filter((x) => days.includes(x.date) && (!who || same(x.employeeId, who)))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(nameOf("employees", a.employeeId)).localeCompare(String(nameOf("employees", b.employeeId))) || String(a.start).localeCompare(String(b.start)));
    const overlaps = (x) =>
      live(state().time).some((t) => same(t.employeeId, x.employeeId) && t.date === x.date && t.startedAt && hhmm(t.startedAt) < x.end && hhmm(t.endedAt) > x.start);
    const ended = (x) => Date.parse(`${x.date}T${x.end}:00`) <= now + 60000;
    const byDay = days
      .map((d) => {
        const list = slots.filter((x) => x.date === d);
        if (!list.length) return "";
        return `<h4 class="tm-imp-day">${esc(dayName(d))}</h4>${list
          .map((x) => {
            const done = taken(x.id);
            const future = !ended(x);
            const clash = !done && overlaps(x);
            const rates = ratesOf(live(state().projects).find((p) => same(p.id, x.project))?.company);
            const state_ = done ? "Repris" : future ? "Pas encore fait" : clash ? "Heures déjà saisies" : "";
            return `<div class="tm-imp${done || future ? " is-off" : ""}" data-plan="${esc(x.id)}" data-employee="${esc(x.employeeId)}" data-project="${esc(x.project)}" data-date="${esc(x.date)}"><label class="tm-imp-pick"><input type="checkbox"${done || future || clash ? "" : " checked"}${done || future ? " disabled" : ""} aria-label="Reprendre ce créneau"><span><b>${esc(
              canManage() ? nameOf("employees", x.employeeId) : nameOf("projects", x.project),
            )}</b><small>${esc(canManage() ? nameOf("projects", x.project) : x.location || "")}</small></span></label><div class="tm-times"><label>Début<input type="time" name="start" value="${esc(x.start)}" step="300"${done ? " disabled" : ""}></label><label>Fin<input type="time" name="end" value="${esc(x.end)}" step="300"${
              done ? " disabled" : ""
            }></label><label>Pause<select name="break"${done ? " disabled" : ""}>${[0, 15, 30, 45, 60, 90].map((m) => `<option value="${m}">${m} min</option>`).join("")}</select></label></div>${
              rates.meal && !done ? `<label class="tm-check tm-imp-meal"><input type="checkbox" name="meal"> Panier repas ${esc(chf(rates.meal))}</label>` : ""
            }${state_ ? `<span class="tm-tag${done ? " ok" : ""}">${esc(state_)}</span>` : ""}</div>`;
          })
          .join("")}`;
      })
      .join("");
    const ranges = [
      ["yesterday", "Hier"],
      ["today", "Aujourd’hui"],
      ["week", "Cette semaine"],
      ["last", "Semaine dernière"],
    ];
    f.innerHTML = `<div class="tm-chips" role="group" aria-label="Période">${ranges.map(([id, label]) => `<button type="button" class="tm-chip${importRange === id ? " active" : ""}" data-tm="range" data-range="${id}">${label}</button>`).join("")}</div>${
      people.length ? `<label for="tmImportWho">Salarié<select id="tmImportWho"><option value="">Toute l’équipe</option>${people.map((e) => `<option value="${esc(e.id)}"${same(e.id, importWho) ? " selected" : ""}>${esc(e.name)}</option>`).join("")}</select></label>` : ""
    }<p class="muted">Cochez les créneaux réellement faits, corrigez l’heure de fin ou la pause si besoin, puis enregistrez. Chaque créneau ne peut être repris qu’une fois.</p><div id="tmImportList">${
      byDay || '<p class="muted tm-none">Rien de prévu au planning sur cette période.</p>'
    }</div><p class="tm-total" id="tmImportTotal"></p><p id="formError" class="error" role="alert"></p><div class="form-actions"><button type="button" class="btn secondary" data-action="close-modal">Fermer</button><button type="submit" class="btn primary" id="tmImportSave">Enregistrer</button></div>`;
    importTotal();
  }
  function importTotal() {
    const f = document.getElementById("tmImport");
    if (!f) return;
    let n = 0,
      mins = 0;
    for (const row of f.querySelectorAll(".tm-imp")) {
      if (!row.querySelector(".tm-imp-pick input")?.checked) continue;
      n++;
      const m = minutes(row.querySelector('[name="end"]').value) - minutes(row.querySelector('[name="start"]').value) - Number(row.querySelector('[name="break"]').value || 0);
      if (m > 0) mins += m;
    }
    f.querySelector("#tmImportTotal").textContent = n ? `${n} créneau${n > 1 ? "x" : ""} coché${n > 1 ? "s" : ""} · ${duration(mins)}` : "Aucun créneau coché.";
    const save = f.querySelector("#tmImportSave");
    save.disabled = !n;
    save.textContent = n ? `Enregistrer ${n} créneau${n > 1 ? "x" : ""}` : "Enregistrer";
  }
  async function saveImport(f) {
    const entries = [...f.querySelectorAll(".tm-imp")]
      .filter((row) => row.querySelector(".tm-imp-pick input")?.checked)
      .map((row) => ({
        employeeId: row.dataset.employee,
        project: row.dataset.project,
        date: row.dataset.date,
        start: row.querySelector('[name="start"]').value,
        end: row.querySelector('[name="end"]').value,
        break: Number(row.querySelector('[name="break"]').value || 0),
        planningId: row.dataset.plan,
        ...(row.querySelector('[name="meal"]')?.checked ? { allowances: [{ type: "meal", qty: 1 }] } : {}),
      }));
    if (!entries.length) return;
    const out = await core().mutate("time.batch", { entries }, null, undefined, f);
    if (out) core().toast(`${entries.length} créneau${entries.length > 1 ? "x" : ""} du planning repris : à valider.`);
  }

  // ---- Expenses of a recorded period; after the clock; the company's amounts ----
  function fraisForm(id, title = "Frais du jour", intro = "") {
    const t = live(state().time).find((x) => same(x.id, id));
    if (!t) return;
    core().modal(
      title,
      `<form id="tmFraisForm" class="tm-form" data-id="${esc(id)}" novalidate>${intro}<p class="muted">${esc(swiss(t.date))} · ${esc(nameOf("projects", t.project))} · ${esc(hoursText(t.hours))}</p>${allowanceFields(
        live(state().projects).find((p) => same(p.id, t.project))?.company || t.company,
        t.allowances || [],
      )}<p class="tm-total" id="tmTotal"></p><p id="formError" class="error" role="alert"></p><div class="form-actions"><button type="button" class="btn secondary" data-action="close-modal">${intro ? "Pas de frais" : "Annuler"}</button><button type="submit" class="btn primary">Enregistrer les frais</button></div></form>`,
    );
    fraisTotal();
  }
  function fraisTotal() {
    const f = document.getElementById("tmFraisForm");
    if (f) f.querySelector("#tmTotal").textContent = `Frais : ${chf(allowancePreview(f))}`;
  }
  function ratesForm() {
    const cos = live(state().companies).filter((c) => c.id !== "group");
    if (!cos.length) return;
    core().modal(
      "Montants des frais",
      `<form id="tmRatesForm" class="tm-form" novalidate><p class="muted">Ce que l’entreprise paie à ses salariés. Le panier repas et le prix du kilomètre sont alors repris tout seuls ; sans montant de panier repas, chacun l’indique lui-même.</p>${
        cos.length > 1 ? `<label for="tmRatesCompany">Entreprise<select id="tmRatesCompany">${cos.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select></label>` : `<input type="hidden" id="tmRatesCompany" value="${esc(cos[0].id)}">`
      }<label for="tmRatesMeal">Panier repas (CHF par jour)</label><input id="tmRatesMeal" type="number" min="0" max="200" step="0.05" inputmode="decimal"><label for="tmRatesKm">Prix du kilomètre (CHF)</label><input id="tmRatesKm" type="number" min="0" max="5" step="0.01" inputmode="decimal"><p id="formError" class="error" role="alert"></p><div class="form-actions"><button type="button" class="btn secondary" data-action="close-modal">Annuler</button><button type="submit" class="btn primary">Enregistrer</button></div></form>`,
    );
    fillRates();
  }
  function fillRates() {
    const company = document.getElementById("tmRatesCompany")?.value;
    const r = live(state().companies).find((c) => c.id === company)?.allowanceRates || {};
    document.getElementById("tmRatesMeal").value = r.meal || "";
    document.getElementById("tmRatesKm").value = r.km ?? 0.7;
  }

  // ---- The clock's buttons ----
  async function clock(action) {
    const payload = action === "clock.start" ? { project: document.getElementById("tmClockProject")?.value } : action === "clock.switch" ? { project: document.getElementById("tmSwitchProject")?.value } : {};
    if (payload.project) remember("lastProject", payload.project);
    if (action === "clock.stop" && !confirm("Terminer le pointage ?")) return;
    const run = window.SGOP1Suite?.clockAction || ((a, p) => core().mutate(a, p));
    const result = await run(action, payload);
    if (!result) return;
    if (action === "clock.start") core().toast("Pointage commencé. Bon travail !");
    if (action === "clock.switch") core().toast("Chantier changé : le temps du précédent est enregistré.");
    // The day's expenses, right away.
    if (action === "clock.stop" && result.id) {
      await core().refresh?.();
      fraisForm(result.id, "Pointage terminé", `<p class="tm-done">${icon("check")} <b>${esc(hoursText(result.hours))}</b> enregistrées. Des frais aujourd’hui ?</p>`);
    }
  }

  // ---- Events ----
  document.addEventListener("click", async (e) => {
    const b = e.target.closest?.("[data-tm]");
    if (!b) return;
    const a = b.dataset.tm;
    if (a.startsWith("clock.")) {
      b.disabled = true;
      try {
        await clock(a);
      } catch (err) {
        core().toast(err.message);
      } finally {
        b.disabled = false;
      }
      return;
    }
    if (a === "planning") return planningImport();
    if (a === "rates") return ratesForm();
    if (a === "frais") return fraisForm(b.dataset.id);
    const f = b.closest("form");
    if (a === "day") {
      f.querySelector("#tmDate").value = b.dataset.day;
      return refreshDay();
    }
    if (a === "period-add") {
      const rows = f.querySelectorAll(".tm-period");
      const last = rows[rows.length - 1];
      const end = last?.querySelector('[name="end"]').value || "12:00";
      const startMin = minutes(end) + 60;
      const start = `${String(Math.floor(startMin / 60) % 24).padStart(2, "0")}:${String(startMin % 60).padStart(2, "0")}`;
      f.querySelector("#tmPeriods").insertAdjacentHTML("beforeend", periodRow(formEmployee(), f.querySelector("#tmDate").value, { start, end: "17:00", project: last?.querySelector('[name="project"]').value }));
      f.querySelector(".tm-period:last-child select")?.focus();
      return refreshDay();
    }
    if (a === "period-remove") {
      b.closest(".tm-period").remove();
      return refreshDay();
    }
    if (a === "use-planning") {
      const day = f.querySelector("#tmDate").value;
      const plan = planned(formEmployee(), day).filter((x) => !taken(x.id));
      f.querySelector("#tmPeriods").innerHTML = plan.map((x) => periodRow(formEmployee(), day, { ...x, planningId: x.id })).join("");
      return refreshDay();
    }
    if (a === "other-add") {
      b.previousElementSibling.insertAdjacentHTML("beforeend", otherRow());
      b.previousElementSibling.querySelector(".tm-other:last-child .tm-other-note")?.focus();
      return f?.id === "tmDayForm" ? refreshDay() : fraisTotal();
    }
    if (a === "other-remove") {
      b.closest(".tm-other").remove();
      return f?.id === "tmDayForm" ? refreshDay() : fraisTotal();
    }
    if (a === "range") {
      importRange = b.dataset.range;
      return drawImport();
    }
  });
  const onEdit = (e) => {
    const t = e.target;
    if (t.closest?.("#tmDayForm")) {
      if (t.id === "tmEmployee" || t.id === "tmDate") {
        // Other person or day: its jobs and its planned hours.
        if (e.type === "change") {
          const f = dayForm();
          const rows = [...f.querySelectorAll(".tm-period")].map((row) => ({ project: row.querySelector('[name="project"]').value, start: row.querySelector('[name="start"]').value, end: row.querySelector('[name="end"]').value, break: row.querySelector('[name="break"]').value }));
          f.querySelector("#tmPeriods").innerHTML = rows.map((r) => periodRow(formEmployee(), f.querySelector("#tmDate").value, r)).join("");
          const company = projectsFor(formEmployee(), f.querySelector("#tmDate").value)[0]?.company || "";
          if (f.querySelector(".tm-allow")?.dataset.company !== company) f.querySelector("#tmAllow").innerHTML = allowanceFields(company);
        }
      }
      if (t.closest(".tm-period") && t.name === "project" && e.type === "change") delete t.closest(".tm-period").dataset.planning;
      refreshDay();
    } else if (t.closest?.("#tmImport")) {
      if (t.id === "tmImportWho" && e.type === "change") {
        importWho = t.value;
        return drawImport();
      }
      importTotal();
    } else if (t.closest?.("#tmFraisForm")) fraisTotal();
    else if (t.id === "tmRatesCompany") fillRates();
  };
  document.addEventListener("input", onEdit);
  document.addEventListener("change", onEdit);
  document.addEventListener("submit", async (e) => {
    const f = e.target;
    if (!["tmDayForm", "tmImport", "tmFraisForm", "tmRatesForm"].includes(f.id)) return;
    e.preventDefault();
    const error = f.querySelector("#formError");
    if (error) error.textContent = "";
    try {
      if (f.id === "tmDayForm") await saveDay(f);
      else if (f.id === "tmImport") await saveImport(f);
      else if (f.id === "tmFraisForm") {
        const out = await core().mutate("time.allowances", { id: f.dataset.id, allowances: readAllowances(f) }, null, undefined, f);
        if (out) core().toast("Frais enregistrés.");
      } else {
        const out = await core().mutate("company.allowanceRates", { company: f.querySelector("#tmRatesCompany").value, meal: f.querySelector("#tmRatesMeal").value, km: f.querySelector("#tmRatesKm").value }, null, undefined, f);
        if (out) core().toast("Montants des frais enregistrés.");
      }
    } catch (err) {
      if (error) error.textContent = err.message;
    }
  });

  window.SGOTime = { render, addHours, planningImport };
})();
