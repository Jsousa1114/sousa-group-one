"use strict";
// « Essai gratuit »: the sign-up form and the page of the link received by e-mail.
(() => {
  const $ = (id) => document.getElementById(id);
  async function post(url, body) {
    const response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || "Une erreur est survenue. Réessayez."), { data });
    return data;
  }
  function busy(button, on, label) {
    button.disabled = on;
    if (on) {
      button.dataset.label = button.textContent;
      button.replaceChildren(Object.assign(document.createElement("span"), { className: "portal-spinner" }), document.createTextNode(" " + label));
    } else if (button.dataset.label) button.textContent = button.dataset.label;
  }

  const page = document.body.dataset.page;
  if (page === "signup") {
    const params = new URLSearchParams(location.search);
    const notice = $("portalNotice");
    const message = params.has("supprime")
      ? "Votre essai a été supprimé, avec toutes ses données."
      : params.get("lien") === "invalide"
        ? "Ce lien d’invitation n’est plus valable. Demandez un nouveau lien à votre responsable."
        : params.has("termine")
          ? "Votre essai gratuit est terminé. Vous pouvez en ouvrir un nouveau ci-dessous."
          : "";
    if (message) {
      notice.textContent = message;
      notice.hidden = false;
    }
    const form = $("signupForm");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = $("signupError"),
        button = form.querySelector("button[type=submit]");
      error.textContent = "";
      const value = (id) => $(id).value.trim();
      if (!value("company")) return (error.textContent = "Indiquez le nom de votre entreprise."), $("company").focus();
      if (!value("trade")) return (error.textContent = "Choisissez votre métier."), $("trade").focus();
      if (!value("name")) return (error.textContent = "Indiquez votre prénom et votre nom."), $("name").focus();
      if (!$("email").checkValidity() || !value("email")) return (error.textContent = "Adresse e-mail invalide."), $("email").focus();
      if ($("password").value.length < 12) return (error.textContent = "Le mot de passe doit contenir au moins 12 caractères."), $("password").focus();
      if (!$("accept").checked) return (error.textContent = "Acceptez les conditions de l’essai pour continuer."), $("accept").focus();
      busy(button, true, "Envoi…");
      try {
        const out = await post("/essai/api/signup", {
          company: value("company"),
          trade: value("trade"),
          name: value("name"),
          email: value("email"),
          password: $("password").value,
          accept: true,
          website: $("website").value,
          captcha: form.querySelector("[name='cf-turnstile-response']")?.value || "",
        });
        if (out.next) return location.assign(out.next);
        $("doneEmail").textContent = out.email || value("email");
        form.hidden = true;
        $("signupDone").hidden = false;
        $("signupDone").querySelector("h2").focus?.();
      } catch (e) {
        error.textContent = e.message;
        if (e.data?.captcha) window.turnstile?.reset?.();
      } finally {
        busy(button, false);
      }
    });
  }

  if (page === "confirm") {
    const token = new URLSearchParams(location.search).get("t") || "";
    // The token leaves the address bar (and the history) at once.
    history.replaceState(null, "", "/essai/confirmer");
    const button = $("confirmButton"),
      error = $("confirmError");
    button.addEventListener("click", async () => {
      error.textContent = "";
      busy(button, true, "Préparation de votre espace…");
      try {
        const out = await post("/essai/api/confirm", { token });
        sessionStorage.setItem("sgo_session", "1");
        location.assign(out.redirect || "/");
      } catch (e) {
        busy(button, false);
        error.textContent = e.message;
        if (e.data?.login)
          button.replaceWith(Object.assign(document.createElement("a"), { className: "portal-btn", href: e.data.login, textContent: "Me connecter" }));
      }
    });
  }
})();
