"use strict";
const { randomUUID } = require("node:crypto");
const Finance = require("./finance");
const Contacts = require("./contacts");
class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    // Written for the person using the application: shown even for 5xx (e.g. "service unavailable").
    this.expose = true;
  }
}
const fail = (message, status = 400) => {
  throw new AppError(message, status);
};
const ROLES = [
  "admin",
  "direction",
  "hr",
  "manager",
  "accounting",
  "employee",
  "client",
];
const COLLECTIONS = [
  "companies",
  "employees",
  "clients",
  "projects",
  "time",
  "absences",
  "planning",
  "quotes",
  "invoices",
  "payments",
  "expenses",
  "inventory",
  "suppliers",
  "vehicles",
  "tools",
  "maintenance",
  "documents",
  "messages",
  "messageThreads",
  "clocks",
];
const STAFF = ["admin", "direction"],
  HR = [...STAFF, "hr"],
  OPS = [...STAFF, "manager"],
  FIN = [...STAFF, "accounting"];
const access = {
  companies: STAFF,
  employees: HR,
  clients: [...OPS, "accounting"],
  projects: OPS,
  planning: OPS,
  quotes: FIN,
  invoices: FIN,
  payments: FIN,
  expenses: [...OPS, "accounting"],
  inventory: OPS,
  suppliers: OPS,
  vehicles: OPS,
  tools: OPS,
  maintenance: OPS,
};
const same = (a, b) => a != null && b != null && String(a) === String(b);
const employeeCompanies = (e) =>
  [
    ...new Set([e.company, ...(Array.isArray(e.companies) ? e.companies : [])]),
  ].filter((c) => c && c !== "group");
const inCompany = (u, c) =>
  u.role === "employee" || (u.employee_id && u.company !== "group")
    ? (u.companies || [u.company]).includes(c) && c !== "group"
    : u.company === "group" || u.company === c;
function effectiveUser(data, u) {
  if (u.role === "client" || (!u.employee_id && u.role !== "employee"))
    return u;
  const e = data.employees?.find((e) => same(e.id, u.employee_id));
  if (!e || e.deletedAt) fail("Compte salarié désactivé.", 401);
  if (u.company === "group" && u.role !== "employee") return u;
  return { ...u, company: e.company, companies: employeeCompanies(e) };
}
const employeeInCompany = (e, c) =>
  !e.deletedAt && employeeCompanies(e).includes(c);
