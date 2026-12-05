"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const storage = require("./storage");

// Where the daily backup goes: the object storage when it is configured, else the server's
// backup folder (BACKUP_DIR, e.g. deploy/local/backups on a local install), else nowhere.
function localDir() {
  const dir = String(process.env.BACKUP_DIR || "").trim();
  return dir ? path.resolve(dir) : "";
}
function destination() {
  return storage.available() ? "object-storage" : localDir() ? "local" : "none";
}
// How many backups are kept in the local folder (the oldest are removed).
function keepCount() {
  const n = Number(process.env.BACKUP_KEEP || 30);
  return Number.isInteger(n) && n >= 3 && n <= 365 ? n : 30;
}
const BACKUP_FILE = /^sgo-.*\.json\.gz$/;
function localFiles() {
  const dir = localDir();
  if (!dir) return [];
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => BACKUP_FILE.test(name))
      .map((name) => {
        const stat = fs.statSync(path.join(dir, name));
        return { name, bytes: stat.size, at: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}
function pruneLocal() {
  const dir = localDir();
  for (const file of localFiles().slice(keepCount())) fs.rmSync(path.join(dir, file.name), { force: true });
}
async function ensureTable(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS backup_runs(
      id BIGSERIAL PRIMARY KEY,
      object_key TEXT,
      bytes BIGINT,
      status TEXT NOT NULL,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
  );
}

async function buildBackup(db) {
  const tables = (
    await db.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'
       ORDER BY table_name`,
    )
  ).rows.map((x) => x.table_name);
  const backup = {
    format: "sgo-logical-backup-v1",
    createdAt: new Date().toISOString(),
    tables: {},
  };
  for (const table of tables) {
    const quoted = '"' + table.replace(/"/g, '""') + '"';
    const result = await db.query(
      `SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) AS rows FROM ${quoted} t`,
    );
    backup.tables[table] = result.rows[0].rows || [];
  }
  return backup;
}
// force: make one now even if one was made in the last 20 hours (button « Sauvegarder maintenant »).
async function runBackup(db, { force = false } = {}) {
  const where = destination();
  if (where === "none") return { ok: false, skipped: "no-backup-destination" };
  await ensureTable(db);
  const recent = (
    await db.query(
      "SELECT created_at FROM backup_runs WHERE status='ok' ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0];
  if (
    !force &&
    recent?.created_at &&
    Date.now() - new Date(recent.created_at).getTime() < 20 * 60 * 60 * 1000
  )
    return { ok: true, skipped: "recent-backup-exists" };
  try {
    const backup = await buildBackup(db);
    const bytes = gzipSync(Buffer.from(JSON.stringify(backup)));
    const prefix = String(process.env.BACKUP_OBJECT_PREFIX || "backups")
      .replace(/^\/+|\/+$/g, "");
    const filename =
      "sgo-" + backup.createdAt.replace(/[:]/g, "-").replace(/[^a-zA-Z0-9_.-]/g, "_") + ".json.gz";
    let key;
    if (where === "object-storage") {
      key = [prefix, filename].filter(Boolean).join("/");
      await storage.putObject(key, bytes, "application/gzip");
    } else {
      // The local folder: written under a temporary name, then renamed, so a half-written file
      // is never taken for a backup; the oldest ones beyond the number kept are removed.
      const dir = localDir();
      fs.mkdirSync(dir, { recursive: true });
      const temp = path.join(dir, "." + filename + ".part");
      fs.writeFileSync(temp, bytes, { mode: 0o600 });
      fs.renameSync(temp, path.join(dir, filename));
      key = filename;
      pruneLocal();
    }
    await db.query(
      "INSERT INTO backup_runs(object_key,bytes,status) VALUES($1,$2,'ok')",
      [key, bytes.length],
    );
    return { ok: true, key, bytes: bytes.length, destination: where };
  } catch (error) {
    // The usual cause on a local install: the folder was created by Docker for root.
    const message =
      error?.code === "EACCES" || error?.code === "EPERM"
        ? "Le dossier des sauvegardes n’est pas accessible en écriture par l’application. Sur le serveur : sudo chown -R 1000:1000 deploy/local/backups"
        : String(error.message || error);
    await db.query(
      "INSERT INTO backup_runs(status,error) VALUES('failed',$1)",
      [message.slice(0, 4000)],
    ).catch(() => {});
    if (message !== String(error.message || error)) error.message = message;
    throw error;
  }
}
function startBackupScheduler(db) {
  if (destination() === "none") return null;
  const execute = () =>
    runBackup(db).catch((error) =>
      console.error("Automatic backup failed", error),
    );
  setTimeout(execute, 60 * 1000).unref?.();
  const timer = setInterval(execute, 6 * 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
// Puts a backup back into a database that has the application's tables (made by migrate). Parents
// before children (foreign keys), then the id counters continue after the restored rows, so the
// next record created does not collide. To be run inside a transaction by the caller.
const quoted = (name) => '"' + String(name).replace(/"/g, '""') + '"';
async function restoreBackup(client, backup) {
  if (backup?.format !== "sgo-logical-backup-v1") throw new Error("Unsupported backup format.");
  // The backups' own list is made on the first backup: made here too if missing.
  if (backup.tables?.backup_runs) await ensureTable(client);
  const existing = new Set(
    (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows.map((x) => x.table_name),
  );
  // A table the target does not have (made later by a module on first use) is left aside and
  // named in the result, rather than refusing the whole restore.
  const skipped = Object.keys(backup.tables || {}).filter((t) => !existing.has(t));
  const tables = Object.keys(backup.tables || {}).filter((t) => existing.has(t));
  // Order: a table comes after the tables it refers to.
  const links = (
    await client.query(
      `SELECT tc.relname AS child, pc.relname AS parent
       FROM pg_constraint c
       JOIN pg_class tc ON tc.oid=c.conrelid
       JOIN pg_class pc ON pc.oid=c.confrelid
       JOIN pg_namespace n ON n.oid=tc.relnamespace
       WHERE c.contype='f' AND n.nspname='public'`,
    )
  ).rows.filter((l) => l.child !== l.parent);
  const ordered = [];
  const left = new Set(tables);
  while (left.size) {
    const ready = [...left].filter((t) => !links.some((l) => l.child === t && left.has(l.parent)));
    const next = ready.length ? ready : [...left]; // a cycle: keep the remaining order
    for (const t of next.sort()) {
      ordered.push(t);
      left.delete(t);
    }
  }
  if (tables.length) await client.query("TRUNCATE " + tables.map(quoted).join(",") + " CASCADE");
  for (const table of ordered) {
    const rows = backup.tables[table];
    if (!rows?.length) continue;
    await client.query(`INSERT INTO ${quoted(table)} SELECT * FROM json_populate_recordset(NULL::${quoted(table)}, $1::json)`, [JSON.stringify(rows)]);
  }
  const counters = (
    await client.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema='public' AND (column_default LIKE 'nextval(%' OR is_identity='YES')`,
    )
  ).rows.filter((c) => tables.includes(c.table_name));
  for (const c of counters)
    await client.query(
      `SELECT setval(pg_get_serial_sequence($1,$2), COALESCE((SELECT MAX(${quoted(c.column_name)}) FROM ${quoted(c.table_name)}),0)+1, false)`,
      [quoted(c.table_name), c.column_name],
    );
  return { tables: tables.length, rows: tables.reduce((n, t) => n + (backup.tables[t]?.length || 0), 0), skipped };
}
// For the « État du serveur » page: where backups go, the last one made and the last failure.
async function backupStatus(db) {
  await ensureTable(db);
  const last = (await db.query("SELECT object_key,bytes,created_at FROM backup_runs WHERE status='ok' ORDER BY created_at DESC LIMIT 1")).rows[0] || null;
  const failed = (await db.query("SELECT error,created_at FROM backup_runs WHERE status='failed' ORDER BY created_at DESC LIMIT 1")).rows[0] || null;
  const files = destination() === "local" ? localFiles() : [];
  return {
    destination: destination(),
    keep: destination() === "local" ? keepCount() : null,
    last: last ? { at: new Date(last.created_at).toISOString(), bytes: Number(last.bytes) || 0, name: path.basename(String(last.object_key || "")) } : null,
    lastFailure: failed && (!last || new Date(failed.created_at) > new Date(last.created_at)) ? { at: new Date(failed.created_at).toISOString(), error: String(failed.error || "").slice(0, 300) } : null,
    files: { count: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) },
  };
}
module.exports = { buildBackup, runBackup, restoreBackup, startBackupScheduler, backupStatus, destination };
