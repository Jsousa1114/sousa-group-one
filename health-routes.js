"use strict";
// « État du serveur » (group administrators only): the backups, the security settings of the
// server and the state of the database, in plain words, with what to do for each point still
// missing. No secret is ever sent: only whether a setting is present.
const express = require("express");
const D = require("./domain");
const { auth } = require("./auth-middleware");
const { readiness, turnConfigured } = require("./production-readiness");
const backups = require("./backup-service");

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const groupAdmin = (u) => !!u && u.role === "admin" && u.company === "group";
const present = (name) => !!String(process.env[name] || "").trim();

// The security settings, each with its state and, when missing, the line to add to the server's
// settings file (deploy/local/.env), never its value.
function securityChecks() {
  const origin = String(process.env.APP_URL || process.env.WEBAUTHN_ORIGIN || "").trim();
  const https = /^https:\/\//i.test(origin);
  return [
    {
      id: "https",
      label: "Adresse sécurisée (https)",
      ok: https,
      detail: https ? origin.replace(/^https:\/\//i, "") : "L’adresse publique de l’application n’est pas en https.",
      fix: "Ouvrir l’application par son adresse https (tunnel ou domaine), et l’indiquer dans APP_URL.",
    },
    {
      id: "cookies",
      label: "Connexion protégée (cookies sécurisés)",
      ok: process.env.COOKIE_SECURE === "true" || !!process.env.RENDER,
      detail: "La session n’est envoyée que par une connexion chiffrée.",
      fix: "Dans deploy/local/.env : COOKIE_SECURE=true (une fois l’adresse en https).",
    },
    {
      id: "totp",
      label: "Clé de chiffrement de la double authentification",
      ok: present("TOTP_ENCRYPTION_KEY"),
      detail: "Les codes de double authentification sont chiffrés dans la base.",
      fix: "Dans deploy/local/.env : TOTP_ENCRYPTION_KEY=… (générée avec « openssl rand -base64 32 », à garder précieusement).",
    },
    {
      id: "passkeys",
      label: "Connexion par Face ID / empreinte (clés d’accès)",
      ok: present("WEBAUTHN_RP_ID") && present("WEBAUTHN_ORIGIN"),
      detail: "Se connecter sans mot de passe, avec le téléphone.",
      fix: "Dans deploy/local/.env : WEBAUTHN_RP_ID (le domaine) et WEBAUTHN_ORIGIN (l’adresse https complète).",
    },
    {
      id: "jwt",
      label: "Clé des sessions assez longue",
      ok: String(process.env.JWT_SECRET || "").length >= 48,
      detail: "La clé qui signe les connexions.",
      fix: "Dans deploy/local/.env : JWT_SECRET de 48 caractères ou plus (« openssl rand -hex 48 »). La changer déconnecte tout le monde une fois.",
    },
    {
      id: "turn",
      label: "Relais pour les appels hors du bureau (TURN)",
      ok: turnConfigured(),
      optional: true,
      detail: "Utile seulement pour les appels audio/vidéo entre deux réseaux différents.",
      fix: "RTC_TURN_URLS, RTC_TURN_USERNAME et RTC_TURN_CREDENTIAL dans deploy/local/.env.",
    },
  ];
}

function routes(db) {
  const r = express.Router();
  r.use(auth(db));
  r.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!groupAdmin(req.user)) D.fail("Réservé aux administrateurs du groupe.", 403);
      next();
    } catch (error) {
      next(error);
    }
  });

  r.get(
    "/",
    wrap(async (req, res) => {
      const report = await readiness(db);
      const admins = (
        await db.query(
          `SELECT COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE u.totp_enabled OR EXISTS (SELECT 1 FROM user_passkeys p WHERE p.user_id=u.id))::int AS protected
           FROM users u WHERE u.role='admin' AND COALESCE(u.disabled,false)=false`,
        ).catch(() => ({ rows: [{ total: 0, protected: 0 }] }))
      ).rows[0];
      res.json({
        checkedAt: new Date().toISOString(),
        database: {
          ok: report.checks.database && report.checks.schema,
          persistent: report.checks.persistentDatabaseConfirmed,
          errorsHealthy: report.checks.errorRateHealthy,
        },
        backups: await backups.backupStatus(db),
        security: securityChecks(),
        admins: { total: admins.total, protected: admins.protected },
      });
    }),
  );

  // « Sauvegarder maintenant »: one backup at once, wherever backups go.
  r.post(
    "/backup",
    wrap(async (req, res) => {
      const out = await backups.runBackup(db, { force: true });
      if (!out.ok) D.fail("Aucun emplacement de sauvegarde n’est configuré sur le serveur (BACKUP_DIR ou stockage en ligne).", 409);
      res.json({ ok: true, bytes: out.bytes, destination: out.destination, status: await backups.backupStatus(db) });
    }),
  );
  return r;
}
module.exports = { routes, securityChecks };
