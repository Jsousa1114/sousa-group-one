// The public trial space (« Essai gratuit »): sign-up with a confirmed e-mail, one database per
// company, the team's accounts, nothing leaving the server, the limits, « Tout effacer », the
// deletion of a trial and the automatic cleanup after the trial's days.
const test = require("node:test"),
  assert = require("node:assert/strict"),
  http = require("node:http"),
  path = require("node:path");
const { database } = require("./database");

process.env.JWT_SECRET = "test-only-secret-with-at-least-32-characters";
Object.assign(process.env, {
  DEMO_AI_DAILY: "2",
  DEMO_MAX_USERS: "3",
  DEMO_SIGNUPS_PER_IP: "5",
  DEMO_BRAND: "Sousa Group One",
  DEMO_CONTACT_EMAIL: "contact@example.com",
  DEMO_LEGAL_NAME: "Atelier <Test> & Fils Sàrl",
  DEMO_LEGAL_ADDRESS: "Rue de la Gare 1, 1000 Lausanne",
  DEMO_SECRET: "a-demo-secret-for-the-tests-0123456789",
});
for (const key of ["DEMO_PUBLIC_URL", "DEMO_EMAIL_CHECK", "DEMO_CAPTCHA", "AI_DAILY_LIMIT", "AI_DAILY_LIMIT_TOTAL", "AI_FALLBACK_MODEL"]) delete process.env[key];

// No real e-mail can leave: the SMTP library itself refuses.
const nodemailer = require("nodemailer");
nodemailer.createTransport = () => {
  throw new Error("SMTP used during the trial");
};

const { createDemoServer, demoConfig, demoEnvironment, guardOutgoing } = require("../demo-server");

let ai, server, base, portal, directory;
let clock = Date.now();
const start = clock;
const DAY = 86400000;
const sent = [];
const dbs = new Map();
// One PGlite database per trial, like one PostgreSQL database per trial on the trial server.
const provider = {
  async create(name) {
    dbs.set(name, await database());
  },
  async open(name) {
    if (!dbs.has(name)) throw new Error("unknown database " + name);
    return dbs.get(name);
  },
  async close() {},
  async drop(name) {
    const db = dbs.get(name);
    dbs.delete(name);
    await db?.end();
  },
  async list() {
    return [...dbs.keys()];
  },
};

function browser() {
  const jar = {};
  return {
    jar,
    async call(method, url, body, headers = {}) {
      const response = await fetch(base + url, {
        method,
        redirect: "manual",
        headers: {
          cookie: Object.entries(jar)
            .map(([k, v]) => k + "=" + v)
            .join("; "),
          ...(body ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i),
          value = pair.slice(i + 1);
        if (!value || /expires=Thu, 01 Jan 1970/i.test(line)) delete jar[name];
        else jar[name] = value;
      }
      const text = await response.text();
      let data = {};
      try {
        data = JSON.parse(text);
      } catch {
        /* a page */
      }
      return { status: response.status, data, text, headers: response.headers, location: response.headers.get("location") || "" };
    },
  };
}
const signupBody = (over = {}) => ({
  company: "Dupont Électricité SA",
  trade: "electricite",
  name: "Marie Dupont",
  email: "marie@example.com",
  password: "Un-Mot-De-Passe-Long",
  accept: true,
  captcha: "ok-token",
  ...over,
});
const linkIn = (mail) => (mail.text.match(/\/essai\/confirmer\?t=[A-Za-z0-9_-]+/) || [""])[0];
async function openTrial(over) {
  const b = browser();
  const before = sent.length;
  const signup = await b.call("POST", "/essai/api/signup", signupBody(over));
  assert.equal(signup.status, 200, signup.text);
  const mail = sent.slice(before).find((m) => m.to === (over?.email || "marie@example.com"));
  assert.ok(mail, "confirmation e-mail");
  const token = linkIn(mail).split("t=")[1];
  const confirm = await b.call("POST", "/essai/api/confirm", { token });
  assert.equal(confirm.status, 200, confirm.text);
  return { b, token };
}
const owner = browser(),
  employee = browser(),
  other = browser();
let trialA, slotA, joinA;

test.before(async () => {
  ai = http
    .createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: "Réponse de test." } }] }));
      });
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => ai.once("listening", r));
  Object.assign(process.env, { AI_API_URL: `http://127.0.0.1:${ai.address().port}/v1/chat/completions`, AI_API_KEY: "fake", AI_MODEL: "fake-model", AI_REASONING_EFFORT: "" });
  // The settings of the trial process (applied to a copy: the test runner keeps its own).
  const env = { ...process.env };
  demoEnvironment(env);
  for (const key of ["SGO_DEMO", "PHONE_DISABLED", "AI_DAILY_LIMIT", "AI_DAILY_LIMIT_TOTAL", "SGO_LOGO_DIR", "MAIL_FROM_NAME"]) process.env[key] = env[key];
  guardOutgoing();
  directory = await database();
  portal = createDemoServer({
    provider,
    directory,
    config: demoConfig(),
    mailer: async (message) => void sent.push(message),
    verifyCaptcha: async (token) => token === "ok-token",
    now: () => clock,
    log: {},
  });
  await portal.migrateDirectory();
  server = portal.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = "http://127.0.0.1:" + server.address().port;
});
test.after(async () => {
  await portal?.close();
  server?.close();
  ai?.close();
  for (const db of dbs.values()) await db.end();
  await directory?.end();
});

