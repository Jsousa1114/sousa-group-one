"use strict";
// « Personnaliser le menu » (button at the bottom of the menu): the sections in the order one wants,
// renamed, new ones; in each section its pages (tabs) in any order, moved to another section or kept
// out of sight; the four sections of the phone bar; the buttons of the home page. Each person
// arranges their own menu; the group administration also chooses the one everyone starts from.
(() => {
  const core = () => window.SGOChatCore;
  const M = () => window.SGOMenu;
  const esc = (v) => core()?.esc?.(v) ?? String(v ?? "");
  const icon = (name) => window.SGOIcon?.(name) || "";
  const tool = (action, name, label, extra = "") => `<button type="button" class="mc-tool" data-menu-action="${action}" aria-label="${esc(label)}" title="${esc(label)}"${extra}>${icon(name)}</button>`;
  const grip = (label) => `<button type="button" class="mc-grip" aria-label="${esc(label)} (glisser, ou flèches haut et bas)" title="Glisser pour déplacer">${icon("grip")}</button>`;
  let scope = "mine",
    hadQuick = false,
    quickTouched = false,
    dirty = false,
    drag = null;

  // ---- What the editor starts from ----
  function baseLayout(which = scope) {
    const l = M().layouts();
    return which === "shared" ? l.shared : l.mine || l.shared;
  }
  // Every section with all its pages (hidden ones too, marked), in the order of the layout.
  function model(layout) {
    const full = M().arranged(layout ? { ...layout, hidden: [] } : null);
    const builtIn = new Map(M().builtIn().map((s) => [s.id, s]));
    return {
      sections: full.map((s) => ({ id: s.id, custom: !!s.custom, label: s.custom || s.renamed ? s.label : "", base: builtIn.get(s.id), pages: [...s.pages] })),
      hidden: new Set(layout?.hidden || []),
      bottom: layout?.bottom?.length ? layout.bottom : M().bottomDefault(),
      quick: layout?.quick || null,
    };
  }
  const defaultName = (s) => (s.base ? M().sectionLabel({ ...s.base }) : "Nouvelle rubrique");
  const visiblePage = (k) => scope === "shared" || M().pageAvailable(k);

  function pageRow(k, m, sections) {
    const hidden = m.hidden.has(k);
    const name = M().pageLabel(k);
    const moveTo = `<select class="mc-move" aria-label="Déplacer « ${esc(name)} » vers une autre rubrique"><option value="">Déplacer vers…</option>${sections
      .map((s) => `<option value="${esc(s.id)}">${esc(s.label || defaultName(s))}</option>`)
      .join("")}</select>`;
    return `<li class="mc-page${hidden ? " is-hidden" : ""}" data-page="${esc(k)}"${visiblePage(k) ? "" : " hidden"}>${grip("Déplacer « " + name + " »")}<span class="mc-icon">${M().icon(k)}</span><span class="mc-name">${esc(name)}</span>${
      k === "dashboard" ? "" : tool("toggle", hidden ? "eye-off" : "eye", hidden ? `Afficher « ${name} » dans le menu` : `Masquer « ${name} » du menu`, ` aria-pressed="${hidden}"`)
    }${tool("up", "arrow-up", "Monter")}${tool("down", "arrow-down", "Descendre")}${moveTo}</li>`;
  }
  function sectionBox(s, m, sections) {
    const shown = s.custom || s.pages.some(visiblePage);
    const name = defaultName(s);
    return `<section class="mc-sec" data-sec="${esc(s.id)}" data-custom="${s.custom ? 1 : 0}"${shown ? "" : " hidden"}><div class="mc-sec-head">${grip("Déplacer la rubrique « " + (s.label || name) + " »")}<span class="mc-icon">${M().icon(
      s.base?.icon || s.pages[0] || "dashboard",
    )}</span><input class="mc-sec-name" value="${esc(s.label)}" placeholder="${esc(name)}" maxlength="40" aria-label="Nom de la rubrique « ${esc(s.label || name)} »">${tool("up", "arrow-up", "Monter la rubrique")}${tool("down", "arrow-down", "Descendre la rubrique")}${
      s.custom ? tool("sec-remove", "trash", "Supprimer cette rubrique (ses pages retournent à leur place)") : ""
    }</div><ul class="mc-pages">${s.pages.map((k) => pageRow(k, m, sections)).join("")}</ul><p class="mc-empty muted">Rubrique vide : elle n’apparaît pas dans le menu. Glissez-y des pages ou utilisez « Déplacer vers… ».</p></section>`;
  }
  function quickList(m) {
    const all = M().quickActions();
    if (!all.length) return "";
    const order = m.quick?.order || [];
    const hidden = new Set(m.quick ? m.quick.hidden || [] : all.slice(8).map((q) => q.label));
    const rank = (q) => (order.includes(q.label) ? order.indexOf(q.label) : order.length + all.indexOf(q));
    const rows = [...all].sort((a, b) => rank(a) - rank(b));
    return `<h4>Boutons de l’accueil</h4><p class="muted">Ceux que vous voyez sous « Que voulez-vous faire ? », dans cet ordre (12 au plus).</p><ul class="mc-quick">${rows
      .map(
        (q) =>
          `<li class="mc-q${hidden.has(q.label) ? " is-hidden" : ""}" data-label="${esc(q.label)}">${grip("Déplacer « " + q.label + " »")}<span class="mc-icon">${M().icon(q.icon)}</span><span class="mc-name">${esc(q.label)}</span>${tool(
            "toggle",
            hidden.has(q.label) ? "eye-off" : "eye",
            hidden.has(q.label) ? `Afficher « ${q.label} » sur l’accueil` : `Masquer « ${q.label} » de l’accueil`,
            ` aria-pressed="${hidden.has(q.label)}"`,
          )}${tool("up", "arrow-up", "Monter")}${tool("down", "arrow-down", "Descendre")}</li>`,
      )
      .join("")}</ul>`;
  }
  function bottomPicker(m) {
    const options = (v) => `<option value="">—</option>${m.sections.filter((s) => s.custom || s.pages.some(visiblePage)).map((s) => `<option value="${esc(s.id)}"${s.id === v ? " selected" : ""}>${esc(s.label || defaultName(s))}</option>`).join("")}`;
    return `<h4>Barre du bas sur téléphone</h4><p class="muted">Les quatre rubriques toujours à portée de pouce ; les autres restent dans « Plus ».</p><div class="mc-bottom">${[0, 1, 2, 3]
      .map((i) => `<label>Bouton ${i + 1}<select class="mc-bottom-pick">${options(m.bottom[i] || "")}</select></label>`)
      .join("")}</div>`;
  }

  function draw(m) {
    const box = document.getElementById("mcRoot");
    if (!box) return;
    const scroller = box.closest(".modal");
    const top = scroller?.scrollTop || 0;
    const l = M().layouts();
    const scopeHtml = l.canShare
      ? `<div class="mc-scope" role="radiogroup" aria-label="Pour qui"><label><input type="radio" name="mcScope" value="mine"${scope === "mine" ? " checked" : ""}> Mon menu</label><label><input type="radio" name="mcScope" value="shared"${
          scope === "shared" ? " checked" : ""
        }> Le menu de tout le monde</label></div><p class="muted mc-scope-help">${
          scope === "shared"
            ? "Le menu de départ de toute l’équipe. Chacun peut ensuite l’adapter pour soi ; ce que chacun a le droit d’ouvrir ne change pas."
            : "Ne change que pour vous."
        }</p>`
      : `<p class="muted mc-scope-help">${l.shared ? "L’administration a préparé le menu de départ ; vos changements ne concernent que vous." : "Vos changements ne concernent que vous."}</p>`;
    box.innerHTML = `${scopeHtml}
<h4>Rubriques et onglets</h4><p class="muted">Glissez les rubriques et les pages par la poignée ${icon("grip")}, ou utilisez les flèches. L’œil masque une page du menu (elle reste accessible depuis les boutons et les liens).</p>
<div id="mcSections">${m.sections.map((s) => sectionBox(s, m, m.sections)).join("")}</div>
<button type="button" class="btn secondary mc-add" data-menu-action="sec-add">${icon("plus")}<span>Nouvelle rubrique</span></button>
${bottomPicker(m)}
${M().isClient() ? "" : quickList(m)}
<p id="mcError" class="error" role="alert"></p>
<div class="mc-actions"><button type="button" class="btn primary" data-menu-action="save">${icon("check")}<span>Enregistrer</span></button><button type="button" class="btn secondary" data-menu-action="reset">${
      scope === "shared" ? "Revenir au menu d’origine" : l.shared ? "Revenir au menu de départ" : "Revenir au menu d’origine"
    }</button></div><p id="mcLive" class="sr-only" aria-live="polite"></p>`;
    refresh();
    if (scroller) scroller.scrollTop = top;
  }
  // Empty sections say so; the arrows at the ends are disabled.
  function refresh() {
    document.querySelectorAll("#mcRoot .mc-sec").forEach((sec) => sec.classList.toggle("is-empty", !sec.querySelector(".mc-page:not([hidden])")));
    for (const list of document.querySelectorAll("#mcSections, #mcRoot .mc-pages, #mcRoot .mc-quick")) {
      const items = [...list.children].filter((x) => !x.hidden && x.matches(".mc-sec, .mc-page, .mc-q"));
      items.forEach((x, i) => {
        const own = (a) => [...x.querySelectorAll(`[data-menu-action="${a}"]`)].find((b) => b.closest(".mc-sec, .mc-page, .mc-q") === x);
        if (own("up")) own("up").disabled = i === 0;
        if (own("down")) own("down").disabled = i === items.length - 1;
      });
    }
  }

  // ---- What is saved ----
  function collect() {
    const sections = [...document.querySelectorAll("#mcSections > .mc-sec")].map((sec) => {
      const custom = sec.dataset.custom === "1";
      const name = sec.querySelector(".mc-sec-name").value.trim();
      return { id: sec.dataset.sec, custom, label: custom ? name || "Nouvelle rubrique" : name === sec.querySelector(".mc-sec-name").placeholder ? "" : name, pages: [...sec.querySelectorAll(".mc-page")].map((li) => li.dataset.page) };
    });
    const hidden = [...document.querySelectorAll("#mcRoot .mc-page.is-hidden")].map((li) => li.dataset.page);
    const picked = [...new Set([...document.querySelectorAll("#mcRoot .mc-bottom-pick")].map((s) => s.value).filter(Boolean))];
    const sameBottom = JSON.stringify(picked) === JSON.stringify(M().bottomDefault().filter((id) => document.querySelector(`#mcSections > .mc-sec[data-sec="${id}"]:not([hidden])`)));
    const layout = { sections, hidden, bottom: sameBottom && !baseLayout()?.bottom?.length ? [] : picked };
    const q = [...document.querySelectorAll("#mcRoot .mc-q")];
    if (q.length && (hadQuick || quickTouched)) layout.quick = { order: q.map((li) => li.dataset.label), hidden: q.filter((li) => li.classList.contains("is-hidden")).map((li) => li.dataset.label) };
    return layout;
  }
  // The editor drawn again from what is on screen (after adding or removing a section).
  function redraw(change) {
    const layout = collect();
    change?.(layout);
    const m = model(layout);
    m.hidden = new Set(layout.hidden);
    m.bottom = [...document.querySelectorAll("#mcRoot .mc-bottom-pick")].map((s) => s.value);
    m.quick = layout.quick || (quickTouched ? null : baseLayout()?.quick || null);
    draw(m);
  }

  function open() {
    if (!M()) return;
    scope = "mine";
    hadQuick = !!baseLayout()?.quick;
    quickTouched = false;
    dirty = false;
    core().modal("Personnaliser le menu", '<div id="mcRoot" class="mc"></div>');
    draw(model(baseLayout()));
    // On a phone the menu was open: it closes behind the window.
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("backdrop")?.classList.add("hidden");
  }
  async function save() {
    const err = document.getElementById("mcError");
    try {
      const out = await core().api("layout", { scope, layout: collect() });
      M().setLayouts(out);
      dirty = false;
      core().closeModal?.();
      core().toast(scope === "shared" ? "Menu de tout le monde enregistré." : "Menu enregistré.");
    } catch (e) {
      if (err) err.textContent = e.message;
    }
  }
  async function reset() {
    if (!confirm(scope === "shared" ? "Revenir au menu d’origine de l’application pour tout le monde ? (Ceux qui ont arrangé leur propre menu le gardent.)" : "Revenir au menu de départ ? Vos changements seront effacés.")) return;
    try {
      const out = await core().api("layout", { scope, layout: null });
      M().setLayouts(out);
      hadQuick = !!baseLayout()?.quick;
      quickTouched = false;
      dirty = false;
      draw(model(baseLayout()));
      core().toast("Menu rétabli.");
    } catch (e) {
      const err = document.getElementById("mcError");
      if (err) err.textContent = e.message;
    }
  }

  // ---- Moving things ----
  const itemOf = (el) => el.closest(".mc-page, .mc-q, .mc-sec");
  function announce(item) {
    const live = document.getElementById("mcLive");
    const list = [...item.parentElement.children].filter((x) => !x.hidden);
    if (live) live.textContent = `Déplacé en position ${list.indexOf(item) + 1} sur ${list.length}.`;
  }
  function moved(item) {
    dirty = true;
    if (item.classList.contains("mc-q")) quickTouched = true;
    refresh();
    item.classList.remove("mc-moved");
    void item.offsetWidth;
    item.classList.add("mc-moved");
    setTimeout(() => item.classList.remove("mc-moved"), 900);
    announce(item);
  }
  function step(item, dir, focus) {
    let other = dir < 0 ? item.previousElementSibling : item.nextElementSibling;
    while (other && other.hidden) other = dir < 0 ? other.previousElementSibling : other.nextElementSibling;
    if (!other) return;
    item.parentElement.insertBefore(dir < 0 ? item : other, dir < 0 ? other : item);
    moved(item);
    item.scrollIntoView?.({ block: "nearest" });
    (focus && !focus.disabled ? focus : item.querySelector(".mc-grip"))?.focus();
  }
  function scrollBox(el) {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const { overflowY } = getComputedStyle(p);
      if (/(auto|scroll)/.test(overflowY) && p.scrollHeight > p.clientHeight) return p;
    }
    return document.scrollingElement || document.documentElement;
  }
  function place(d) {
    const { item, kind, y } = d;
    let list = item.parentElement;
    if (kind === "page") {
      // The section under the pointer receives the page.
      const sec = [...document.querySelectorAll("#mcSections > .mc-sec:not([hidden])")].find((s) => {
        const b = s.getBoundingClientRect();
        return y >= b.top && y <= b.bottom;
      });
      if (sec) list = sec.querySelector(".mc-pages");
    }
    const others = [...list.children].filter((x) => x !== item && !x.hidden);
    const before =
      others.find((x) => {
        const b = x.getBoundingClientRect();
        return y < b.top + b.height / 2;
      }) || null;
    if (item.parentElement !== list || (before ? item.nextElementSibling !== before : list.lastElementChild !== item)) {
      list.insertBefore(item, before);
      if (kind === "page") refresh();
    }
  }
  function tick() {
    const d = drag;
    if (!d) return;
    if (!d.started && Math.abs(d.y - d.y0) > 6) {
      d.started = true;
      if (d.kind === "sec") {
        const before = d.item.getBoundingClientRect().top;
        document.getElementById("mcRoot").classList.add("mc-sorting-secs");
        d.scroller.scrollTop += d.item.getBoundingClientRect().top - before;
      }
      d.item.classList.add("mc-dragging");
    }
    if (d.started) {
      const page = d.scroller === document.scrollingElement || d.scroller === document.documentElement;
      const box = page ? { top: 0, bottom: innerHeight } : d.scroller.getBoundingClientRect();
      const edge = Math.min(70, (box.bottom - box.top) / 4);
      const speed = d.y < box.top + edge ? -(box.top + edge - d.y) / 4 : d.y > box.bottom - edge ? (d.y - box.bottom + edge) / 4 : 0;
      if (speed) d.scroller.scrollTop += Math.max(-20, Math.min(20, Math.round(speed)));
      place(d);
    }
    d.frame = requestAnimationFrame(tick);
  }
  function end(e) {
    const d = drag;
    if (!d || (e && e.pointerId !== d.id)) return;
    drag = null;
    cancelAnimationFrame(d.frame);
    if (!d.started) return;
    const top = d.item.getBoundingClientRect().top;
    d.item.classList.remove("mc-dragging");
    document.getElementById("mcRoot")?.classList.remove("mc-sorting-secs");
    d.scroller.scrollTop += d.item.getBoundingClientRect().top - top;
    moved(d.item);
  }
  document.addEventListener("pointerdown", (e) => {
    const g = e.target.closest?.("#mcRoot .mc-grip");
    if (!g || drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    const item = itemOf(g);
    if (!item) return;
    e.preventDefault();
    try {
      g.setPointerCapture(e.pointerId);
    } catch {
      /* not every browser captures every pointer */
    }
    drag = { item, kind: item.classList.contains("mc-sec") ? "sec" : item.classList.contains("mc-page") ? "page" : "quick", id: e.pointerId, y: e.clientY, y0: e.clientY, started: false, scroller: scrollBox(item), frame: 0 };
    drag.frame = requestAnimationFrame(tick);
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    drag.y = e.clientY;
  });
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
  document.addEventListener("keydown", (e) => {
    if (!e.target.closest?.("#mcRoot .mc-grip") || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    step(itemOf(e.target), e.key === "ArrowUp" ? -1 : 1, e.target);
  });

  // ---- Buttons and fields ----
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-menu-action]");
    if (!b) return;
    const a = b.dataset.menuAction;
    if (a === "open") return open();
    if (!b.closest("#mcRoot")) return;
    const item = itemOf(b);
    if (a === "up" || a === "down") return step(item, a === "up" ? -1 : 1, b);
    if (a === "toggle") {
      const hide = !item.classList.contains("is-hidden");
      item.classList.toggle("is-hidden", hide);
      const name = item.querySelector(".mc-name").textContent;
      const where = item.classList.contains("mc-q") ? "l’accueil" : "menu";
      b.setAttribute("aria-pressed", String(hide));
      b.setAttribute("aria-label", hide ? `Afficher « ${name} » ${where === "menu" ? "dans le menu" : "sur l’accueil"}` : `Masquer « ${name} » ${where === "menu" ? "du menu" : "de l’accueil"}`);
      b.title = b.getAttribute("aria-label");
      b.innerHTML = icon(hide ? "eye-off" : "eye");
      if (item.classList.contains("mc-q")) quickTouched = true;
      dirty = true;
      return;
    }
    if (a === "sec-add") {
      const id = "c" + Date.now().toString(36);
      redraw((layout) => layout.sections.push({ id, custom: true, label: "Nouvelle rubrique", pages: [] }));
      const input = document.querySelector(`#mcRoot .mc-sec[data-sec="${id}"] .mc-sec-name`);
      input?.focus();
      input?.select();
      input?.scrollIntoView?.({ block: "center" });
      dirty = true;
      return;
    }
    if (a === "sec-remove") {
      const id = item.dataset.sec;
      redraw((layout) => (layout.sections = layout.sections.filter((s) => s.id !== id)));
      dirty = true;
      return;
    }
    if (a === "save") return save();
    if (a === "reset") return reset();
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!t.closest?.("#mcRoot")) return;
    if (t.name === "mcScope") {
      if (dirty && !confirm("Changer de menu sans enregistrer vos changements ?")) {
        document.querySelector(`#mcRoot input[name="mcScope"][value="${scope}"]`).checked = true;
        return;
      }
      scope = t.value;
      hadQuick = !!baseLayout()?.quick;
      quickTouched = false;
      dirty = false;
      draw(model(baseLayout()));
      return;
    }
    if (t.classList.contains("mc-move") && t.value) {
      const item = itemOf(t);
      const target = document.querySelector(`#mcSections > .mc-sec[data-sec="${t.value}"] .mc-pages`);
      t.value = "";
      if (!target || target === item.parentElement) return;
      target.appendChild(item);
      moved(item);
      item.querySelector(".mc-grip")?.focus();
      return;
    }
    dirty = true;
  });
  document.addEventListener("input", (e) => {
    if (e.target.closest?.("#mcRoot")) dirty = true;
  });

  window.SGOMenuEditor = { open };
})();
