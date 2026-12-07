"use strict";
// Myri — the owner's console: the modules of the free trial, and each space (trial or client):
// its formula, modules, number of accounts, and, for a client, its own name and logo.
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props))
      if (key === "ariaLabel") node.setAttribute("aria-label", value);
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "htmlFor") node.htmlFor = value;
      else node[key] = value;
    node.append(...children.filter((c) => c != null && c !== false));
    return node;
  };
  async function call(method, url, body) {
    const response = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { "X-Myri-Console": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && url !== "/console/api/login") showLogin();
    if (!response.ok) throw Object.assign(new Error(data.error || "Une erreur est survenue."), { status: response.status });
    return data;
  }
  const days = (n) => (n > 1 ? `${n} jours restants` : n === 1 ? "dernier jour" : "terminé");
  const date = (value) => (value ? new Intl.DateTimeFormat("fr-CH", { dateStyle: "medium" }).format(new Date(value)) : "—");
  let data = null,
    filter = "all";

  // --- Sign-in -------------------------------------------------------------------------------
  function showLogin() {
    $("#consoleApp").hidden = true;
    $("#consoleLogout").hidden = true;
    $("#consoleLogin").hidden = false;
    $("#consolePassword").focus();
  }
  $("#consoleLoginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = $("#consoleLoginError"),
      button = $("button[type=submit]", event.target);
    error.textContent = "";
    button.disabled = true;
    try {
      await call("POST", "/console/api/login", { password: $("#consolePassword").value });
      $("#consolePassword").value = "";
      await load();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  });
  $("#consoleLogout").addEventListener("click", async () => {
    await call("POST", "/console/api/logout").catch(() => {});
    showLogin();
  });

  // --- Modules -------------------------------------------------------------------------------
  function moduleList(selected, name) {
    const list = el("div", { className: "console-modules" });
    for (const m of data.modules) {
      const id = `${name}-${m.id}`;
      list.append(
        el(
          "label",
          { className: "console-module" + (m.later ? " later" : ""), htmlFor: id },
          el("input", { type: "checkbox", id, value: m.id, checked: !m.later && selected.includes(m.id), disabled: m.later }),
          el(
            "span",
            {},
            el("b", { textContent: m.label }),
            el("small", { textContent: m.later ? "Bientôt : demande une vraie boîte mail, un WhatsApp ou une ligne." : m.hint }),
          ),
        ),
      );
    }
    return list;
  }
  const checked = (root) => [...root.querySelectorAll("input[type=checkbox]:checked")].map((input) => input.value);
  function renderDefaults() {
    $("#defaultModules").replaceWith(Object.assign(moduleList(data.trialModules, "trial"), { id: "defaultModules" }));
  }
  $("#saveDefaults").addEventListener("click", async () => {
    const status = $("#defaultsStatus");
    status.textContent = "";
    try {
      const out = await call("PUT", "/console/api/defaults", { modules: checked($("#defaultModules")) });
      data.trialModules = out.modules;
      status.textContent = `Enregistré : ${out.modules.length} modules pour l’essai.`;
      renderSpaces();
    } catch (e) {
      status.textContent = e.message;
    }
  });

  // --- Spaces --------------------------------------------------------------------------------
  function badge(s) {
    if (s.plan === "client") return s.suspended ? ["Client · suspendu", "off"] : ["Client", "client"];
    return s.daysLeft > 0 ? [`Essai · ${days(s.daysLeft)}`, "trial"] : ["Essai terminé", "off"];
  }
  const initials = (name) =>
    String(name)
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase();
  function renderSpaces() {
    const all = data.spaces,
      clients = all.filter((s) => s.plan === "client").length;
    $("#spacesSummary").textContent =
      `${all.length - clients} essai${all.length - clients > 1 ? "s" : ""} (${data.limits.maxTrials} au plus), ` +
      `${clients} client${clients > 1 ? "s" : ""}. Essai : ${data.limits.trialDays} jours, ${data.limits.maxUsers} comptes ; client : ${data.limits.clientMaxUsers} comptes.`;
    for (const button of document.querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    const shown = all.filter((s) => filter === "all" || s.plan === filter);
    const list = $("#spaces");
    if (!shown.length) return list.replaceChildren(el("p", { className: "console-empty", textContent: "Aucun espace pour le moment." }));
    list.replaceChildren(
      ...shown.map((s) => {
        const [label, kind] = badge(s);
        const mods = s.modules === null ? `Modules : comme l’essai (${data.trialModules.length})` : `Modules : ${s.modules.length} choisis pour cet espace`;
        return el(
          "article",
          { className: "console-space" },
          s.logo
            ? el("img", { className: "console-logo", src: `/console/api/spaces/${s.id}/logo?v=${s.brandVersion}`, alt: "" })
            : el("span", { className: "console-logo console-initials", textContent: initials(s.brand === data.brand ? s.company : s.brand) }),
          el(
            "div",
            { className: "console-space-text" },
            el("h3", { textContent: s.plan === "client" && s.brand !== s.company ? `${s.brand} · ${s.company}` : s.company }),
            el("p", { textContent: `${s.trade} · ${s.owner} · ${s.email}` }),
            el("p", { textContent: `${mods} · ${s.accounts} compte${s.accounts > 1 ? "s" : ""} sur ${s.usersLimit} · créé le ${date(s.createdAt)}` }),
          ),
          el(
            "div",
            { className: "console-space-side" },
            el("span", { className: "console-badge " + kind, textContent: label }),
            el("button", { type: "button", className: "console-btn", textContent: "Gérer", onclick: () => manage(s) }),
          ),
        );
      }),
    );
  }
  for (const button of document.querySelectorAll("[data-filter]"))
    button.addEventListener("click", () => {
      filter = button.dataset.filter;
      renderSpaces();
    });

  // --- One space -----------------------------------------------------------------------------
  const radio = (name, value, isChecked, label, id = `${name}-${value}`) => {
    const input = el("input", { type: "radio", name, value, id, checked: isChecked });
    return [input, el("label", { className: "console-radio", htmlFor: id }, input, el("span", { textContent: label }))];
  };
  const readFile = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Le fichier n’a pas pu être lu."));
      reader.readAsDataURL(file);
    });
  function manage(s) {
    const box = el("dialog", { className: "demo-dialog console-dialog" });
    box.addEventListener("close", () => box.remove());
    const error = el("p", { className: "demo-dialog-error", role: "alert" });

    const [trialInput, trialLabel] = radio("plan", "trial", s.plan !== "client", "Essai gratuit");
    const [clientInput, clientLabel] = radio("plan", "client", s.plan === "client", "Client (payant) : sans fin, son nom et son logo");

    const extend = el("select", { id: "extendDays" }, ...[0, 7, 14, 30, 60].map((n) => el("option", { value: String(n), textContent: n ? `+ ${n} jours` : "Ne pas prolonger" })));
    const trialPart = el(
      "fieldset",
      { className: "console-fieldset" },
      el("legend", { textContent: "Durée de l’essai" }),
      el("p", { className: "console-muted", textContent: s.plan === "client" ? `Repasser en essai redonne ${data.limits.trialDays} jours.` : `Fin : ${days(s.daysLeft)}.` }),
      el("label", { htmlFor: "extendDays", textContent: "Prolonger" }),
      extend,
    );

    const brandInput = el("input", { id: "brandName", value: s.brandName, maxLength: 60, placeholder: s.company });
    const preview = el("img", { className: "console-logo big", alt: "Logo du client", hidden: !s.logo, src: s.logo ? `/console/api/spaces/${s.id}/logo?v=${s.brandVersion}` : "" });
    const file = el("input", { type: "file", id: "brandLogo", accept: "image/png,image/jpeg,image/webp" });
    let removeLogo = false;
    const removeButton = el("button", { type: "button", textContent: "Retirer le logo", hidden: !s.logo });
    removeButton.onclick = () => {
      removeLogo = true;
      file.value = "";
      preview.hidden = true;
      removeButton.hidden = true;
    };
    file.onchange = () => {
      const chosen = file.files[0];
      if (!chosen) return;
      if (chosen.size > 1024 * 1024) {
        error.textContent = "L’image dépasse 1 Mo : choisissez-en une plus légère.";
        file.value = "";
        return;
      }
      error.textContent = "";
      removeLogo = false;
      preview.src = URL.createObjectURL(chosen);
      preview.hidden = false;
      removeButton.hidden = false;
    };
    const suspend = el("input", { type: "checkbox", id: "suspended", checked: s.suspended });
    const clientPart = el(
      "fieldset",
      { className: "console-fieldset" },
      el("legend", { textContent: "Nom et logo du client" }),
      el("label", { htmlFor: "brandName", textContent: "Nom affiché dans l’application" }),
      brandInput,
      el("p", { className: "console-muted", textContent: "Vide : le nom de l’entreprise." }),
      el("label", { htmlFor: "brandLogo", textContent: "Logo (PNG, JPEG ou WebP, 1 Mo au plus)" }),
      el("div", { className: "console-logo-row" }, preview, file, removeButton),
      el("label", { className: "console-check", htmlFor: "suspended" }, suspend, el("span", { textContent: "Accès suspendu : personne ne peut se connecter (les données sont gardées)." })),
    );

    const maxUsers = el("input", { id: "maxUsers", type: "number", min: 1, max: 500, inputMode: "numeric", value: s.maxUsers ?? "" });
    const usersPart = el(
      "fieldset",
      { className: "console-fieldset" },
      el("legend", { textContent: "Comptes" }),
      el("label", { htmlFor: "maxUsers", textContent: `Nombre de comptes au plus (vide : ${s.plan === "client" ? data.limits.clientMaxUsers : data.limits.maxUsers} selon la formule)` }),
      maxUsers,
    );

    const [followInput, followLabel] = radio("mods", "trial", s.modules === null, "Comme l’essai gratuit (réglage du haut)");
    const [ownInput, ownLabel] = radio("mods", "own", s.modules !== null, "Choisir pour cet espace");
    const list = moduleList(s.modules ?? data.trialModules, "space");
    const modulesPart = el("fieldset", { className: "console-fieldset" }, el("legend", { textContent: "Modules" }), followLabel, ownLabel, list);

    const sync = () => {
      trialPart.hidden = clientInput.checked;
      clientPart.hidden = !clientInput.checked;
      list.hidden = !ownInput.checked;
      maxUsers.placeholder = String(clientInput.checked ? data.limits.clientMaxUsers : data.limits.maxUsers);
    };
    for (const input of [trialInput, clientInput, followInput, ownInput]) input.addEventListener("change", sync);
    sync();

    const save = el("button", { type: "button", className: "demo-primary", textContent: "Enregistrer" });
    save.onclick = async () => {
      save.disabled = true;
      error.textContent = "";
      try {
        const client = clientInput.checked;
        await call("PATCH", `/console/api/spaces/${s.id}`, {
          plan: client ? "client" : "trial",
          modules: ownInput.checked ? checked(list) : null,
          maxUsers: maxUsers.value === "" ? null : Number(maxUsers.value),
          ...(client ? { brandName: brandInput.value, suspended: suspend.checked } : { extendDays: Number(extend.value), brandName: "" }),
        });
        if (client && file.files[0]) await call("PUT", `/console/api/spaces/${s.id}/logo`, { dataUrl: await readFile(file.files[0]) });
        else if (removeLogo) await call("DELETE", `/console/api/spaces/${s.id}/logo`);
        box.close();
        await load();
      } catch (e) {
        error.textContent = e.message;
        save.disabled = false;
      }
    };
    const remove = el("button", { type: "button", className: "demo-danger", textContent: "Supprimer l’espace", disabled: s.plan === "client" });
    remove.title = s.plan === "client" ? "Repassez d’abord l’espace en formule essai." : "";
    remove.onclick = () => removeSpace(s, box);

    box.append(
      el("h2", { textContent: s.plan === "client" && s.brand !== s.company ? `${s.brand} · ${s.company}` : s.company }),
      el("p", { className: "console-muted", textContent: `${s.trade} · ${s.owner} · ${s.email} · dernière visite : ${date(s.lastSeenAt)}` }),
      el("fieldset", { className: "console-fieldset" }, el("legend", { textContent: "Formule" }), trialLabel, clientLabel),
      trialPart,
      clientPart,
      usersPart,
      modulesPart,
      error,
      el(
        "div",
        { className: "demo-dialog-actions" },
        remove,
        el("span", { className: "console-spacer" }),
        el("button", { type: "button", textContent: "Annuler", onclick: () => box.close() }),
        save,
      ),
    );
    document.body.append(box);
    box.showModal();
  }
  function removeSpace(s, parent) {
    const input = el("input", { autocomplete: "off", ariaLabel: "Tapez SUPPRIMER pour confirmer" });
    const error = el("p", { className: "demo-dialog-error", role: "alert" });
    const go = el("button", { type: "button", className: "demo-danger", textContent: "Supprimer définitivement" });
    const box = el(
      "dialog",
      { className: "demo-dialog" },
      el("h2", { textContent: "Supprimer l’espace" }),
      el("p", { textContent: `${s.company} et toutes ses données sont supprimés tout de suite, définitivement, avec ses comptes.` }),
      el("p", {}, "Pour confirmer, tapez ", el("b", { textContent: "SUPPRIMER" }), " :"),
      input,
      error,
      el("div", { className: "demo-dialog-actions" }, el("button", { type: "button", textContent: "Annuler", onclick: () => box.close() }), go),
    );
    box.addEventListener("close", () => box.remove());
    go.onclick = async () => {
      if (input.value.trim().toUpperCase() !== "SUPPRIMER") return (error.textContent = "Tapez SUPPRIMER pour confirmer."), input.focus();
      go.disabled = true;
      try {
        await call("DELETE", `/console/api/spaces/${s.id}`, { confirm: true });
        box.close();
        parent.close();
        await load();
      } catch (e) {
        error.textContent = e.message;
        go.disabled = false;
      }
    };
    document.body.append(box);
    box.showModal();
    input.focus();
  }

  async function load() {
    data = await call("GET", "/console/api/overview");
    $("#consoleLogin").hidden = true;
    $("#consoleApp").hidden = false;
    $("#consoleLogout").hidden = false;
    renderDefaults();
    renderSpaces();
  }
  load().catch((e) => {
    if (e.status !== 401) $("#consoleLoginError").textContent = e.message;
    showLogin();
  });
})();
