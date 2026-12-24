#!/usr/bin/env node
/**
 * Standalone SuperAgent SQLite migration / backup / rollback / export tool.
 *
 * Usage (Node 24 with tsx, which loads TypeScript migration definitions):
 *   node --import tsx scripts/superagent-db.mjs status --db /path/to/hub.sqlite
 *   node --import tsx scripts/superagent-db.mjs migrate --db /path/to/hub.sqlite
 *   node --import tsx scripts/superagent-db.mjs backup --db /path/to/hub.sqlite --out /path/to/backup.sqlite
 *   node --import tsx scripts/superagent-db.mjs rollback --db /path/to/hub.sqlite --to 0 --backup /path/to/before-rollback.sqlite
 *   node --import tsx scripts/superagent-db.mjs export --db /path/to/hub.sqlite --out /path/to/superagent-export.json
 *
 * Safety contract:
 * - Only touches tables named sa_* and sa_migrations; Hub core tables and schema_version are never modified.
 * - Rollback refuses to run without an explicit --backup destination and VACUUM INTO before dropping tables.
 */
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import sqlite3 from "sqlite3";

function parseArgs(argv) {
  const command = argv[2];
  const opts = {};
  for (let i = 3; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key?.startsWith("--")) throw new Error(`未知参数：${key}`);
    opts[key.slice(2)] = argv[i + 1];
  }
  return { command, opts };
}

function openSqlite(file, readOnly = false) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, readOnly ? sqlite3.OPEN_READONLY : sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE, err => {
      if (err) reject(err); else resolve(db);
    });
  });
}

function wrapDb(raw) {
  const exec = sql => new Promise((resolve, reject) => raw.exec(sql, e => e ? reject(e) : resolve()));
  const run = (sql, params = []) => new Promise((resolve, reject) => raw.run(sql, params, function (e) { e ? reject(e) : resolve({ changes: this.changes }); }));
  const get = (sql, params = []) => new Promise((resolve, reject) => raw.get(sql, params, (e, row) => e ? reject(e) : resolve(row)));
  const all = (sql, params = []) => new Promise((resolve, reject) => raw.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
  const close = () => new Promise((resolve, reject) => raw.close(e => e ? reject(e) : resolve()));
  const transaction = async (fn) => {
    await exec("BEGIN IMMEDIATE");
    try { const r = await fn(); await exec("COMMIT"); return r; }
    catch (e) { await exec("ROLLBACK"); throw e; }
  };
  return { exec, run, get, all, close, transaction };
}

async function main() {
  const { command, opts } = parseArgs(process.argv);
  if (!command || !opts.db || !command.startsWith("--help") && command !== "help") {
    if (!command || command === "help" || command === "--help") {
      console.log("SuperAgent DB tools: status | migrate | backup | rollback | export (see header for arguments)");
      return;
    }
  }
  const dbPath = path.resolve(opts.db);
  if (!opts.db) throw new Error("缺少 --db <sqlite 文件路径>");
  const { runSuperAgentMigrations, rollbackSuperAgentMigrations, listAppliedMigrations, SUPERAGENT_MIGRATIONS } = await import("../src/hub/superagent/migrations.ts");

  if (command === "status") {
    try { await access(dbPath); } catch { console.log(JSON.stringify({ exists: false, db: dbPath, currentVersion: 0, migrations: [] })); return; }
  }
  const raw = await openSqlite(dbPath, false);
  const db = wrapDb(raw);
  try {
    await db.exec("PRAGMA busy_timeout=10000");
    if (command === "status") {
      const migrations = await listAppliedMigrations(db).catch(() => []);
      const hubMeta = await db.get("SELECT value FROM meta WHERE key='schema_version'").catch(() => undefined);
      const counts = {};
      for (const table of ["sa_tasks", "sa_projects", "sa_memories", "sa_roles", "sa_execution_attempts", "sa_approvals"]) {
        const r = await db.get(`SELECT COUNT(*) AS n FROM ${table}`).catch(() => null);
        if (r) counts[table] = r.n;
      }
      console.log(JSON.stringify({ db: dbPath, hubSchemaVersion: hubMeta?.value ?? null, migrations, currentVersion: migrations.length ? Math.max(...migrations.map(m => m.version)) : 0, knownMigrations: SUPERAGENT_MIGRATIONS.map(m => ({ version: m.version, name: m.name })), counts }, null, 2));
      return;
    }
    if (command === "migrate") {
      const result = await runSuperAgentMigrations(db);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === "backup") {
      if (!opts.out) throw new Error("backup 需要 --out <目标备份文件>");
      const out = path.resolve(opts.out);
      await db.exec(`VACUUM INTO '${out.replaceAll("'", "''")}'`);
      console.log(JSON.stringify({ ok: true, backupPath: out }, null, 2));
      return;
    }
    if (command === "rollback") {
      const to = Number(opts.to);
      if (!Number.isInteger(to) || to < 0) throw new Error("rollback 需要整数 --to <目标版本>");
      if (!opts.backup) throw new Error("安全策略：rollback 必须指定 --backup <回滚前备份路径>");
      const result = await rollbackSuperAgentMigrations(db, { toVersion: to, backupPath: path.resolve(opts.backup) });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === "export") {
      if (!opts.out) throw new Error("export 需要 --out <导出 JSON 路径>");
      const tables = ["sa_projects", "sa_tasks", "sa_subtasks", "sa_task_dependencies", "sa_task_events", "sa_execution_attempts", "sa_artifacts", "sa_approvals", "sa_memories", "sa_roles", "sa_capabilities", "sa_settings"];
      const data = { format: "polaris-superagent-db-export-v1", exportedAt: new Date().toISOString(), tables: {} };
      for (const table of tables) {
        data.tables[table] = await db.all(`SELECT * FROM ${table}`).catch(() => []);
      }
      await writeFile(path.resolve(opts.out), JSON.stringify(data, null, 2), "utf8");
      console.log(JSON.stringify({ ok: true, out: path.resolve(opts.out) }, null, 2));
      return;
    }
    throw new Error(`未知命令：${command}`);
  } finally {
    await db.close();
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
