"use strict";
// Myri: the application offered to other companies (free trial, then rental), from the same code
// as the group's own application. Each space chooses its modules; the group's own application is
// started without any of this and keeps everything (createApp(db) with no options).
//
// A module is a set of pages of the menu (app.js « menus ») and, for the self-contained features,
// the API they use. The pages left (Accueil, Chantiers, Clients, Entreprises, Salariés, Comptes,
// Journal, Mon compte) are always there: the rest of the application needs them.
const MODULES = [
  { id: "planning", label: "Planning et absences", hint: "Le planning de l’équipe, les congés et les absences.", pages: ["planning", "absences"] },
  { id: "time", label: "Heures", hint: "Le pointage et les heures par chantier.", pages: ["time"] },
  { id: "quotes", label: "Devis", hint: "Les devis, le devis rapide par la voix ou la photo, les acomptes.", pages: ["quotes"] },
  { id: "invoices", label: "Factures et paiements", hint: "Les factures avec QR, les paiements, les relances, le relevé bancaire.", pages: ["invoices", "payments"], api: ["/api/bank"] },
  { id: "expenses", label: "Dépenses", hint: "Les achats et les notes de frais.", pages: ["expenses"] },
  { id: "stock", label: "Matériel et outillage", hint: "Le stock, les entrées et sorties, l’outillage.", pages: ["inventory", "tools"] },
  { id: "vehicles", label: "Véhicules", hint: "Le parc de véhicules.", pages: ["vehicles"] },
  { id: "suppliers", label: "Fournisseurs", hint: "Les catalogues des grossistes et la recherche de produits.", pages: ["suppliers"], api: ["/api/suppliers"] },
  { id: "surveys", label: "Relevés sur place", hint: "Les relevés pièce par pièce, avec photos, pour faire le devis.", pages: ["surveys"], api: ["/api/surveys"] },
  { id: "maintenance", label: "Maintenance", hint: "Les contrats et les interventions qui reviennent.", pages: ["maintenance"] },
  { id: "trade", label: "Démarches du métier", hint: "Les contrôles OIBT, les démarches des installations solaires.", pages: ["trade"], api: ["/api/trade"] },
  { id: "documents", label: "Documents", hint: "Les documents des chantiers et de l’entreprise.", pages: ["documents"] },
  { id: "messages", label: "Messagerie", hint: "Les discussions de l’équipe et avec les clients.", pages: ["messages"] },
  { id: "reports", label: "Rapports et pilotage", hint: "Les chiffres, la rentabilité, le pilotage.", pages: ["reports", "pilotage"] },
  { id: "pro", label: "Centre de gestion", hint: "Le tableau de bord de la direction.", pages: ["pro"] },
  { id: "ai", label: "Assistant IA", hint: "Les questions à l’assistant, le devis par la voix, la lecture des factures.", pages: [], api: ["/api/operations/p3"] },
  // Need a real mailbox, WhatsApp or phone line: not offered in Myri yet.
  { id: "mailbox", label: "Boîte mail", hint: "La boîte Gmail de l’entreprise dans l’application.", pages: ["mailbox"], api: ["/api/webmail"], later: true },
  { id: "whatsapp", label: "WhatsApp", hint: "Les discussions WhatsApp de l’entreprise.", pages: ["whatsapp"], api: ["/api/whatsapp"], later: true },
  { id: "phone", label: "Téléphone et SMS", hint: "La ligne de l’entreprise dans le navigateur.", pages: ["phone"], api: ["/api/phone"], later: true },
];
const BY_ID = new Map(MODULES.map((m) => [m.id, m]));
// Offered today (the others need a real mailbox or line).
const OFFERED = MODULES.filter((m) => !m.later).map((m) => m.id);

// What the screens of a switched-off feature ask when they open: « not available », without an error.
const QUIET = {
  "/api/webmail/status": { mailboxes: [], canManage: false, off: true },
  "/api/whatsapp/status": { access: false, off: true },
  "/api/phone/me": { access: false, off: true },
  "/api/operations/p3/status": { providerConfigured: false, provider: "", usage: { today: 0, limit: 0 }, features: {}, off: true },
};

// A list of module ids from anywhere (a form, the database): known ones, once, in catalogue order.
function normalizeModules(list, { offeredOnly = true } = {}) {
  const wanted = new Set(Array.isArray(list) ? list.map(String) : []);
  return MODULES.filter((m) => wanted.has(m.id) && (!offeredOnly || !m.later)).map((m) => m.id);
}

// The settings of one space, as the application uses them.
function platformSettings({ name, modules } = {}) {
  const on = new Set(normalizeModules(modules == null ? OFFERED : modules, { offeredOnly: false }));
  const off = MODULES.filter((m) => !on.has(m.id));
  return {
    name: String(name || "Myri").replace(/[<>"\r\n]/g, "").trim().slice(0, 60) || "Myri",
    modules: [...on],
    modulesOff: off.map((m) => m.id),
    pagesOff: off.flatMap((m) => m.pages || []),
    apiOff: off.flatMap((m) => m.api || []),
  };
}

// The application of a space: switched-off modules answer « not activated », their status quietly.
function moduleGuard(settings) {
  const prefixes = settings.apiOff;
  return (req, res, next) => {
    const url = req.path;
    if (!prefixes.some((p) => url === p || url.startsWith(p + "/"))) return next();
    if (req.method === "GET" && QUIET[url]) return res.set("Cache-Control", "no-store").json(QUIET[url]);
    res.status(403).json({ error: "Ce module n’est pas activé pour votre entreprise.", module: true });
  };
}

// The name shown by the server in e-mails, notifications and documents: « Sousa Group One » for the
// group's own application, the product's name (APP_NAME) elsewhere.
const appName = () => String(process.env.APP_NAME || "").replace(/[<>"\r\n]/g, "").trim().slice(0, 60) || "Sousa Group One";

module.exports = { MODULES, BY_ID, OFFERED, QUIET, normalizeModules, platformSettings, moduleGuard, appName };
