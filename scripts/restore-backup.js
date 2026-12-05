"use strict";
const fs = require("node:fs");
const { gunzipSync } = require("node:zlib");
const { Pool } = require("pg");

if (!process.argv.includes("--confirm-restore"))
  throw new Error("Refusing restore without --confirm-restore.");
const file = process.argv.find((x) => x.endsWith(".json.gz"));
if (!file) throw new Error("Provide a .json.gz backup file.");
const connectionString = process.env.RESTORE_DATABASE_URL;
if (!connectionString)
  throw new Error("RESTORE_DATABASE_URL is required. Production DATABASE_URL is intentionally ignored.");

const pool = new Pool({
  connectionString,
  ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false },
});
(async () => {
  const backup = JSON.parse(gunzipSync(fs.readFileSync(file)).toString("utf8"));
  if (backup.format !== "sgo-logical-backup-v1")
    throw new Error("Unsupported backup format.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await require("../backup-service").restoreBackup(client, backup);
    await client.query("COMMIT");
    console.log(JSON.stringify({ ok: true, tables: out.tables, rows: out.rows, skipped: out.skipped }));
    if (out.skipped.length) console.warn("Tables absent from the target database, not restored: " + out.skipped.join(", "));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