const privileged = (u, roles) => {
  const base = roles.includes(u.role);
  if (u.role === "admin") return base;
  const denials = Array.isArray(u.permission_denials) ? u.permission_denials : [];
  if (base && denials.includes(u.role)) return false;
  const grants = Array.isArray(u.permission_grants) ? u.permission_grants : [];
  return base || grants.some((role) => roles.includes(role) && !denials.includes(role));
};
function employeeProfile(p) {
  const out = {};
  for (const key of [
    "street",
    "zip",
    "city",
    "country",
    "nationality",
    "residencePermit",
    "emergencyName",
    "emergencyPhone",
    "contractType",
    "notes",
  ])
    out[key] = text(p[key], key, key === "notes" ? 2000 : 200, true);
  out.residencePermitExpiry = p.residencePermitExpiry
    ? iso(p.residencePermitExpiry)
    : "";
  out.birthDate = p.birthDate ? iso(p.birthDate) : "";
  out.endDate = p.endDate ? iso(p.endDate) : "";
  if (out.endDate && p.entry && out.endDate < p.entry)
    fail("La fin du contrat précède la date d’entrée.");
  out.photo = p.photo || "";
  if (out.photo) {
    if (
      typeof out.photo !== "string" ||
      out.photo.length > 350000 ||
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
        out.photo,
      )
    )
      fail("Photo invalide ou trop volumineuse.");
    const bytes = Buffer.from(out.photo.split(",")[1], "base64");
    const valid = out.photo.startsWith("data:image/jpeg;")
      ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : out.photo.startsWith("data:image/png;")
        ? bytes
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString("ascii", 0, 4) === "RIFF" &&
          bytes.toString("ascii", 8, 12) === "WEBP";
    if (!valid) fail("Format de photo invalide.");
  }
  return out;
}
function emptyState() {
  return Object.fromEntries(
    COLLECTIONS.map((k) => [
      k,
      k === "companies"
        ? [
            { id: "group", code: "SG", name: "Sousa Group", type: "Groupe" },
            ...["electricite", "home", "tech", "moving", "solar", "events"].map(
              (id, i) => ({
                id,
                code: ["SE", "SHS", "ST", "SM", "SS", "SEV"][i],
                name: [
                  "Sousa Électricité",
                  "Sousa Home Service",
                  "Sousa Tech",
                  "Sousa Moving",
                  "Sousa Solar",
                  "Sousa Events",
                ][i],
                type: [
                  "Électricité",
                  "Services",
                  "Informatique",
                  "Déménagement",
                  "Solaire",
                  "Événementiel",
                ][i],
              }),
            ),
          ]
        : [],
    ]),
  );
}
function normalize(data) {
  const d = { ...emptyState(), ...(data || {}) };
  for (const k of COLLECTIONS) if (!Array.isArray(d[k])) d[k] = [];
  return d;
}
function text(v, name, max = 200, optional = false) {
  if (optional && (v == null || v === "")) return "";
  if (typeof v !== "string" || !v.trim() || v.trim().length > max)
    fail(`${name} invalide.`);
  return v.trim();
}
function num(v, name, min = 0, max = 1e9) {
  if (
    v === "" ||
    v == null ||
    !Number.isFinite(Number(v)) ||
    Number(v) < min ||
    Number(v) > max
  )
    fail(`${name} invalide.`);
  return Number(v);
}
function cents(v) {
  const n = num(v, "Montant", 0.01, 1e8);
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6)
    fail("Deux décimales maximum.");
  return Math.round(n * 100);
}
const fromCents = (n) => Math.round(n) / 100;
function iso(v) {
  const s = text(v, "Date", 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    Number.isNaN(new Date(s + "T12:00:00Z").getTime()) ||
    new Date(s + "T12:00:00Z").toISOString().slice(0, 10) !== s
  )
    fail("Date invalide.");
  return s;
}
function time(v) {
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
    fail("Heure invalide.");
  return v;
}
function swissInstant(day, clock) {
  const target = Date.parse(`${day}T${clock}:00Z`);
  let instant = target;
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Zurich",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(instant)).map((p) => [p.type, p.value]),
    );
    const local = Date.parse(
      `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`,
    );
    if (local === target) return new Date(instant).toISOString();
    instant += target - local;
  }
  fail("Horaire inexistant lors du changement d’heure. Vérifiez la saisie.");
}
function ref(d, k, id) {
  const r = d[k].find((x) => same(x.id, id));
  if (!r) fail(`${k} : élément introuvable.`, 404);
  return r;
}
function company(d, u, id) {
  const c = ref(d, "companies", id);
  if (c.id === "group" || !inCompany(u, c.id))
    fail("Entreprise non autorisée.", 403);
  return c.id;
}
// Régies (property managers): a client file of type « Régie ». Other clients may be « managed » by
// a régie (regieId): the régie's accounts then see their jobs, quotes and invoices too.
const isRegie = (c) => /^r[ée]gie/i.test(String(c?.type || "").trim());
const scopes = new WeakMap();
// The client files a client account may see: its own, and those its régie manages.
function clientScope(d, u) {
  if (u?.role !== "client" || u.client_id == null) return new Set();
  const list = d.clients || [];
  let byClient = scopes.get(list);
  if (!byClient) scopes.set(list, (byClient = new Map()));
  const key = String(u.client_id);
  if (!byClient.has(key)) {
    const ids = new Set([key]);
    const own = list.find((c) => same(c.id, key));
    if (own && !own.deletedAt && isRegie(own)) for (const c of list) if (!c.deletedAt && same(c.regieId, own.id)) ids.add(String(c.id));
    byClient.set(key, ids);
  }
  return byClient.get(key);
}
// The régie a client is managed by (« » to none): an existing régie of the same company.
function regieFor(d, value, clientCompany, selfId) {
  const id = String(value ?? "").trim();
  if (!id) return "";
  const r = d.clients.find((c) => same(c.id, id) && !c.deletedAt);
  if (!r || !isRegie(r)) fail("Régie introuvable.");
  if (selfId != null && same(r.id, selfId)) fail("Une régie ne peut pas se gérer elle-même.");
  if (r.company && clientCompany && r.company !== clientCompany) fail("Cette régie appartient à une autre entreprise.");
  return String(r.id);
}
function canProject(d, u, p) {
  return (
    !!p &&
    !p.deletedAt &&
    inCompany(u, p.company) &&
    (privileged(u, [...OPS, "accounting"]) ||
      (u.role === "employee" &&
        (p.team || []).some((id) => same(id, u.employee_id))) ||
      (u.role === "client" && clientScope(d, u).has(String(p.clientId))))
  );
}
function canEmployee(u, e) {
  return (
    !!e &&
    employeeCompanies(e).some((c) => inCompany(u, c)) &&
    (privileged(u, [...HR, "manager"]) || same(e.id, u.employee_id))
  );
}
function recordCompany(d, k, r) {
  if (r.company) return r.company;
  if (r.project) return d.projects.find((p) => same(p.id, r.project))?.company;
  return null;
}
function canFinance(d, u, r) {
  if (r.deletedAt) return false;
  const c = recordCompany(d, "invoices", r);
  return (
    (privileged(u, FIN) && (c ? inCompany(u, c) : u.company === "group")) ||
    (u.role === "client" &&
      r.status !== "Brouillon" &&
      clientScope(d, u).has(String(r.clientId)) &&
      (c ? inCompany(u, c) : u.company === "group"))
  );
}
function canDocument(d, u, r) {
  u = effectiveUser(d, u);
  if (!r || r.deletedAt) return false;
  if (r.category === "identity") {
    const e = d.employees.find((e) => same(e.id, r.employeeId));
    return (
      !!e &&
      !e.deletedAt &&
      (same(e.id, u.employee_id) ||
        (privileged(u, HR) &&
          employeeCompanies(e).some((c) => inCompany(u, c))))
    );
  }
  // The signed repair report (« bon de dépannage ») goes to whoever ordered the repair.
  if (u.role === "client" && r.visibility !== "client" && !(r.category === "repair-report" && r.project)) return false;
  // Photos of an item of material, a tool or a vehicle: whoever may see the item.
  if (r.assetKind)
    return ["inventory", "tools", "vehicles"].includes(r.assetKind) && canAsset(u, r.assetKind, d[r.assetKind]?.find((x) => same(x.id, r.assetId)));
  if (r.project)
    return canProject(
      d,
      u,
      d.projects.find((p) => same(p.id, r.project)) || {},
    );
  if (r.employeeId)
    return (
      same(r.employeeId, u.employee_id) ||
      (privileged(u, HR) && inCompany(u, r.company))
    );
  if (r.clientId)
    return (
      (u.role === "client" && clientScope(d, u).has(String(r.clientId))) ||
      (privileged(u, [...OPS, "accounting"]) && inCompany(u, r.company))
    );
  return (
    privileged(u, [...STAFF, "manager", "accounting", "hr"]) &&
    inCompany(u, r.company)
  );
}
// Prices of the stock: as the auth layer decided (permission), else by role.
const stockPricesVisible = (u) => (typeof u?.stock_prices === "boolean" ? u.stock_prices : ["admin", "direction", "manager"].includes(u?.role));
// Who may see an item of material, a tool or a vehicle (and so its photos).
function canAsset(u, kind, r) {
  if (!r || r.deletedAt) return false;
  return (
    (privileged(u, [...OPS, "accounting"]) ||
      (u.role === "hr" && ["tools", "vehicles"].includes(kind)) ||
      (u.role === "employee" && (kind === "inventory" || (["tools", "vehicles"].includes(kind) && same(r.employeeId, u.employee_id))))) &&
    (r.company ? inCompany(u, r.company) : u.company === "group")
  );
}
function viewState(data, u) {
  u = effectiveUser(data, u);
  const d = normalize(data),
    v = emptyState();
  v.companies = d.companies.filter((c) => inCompany(u, c.id));
  v.employees = d.employees
    .filter((e) => canEmployee(u, e))
    .map((e) =>
      privileged(u, HR) || same(e.id, u.employee_id)
        ? e
        : Object.fromEntries(
            Object.entries(e).filter(
              ([k]) =>
                ![
                  "salary",
                  "salaryPeriod",
                  "vacation",
                  "email",
                  "phone",
                  "street",
                  "zip",
                  "city",
                  "country",
                  "birthDate",
                  "nationality",
                  "residencePermit",
                  "residencePermitExpiry",
                  "emergencyName",
                  "emergencyPhone",
                  "notes",
                  "contractType",
                  "endDate",
                ].includes(k),
            ),
          ),
    );
  // The prices of a repair's material only for those who may see stock prices.
  const priced = stockPricesVisible(u);
  v.projects = d.projects
    .filter(
      (p) =>
        canProject(d, u, p) ||
        (u.role === "hr" && !p.deletedAt && inCompany(u, p.company)),
    )
    .map((p) =>
      priced || !p.repair?.items?.length
        ? p
        : { ...p, repair: { ...p.repair, items: p.repair.items.map(({ cost, sell, ...it }) => it) } },
    )
    .map((p) =>
      u.role === "client" || u.role === "employee" || u.role === "hr"
        ? Object.fromEntries(
            Object.entries(p).filter(([k]) => !["cost", "budget"].includes(k)),
          )
        : p,
    );
  const ps = new Set(v.projects.map((p) => String(p.id)));
  v.clients = d.clients
    .filter((c) =>
      !c.deletedAt &&
      (u.role === "client"
        ? clientScope(d, u).has(String(c.id))
        : (privileged(u, [...OPS, "accounting"]) &&
            (c.company ? inCompany(u, c.company) : u.company === "group")) ||
          v.projects.some((p) => same(p.clientId, c.id))),
    )
    .map((c) => (u.role === "employee" ? { id: c.id, name: c.name } : c));
  for (const k of ["time", "planning", "absences"])
    v[k] = d[k].filter((r) =>
      u.role === "employee"
        ? same(r.employeeId, u.employee_id) &&
          inCompany(
            u,
            recordCompany(d, k, r) ||
              d.employees.find((e) => same(e.id, r.employeeId))?.company,
          )
        : privileged(
            u,
            k === "time"
              ? [...HR, "manager", "accounting"]
              : [...HR, "manager"],
          ) &&
          (k === "absences"
            ? employeeCompanies(
                d.employees.find((e) => same(e.id, r.employeeId)) || {},
              ).some((c) => inCompany(u, c))
            : inCompany(
                u,
                recordCompany(d, k, r) ||
                  d.employees.find((e) => same(e.id, r.employeeId))?.company,
              )),
    );
  for (const k of ["quotes", "invoices"])
    v[k] = d[k]
      .filter((r) => canFinance(d, u, r))
      .map((r) =>
        u.role === "client"
          ? Object.fromEntries(
              Object.entries(r)
                .filter(([key]) => !["completionSnapshot", "materialMarkup"].includes(key))
                // Purchase prices and markups are for the team only.
                .map(([key, value]) => [key, key === "lines" && Array.isArray(value) ? value.map(({ cost, markup, ...line }) => line) : value]),
            )
          : r,
      );
  v.payments = d.payments.filter(
    (r) => v.invoices.some((i) => same(i.id, r.invoice)) && privileged(u, FIN),
  );
  v.expenses = d.expenses.filter(
    (r) => privileged(u, [...OPS, "accounting"]) && inCompany(u, r.company),
  );
  for (const k of [
    "inventory",
    "vehicles",
    "tools",
    "suppliers",
    "maintenance",
  ])
    v[k] = d[k].filter(
      (r) =>
        !r.deletedAt &&
        (privileged(u, [...OPS, "accounting"]) ||
          (u.role === "hr" && ["tools", "vehicles"].includes(k)) ||
          (u.role === "employee" &&
            (k === "inventory" ||
              (["tools", "vehicles"].includes(k) &&
                same(r.employeeId, u.employee_id)))) ||
          (u.role === "client" &&
            k === "maintenance" &&
            clientScope(d, u).has(String(r.clientId)))) &&
        (r.company ? inCompany(u, r.company) : u.company === "group"),
    );
  // Purchase and selling prices of the stock stay with those allowed to see them.
  if (!stockPricesVisible(u)) v.inventory = v.inventory.map(({ buy, sell, ...rest }) => rest);
  v.documents = d.documents.filter((r) => canDocument(d, u, r));
  v.messageThreads = d.messageThreads.filter((t) => {
    if ((t.hiddenFor || []).some((id) => same(id, u.id))) return false;
    if ((t.participants || []).some((id) => same(id, u.id))) return true;
    if (t.projectId) {
      const project = d.projects.find((p) => same(p.id, t.projectId));
      return !!project && canProject(d, u, project);
    }
    return false;
  });
  const allowedThreads = new Set(v.messageThreads.map((t) => String(t.id)));
  v.messages = d.messages.filter(
    (r) =>
      ((r.threadId && allowedThreads.has(String(r.threadId))) ||
        (!r.threadId &&
          (same(r.senderId, u.id) || same(r.recipientId, u.id)))) &&
      !(r.hiddenFor || []).some((id) => same(id, u.id)),
  );
  v.clocks = d.clocks.filter((r) => same(r.userId, u.id));
  return v;
}
// The people who handle a client's file: whoever prepared their quotes, invoices or
// projects, and whoever already has a direct conversation with them.
function clientContactIds(data, client) {
  const ids = new Set();
  if (!data || !client) return ids;
  const scope = client.role === "client" ? clientScope(data, client) : new Set([String(client.client_id)]);
  for (const k of ["quotes", "invoices", "projects"])
    for (const r of data[k] || [])
      if (!r.deletedAt && r.createdBy != null && scope.has(String(r.clientId))) ids.add(String(r.createdBy));
  for (const m of data.messages || []) {
    if (m.threadId || m.system) continue;
    if (same(m.recipientId, client.id) && m.senderId != null) ids.add(String(m.senderId));
    if (same(m.senderId, client.id) && m.recipientId != null) ids.add(String(m.recipientId));
  }
  return ids;
}
function canContact(u, v, data) {
  if (data && (v.employee_id || v.role === "employee")) {
    const e = data.employees?.find((e) => same(e.id, v.employee_id));
    if (!e || e.deletedAt) return false;
    v = effectiveUser(data, v);
  }
  if (v.disabled) return false;
  // A client writes only to the people in charge of their file, not to the whole company.
  if (u.role === "client")
    return (
      v.role !== "client" &&
      clientContactIds(data, u).has(String(v.id)) &&
      (v.company === "group" || (v.companies || [v.company]).some((c) => inCompany(u, c)))
    );
  // An employee may write to a client whose file they handle.
  if (u.role === "employee" && v.role === "client")
    return clientContactIds(data, v).has(String(u.id)) && inCompany(u, v.company);
  return (
    !v.disabled &&
    ((!["client", "employee"].includes(u.role) &&
      (inCompany(u, v.company) ||
        (v.companies || []).some((c) => inCompany(u, c)))) ||
      (["client", "employee"].includes(u.role) &&
        privileged(v, [...STAFF, "manager"]) &&
        (v.company === "group" ||
          (v.companies || [v.company]).some((c) => inCompany(u, c)))))
  );
}
function weekdays(start, end) {
  let n = 0;
  for (
    let t = new Date(start + "T12:00:00Z");
    t <= new Date(end + "T12:00:00Z");
    t.setUTCDate(t.getUTCDate() + 1)
  )
    if (![0, 6].includes(t.getUTCDay())) n++;
  return n;
}
function identifier(d, k, prefix, now) {
  const year = new Date(now).getUTCFullYear();
  let n = 1;
  const stem = `${prefix}-${year}-`;
  for (const r of d[k])
    if (String(r.id).startsWith(stem))
      n = Math.max(n, Number(String(r.id).slice(stem.length)) + 1 || 1);
  return stem + String(n).padStart(4, "0");
}
function quoteProject(d, q, now) {
  if (q.status !== "Accepté" || q.deletedAt) fail("Devis accepté requis.");
  let project = q.project ? ref(d, "projects", q.project) : null;
  if (!project) {
    const c = ref(d, "clients", q.clientId);
    project = {
      id: identifier(d, "projects", ref(d, "companies", q.company).code, now),
      company: q.company,
      clientId: q.clientId,
      title: q.title,
      address:
        q.site ||
        Contacts.workAddress(c) ||
        [c.street, c.buildingNumber, c.zip, c.city].filter(Boolean).join(" "),
      description: q.scope || q.title,
      start: now.slice(0, 10),
      end: "",
      budget: q.amount,
      cost: 0,
      hours: 0,
      team: [],
      progress: 0,
      status: "Planifié",
      createdAt: now,
      ...(q.createdBy != null ? { createdBy: q.createdBy } : {}),
    };
    d.projects.push(project);
    q.project = project.id;
  }
  if (project.company !== q.company || !same(project.clientId, q.clientId))
    fail("Chantier incompatible.");
  project.quoteIds = [...new Set([...(project.quoteIds || []), q.id])];
  return project;
}
function finishProject(d, u, project, now) {
  if (!privileged(u, [...OPS, ...FIN]) || !inCompany(u, project.company))
    fail("Accès refusé.", 403);
  if (d.clocks.some((c) => same(c.project, project.id)))
    fail("Terminez les pointages actifs du chantier.");
  const quotes = d.quotes.filter(
    (q) => q.project === project.id && q.status === "Accepté" && !q.deletedAt,
  );
  let invoices = d.invoices.filter(
    (i) => i.project === project.id && !i.deletedAt,
  );
  const day = now.slice(0, 10),
    due = new Date(day + "T12:00:00Z");
  due.setUTCDate(
    due.getUTCDate() +
      Number(ref(d, "companies", project.company).billing?.paymentDays ?? 30),
  );
  for (const q of quotes.length ? quotes : invoices.length ? [] : [null]) {
    let inv = q
      ? d.invoices.find(
          (i) => !i.deletedAt && (i.quoteId === q.id || i.id === q.invoiceId),
        )
      : null;
    if (inv) {
      if (inv.project && inv.project !== project.id)
        fail("Une facture du devis est liée à un autre chantier.");
      if (inv.status === "Brouillon") inv.project = project.id;
      if (!invoices.some((i) => i.id === inv.id)) invoices.push(inv);
    }
    if (!inv) {
      // This operation explicitly permits a project manager to prepare a draft only.
      inv = applyCommand(
        d,
        { ...u, role: "accounting", company: project.company },
        {
          action: "create",
          collection: "invoices",
          payload: {
            ...(q || (project.kind === "repair" ? repairInvoiceDraft(project, d) : {
              title: project.title,
              lines: [
                {
                  description: project.title,
                  quantity: 1,
                  unitPrice: 0,
                  vatRate: 0,
                },
              ],
              scope: project.description,
            })),
            company: project.company,
            clientId: project.clientId,
            project: project.id,
            date: day,
            due: due.toISOString().slice(0, 10),
          },
        },
        now,
        !q,
      ).result;
      if (q) {
        inv.quoteId = q.id;
        q.invoiceId = inv.id;
        inv.issuer = structuredClone(
          q.issuer || ref(d, "companies", q.company),
        );
        inv.customer = structuredClone(
          q.customer || ref(d, "clients", q.clientId),
        );
      } else inv.pricingRequired = true;
      invoices.push(inv);
    }
  }
  project.status = "Terminé";
  project.progress = 100;
  project.completedAt ||= now;
  project.invoiceIds = invoices.map((i) => i.id);
  for (const inv of invoices)
    if (inv.status === "Brouillon") {
      inv.completionSnapshot = {
        project: structuredClone(project),
        time: structuredClone(
          d.time.filter((t) => same(t.project, project.id)),
        ),
        expenses: structuredClone(
          d.expenses.filter((e) => same(e.project, project.id)),
        ),
        documents: d.documents
          .filter((doc) => same(doc.project, project.id))
          .map(({ id, name }) => ({ id, name })),
        capturedAt: now,
      };
      // A repair's invoice already describes the work (place, resident, work, material).
      if (project.kind !== "repair")
        inv.workSummary = [
          `Chantier ${project.id} — ${project.title}`,
          project.address || "",
          project.description || "",
          `Heures enregistrées : ${d.time
            .filter((t) => same(t.project, project.id))
            .reduce((n, t) => n + Number(t.hours || 0), 0)
            .toFixed(2)} h.`,
          `Terminé le ${day.split("-").reverse().join(".")}.`,
        ]
          .filter(Boolean)
          .join("\n");
    }
  return project;
}
// An expense's amounts. « vatMode »: "included" (the amount entered includes the VAT), "excluded"
// (the VAT is added to it) or "none". The stored « amount » is always what is paid, VAT included.
function expenseAmounts(p, current = {}) {
  const mode = p.vatMode === undefined ? current.vatMode : p.vatMode;
  const rateIn = p.vatRate === undefined ? current.vatRate : p.vatRate;
  const entered = cents(p.amount === undefined ? (mode === "excluded" ? current.amountHT : current.amount) : p.amount);
  if (mode === undefined || mode === null || mode === "") {
    // Older forms: the amount includes the VAT; the rate is optional.
    const out = { amount: fromCents(entered) };
    if (rateIn !== undefined && rateIn !== null && rateIn !== "") out.vatRate = num(rateIn, "TVA", 0, 30);
    return out;
  }
  if (!["included", "excluded", "none"].includes(mode)) fail("Choix de TVA invalide.");
  const rate = mode === "none" ? 0 : num(rateIn ?? 8.1, "TVA", 0, 30);
  const ttc = mode === "excluded" ? Math.round(entered * (1 + rate / 100)) : entered;
  const ht = mode === "excluded" ? entered : Math.round(entered / (1 + rate / 100));
  return { amount: fromCents(ttc), amountHT: fromCents(ht), vat: fromCents(ttc - ht), vatRate: rate, vatMode: mode };
}
// ---------------------------------------------------------------------------
// The company's IBAN and the QR-bill. An IBAN may be pasted with spaces (even invisible ones),
// dashes or dots, or with « IBAN » in front. A QR-IBAN (bank number 30000–31999) requires a QR
// reference of 27 digits on each invoice: it is made from the invoice number.
// ---------------------------------------------------------------------------
const QR = () => require("swissqrbill/utils");
function cleanIban(v) {
  return String(v ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/^\s*IBAN\s*:?\s*/, "")
    .replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff.\-_/]/g, "");
}
// What is wrong with an IBAN, in plain words ("" when it is fine).
// A company's details (address, phone, e-mail, website, VAT number, IBAN and invoicing
// defaults), merged into what it already has: a field left out is kept.
const COMPANY_FIELDS = { street: "Rue", buildingNumber: "Numéro", zip: "Code postal", city: "Ville", vatNumber: "Numéro TVA" };
function companyBilling(co, p) {
  const b = { ...(co.billing || {}) };
  for (const [key, label] of Object.entries(COMPANY_FIELDS))
    if (p[key] !== undefined) b[key] = text(p[key], label, 200, true);
  if (p.country !== undefined) b.country = text(p.country || "CH", "Pays", 2).toUpperCase();
  if (p.email !== undefined) {
    b.email = text(String(p.email ?? "").trim(), "E-mail", 200, true);
    if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) fail("L’e-mail de l’entreprise est invalide.");
  }
  if (p.phone !== undefined) {
    b.phone = text(String(p.phone ?? "").trim(), "Téléphone", 40, true);
    if (b.phone && !/^\+?[\d\s().\/-]{6,}$/.test(b.phone)) fail("Le numéro de téléphone de l’entreprise est invalide.");
  }
  if (p.website !== undefined) {
    let w = text(String(p.website ?? "").trim(), "Site internet", 200, true);
    if (w && !/^https?:\/\//i.test(w)) w = "https://" + w;
    if (w && !/^https?:\/\/[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/i.test(w)) fail("L’adresse du site internet est invalide.");
    b.website = w;
  }
  if (p.iban !== undefined) {
    b.iban = cleanIban(p.iban);
    const problem = ibanProblem(b.iban);
    if (problem) fail(problem);
  }
  if (p.paymentDays !== undefined && String(p.paymentDays).trim() !== "") b.paymentDays = num(p.paymentDays, "Délai", 0, 365);
  if (p.defaultMessage !== undefined) b.defaultMessage = text(p.defaultMessage, "Message", 5000, true);
  if (p.defaultTerms !== undefined) b.defaultTerms = text(p.defaultTerms, "Conditions", 5000, true);
  return b;
}
function ibanProblem(iban) {
  if (!iban) return "";
  if (!/^[A-Z]{2}/.test(iban)) return "Un IBAN commence par deux lettres : CH pour un compte suisse.";
  const country = iban.slice(0, 2);
  if (!["CH", "LI"].includes(country))
    return `Cet IBAN est celui d’un compte étranger (${country}…). La QR-facture suisse n’accepte que les IBAN suisses (CH) ou du Liechtenstein (LI) : indiquez l’IBAN de votre compte dans une banque suisse.`;
  if (iban.length !== 21)
    return `Un IBAN suisse compte 21 caractères (CH puis 19 chiffres ou lettres) ; celui-ci en compte ${iban.length}. Vérifiez qu’il ne manque ou ne dépasse aucun caractère.`;
  if (!/^(CH|LI)\d{2}[A-Z0-9]{17}$/.test(iban)) return "L’IBAN contient un caractère inattendu : seuls des chiffres et des lettres sont possibles.";
  if (!QR().isIBANValid(iban))
    return "Le chiffre de contrôle de l’IBAN ne correspond pas : un caractère a probablement été mal recopié (attention aux 0 et O, aux 1 et I).";
  return "";
}
const isQrIban = (iban) => !!iban && !ibanProblem(cleanIban(iban)) && QR().isQRIBAN(cleanIban(iban));
function qrReferenceFor(id) {
  const digits = String(id ?? "").replace(/\D/g, "").slice(-26).padStart(26, "0");
  return digits + QR().calculateQRReferenceChecksum(digits);
}
// The reference printed on an invoice's QR slip: the one entered, or for a QR-IBAN one made from
// the invoice number. A reference made automatically for a QR-IBAN is dropped if the IBAN is now
// a regular one.
function paymentReferenceFor(invoice, issuer) {
  const entered = String(invoice?.paymentReference || "").replace(/\s/g, "");
  const qrIban = isQrIban(issuer?.billing?.iban);
  if (entered && !(invoice.paymentReferenceAuto && !qrIban)) return entered;
  return qrIban ? qrReferenceFor(invoice.id) : "";
}
// The deposit a quote asks for before the work (its QR slip): an issued or accepted quote with a
// deposit percentage, not invoiced yet, less what was already received.
function quoteDepositDue(q) {
  if (!q || !(Number(q.depositPercent) > 0) || !["Émise", "Accepté"].includes(q.status) || q.invoiceId) return 0;
  return Finance.paymentSummary({ amount: Number(q.amount) || 0, depositPercent: q.depositPercent, paid: Number(q.depositPaid) || 0 }).depositRemaining;
}
// A quote's QR reference (QR-IBAN only): from its number, after a 9 so it never equals an invoice's.
function quoteReferenceFor(q, issuer) {
  return isQrIban(issuer?.billing?.iban) ? qrReferenceFor("9" + String(q?.id ?? "").replace(/\D/g, "")) : "";
}
// The issuer of a document as its PDF shows it: the details kept when it was issued, completed by
// today's settings where they were missing (an IBAN entered or corrected after the issue).
function issuerFor(state, doc) {
  const current = (state?.companies || []).find((c) => same(c.id, doc?.company));
  const snap = doc?.issuer;
  if (!snap) return current || ref(state, "companies", doc.company);
  const now = current?.billing || {};
  const billing = { ...(snap.billing || {}) };
  const bad = (v) => !v || !!ibanProblem(cleanIban(v));
  if (bad(billing.iban) && !bad(now.iban)) billing.iban = cleanIban(now.iban);
  for (const k of ["street", "buildingNumber", "zip", "city", "country"]) if (!billing[k] && now[k]) billing[k] = now[k];
  return { ...snap, billing };
}

// The client of a document as its PDF shows it: the details kept when it was issued, completed
// by the client's card where they were missing (an address entered after the issue).
function customerFor(state, doc) {
  const current = (state?.clients || []).find((c) => same(c.id, doc?.clientId));
  const snap = doc?.customer;
  if (!snap) return current || ref(state, "clients", doc.clientId);
  const out = { ...snap };
  for (const k of ["street", "buildingNumber", "zip", "city", "country"]) if (!out[k] && current?.[k]) out[k] = current[k];
  return out;
}

// ---------------------------------------------------------------------------
// Repairs (« dépannages »): a small job at a tenant's, often for a régie that is not a client
// yet. The régie is then recorded as a prospect client; the job is a chantier with
// « kind: repair » and a work report the resident signs on site.
// ---------------------------------------------------------------------------
const PHONE_CHARS = /[^\d\s+().\/-]/;
function optionalPhone(v, name) {
  const s = text(v, name, 40, true);
  if (s && (s.replace(/\D/g, "").length < 3 || PHONE_CHARS.test(s))) fail(`${name} invalide.`);
  return s;
}
function optionalTime(v, name) {
  if (v == null || String(v).trim() === "") return "";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) fail(`${name} invalide (HH:MM).`);
  return String(v);
}
// A payment made by carrying the deposit received on a quote to its invoice (invoice.issue);
// older ones are recognised by their wording.
const isCarriedDeposit = (pay) => pay?.kind !== "credit" && (!!pay?.fromQuoteDeposit || /acompte reçu sur le devis/i.test(String(pay?.method || "")));
function zurichDay(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date(now));
}
// What the person on site fills in (all optional until the signature).
function repairReport(p, current = {}) {
  const pick = (key, fn) => (p[key] === undefined ? current[key] ?? "" : fn(p[key]));
  const out = {
    requesterContact: pick("requesterContact", (v) => text(v, "Personne de contact", 200, true)),
    requesterReference: pick("requesterReference", (v) => text(v, "Référence de la régie", 120, true)),
    unit: pick("unit", (v) => text(v, "Appartement / étage", 120, true)),
    residentName: pick("residentName", (v) => text(v, "Nom du résident", 200, true)),
    residentPhone: pick("residentPhone", (v) => optionalPhone(v, "Téléphone du résident")),
    problem: pick("problem", (v) => text(v, "Problème signalé", 3000, true)),
    date: pick("date", (v) => (String(v || "").trim() ? iso(v) : "")),
    arrival: pick("arrival", (v) => optionalTime(v, "Heure d’arrivée")),
    departure: pick("departure", (v) => optionalTime(v, "Heure de départ")),
    work: pick("work", (v) => text(v, "Travail effectué", 5000, true)),
    materials: pick("materials", (v) => text(v, "Matériel utilisé", 3000, true)),
    remarks: pick("remarks", (v) => text(v, "Remarques", 3000, true)),
  };
  if (out.arrival && out.departure && out.departure <= out.arrival) fail("L’heure de départ doit suivre l’heure d’arrivée.");
  return out;
}
const REPAIR_SIGNATURE = ["signedAt", "signedBy", "documentId"];
// The safety report (« rapport de sécurité », OIBT) after an electrical job: a repair or a small
// intervention does not need one unless asked; another job does unless said otherwise.
const SECURITY_REPORT = ["needed", "not-needed"];
const securityReportNeeded = (p) => (SECURITY_REPORT.includes(p?.securityReport) ? p.securityReport === "needed" : p?.kind !== "repair");
// The draft invoice of a finished repair: the lines to price (the work, the hours on site) and
// what was done, the place and the régie's reference printed on it.
function repairInvoiceDraft(project, d = null) {
  const r = project.repair || {};
  // VAT when the company has a VAT number, else none (the lines can be changed in the draft).
  const vatRate = d && (d.companies || []).find((c) => same(c.id, project.company))?.billing?.vatNumber ? 8.1 : 0;
  // The price used last time for the same kind of line (the company's latest invoices and quotes).
  const lastPrice = (prefix) => {
    const docs = [...(d?.invoices || []), ...(d?.quotes || [])]
      .filter((x) => !x.deletedAt && x.company === project.company)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    for (const doc of docs) for (const l of doc.lines || []) if (String(l.description || "").startsWith(prefix) && Number(l.unitPrice) > 0) return Number(l.unitPrice);
    return 0;
  };
  const day = r.date ? r.date.split("-").reverse().join(".") : "";
  const minutes = r.arrival && r.departure ? Number(r.departure.slice(0, 2)) * 60 + Number(r.departure.slice(3)) - (Number(r.arrival.slice(0, 2)) * 60 + Number(r.arrival.slice(3))) : 0;
  const lines = [{ description: `Dépannage${day ? " du " + day : ""}${r.work ? " — " + r.work.split("\n")[0].slice(0, 160) : ""}`, quantity: 1, unitPrice: lastPrice("Dépannage"), vatRate }];
  if (minutes > 0) lines.push({ description: `Main-d’œuvre sur place (${r.arrival}–${r.departure})`, quantity: Math.round((minutes / 60) * 100) / 100, unit: "h", unitPrice: lastPrice("Main-d’œuvre"), vatRate });
  // The material used: from the stock at its sale price, bought at its purchase price (the
  // markup can then be applied in the draft); the purchase price is kept for the team.
  for (const it of r.items || []) {
    const cost = Math.round(Number(it.cost || 0) * 100) / 100;
    const price = it.source === "stock" && Number(it.sell) > 0 ? Number(it.sell) : cost;
    lines.push({
      description: String(it.name || "Matériel").slice(0, 500),
      quantity: Number(it.quantity) || 1,
      unit: String(it.unit || "pce").slice(0, 30),
      unitPrice: Math.round(price * 100) / 100,
      vatRate,
      ...(cost > 0 ? { cost, ...(price >= cost && price / cost - 1 <= 10 ? { markup: Math.round((price / cost - 1) * 1000) / 10 } : {}) } : {}),
    });
  }
  return {
    title: project.title,
    lines,
    site: [project.address, r.unit, r.residentName ? "Résident : " + r.residentName : ""].filter(Boolean).join(", ").slice(0, 300),
    scope: [r.requesterReference ? "Votre référence : " + r.requesterReference : "", r.problem ? "Problème signalé : " + r.problem : "", r.work ? "Travail effectué : " + r.work : "", r.materials ? "Matériel utilisé : " + r.materials : ""].filter(Boolean).join("\n\n").slice(0, 5000),
  };
}
function createRepair(d, u, p, now) {
  if (!privileged(u, OPS)) fail("Seuls l’administration, la direction et les responsables ouvrent un dépannage.", 403);
  const c = company(d, u, p.company);
  let client;
  if (p.clientId) {
    client = ref(d, "clients", p.clientId);
    if (client.deletedAt) fail("Client supprimé.");
    if (client.company && client.company !== c) fail("Le client appartient à une autre entreprise.");
  } else {
    // Who sends us: a régie (or an owner) that is not a client yet.
    const q = p.requester || {};
    let contacts;
    try {
      contacts = Contacts.normalize({ email: q.email || "", phone: q.phone || "" }, null, { requireEmail: false });
    } catch (e) {
      fail(e.message);
    }
    client = {
      id: randomUUID(),
      createdAt: now,
      name: text(q.name, "Nom de la régie"),
      company: c,
      ...contacts,
      street: text(q.street, "Rue", 200, true),
      buildingNumber: "",
      zip: text(q.zip, "Code postal", 20, true),
      city: text(q.city, "Localité", 100, true),
      country: "CH",
      type: text(q.type || "Régie", "Type", 80, true),
      notes: `Créée depuis un dépannage le ${zurichDay(now).split("-").reverse().join(".")} — pas encore cliente.`,
      sites: [],
      status: "Prospect",
    };
    d.clients.push(client);
  }
  const team = Array.isArray(p.team) ? p.team.map(String) : u.employee_id ? [String(u.employee_id)] : [];
  for (const id of team) if (!employeeInCompany(ref(d, "employees", id), c)) fail("Technicien d’une autre entreprise.");
  const address = text(p.address, "Adresse du dépannage", 300);
  const report = repairReport({ ...p, date: p.date || zurichDay(now) });
  const day = report.date;
  const project = {
    id: identifier(d, "projects", ref(d, "companies", c).code, now),
    createdAt: now,
    createdBy: u.id,
    company: c,
    clientId: client.id,
    kind: "repair",
    title: `Dépannage — ${address}`.slice(0, 200),
    address,
    start: day,
    end: day,
    budget: 0,
    cost: 0,
    hours: 0,
    progress: 0,
    team,
    status: "En cours",
    description: report.problem,
    plannedHours: 0,
    plannedMaterial: 0,
    repair: { ...report, signedAt: "", signerName: "", signedBy: null, documentId: "" },
  };
  d.projects.push(project);
  return { project, client };
}
function updateRepair(d, u, p, now) {
  const r = ref(d, "projects", p.id);
  if (u.role === "client" || !canProject(d, u, r) || !(privileged(u, OPS) || u.role === "employee")) fail("Accès refusé.", 403);
  if (r.kind !== "repair") fail("Ce chantier n’est pas un dépannage.");
  const before = r.repair || {};
  const report = repairReport(p, before);
  const changed = Object.keys(report).some((k) => String(report[k] ?? "") !== String(before[k] ?? ""));
  r.repair = { ...before, ...report };
  // A signed report that changes must be signed again (the signed PDF stays in the documents).
  if (changed && before.signedAt) {
    r.repair.previousDocumentId = before.documentId || "";
    for (const k of REPAIR_SIGNATURE) r.repair[k] = k === "signedBy" ? null : "";
  }
  if (p.problem !== undefined) r.description = report.problem;
  r.updatedAt = now;
  return r;
}