test("the trial process keeps none of the real server's secrets and can only reach the AI", async () => {
  const env = {
    PATH: "/usr/bin",
    JWT_SECRET: "x".repeat(40),
    DATABASE_URL: "postgres://real/db",
    SMTP_USER: "real@example.com",
    SMTP_PASS: "secret",
    VAPID_PRIVATE_KEY: "secret",
    WHATSAPP_X: "1",
    AI_API_KEY: "key",
    DEMO_AI_DAILY: "20",
    DEMO_TUNNEL_TOKEN: "secret",
    DEMO_POSTGRES_PASSWORD: "secret",
  };
  demoEnvironment(env);
  for (const key of ["DATABASE_URL", "SMTP_USER", "SMTP_PASS", "VAPID_PRIVATE_KEY", "WHATSAPP_X", "DEMO_TUNNEL_TOKEN", "DEMO_POSTGRES_PASSWORD"])
    assert.equal(env[key], undefined, key);
  assert.equal(env.SGO_DEMO, "true");
  assert.equal(env.PHONE_DISABLED, "true");
  assert.equal(env.AI_DAILY_LIMIT_TOTAL, "20");
  assert.equal(env.AI_API_KEY, "key");
  await assert.rejects(fetch("https://example.com/"), { code: "DEMO_BLOCKED" });
});

test("the sign-up page and the legal pages; no application without a trial", async () => {
  const page = await other.call("GET", "/essai");
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes("{{"), "every placeholder is filled");
  assert.match(page.text, /data-page="signup"/);
  assert.equal((page.text.match(/<option value="[a-z]+"/g) || []).length, 6, "six trades");
  assert.match(page.headers.get("content-security-policy"), /challenges\.cloudflare\.com/);
  for (const url of ["/confidentialite", "/conditions"]) {
    const legal = await other.call("GET", url);
    assert.equal(legal.status, 200);
    assert.ok(!legal.text.includes("{{"));
    assert.match(legal.text, /contact@example\.com/);
    assert.ok(legal.text.includes("Atelier &lt;Test&gt; &amp; Fils Sàrl, Rue de la Gare 1, 1000 Lausanne"), "who offers the trial");
  }
  assert.equal((await other.call("GET", "/")).location, "/essai");
  assert.equal((await other.call("GET", "/connexion")).status, 200);
  assert.equal((await other.call("GET", "/api/state")).status, 401);
  assert.match((await other.call("GET", "/robots.txt")).text, /Disallow: \//);
});

test("a sign-up is checked, then confirmed by the link of the e-mail", async () => {
  const b = browser();
  const bad = await b.call("POST", "/essai/api/signup", signupBody({ email: "pas-une-adresse" }));
  assert.equal(bad.status, 400);
  assert.equal((await b.call("POST", "/essai/api/signup", signupBody({ password: "court" }))).status, 400);
  assert.equal((await b.call("POST", "/essai/api/signup", signupBody({ accept: false }))).status, 400);
  const robot = await b.call("POST", "/essai/api/signup", signupBody({ captcha: "" }));
  assert.equal(robot.status, 400);
  assert.equal(robot.data.captcha, true);
  // The hidden field only robots fill in: a normal answer, nothing created.
  assert.equal((await b.call("POST", "/essai/api/signup", signupBody({ website: "http://spam.example" }))).status, 200);
  assert.equal(sent.length, 0);

  const signup = await owner.call("POST", "/essai/api/signup", signupBody());
  assert.equal(signup.status, 200);
  assert.equal(signup.data.next, undefined, "the link only comes by e-mail");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "marie@example.com");
  const link = linkIn(sent[0]);
  assert.ok(link, "the e-mail holds the link");
  assert.ok(sent[0].html.includes("Ouvrir mon essai gratuit"));
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_trials")).rows[0].n, 0, "nothing before the link");
  assert.ok(!(await directory.query("SELECT password_hash FROM demo_signups WHERE email='marie@example.com'")).rows[0].password_hash.includes("Un-Mot"));

  const token = link.split("t=")[1];
  const confirm = await owner.call("POST", "/essai/api/confirm", { token });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.data.redirect, "/");
  assert.ok(owner.jar.sgo_trial && owner.jar.sgo_session, "the trial's cookie and the session");
  trialA = (await directory.query("SELECT * FROM demo_trials")).rows[0];
  assert.equal(trialA.company_name, "Dupont Électricité SA");
  assert.equal(Math.round((new Date(trialA.expires_at) - start) / DAY), 14);
  // The same link again: the trial is ready, sign in.
  const again = await browser().call("POST", "/essai/api/confirm", { token });
  assert.equal(again.status, 409);
  assert.equal(again.data.login, "/connexion");
  assert.equal((await directory.query("SELECT password_hash FROM demo_signups WHERE trial_id=$1", [trialA.id])).rows[0].password_hash, "");
});

