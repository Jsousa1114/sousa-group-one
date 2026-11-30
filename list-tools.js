"use strict";
// Long lists made easy to use: a search box, a sort (most recent first, by date, amount or name),
// filters by status and only the first rows with « Afficher plus ». Added on top of every list
// table of a page, without changing how each page builds it.
(() => {
  const MIN_ROWS = 8,
    PAGE = 25,
    MAX_SORT_COLUMNS = 6;
  // Pages whose rows come in the order they were added: shown most recent first.
  const RECENT_FIRST = new Set(["quotes", "invoices", "payments", "expenses", "projects", "clients", "maintenance", "time", "absences", "documents", "planning", "surveys"]);
  // The pages that are lists: their tools from 2 rows. Elsewhere (reports…), only long tables;
  // never on the home page.
  const LIST_PAGES = new Set(["quotes", "invoices", "payments", "expenses", "projects", "clients", "maintenance", "time", "absences", "documents", "planning", "surveys", "inventory", "suppliers", "vehicles", "tools", "employees", "companies", "audit"]);
  const SKIP_PAGES = new Set(["dashboard"]);
  const SKIP = /^(|actions?|photo|fiche et compte)$/i;
  const memory = new Map();
  let focused = null;

  const norm = (s) =>
    String(s ?? "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const dateValue = (t) => {
    const m = String(t).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    return m ? Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]) : null;
  };
  const numberValue = (t) => {
    const m = String(t).replace(/[’'\s  ]/g, "").match(/-?\d+(?:[.,]\d+)?/);
    return m ? Number(m[0].replace(",", ".")) : null;
  };
  const cellText = (tr, i) => String(tr.cells[i]?.textContent ?? "").replace(/\s+/g, " ").trim();
  // What a column holds, from its cells: dates, amounts / numbers, or words.
  function kindOf(texts) {
    const sample = texts.filter((t) => t && t !== "—").slice(0, 25);
    if (!sample.length) return "";
    if (sample.every((t) => /^\D{0,24}\d{1,2}\.\d{1,2}\.\d{4}/.test(t))) return "date";
    if (sample.every((t) => /^-?\s?[\d'’\s  .,]+\s?(CHF|%|h|j|jours?|km|m|pce|pcs)?$/i.test(t) || /^CHF\s?-?[\d'’\s.,]+$/.test(t))) return "number";
    return "text";
  }
  const SORT_LABELS = {
    date: ["plus récent", "plus ancien"],
    number: ["plus grand", "plus petit"],
    text: ["A → Z", "Z → A"],
  };

  function setup(table, pageKey, index) {
    const tbody = table.tBodies[0];
    if (!tbody) return;
    const trs = [...tbody.rows];
    if (trs.length < (LIST_PAGES.has(pageKey) ? 2 : MIN_ROWS)) return;
    table.dataset.lt = "1";
    const headers = [...(table.tHead?.rows[0]?.cells || [])].map((th) => th.textContent.replace(/\s+/g, " ").trim());
    const key = `${pageKey}|${index}|${headers.join("/")}`;
    const statusCol = headers.findIndex((h) => /^(statut|état|etat|status)$/i.test(h));
    const columns = headers
      .map((h, i) => ({ h, i, kind: SKIP.test(h) ? "" : kindOf(trs.map((tr) => cellText(tr, i))) }))
      .filter((c) => c.kind);
    const rows = trs.map((el, i) => ({
      el,
      i,
      text: norm(el.textContent),
      status: statusCol >= 0 ? cellText(el, statusCol) : "",
      cells: headers.map((_, c) => cellText(el, c)),
    }));
    const recentFirst = RECENT_FIRST.has(pageKey);
    const state = memory.get(key) || { q: "", sort: recentFirst ? "recent" : "page", status: "", limit: PAGE };
    memory.set(key, state);
    const statuses = [...new Set(rows.map((r) => r.status).filter(Boolean))];
    const count = (s) => rows.filter((r) => r.status === s).length;
    const sortOptions = [
      ...(recentFirst ? [["recent", "Plus récents d’abord"], ["old", "Plus anciens d’abord"]] : [["page", "Ordre habituel"], ["recent", "Derniers ajoutés d’abord"]]),
      ...columns.slice(0, MAX_SORT_COLUMNS).flatMap((c) => {
        const [a, b] = SORT_LABELS[c.kind];
        // Words A → Z first; dates and amounts, the most recent / largest first.
        return c.kind === "text"
          ? [[`${c.i}:asc`, `${c.h} : ${a}`], [`${c.i}:desc`, `${c.h} : ${b}`]]
          : [[`${c.i}:desc`, `${c.h} : ${a}`], [`${c.i}:asc`, `${c.h} : ${b}`]];
      }),
    ];
    const bar = document.createElement("div");
    bar.className = "lt-bar";
    bar.dataset.ltKey = key;
    bar.innerHTML = `<label class="lt-search"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" class="lt-q" autocomplete="off" placeholder="Rechercher dans la liste…" aria-label="Rechercher dans la liste" value="${esc(state.q)}"></label><label class="lt-sort-box"><span>Trier</span><select class="lt-sort" aria-label="Trier la liste">${sortOptions
      .map(([v, l]) => `<option value="${esc(v)}" ${state.sort === v ? "selected" : ""}>${esc(l)}</option>`)
      .join("")}</select></label>${
      statuses.length > 1 && statuses.length <= 9
        ? `<div class="lt-chips" role="group" aria-label="Filtrer par statut"><button type="button" class="lt-chip ${state.status ? "" : "active"}" data-lt-status="" aria-pressed="${!state.status}">Tous <b>${rows.length}</b></button>${statuses
            .map((s) => `<button type="button" class="lt-chip ${state.status === s ? "active" : ""}" data-lt-status="${esc(s)}" aria-pressed="${state.status === s}">${esc(s)} <b>${count(s)}</b></button>`)
            .join("")}</div>`
        : ""
    }<p class="lt-count" aria-live="polite"></p>`;
    const holder = table.closest("article.card") || table;
    holder.before(bar);
    const footer = document.createElement("div");
    footer.className = "lt-footer";
    holder.after(footer);
    const t = { table, tbody, rows, columns, state, bar, footer, key };
    // A click on a column title sorts by that column (on computers; phones use the list).
    [...(table.tHead?.rows[0]?.cells || [])].forEach((th, i) => {
      const col = columns.find((c) => c.i === i);
      if (!col) return;
      th.classList.add("lt-sortable");
      th.tabIndex = 0;
      th.title = "Trier par " + col.h;
      const first = col.kind === "text" ? "asc" : "desc",
        other = first === "asc" ? "desc" : "asc";
      const toggle = () => {
        state.sort = state.sort === `${i}:${first}` ? `${i}:${other}` : `${i}:${first}`;
        state.limit = PAGE;
        bar.querySelector(".lt-sort").value = state.sort;
        apply(t);
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });
    let timer = null;
    bar.addEventListener("input", (e) => {
      if (!e.target.classList.contains("lt-q")) return;
      // Kept at once (a redraw of the page meanwhile loses nothing); the list follows shortly.
      state.q = e.target.value;
      state.limit = PAGE;
      clearTimeout(timer);
      timer = setTimeout(() => apply(t), 120);
    });
    bar.addEventListener("change", (e) => {
      if (!e.target.classList.contains("lt-sort")) return;
      state.sort = e.target.value;
      state.limit = PAGE;
      apply(t);
    });
    bar.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-lt-status]");
      if (!chip) return;
      state.status = chip.dataset.ltStatus;
      state.limit = PAGE;
      for (const c of bar.querySelectorAll("[data-lt-status]")) {
        c.classList.toggle("active", c === chip);
        c.setAttribute("aria-pressed", String(c === chip));
      }
      apply(t);
    });
    footer.addEventListener("click", (e) => {
      if (e.target.closest(".lt-more")) {
        state.limit += PAGE;
        apply(t);
      } else if (e.target.closest(".lt-all")) {
        state.limit = Infinity;
        apply(t);
      } else if (e.target.closest(".lt-clear")) {
        state.q = "";
        state.status = "";
        state.limit = PAGE;
        bar.querySelector(".lt-q").value = "";
        for (const c of bar.querySelectorAll("[data-lt-status]")) c.classList.toggle("active", !c.dataset.ltStatus);
        apply(t);
      }
    });
    const input = bar.querySelector(".lt-q");
    input.addEventListener("focus", () => (focused = key));
    apply(t);
    // The list was drawn again while the person was typing: they keep typing.
    if (focused === key && (document.activeElement === document.body || !document.activeElement)) {
      input.focus();
      input.setSelectionRange?.(input.value.length, input.value.length);
    }
  }

  function apply(t) {
    const { rows, state, columns, tbody, bar, footer } = t;
    const q = norm(state.q);
    const words = q ? q.split(" ") : [];
    let list = rows.filter((r) => (!state.status || r.status === state.status) && words.every((w) => r.text.includes(w)));
    const [colIndex, dir] = String(state.sort).split(":");
    const col = columns.find((c) => String(c.i) === colIndex);
    if (state.sort === "recent") list = [...list].sort((a, b) => b.i - a.i);
    else if (state.sort === "old" || state.sort === "page") list = [...list].sort((a, b) => a.i - b.i);
    else if (col) {
      const value = (r) => {
        const v = r.cells[col.i];
        if (col.kind === "date") return dateValue(v);
        if (col.kind === "number") return numberValue(v);
        return v === "—" ? "" : v;
      };
      const sign = dir === "asc" ? 1 : -1;
      list = [...list].sort((a, b) => {
        const x = value(a),
          y = value(b);
        // Empty values always last.
        if (x === null || x === "") return y === null || y === "" ? a.i - b.i : 1;
        if (y === null || y === "") return -1;
        const d = col.kind === "text" ? String(x).localeCompare(String(y), "fr", { numeric: true, sensitivity: "base" }) : x - y;
        return d * sign || a.i - b.i;
      });
    }
    // The column sorted by is marked in its title.
    [...(t.table.tHead?.rows[0]?.cells || [])].forEach((th, i) => {
      const on = col && col.i === i;
      th.classList.toggle("lt-asc", !!on && dir === "asc");
      th.classList.toggle("lt-desc", !!on && dir === "desc");
      if (th.classList.contains("lt-sortable")) th.setAttribute("aria-sort", on ? (dir === "asc" ? "ascending" : "descending") : "none");
    });
    const shown = list.slice(0, state.limit);
    const visible = new Set(shown);
    for (const r of shown) tbody.append(r.el);
    for (const r of rows) {
      r.el.classList.toggle("lt-hidden", !visible.has(r));
      if (!visible.has(r)) tbody.append(r.el);
    }
    const filtered = !!(q || state.status);
    bar.querySelector(".lt-count").textContent = filtered
      ? `${list.length} sur ${rows.length}`
      : `${rows.length} élément${rows.length > 1 ? "s" : ""}`;
    const rest = list.length - shown.length;
    footer.innerHTML = !list.length
      ? `<p class="lt-empty">Aucun résultat. <button type="button" class="link-btn lt-clear">Effacer la recherche</button></p>`
      : rest > 0
        ? `<p class="lt-rest">${shown.length} affichés sur ${list.length}</p><button type="button" class="btn secondary lt-more">Afficher ${Math.min(PAGE, rest)} de plus</button>${rest > PAGE ? '<button type="button" class="link-btn lt-all">Tout afficher</button>' : ""}`
        : "";
  }

  function enhance(root, pageKey = "") {
    if (!root || SKIP_PAGES.has(String(pageKey))) return;
    [...root.querySelectorAll("table.data-table:not([data-lt])")]
      .filter((table) => !table.closest("#modalBody, details, .no-list-tools"))
      .forEach((table, index) => setup(table, String(pageKey || ""), index));
  }
  window.SGOListTools = { enhance, _memory: memory };
})();
