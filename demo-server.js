"use strict";
// Myri: the application offered to other companies — the free trial, then the companies that rent
// it — at its own address (for example essai.votre-domaine.ch), run as its own process, with its own
// database server, next to the group's own application (« Sousa Group One ») and never inside it:
//   node demo-server.js        (deploy/myri/docker-compose.yml, apart from the real application)
// Each company is a « space »: its own database, the modules chosen for it, and, for the companies
// that pay (formula « client »), their own name and logo instead of Myri's. The owner manages the
// spaces in the console (/console, DEMO_CONSOLE_PASSWORD).
// Anyone can open a trial: the company's name and trade, a name, an e-mail address, a password, a
// robot check (Cloudflare Turnstile) and the link received by e-mail. Each company then gets its
// own PostgreSQL database on the trial server (« demo-db »), filled with examples of its trade. The
// person who signed up is its administrator: they create the accounts of their team themselves
// (Administration → Comptes) with the passwords they choose, then share « Inviter mon équipe ».
// Nothing leaves a trial: no e-mail, SMS, WhatsApp or call, no webhook; the AI answers
// DEMO_AI_DAILY requests a day for the whole company. A trial ends after DEMO_TRIAL_DAYS days: a
// reminder by e-mail two days before, then its database is deleted.
//
// Settings (environment of the « demo » service):
//   DEMO_DATABASE_URL  directory of the trials on the trial server; its user creates and deletes
//                      the databases of the trials (CREATEDB)
//   JWT_SECRET         32+ characters, different from the real application's
//   DEMO_PUBLIC_URL    the public address, e.g. https://essai.votre-site.ch (links in e-mails)
//   DEMO_MAIL_HOST, DEMO_MAIL_PORT (465), DEMO_MAIL_USER, DEMO_MAIL_PASS, DEMO_MAIL_FROM
//                      the mailbox that sends the confirmation links and reminders, nothing else
//   TURNSTILE_SITE_KEY, TURNSTILE_SECRET   the robot check (Cloudflare Turnstile, free)
//   AI_API_URL, AI_API_KEY, AI_MODEL…     optional: the assistant of the trials
//   DEMO_TRIAL_DAYS (14), DEMO_AI_DAILY (20), DEMO_MAX_USERS (15), DEMO_MAX_TRIALS (100),
//   DEMO_SIGNUPS_PER_IP (3 a day), DEMO_BRAND (Myri), DEMO_CONTACT_EMAIL,
//   DEMO_LEGAL_NAME, DEMO_LEGAL_ADDRESS   who offers the trial (legal pages)
//   DEMO_CONSOLE_PASSWORD (12+ characters)   the owner's console (/console); without it, no console
//   DEMO_CLIENT_MAX_USERS (50)              accounts of a company with the formula « client »
//   DEMO_EMAIL_CHECK=off, DEMO_CAPTCHA=off  only to try it on one's own computer
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Only these settings reach the trial spaces: no mailbox, phone, WhatsApp, storage, push or
// backup settings of any kind, whatever the container was given by mistake.
const KEPT_ENV =
  /^(PATH|HOME|HOSTNAME|NODE_ENV|NODE_OPTIONS|TZ|LANG|LC_ALL|PORT|JWT_SECRET|PGSSL|COOKIE_SECURE|DEMO_[A-Z0-9_]+|TURNSTILE_SITE_KEY|TURNSTILE_SECRET|AI_API_URL|AI_API_KEY|OPENAI_API_KEY|AI_MODEL|AI_FALLBACK_MODEL|AI_REASONING_EFFORT)$/;
function demoEnvironment(env = process.env) {
  for (const key of Object.keys(env)) if (!KEPT_ENV.test(key)) delete env[key];
  // Only for Docker (the database's password is in DEMO_DATABASE_URL, the tunnel is its own container).
  delete env.DEMO_POSTGRES_PASSWORD;
  delete env.DEMO_TUNNEL_TOKEN;
  const config = demoConfig(env);
  // Kept by the portal only (config), never in the environment of the spaces' code.
  delete env.DEMO_CONSOLE_PASSWORD;
  Object.assign(env, {
    SGO_DEMO: "true",
    // The name the server writes in e-mails, notifications and documents (platform.js).
    APP_NAME: config.brand,
    PHONE_DISABLED: "true",
    AI_DAILY_LIMIT: String(config.aiDaily),
    AI_DAILY_LIMIT_TOTAL: String(config.aiDaily),
    SGO_LOGO_DIR: path.join(__dirname, "demo", "logos"),
    MAIL_FROM_NAME: config.brand,
  });
  return config;
}

// Outgoing requests of the trial process: only the AI provider and the robot check.
function guardOutgoing(env = process.env) {
  const allowed = new Set(["challenges.cloudflare.com"]);
  try {
    if (env.AI_API_URL) allowed.add(new URL(env.AI_API_URL).hostname.toLowerCase());
  } catch {
    /* no AI */
  }
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    let host = "";
    try {
      host = new URL(typeof input === "string" || input instanceof URL ? input : input.url).hostname.toLowerCase();
    } catch {
      /* refused below */
    }
    if (!allowed.has(host)) return Promise.reject(Object.assign(new Error("Sortie bloquée pendant l'essai gratuit."), { code: "DEMO_BLOCKED" }));
    return original(input, init);
  };
  return allowed;
}

const int = (value, fallback, min = 1) => {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
};
function demoConfig(env = process.env) {
  const publicUrl = String(env.DEMO_PUBLIC_URL || "").replace(/\/+$/, "");
  return {
    trialDays: int(env.DEMO_TRIAL_DAYS, 14),
    warnDays: 2,
    aiDaily: int(env.DEMO_AI_DAILY, 20, 0),
    maxUsers: int(env.DEMO_MAX_USERS, 15),
    maxTrials: int(env.DEMO_MAX_TRIALS, 100),
    maxOpen: int(env.DEMO_MAX_OPEN, 40),
    signupsPerIp: int(env.DEMO_SIGNUPS_PER_IP, 3),
    brand: String(env.DEMO_BRAND || "Myri").replace(/[<>"\r\n]/g, "").trim().slice(0, 60) || "Myri",
    clientMaxUsers: int(env.DEMO_CLIENT_MAX_USERS, 50),
    consolePassword: String(env.DEMO_CONSOLE_PASSWORD || "").length >= 12 ? String(env.DEMO_CONSOLE_PASSWORD) : "",
    contact: /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(env.DEMO_CONTACT_EMAIL || "") ? env.DEMO_CONTACT_EMAIL.trim() : "",
    // Who offers the trial, on the legal pages (the company's legal name and postal address).
    legalName: String(env.DEMO_LEGAL_NAME || "").replace(/[\r\n]/g, " ").trim().slice(0, 160),
    legalAddress: String(env.DEMO_LEGAL_ADDRESS || "").replace(/[\r\n]/g, " ").trim().slice(0, 200),
    publicUrl,
    emailCheck: env.DEMO_EMAIL_CHECK !== "off",
    captcha: env.DEMO_CAPTCHA !== "off",
    siteKey: String(env.TURNSTILE_SITE_KEY || "").trim(),
    captchaSecret: String(env.TURNSTILE_SECRET || "").trim(),
    cookieSecure: env.COOKIE_SECURE === "true" || publicUrl.startsWith("https://"),
    secret:
      String(env.DEMO_SECRET || "").length >= 32
        ? env.DEMO_SECRET
        : crypto.createHmac("sha256", String(env.JWT_SECRET || "")).update("sgo-demo-trial-cookie").digest("hex"),
  };
}

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { migrate, loadState } = require("./db");
const D = require("./domain");
const { TRADES, trialState, writeState } = require("./demo-seed");
const Platform = require("./platform");

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const DAY = 864e5;
const TRIAL_COOKIE = "sgo_trial";
const SESSION_COOKIE = "sgo_session";
// The version of the database schema: a trial created before an update is migrated on its next visit.
const MIGRATION_KEY = crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "db.js"))).digest("hex").slice(0, 16);
const ASSETS = path.join(__dirname, "demo");
// The columns of a space kept in memory: everything but the logo itself.
const ROW =
  "id,db_name,company_name,trade,owner_name,owner_email,join_code,created_at,expires_at,warned_at,ready_at,last_seen_at,migrated_key,plan,modules,max_users,brand_name,brand_logo_type,brand_version";