test("the trial opens on the examples of the trade, under the company's name", async () => {
  const me = await owner.call("GET", "/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.data.profile.role, "admin");
  assert.equal(me.data.profile.company, "group");
  const state = await owner.call("GET", "/api/state");
  assert.equal(state.status, 200);
  const { data } = state.data;
  assert.deepEqual(
    data.companies.map((c) => c.name),
    ["Dupont Électricité SA", "Dupont Électricité SA"],
  );
  slotA = data.companies.find((c) => c.id !== "group").id;
  assert.equal(slotA, "electricite");
  assert.ok(data.projects.length >= 4 && data.clients.length >= 3 && data.invoices.length >= 2 && data.employees.length >= 2);
  assert.ok(data.clients.every((c) => !c.email || c.email.endsWith("@example.com")), "example addresses only");
  const config = await owner.call("GET", "/api/pro/config");
  assert.equal(config.data.companyName, "Dupont Électricité SA", "the name shown in the menu");
  const info = await owner.call("GET", "/api/demo/info");
  assert.equal(info.status, 200);
  assert.equal(info.data.admin, true);
  assert.equal(info.data.daysLeft, 14);
  assert.deepEqual(info.data.ai, { used: 0, limit: 2 });
  assert.deepEqual(info.data.users, { count: 1, limit: 3 });
  joinA = new URL(info.data.joinUrl).pathname;
  assert.match(joinA, /^\/essai\/rejoindre\/[a-z0-9]+$/);
  const status = await owner.call("GET", "/essai/api/status");
  assert.equal(status.data.company, "Dupont Électricité SA");
});

test("the owner opens the accounts of the team; the team signs in with the trial's link", async () => {
  const state = (await owner.call("GET", "/api/state")).data;
  const created = await owner.call("POST", "/api/state/users", {
    revision: state.revision,
    requestId: crypto.randomUUID(),
    payload: { role: "employee", email: "marco@example.com", password: "Employe-Mot-De-Passe", name: "Marco Silva", company: slotA, isEmployee: "yes", employeeId: "e1" },
  });
  assert.equal(created.status, 200, created.text);
  assert.equal((await employee.call("GET", "/essai/rejoindre/inconnu12345")).location, "/essai?lien=invalide");
  const join = await employee.call("GET", joinA);
  assert.equal(join.location, "/connexion");
  assert.ok(employee.jar.sgo_trial);
  assert.equal((await employee.call("POST", "/api/auth/login", { email: "marco@example.com", password: "mauvais-mot-de-passe" })).status, 401);
  const login = await employee.call("POST", "/api/auth/login", { email: "marco@example.com", password: "Employe-Mot-De-Passe" });
  assert.equal(login.status, 200, login.text);
  const info = await employee.call("GET", "/api/demo/info");
  assert.equal(info.data.admin, false);
  assert.ok(!info.data.joinUrl, "the link is the owner's");
  assert.equal((await employee.call("POST", "/api/demo/reset", { confirm: true })).status, 403);
  assert.equal((await employee.call("POST", "/api/demo/delete", { confirm: true })).status, 403);
  // From another computer, without the trial's cookie: the account leads to its trial.
  const elsewhere = browser();
  assert.equal((await elsewhere.call("POST", "/api/auth/login", { email: "marie@example.com", password: "Un-Mot-De-Passe-Long" })).status, 200);
  assert.ok(elsewhere.jar.sgo_trial);
  assert.equal((await elsewhere.call("GET", "/api/auth/me")).data.profile.email, "marie@example.com");
  assert.equal((await browser().call("POST", "/api/auth/login", { email: "personne@example.com", password: "Un-Mot-De-Passe-Long" })).status, 401);
  // The trial's limit of accounts.
  const now = (await owner.call("GET", "/api/state")).data;
  const third = await owner.call("POST", "/api/state/users", {
    revision: now.revision,
    requestId: crypto.randomUUID(),
    payload: { role: "manager", email: "julie@example.com", password: "Encore-Un-Mot-De-Passe", name: "Julie Favre", company: slotA },
  });
  assert.equal(third.status, 200, third.text);
  const fourth = await owner.call("POST", "/api/state/users", {
    revision: third.data.revision,
    requestId: crypto.randomUUID(),
    payload: { role: "manager", email: "pedro@example.com", password: "Encore-Un-Mot-De-Passe", name: "Pedro Costa", company: slotA },
  });
  assert.equal(fourth.status, 403);
  assert.match(fourth.data.error, /limité à 3 comptes/);
});

test("each company has its own database: no way into another trial", async () => {
  const { b } = await openTrial({ company: "Martin Solaire Sàrl", trade: "solaire", name: "Paul Martin", email: "paul@example.com" });
  const state = (await b.call("GET", "/api/state")).data.data;
  assert.equal(state.companies[0].name, "Martin Solaire Sàrl");
  assert.ok(state.companies.some((c) => c.id === "solar"));
  assert.equal(dbs.size, 2);
  // The session of trial A with the cookie of trial B (and the other way round): refused.
  const mixed = browser();
  mixed.jar.sgo_trial = b.jar.sgo_trial;
  mixed.jar.sgo_session = owner.jar.sgo_session;
  assert.equal((await mixed.call("GET", "/api/state")).status, 401);
  mixed.jar.sgo_trial = owner.jar.sgo_trial;
  mixed.jar.sgo_session = b.jar.sgo_session;
  assert.equal((await mixed.call("GET", "/api/state")).status, 401);
  // A trial's cookie cannot be made up.
  const forged = browser();
  forged.jar.sgo_trial = trialA.id + ".bad-signature";
  forged.jar.sgo_session = owner.jar.sgo_session;
  assert.equal((await forged.call("GET", "/api/state")).status, 401);
  // A second sign-up with the address of an open trial: the same answer, an e-mail to sign in.
  const before = sent.length;
  const again = await browser().call("POST", "/essai/api/signup", signupBody({ email: "paul@example.com" }));
  assert.equal(again.status, 200);
  assert.equal(again.data.next, undefined);
  assert.match(sent[before].subject, /déjà ouvert/);
  assert.ok(!linkIn(sent[before]), "no new trial");
  other.jar.sgo_trial = b.jar.sgo_trial;
  other.jar.sgo_session = b.jar.sgo_session;
});

test("nothing leaves the trial: e-mails simulated, WhatsApp, mailbox, telephone, webhooks off", async () => {
  const state = (await owner.call("GET", "/api/state")).data.data;
  const invoice = state.invoices.find((i) => i.status !== "Brouillon");
  assert.ok(invoice, "an issued example invoice");
  const mail = await owner.call("POST", "/api/mail/finance/invoices/" + encodeURIComponent(invoice.id), { to: "client@example.com" });
  assert.equal(mail.status, 200, mail.text);
  assert.equal(mail.data.from, "essai@example.com");
  assert.equal((await owner.call("GET", "/api/whatsapp/chats")).status, 403);
  assert.equal((await owner.call("POST", "/api/webmail/send", { to: "x@example.com" })).status, 403);
  assert.equal((await owner.call("GET", "/api/server-health")).status, 403);
  assert.equal((await owner.call("POST", "/api/phone/sms", { to: "+41790000000", text: "x" })).status, 403);
  // What the application asks at start: a quiet answer, no error in the browser.
  assert.deepEqual((await owner.call("GET", "/api/webmail/status")).data.mailboxes, []);
  assert.equal((await owner.call("GET", "/api/whatsapp/status")).data.access, false);
  assert.equal((await owner.call("GET", "/api/phone/me")).data.access, false);
  const hook = await owner.call("POST", "/api/operations/webhooks", { name: "x", url: "https://example.com/hook", eventTypes: ["invoice.issued"] });
  assert.equal(hook.status, 403);
});

test("the AI answers a limited number of requests a day for the whole company", async () => {
  const ask = (b) => b.call("POST", "/api/operations/p3/assistant", { question: "Quelles factures sont en retard ?" });
  const first = await ask(owner);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.mode, "ai");
  assert.equal((await ask(employee)).status, 200);
  const third = await ask(owner);
  assert.equal(third.status, 429);
  assert.match(third.data.error, /essai gratuit.*2 demandes par jour pour toute l.entreprise/);
  assert.equal((await ask(employee)).status, 429);
  assert.deepEqual((await owner.call("GET", "/api/demo/info")).data.ai, { used: 2, limit: 2 });
  // Another company's trial has its own count.
  assert.equal((await ask(other)).status, 200);
});

