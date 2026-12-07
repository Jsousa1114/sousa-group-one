"use strict";
// Myri, inside the application: the name of the space (Myri's, or a client's own), its sign-in
// page, and, during a free trial, the banner with « Inviter mon équipe », « Tout effacer » and
// « Supprimer l'essai » (the administrator of the trial only). A client's space has no banner.
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props))
      if (key === "role") node.setAttribute("role", value);
      else if (key === "ariaLabel") node.setAttribute("aria-label", value);
      else if (key === "dataset") Object.assign(node.dataset, value);
      else node[key] = value;
    node.append(...children.filter((c) => c != null));
    return node;
  };
  async function call(url, body) {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || "Une erreur est survenue."), { status: response.status });
    return data;
  }
  const days = (n) => (n > 1 ? `${n} jours restants` : n === 1 ? "Dernier jour" : "Se termine aujourd’hui");

  // --- Before signing in --------------------------------------------------------------------
  let client = false;
  function brandName(name) {
    for (const brand of document.querySelectorAll(".brand")) {
      const b = $("b", brand),
        tag = $("span", brand);
      if (b) b.textContent = name;
      if (tag && client) tag.remove();
      else if (tag) tag.textContent = "ESSAI";
    }
  }
  function signInPage(status) {
    client = status.plan === "client";
    const company = status.trial && !client ? status.company : "";
    document.title = client ? status.brand : company ? `${company} — Essai gratuit · ${status.brand}` : `Essai gratuit — ${status.brand}`;
    brandName(status.brand);
    for (const img of document.querySelectorAll(".brand-logo, .login-logo")) img.alt = status.brand;
    // On a phone the big title is hidden: the card itself says whose space it is.
    for (const eyebrow of document.querySelectorAll(".login-card .eyebrow"))
      eyebrow.textContent = company ? `${company} · Essai gratuit`.toUpperCase() : status.brand.toUpperCase();
    const hero = $(".login .hero");
    if (hero) {
      $(".pill", hero).textContent = client ? status.brand.toUpperCase() : "ESSAI GRATUIT";
      const title = $("h1", hero);
      if (client) {
        title.replaceChildren(status.brand, el("br"), el("span", { textContent: "Connectez-vous." }));
        $("p", hero).textContent = "Devis, chantiers, planning, heures et factures, au même endroit.";
      } else {
        title.replaceChildren(company || "Votre essai gratuit", el("br"), el("span", { textContent: status.trial ? days(status.daysLeft) + "." : "Connectez-vous." }));
        $("p", hero).textContent = "Rien ne quitte l’application pendant l’essai : aucun e-mail, SMS ni message n’est envoyé.";
      }
    }
    const help = $(".login-help");
    if (help)
      help.replaceChildren(
        ...(client
          ? ["Mot de passe oublié ? Demandez à l’administrateur de votre entreprise de le changer."]
          : [
              "Mot de passe oublié ? Demandez à l’administrateur de votre essai de le changer. ",
              el("br"),
              "Pas encore d’essai ? ",
              el("a", { href: "/essai", textContent: "Créer un essai gratuit" }),
            ]),
      );
    if (status.expired) ended();
  }
  function ended() {
    if ($(".demo-ended")) return;
    document.body.append(
      el(
        "div",
        { className: "demo-ended", role: "alertdialog" },
        client
          ? el(
              "div",
              {},
              el("h2", { textContent: "L’accès de votre entreprise est suspendu" }),
              el("p", { textContent: "Vos données sont conservées. Contactez-nous pour rétablir l’accès." }),
            )
          : el(
              "div",
              {},
              el("h2", { textContent: "Votre essai gratuit est terminé" }),
              el("p", { textContent: "Ses données ont été ou vont être effacées. Merci d’avoir essayé l’application !" }),
              el("a", { href: "/essai?termine=1", textContent: "Ouvrir un nouvel essai" }),
            ),
      ),
    );
  }

  // --- Signed in: the banner ------------------------------------------------------------------
  let bar = null,
    info = null;
  function dialog(title, ...content) {
    const box = el("dialog", { className: "demo-dialog" }, el("h2", { textContent: title }), ...content);
    box.addEventListener("close", () => box.remove());
    document.body.append(box);
    box.showModal();
    return box;
  }
  const closeButton = (box, label = "Fermer") => el("button", { type: "button", textContent: label, onclick: () => box.close() });
  function invite() {
    const link = el("input", { readOnly: true, value: info.joinUrl, ariaLabel: "Lien d’invitation" });
    const copied = el("p", { role: "status" });
    const box = dialog(
      "Inviter mon équipe",
      el(
        "ol",
        {},
        el("li", {}, "Créez le compte de chaque personne dans ", el("b", { textContent: "Administration → Comptes" }), ", avec son e-mail et un mot de passe que vous choisissez."),
        el("li", {}, "Envoyez-lui ce lien et son mot de passe, par exemple par SMS ou WhatsApp depuis votre téléphone :"),
      ),
      link,
      copied,
      el("p", { textContent: `Le lien ouvre la page de connexion de votre essai, sur ordinateur comme sur téléphone. ${info.users.count} compte${info.users.count > 1 ? "s" : ""} sur ${info.users.limit} possibles.` }),
    );
    box.append(
      el(
        "div",
        { className: "demo-dialog-actions" },
        closeButton(box),
        el("button", { type: "button", textContent: "Ouvrir les comptes", dataset: { page: "users" }, onclick: () => box.close() }),
        el("button", {
          type: "button",
          className: "demo-primary",
          textContent: "Copier le lien",
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(info.joinUrl);
              copied.textContent = "Lien copié.";
            } catch {
              link.select();
              copied.textContent = "Sélectionnez le lien et copiez-le.";
            }
          },
        }),
      ),
    );
  }
  function confirmAction({ title, text, word, button, danger, run }) {
    const input = el("input", { autocomplete: "off", ariaLabel: `Tapez ${word} pour confirmer` });
    const error = el("p", { className: "demo-dialog-error", role: "alert" });
    const go = el("button", { type: "button", className: danger ? "demo-danger" : "demo-primary", textContent: button });
    const box = dialog(title, ...text.map((t) => el("p", { textContent: t })), el("p", {}, "Pour confirmer, tapez ", el("b", { textContent: word }), " :"), input, error);
    box.append(el("div", { className: "demo-dialog-actions" }, closeButton(box, "Annuler"), go));
    go.onclick = async () => {
      if (input.value.trim().toUpperCase() !== word) return (error.textContent = `Tapez ${word} pour confirmer.`), input.focus();
      go.disabled = true;
      error.textContent = "";
      try {
        await run();
      } catch (e) {
        error.textContent = e.message;
        go.disabled = false;
      }
    };
    input.focus();
  }
  function reset() {
    confirmAction({
      title: "Tout effacer et commencer avec mes données",
      text: [
        "Les exemples et tout ce qui a été saisi sont effacés : clients, chantiers, devis, factures, heures, planning, stock, messages…",
        "Les comptes (le vôtre et ceux de votre équipe, avec leur fiche employé) et le nom de l’entreprise sont gardés.",
      ],
      word: "EFFACER",
      button: "Tout effacer",
      danger: true,
      run: async () => {
        await call("/api/demo/reset", { confirm: true });
        location.reload();
      },
    });
  }
  function remove() {
    confirmAction({
      title: "Supprimer l’essai",
      text: ["L’essai et toutes ses données sont supprimés tout de suite, définitivement, avec les comptes de votre équipe."],
      word: "SUPPRIMER",
      button: "Supprimer l’essai",
      danger: true,
      run: async () => {
        const out = await call("/api/demo/delete", { confirm: true });
        sessionStorage.removeItem("sgo_session");
        location.assign(out.redirect || "/essai");
      },
    });
  }
  function renderBar() {
    const main = $("main.main"),
      top = $("header.topbar", main || document);
    if (!main || !top || !info) return;
    // A client's space: no banner of the trial.
    if (info.plan === "client") return bar?.remove(), (bar = null);
    if (!bar) {
      bar = el("div", { className: "demo-bar", role: "region", ariaLabel: "Essai gratuit" });
      top.after(bar);
    }
    const actions = info.admin
      ? el(
          "div",
          { className: "demo-bar-actions" },
          el("button", { type: "button", className: "demo-primary", textContent: "Inviter mon équipe", onclick: invite }),
          el("button", { type: "button", textContent: "Tout effacer", onclick: reset }),
          el("button", { type: "button", textContent: "Supprimer l’essai", onclick: remove }),
        )
      : null;
    const text = el(
      "div",
      { className: "demo-bar-text" },
      el("b", { textContent: `Essai gratuit · ${days(info.daysLeft)}` }),
      " ",
      el("span", {
        textContent: `Rien ne quitte l’application : les e-mails sont simulés, SMS et WhatsApp désactivés. Assistant IA : ${info.ai.used} / ${info.ai.limit} demandes aujourd’hui.`,
      }),
    );
    bar.replaceChildren(...[text, actions].filter(Boolean));
  }
  async function signedIn() {
    try {
      info = await call("/api/demo/info");
      client = info.plan === "client";
      brandName(info.brand);
      renderBar();
    } catch (e) {
      if (e.status === 410) ended();
    }
  }

  function start() {
    call("/essai/api/status")
      .then(signInPage)
      .catch(() => {});
    const app = document.getElementById("app");
    if (!app) return;
    let visible = false;
    const check = () => {
      const now = !app.classList.contains("hidden");
      if (now && !visible) signedIn();
      visible = now;
    };
    new MutationObserver(check).observe(app, { attributes: true, attributeFilter: ["class"] });
    check();
    // The AI counter and the days left stay current.
    setInterval(() => {
      if (visible && document.visibilityState === "visible") signedIn();
    }, 5 * 60 * 1000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