const VERSION = (fs.readFileSync(path.join(__dirname, "index.html"), "utf8").match(/app\.js\?v=([\w-]+)/) || [])[1] || "1";
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const PAGE_CSP =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
// What a trial cannot open: these need a real mailbox, phone or line, or concern the server itself.
const BLOCKED = [
  [/^\/api\/webmail(\/|$)/, "La boîte mail"],
  [/^\/api\/whatsapp(\/|$)/, "WhatsApp"],
  [/^\/api\/phone(\/|$)/, "Le téléphone et les SMS"],
  [/^\/api\/server-health(\/|$)/, "L’état du serveur"],
];
// Tables kept by « Tout effacer »: the accounts and their security, the AI counter of the day.
const KEPT_TABLES = new Set([
  "users",
  "user_sessions",
  "user_recovery_codes",
  "user_passkeys",
  "schema_migrations",
  "ai_usage",
  "p2_permission_overrides",
  "pro_user_permissions",
  "pro_role_templates",
  "pro_workspace_settings",
  "app_state",
]);
// What the screens of these features ask when they open: « not available », without an error.
const UNAVAILABLE = {
  "/api/webmail/status": { mailboxes: [], canManage: false, demo: true },
  "/api/whatsapp/status": { access: false, demo: true },
  "/api/phone/me": { access: false, demo: true },
};

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const randomId = (length) => {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(crypto.randomBytes(length), (b) => alphabet[b % alphabet.length]).join("");
};
const initials = (name) =>
  String(name)
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((n) => n[0] || "")
    .join("")
    .toUpperCase()
    .slice(0, 8) || "ES";
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
}
function clean(value, max) {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length >= 2 && text.length <= max ? text : "";
}
const daysLeft = (row, now) => Math.max(0, Math.ceil((new Date(row.expires_at).getTime() - now) / DAY));
class PortalError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// The databases of the trials on the trial server, by name: sgo_trial_<id>.
function pgProvider(directoryUrl, { ssl = process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false } } = {}) {
  const { Pool } = require("pg");
  const directory = new Pool({ connectionString: directoryUrl, ssl, max: 5 });
  // A connection cut by the database server (restart, a trial's database dropped) must not stop the portal.
  directory.on("error", (error) => console.warn("demo: directory connection lost:", error.code || error.message));
  const urlFor = (name) => {
    const url = new URL(directoryUrl);
    url.pathname = "/" + name;
    return url.toString();
  };
  const check = (name) => {
    if (!/^sgo_trial_[a-z0-9]{8,32}$/.test(name)) throw new Error("Nom de base d'essai invalide.");
    return name;
  };
  return {
    directory,
    create: async (name) => void (await directory.query(`CREATE DATABASE "${check(name)}"`)),
    open: async (name) => {
      const pool = new Pool({ connectionString: urlFor(check(name)), ssl, max: 3, idleTimeoutMillis: 30000 });
      pool.on("error", () => {});
      return pool;
    },
    close: async (db) => db.end().catch(() => {}),
    drop: async (name) => void (await directory.query(`DROP DATABASE IF EXISTS "${check(name)}" WITH (FORCE)`)),
    list: async () => (await directory.query("SELECT datname FROM pg_database WHERE datname LIKE 'sgo\\_trial\\_%'")).rows.map((r) => r.datname),
    end: () => directory.end(),
  };
}

// The mailbox of the trial space (confirmation links and reminders only).
function smtpMailer(env = process.env) {
  if (!env.DEMO_MAIL_HOST || !env.DEMO_MAIL_USER || !env.DEMO_MAIL_PASS) return null;
  const nodemailer = require("nodemailer");
  const port = int(env.DEMO_MAIL_PORT, 465);
  const transport = nodemailer.createTransport({
    host: env.DEMO_MAIL_HOST,
    port,
    secure: port === 465,
    auth: { user: env.DEMO_MAIL_USER, pass: env.DEMO_MAIL_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  const from = EMAIL.test(env.DEMO_MAIL_FROM || "") ? env.DEMO_MAIL_FROM.trim() : env.DEMO_MAIL_USER;
  return async ({ to, subject, text, html }) => {
    await transport.sendMail({ from: { name: demoConfig(env).brand, address: from }, to, subject, text, html });
  };
}

async function turnstileCheck(secret, token, ip) {
  if (!secret || !token) return false;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: String(token).slice(0, 2048), remoteip: String(ip || "") }),
      signal: AbortSignal.timeout(8000),
    });
    return !!(await response.json())?.success;
  } catch {
    return false;
  }
}

