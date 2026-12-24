import { createHash } from "node:crypto";

export type MigrationDb = {
  exec(sql: string): Promise<unknown>;
  run(sql: string, params?: unknown[]): Promise<unknown>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(operation: () => Promise<T>): Promise<T>;
};

export type SuperAgentMigration = {
  version: number;
  name: string;
  up: string[];
  down: string[];
};

const V1_UP = [
  `CREATE TABLE IF NOT EXISTS sa_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sa_projects(
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    workspace_path TEXT, preferred_host_id TEXT, policy_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sa_tasks(
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, request_id TEXT NOT NULL, project_id TEXT, parent_id TEXT, root_id TEXT,
    kind TEXT NOT NULL DEFAULT 'task', title TEXT NOT NULL, prompt TEXT NOT NULL, content_hash TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'developer',
    state TEXT NOT NULL, risk TEXT NOT NULL, risk_factors_json TEXT NOT NULL DEFAULT '[]',
    target_host_id TEXT, target_host_name TEXT, target_bot_id TEXT, bot_name TEXT, workspace_path TEXT,
    manual_target INTEGER NOT NULL DEFAULT 0, conversation_id TEXT, message_id TEXT, dispatch_request_id TEXT,
    pause_scope TEXT, capability_limits_json TEXT NOT NULL DEFAULT '[]', plan_json TEXT, handoff_json TEXT,
    review_round INTEGER NOT NULL DEFAULT 0, max_review_rounds INTEGER NOT NULL DEFAULT 2, max_retries INTEGER NOT NULL DEFAULT 2,
    retry_count INTEGER NOT NULL DEFAULT 0, independent_review INTEGER NOT NULL DEFAULT 1, reviewer_bot_id TEXT, reviewer_task_id TEXT,
    last_review_json TEXT, result TEXT, deliverables_json TEXT NOT NULL DEFAULT '[]', error TEXT, next_attempt_at INTEGER,
    mode_at_create TEXT NOT NULL DEFAULT 'observe',
    priority INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    started_at INTEGER, finished_at INTEGER,
    UNIQUE(owner_id,request_id), UNIQUE(owner_id,dispatch_request_id)
  )`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_owner_state ON sa_tasks(owner_id, state, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_owner_project ON sa_tasks(owner_id, project_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_bot_state ON sa_tasks(target_bot_id, state)`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_host_state ON sa_tasks(target_host_id, state)`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_parent ON sa_tasks(parent_id)`,
  `CREATE INDEX IF NOT EXISTS sa_tasks_message ON sa_tasks(message_id)`,
  `CREATE TABLE IF NOT EXISTS sa_subtasks(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL, role TEXT NOT NULL,
    status TEXT NOT NULL, depends_on_json TEXT NOT NULL, condition_json TEXT, risk TEXT NOT NULL,
    tools_json TEXT NOT NULL, deliverables_json TEXT NOT NULL, acceptance_json TEXT NOT NULL,
    child_task_id TEXT, position INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE(task_id, key)
  )`,
  `CREATE TABLE IF NOT EXISTS sa_task_dependencies(
    task_id TEXT NOT NULL, predecessor_key TEXT NOT NULL, successor_key TEXT NOT NULL, condition_type TEXT NOT NULL DEFAULT 'success',
    PRIMARY KEY(task_id, predecessor_key, successor_key)
  )`,
  `CREATE TABLE IF NOT EXISTS sa_task_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, subtask_id TEXT, from_state TEXT, to_state TEXT NOT NULL,
    reason TEXT NOT NULL, actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, evidence_json TEXT NOT NULL, created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sa_task_events_task ON sa_task_events(task_id, id)`,
  `CREATE TABLE IF NOT EXISTS sa_execution_attempts(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, request_id TEXT NOT NULL, attempt_no INTEGER NOT NULL,
    bot_id TEXT NOT NULL, host_id TEXT, conversation_id TEXT, client_msg_id TEXT NOT NULL, message_id TEXT,
    status TEXT NOT NULL, side_effect_uncertain INTEGER NOT NULL DEFAULT 0, error TEXT,
    created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
    UNIQUE(request_id, attempt_no), UNIQUE(client_msg_id)
  )`,
  `CREATE INDEX IF NOT EXISTS sa_attempts_task ON sa_execution_attempts(task_id, attempt_no)`,
  `CREATE INDEX IF NOT EXISTS sa_attempts_bot_finished ON sa_execution_attempts(bot_id, status, finished_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sa_subtasks_child ON sa_subtasks(child_task_id)`,
  `CREATE TABLE IF NOT EXISTS sa_artifacts(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, uri TEXT, text TEXT, sha256 TEXT, created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sa_artifacts_task ON sa_artifacts(task_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS sa_approvals(
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, task_id TEXT NOT NULL, content_hash TEXT NOT NULL, risk TEXT NOT NULL,
    scope_json TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    revoked_at INTEGER, used_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS sa_approvals_task ON sa_approvals(task_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sa_memories(
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, scope TEXT NOT NULL, scope_id TEXT, kind TEXT NOT NULL,
    content TEXT NOT NULL, source_task_id TEXT, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sa_memories_scope ON sa_memories(owner_id, scope, scope_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sa_roles(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, definition_json TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sa_capabilities(
    bot_id TEXT NOT NULL, host_id TEXT NOT NULL, tags_json TEXT NOT NULL, tools_json TEXT, max_concurrency INTEGER,
    permission_scope_json TEXT NOT NULL DEFAULT '[]', cost_score REAL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(bot_id, host_id)
  )`,
  `CREATE TABLE IF NOT EXISTS sa_audit_logs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, action TEXT NOT NULL, actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL, task_id TEXT, detail_json TEXT NOT NULL, created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sa_audit_owner ON sa_audit_logs(owner_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS sa_health_flags(
    task_id TEXT PRIMARY KEY, code TEXT NOT NULL, detail TEXT NOT NULL, detected_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sa_settings(
    owner_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL, updated_at INTEGER NOT NULL
  )`,
];

const V1_DOWN = [
  "DROP TABLE IF EXISTS sa_settings",
  "DROP TABLE IF EXISTS sa_health_flags",
  "DROP TABLE IF EXISTS sa_audit_logs",
  "DROP TABLE IF EXISTS sa_capabilities",
  "DROP TABLE IF EXISTS sa_roles",
  "DROP TABLE IF EXISTS sa_memories",
  "DROP TABLE IF EXISTS sa_approvals",
  "DROP TABLE IF EXISTS sa_artifacts",
  "DROP TABLE IF EXISTS sa_execution_attempts",
  "DROP TABLE IF EXISTS sa_task_events",
  "DROP TABLE IF EXISTS sa_task_dependencies",
  "DROP TABLE IF EXISTS sa_subtasks",
  "DROP TABLE IF EXISTS sa_tasks",
  "DROP TABLE IF EXISTS sa_projects",
];

export const SUPERAGENT_MIGRATIONS: readonly SuperAgentMigration[] = [
  { version: 1, name: "superagent_persistent_core_v1", up: V1_UP, down: V1_DOWN },
  {
    version: 2, name: "persist_required_tools",
    up: ["ALTER TABLE sa_tasks ADD COLUMN required_tools_json TEXT NOT NULL DEFAULT '[]'"],
    down: ["ALTER TABLE sa_tasks DROP COLUMN required_tools_json"],
  },
  {
    version: 3, name: "owner_acceptance",
    up: [
      // NULL opts older API clients out. An empty string still requests sign-off.
      "ALTER TABLE sa_tasks ADD COLUMN acceptance_criteria TEXT",
      "ALTER TABLE sa_tasks ADD COLUMN user_accepted_at INTEGER",
      "CREATE INDEX sa_tasks_owner_recent ON sa_tasks(owner_id,updated_at DESC,id)",
      "CREATE INDEX sa_tasks_inbox ON sa_tasks(owner_id,updated_at DESC,id) WHERE parent_id IS NULL",
    ],
    down: [
      "DROP INDEX sa_tasks_inbox",
      "DROP INDEX sa_tasks_owner_recent",
      "ALTER TABLE sa_tasks DROP COLUMN user_accepted_at",
      "ALTER TABLE sa_tasks DROP COLUMN acceptance_criteria",
    ],
  },
];

export function migrationChecksum(migration: SuperAgentMigration): string {
  return createHash("sha256").update(`${migration.version}:${migration.name}:${migration.up.join(";\n")}`).digest("hex");
}

export async function listAppliedMigrations(db: MigrationDb): Promise<Array<{ version: number; name: string; checksum: string; applied_at: number }>> {
  const exists = await db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='sa_migrations'");
  if (!exists) return [];
  return db.all("SELECT version,name,checksum,applied_at FROM sa_migrations ORDER BY version");
}

/** Applies pending migrations in strict version order. Each migration and its ledger row commit atomically. */
export async function runSuperAgentMigrations(db: MigrationDb, targetVersion?: number): Promise<{ applied: number[]; currentVersion: number }> {
  const applied: number[] = [];
  const ordered = [...SUPERAGENT_MIGRATIONS].sort((a, b) => a.version - b.version);
  // Ensure ledger exists first (outside target transaction if not present, or inside first transaction).
  for (const migration of ordered) {
    if (targetVersion !== undefined && migration.version > targetVersion) break;
    const already = await db.get<{ version: number; checksum: string }>("SELECT version,checksum FROM sa_migrations WHERE version=?", [migration.version]).catch(() => undefined);
    if (already) {
      if (already.checksum !== migrationChecksum(migration)) throw new Error(`superagent_migration_checksum_mismatch_v${migration.version}`);
      continue;
    }
    await db.transaction(async () => {
      await db.exec("CREATE TABLE IF NOT EXISTS sa_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)");
      for (const statement of migration.up) {
        if (statement.includes("CREATE TABLE IF NOT EXISTS sa_migrations(")) continue;
        await db.exec(statement);
      }
      await db.run("INSERT INTO sa_migrations(version,name,checksum,applied_at) VALUES(?,?,?,?)", [migration.version, migration.name, migrationChecksum(migration), Date.now()]);
    });
    applied.push(migration.version);
  }
  const rows = await listAppliedMigrations(db);
  const currentVersion = rows.length ? Math.max(...rows.map(r => r.version)) : 0;
  return { applied, currentVersion };
}

export type RollbackOptions = {
  toVersion: number; // roll back migrations strictly above this version; 0 removes all sa_ tables
  backupPath: string; // caller MUST supply a fresh backup destination; rollback refuses without it
};

/** Safe rollback: writes a full VACUUM INTO backup before dropping any sa_ table. */
export async function rollbackSuperAgentMigrations(
  db: MigrationDb & { vacuumInto?: (path: string) => Promise<void> },
  options: RollbackOptions,
): Promise<{ rolledBack: number[]; backupPath: string }> {
  if (!options.backupPath || !options.backupPath.trim()) throw new Error("superagent_rollback_requires_backup_path");
  const applied = await listAppliedMigrations(db);
  const toRollback = applied.filter(row => row.version > options.toVersion).sort((a, b) => b.version - a.version);
  if (!toRollback.length) return { rolledBack: [], backupPath: options.backupPath };
  await db.exec(`VACUUM INTO '${options.backupPath.replaceAll("'", "''")}'`);
  for (const row of toRollback) {
    const migration = SUPERAGENT_MIGRATIONS.find(m => m.version === row.version);
    if (!migration) throw new Error(`unknown_superagent_migration_${row.version}`);
    await db.transaction(async () => {
      for (const statement of migration.down) await db.exec(statement);
      await db.run("DELETE FROM sa_migrations WHERE version=?", [row.version]);
    });
  }
  if (options.toVersion === 0) await db.exec("DROP TABLE IF EXISTS sa_migrations");
  return { rolledBack: toRollback.map(r => r.version), backupPath: options.backupPath };
}
