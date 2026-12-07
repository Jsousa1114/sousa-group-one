"use strict";
const path = require("node:path"),
  { randomUUID } = require("node:crypto"),
  express = require("express"),
  compression = require("compression");
const { pool, migrate } = require("./db");
const { readiness } = require("./production-readiness");
// options.platform: a Myri space (platform.js) — its name and its modules. Without it (the group's own
// application), every module is there.
function createApp(db = pool, options = {}) {
  const app = express();
  const platform = options.platform ? require("./platform").platformSettings(options.platform) : null;
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const rateBuckets = new Map();
  app.use((req, res, next) => {
    const requestId = req.headers["x-request-id"] || randomUUID();
    req.requestId = String(requestId).slice(0, 100);
    res.set("X-Request-Id", req.requestId);
    if (!req.path.startsWith("/api") || req.path === "/healthz") return next();
    const now = Date.now(),
      key = String(req.ip || req.socket.remoteAddress || "unknown"),
      bucket = rateBuckets.get(key) || { at: now, reads: 0, writes: 0 };
    if (now - bucket.at > 10 * 60 * 1000) {
      bucket.at = now;
      bucket.reads = 0;
      bucket.writes = 0;
    }
    const write = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (write) bucket.writes++;
    else bucket.reads++;
    rateBuckets.set(key, bucket);
    if (bucket.reads > 1200 || bucket.writes > 400)
      return res.status(429).json({
        error: "Trop de requêtes. Réessayez dans quelques minutes.",
      });
    if (rateBuckets.size > 5000)
      for (const [k, v] of rateBuckets)
        if (now - v.at > 10 * 60 * 1000) rateBuckets.delete(k);
    next();
  });
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Permissions-Policy":
        "camera=(self), microphone=(self), geolocation=(self), payment=(self)",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data: https://elektro-material.ch https://*.elektro-material.ch https://emagpim-1d1da.kxcdn.com; media-src 'self' blob:; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    if (req.secure || process.env.RENDER)
      res.set(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    if (req.path.startsWith("/api")) res.set("Cache-Control", "no-store");
    next();
  });
  app.use(
    compression({
      filter: (req, res) =>
        !String(res.getHeader("Content-Type") || "").includes("text/event-stream") &&
        compression.filter(req, res),
    }),
  );
  // Messages written in the mailbox may carry up to 18 MB of attachments (Gmail's limit).
  app.use("/api/webmail", express.json({ limit: "26mb" }));
  app.use("/api/whatsapp", express.json({ limit: "26mb" }));
  // Bank statements (camt XML or ZIP) arrive base64-encoded.
  app.use("/api/bank", express.json({ limit: "24mb" }));
  // Photos of the rooms for a moving inventory.
  app.use("/api/moving", express.json({ limit: "20mb" }));
  // SMS from the phones arrive signed: the exact bytes are kept to check the signature.
  app.use("/api/phone/sms/hook", express.raw({ type: "*/*", limit: "2mb" }));
  app.use(express.json({ limit: "8mb" }));
  if (platform) {
    app.use((req, res, next) => {
      req.platform = platform;
      next();
    });
    app.use(require("./platform").moduleGuard(platform));
  }
  app.get("/healthz", async (req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.get("/readyz", async (req, res) => {
    const report = await readiness(db);
    res.set("Cache-Control", "no-store").status(report.ok ? 200 : 503).json(report);
  });
  app.use("/api/auth", require("./auth-routes").routes(db));
  app.use("/api/account", require("./account-routes").routes(db));
  app.use("/api/passkeys", require("./passkey-routes").routes(db));
  app.use("/api/state", require("./state-routes").routes(db));
  app.use("/api/messaging", require("./messaging-routes").routes(db));
  app.use("/api/operations", require("./operations-routes").routes(db));
  app.use("/api/p1", require("./p1-routes").routes(db));
  app.use("/api/p2", require("./p2-routes").routes(db));
  app.use("/api/suppliers", require("./supplier-routes").routes(db));
  app.use("/api/bank", require("./bank-routes").routes(db));
  app.use("/api/trade", require("./trade-routes").routes(db));
  app.use("/api/profit", require("./profit-routes").routes(db));
  app.use("/api/moving-public", require("./moving-routes").publicRoutes(db));
  app.use("/api/moving", require("./moving-routes").routes(db));
  app.use("/api/surveys", require("./survey-routes").routes(db));
  app.use("/api/layout", require("./layout-routes").routes(db));
  app.use("/api/server-health", require("./health-routes").routes(db));
  app.use("/api/reviews-public", require("./review-routes").publicRoutes(db));
  app.use("/api/reviews", require("./review-routes").routes(db));
  app.use("/api/pro", require("./pro-routes").routes(db));
  app.use("/api/stock", require("./stock-routes").routes(db));
  app.use("/api/mail-public", require("./mail-routes").publicRoutes(db));
  app.use("/api/mail", require("./mail-routes").routes(db));
  app.use("/api/webmail", require("./webmail-routes").routes(db));
  app.use("/api/whatsapp", require("./whatsapp-routes").routes(db));
  app.use("/api/phone", require("./phone-routes").routes(db));
  app.use("/api/public/v1", require("./p2-routes").publicRoutes(db));
  app.get(["/favicon.ico", "/icon.svg"], (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.redirect(302, "/assets/logos/group.png?v=group-20260926");
  });
  for (const file of [
    "index.html",
    "i18n.js",
    "app.js",
    "finance.js",
    "contacts.js",
    "messaging-crypto.js",
    "messaging-suite.js",
    "account-center.js",
    "passkeys.js",
    "p3-center.js",
    "operations-center.js",
    "p1-suite.js",
    "p2-runtime.js",
    "p2-center.js",
    "pro-suite.js",
    "repair-suite.js",
    "stock-suite.js",
    "list-tools.js",
    "mail-center.js",
    "webmail-center.js",
    "webmail.css",
    "whatsapp-center.js",
    "whatsapp.css",
    "phone-center.js",
    "phone.css",
    "ui-simple.css",
    "trade.css",
    "brand-theme.css",
    "bank-suite.js",
    "trade-suite.js",
    "moving-suite.js",
    "survey-suite.js",
    "menu-custom.js",
    "time-suite.js",
    "inventaire.js",
    "avis.js",
    "supplier-parse.js",
    "supplier-suite.js",
    "supplier.css",
    "styles.css",
    "visual-refresh.css",
    "p1.css",
    "p2.css",
    "pro.css",
    "pay.html",
    "pay.js",
    "manifest.webmanifest",
    "service-worker.js",
    ...[
      "group",
      "home",
      "electricite",
      "tech",
      "moving",
      "solar",
      "events",
    ].map((id) => `assets/logos/${id}.png`),
  ])
    app.get("/" + file, (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(path.join(__dirname, file));
    });
  // The dictionaries of the other languages of the screens (see i18n.js).
  for (const lang of ["en", "de", "it", "pt", "es", "sq"])
    app.get(`/i18n/${lang}.json`, (req, res) => {
      res.set("Cache-Control", "no-cache");
      res.sendFile(path.join(__dirname, "i18n", lang + ".json"));
    });
  // pdf.js turns PDF invoices into images in the browser before the AI reads them.
  // Loaded only when someone picks a PDF; versioned with the dependency.
  for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"])
    app.get("/vendor/pdfjs/" + file, (req, res) => {
      res.set("Cache-Control", "public, max-age=604800");
      res.type("text/javascript");
      res.sendFile(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "build", file));
    });
  // The browser telephone (SIP over WebSocket), MIT licence, bundled once (see its header).
  app.get("/vendor/jssip.min.js", (req, res) => {
    res.set("Cache-Control", "public, max-age=604800");
    res.type("text/javascript");
    res.sendFile(path.join(__dirname, "vendor", "jssip-3.13.9.min.js"));
  });
  // Pages opened from a link, without an account: the moving inventory and the review request.
  for (const [route, file] of [["/inventaire", "inventaire.html"], ["/avis", "avis.html"]])
    app.get(route, (req, res) => {
      res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
      res.sendFile(path.join(__dirname, file));
    });
  app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
  app.use((req, res) => res.status(404).json({ error: "Page introuvable." }));
  app.use((err, req, res, next) => {
    const status = err.status || (err.code === "23505" ? 409 : 500);
    if (status >= 500)
      db.query(
        `INSERT INTO application_errors
         (request_id,user_id,method,path,status,message,stack,metadata)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          req.requestId || req.headers["x-request-id"] || null,
          req.user?.id || null,
          req.method,
          req.originalUrl || req.path,
          status,
          String(err.message || "Erreur serveur").slice(0, 4000),
          String(err.stack || "").slice(0, 12000),
          JSON.stringify({ code: err.code || null }),
        ],
      ).catch(() => {});
    if (err.code === "23505")
      return res.status(409).json({ error: "Cet élément existe déjà." });
    if (status >= 500 && !err.expose) console.error(err);
    res.status(status).json({
      error:
        status >= 500 && !err.expose
          ? "Erreur serveur. Aucune modification confirmée."
          : err.message,
    });
  });
  return app;
}
if (require.main === module) {
  if (
    !process.env.DATABASE_URL ||
    !process.env.JWT_SECRET ||
    process.env.JWT_SECRET.length < 32
  )
    throw new Error(
      "DATABASE_URL and JWT_SECRET (32+ characters) are required.",
    );
  migrate()
    .then(() => {
      const app = createApp();
      const server = app.listen(process.env.PORT || 3000);
      // « Téléphone »: the browsers' connection to the exchange goes through this server.
      require("./phone-routes").attach(server);
      require("./backup-service").startBackupScheduler(pool);
      readiness(pool)
        .then((report) => {
          if (!report.productionReady)
            console.warn(
              "Production readiness incomplete:",
              report.missingCritical.concat(report.missingRecommended).join(", "),
            );
        })
        .catch((error) => console.error("Readiness check failed", error));
      const cleanup = async () =>
        require("./messaging-routes").cleanupRetention(pool).catch((e) =>
          console.error("Messaging retention cleanup failed", e),
        );
      cleanup();
      const timer = setInterval(cleanup, 6 * 60 * 60 * 1000);
      timer.unref?.();
      const runRecurring = async () =>
        require("./operations-routes")
          .runDueRecurringJobs(pool)
          .catch((e) => console.error("Recurring work generation failed", e));
      runRecurring();
      const recurringTimer = setInterval(runRecurring, 60 * 60 * 1000);
      recurringTimer.unref?.();
      const runP1 = async () =>
        require("./p1-routes")
          .runDueJobs(pool)
          .catch((e) => console.error("P1 recurring jobs failed", e));
      runP1();
      const p1Timer = setInterval(runP1, 60 * 60 * 1000);
      p1Timer.unref?.();
      // "Point du jour" prepared on weekday mornings and sent as a notification.
      const runBriefings = async () =>
        require("./p3-intelligence-routes")
          .runDailyBriefings(pool)
          .catch((e) => console.error("Daily AI briefings failed", e?.code || e?.status || "unknown"));
      const briefingTimer = setInterval(runBriefings, 15 * 60 * 1000);
      briefingTimer.unref?.();
      // Automatic payment reminders by e-mail (when switched on), weekdays during office hours.
      // Automatic e-mails (reminders, quote follow-ups, appointments) when switched on.
      const runMailAutomations = async () =>
        require("./mail-routes")
          .processEmailAutomations(pool)
          .catch((e) => console.error("E-mail automations failed", e?.code || e?.status || "unknown"));
      const mailTimer = setInterval(runMailAutomations, 30 * 60 * 1000);
      mailTimer.unref?.();
      // « Avis Google »: jobs finished and paid get their review request, once, on weekdays.
      const runReviews = async () =>
        require("./review-routes")
          .processReviewRequests(pool)
          .catch((e) => console.error("Review requests failed", e?.code || e?.status || "unknown"));
      const reviewTimer = setInterval(runReviews, 60 * 60 * 1000);
      reviewTimer.unref?.();
      // Client replies read from the companies' Gmail inboxes.
      const runInbox = async () =>
        require("./mail-inbox")
          .processInbox(pool)
          .catch((e) => console.error("E-mail inbox failed", e?.code || e?.status || "unknown"));
      const inboxTimer = setInterval(runInbox, 10 * 60 * 1000);
      inboxTimer.unref?.();
      // « Boîte mail »: new messages in the Gmail inboxes (notification + unread counter).
      const runWebmail = async () =>
        require("./webmail-routes")
          .checkNewMail(pool)
          .catch((e) => console.error("Mailbox check failed", e?.code || e?.status || "unknown"));
      setTimeout(runWebmail, 30 * 1000).unref?.();
      const webmailTimer = setInterval(runWebmail, 2 * 60 * 1000);
      webmailTimer.unref?.();
      // Messages waiting to leave (programmed, or still in their 10 seconds when the server
      // restarted) and reminders that are due.
      const runOutbox = async () => {
        await require("./webmail-compose")
          .processOutbox(pool)
          .catch((e) => console.error("Mail outbox failed", e?.code || e?.status || "unknown"));
        await require("./webmail-organize")
          .processReminders(pool)
          .catch((e) => console.error("Mail reminders failed", e?.code || e?.status || "unknown"));
        const wa = require("./whatsapp-routes");
        await wa.processOutbox(pool).catch((e) => console.error("WhatsApp outbox failed", e?.code || e?.status || "unknown"));
        await wa.processReminders(pool).catch((e) => console.error("WhatsApp reminders failed", e?.code || e?.status || "unknown"));
        await require("./phone-routes").processCallbacks(pool).catch((e) => console.error("Phone call-backs failed", e?.code || e?.status || "unknown"));
      };
      // « Téléphone »: connects to the exchange when it is installed (ASTERISK_ARI_URL or the
      // Docker host), keeps the office's public address up to date, removes old recordings.
      if (process.env.PHONE_DISABLED !== "true") {
        require("./telephony-ai");
        const T = require("./telephony");
        T.start(pool).catch((e) => console.error("Phone start failed", e?.code || e?.message || "unknown"));
        const phoneTimer = setInterval(() => {
          T.maintain(pool).catch(() => {});
          require("./telephony-ai").cleanup(pool).catch(() => {});
        }, 10 * 60 * 1000);
        phoneTimer.unref?.();
      }
      // WhatsApp: reconnects the linked phone, if any.
      require("./whatsapp")
        .boot(pool)
        .catch((e) => console.error("WhatsApp start failed", e?.code || e?.status || "unknown"));
      setTimeout(runOutbox, 15 * 1000).unref?.();
      const outboxTimer = setInterval(runOutbox, 30 * 1000);
      outboxTimer.unref?.();
      return server;
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
}
module.exports = { createApp };
