"use strict";
// « Essai gratuit »: what a new trial space starts with. Every company that signs up gets the
// same kind of examples for its trade (clients, jobs, quotes, invoices, planning, hours, stock,
// vehicles), all fictitious, written through the real commands so that everything is consistent.
// The company keeps the name it gave; the people and clients below are invented. The e-mail
// addresses use example.com, reserved for examples, and no message ever leaves the trial space.
const D = require("./domain");
const { syncEntityMirror, MIRRORED_COLLECTIONS } = require("./db");

// The trades offered on the sign-up page. « slot » is the company of the application whose
// trade features (OIBT checks, solar procedures, moving inventories…) match the trade.
const TRADES = {
  electricite: { label: "Électricité", slot: "electricite", type: "Électricité" },
  solaire: { label: "Solaire / photovoltaïque", slot: "solar", type: "Solaire" },
  demenagement: { label: "Déménagement", slot: "moving", type: "Déménagement" },
  informatique: { label: "Informatique", slot: "tech", type: "Informatique" },
  evenementiel: { label: "Événementiel", slot: "events", type: "Événementiel" },
  services: { label: "Rénovation, sanitaire, peinture, autre", slot: "home", type: "Services" },
};

const zday = (offset = 0, from = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date(from + offset * 864e5));

// The examples of each trade: the jobs, the lines of the quotes and the stock.
const EXAMPLES = {
  electricite: {
    jobs: ["Rénovation du tableau électrique", "Borne de recharge 11 kW", "Éclairage LED du magasin", "Contrôle OIBT immeuble"],
    repair: ["Plus de courant dans la cuisine", "Disjoncteur différentiel remplacé, installation contrôlée"],
    lines: [["Disjoncteur différentiel 40 A", 2, 145], ["Câble 5G2.5", 40, 3.2, "m"], ["Borne de recharge 11 kW", 1, 1450], ["Main-d’œuvre électricien", 12, 98, "h"]],
    stock: [["CAB-3G15", "Câble 3G1.5", 180, 50, "m", 1.2, 2.5], ["PRI-T13", "Prise T13 encastrée", 6, 10, "pce", 9, 18], ["DISJ-C13", "Disjoncteur C13", 14, 8, "pce", 11, 24]],
    jobTitles: ["Électricien CFC", "Électricien de montage", "Apprenti électricien"],
  },
  solaire: {
    jobs: ["Installation photovoltaïque 12 kWc", "Batterie de stockage 10 kWh", "Extension toiture garage", "Contrôle annuel onduleur"],
    repair: ["Onduleur en défaut", "Fusible DC remplacé, onduleur redémarré"],
    lines: [["Module photovoltaïque 430 W", 28, 165], ["Onduleur hybride 10 kW", 1, 2350], ["Structure de montage toit incliné", 1, 1850], ["Pose et raccordement", 24, 92, "h"]],
    stock: [["PV-430", "Module 430 W", 36, 20, "pce", 120, 165], ["CAB-PV6", "Câble solaire 6 mm²", 240, 100, "m", 1.6, 3.1], ["MC4", "Connecteurs MC4 (paire)", 40, 30, "pce", 2.5, 6]],
    jobTitles: ["Monteur solaire", "Électricien solaire", "Couvreur"],
  },
  demenagement: {
    jobs: ["Déménagement 4.5 pièces Lausanne → Morges", "Transfert de bureaux", "Garde-meubles 3 mois", "Débarras d’une cave"],
    repair: ["Meuble abîmé au transport", "Réparation faite sur place, client satisfait"],
    lines: [["Déménageurs", 3, 360, "jour"], ["Camion 25 m³", 1, 290, "jour"], ["Cartons standard", 40, 3.5], ["Emballage du fragile", 4, 75, "h"]],
    stock: [["CART-STD", "Carton standard", 260, 100, "pce", 1.4, 3.5], ["CART-LIV", "Carton à livres", 90, 50, "pce", 1.2, 3], ["COUV", "Couverture de protection", 35, 20, "pce", 8, 0]],
    jobTitles: ["Déménageur", "Chauffeur poids lourd", "Chef d’équipe"],
  },
  informatique: {
    jobs: ["Réseau Wi-Fi du bureau", "Maintenance du parc informatique", "Migration vers le cloud", "Caméras de surveillance"],
    repair: ["Plus d’accès Internet au bureau", "Routeur réinitialisé et configuration restaurée"],
    lines: [["Point d’accès Wi-Fi 6", 4, 289], ["Switch 24 ports", 1, 420], ["Câblage réseau", 60, 4.5, "m"], ["Configuration et mise en service", 8, 120, "h"]],
    stock: [["AP-WIFI6", "Point d’accès Wi-Fi 6", 6, 4, "pce", 190, 289], ["RJ45-CAT6", "Câble Cat6", 300, 100, "m", 0.9, 2.2], ["SSD-1TB", "SSD 1 To", 3, 5, "pce", 75, 129]],
    jobTitles: ["Technicien informatique", "Administrateur réseau", "Apprenti informaticien"],
  },
  evenementiel: {
    jobs: ["Sonorisation d’un mariage", "Scène et éclairage festival", "Soirée d’entreprise", "Location de mobilier"],
    repair: ["Panne de son pendant l’événement", "Table de mixage remplacée en 15 minutes"],
    lines: [["Sonorisation 2 × 1000 W", 1, 650], ["Éclairage scène", 1, 480], ["Technicien son", 8, 85, "h"], ["Transport et montage", 1, 350]],
    stock: [["MIC-HF", "Micro sans fil", 8, 4, "pce", 180, 0], ["CAB-XLR", "Câble XLR 10 m", 30, 20, "pce", 12, 0], ["LED-PAR", "Projecteur LED PAR", 16, 8, "pce", 95, 0]],
    jobTitles: ["Technicien son", "Régisseur", "Technicien lumière"],
  },
  services: {
    jobs: ["Rénovation salle de bain", "Peinture appartement 3.5 pièces", "Remplacement chauffe-eau", "Entretien immeuble"],
    repair: ["Fuite sous l’évier", "Siphon et joints remplacés"],
    lines: [["Démontage et évacuation", 1, 850], ["Carrelage posé", 18, 95, "m²"], ["Robinetterie", 2, 320], ["Main-d’œuvre", 16, 88, "h"]],
    stock: [["JOINT-SIL", "Silicone sanitaire", 24, 10, "pce", 6, 12], ["PEINT-BL", "Peinture blanche 10 l", 8, 5, "pce", 48, 85], ["SIPH", "Siphon lavabo", 5, 6, "pce", 14, 29]],
    jobTitles: ["Installateur sanitaire", "Peintre", "Aide"],
  },
};

