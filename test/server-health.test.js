"use strict";
// Daily backups in the server's folder (kept to a number), a backup put back into an empty
// database, and the « État du serveur » report for the group administrators only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gunzipSync } = require("node:zlib");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const { database } = require("./database");
const { migrate } = require("../db");

process.env.JWT_SECRET = process.env.JWT_SECRET || "server-health-tests-secret-at-least-32-chars";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgo-backups-"));
process.env.BACKUP_DIR = dir;
process.env.BACKUP_KEEP = "3";
const backups = require("../backup-service");
const { createApp } = require("../server");

async function seeded() {
  const db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES('admin@test.invalid',$1,'admin','Admin','','group'),('boss@test.invalid',$1,'manager','Boss','','home')", [hash]);
  const admin = (await db.query("SELECT id FROM users WHERE email='admin@test.invalid'")).rows[0].id;
  // A table that refers to the users and comes before them in alphabetical order.
  await db.query("INSERT INTO mailbox_access(user_id,mailbox) VALUES($1,'home')", [admin]);
  const d = D.emptyState();
  d.clients = [{ id: "c1", company: "home", name: "Mme Rossi", city: "Lutry" }];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  return db;
}
const files = () => fs.readdirSync(dir).filter((f) => /^sgo-.*\.json\.gz$/.test(f)).sort();

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("backups go to the server's folder, the oldest beyond the number kept are removed", async () => {
  const db = await seeded();
  try {
    for (let i = 0; i < 4; i++) {
      const out = await backups.runBackup(db, { force: true });
      assert.equal(out.ok, true);
      assert.equal(out.destination, "local");
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(files().length, 3);
    assert.equal((await backups.runBackup(db)).skipped, "recent-backup-exists", "not twice the same day by itself");
    const status = await backups.backupStatus(db);
    assert.equal(status.destination, "local");
    assert.equal(status.files.count, 3);
    assert.ok(status.last && status.last.bytes > 0);
    assert.equal(status.lastFailure, null);
  } finally {
    await db.end();
  }
});

test("a backup is put back into an empty database, and new records still get free numbers", async () => {
  const source = await seeded();
  const target = await database();
  try {
    await migrate(target);
    const backup = JSON.parse(gunzipSync(fs.readFileSync(path.join(dir, files().at(-1)))).toString("utf8"));
    const client = await target.connect();
    try {
      await client.query("BEGIN");
      const out = await backups.restoreBackup(client, backup);
      await client.query("COMMIT");
      assert.ok(out.tables > 10);
      assert.deepEqual(out.skipped, [], "every table of the backup is restored");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const restored = (await target.query("SELECT data FROM app_state WHERE id=1")).rows[0].data;
    assert.equal(restored.clients[0].name, "Mme Rossi");
    assert.deepEqual((await target.query("SELECT email FROM users ORDER BY email")).rows.map((r) => r.email), ["admin@test.invalid", "boss@test.invalid"]);
    assert.equal((await target.query("SELECT COUNT(*)::int AS n FROM mailbox_access")).rows[0].n, 1);
    // The id counter continues after the restored users.
    await target.query("INSERT INTO users(email,password_hash,role,name,avatar,company) VALUES('new@test.invalid','x','employee','New','','home')");
  } finally {
    await source.end();
    await target.end();
  }
});

test("« État du serveur »: the report and « Sauvegarder maintenant » for the group administrators only", async () => {
  const db = await seeded();
  const server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = "http://127.0.0.1:" + server.address().port;
  const login = async (email) => (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "A-Strong-Test-Password" }) })).json()).token;
  try {
    const admin = await login("admin@test.invalid");
    const manager = await login("boss@test.invalid");
    const call = (token, p, body) => fetch(url + "/api/server-health" + p, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const report = await call(admin, "");
    assert.equal(report.status, 200);
    const out = await report.json();
    assert.ok(out.security.some((c) => c.id === "cookies"));
    assert.ok(out.security.every((c) => !("value" in c)), "no setting value is sent");
    assert.equal(out.backups.destination, "local");
    assert.equal(out.admins.total, 1);
    const before = files().length;
    const made = await call(admin, "/backup", {});
    assert.equal(made.status, 200);
    assert.ok(files().length >= Math.min(3, before + 1));
    assert.equal((await call(manager, "")).status, 403);
    assert.equal((await call(manager, "/backup", {})).status, 403);
  } finally {
    server.close();
    await db.end();
  }
});