async function migrateDirectory(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS demo_trials(
    id TEXT PRIMARY KEY,
    db_name TEXT UNIQUE NOT NULL,
    company_name TEXT NOT NULL,
    trade TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    join_code TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    warned_at TIMESTAMPTZ,
    ready_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ,
    migrated_key TEXT
  )`);
  await db.query(`CREATE TABLE IF NOT EXISTS demo_signups(
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    company_name TEXT NOT NULL,
    trade TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    ip_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    trial_id TEXT
  )`);
  await db.query("CREATE INDEX IF NOT EXISTS demo_signups_ip_idx ON demo_signups(ip_hash,created_at)");
  await db.query(`CREATE TABLE IF NOT EXISTS demo_accounts(email TEXT PRIMARY KEY, trial_id TEXT NOT NULL)`);
  await db.query("CREATE INDEX IF NOT EXISTS demo_accounts_trial_idx ON demo_accounts(trial_id)");
  // Myri: the formula of each space (« trial » or « client »), its modules (NULL: those of the
  // trial, chosen in the console), its number of accounts, and the name and logo of a client.
  for (const column of [
    "plan TEXT NOT NULL DEFAULT 'trial'",
    "modules TEXT[]",
    "max_users INT",
    "brand_name TEXT",
    "brand_logo BYTEA",
    "brand_logo_type TEXT",
    "brand_version INT NOT NULL DEFAULT 0",
  ])
    await db.query(`ALTER TABLE demo_trials ADD COLUMN IF NOT EXISTS ${column}`);
  await db.query(`CREATE TABLE IF NOT EXISTS demo_settings(key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}

function createDemoServer({
  provider,
  directory = provider.directory,
  config = demoConfig(),
  mailer = smtpMailer(),
  verifyCaptcha = (token, ip) => turnstileCheck(config.captchaSecret, token, ip),
  createApp = require("./server").createApp,
  now = () => Date.now(),
  log = console,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const live = new Map(); // trial id → { row, db, app, auth, used, checked }
  const ipKey = (req) => sha256(config.secret + "|" + String(req.ip || req.socket?.remoteAddress || ""));
  const link = (req, pathname) => (config.publicUrl || `${req.protocol}://${req.get("host")}`) + pathname;

  // --- Signed cookie of the trial opened in this browser ------------------------------------
  const signature = (id) => crypto.createHmac("sha256", config.secret).update("trial:" + id).digest("base64url").slice(0, 32);
  function trialFromCookie(req) {
    const value = cookies(req)[TRIAL_COOKIE] || "";
    const [id, sig] = value.split(".");
    if (!id || !sig || !/^[a-z0-9]{8,32}$/.test(id)) return "";
    const expected = Buffer.from(signature(id)),
      given = Buffer.from(sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? id : "";
  }
  const cookieOptions = (req, maxAge) => ({
    httpOnly: true,
    secure: config.cookieSecure || !!req.secure,
    sameSite: "lax",
    path: "/",
    ...(maxAge ? { maxAge } : {}),
  });
  const setTrialCookie = (req, res, row) =>
    res.cookie(TRIAL_COOKIE, row.id + "." + signature(row.id), cookieOptions(req, Math.max(DAY, new Date(row.expires_at).getTime() - now() + 7 * DAY)));
  function forget(req, res) {
    res.clearCookie(TRIAL_COOKIE, cookieOptions(req));
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions(req), sameSite: "strict" });
  }

  // --- The trials: their row in the directory, their database and their application ----------
  // Trials being deleted: no request opens them again meanwhile.
  const closing = new Set();
  async function trialRow(id) {
    if (!id || closing.has(id)) return null;
    const entry = live.get(id);
    if (entry && now() - entry.checked < 30000) return entry.row;
    const row = (await directory.query(`SELECT ${ROW} FROM demo_trials WHERE id=$1 AND ready_at IS NOT NULL`, [id])).rows[0] || null;
    if (entry) {
      if (row) {
        entry.row = row;
        entry.checked = now();
      } else await closeTrial(id);
    }
    return row;
  }
  // --- Myri: the modules of the trial, and what each space uses --------------------------------
  let trialModulesCache = null;
  async function trialModules() {
    if (trialModulesCache && now() - trialModulesCache.at < 30000) return trialModulesCache.modules;
    const value = (await directory.query("SELECT value FROM demo_settings WHERE key='trial_modules'")).rows[0]?.value;
    const modules = Array.isArray(value) ? Platform.normalizeModules(value) : Platform.OFFERED;
    trialModulesCache = { at: now(), modules };
    return modules;
  }
  const isClient = (row) => row?.plan === "client";
  // The name shown in a space: a client's own, else the product's.
  const brandOf = (row) => (isClient(row) ? row.brand_name || row.company_name : config.brand);
  const maxUsersOf = (row) => row?.max_users || (isClient(row) ? config.clientMaxUsers : config.maxUsers);
  async function spaceSettings(row) {
    return { name: brandOf(row), modules: Array.isArray(row.modules) ? Platform.normalizeModules(row.modules) : await trialModules() };
  }
  const endedMessage = (row) =>
    isClient(row)
      ? "L’accès de votre entreprise est suspendu. Contactez-nous pour le rétablir."
      : "Cet essai gratuit est terminé. Vous pouvez en ouvrir un nouveau sur la page d’inscription.";
  const appOf = async (row, db) => createApp(db, { platform: await spaceSettings(row) });
  // After a change in the console: the next requests of the space use its new settings.
  async function refreshSpace(id) {
    const entry = live.get(id);
    if (!entry) return;
    const row = (await directory.query(`SELECT ${ROW} FROM demo_trials WHERE id=$1 AND ready_at IS NOT NULL`, [id])).rows[0];
    if (!row) return closeTrial(id);
    entry.row = row;
    entry.checked = now();
    entry.app = await appOf(row, entry.db);
  }

  const opening = new Map();
  async function openTrial(row) {
    const entry = live.get(row.id);
    if (entry) {
      entry.used = now();
      return entry;
    }
    if (opening.has(row.id)) return opening.get(row.id);
    const work = (async () => {
      const db = await provider.open(row.db_name);
      try {
        if (row.migrated_key !== MIGRATION_KEY) {
          await migrate(db);
          await directory.query("UPDATE demo_trials SET migrated_key=$1 WHERE id=$2", [MIGRATION_KEY, row.id]);
        }
      } catch (error) {
        await provider.close(db);
        throw error;
      }
      const opened = { row, db, app: await appOf(row, db), auth: require("./auth-middleware").auth(db), used: now(), checked: now() };
      live.set(row.id, opened);
      evict();
      return opened;
    })().finally(() => opening.delete(row.id));
    opening.set(row.id, work);
    return work;
  }
  async function closeTrial(id) {
    const entry = live.get(id);
    live.delete(id);
    if (entry) await provider.close(entry.db);
  }
  // Least recently used trials are closed beyond DEMO_MAX_OPEN; none used in the last minute.
  function evict() {
    if (live.size <= config.maxOpen) return;
    const idle = [...live.entries()].filter(([, e]) => now() - e.used > 60000).sort((a, b) => a[1].used - b[1].used);
    for (const [id] of idle.slice(0, live.size - config.maxOpen)) closeTrial(id).catch(() => {});
  }
  const sweep = setInterval(() => {
    for (const [id, entry] of live) if (now() - entry.used > 10 * 60000) closeTrial(id).catch(() => {});
  }, 60000);
  sweep.unref?.();

  async function activeTrialFor(email) {
    return (
      (
        await directory.query(
          `SELECT ${ROW.replace(/(^|,)\s*/g, "$1t.")} FROM demo_accounts a JOIN demo_trials t ON t.id=a.trial_id WHERE a.email=$1 AND t.ready_at IS NOT NULL`,
          [email],
        )
      ).rows[0] || null
    );
  }
  async function countTrials() {
    return (await directory.query("SELECT COUNT(*)::int AS n FROM demo_trials")).rows[0].n;
  }
  // The e-mail addresses of a trial's accounts, so that people can sign in from the common page.
  async function syncAccounts(entry) {
    const emails = (
      await entry.db.query("SELECT DISTINCT lower(email) AS email FROM users WHERE deleted_at IS NULL AND disabled=false")
    ).rows.map((r) => r.email);
    await directory.query("DELETE FROM demo_accounts WHERE trial_id=$1 AND NOT (email=ANY($2::text[]))", [entry.row.id, emails]);
    for (const email of emails)
      await directory.query("INSERT INTO demo_accounts(email,trial_id) VALUES($1,$2) ON CONFLICT(email) DO NOTHING", [email, entry.row.id]);
  }

  async function createTrial({ company, trade, ownerName, email, passwordHash }) {
    const id = randomId(12),
      dbName = "sgo_trial_" + id,
      expires = new Date(now() + config.trialDays * DAY);
    await directory.query(
      `INSERT INTO demo_trials(id,db_name,company_name,trade,owner_name,owner_email,join_code,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, dbName, company, trade, ownerName, email, randomId(14), expires],
    );
    let db = null;
    try {
      await provider.create(dbName);
      db = await provider.open(dbName);
      await migrate(db);
      const owner = (
        await db.query(
          "INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES($1,$2,'admin',$3,$4,'group') RETURNING *",
          [email, passwordHash, ownerName, initials(ownerName)],
        )
      ).rows[0];
      await writeState(db, trialState({ trade, companyName: company, ownerId: owner.id, ownerEmail: email, from: now() }), email);
      // The name shown at the top of the menu and in the window's title.
      await require("./pro-routes").ensureSchema(db);
      await db.query("UPDATE pro_workspace_settings SET company_name=$1,tenant_key=$2,logo_url='/brand/logo' WHERE id=1", [company, "essai-" + id]);
      const row = (
        await directory.query(`UPDATE demo_trials SET ready_at=NOW(),migrated_key=$1,modules=$3 WHERE id=$2 RETURNING ${ROW}`, [MIGRATION_KEY, id, null])
      ).rows[0];
      await directory.query(
        "INSERT INTO demo_accounts(email,trial_id) VALUES($1,$2) ON CONFLICT(email) DO UPDATE SET trial_id=EXCLUDED.trial_id",
        [email, id],
      );
      live.set(id, { row, db, app: await appOf(row, db), auth: require("./auth-middleware").auth(db), used: now(), checked: now() });
      evict();
      return { row, owner, db };
    } catch (error) {
      if (db) await provider.close(db);
      await provider.drop(dbName).catch(() => {});
      await directory.query("DELETE FROM demo_trials WHERE id=$1", [id]).catch(() => {});
      throw error;
    }
  }
  async function deleteTrial(row) {
    closing.add(row.id);
    try {
      // Not ready any more: if anything below fails, the hourly cleanup finishes the job.
      await directory.query("UPDATE demo_trials SET ready_at=NULL WHERE id=$1", [row.id]);
      await opening.get(row.id)?.catch(() => {});
      await closeTrial(row.id);
      await provider.drop(row.db_name);
      await directory.query("DELETE FROM demo_accounts WHERE trial_id=$1", [row.id]);
      await directory.query("UPDATE demo_signups SET trial_id=NULL WHERE trial_id=$1", [row.id]);
      await directory.query("DELETE FROM demo_trials WHERE id=$1", [row.id]);
    } finally {
      closing.delete(row.id);
    }
  }
  // « Tout effacer et commencer avec mes données »: everything but the accounts and the company.
  async function resetTrial(entry, user) {
    const { data } = await loadState(entry.db);
    const tables = (await entry.db.query("SELECT tablename FROM pg_tables WHERE schemaname=current_schema()")).rows
      .map((r) => r.tablename)
      .filter((t) => !KEPT_TABLES.has(t));
    if (tables.length) await entry.db.query(`TRUNCATE ${tables.map((t) => '"' + t.replace(/"/g, '""') + '"').join(",")} RESTART IDENTITY CASCADE`);
    // The people who have an account stay on the team (their account needs their record).
    const linked = (
      await entry.db.query("SELECT DISTINCT employee_id FROM users WHERE employee_id IS NOT NULL AND NOT disabled AND deleted_at IS NULL AND role<>'client'")
    ).rows.map((r) => String(r.employee_id));
    const fresh = D.emptyState();
    fresh.companies = data.companies;
    fresh.employees = (data.employees || []).filter((e) => linked.includes(String(e.id)) && !e.deletedAt);
    await writeState(entry.db, fresh, user.email);
    await entry.db.query("UPDATE users SET client_id=NULL");
    await entry.db.query("UPDATE users SET employee_id=NULL WHERE employee_id IS NOT NULL AND NOT (employee_id = ANY($1::text[]))", [
      fresh.employees.map((e) => String(e.id)),
    ]);
    // The accounts of example clients have no client any more.
    await entry.db.query("UPDATE users SET disabled=true,session_version=session_version+1 WHERE role='client'");
    await syncAccounts(entry);
    // A fresh application for the next request: nothing kept in memory from the examples.
    await closeTrial(entry.row.id);
  }
  async function issueSession(db, req, res, user) {
    const sid = crypto.randomUUID();
    const token = jwt.sign({ sv: user.session_version, sid }, process.env.JWT_SECRET, {
      subject: String(user.id),
      expiresIn: "8h",
      issuer: "sousa-group-one",
      audience: "sgo-web",
      algorithm: "HS256",
    });
    const agent = String(req.headers["user-agent"] || "").slice(0, 500),
      ip = String(req.ip || "").slice(0, 120);
    await db.query("INSERT INTO user_sessions(id,user_id,user_agent,ip) VALUES($1,$2,$3,$4)", [sid, user.id, agent, ip]);
    await db.query("UPDATE users SET last_login_at=NOW(),last_login_ip=$1,last_login_agent=$2 WHERE id=$3", [ip, agent, user.id]);
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions(req, 8 * 3600 * 1000), sameSite: "strict" });
  }

  async function send(message) {
    if (!mailer) throw new PortalError("L’inscription est momentanément indisponible. Réessayez plus tard.", 503);
    await mailer(message);
  }
  function mail(lines, button) {
    const text = lines.join("\n\n") + (button ? `\n\n${button.label} : ${button.url}` : "") + `\n\n— ${config.brand}`;
    const html =
      `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d2329;max-width:560px">` +
      lines.map((l) => `<p>${esc(l)}</p>`).join("") +
      (button
        ? `<p><a href="${esc(button.url)}" style="display:inline-block;background:#111;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">${esc(button.label)}</a></p><p style="font-size:13px;color:#59636c">${esc(button.url)}</p>`
        : "") +
      `<p style="color:#59636c">— ${esc(config.brand)}</p></div>`;
    return { text, html };
  }

  // --- Pages of the trial space ---------------------------------------------------------------
  const templates = new Map();
  function page(file, values = {}) {
    if (!templates.has(file) || process.env.NODE_ENV !== "production") templates.set(file, fs.readFileSync(path.join(ASSETS, file), "utf8"));
    const all = {
      BRAND: esc(config.brand),
      DAYS: String(config.trialDays),
      AI_DAILY: String(config.aiDaily),
      MAX_USERS: String(config.maxUsers),
      CONTACT: config.contact ? `<a href="mailto:${esc(config.contact)}">${esc(config.contact)}</a>` : "l’adresse indiquée sur notre site",
      LEGAL: esc(config.legalName || config.brand) + (config.legalAddress ? ", " + esc(config.legalAddress) : ""),
      V: VERSION,
      ...values,
    };
    return templates.get(file).replace(/\{\{([A-Z_]+)\}\}/g, (m, key) => all[key] ?? "");
  }
  const sendPage = (res, html, { csp = PAGE_CSP, index = false } = {}) =>
    res
      .set({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "Content-Security-Policy": csp,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        ...(index ? {} : { "X-Robots-Tag": "noindex, nofollow" }),
        ...(config.cookieSecure ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
      })
      .send(html);
  // The application's page of a space: its name and logo (Myri's, or a client's own), the banner of
  // the trial, nothing of the group's own application.
  let indexHtml = null;
  function appPage(row) {
    if (!indexHtml || process.env.NODE_ENV !== "production")
      indexHtml = fs
        .readFileSync(path.join(__dirname, "index.html"), "utf8")
        .replace(
          "</head>",
          `    <link rel="stylesheet" href="/demo/demo.css?v=${VERSION}" />\n    <script src="/demo/demo-banner.js?v=${VERSION}" defer></script>\n  </head>`,
        )
        // The group's companies, in the page's source too.
        .replace(/\s*<div class="login-companies"[\s\S]*?<\/div>/, "");
    const name = brandOf(row),
      client = isClient(row),
      e = esc(name),
      version = row?.brand_version || 0,
      logo = `/brand/logo?v=${version}`;
    return indexHtml
      .replace(/<title>[^<]*<\/title>/, `<title>${e}</title>`)
      .replace(/\/assets\/logos\/group\.png\?v=group-\d+/g, logo)
      .replace(/manifest\.webmanifest\?v=[\w-]+/, `manifest.webmanifest?v=${VERSION}-${version}`)
      .replace(/(class="(?:brand-logo|login-logo)"\s+src=")\/assets\/logos\/group\.png("\s+alt=")[^"]*"/g, `$1${logo}$2${e}"`)
      .replace(/(id="activeCompanyLogo"[^>]*?src=")\/assets\/logos\/group\.png("[^>]*?alt=")[^"]*"/, `$1${logo}$2${e}"`)
      .replace(/<div><b>Sousa Group<\/b><span>ONE<\/span><\/div>/g, `<div><b>${e}</b>${client ? "" : "<span>ESSAI</span>"}</div>`)
      .replace(/<p class="eyebrow">SOUSA GROUP ONE<\/p>/g, `<p class="eyebrow">${esc(name.toUpperCase())}</p>`)
      .replace(/<span class="pill">GESTION DU GROUPE<\/span>/, `<span class="pill">${client ? esc(name.toUpperCase()) : "ESSAI GRATUIT"}</span>`)
      .replace(/<h1>Tout votre groupe\.<br \/><span>Un seul espace\.<\/span><\/h1>/, "<h1>Toute votre entreprise.<br /><span>Un seul espace.</span></h1>")
      .replace(/(<div class="hero">[\s\S]*?<p>)[\s\S]*?(<\/p>)/, "$1Devis, chantiers, planning, heures et factures, au même endroit.$2")
      .replace("contactez l’administrateur du groupe.", "contactez l’administrateur de votre entreprise.");
  }

  // --- Limits of the portal itself ---------------------------------------------------------------
  const buckets = new Map();
  function limited(kind, max, windowMs = 10 * 60000) {
    return (req, res, next) => {
      const key = kind + "|" + (req.ip || ""),
        t = now(),
        bucket = buckets.get(key) || { at: t, n: 0 };
      if (t - bucket.at > windowMs) Object.assign(bucket, { at: t, n: 0 });
      bucket.n++;
      buckets.set(key, bucket);
      if (buckets.size > 20000) for (const [k, v] of buckets) if (t - v.at > windowMs) buckets.delete(k);
      if (bucket.n > max) return res.status(429).json({ error: "Trop de demandes. Réessayez dans quelques minutes." });
      next();
    };
  }
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const json = express.json({ limit: "20kb" });

  app.use((req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
    if (req.path.startsWith("/api")) res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
    next();
  });
  app.use(limited("all", 3000));
  app.get("/healthz", async (req, res) => {
    try {
      await directory.query("SELECT 1");
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.get("/readyz", (req, res) => res.status(404).json({ error: "Page introuvable." }));
  app.get("/robots.txt", (req, res) => res.type("text/plain").send("User-agent: *\nAllow: /essai\nDisallow: /\n"));

  // The sign-up page, the link of the e-mail, the team's link, the legal pages.
  app.get(["/essai", "/essai/"], (req, res) =>
    sendPage(
      res,
      page("essai.html", {
        TRADES: Object.entries(TRADES)
          .map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`)
          .join(""),
        SITE_KEY: esc(config.siteKey),
        TURNSTILE: config.captcha && config.siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : "",
      }),
      { index: true },
    ),
  );
  app.get("/essai/confirmer", (req, res) => sendPage(res, page("confirmer.html")));
  app.get(["/confidentialite", "/conditions"], (req, res) =>
    sendPage(res, page(req.path === "/conditions" ? "conditions.html" : "confidentialite.html"), { index: true }),
  );
  app.get(
    "/essai/rejoindre/:code",
    wrap(async (req, res) => {
      const row = /^[a-z0-9]{8,32}$/.test(req.params.code)
        ? (await directory.query(`SELECT ${ROW} FROM demo_trials WHERE join_code=$1 AND ready_at IS NOT NULL`, [req.params.code])).rows[0]
        : null;
      if (!row || new Date(row.expires_at).getTime() <= now()) return res.redirect(302, "/essai?lien=invalide");
      res.clearCookie(SESSION_COOKIE, { ...cookieOptions(req), sameSite: "strict" });
      setTrialCookie(req, res, row);
      res.redirect(302, "/connexion");
    }),
  );
  for (const file of ["demo.css", "essai.js", "demo-banner.js", "console.js"])
    app.get("/demo/" + file, (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(path.join(ASSETS, file));
    });
  // --- Name and logo of each space: Myri's, or a client's own (never the group's companies') ---
  const MYRI_LOGO = path.join(ASSETS, "myri-logo.png"),
    NEUTRAL_LOGO = path.join(ASSETS, "logos", "default.png");
  const logos = new Map(); // space id → { version, type, data }
  async function clientLogo(row) {
    if (!isClient(row) || !row.brand_logo_type) return null;
    const cached = logos.get(row.id);
    if (cached && cached.version === row.brand_version) return cached;
    const r = (await directory.query("SELECT brand_logo,brand_logo_type,brand_version FROM demo_trials WHERE id=$1", [row.id])).rows[0];
    if (!r?.brand_logo || !r.brand_logo_type) return null;
    const logo = { version: r.brand_version, type: r.brand_logo_type, data: Buffer.from(r.brand_logo) };
    logos.delete(row.id);
    logos.set(row.id, logo);
    if (logos.size > 200) logos.delete(logos.keys().next().value);
    return logo;
  }
  const sendLogo = (fallback) =>
    wrap(async (req, res) => {
      const logo = await clientLogo(await trialRow(trialFromCookie(req)));
      res.set({ "Cache-Control": "private, no-cache", "Content-Security-Policy": "default-src 'none'" });
      if (logo) return res.type(logo.type).send(logo.data);
      res.sendFile(fallback);
    });
  app.get("/demo/logo.png", (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(MYRI_LOGO);
  });
  app.get(["/brand/logo", "/favicon.ico", "/icon.svg", "/assets/logos/group.png"], sendLogo(MYRI_LOGO));
  app.get(["/assets/logos/:file", "/assets/logos/email/:file"], sendLogo(NEUTRAL_LOGO));
  app.get(
    "/manifest.webmanifest",
    wrap(async (req, res) => {
      const row = await trialRow(trialFromCookie(req)),
        name = brandOf(row),
        logo = await clientLogo(row);
      res
        .set("Cache-Control", "no-cache")
        .type("application/manifest+json")
        .send(
          JSON.stringify({
            name,
            short_name: name.slice(0, 12),
            start_url: "/",
            display: "standalone",
            background_color: "#0B0B0C",
            theme_color: "#111111",
            icons: [{ src: `/brand/logo?v=${row?.brand_version || 0}`, sizes: logo ? "any" : "512x512", type: logo?.type || "image/png", purpose: "any" }],
          }),
        );
    }),
  );
  // The files of the application that name it: Myri's name instead of the group's.
  const named = new Map();
  function namedFile(file) {
    if (!named.has(file) || process.env.NODE_ENV !== "production")
      named.set(file, fs.readFileSync(path.join(__dirname, file), "utf8").replaceAll("Sousa Group One", config.brand));
    return named.get(file);
  }
  app.get("/service-worker.js", (req, res) =>
    res.set({ "Cache-Control": "no-cache", "Content-Security-Policy": APP_CSP }).type("text/javascript").send(namedFile("service-worker.js")),
  );
  app.get("/pay.html", (req, res) => sendPage(res, namedFile("pay.html"), { csp: APP_CSP }));

  // The application's page: only for a browser with a trial, the sign-up page otherwise.
  app.get(
    ["/", "/index.html", "/connexion"],
    wrap(async (req, res) => {
      const row = await trialRow(trialFromCookie(req));
      if (req.path !== "/connexion" && !row) return res.redirect(302, "/essai");
      sendPage(res, appPage(row), { csp: APP_CSP });
    }),
  );

  // --- Sign-up -----------------------------------------------------------------------------------
  app.get(
    "/essai/api/status",
    wrap(async (req, res) => {
      const row = await trialRow(trialFromCookie(req));
      if (!row) return res.json({ trial: false, brand: config.brand, days: config.trialDays });
      res.json({
        trial: true,
        plan: isClient(row) ? "client" : "trial",
        brand: brandOf(row),
        company: row.company_name,
        daysLeft: daysLeft(row, now()),
        expired: new Date(row.expires_at).getTime() <= now(),
      });
    }),
  );
  app.post(
    "/essai/api/signup",
    limited("signup", 20),
    json,
    wrap(async (req, res) => {
      const b = req.body || {};
      // A field no person sees: robots fill it in.
      if (b.website) return res.json({ ok: true });
      const company = clean(b.company, 80),
        ownerName = clean(b.name, 80),
        trade = Object.hasOwn(TRADES, b.trade) ? b.trade : "",
        email = String(b.email || "").trim().toLowerCase(),
        password = typeof b.password === "string" ? b.password : "";
      if (!company) throw new PortalError("Indiquez le nom de votre entreprise.");
      if (!trade) throw new PortalError("Choisissez votre métier.");
      if (!ownerName) throw new PortalError("Indiquez votre prénom et votre nom.");
      if (!EMAIL.test(email) || email.length > 254) throw new PortalError("Adresse e-mail invalide.");
      if (password.length < 12 || password.length > 200) throw new PortalError("Le mot de passe doit contenir au moins 12 caractères.");
      if (b.accept !== true) throw new PortalError("Acceptez les conditions de l’essai pour continuer.");
      if (config.captcha && !(await verifyCaptcha(b.captcha, req.ip)))
        throw new PortalError("La vérification anti-robot a échoué. Réessayez.", 400, { captcha: true });
      const ip = ipKey(req);
      const recent = (
        await directory.query("SELECT COUNT(*)::int AS n FROM demo_signups WHERE ip_hash=$1 AND created_at > $2", [ip, new Date(now() - DAY)])
      ).rows[0].n;
      if (recent >= config.signupsPerIp) throw new PortalError("Trop d’inscriptions depuis cette connexion aujourd’hui. Réessayez demain.", 429);
      if ((await countTrials()) >= config.maxTrials)
        throw new PortalError("Les essais gratuits sont complets pour le moment. Réessayez dans quelques jours.", 503);
      const existing = await activeTrialFor(email);
      // Without the e-mail check (a test installation), the page can say it at once.
      if (existing && !config.emailCheck)
        throw new PortalError("Un essai est déjà ouvert avec cette adresse e-mail. Connectez-vous.", 409, { login: "/connexion" });
      if (existing) {
        // Same answer as a new sign-up: the page does not tell who has a trial.
        await send({
          to: email,
          subject: "Votre essai gratuit est déjà ouvert",
          ...mail(
            [
              "Bonjour,",
              `Un essai gratuit est déjà ouvert avec cette adresse e-mail (${existing.company_name}). Connectez-vous avec votre mot de passe.`,
              "Si vous n’avez rien demandé, ignorez simplement ce message.",
            ],
            { label: "Me connecter", url: link(req, "/connexion") },
          ),
        });
        await directory.query(
          "INSERT INTO demo_signups(token_hash,email,company_name,trade,owner_name,password_hash,ip_hash,expires_at,used_at) VALUES($1,$2,$3,$4,$5,'',$6,$7,NOW())",
          [sha256(crypto.randomBytes(16)), email, company, trade, ownerName, ip, new Date(now() + DAY)],
        );
        return res.json({ ok: true, email });
      }
      const token = crypto.randomBytes(32).toString("base64url");
      await directory.query(
        "INSERT INTO demo_signups(token_hash,email,company_name,trade,owner_name,password_hash,ip_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [sha256(token), email, company, trade, ownerName, await bcrypt.hash(password, 12), ip, new Date(now() + DAY)],
      );
      const confirm = "/essai/confirmer?t=" + token;
      if (!config.emailCheck) return res.json({ ok: true, email, next: confirm });
      await send({
        to: email,
        subject: `Confirmez votre essai gratuit de ${config.brand}`,
        ...mail(
          [
            `Bonjour ${ownerName},`,
            `Merci pour votre inscription. Cliquez sur le bouton ci-dessous pour ouvrir l’espace d’essai de ${company} : il est prêt en quelques secondes, avec des exemples de votre métier.`,
            "Ce lien est valable 24 heures. Si vous n’avez rien demandé, ignorez simplement ce message : rien ne sera créé.",
          ],
          { label: "Ouvrir mon essai gratuit", url: link(req, confirm) },
        ),
      });
      res.json({ ok: true, email });
    }),
  );
  app.post(
    "/essai/api/confirm",
    limited("confirm", 30),
    json,
    wrap(async (req, res) => {
      const token = String(req.body?.token || "");
      if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) throw new PortalError("Ce lien n’est pas valable. Recommencez l’inscription.");
      const signup = (
        await directory.query("UPDATE demo_signups SET used_at=NOW() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > $2 RETURNING *", [
          sha256(token),
          new Date(now()),
        ])
      ).rows[0];
      if (!signup) {
        const used = (await directory.query("SELECT trial_id FROM demo_signups WHERE token_hash=$1", [sha256(token)])).rows[0];
        if (used?.trial_id && (await trialRow(used.trial_id)))
          throw new PortalError("Votre essai est déjà prêt. Connectez-vous avec votre e-mail et votre mot de passe.", 409, { login: "/connexion" });
        throw new PortalError("Ce lien n’est plus valable (24 heures). Recommencez l’inscription.", 410);
      }
      const release = () => directory.query("UPDATE demo_signups SET used_at=NULL WHERE token_hash=$1", [signup.token_hash]).catch(() => {});
      if (await activeTrialFor(signup.email))
        throw new PortalError("Un essai est déjà ouvert avec cette adresse e-mail. Connectez-vous.", 409, { login: "/connexion" });
      if ((await countTrials()) >= config.maxTrials) {
        await release();
        throw new PortalError("Les essais gratuits sont complets pour le moment. Réessayez ce lien dans quelques jours.", 503);
      }
      let created;
      try {
        created = await createTrial({
          company: signup.company_name,
          trade: signup.trade,
          ownerName: signup.owner_name,
          email: signup.email,
          passwordHash: signup.password_hash,
        });
      } catch (error) {
        await release();
        throw error;
      }
      await directory.query("UPDATE demo_signups SET trial_id=$1,password_hash='' WHERE token_hash=$2", [created.row.id, signup.token_hash]);
      await issueSession(created.db, req, res, created.owner);
      setTrialCookie(req, res, created.row);
      log.info?.("demo.trial.created", created.row.id, signup.trade);
      res.json({ ok: true, redirect: "/" });
    }),
  );

  // --- Sign-in from the common page: the account's trial, else the one of this browser -----------
  app.post(
    "/api/auth/login",
    limited("login", 40),
    express.json({ limit: "20kb" }),
    wrap(async (req, res, next) => {
      const email = String(req.body?.email || "").trim().toLowerCase();
      // The trial of this browser first when the account is there (the same address can be used in
      // two trials), else the trial of the account, else this browser's.
      const here = await trialRow(trialFromCookie(req));
      let row = null;
      if (here && email) {
        const entry = await openTrial(here);
        if ((await entry.db.query("SELECT 1 FROM users WHERE lower(email)=$1 AND deleted_at IS NULL", [email])).rows.length) row = here;
      }
      row = row || (email && (await activeTrialFor(email))) || here;
      if (!row) {
        await bcrypt.compare(String(req.body?.password || ""), "$2a$12$C6UzMDM.H6dfI/f/IKcEeO5Pq1gFjBfV5S0yG4xg3h8hY1lYB9Bqa");
        return res.status(401).json({ error: "E-mail ou mot de passe incorrect." });
      }
      if (new Date(row.expires_at).getTime() <= now()) return res.status(410).json({ error: endedMessage(row) });
      const entry = await openTrial(row);
      const answer = res.json.bind(res);
      res.json = (body) => {
        if (res.statusCode < 300 && body?.profile) setTrialCookie(req, res, row);
        return answer(body);
      };
      entry.app(req, res, next);
    }),
  );

  // --- The trial's own actions: banner, « Inviter mon équipe », « Tout effacer », delete ----------
  async function signedIn(req, res) {
    const row = await trialRow(trialFromCookie(req));
    if (!row) throw new PortalError("Authentification requise.", 401);
    const entry = await openTrial(row);
    await new Promise((resolve, reject) => {
      res.once("finish", resolve); // the middleware answered by itself (401)
      entry.auth(req, res, (error) => (error ? reject(error) : resolve()));
    });
    return req.user && !res.headersSent ? entry : null;
  }
  const groupAdmin = (user) => user.role === "admin" && user.company === "group";
  app.get(
    "/api/demo/info",
    wrap(async (req, res) => {
      const entry = await signedIn(req, res);
      if (!entry) return;
      const row = entry.row,
        admin = groupAdmin(req.user);
      const ai = (await entry.db.query("SELECT COALESCE(SUM(calls),0)::int AS n FROM ai_usage WHERE day=CURRENT_DATE")).rows[0].n;
      const users = (await entry.db.query("SELECT COUNT(*)::int AS n FROM users WHERE deleted_at IS NULL")).rows[0].n;
      res.json({
        company: row.company_name,
        brand: brandOf(row),
        plan: isClient(row) ? "client" : "trial",
        daysLeft: daysLeft(row, now()),
        expiresAt: row.expires_at,
        admin,
        joinUrl: admin ? link(req, "/essai/rejoindre/" + row.join_code) : "",
        ai: { used: ai, limit: config.aiDaily },
        users: { count: users, limit: maxUsersOf(row) },
      });
    }),
  );
  app.post(
    "/api/demo/reset",
    json,
    wrap(async (req, res) => {
      const entry = await signedIn(req, res);
      if (!entry) return;
      if (isClient(entry.row)) throw new PortalError("Réservé à l’essai gratuit.", 403);
      if (!groupAdmin(req.user)) throw new PortalError("Seul l’administrateur de l’essai peut tout effacer.", 403);
      if (req.body?.confirm !== true) throw new PortalError("Confirmation requise.");
      await resetTrial(entry, req.user);
      res.json({ ok: true });
    }),
  );
  app.post(
    "/api/demo/delete",
    json,
    wrap(async (req, res) => {
      const entry = await signedIn(req, res);
      if (!entry) return;
      if (isClient(entry.row)) throw new PortalError("Réservé à l’essai gratuit.", 403);
      if (!groupAdmin(req.user)) throw new PortalError("Seul l’administrateur de l’essai peut le supprimer.", 403);
      if (req.body?.confirm !== true) throw new PortalError("Confirmation requise.");
      await deleteTrial(entry.row);
      forget(req, res);
      log.info?.("demo.trial.deleted", entry.row.id, "by-owner");
      res.json({ ok: true, redirect: "/essai?supprime=1" });
    }),
  );

  // --- The owner's console (/console): the spaces, their modules, formula, name and logo ---------
  // Only with DEMO_CONSOLE_PASSWORD (12+ characters). Signed cookie of 8 hours on /console only; every
  // request of the console carries « X-Myri-Console: 1 » (a page of another site cannot send it).
  const CONSOLE_COOKIE = "myri_console",
    CONSOLE_HOURS = 8;
  const consoleKey = config.consolePassword
    ? crypto.createHmac("sha256", config.secret).update("myri-console|" + sha256(config.consolePassword)).digest()
    : null;
  const consoleSignature = (until) => crypto.createHmac("sha256", consoleKey).update("console:" + until).digest("base64url");
  function consoleSignedIn(req) {
    if (!consoleKey) return false;
    const [until, sig] = String(cookies(req)[CONSOLE_COOKIE] || "").split(".");
    if (!/^\d{12,14}$/.test(until || "") || Number(until) <= now()) return false;
    const expected = Buffer.from(consoleSignature(until)),
      given = Buffer.from(sig || "");
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }
  const consoleCookie = (req, maxAge) => ({
    httpOnly: true,
    secure: config.cookieSecure || !!req.secure,
    sameSite: "strict",
    path: "/console",
    ...(maxAge ? { maxAge } : {}),
  });
  const consoleGate =
    ({ header = true, signedIn = true } = {}) =>
    (req, res, next) => {
      res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
      if (!consoleKey) return res.status(404).json({ error: "Page introuvable." });
      if (header && req.get("X-Myri-Console") !== "1") return res.status(403).json({ error: "Requête refusée." });
      if (signedIn && !consoleSignedIn(req)) return res.status(401).json({ error: "Connectez-vous à la console." });
      next();
    };
  const consoleApi = consoleGate();
  app.get(["/console", "/console/"], (req, res) => {
    if (!consoleKey) return res.status(404).type("text/plain").send("Page introuvable.");
    sendPage(res, page("console.html"), { csp: APP_CSP });
  });
  app.post(
    "/console/api/login",
    consoleGate({ signedIn: false }),
    limited("console", 10, 15 * 60000),
    json,
    wrap(async (req, res) => {
      const given = crypto.createHash("sha256").update(String(req.body?.password || "")).digest(),
        expected = crypto.createHash("sha256").update(config.consolePassword).digest();
      if (!crypto.timingSafeEqual(given, expected)) {
        log.warn?.("myri.console.login_failed");
        throw new PortalError("Mot de passe incorrect.", 401);
      }
      const until = now() + CONSOLE_HOURS * 3600000;
      res.cookie(CONSOLE_COOKIE, until + "." + consoleSignature(until), consoleCookie(req, CONSOLE_HOURS * 3600000));
      log.info?.("myri.console.login");
      res.json({ ok: true });
    }),
  );
  app.post("/console/api/logout", consoleGate({ signedIn: false }), (req, res) => {
    res.clearCookie(CONSOLE_COOKIE, consoleCookie(req));
    res.json({ ok: true });
  });
  async function spaceById(id) {
    const row = /^[a-z0-9]{8,32}$/.test(String(id))
      ? (await directory.query(`SELECT ${ROW} FROM demo_trials WHERE id=$1 AND ready_at IS NOT NULL`, [id])).rows[0]
      : null;
    if (!row) throw new PortalError("Espace introuvable.", 404);
    return row;
  }
  const suspended = (row) => isClient(row) && new Date(row.expires_at).getTime() <= now();
  app.get(
    "/console/api/overview",
    consoleApi,
    wrap(async (req, res) => {
      const rows = (
        await directory.query(
          `SELECT ${ROW},(SELECT COUNT(*)::int FROM demo_accounts a WHERE a.trial_id=demo_trials.id) AS accounts
           FROM demo_trials WHERE ready_at IS NOT NULL ORDER BY (plan='client') DESC, created_at DESC`,
        )
      ).rows;
      res.json({
        brand: config.brand,
        modules: Platform.MODULES.map(({ id, label, hint, later }) => ({ id, label, hint, later: !!later })),
        trialModules: await trialModules(),
        limits: { trialDays: config.trialDays, maxUsers: config.maxUsers, clientMaxUsers: config.clientMaxUsers, maxTrials: config.maxTrials },
        spaces: rows.map((r) => ({
          id: r.id,
          company: r.company_name,
          trade: TRADES[r.trade]?.label || r.trade,
          owner: r.owner_name,
          email: r.owner_email,
          createdAt: r.created_at,
          lastSeenAt: r.last_seen_at,
          plan: isClient(r) ? "client" : "trial",
          daysLeft: daysLeft(r, now()),
          suspended: suspended(r),
          modules: Array.isArray(r.modules) ? Platform.normalizeModules(r.modules) : null,
          maxUsers: r.max_users || null,
          usersLimit: maxUsersOf(r),
          accounts: r.accounts,
          brandName: r.brand_name || "",
          brand: brandOf(r),
          logo: !!r.brand_logo_type,
          brandVersion: r.brand_version || 0,
        })),
      });
    }),
  );
  // The modules of the trial: new trials, and every space that follows them.
  app.put(
    "/console/api/defaults",
    consoleApi,
    json,
    wrap(async (req, res) => {
      const modules = Platform.normalizeModules(req.body?.modules);
      await directory.query(
        `INSERT INTO demo_settings(key,value,updated_at) VALUES('trial_modules',$1,NOW())
         ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`,
        [JSON.stringify(modules)],
      );
      trialModulesCache = { at: now(), modules };
      for (const [id, entry] of [...live]) if (!Array.isArray(entry.row.modules)) await refreshSpace(id);
      log.info?.("myri.console.trial_modules", modules.join(","));
      res.json({ ok: true, modules });
    }),
  );
  // One space: modules, formula (trial or client), days of trial, accounts, the client's name.
  app.patch(
    "/console/api/spaces/:id",
    consoleApi,
    json,
    wrap(async (req, res) => {
      const row = await spaceById(req.params.id),
        b = req.body || {},
        sets = [],
        values = [];
      const set = (column, value) => {
        values.push(value);
        sets.push(`${column}=$${values.length}`);
      };
      const before = isClient(row) ? "client" : "trial",
        plan = b.plan === "client" || b.plan === "trial" ? b.plan : before;
      let expires = null;
      if (plan !== before) expires = new Date(now() + (plan === "client" ? 100 * 365 : config.trialDays) * DAY);
      if (b.extendDays != null && b.extendDays !== 0) {
        if (plan === "client") throw new PortalError("L’accès d’un client ne se termine pas : rien à prolonger.");
        const n = Number(b.extendDays);
        if (!Number.isInteger(n) || n < 1 || n > 365) throw new PortalError("Indiquez un nombre de jours entre 1 et 365.");
        expires = new Date(Math.max(now(), (expires || new Date(row.expires_at)).getTime()) + n * DAY);
      }
      if (typeof b.suspended === "boolean" && plan === "client" && b.suspended !== suspended(row))
        expires = b.suspended ? new Date(now()) : new Date(now() + 100 * 365 * DAY);
      if (plan !== before) {
        set("plan", plan);
        sets.push("brand_version=brand_version+1");
      }
      if (expires) {
        set("expires_at", expires);
        sets.push("warned_at=NULL");
      }
      if ("modules" in b) set("modules", b.modules === null ? null : Platform.normalizeModules(b.modules));
      if ("maxUsers" in b) {
        const n = b.maxUsers === null || b.maxUsers === "" ? null : Number(b.maxUsers);
        if (n !== null && (!Number.isInteger(n) || n < 1 || n > 500)) throw new PortalError("Le nombre de comptes va de 1 à 500.");
        set("max_users", n);
      }
      if ("brandName" in b) {
        const name = String(b.brandName ?? "").replace(/[<>"\r\n]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (name && plan !== "client") throw new PortalError("Le nom propre est réservé aux clients (formule « client »).");
        set("brand_name", name || null);
      }
      if (sets.length) {
        values.push(row.id);
        await directory.query(`UPDATE demo_trials SET ${sets.join(",")} WHERE id=$${values.length}`, values);
      }
      await refreshSpace(row.id);
      log.info?.("myri.console.space", row.id, plan);
      res.json({ ok: true });
    }),
  );
  // The client's logo: PNG, JPEG or WebP (checked on the file's first bytes), 1 MB at most.
  const LOGO_TYPES = [
    ["image/png", (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47],
    ["image/jpeg", (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    ["image/webp", (b) => b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP"],
  ];
  app.get(
    "/console/api/spaces/:id/logo",
    consoleGate({ header: false }),
    wrap(async (req, res) => {
      const logo = await clientLogo(await spaceById(req.params.id));
      if (!logo) return res.status(404).json({ error: "Pas de logo." });
      res.set({ "Cache-Control": "private, no-cache", "Content-Security-Policy": "default-src 'none'" }).type(logo.type).send(logo.data);
    }),
  );
  app.put(
    "/console/api/spaces/:id/logo",
    consoleApi,
    express.json({ limit: "2mb" }),
    wrap(async (req, res) => {
      const row = await spaceById(req.params.id);
      if (!isClient(row)) throw new PortalError("Le logo propre est réservé aux clients (formule « client »).");
      const m = /^data:[\w/+.-]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.dataUrl || ""));
      const data = m ? Buffer.from(m[1], "base64") : null;
      const type = data && LOGO_TYPES.find(([, test]) => test(data))?.[0];
      if (!type) throw new PortalError("Choisissez une image PNG, JPEG ou WebP.");
      if (data.length > 1024 * 1024) throw new PortalError("L’image dépasse 1 Mo : choisissez-en une plus légère.");
      await directory.query("UPDATE demo_trials SET brand_logo=$1,brand_logo_type=$2,brand_version=brand_version+1 WHERE id=$3", [data, type, row.id]);
      logos.delete(row.id);
      await refreshSpace(row.id);
      log.info?.("myri.console.logo", row.id, type);
      res.json({ ok: true });
    }),
  );
  app.delete(
    "/console/api/spaces/:id/logo",
    consoleApi,
    wrap(async (req, res) => {
      const row = await spaceById(req.params.id);
      await directory.query("UPDATE demo_trials SET brand_logo=NULL,brand_logo_type=NULL,brand_version=brand_version+1 WHERE id=$1", [row.id]);
      logos.delete(row.id);
      await refreshSpace(row.id);
      res.json({ ok: true });
    }),
  );
  // Deleting a space: a trial only. A client's space (its invoices, kept 10 years) is first put back
  // on the trial formula, on purpose, and stays suspended or exported in the meantime.
  app.delete(
    "/console/api/spaces/:id",
    consoleApi,
    json,
    wrap(async (req, res) => {
      const row = await spaceById(req.params.id);
      if (isClient(row)) throw new PortalError("Un espace client ne se supprime pas directement : repassez-le d’abord en formule essai.");
      if (req.body?.confirm !== true) throw new PortalError("Confirmation requise.");
      await deleteTrial(row);
      log.info?.("demo.trial.deleted", row.id, "by-console");
      res.json({ ok: true });
    }),
  );

  // --- Everything else of the API goes to the trial of this browser --------------------------------
  const usersJson = express.json({ limit: "8mb" });
  app.use(
    "/api",
    wrap(async (req, res, next) => {
      const url = req.originalUrl.split("?")[0];
      const row = await trialRow(trialFromCookie(req));
      if (!row) return res.status(401).json({ error: "Authentification requise." });
      if (new Date(row.expires_at).getTime() <= now()) return res.status(410).json({ error: endedMessage(row) });
      if (req.method === "GET" && UNAVAILABLE[url]) return res.json(UNAVAILABLE[url]);
      const blocked = BLOCKED.find(([pattern]) => pattern.test(url));
      if (blocked) return res.status(403).json({ error: `${blocked[1]} n’est pas disponible pendant l’essai gratuit.`, demo: true });
      const entry = await openTrial(row);
      // Restore the path the application expects (this middleware is mounted on /api).
      req.url = req.originalUrl;
      if (/^\/api\/(state\/users|account)(\/|$)/.test(url) && req.method === "POST") {
        await new Promise((resolve, reject) => usersJson(req, res, (error) => (error ? reject(error) : resolve())));
        if (url === "/api/state/users" && !req.body?.payload?.id) {
          const n = (await entry.db.query("SELECT COUNT(*)::int AS n FROM users WHERE deleted_at IS NULL")).rows[0].n;
          const max = maxUsersOf(row);
          if (n >= max)
            throw new PortalError(isClient(row) ? `Votre formule comprend ${max} comptes.` : `L’essai gratuit est limité à ${max} comptes.`, 403);
        }
        res.on("finish", () => {
          if (res.statusCode < 400) syncAccounts(entry).catch((e) => log.warn?.("demo.accounts.sync_failed", e?.code || "unknown"));
        });
      }
      if (now() - new Date(row.last_seen_at || 0).getTime() > 10 * 60000) {
        row.last_seen_at = new Date(now());
        directory.query("UPDATE demo_trials SET last_seen_at=NOW() WHERE id=$1", [row.id]).catch(() => {});
      }
      entry.app(req, res, next);
    }),
  );

  // The files of the application (scripts, styles, dictionaries), without any database.
  const shell = createApp({
    query: async () => {
      throw new PortalError("Authentification requise.", 401);
    },
    connect: async () => {
      throw new PortalError("Authentification requise.", 401);
    },
  });
  app.use((req, res, next) => (/^\/(inventaire|avis|pay\.html)/.test(req.path) ? res.set("X-Robots-Tag", "noindex, nofollow") && next() : next()));
  app.use(shell);
  app.use((error, req, res, next) => {
    const status = error.status || 500;
    if (status >= 500 && !(error instanceof PortalError)) log.error?.("demo.error", error?.code || error?.message || "unknown");
    if (res.headersSent) return;
    res.status(status).json({
      error: error instanceof PortalError || error.expose || status < 500 ? error.message : "Erreur serveur. Réessayez dans un instant.",
      ...(error.extra || {}),
    });
  });

  // --- Every hour: reminder two days before the end, deletion at the end, old links removed ------
  async function cleanup() {
    const t = new Date(now());
    const soon = (
      await directory.query(
        `SELECT ${ROW} FROM demo_trials WHERE plan<>'client' AND ready_at IS NOT NULL AND warned_at IS NULL AND expires_at > $1 AND expires_at <= $2`,
        [t, new Date(now() + config.warnDays * DAY)],
      )
    ).rows;
    for (const row of soon) {
      try {
        if (mailer)
          await mailer({
            to: row.owner_email,
            subject: "Votre essai gratuit se termine bientôt",
            ...mail(
              [
                `Bonjour ${row.owner_name},`,
                `L’essai gratuit de ${row.company_name} se termine le ${new Intl.DateTimeFormat("fr-CH", { dateStyle: "long", timeZone: "Europe/Zurich" }).format(new Date(row.expires_at))}. Ensuite, toutes ses données sont effacées définitivement.`,
                "Pour continuer avec l’application, répondez simplement à ce message.",
              ],
              config.publicUrl ? { label: "Ouvrir mon essai", url: config.publicUrl + "/connexion" } : null,
            ),
          });
        await directory.query("UPDATE demo_trials SET warned_at=NOW() WHERE id=$1", [row.id]);
      } catch (error) {
        log.warn?.("demo.reminder.failed", row.id, error?.code || "unknown");
      }
    }
    // A client's space never ends by itself: it is closed from the console.
    const ended = (
      await directory.query(`SELECT ${ROW} FROM demo_trials WHERE (plan<>'client' AND expires_at <= $1) OR (ready_at IS NULL AND created_at < $2)`, [
        t,
        new Date(now() - 3600000),
      ])
    ).rows;
    for (const row of ended) {
      try {
        await deleteTrial(row);
        log.info?.("demo.trial.deleted", row.id, "ended");
      } catch (error) {
        log.warn?.("demo.trial.delete_failed", row.id, error?.code || "unknown");
      }
    }
    // Databases left without a trial (a creation interrupted by a restart).
    if (provider.list) {
      const known = new Set((await directory.query("SELECT db_name FROM demo_trials")).rows.map((r) => r.db_name));
      for (const name of await provider.list()) if (!known.has(name)) await provider.drop(name).catch(() => {});
    }
    await directory.query("DELETE FROM demo_signups WHERE created_at < $1", [new Date(now() - 2 * DAY)]);
    await directory.query("UPDATE demo_signups SET password_hash='' WHERE expires_at < $1 AND password_hash<>''", [t]);
    return { reminded: soon.length, deleted: ended.length };
  }

  return {
    app,
    cleanup,
    migrateDirectory: () => migrateDirectory(directory),
    live,
    async close() {
      clearInterval(sweep);
      for (const id of [...live.keys()]) await closeTrial(id);
    },
  };
}

if (require.main === module) {
  const config = demoEnvironment();
  guardOutgoing();
  if (!process.env.DEMO_DATABASE_URL || String(process.env.JWT_SECRET || "").length < 32)
    throw new Error("DEMO_DATABASE_URL and JWT_SECRET (32+ characters) are required.");
  if (config.emailCheck && !smtpMailer()) console.warn("demo: DEMO_MAIL_* missing, sign-ups are refused until it is set");
  if (config.captcha && (!config.siteKey || !config.captchaSecret)) console.warn("demo: TURNSTILE_SITE_KEY/TURNSTILE_SECRET missing, sign-ups are refused");
  if (!config.legalName || !config.contact) console.warn("demo: DEMO_LEGAL_NAME/DEMO_CONTACT_EMAIL missing, the legal pages name nobody to contact");
  const provider = pgProvider(process.env.DEMO_DATABASE_URL);
  const portal = createDemoServer({ provider, config });
  portal
    .migrateDirectory()
    .then(() => {
      portal.app.listen(int(process.env.PORT, 3100));
      const run = () => portal.cleanup().catch((e) => console.error("demo: cleanup failed", e?.code || e?.message || "unknown"));
      setTimeout(run, 30 * 1000).unref?.();
      setInterval(run, 60 * 60 * 1000).unref?.();
      console.log(`demo: trial space ready (${config.trialDays} days, ${config.aiDaily} AI requests a day, ${config.maxTrials} trials at most)`);
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}

module.exports = { createDemoServer, demoConfig, demoEnvironment, guardOutgoing, pgProvider, migrateDirectory, KEPT_ENV };