test("« Tout effacer » keeps the company and the team's accounts", async () => {
  assert.equal((await owner.call("POST", "/api/demo/reset", {})).status, 400, "a confirmation is needed");
  const reset = await owner.call("POST", "/api/demo/reset", { confirm: true });
  assert.equal(reset.status, 200, reset.text);
  const { data } = (await owner.call("GET", "/api/state")).data;
  assert.equal(data.companies[0].name, "Dupont Électricité SA");
  for (const key of ["projects", "clients", "invoices", "quotes", "planning", "stock"]) assert.equal((data[key] || []).length, 0, key);
  assert.deepEqual(
    data.employees.map((e) => e.id),
    ["e1"],
    "the employee with an account stays",
  );
  assert.equal((await employee.call("GET", "/api/auth/me")).status, 200, "the employee is still signed in");
  assert.equal((await owner.call("GET", "/api/auth/me")).status, 200);
  const julie = await browser().call("POST", "/api/auth/login", { email: "julie@example.com", password: "Encore-Un-Mot-De-Passe" });
  assert.equal(julie.status, 200, julie.text);
});

test("the owner deletes the trial: its database and its accounts are gone", async () => {
  const id = (await directory.query("SELECT id, db_name FROM demo_trials WHERE owner_email='paul@example.com'")).rows[0];
  const deleted = await other.call("POST", "/api/demo/delete", { confirm: true });
  assert.equal(deleted.status, 200, deleted.text);
  assert.equal(deleted.data.redirect, "/essai?supprime=1");
  assert.ok(!dbs.has(id.db_name));
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_trials WHERE id=$1", [id.id])).rows[0].n, 0);
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_accounts WHERE trial_id=$1", [id.id])).rows[0].n, 0);
  assert.equal((await other.call("GET", "/api/state")).status, 401);
  assert.equal((await browser().call("POST", "/api/auth/login", { email: "paul@example.com", password: "Un-Mot-De-Passe-Long" })).status, 401);
});