// The expenses of a day of work: a meal allowance (« panier repas »), kilometres driven with one's
// own car, other expenses (parking, tickets…). The amounts come from the company's rates when it
// has set them.
const ALLOWANCES = { meal: "Panier repas", km: "Déplacement", other: "Autre frais" };
function allowanceRates(d, company) {
  const r = d.companies.find((c) => c.id === company)?.allowanceRates || {};
  return { meal: Number(r.meal) || 0, km: r.km == null || r.km === "" ? 0.7 : Number(r.km) || 0 };
}
const money2 = (n) => Math.round(n * 100) / 100;
function cleanAllowances(d, list, company) {
  if (list == null || list === "") return [];
  if (!Array.isArray(list) || list.length > 10) fail("Frais invalides.");
  const rates = allowanceRates(d, company);
  return list.map((a) => {
    const type = String(a?.type || "");
    if (!ALLOWANCES[type]) fail("Type de frais invalide.");
    if (type === "meal") {
      const qty = num(a.qty ?? 1, "Nombre de paniers repas", 1, 3);
      if (!Number.isInteger(qty)) fail("Nombre de paniers repas invalide.");
      const rate = rates.meal > 0 ? rates.meal : num(a.rate, "Montant du panier repas", 0.05, 200);
      return { type, label: ALLOWANCES.meal, qty, rate, amount: money2(qty * rate) };
    }
    if (type === "km") {
      const qty = num(a.qty, "Kilomètres", 0.1, 3000);
      return { type, label: ALLOWANCES.km, qty: money2(qty), rate: rates.km, amount: money2(qty * rates.km), note: text(a.note, "Trajet", 200, true) };
    }
    const amount = num(a.amount, "Montant des frais", 0.05, 5000);
    return { type, label: ALLOWANCES.other, qty: 1, rate: money2(amount), amount: money2(amount), note: text(a.note, "Motif des frais", 200) };
  });
}
// The planned slot these hours come from (« Reprendre le planning »): the employee's own, taken once.
function planningSlot(d, p, e) {
  if (!p.planningId) return null;
  const plan = ref(d, "planning", p.planningId);
  if (!same(plan.employeeId, e.id)) fail("Ce créneau du planning est celui d’un autre salarié.");
  if (d.time.some((t) => same(t.planningId, plan.id))) fail("Les heures de ce créneau du planning ont déjà été reprises.");
  return plan;
}
// One period of work (hours) of an employee on a job: checked, then added « À valider ».
function addTime(d, u, p, now) {
  if (!privileged(u, [...HR, "manager", "employee"]))
    fail("Saisie non autorisée.", 403);
  if (
    u.role === "employee" &&
    p.employeeId &&
    !same(p.employeeId, u.employee_id)
  )
    fail("Vous pouvez saisir uniquement vos heures.", 403);
  const e = ref(
    d,
    "employees",
    u.role === "employee" ? u.employee_id : p.employeeId,
  );
  const proj = ref(d, "projects", p.project);
  if (
    !employeeInCompany(e, proj.company) ||
    !inCompany(u, proj.company) ||
    (u.role === "employee" && !canProject(d, u, proj))
  )
    fail("Affectation non autorisée.", 403);
  const day = iso(p.date),
    start = time(p.start),
    end = time(p.end);
  if (end <= start)
    fail(
      "La fin doit suivre le début. Pour une nuit, saisissez une ligne par jour.",
    );
  const startedAt = swissInstant(day, start),
    endedAt = swissInstant(day, end);
  const pause = num(p.break ?? 0, "Pause", 0, 1440);
  if (!Number.isInteger(pause))
    fail("La pause doit être en minutes entières.");
  const seconds =
    (Date.parse(endedAt) - Date.parse(startedAt)) / 1000 - pause * 60;
  if (seconds <= 0)
    fail("La pause doit être inférieure à la durée travaillée.");
  if (Date.parse(endedAt) > Date.parse(now))
    fail(
      "Les heures travaillées ne peuvent pas être dans le futur. Utilisez le planning.",
    );
  if (d.clocks.some((c) => same(c.employeeId, e.id)))
    fail("Terminez le pointage actif avant d’ajouter des heures.");
  if (
    d.time.some(
      (t) =>
        same(t.employeeId, e.id) &&
        (t.startedAt && t.endedAt
          ? Date.parse(t.startedAt) < Date.parse(endedAt) &&
            Date.parse(t.endedAt) > Date.parse(startedAt)
          : t.date === day && t.start < end && t.end > start),
    )
  )
    fail(
      "Des heures existent déjà sur ce créneau, y compris dans une autre entreprise.",
    );
  const plan = planningSlot(d, p, e);
  const allowances = cleanAllowances(d, p.allowances, proj.company);
  const result = {
    id: randomUUID(),
    employeeId: e.id,
    company: proj.company,
    project: proj.id,
    date: day,
    startedAt,
    endedAt,
    break: pause,
    seconds,
    hours: Math.round(seconds / 3.6) / 1000,
    status: "À valider",
    source: plan ? "planning" : "manual",
    ...(plan ? { planningId: String(plan.id) } : {}),
    ...(allowances.length ? { allowances } : {}),
    note: text(p.note, "Commentaire", 1000, true),
    createdAt: now,
    createdBy: u.id,
  };
  d.time.push(result);
  proj.hours = d.time
    .filter((t) => same(t.project, proj.id))
    .reduce((sum, t) => sum + Number(t.hours || 0), 0);
  return result;
}