const PEOPLE = ["Marco Silva", "Julie Favre", "Pedro Costa"];
const CLIENTS = [
  { name: "Famille Dubois", email: "famille.dubois@example.com", phone: "+41 79 000 11 22", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", status: "Actif" },
  { name: "Régie du Lac SA", email: "gerance@example.com", phone: "+41 21 000 12 12", street: "Avenue de la Gare", buildingNumber: "12", zip: "1003", city: "Lausanne", status: "Actif" },
  { name: "Garage Bernard", email: "garage.bernard@example.com", phone: "+41 21 000 33 44", street: "Route de Genève", buildingNumber: "18", zip: "1110", city: "Morges", status: "Actif" },
  { name: "Mme Rossi", email: "c.rossi@example.com", phone: "+41 78 000 55 66", street: "Rue du Lac", buildingNumber: "3", zip: "1095", city: "Lutry", status: "Prospect" },
];

function companiesFor(trade, companyName) {
  const t = TRADES[trade] || TRADES.services;
  return [
    { id: "group", code: "ESSAI", name: companyName, type: "Groupe" },
    {
      id: t.slot,
      code: companyName.replace(/[^A-Za-zÀ-ÿ0-9]/g, "").slice(0, 4).toUpperCase() || "ESS",
      name: companyName,
      type: t.type,
      billing: {
        street: "Rue de l’Exemple",
        buildingNumber: "1",
        zip: "1000",
        city: "Lausanne",
        country: "CH",
        // The IBAN of the Swiss QR-bill examples: replace it with yours in « Entreprises ».
        iban: "CH9300762011623852957",
        email: "info@example.com",
        phone: "+41 21 000 00 00",
      },
    },
  ];
}

// The state of a new trial: the company and, unless « empty », the examples of its trade.
function trialState({ trade, companyName, ownerId, ownerEmail, empty = false, from = Date.now() }) {
  const t = TRADES[trade] ? trade : "services";
  const slot = TRADES[t].slot;
  const d = D.emptyState();
  d.companies = companiesFor(t, companyName);
  if (empty) return d;
  const x = EXAMPLES[t];
  const day = (o) => zday(o, from);
  const admin = { id: ownerId, role: "admin", company: "group", email: ownerEmail };
  d.employees = PEOPLE.map((name, i) => ({
    id: "e" + (i + 1),
    name,
    job: x.jobTitles[i],
    email: name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, ".") + "@example.com",
    phone: `+41 76 000 0${i + 1} 0${i + 1}`,
    company: slot,
    companies: [slot],
    vacation: 25,
    activity: i === 2 ? 80 : 100,
    status: "Actif",
    salary: i === 2 ? 32 : 5600 + i * 300,
    salaryPeriod: i === 2 ? "hourly" : "monthly",
  }));
  d.clients = CLIENTS.map((c, i) => ({ id: "c" + (i + 1), ...c, country: "CH", company: slot }));
  const prefix = d.companies[1].code.slice(0, 3) || "ESS";
  const address = (c) => `${c.street} ${c.buildingNumber}, ${c.zip} ${c.city}`;
  d.projects = [
    { id: prefix + "-1", title: x.jobs[0], clientId: "c1", status: "En cours", progress: 45, budget: 18000, start: day(-20), end: day(15), team: ["e1", "e3"], plannedHours: 120, plannedMaterial: 6000 },
    { id: prefix + "-2", title: x.jobs[1], clientId: "c2", status: "Planifié", progress: 0, budget: 9000, start: day(5), end: day(20), team: ["e2"] },
    { id: prefix + "-3", title: x.jobs[2], clientId: "c3", status: "Terminé", progress: 100, budget: 4500, start: day(-45), end: day(-30), team: ["e1"], completedAt: day(-30) + "T16:00:00Z" },
    { id: prefix + "-4", title: x.jobs[3], clientId: "c2", status: "En cours", progress: 20, budget: 3200, start: day(-3), end: day(10), team: ["e2", "e3"] },
    {
      id: prefix + "-5",
      title: "Dépannage — " + x.repair[0],
      clientId: "c3",
      status: "Terminé",
      kind: "repair",
      progress: 100,
      budget: 0,
      start: day(-2),
      end: day(-2),
      team: ["e1"],
      repair: { date: day(-2), arrival: "09:00", departure: "10:30", problem: x.repair[0], work: x.repair[1] },
    },
  ].map((p) => ({ cost: 0, company: slot, address: address(d.clients.find((c) => c.id === p.clientId)), createdBy: ownerId, ...p }));
  const L = ([description, quantity, unitPrice, unit = "pce"]) => ({ description, quantity, unitPrice, unit, vatRate: 8.1 });
  const lines = x.lines.map(L);
  const q1 = D.applyCommand(d, admin, {
    action: "create",
    collection: "quotes",
    payload: { company: slot, clientId: "c1", project: prefix + "-1", title: x.jobs[0], date: day(-25), valid: day(5), depositPercent: 30, lines },
  }).result;
  D.applyCommand(d, admin, { action: "quote.issue", payload: { id: q1.id } });
  D.applyCommand(d, admin, {
    action: "create",
    collection: "quotes",
    payload: { company: slot, clientId: "c4", title: x.jobs[1], date: day(-2), valid: day(28), lines: lines.slice(0, 2) },
  });
  const invoices = [
    { client: "c3", project: prefix + "-3", date: -28, due: 2, paid: true, lines: lines.slice(1, 3) },
    { client: "c2", project: prefix + "-4", date: -12, due: 18, lines: lines.slice(0, 1) },
    { client: "c1", project: prefix + "-1", date: -60, due: -30, lines: lines.slice(2, 4) },
    { client: "c2", project: prefix + "-4", date: -1, due: 29, draft: true, lines: lines.slice(3) },
  ];
  for (const [i, v] of invoices.entries()) {
    const inv = D.applyCommand(d, admin, {
      action: "create",
      collection: "invoices",
      payload: { company: slot, clientId: v.client, project: v.project, title: x.jobs[[2, 3, 0, 3][i]], date: day(v.date), due: day(v.due), lines: v.lines },
    }).result;
    if (!v.draft) D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: inv.id } });
    if (v.paid) D.applyCommand(d, admin, { action: "create", collection: "payments", payload: { invoice: inv.id, amount: inv.amount, date: day(-6), method: "Virement" } });
  }
  d.suppliers = [{ id: "s1", name: "Fournisseur Exemple SA", contact: "M. Favre", email: "vente@example.com", phone: "+41 21 000 77 88", company: slot }];
  d.expenses = [{ id: "ex1", supplier: "s1", reference: "F-1001", project: prefix + "-1", amount: 640, date: day(-12), company: slot, vatRate: 8.1 }];
  d.inventory = x.stock.map(([sku, name, stock, min, unit, buy, sell], i) => ({ id: "inv" + (i + 1), sku, name, stock, min, unit, buy, sell, company: slot }));
  d.vehicles = [{ id: "v1", plate: "VD 000 001", employeeId: "e1", brand: "Ford", model: "Transit", km: 85000, service: day(20), company: slot }];
  d.tools = [{ id: "tool1", name: "Perforateur", serial: "EX-001", employeeId: "e1", status: "En service", company: slot }];
  d.maintenance = [{ id: "m1", title: "Contrôle annuel — Régie du Lac", clientId: "c2", frequency: "Annuelle", next: day(30), amount: 450, company: slot }];
  d.planning = [
    { id: "pl1", employeeId: "e1", project: prefix + "-1", date: day(0), start: "07:30", end: "16:30", location: "Pully", company: slot },
    { id: "pl2", employeeId: "e3", project: prefix + "-1", date: day(0), start: "07:30", end: "12:00", location: "Pully", company: slot },
    { id: "pl3", employeeId: "e2", project: prefix + "-4", date: day(0), start: "08:00", end: "17:00", location: "Lausanne", company: slot },
    { id: "pl4", employeeId: "e1", project: prefix + "-2", date: day(1), start: "08:00", end: "17:00", company: slot },
    { id: "pl5", employeeId: "e2", project: prefix + "-4", date: day(1), start: "08:00", end: "12:00", company: slot },
  ];
  D.applyCommand(d, admin, { action: "time.add", payload: { employeeId: "e1", project: prefix + "-1", date: day(-1), start: "07:30", end: "16:30", break: 45 } });
  D.applyCommand(d, admin, { action: "time.add", payload: { employeeId: "e3", project: prefix + "-1", date: day(-1), start: "07:30", end: "12:00", break: 0, allowances: [{ type: "meal", rate: 18 }] } });
  D.applyCommand(d, admin, { action: "time.add", payload: { employeeId: "e2", project: prefix + "-4", date: day(-2), start: "08:00", end: "17:00", break: 60 } });
  d.absences = [
    { id: "a1", employeeId: "e1", type: "Vacances", from: day(10), to: day(14), days: 5, status: "En attente" },
    { id: "a2", employeeId: "e3", type: "Maladie", from: day(-8), to: day(-7), days: 2, status: "Approuvée" },
  ];
  return d;
}

// Writes the state of a trial (new, or emptied with « Tout effacer ») and its mirror rows.
async function writeState(db, data, by = "essai") {
  await db.query(
    `INSERT INTO app_state(id,data,revision,updated_at,updated_by) VALUES(1,$1,1,NOW(),$2)
     ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,revision=app_state.revision+1,updated_at=NOW(),updated_by=EXCLUDED.updated_by`,
    [JSON.stringify(data), by],
  );
  await syncEntityMirror(db, data, MIRRORED_COLLECTIONS);
}

module.exports = { TRADES, trialState, writeState, companiesFor };