test("sign-ups from one connection are limited each day", async () => {
  const done = (await directory.query("SELECT COUNT(*)::int AS n FROM demo_signups")).rows[0].n;
  for (let i = done; i < 5; i++) assert.equal((await browser().call("POST", "/essai/api/signup", signupBody({ email: `n${i}@example.com` }))).status, 200);
  const refused = await browser().call("POST", "/essai/api/signup", signupBody({ email: "encore@example.com" }));
  assert.equal(refused.status, 429);
});

test("a reminder before the end, then the trial is erased; forgotten databases too", async () => {
  await provider.create("sgo_trial_oublie123456");
  clock = start + 12.5 * DAY;
  const before = sent.length;
  const soon = await portal.cleanup();
  assert.equal(soon.reminded, 1);
  assert.equal(sent[before].to, "marie@example.com");
  assert.match(sent[before].subject, /se termine bientôt/);
  assert.equal((await portal.cleanup()).reminded, 0, "one reminder only");
  assert.ok(!dbs.has("sgo_trial_oublie123456"));
  assert.equal((await owner.call("GET", "/api/demo/info")).data.daysLeft, 2);

  clock = start + 14 * DAY + 60000;
  assert.equal((await owner.call("GET", "/api/state")).status, 410);
  assert.equal((await owner.call("GET", "/essai/api/status")).data.expired, true);
  assert.equal((await browser().call("POST", "/api/auth/login", { email: "marie@example.com", password: "Un-Mot-De-Passe-Long" })).status, 410);
  const end = await portal.cleanup();
  assert.equal(end.deleted, 1);
  assert.equal(dbs.size, 0);
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_trials")).rows[0].n, 0);
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_accounts")).rows[0].n, 0);
  assert.equal((await directory.query("SELECT COUNT(*)::int AS n FROM demo_signups")).rows[0].n, 0, "the sign-ups are erased too");
  assert.equal((await owner.call("GET", "/")).location, "/essai");
});

test("the trial uses a neutral logo everywhere", () => {
  const { logoPath } = require("../finance-pdf");
  assert.equal(logoPath("electricite"), path.join(__dirname, "..", "demo", "logos", "default.png"));
  assert.equal(logoPath("electricite", "email"), path.join(__dirname, "..", "demo", "logos", "default.png"));
});
