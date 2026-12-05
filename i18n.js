"use strict";
// The screens in the language chosen in « Mon compte › Préférences ».
// The application is written in French. For another language, its dictionary (i18n/<lang>.json)
// is loaded once and every French text shown is replaced by its translation: fixed texts by
// their exact wording, texts with numbers or names by a model (« {1} factures à régler »).
// What people write (messages, notes, names) is not translated. The confirmation windows of the
// browser and the dates written in words follow the same language.
(() => {
  const LANGS = ["en", "de", "it", "pt", "es", "sq"];
  const version = (document.currentScript?.src.match(/[?&]v=([^&]+)/) || [])[1] || "";
  const data = {};
  let pending = null,
    observer = null;
  const SKIP = "script,style,textarea,code,pre,[contenteditable=''],[contenteditable='true'],[translate='no'],.notranslate,.prewrap,.wa-text,.ph-bubble";
  // data-label: the column name shown before each value when a table becomes cards on a phone;
  // data-placeholder: the hint of the e-mail editor.
  const ATTRS = ["title", "placeholder", "aria-label", "alt", "data-label", "data-placeholder"];
  // Labels of a text field (its placeholder, its name for screen readers) are the app's own words;
  // only what is around what people wrote is left alone.
  const ATTR_SKIP = "script,style,code,pre,[translate='no'],.notranslate,.prewrap,.wa-text,.ph-bubble";
  const EDITABLE = "[contenteditable=''],[contenteditable='true']";

  function language() {
    let lang = window.SGOAccountPreferences?.language;
    if (!lang) {
      try {
        lang = localStorage.getItem("sgo_lang");
      } catch {}
    }
    return LANGS.includes(lang) ? lang : "fr";
  }

  // « {1} facture{2} à régler » → /^(.*?) facture(.*?) à régler$/, filled back with « {1} {1|invoice|invoices} to pay ».
  // « {#1} » only takes a number, a date or a time (« vu {#1} »).
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const NUMBER = "([-+]?\\d[\\d'’ .,:/]*)";
  function compile([fr, to]) {
    const parts = fr.split(/\{#?\d+\}/),
      slots = fr.match(/\{#?\d+\}/g) || [];
    const lit = parts.reduce((a, b) => (b.length > a.length ? b : a), "");
    const numeric = slots.some((x) => x[1] === "#");
    if (!numeric && !lit.includes("→") && parts.join("").replace(/[^A-Za-zÀ-ÿ]/g, "").length < 3) return null;
    const re = parts.map((p, i) => (i ? (slots[i - 1][1] === "#" ? NUMBER : "(.*?)") : "") + escapeRe(p)).join("");
    return { re: new RegExp("^" + re + "$"), lit: lit.trim(), size: parts.join("").length, dot: fr.includes(" · "), to };
  }
  function fill(to, m, L, depth) {
    return to.replace(/\{(\d+)(?:\|([^|}]*)\|([^}]*))?\}/g, (all, n, one, other) => {
      const raw = m[+n] ?? "",
        v = raw.trim();
      if (one !== undefined) {
        const x = parseFloat((v.match(/-?\d+(?:[.,]\d+)?/) || ["2"])[0].replace(",", "."));
        return x === 1 ? one : other;
      }
      // A value inside a model may itself be a French text (« Trier par Dernier chantier »).
      const inner = depth < 2 ? lookup(L, v, depth + 1) : null;
      return inner == null ? raw : raw.replace(v, inner);
    });
  }
  // A date written in French words (« samedi 5 décembre », « lundi », « sam. 5 déc. 2026 à 10:00 »,
  // « Sam 05.12.2026 »), written before the language was known, sent by the server, or written in
  // French because the browser has no calendar names for the language: in the language of L.
  const FR_DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const FR_DAYS_SHORT = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];
  const FR_MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const FR_MONTHS_SHORT = ["janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc"];
  const WD = `(${FR_DAYS.join("|")}|(?:${FR_DAYS_SHORT.join("|")})\\.?)`;
  const MO = `(${FR_MONTHS.join("|")}|(?:${FR_MONTHS_SHORT.join("|")})\\.?)`;
  const WORD_DATE = new RegExp(`^(?:${WD}(?:,? |$))?(?:(\\d{1,2})(?:er)? ${MO}(?: (\\d{4}))?(?: à (\\d{1,2}):(\\d{2}))?)?$`, "i");
  const WEEKDAY_FIGURES = new RegExp(`^${WD} (\\d{2}\\.\\d{2}(?:\\.\\d{4})?)$`, "i");
  // Calendar names for a language some browsers do not know.
  const OWN = {
    sq: {
      days: ["e diel", "e hënë", "e martë", "e mërkurë", "e enjte", "e premte", "e shtunë"],
      daysShort: ["Die", "Hën", "Mar", "Mër", "Enj", "Pre", "Sht"],
      months: ["janar", "shkurt", "mars", "prill", "maj", "qershor", "korrik", "gusht", "shtator", "tetor", "nëntor", "dhjetor"],
      monthsShort: ["jan", "shk", "mar", "pri", "maj", "qer", "korr", "gush", "sht", "tet", "nën", "dhj"],
      at: "në",
    },
  };
  const known = {};
  const intlKnows = (lang) => (known[lang] ??= Intl.DateTimeFormat.supportedLocalesOf([lang]).length > 0);
  const frIndex = (word, long, short) => {
    const w = word.toLowerCase().replace(/\.$/, "");
    return long.includes(w) ? long.indexOf(w) : short.indexOf(w);
  };
  function wordDate(L, key) {
    if (!L.lang) return null;
    const cap = (s) => (/^[A-ZÀ-Ý]/.test(key) ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    const own = !intlKnows(L.lang) && OWN[L.lang];
    const f = WEEKDAY_FIGURES.exec(key);
    if (f) {
      const day = wordDate(L, f[1]);
      return day && day + " " + f[2];
    }
    const m = WORD_DATE.exec(key);
    if (!m || (!m[1] && !m[3])) return null;
    const weekday = m[1] ? frIndex(m[1], FR_DAYS, FR_DAYS_SHORT) : -1;
    const shortDay = !!m[1] && !FR_DAYS.includes(m[1].toLowerCase()),
      shortMonth = !!m[3] && !FR_MONTHS.includes(m[3].toLowerCase());
    if (!m[3]) {
      // a weekday alone: a date that falls on it (4 January 2026 is a Sunday)
      let out = own ? (shortDay ? own.daysShort : own.days)[weekday] : new Intl.DateTimeFormat(L.lang + "-CH", { weekday: shortDay ? "short" : "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday, 12)));
      if (shortDay && !m[1].endsWith(".")) out = out.replace(/\.$/, "");
      return cap(out);
    }
    const month = frIndex(m[3], FR_MONTHS, FR_MONTHS_SHORT),
      day = +m[2],
      now = new Date().getUTCFullYear();
    // Without a year, the one where that day falls on the weekday written (this year first).
    const years = m[4] ? [+m[4]] : [now, now + 1, now - 1];
    const year = years.find((y) => weekday < 0 || new Date(Date.UTC(y, month, day, 12)).getUTCDay() === weekday) ?? years[0];
    const time = m[5] ? m[5].padStart(2, "0") + ":" + m[6] : "";
    if (own) {
      const date = `${day} ${(shortMonth ? own.monthsShort : own.months)[month]}${m[4] ? " " + year : ""}`;
      const wd = weekday < 0 ? "" : (shortDay ? own.daysShort : own.days)[weekday] + ", ";
      return cap(wd + date + (time ? ` ${own.at} ${time}` : ""));
    }
    const opts = { timeZone: "UTC", day: "numeric", month: shortMonth ? "short" : "long" };
    if (m[4]) opts.year = "numeric";
    if (m[1]) opts.weekday = shortDay ? "short" : "long";
    if (time) Object.assign(opts, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return cap(new Intl.DateTimeFormat(L.lang + "-CH", opts).format(new Date(Date.UTC(year, month, day, m[5] ? +m[5] : 12, m[5] ? +m[6] : 0))));
  }

  // The translation of one French text (whitespace already tidied), or null.
  function lookup(L, key, depth = 0) {
    if (!key || !/[A-Za-zÀ-ÿ]/.test(key)) return null;
    const hit = L.dict[key];
    if (hit !== undefined) return hit;
    if (depth === 0 && L.cache.has(key)) return L.cache.get(key);
    const date = wordDate(L, key);
    if (date) return date;
    let out = null,
      dot = false;
    for (const p of L.patterns) {
      if (p.lit && !key.includes(p.lit)) continue;
      const m = p.re.exec(key);
      if (m) {
        out = fill(p.to, m, L, depth);
        dot = p.dot;
        break;
      }
    }
    // « Rénovation cuisine · Brouillon · 389.16 CHF »: each part on its own (unless the model itself has « · »).
    if (!dot && depth === 0 && key.includes(" · ")) {
      let changed = false;
      const parts = key.split(" · ").map((part) => {
        const o = lookup(L, part, 1);
        if (o != null && o !== part) changed = true;
        return o ?? part;
      });
      if (changed) out = parts.join(" · ");
    }
    if (depth === 0) {
      if (L.cache.size > 20000) L.cache.clear();
      L.cache.set(key, out);
    }
    return out;
  }

  // One text → its translation (or the text itself when there is none).
  function t(text) {
    const L = data[language()];
    if (!L || typeof text !== "string") return text;
    const key = text.replace(/\s+/g, " ").trim();
    let out = lookup(L, key);
    if (out == null || out === key) return text;
    // French elision right before a tag ("l’<b>utilisateur</b>"): the translation needs a space instead.
    if (/[’']$/.test(key) && !/[’']$/.test(out) && !/\s$/.test(text)) out += " ";
    return (text.match(/^\s*/)[0] || "") + out + (text.match(/\s*$/)[0] || "");
  }
  // A message of several lines (confirmation windows): line by line.
  const tLines = (text) => (typeof text === "string" ? text.split("\n").map(t).join("\n") : text);

  const doneText = new WeakMap(),
    doneAttr = new WeakMap();
  function translateText(node) {
    if (doneText.get(node) === node.nodeValue) return;
    const el = node.parentElement;
    if (!el || el.closest(SKIP)) return doneText.set(node, node.nodeValue);
    const before = node.nodeValue,
      after = t(before);
    if (after !== before) {
      // An <option> without a value sends its text: keep the French value the server expects.
      if (el.tagName === "OPTION" && !el.hasAttribute("value")) el.setAttribute("value", before.trim());
      node.nodeValue = after;
    }
    doneText.set(node, node.nodeValue);
  }
  function translateAttrs(el) {
    if (el.closest(ATTR_SKIP) || el.parentElement?.closest(EDITABLE)) return;
    let done = doneAttr.get(el);
    for (const name of ATTRS) {
      const v = el.getAttribute(name);
      if (!v || done?.[name] === v) continue;
      const out = t(v);
      if (out !== v) el.setAttribute(name, out);
      (done ||= {})[name] = out;
    }
    if (el.tagName === "INPUT" && /^(button|submit|reset)$/.test(el.type) && el.value && done?.value !== el.value) {
      const out = t(el.value);
      if (out !== el.value) el.value = out;
      (done ||= {}).value = out;
    }
    if (done) doneAttr.set(el, done);
  }
  function translateTree(root) {
    if (!root || language() === "fr" || !data[language()]) return;
    if (root.nodeType === 3) return translateText(root);
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) translateText(node);
    if (root.nodeType === 1) translateAttrs(root);
    for (const el of root.querySelectorAll?.("[title],[placeholder],[aria-label],[alt],[data-label],[data-placeholder],input[type=button],input[type=submit]") || []) translateAttrs(el);
  }
  function translateAll() {
    if (document.body) translateTree(document.body);
    if (document.title) document.title = t(document.title);
  }

  let queued = new Map(),
    scheduled = false;
  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      if (language() === "fr" || !data[language()]) return;
      for (const r of records) {
        if (r.type === "childList") r.addedNodes.forEach((n) => queued.set(n, "tree"));
        else if (!queued.has(r.target)) queued.set(r.target, r.type === "attributes" ? "attrs" : "tree");
      }
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        const nodes = queued;
        queued = new Map();
        for (const [n, kind] of nodes) if (n.isConnected) kind === "attrs" ? translateAttrs(n) : translateTree(n);
      });
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function load(lang = language()) {
    if (!LANGS.includes(lang) || data[lang]) return Promise.resolve();
    if (pending) return pending;
    pending = fetch(`/i18n/${lang}.json${version ? "?v=" + version : ""}`, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!json) return;
        const patterns = (json.patterns || []).map(compile).filter(Boolean).sort((a, b) => b.lit.length - a.lit.length || b.size - a.size);
        data[lang] = { lang, dict: json.strings || {}, patterns, cache: new Map() };
        if (language() === lang) translateAll();
      })
      .catch(() => {})
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  // Dates written in words (« samedi 5 décembre ») in the chosen language; dates in figures stay
  // as they are (the code reads some of them back).
  const wordy = (o) => !!o && (o.weekday || o.era || /^(long|short|narrow)$/.test(o.month || "") || /^(full|long|medium)$/.test(o.dateStyle || ""));
  // A browser without calendar names for the language writes the date in French, and the screen
  // translation then writes it with the application's own names (see wordDate).
  const locale = (l, o) => {
    const lang = language();
    if (lang === "fr" || !wordy(o) || (l != null && !/^fr\b/i.test(String(l)))) return l;
    return intlKnows(lang) ? lang + "-CH" : "fr-CH";
  };
  for (const name of ["toLocaleDateString", "toLocaleString"]) {
    const orig = Date.prototype[name];
    Date.prototype[name] = function (l, o) {
      return orig.call(this, locale(l, o), o);
    };
  }
  const NativeDTF = Intl.DateTimeFormat;
  function DateTimeFormat(l, o) {
    return new NativeDTF(locale(l, o), o);
  }
  DateTimeFormat.prototype = NativeDTF.prototype;
  DateTimeFormat.supportedLocalesOf = NativeDTF.supportedLocalesOf.bind(NativeDTF);
  Intl.DateTimeFormat = DateTimeFormat;

  // The browser's own windows (confirmations, alerts, questions).
  for (const name of ["alert", "confirm", "prompt"]) {
    const orig = window[name];
    if (typeof orig === "function")
      window[name] = function (message, ...rest) {
        return orig.call(window, tLines(message), ...rest);
      };
  }

  // A new language chosen: the dictionary is loaded and the screen translated; back to French (or
  // from one language to another), the page is reloaded to show the original texts again.
  let shown = language();
  function changed(lang) {
    try {
      localStorage.setItem("sgo_lang", LANGS.includes(lang) ? lang : "fr");
    } catch {}
    const next = LANGS.includes(lang) ? lang : "fr";
    if (next === shown) return;
    const wasTranslated = shown !== "fr";
    shown = next;
    if (wasTranslated) return location.reload();
    load(next);
  }

  window.SGOI18n = { t, tLines, language, load, translate: translateAll, changed, languages: LANGS };
  if (language() !== "fr") load();
  const start = () => {
    watch();
    translateAll();
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