function applyCommand(
  data,
  u,
  cmd,
  now = new Date().toISOString(),
  allowUnpriced = false,
) {
  u = effectiveUser(data, u);
  const d = normalize(data),
    p = cmd.payload || {},
    action = cmd.action;
  // Who sees which client files may change with this command.
  scopes.delete(d.clients);
  let result;
  if (action === "create") {
    const k = cmd.collection;
    if (!access[k] || !privileged(u, access[k]))
      fail("Création non autorisée.", 403);
    let r = { id: randomUUID(), createdAt: now };
    // Who prepared it: the client can write to that person.
    if (["quotes", "invoices", "projects"].includes(k)) r.createdBy = u.id;
    if (k === "companies") {
      if (u.company !== "group") fail("Accès groupe requis.", 403);
      const code = text(p.code, "Code", 8).toUpperCase();
      if (!/^[A-Z0-9]+$/.test(code) || d.companies.some((c) => c.code === code))
        fail("Code déjà utilisé ou invalide.");
      r = {
        ...r,
        code,
        name: text(p.name, "Nom"),
        type: text(p.type, "Secteur"),
      };
    } else if (k === "employees") {
      const salaryPeriod =
        p.salaryPeriod === undefined ? "monthly" : p.salaryPeriod;
      if (!["monthly", "hourly"].includes(salaryPeriod))
        fail("Type de salaire invalide.");
      if (p.salary == null || String(p.salary).trim() === "")
        fail("Renseignez le salaire.");
      r = {
        ...r,
        name: text(p.name, "Nom"),
        job: text(p.job, "Fonction"),
        company: company(d, u, p.company),
        email: text(p.email, "E-mail"),
        phone: text(p.phone, "Téléphone", 40, true),
        salary: fromCents(cents(p.salary)),
        salaryPeriod,
        activity: num(p.activity, "Taux", 1, 100),
        weeklyHours:
          p.weeklyHours == null || String(p.weeklyHours).trim() === ""
            ? 0
            : num(p.weeklyHours, "Heures hebdomadaires contractuelles", 0, 80),
        vacation: num(p.vacation, "Solde vacances", 0, 366),
        entry: iso(p.entry),
        status: "Actif",
        ...employeeProfile(p),
      };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) fail("E-mail invalide.");
    } else if (k === "clients") {
      // Access first (name, then company), then the e-mails and numbers.
      const name = text(p.name, "Nom"),
        clientCompany = company(d, u, p.company);
      // A prospect (e.g. someone a quote was dictated for) may have no e-mail nor locality yet.
      const prospect = p.status === "Prospect";
      let contacts;
      try {
        contacts = Contacts.normalize(p, null, { requireEmail: !prospect });
      } catch (e) {
        fail(e.message);
      }
      r = {
        ...r,
        name,
        company: clientCompany,
        ...contacts,
        city: text(p.city, "Ville", 200, prospect),
        street: text(p.street, "Rue", 200, true),
        buildingNumber: text(p.buildingNumber, "Numéro", 20, true),
        zip: text(p.zip, "Code postal", 20, true),
        country: text(p.country || "CH", "Pays", 2),
        type: text(p.type, "Type", 80, true),
        notes: text(p.notes, "Remarques", 2000, true),
        sites: [],
        status: prospect ? "Prospect" : "Actif",
      };
      r.regieId = isRegie(r) ? "" : regieFor(d, p.regieId, clientCompany, null);
      try {
        r.sites = p.sites === undefined ? [] : Contacts.normalizeSites(p.sites);
      } catch (e) {
        fail(e.message);
      }
    } else if (k === "projects") {
      const c = company(d, u, p.company),
        client = ref(d, "clients", p.clientId);
      if (client.company && client.company !== c)
        fail("Le client appartient à une autre entreprise.");
      const team = Array.isArray(p.team) ? p.team : [];
      for (const id of team)
        if (!employeeInCompany(ref(d, "employees", id), c))
          fail("Équipe incompatible.");
      r = {
        ...r,
        id: identifier(d, k, ref(d, "companies", c).code, now),
        company: c,
        clientId: client.id,
        title: text(p.title, "Titre"),
        address: text(p.address, "Adresse"),
        start: iso(p.start),
        end: iso(p.end),
        budget: fromCents(cents(p.budget)),
        cost: 0,
        hours: 0,
        progress: 0,
        team,
        status: "Planifié",
        description: text(p.description, "Description", 5000, true),
        plannedHours: p.plannedHours === undefined || p.plannedHours === "" ? 0 : num(p.plannedHours, "Heures prévues", 0, 100000),
        plannedMaterial: p.plannedMaterial === undefined || p.plannedMaterial === "" ? 0 : num(p.plannedMaterial, "Matériel prévu", 0, 1e8),
      };
      // The safety report (OIBT): chosen when the job is created, else decided by its kind.
      if (SECURITY_REPORT.includes(p.securityReport)) r.securityReport = p.securityReport;
      if (r.end < r.start) fail("La fin précède le début.");
    } else if (k === "planning") {
      const e = ref(d, "employees", p.employeeId),
        proj = ref(d, "projects", p.project);
      if (
        !canProject(d, u, proj) ||
        !inCompany(u, proj.company) ||
        !employeeInCompany(e, proj.company)
      )
        fail("Affectation non autorisée.", 403);
      r = {
        ...r,
        employeeId: e.id,
        company: proj.company,
        project: proj.id,
        date: iso(p.date),
        start: time(p.start),
        end: time(p.end),
        location: text(p.location, "Lieu", 300, true),
      };
      if (r.end <= r.start) fail("La fin doit suivre le début.");
      if (
        d.planning.some(
          (x) =>
            same(x.employeeId, e.id) &&
            x.date === r.date &&
            x.start < r.end &&
            x.end > r.start,
        )
      )
        fail("Ce salarié a déjà une affectation sur ce créneau.");
      if (
        d.absences.some(
          (x) =>
            same(x.employeeId, e.id) &&
            x.status === "Approuvée" &&
            x.from <= r.date &&
            x.to >= r.date,
        )
      )
        fail("Ce salarié est absent.");
      if (!(proj.team || []).some((id) => same(id, e.id)))
        proj.team = [...(proj.team || []), e.id];
    } else if (k === "quotes" || k === "invoices") {
      const client = ref(d, "clients", p.clientId),
        c = company(d, u, p.company);
      if (client.company && client.company !== c) fail("Client incompatible.");
      const proj = p.project ? ref(d, "projects", p.project) : null;
      if (proj && (proj.company !== c || !same(proj.clientId, client.id)))
        fail("Chantier incompatible.");
      let totals;
      try {
        totals = Finance.calculate(p.lines, allowUnpriced);
      } catch (e) {
        fail(e.message);
      }
      r = {
        ...r,
        id: identifier(d, k, k === "quotes" ? "D" : "F", now),
        company: c,
        clientId: client.id,
        project: proj?.id || "",
        title: text(p.title, "Objet"),
        ...totals,
        currency: "CHF",
        language: ["fr", "de", "it", "en"].includes(p.language)
          ? p.language
          : "fr",
        message: text(p.message, "Message", 5000, true),
        terms: text(p.terms, "Conditions", 5000, true),
        scope: text(p.scope, "Objet détaillé", 5000, true),
        // Where the work is done, when it is not the billing address (printed on the PDF).
        site: text(p.site, "Lieu d’intervention", 300, true),
        exclusions: text(p.exclusions, "Non compris / options", 5000, true),
        paymentNote: text(p.paymentNote, "Consigne de paiement", 1000, true),
        // The default markup on material, for the team only (never on the document).
        materialMarkup:
          p.materialMarkup === "" || p.materialMarkup == null
            ? null
            : num(p.materialMarkup, "Majoration du matériel", 0, 1000),
        depositPercent:
          p.depositPercent === "" || p.depositPercent == null
            ? 0
            : num(p.depositPercent, "Acompte", 0, 100),
        paymentReference: text(
          p.paymentReference,
          "Référence de paiement",
          140,
          true,
        ),
        signature: p.signature !== false && p.signature !== "false",
        paid: 0,
        date: iso(p.date),
        [k === "quotes" ? "valid" : "due"]: iso(
          k === "quotes" ? p.valid : p.due,
        ),
        status: "Brouillon",
      };
      if ((r.valid || r.due) < r.date)
        fail("Échéance antérieure à la date du document.");
      try {
        Finance.paymentSummary(r);
      } catch (e) {
        fail(e.message);
      }
    } else if (k === "payments") {
      const inv = ref(d, "invoices", p.invoice);
      if (!canFinance(d, u, inv) || inv.status === "Brouillon")
        fail("Facture non émise ou non autorisée.");
      const amount = cents(p.amount),
        remaining =
          Math.round(inv.amount * 100) - Math.round((inv.paid || 0) * 100);
      // A credit note may go beyond what is still due (the rest is refunded), never beyond
      // what was invoiced.
      if (p.kind === "credit") {
        if (amount > Math.round(inv.amount * 100) - Math.round((inv.credited || 0) * 100))
          fail("L’avoir dépasse le montant de la facture (avoirs déjà déduits).");
      } else if (amount > remaining) fail("Le paiement dépasse le solde restant.");
      r = {
        ...r,
        id: identifier(d, k, "P", now),
        invoice: inv.id,
        clientId: inv.clientId,
        company: inv.company,
        amount: fromCents(amount),
        date: iso(p.date),
        method: text(p.method, "Mode de paiement", 80),
        status: "Confirmé",
      };
      // A credit note settles part of the invoice without money coming in.
      if (p.kind === "credit") {
        r.kind = "credit";
        r.creditNote = text(p.creditNote, "N° d’avoir", 40);
      }
      inv.paid = fromCents(Math.round((inv.paid || 0) * 100) + amount);
      if (r.kind === "credit")
        inv.credited = fromCents(Math.round((inv.credited || 0) * 100) + amount);
      const cash = Math.round((inv.paid || 0) * 100) - Math.round((inv.credited || 0) * 100);
      inv.status =
        inv.paid >= inv.amount
          ? cash > 0
            ? "Payée"
            : "Annulée"
          : "Partiellement payée";
    } else if (k === "expenses") {
      const c = company(d, u, p.company),
        proj = p.project ? ref(d, "projects", p.project) : null;
      if (proj && proj.company !== c) fail("Chantier incompatible.");
      r = {
        ...r,
        company: c,
        project: proj?.id || "",
        supplier: text(p.supplier, "Fournisseur"),
        reference: text(p.reference, "N° de facture", 80, true),
        // What is paid (VAT included) and, when given, the VAT (recovered: the cost is the rest).
        ...expenseAmounts(p),
        date: iso(p.date),
        status: "Enregistrée",
      };
      if (proj)
        proj.cost = fromCents(
          Math.round((proj.cost || 0) * 100) + Math.round(r.amount * 100),
        );
    } else if (k === "inventory") {
      r = {
        ...r,
        company: company(d, u, p.company),
        sku: text(p.sku, "Référence", 60),
        name: text(p.name, "Nom"),
        category: text(p.category, "Catégorie", 100, true),
        stock: num(p.stock, "Stock"),
        min: num(p.min, "Minimum"),
        unit: text(p.unit, "Unité", 20),
        buy: num(p.buy, "Prix achat"),
        sell: num(p.sell, "Prix vente"),
      };
      if (d.inventory.some((x) => x.company === r.company && x.sku === r.sku))
        fail("Référence déjà existante.");
    } else if (k === "suppliers") {
      r = {
        ...r,
        company: company(d, u, p.company),
        name: text(p.name, "Nom"),
        contact: text(p.contact, "Contact", 100, true),
        email: text(p.email, "E-mail", 200, true),
        phone: text(p.phone, "Téléphone", 40, true),
      };
    } else if (k === "vehicles") {
      r = {
        ...r,
        company: company(d, u, p.company),
        plate: text(p.plate, "Plaque", 30),
        brand: text(p.brand, "Marque"),
        model: text(p.model, "Modèle"),
        km: num(p.km, "Kilométrage"),
        service: p.service ? iso(p.service) : "",
        status: "Disponible",
      };
    } else if (k === "tools") {
      r = {
        ...r,
        company: company(d, u, p.company),
        name: text(p.name, "Nom"),
        serial: text(p.serial, "Numéro de série", 100),
        status: "Disponible",
      };
    } else if (k === "maintenance") {
      const c = company(d, u, p.company),
        cl = ref(d, "clients", p.clientId);
      if (cl.company && cl.company !== c) fail("Client incompatible.");
      r = {
        ...r,
        company: c,
        clientId: cl.id,
        title: text(p.title, "Titre"),
        frequency: text(p.frequency, "Fréquence", 100),
        next: iso(p.next),
        amount: fromCents(cents(p.amount)),
        status: "Actif",
      };
    }
    d[k].push(r);
    result = r;
  } else if (action === "finance.delete" || action === "finance.archive") {
    if (!["quotes", "invoices"].includes(p.kind)) fail("Document invalide.");
    const r = ref(d, p.kind, p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, r)) fail("Accès refusé.", 403);
    if (action === "finance.delete") {
      // Quotes are not accounting records: an issued, expired or refused quote can be removed.
      // An accepted quote has created a project, and an issued invoice must be kept (archive them).
      if (p.kind === "quotes" && r.status === "Accepté")
        fail("Un devis accepté est lié à un chantier : archivez-le plutôt.");
      if (p.kind === "invoices" && (r.status !== "Brouillon" || r.reopenedAt))
        fail("Cette facture a déjà été émise : utilisez « Supprimer la facture » (corbeille, avec le motif) ou archivez-la.");
      if (
        p.kind === "invoices" &&
        d.payments.some((pay) => same(pay.invoice, r.id))
      )
        fail("Des paiements sont liés à cette facture.");
      r.deletedAt = now;
      if (r.quoteId) {
        const q = ref(d, "quotes", r.quoteId);
        if (q.invoiceId === r.id) delete q.invoiceId;
      }
      if (r.project) {
        const project = ref(d, "projects", r.project);
        project.invoiceIds = (project.invoiceIds || []).filter(
          (id) => id !== r.id,
        );
      }
    } else {
      r.archivedAt = p.restore ? null : now;
    }
    result = { id: r.id };
  } else if (action === "quote.project") {
    const q = ref(d, "quotes", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, q)) fail("Accès refusé.", 403);
    result = quoteProject(d, q, now);
  } else if (action === "project.finish") {
    result = finishProject(d, u, ref(d, "projects", p.id), now);
  } else if (action === "record.delete") {
    const k = p.kind;
    const allowed = {
      companies: STAFF,
      inventory: OPS,
      suppliers: OPS,
      vehicles: OPS,
      tools: OPS,
      maintenance: OPS,
      payments: FIN,
      expenses: [...OPS, "accounting"],
      time: [...HR, "manager", "employee"],
      absences: [...HR, "employee"],
      documents: [...OPS, "hr", "accounting", "employee"],
      messages: ROLES,
    };
    if (!allowed[k] || !privileged(u, allowed[k]))
      fail("Suppression non autorisée.", 403);
    const r = ref(d, k, p.id);
    if (!viewState(d, u)[k].some((x) => same(x.id, r.id)))
      fail("Accès refusé.", 403);
    if (k === "messages") {
      r.hiddenFor = [...new Set([...(r.hiddenFor || []), u.id])];
      result = { id: r.id };
    } else {
      if (k === "companies") {
        if (r.id === "group") fail("Le groupe ne peut pas être supprimé.");
        if (
          COLLECTIONS.filter((c) => c !== k).some((c) =>
            d[c].some(
              (x) =>
                same(x.company, r.id) || (x.companies || []).includes(r.id),
            ),
          )
        )
          fail("Cette entreprise contient encore des données liées.");
      }
      if (
        ["tools", "vehicles"].includes(k) &&
        (r.employeeId || r.assignmentHistory?.length)
      )
        fail(
          "Cet équipement possède une attribution ou un historique à conserver.",
        );
      if (
        k === "suppliers" &&
        d.expenses.some(
          (x) =>
            (same(x.supplier, r.id) || x.supplier === r.name) &&
            same(x.company, r.company),
        )
      )
        fail("Ce fournisseur est lié à des dépenses.");
      if (
        k === "documents" &&
        !privileged(u, r.employeeId ? HR : [...OPS, "accounting"]) &&
        !same(r.uploadedBy, u.id)
      )
        fail(
          "Seul l’auteur ou un responsable du dossier peut supprimer ce document.",
          403,
        );
      if (
        k === "time" &&
        u.role === "employee" &&
        (r.status !== "À valider" || !same(r.employeeId, u.employee_id))
      )
        fail("Seules vos heures non validées peuvent être supprimées.", 403);
      if (
        k === "absences" &&
        u.role === "employee" &&
        (r.status !== "En attente" || !same(r.employeeId, u.employee_id))
      )
        fail("Seules vos demandes en attente peuvent être supprimées.", 403);
      if (
        ["time", "expenses"].includes(k) &&
        r.project &&
        d.invoices.some(
          (i) =>
            !i.deletedAt && same(i.project, r.project) && i.completionSnapshot,
        )
      )
        fail(
          "Cette donnée est liée à une facturation de chantier. Elle doit être conservée.",
        );
      if (
        k === "absences" &&
        r.status === "Approuvée" &&
        r.type === "Vacances"
      ) {
        const e = ref(d, "employees", r.employeeId);
        if (!employeeCompanies(e).every((c) => inCompany(u, c)))
          fail("Accès RH à toutes les entreprises du salarié requis.", 403);
        e.vacation = Number(e.vacation || 0) + Number(r.days || 0);
      }
      d[k] = d[k].filter((x) => !same(x.id, r.id));
      if (k === "payments") {
        const inv = ref(d, "invoices", r.invoice);
        inv.paid = fromCents(
          Math.max(
            0,
            Math.round(Number(inv.paid || 0) * 100) -
              Math.round(r.amount * 100),
          ),
        );
        if (r.kind === "credit")
          inv.credited = fromCents(Math.max(0, Math.round(Number(inv.credited || 0) * 100) - Math.round(r.amount * 100)));
        const cash = Math.round(Number(inv.paid || 0) * 100) - Math.round(Number(inv.credited || 0) * 100);
        inv.status =
          inv.paid >= inv.amount
            ? cash > 0
              ? "Payée"
              : "Annulée"
            : inv.paid > 0
              ? "Partiellement payée"
              : "Émise";
      }
      if (k === "time" && r.project)
        ref(d, "projects", r.project).hours = d.time
          .filter((t) => same(t.project, r.project))
          .reduce((sum, t) => sum + Number(t.hours || 0), 0);
      if (k === "expenses" && r.project) {
        const project = ref(d, "projects", r.project);
        project.cost = fromCents(
          Math.max(
            0,
            Math.round(Number(project.cost || 0) * 100) -
              Math.round(r.amount * 100),
          ),
        );
      }
      result = { id: r.id };
    }
  } else if (action === "expense.update") {
    // Correcting an expense: the project's cost follows (old project, new project).
    const r = ref(d, "expenses", p.id);
    if (r.deletedAt) fail("Dépense supprimée.");
    if (!privileged(u, access.expenses) || !inCompany(u, r.company)) fail("Modification de la dépense non autorisée.", 403);
    const c = p.company === undefined ? r.company : company(d, u, p.company);
    const proj = p.project === undefined ? (r.project ? ref(d, "projects", r.project) : null) : p.project ? ref(d, "projects", p.project) : null;
    if (proj && proj.company !== c) fail("Chantier incompatible.");
    const amounts = expenseAmounts(p, r);
    const before = { project: r.project, amount: r.amount };
    // What it was before: kept for the accounts (the last 10 corrections).
    const previous = Object.fromEntries(["supplier", "reference", "project", "amount", "amountHT", "vatRate", "vatMode", "date"].filter((key) => r[key] !== undefined).map((key) => [key, r[key]]));
    r.corrections = [...(Array.isArray(r.corrections) ? r.corrections : []), { at: now, by: u.id, before: previous }].slice(-10);
    Object.assign(r, {
      company: c,
      project: proj?.id || "",
      supplier: text(p.supplier ?? r.supplier, "Fournisseur"),
      reference: text(p.reference ?? r.reference ?? "", "N° de facture", 80, true),
      date: iso(p.date ?? r.date),
      updatedAt: now,
      updatedBy: u.id,
    });
    for (const key of ["amountHT", "vat", "vatRate", "vatMode"]) delete r[key];
    Object.assign(r, amounts);
    if (before.project) {
      const old = d.projects.find((x) => same(x.id, before.project));
      if (old) old.cost = fromCents(Math.max(0, Math.round((old.cost || 0) * 100) - Math.round(before.amount * 100)));
    }
    if (proj) proj.cost = fromCents(Math.round((proj.cost || 0) * 100) + Math.round(r.amount * 100));
    result = r;
  } else if (action === "client.update") {
    const r = ref(d, "clients", p.id);
    if (
      !privileged(u, access.clients) ||
      !(r.company ? inCompany(u, r.company) : u.company === "group")
    )
      fail("Modification du client non autorisée.", 403);
    const value = { ...r, ...p };
    let contacts;
    try {
      // A prospect may have no e-mail address yet.
      contacts = Contacts.normalize(p, r, { requireEmail: (p.status ?? r.status) !== "Prospect" });
    } catch (e) {
      fail(e.message);
    }
    // « Prospect »: not a client yet (a régie met through a repair); a first invoice changes it.
    if (p.status !== undefined) {
      if (!["Actif", "Prospect"].includes(p.status)) fail("Statut du client invalide.");
      r.status = p.status;
    }
    Object.assign(r, {
      name: text(value.name, "Nom"),
      ...contacts,
      street: text(value.street, "Rue", 200, true),
      buildingNumber: text(value.buildingNumber, "Numéro", 20, true),
      zip: text(value.zip, "Code postal", 20, true),
      city: text(value.city, "Ville"),
      country: text(value.country || "CH", "Pays", 2).toUpperCase(),
      type: text(value.type, "Type", 80, true),
      notes: text(value.notes ?? "", "Remarques", 2000, true),
    });
    // A régie is managed by nobody; another client may be managed by a régie.
    if (isRegie(r)) r.regieId = "";
    else if (p.regieId !== undefined) r.regieId = regieFor(d, p.regieId, r.company, r.id);
    if (p.sites !== undefined)
      try {
        r.sites = Contacts.normalizeSites(p.sites);
      } catch (e) {
        fail(e.message);
      }
    result = r;
  } else if (action === "regie.clients") {
    // The clients a régie manages, added or removed from the régie's card.
    if (!privileged(u, access.clients)) fail("Modification du client non autorisée.", 403);
    const regie = ref(d, "clients", p.regieId);
    if (!isRegie(regie) || regie.deletedAt) fail("Ce client n’est pas une régie.");
    if (!(regie.company ? inCompany(u, regie.company) : u.company === "group")) fail("Modification du client non autorisée.", 403);
    const list = (key) => (Array.isArray(p[key]) ? p[key] : []).slice(0, 500);
    for (const id of list("add")) {
      const c = ref(d, "clients", id);
      if (c.deletedAt || isRegie(c) || same(c.id, regie.id)) fail(`« ${c.name} » ne peut pas être géré par une régie.`);
      if (regie.company && c.company && c.company !== regie.company) fail(`« ${c.name} » appartient à une autre entreprise.`);
      c.regieId = String(regie.id);
    }
    for (const id of list("remove")) {
      const c = ref(d, "clients", id);
      if (same(c.regieId, regie.id)) c.regieId = "";
    }
    result = { regieId: String(regie.id), clients: d.clients.filter((c) => !c.deletedAt && same(c.regieId, regie.id)).map((c) => String(c.id)) };
  } else if (action === "repair.request") {
    // A régie (or another client) asks for an intervention from its space: a repair to plan,
    // with the place, the tenant and the problem; the people who plan the work are told.
    if (u.role !== "client") fail("Les demandes d’intervention se font depuis l’espace client.", 403);
    const own = ref(d, "clients", u.client_id);
    if (own.deletedAt) fail("Fiche client introuvable.");
    const c = own.company || (u.company !== "group" ? u.company : "");
    if (!c || !d.companies.some((x) => x.id === c)) fail("Entreprise introuvable.");
    if (!String(p.problem || "").trim()) fail("Décrivez le problème.");
    if (!String(p.address || "").trim()) fail("Adresse de l’intervention : indiquez où intervenir.");
    const report = repairReport({
      unit: p.unit,
      residentName: p.residentName,
      residentPhone: p.residentPhone,
      problem: p.problem,
      requesterReference: p.requesterReference,
      requesterContact: text(String(u.name || ""), "Personne de contact", 200, true),
      date: zurichDay(now),
    });
    const address = text(p.address, "Adresse de l’intervention", 300);
    const day = report.date;
    result = {
      id: identifier(d, "projects", ref(d, "companies", c).code, now),
      createdAt: now,
      createdBy: null,
      company: c,
      clientId: own.id,
      kind: "repair",
      title: `Dépannage — ${address}`.slice(0, 200),
      address,
      start: day,
      end: day,
      budget: 0,
      cost: 0,
      hours: 0,
      progress: 0,
      team: [],
      status: "Planifié",
      description: report.problem,
      plannedHours: 0,
      plannedMaterial: 0,
      repair: { ...report, signedAt: "", signerName: "", signedBy: null, documentId: "" },
      request: {
        by: u.id,
        name: text(String(u.name || ""), "Nom", 200, true),
        clientName: own.name,
        at: now,
        urgent: p.urgent === true || p.urgent === "true" || p.urgent === "on",
        access: text(p.access, "Accès", 300, true),
      },
    };
    d.projects.push(result);
  } else if (action === "client.delete") {
    const client = ref(d, "clients", p.id);
    if (
      !privileged(u, access.clients) ||
      !(client.company ? inCompany(u, client.company) : u.company === "group")
    )
      fail("Suppression du client non autorisée.", 403);
    if (
      COLLECTIONS.filter((k) => k !== "clients").some((k) =>
        d[k].some((r) => same(r.clientId, client.id)),
      )
    )
      fail(
        "Ce client possède des chantiers, devis, factures ou documents liés. Sa suppression est bloquée pour conserver ces données.",
      );
    d.clients = d.clients.filter((r) => !same(r.id, client.id));
    result = { id: client.id };
  } else if (action === "project.delete") {
    const project = ref(d, "projects", p.id);
    if (!privileged(u, OPS) || !canProject(d, u, project))
      fail("Suppression du chantier non autorisée.", 403);
    const linked = COLLECTIONS.filter((k) => k !== "projects").some((k) =>
      d[k].some((r) => same(r.project, project.id)),
    );
    if (
      linked ||
      project.quoteId ||
      project.invoiceIds?.length ||
      Number(project.hours) > 0 ||
      Number(project.cost) > 0
    )
      fail(
        "Ce chantier contient des données liées (heures, planning, documents, devis, factures ou dépenses). Sa suppression est bloquée pour les conserver.",
      );
    d.projects = d.projects.filter((r) => !same(r.id, project.id));
    result = { id: project.id };
  } else if (action === "project.securityReport") {
    // Whether this job needs a safety report (OIBT): « needed », « not-needed », or "" to go back
    // to the usual rule (repairs: no; other jobs: yes).
    if (!privileged(u, OPS)) fail("Accès refusé.", 403);
    const r = ref(d, "projects", p.id);
    if (!canProject(d, u, r)) fail("Accès refusé.", 403);
    const value = String(p.value ?? "");
    if (value && !SECURITY_REPORT.includes(value)) fail("Choix invalide.");
    if (value) r.securityReport = value;
    else delete r.securityReport;
    r.updatedAt = now;
    result = r;
  } else if (action === "project.update") {
    if (!privileged(u, OPS)) fail("Accès refusé.", 403);
    const r = ref(d, "projects", p.id);
    if (!canProject(d, u, r)) fail("Accès refusé.", 403);
    if (!["Planifié", "En cours", "Terminé", "À facturer"].includes(p.status))
      fail("Statut invalide.");
    r.status = p.status;
    r.progress = num(p.progress, "Avancement", 0, 100);
    r.description = text(p.description, "Description", 5000, true);
    // What the job should take: hours and material (excluding VAT), for the expected margin.
    if (p.plannedHours !== undefined)
      r.plannedHours = p.plannedHours === "" ? 0 : num(p.plannedHours, "Heures prévues", 0, 100000);
    if (p.plannedMaterial !== undefined)
      r.plannedMaterial = p.plannedMaterial === "" ? 0 : num(p.plannedMaterial, "Matériel prévu", 0, 1e8);
    if (!Array.isArray(p.team)) fail("Équipe invalide.");
    for (const id of p.team)
      if (!employeeInCompany(ref(d, "employees", id), r.company))
        fail("Salarié d’une autre entreprise.");
    r.team = p.team;
    if (p.status === "Terminé") finishProject(d, u, r, now);
    result = r;
  } else if (action === "employee.update" || action === "employee.assets") {
    const e = ref(d, "employees", p.id);
    if (
      !privileged(u, HR) ||
      !employeeCompanies(e).every((c) => inCompany(u, c))
    )
      fail("Accès RH à toutes les entreprises du salarié requis.", 403);
    if (e.deletedAt) fail("Salarié supprimé.");
    if (action === "employee.update") {
      const value = { ...e, ...p, company: e.company };
      if (value.salary == null || String(value.salary).trim() === "")
        fail("Renseignez le salaire.");
      const salaryPeriod = value.salaryPeriod || "monthly";
      if (!["monthly", "hourly"].includes(salaryPeriod))
        fail("Type de salaire invalide.");
      const email = text(value.email, "E-mail", 255);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("E-mail invalide.");
      Object.assign(e, {
        name: text(value.name, "Nom"),
        job: text(value.job, "Fonction"),
        email,
        phone: text(value.phone, "Téléphone", 40, true),
        salary: fromCents(cents(value.salary)),
        salaryPeriod,
        activity: num(value.activity, "Taux", 1, 100),
        weeklyHours:
          value.weeklyHours == null || String(value.weeklyHours).trim() === ""
            ? 0
            : num(
                value.weeklyHours,
                "Heures hebdomadaires contractuelles",
                0,
                80,
              ),
        vacation: num(value.vacation, "Solde vacances", 0, 366),
        entry: iso(value.entry),
        ...employeeProfile(value),
      });
    } else {
      const selections = {};
      for (const k of ["tools", "vehicles"]) {
        if (!Array.isArray(p[k])) fail("Sélection de matériel invalide.");
        selections[k] = new Set(p[k].map(String));
        for (const id of selections[k]) {
          const asset = ref(d, k, id);
          if (
            !inCompany(u, asset.company) ||
            !employeeInCompany(e, asset.company)
          )
            fail("Matériel d’une entreprise non autorisée.", 403);
          if (asset.employeeId && !same(asset.employeeId, e.id))
            fail("Cet équipement est déjà attribué à un autre salarié.", 409);
        }
        for (const asset of d[k].filter((a) => same(a.employeeId, e.id)))
          if (!inCompany(u, asset.company))
            fail("Accès à l’entreprise de cet équipement requis.", 403);
      }
      for (const k of ["tools", "vehicles"])
        for (const asset of d[k]) {
          const next = selections[k].has(String(asset.id))
            ? e.id
            : same(asset.employeeId, e.id)
              ? ""
              : asset.employeeId;
          if ((asset.employeeId || "") === (next || "")) continue;
          asset.assignmentHistory ||= [];
          asset.assignmentHistory.push({
            from: asset.employeeId || "",
            to: next || "",
            date: now,
            by: u.id,
          });
          asset.employeeId = next;
        }
    }
    result = e;
  } else if (action === "employee.companies" || action === "employee.delete") {
    const e = ref(d, "employees", p.id);
    if (
      !privileged(u, HR) ||
      !employeeCompanies(e).every((c) => inCompany(u, c))
    )
      fail("Accès RH à toutes les entreprises du salarié requis.", 403);
    if (e.deletedAt) fail("Salarié déjà supprimé.");
    if (
      action === "employee.delete" &&
      d.clocks.some((c) => same(c.employeeId, e.id))
    )
      fail("Terminez le pointage du salarié avant cette modification.");
    if (action === "employee.companies") {
      if (!Array.isArray(p.companies) || !p.companies.length)
        fail("Sélectionnez au moins une entreprise.");
      const companies = [...new Set(p.companies.map((c) => company(d, u, c)))];
      if (!companies.includes(e.company))
        fail("Conservez l’entreprise principale du salarié.");
      if (
        d.planning.some(
          (r) =>
            same(r.employeeId, e.id) &&
            r.date >= now.slice(0, 10) &&
            !companies.includes(recordCompany(d, "planning", r)),
        )
      )
        fail(
          "Retirez les affectations futures des entreprises à supprimer avant de modifier les accès.",
        );
      if (
        d.clocks.some(
          (c) =>
            same(c.employeeId, e.id) &&
            !companies.includes(ref(d, "projects", c.project).company),
        )
      )
        fail("Terminez le pointage avant de retirer son entreprise.");
      if (
        [...d.tools, ...d.vehicles].some(
          (a) => same(a.employeeId, e.id) && !companies.includes(a.company),
        )
      )
        fail(
          "Restituez les outils et véhicules avant de retirer leur entreprise.",
        );
      e.companies = companies;
    } else {
      if ([...d.tools, ...d.vehicles].some((a) => same(a.employeeId, e.id)))
        fail(
          "Restituez les outils et véhicules avant de supprimer le salarié.",
        );
      e.deletedAt = now;
      e.status = "Supprimé";
      d.planning = d.planning.filter(
        (r) => !same(r.employeeId, e.id) || r.date < now.slice(0, 10),
      );
    }
    result = e;
  } else if (action === "finance.settings") {
    const co = ref(d, "companies", company(d, u, p.company));
    if (!privileged(u, FIN)) fail("Accès refusé.", 403);
    co.billing = companyBilling(co, { ...p, country: p.country || "CH", paymentDays: p.paymentDays ?? co.billing?.paymentDays ?? 30 });
    result = co;
  } else if (action === "company.update") {
    // The full company record: its name and sector, and its details.
    if (!privileged(u, STAFF)) fail("Accès refusé.", 403);
    const co = ref(d, "companies", p.id);
    if (co.id === "group" ? u.company !== "group" : !inCompany(u, co.id)) fail("Entreprise non autorisée.", 403);
    co.name = text(p.name, "Nom", 120);
    if (p.type !== undefined) co.type = text(p.type, "Secteur", 80, true);
    co.billing = companyBilling(co, p);
    co.updatedAt = now;
    result = co;
  } else if (action === "finance.update" || action === "finance.duplicate") {
    const k = p.kind;
    if (!["quotes", "invoices"].includes(k)) fail("Document invalide.");
    const r = ref(d, k, p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, r)) fail("Accès refusé.", 403);
    if (action === "finance.update" && r.status !== "Brouillon")
      fail("Seul un brouillon peut être modifié.");
    const out = applyCommand(
      d,
      u,
      {
        action: "create",
        collection: k,
        payload:
          action === "finance.update"
            ? p
            : { ...r, date: iso(p.date), valid: p.valid, due: p.due },
      },
      now,
    ).result;
    if (action === "finance.update") {
      d[k].pop();
      // A corrected invoice keeps what was already received on it (the deposit of its quote).
      const received = { paid: Number(r.paid) || 0, credited: Number(r.credited) || 0 };
      if (k === "invoices" && Math.round(Number(out.amount) * 100) < Math.round(received.paid * 100))
        fail(`Le total ne peut pas être inférieur à ce qui est déjà reçu sur cette facture (${fromCents(Math.round(received.paid * 100)).toFixed(2)} CHF).`);
      out.paid = received.paid;
      if (received.credited) out.credited = received.credited;
      if (r.quoteId && (p.clientId !== r.clientId || p.company !== r.company))
        fail(
          "La facture liée doit conserver le client et l’entreprise du devis.",
        );
      Object.assign(r, out, {
        id: r.id,
        createdAt: r.createdAt,
        createdBy: r.createdBy ?? out.createdBy,
        updatedAt: now,
      });
      // The project summary printed on an invoice can be changed, or removed when emptied.
      if (k === "invoices" && p.workSummary !== undefined) {
        const summary = text(String(p.workSummary ?? "").trim(), "Récapitulatif du chantier", 5000, true);
        if (summary) r.workSummary = summary;
        else delete r.workSummary;
      }
      result = r;
    } else result = out;
  } else if (action === "quote.convert") {
    const q = ref(d, "quotes", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, q)) fail("Accès refusé.", 403);
    if (q.status !== "Accepté")
      fail("Acceptez le devis avant de le convertir.");
    if (
      q.invoiceId ||
      d.invoices.some((i) => i.quoteId === q.id && !i.deletedAt)
    )
      fail("Ce devis a déjà une facture.");
    result = applyCommand(
      d,
      u,
      {
        action: "create",
        collection: "invoices",
        payload: { ...q, date: p.date, due: p.due },
      },
      now,
    ).result;
    result.quoteId = q.id;
    result.createdBy = q.createdBy ?? u.id;
    result.issuer = structuredClone(q.issuer || ref(d, "companies", q.company));
    result.customer = structuredClone(
      q.customer || ref(d, "clients", q.clientId),
    );
    q.invoiceId = result.id;
  } else if (action === "quote.decide") {
    const q = ref(d, "quotes", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, q)) fail("Accès refusé.", 403);
    // The answer received from the client can be recorded even after the validity date.
    if (q.status !== "Émise") fail("Devis non émis.");
    if (!["Accepté", "Refusé"].includes(p.status)) fail("Décision invalide.");
    const note = text(p.note, "Justificatif de la décision", 1000);
    q.status = p.status;
    q.decisionNote = note;
    q.decidedAt = now;
    q.decidedBy = u.id;
    if (p.status === "Accepté") {
      q.acceptedAt = now;
      q.acceptedBy = u.id;
      quoteProject(d, q, now);
    }
    result = q;
  } else if (action === "invoice.reopen") {
    // An issued invoice put back to draft to correct it: same number, next version, issued (and
    // sent) again afterwards. Not once real money or a credit note is recorded on it: the
    // deposit carried from its quote is the only payment that may stay (it is kept).
    const r = ref(d, "invoices", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, r)) fail("Accès refusé.", 403);
    if (r.status === "Brouillon") fail("Cette facture est déjà un brouillon : modifiez-la directement.");
    if (r.archivedAt) fail("Restaurez d’abord cette facture archivée.");
    const own = d.payments.filter((pay) => same(pay.invoice, r.id) && !pay.deletedAt);
    if (own.some((pay) => !isCarriedDeposit(pay)))
      fail("Un paiement ou un avoir est déjà enregistré sur cette facture : pour la corriger, supprimez d’abord ce paiement (Finances › Paiements) ou faites un avoir.");
    r.history = [...(r.history || []), { at: now, by: u.id, action: "Remise en brouillon pour modification", from: r.status, version: Number(r.version) || 1 }];
    r.status = "Brouillon";
    r.version = (Number(r.version) || 1) + 1;
    r.reopenedAt = now;
    r.reopenedBy = u.id;
    // Issued again later with that day's company and client details.
    for (const key of ["issuedAt", "issuer", "customer"]) delete r[key];
    result = r;
  } else if (action === "quote.reopen") {
    // An issued quote put back to draft to change it; it is issued (and sent) again afterwards.
    const q = ref(d, "quotes", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, q)) fail("Accès refusé.", 403);
    if (q.status === "Accepté")
      fail("Ce devis est accepté : il ne peut plus être modifié. Faites-en une copie (« Dupliquer ») pour un nouveau devis.");
    if (!["Émise", "Refusé"].includes(q.status)) fail("Seul un devis émis ou refusé peut être remis en brouillon.");
    if (q.invoiceId) fail("Ce devis a déjà une facture.");
    if (Number(q.depositPaid) > 0)
      fail("Un acompte a déjà été reçu sur ce devis : il ne peut plus être modifié. Faites-en une copie (« Dupliquer ») pour un nouveau devis.");
    q.history = [...(q.history || []), { at: now, by: u.id, action: "Remis en brouillon", from: q.status }];
    q.status = "Brouillon";
    q.version = (Number(q.version) || 1) + 1;
    q.reopenedAt = now;
    q.reopenedBy = u.id;
    // Issued again later with the details of that day.
    for (const key of ["issuedAt", "issuer", "customer", "decisionNote", "decidedAt", "decidedBy"]) delete q[key];
    result = q;
  } else if (action === "quote.deposit") {
    // The deposit paid by the client on the quote (its QR slip); carried to the invoice when issued.
    const q = ref(d, "quotes", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, q)) fail("Accès refusé.", 403);
    if (!(Number(q.depositPercent) > 0)) fail("Ce devis ne demande pas d’acompte.");
    if (!["Émise", "Accepté"].includes(q.status) || q.invoiceId)
      fail("L’acompte se note sur un devis émis ou accepté, pas encore facturé.");
    const amount = cents(p.amount);
    const total = Math.round((Number(q.depositPaid) || 0) * 100) + amount;
    if (total > Math.round((Number(q.amount) || 0) * 100)) fail("L’acompte dépasse le montant du devis.");
    q.depositPayments = [
      ...(q.depositPayments || []),
      { id: randomUUID(), amount: fromCents(amount), date: iso(p.date), method: text(p.method || "Virement", "Mode de paiement", 80), createdAt: now, createdBy: u.id },
    ];
    q.depositPaid = fromCents(total);
    result = q;
  } else if (action === "invoice.reminder") {
    // A payment reminder for an issued invoice still to be paid: 1st, 2nd, then the last one. Kept on
    // the invoice (date, who, how it went out) so everyone sees where the follow-up stands.
    const r = ref(d, "invoices", p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, r)) fail("Accès refusé.", 403);
    if (r.status === "Brouillon") fail("Émettez la facture avant de faire un rappel.");
    if (r.archivedAt) fail("Cette facture est archivée.");
    if (Math.round((Number(r.amount) || 0) * 100) - Math.round((Number(r.paid) || 0) * 100) <= 0)
      fail("Cette facture est payée : pas de rappel.");
    const reminders = Array.isArray(r.reminders) ? r.reminders : [];
    if (reminders.length >= 3) fail("Le dernier rappel a déjà été fait pour cette facture.");
    const method = ["pdf", "email", "post"].includes(p.method) ? p.method : "pdf";
    r.reminders = [...reminders, { level: reminders.length + 1, date: p.date ? iso(p.date) : zurichDay(now), method, by: u.id, createdAt: now }];
    result = r;
  } else if (action === "invoice.issue" || action === "quote.issue") {
    const k = action.startsWith("invoice") ? "invoices" : "quotes",
      r = ref(d, k, p.id);
    if (!privileged(u, FIN) || !canFinance(d, u, r)) fail("Accès refusé.", 403);
    if (r.status !== "Brouillon") fail("Document déjà émis.");
    if (r.pricingRequired && r.amount <= 0)
      fail(
        "Complétez les prestations et les prix avant d’émettre cette facture.",
      );
    r.issuer ||= structuredClone(ref(d, "companies", r.company));
    r.customer ||= structuredClone(ref(d, "clients", r.clientId));
    r.issuedAt = now;
    r.status = "Émise";
    // With a QR-IBAN, the invoice gets its QR reference (also used to recognise the payment).
    if (k === "invoices" && !r.paymentReference && isQrIban(r.issuer?.billing?.iban)) {
      r.paymentReference = qrReferenceFor(r.id);
      r.paymentReferenceAuto = true;
    }
    // The deposit received on the quote becomes the invoice's first payment(s).
    if (k === "invoices" && r.quoteId && !r.depositCarried) {
      const q = d.quotes.find((x) => same(x.id, r.quoteId));
      for (const dp of q?.depositPayments || [])
        applyCommand(d, u, { action: "create", collection: "payments", payload: { invoice: r.id, amount: dp.amount, date: dp.date, method: `${dp.method} — acompte reçu sur le devis ${q.id}` } }, now).result.fromQuoteDeposit = q.id;
      r.depositCarried = true;
    }
    // Issued again after a correction, with the deposit already received: partly paid.
    if (k === "invoices" && Number(r.paid) > 0)
      r.status = Math.round(Number(r.paid) * 100) >= Math.round(Number(r.amount) * 100) ? "Payée" : "Partiellement payée";
    // A first invoice makes a prospect (a régie met through a repair) a client.
    if (k === "invoices") {
      const client = d.clients.find((c) => same(c.id, r.clientId));
      if (client?.status === "Prospect") client.status = "Actif";
    }
    result = r;
  } else if (action === "inventory.update") {
    // An article of the stock changed (its quantity changes through entries, take-outs and counts).
    const r = ref(d, "inventory", p.id);
    if (!privileged(u, OPS) || r.deletedAt || !inCompany(u, r.company)) fail("Modification de l’article non autorisée.", 403);
    const sku = text(p.sku ?? r.sku, "Référence", 60);
    if (d.inventory.some((x) => !same(x.id, r.id) && !x.deletedAt && x.company === r.company && x.sku === sku))
      fail("Cette référence existe déjà dans le stock de l’entreprise.");
    Object.assign(r, {
      sku,
      name: text(p.name ?? r.name, "Nom"),
      category: text(p.category ?? r.category ?? "", "Catégorie", 100, true),
      unit: text(p.unit ?? r.unit, "Unité", 20),
      min: num(p.min ?? r.min ?? 0, "Minimum"),
      updatedAt: now,
    });
    // Prices only by those who may see them.
    if (stockPricesVisible(u)) {
      if (p.buy !== undefined) r.buy = num(p.buy, "Prix achat");
      if (p.sell !== undefined) r.sell = num(p.sell, "Prix vente");
    }
    result = r;
  } else if (action === "repair.create") {
    result = createRepair(d, u, p, now);
  } else if (action === "repair.update") {
    result = updateRepair(d, u, p, now);
  } else if (action === "quote.accept") {
    const r = ref(d, "quotes", p.id);
    if (
      u.role !== "client" ||
      !same(r.clientId, u.client_id) ||
      !canFinance(d, u, r)
    )
      fail("Accès refusé.", 403);
    if (r.status !== "Émise" || r.valid < now.slice(0, 10))
      fail("Devis non émis ou expiré.");
    r.status = "Accepté";
    r.acceptedAt = now;
    r.acceptedBy = u.id;
    quoteProject(d, r, now);
    result = r;
  } else if (action === "clock.start") {
    if (!u.employee_id) fail("Compte non lié à un salarié.");
    const proj = ref(d, "projects", p.project);
    if (!canProject(d, u, proj)) fail("Chantier non autorisé.", 403);
    if (d.clocks.some((c) => same(c.userId, u.id)))
      fail("Pointage déjà en cours.");
    result = {
      id: randomUUID(),
      userId: u.id,
      employeeId: u.employee_id,
      project: proj.id,
      startedAt: now,
      pauseAt: null,
      breakMs: 0,
    };
    d.clocks.push(result);
  } else if (["clock.pause", "clock.resume", "clock.stop", "clock.switch"].includes(action)) {
    const c = d.clocks.find((x) => same(x.userId, u.id));
    if (!c) fail("Aucun pointage actif.");
    if (action === "clock.pause") {
      if (c.pauseAt) fail("Pause déjà active.");
      c.pauseAt = now;
      result = c;
    } else if (action === "clock.resume") {
      if (!c.pauseAt) fail("Aucune pause active.");
      c.breakMs += new Date(now) - new Date(c.pauseAt);
      c.pauseAt = null;
      result = c;
    } else {
      const previousProject = ref(d, "projects", c.project);
      const breaks =
          c.breakMs + (c.pauseAt ? new Date(now) - new Date(c.pauseAt) : 0),
        ms = new Date(now) - new Date(c.startedAt) - breaks;
      if (ms < 0) fail("Durée invalide.");
      const previousTime = {
        id: randomUUID(),
        employeeId: c.employeeId,
        company: previousProject.company,
        project: c.project,
        date: c.startedAt.slice(0, 10),
        startedAt: c.startedAt,
        endedAt: now,
        break: Math.round(breaks / 600) / 100,
        seconds: Math.round(ms / 1000),
        hours: Math.round(ms / 3600) / 1000,
        status: "À valider",
        source: action === "clock.switch" ? "clock-switch" : "clock",
      };
      d.time.push(previousTime);
      previousProject.hours = d.time
        .filter((x) => same(x.project, previousProject.id))
        .reduce((a, x) => a + Number(x.hours || 0), 0);

      if (action === "clock.switch") {
        const nextProject = ref(d, "projects", p.project);
        if (!canProject(d, u, nextProject)) fail("Chantier non autorisé.", 403);
        if (same(nextProject.id, previousProject.id))
          fail("Choisissez un autre chantier.");
        c.project = nextProject.id;
        c.startedAt = now;
        c.pauseAt = null;
        c.breakMs = 0;
        result = {
          ...c,
          switched: true,
          previousTime,
          previousProject: previousProject.id,
          project: nextProject.id,
        };
      } else {
        d.clocks = d.clocks.filter((x) => x !== c);
        result = previousTime;
      }
    }
  } else if (action === "time.add") {
    result = addTime(d, u, p, now);
  } else if (action === "time.batch") {
    // Several periods at once (a day on two jobs, or the planned hours of the team): all or none.
    const list = Array.isArray(p.entries) ? p.entries : [];
    if (!list.length || list.length > 80) fail("Ajoutez entre 1 et 80 périodes.");
    result = list.map((x) => addTime(d, u, x, now));
  } else if (action === "time.allowances") {
    // The expenses of a day (meal allowance, kilometres, others), added or changed afterwards.
    const r = ref(d, "time", p.id);
    const company = recordCompany(d, "time", r);
    const own = u.role === "employee" && same(r.employeeId, u.employee_id);
    if (!own && !(privileged(u, [...HR, "manager"]) && inCompany(u, company))) fail("Accès refusé.", 403);
    if (own && r.status === "Validé") fail("Ces heures sont déjà validées : demandez à votre responsable de changer les frais.");
    const list = cleanAllowances(d, p.allowances, company);
    if (list.length) r.allowances = list;
    else delete r.allowances;
    r.updatedAt = now;
    result = r;
  } else if (action === "company.allowanceRates") {
    // What the company pays: the meal allowance and the price of a kilometre.
    if (!privileged(u, HR)) fail("Accès refusé.", 403);
    const c = ref(d, "companies", p.company);
    if (c.id === "group" || !inCompany(u, c.id)) fail("Accès refusé.", 403);
    c.allowanceRates = {
      meal: p.meal === "" || p.meal == null ? 0 : num(p.meal, "Panier repas", 0, 200),
      km: p.km === "" || p.km == null ? 0.7 : num(p.km, "Prix du kilomètre", 0, 5),
    };
    result = c;
  } else if (action === "time.approve") {
    if (!privileged(u, [...HR, "manager"])) fail("Accès refusé.", 403);
    const r = ref(d, "time", p.id);
    if (
      !inCompany(
        u,
        recordCompany(d, "time", r) ||
          ref(d, "employees", r.employeeId).company,
      )
    )
      fail("Accès refusé.", 403);
    r.status = "Validé";
    result = r;
  } else if (action === "absence.request") {
    const e = ref(
      d,
      "employees",
      u.role === "employee" ? u.employee_id : p.employeeId,
    );
    if (e.deletedAt) fail("Salarié supprimé.");
    if (!(
      (privileged(u, HR) && inCompany(u, e.company)) ||
      (u.role === "employee" && same(e.id, u.employee_id))
    ))
      fail("Accès refusé.", 403);
    const from = iso(p.from),
      to = iso(p.to);
    if (to < from || new Date(to) - new Date(from) > 366 * 86400000)
      fail("Période invalide.");
    if (!["Vacances", "Maladie", "Autre"].includes(p.type))
      fail("Type invalide.");
    const days = weekdays(from, to);
    if (!days) fail("Aucun jour ouvré.");
    if (
      d.absences.some(
        (a) =>
          same(a.employeeId, e.id) &&
          a.status !== "Refusée" &&
          a.from <= to &&
          a.to >= from,
      )
    )
      fail("Une demande couvre déjà cette période.");
    result = {
      id: randomUUID(),
      employeeId: e.id,
      type: p.type,
      from,
      to,
      days,
      comment: text(p.comment, "Commentaire", 1000, true),
      status: "En attente",
    };
    d.absences.push(result);
  } else if (action === "absence.decide") {
    if (!privileged(u, HR)) fail("Accès refusé.", 403);
    const a = ref(d, "absences", p.id),
      e = ref(d, "employees", a.employeeId);
    if (!inCompany(u, e.company)) fail("Accès refusé.", 403);
    if (
      a.status !== "En attente" ||
      !["Approuvée", "Refusée"].includes(p.status)
    )
      fail("Décision invalide.");
    if (p.status === "Approuvée") {
      if (
        d.planning.some(
          (x) => same(x.employeeId, e.id) && x.date >= a.from && x.date <= a.to,
        )
      )
        fail("Retirez les affectations de planning avant validation.");
      if (a.type === "Vacances") {
        if ((e.vacation || 0) < a.days) fail("Solde de vacances insuffisant.");
        e.vacation -= a.days;
      }
    }
    a.status = p.status;
    result = a;
  } else if (action === "planning.delete") {
    if (!privileged(u, OPS)) fail("Accès refusé.", 403);
    const r = ref(d, "planning", p.id);
    if (!inCompany(u, ref(d, "employees", r.employeeId).company))
      fail("Accès refusé.", 403);
    d.planning = d.planning.filter((x) => x !== r);
    result = { id: r.id };
  } else fail("Action inconnue.");
  scopes.delete(d.clients);
  return { data: d, result };
}
module.exports = {
  cleanIban,
  ibanProblem,
  isQrIban,
  qrReferenceFor,
  paymentReferenceFor,
  issuerFor,
  customerFor,
  stockPricesVisible,
  canAsset,
  employeeCompanies,
  employeeInCompany,
  effectiveUser,
  AppError,
  fail,
  ROLES,
  COLLECTIONS,
  STAFF,
  HR,
  OPS,
  FIN,
  same,
  inCompany,
  privileged,
  emptyState,
  normalize,
  viewState,
  canContact,
  quoteDepositDue,
  quoteReferenceFor,
  securityReportNeeded,
  isRegie,
  clientScope,
  allowanceRates,
  ALLOWANCES,
  companyBilling,
  clientContactIds,
  canDocument,
  canProject,
  applyCommand,
  text,
  num,
  cents,
  iso,
  ref,
  weekdays,
};
