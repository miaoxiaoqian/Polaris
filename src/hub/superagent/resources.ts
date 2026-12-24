import { randomUUID } from "node:crypto";
import { HubError } from "../errors.js";
import type { HubStore } from "../store.js";
import { normalizeWeights } from "../../superagent/router.js";
import { DEFAULT_ROUTER_WEIGHTS } from "../../superagent/types.js";
import { getRoleDefinition, mergeRoles, validateRoleDefinition } from "../../superagent/roles.js";
import { redactSecrets } from "../../superagent/security.js";
import type {
  AgentCapabilityProfile, MemoryRecord, ProjectPolicy, ProjectRecord,
  RoleDefinition, RoleId, RouterWeights,
} from "../../superagent/types.js";
import { DEFAULT_PROJECT_POLICY, rowToMemory, rowToProject, parseJson } from "./rows.js";
import type { MigrationDb } from "./migrations.js";

export type EngineSettings = {
  mode: "observe" | "auto" | "off";
  routerWeights: RouterWeights;
  approvalForMedium: boolean;
  maxConcurrentPerAgent: number;
  defaultIndependentReview: boolean;
  maxReviewRounds: number;
};

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  mode: "observe",
  routerWeights: { ...DEFAULT_ROUTER_WEIGHTS },
  approvalForMedium: false,
  maxConcurrentPerAgent: 3,
  defaultIndependentReview: false,
  maxReviewRounds: 2,
};

type RawDb = Pick<MigrationDb, "get" | "all" | "run">;

export class SuperAgentResources {
  constructor(private store: HubStore, private localHostId: string) {}
  private get db(): HubDatabaseLike { return this.store.db as unknown as HubDatabaseLike; }

  async getSettings(ownerId: string): Promise<EngineSettings> {
    return this.db.serial(() => this.getSettingsInTransaction(ownerId));
  }
  async getSettingsInTransaction(ownerId: string): Promise<EngineSettings> {
    const row = await this.db.get<{ settings_json: string }>("SELECT settings_json FROM sa_settings WHERE owner_id=?", [ownerId]);
    const saved = parseJson<Partial<EngineSettings>>(row?.settings_json, {});
    return {
      ...DEFAULT_ENGINE_SETTINGS,
      ...saved,
      mode: saved.mode === "auto" || saved.mode === "off" ? saved.mode : "observe",
      routerWeights: normalizeWeights(saved.routerWeights),
      approvalForMedium: saved.approvalForMedium === true,
      maxConcurrentPerAgent: Math.max(1, Math.min(32, Number(saved.maxConcurrentPerAgent) || DEFAULT_ENGINE_SETTINGS.maxConcurrentPerAgent)),
      maxReviewRounds: Math.max(0, Math.min(5, Number(saved.maxReviewRounds ?? DEFAULT_ENGINE_SETTINGS.maxReviewRounds) || 0)),
    };
  }

  async saveSettings(ownerId: string, raw: unknown): Promise<EngineSettings> {
    if (!raw || typeof raw !== "object") throw new HubError("invalid_settings", 400);
    const patch = raw as Record<string, unknown>;
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const current = await this.getSettingsInTransaction(ownerId);
      const next: EngineSettings = {
        ...current,
        mode: patch.mode === undefined ? current.mode : patch.mode === "auto" || patch.mode === "off" ? patch.mode : patch.mode === "observe" ? "observe" : (() => { throw new HubError("invalid_mode", 400); })(),
        routerWeights: patch.routerWeights ? normalizeWeights({ ...current.routerWeights, ...(patch.routerWeights as Partial<RouterWeights>) }) : current.routerWeights,
        approvalForMedium: patch.approvalForMedium === undefined ? current.approvalForMedium : Boolean(patch.approvalForMedium),
        maxConcurrentPerAgent: patch.maxConcurrentPerAgent === undefined ? current.maxConcurrentPerAgent : Math.max(1, Math.min(32, Number(patch.maxConcurrentPerAgent) || 3)),
        defaultIndependentReview: patch.defaultIndependentReview === undefined ? current.defaultIndependentReview : Boolean(patch.defaultIndependentReview),
        maxReviewRounds: patch.maxReviewRounds === undefined ? current.maxReviewRounds : Math.max(0, Math.min(5, Number(patch.maxReviewRounds) || 0)),
      };
      await this.db.run("INSERT OR REPLACE INTO sa_settings(owner_id,settings_json,updated_at) VALUES(?,?,?)", [ownerId, JSON.stringify(next), Date.now()]);
      await this.auditRaw(ownerId, "settings.updated", ownerId, null, { mode: next.mode });
      return next;
    });
  }

  // Projects
  async listProjects(ownerId: string): Promise<ProjectRecord[]> {
    return this.db.serial(() => this.listProjectsInTransaction(ownerId));
  }
  async listProjectsInTransaction(ownerId: string): Promise<ProjectRecord[]> {
    const rows = await this.db.all<Record<string, unknown>>("SELECT * FROM sa_projects WHERE owner_id=? ORDER BY created_at, id", [ownerId]);
    return rows.map(rowToProject);
  }
  async saveProject(ownerId: string, raw: unknown, existingId?: string): Promise<ProjectRecord> {
    const input = (raw ?? {}) as Record<string, unknown>;
    const name = String(input.name ?? "").trim();
    if (!name || name.length > 120) throw new HubError("invalid_project_name", 400);
    const policyPatch = input.policy && typeof input.policy === "object" ? input.policy as Partial<ProjectPolicy> : {};
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const now = Date.now();
      const existing = existingId ? await this.db.get<Record<string, unknown>>("SELECT * FROM sa_projects WHERE owner_id=? AND id=?", [ownerId, existingId]) : undefined;
      if (existingId && !existing) throw new HubError("project_not_found", 404);
      const prev = existing ? rowToProject(existing).policy : DEFAULT_PROJECT_POLICY;
      const policy: ProjectPolicy = {
        approvalForMedium: policyPatch.approvalForMedium === undefined ? prev.approvalForMedium : Boolean(policyPatch.approvalForMedium),
        autoDispatchLowMedium: policyPatch.autoDispatchLowMedium === undefined ? prev.autoDispatchLowMedium : Boolean(policyPatch.autoDispatchLowMedium),
        maxConcurrentTasks: Math.max(1, Math.min(32, Number(policyPatch.maxConcurrentTasks ?? prev.maxConcurrentTasks) || 8)),
        maxReviewRounds: Math.max(0, Math.min(5, Number(policyPatch.maxReviewRounds ?? prev.maxReviewRounds) || 0)),
        defaultReview: policyPatch.defaultReview === undefined ? prev.defaultReview : Boolean(policyPatch.defaultReview),
      };
      const id = existingId ?? `prj_${randomUUID().replaceAll("-", "")}`;
      const project: ProjectRecord = {
        id, ownerId, name, description: String(input.description ?? (existing ? rowToProject(existing).description : "")).slice(0, 2000),
        workspacePath: input.workspacePath === null ? null : input.workspacePath !== undefined ? String(input.workspacePath).slice(0, 4096) : (existing ? (existing.workspace_path as string | null) : null),
        preferredHostId: input.preferredHostId === null ? null : input.preferredHostId !== undefined ? String(input.preferredHostId).slice(0, 128) : (existing ? (existing.preferred_host_id as string | null) : null),
        policy, createdAt: existing ? Number(existing.created_at) : now, updatedAt: now,
      };
      await this.db.run(
        "INSERT OR REPLACE INTO sa_projects(id,owner_id,name,description,workspace_path,preferred_host_id,policy_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        [project.id, ownerId, project.name, project.description, project.workspacePath, project.preferredHostId, JSON.stringify(policy), project.createdAt, now],
      );
      await this.auditRaw(ownerId, existing ? "project.updated" : "project.created", ownerId, null, { projectId: id });
      return project;
    });
  }
  async deleteProject(ownerId: string, id: string): Promise<{ deleted: boolean }> {
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      // Never delete user tasks with the project: detach project association only.
      await this.db.run("UPDATE sa_tasks SET project_id=NULL, updated_at=? WHERE owner_id=? AND project_id=?", [Date.now(), ownerId, id]);
      const result = await this.db.run("DELETE FROM sa_projects WHERE owner_id=? AND id=?", [ownerId, id]);
      await this.auditRaw(ownerId, "project.deleted", ownerId, null, { projectId: id });
      return { deleted: true, ...(result ?? {}) };
    });
  }

  // Memories
  async listMemories(ownerId: string, filter?: { scope?: string; scopeId?: string; kind?: string; query?: string }): Promise<MemoryRecord[]> {
    return this.db.serial(async () => {
      const clauses = ["owner_id=?"]; const params: unknown[] = [ownerId];
      if (filter?.scope) { clauses.push("scope=?"); params.push(filter.scope); }
      if (filter?.scopeId !== undefined) { clauses.push("(scope_id=? OR scope_id IS NULL)"); params.push(filter.scopeId); }
      if (filter?.kind) { clauses.push("kind=?"); params.push(filter.kind); }
      if (filter?.query?.trim()) { clauses.push("content LIKE ?"); params.push(`%${filter.query.trim().slice(0, 100)}%`); }
      const rows = await this.db.all<Record<string, unknown>>(`SELECT * FROM sa_memories WHERE ${clauses.join(" AND ")} ORDER BY pinned DESC, updated_at DESC LIMIT 1000`, params);
      return rows.map(rowToMemory);
    });
  }
  async saveMemory(ownerId: string, raw: unknown, existingId?: string): Promise<MemoryRecord> {
    const input = (raw ?? {}) as Record<string, unknown>;
    const content = String(input.content ?? "").trim();
    if (!content || content.length > 8000) throw new HubError("invalid_memory_content", 400);
    const scope = input.scope === "global" || input.scope === "agent" || input.scope === "project" ? input.scope : "project";
    const kind = ["decision", "preference", "issue", "experience", "summary"].includes(String(input.kind)) ? String(input.kind) : "experience";
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const now = Date.now();
      const existing = existingId ? await this.db.get<Record<string, unknown>>("SELECT * FROM sa_memories WHERE owner_id=? AND id=?", [ownerId, existingId]) : undefined;
      if (existingId && !existing) throw new HubError("memory_not_found", 404);
      const prev = existing ? rowToMemory(existing) : undefined;
      const mem: MemoryRecord = {
        id: existingId ?? `mem_${randomUUID().replaceAll("-", "")}`, ownerId, scope: prev ? prev.scope : scope,
        scopeId: prev ? prev.scopeId : (input.scopeId ? String(input.scopeId).slice(0, 128) : null),
        kind: (prev ? prev.kind : kind) as MemoryRecord["kind"],
        content,
        sourceTaskId: prev ? prev.sourceTaskId : (input.sourceTaskId ? String(input.sourceTaskId) : null),
        pinned: input.pinned === undefined ? (prev?.pinned ?? false) : Boolean(input.pinned),
        createdAt: prev?.createdAt ?? now, updatedAt: now,
      };
      if (input.kind && kind !== prev?.kind) mem.kind = kind as MemoryRecord["kind"];
      await this.db.run(
        "INSERT OR REPLACE INTO sa_memories(id,owner_id,scope,scope_id,kind,content,source_task_id,pinned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        [mem.id, ownerId, mem.scope, mem.scopeId, mem.kind, mem.content, mem.sourceTaskId, mem.pinned ? 1 : 0, mem.createdAt, now],
      );
      await this.auditRaw(ownerId, prev ? "memory.updated" : "memory.created", ownerId, mem.sourceTaskId, { memoryId: mem.id, kind: mem.kind });
      return mem;
    });
  }
  async deleteMemory(ownerId: string, id: string): Promise<{ deleted: boolean }> {
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      await this.db.run("DELETE FROM sa_memories WHERE owner_id=? AND id=?", [ownerId, id]);
      await this.auditRaw(ownerId, "memory.deleted", ownerId, null, { memoryId: id });
      return { deleted: true };
    });
  }
  /** Deterministic context compression: keeps pinned & newest memories, folds the rest into a summary record in one transaction. */
  async summarizeMemories(ownerId: string, input: { scope: MemoryRecord["scope"]; scopeId?: string | null; keepRecent?: number }): Promise<{ summary: MemoryRecord | null; foldedCount: number }> {
    const keepRecent = Math.max(5, Math.min(200, input.keepRecent ?? 30));
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const rows = await this.db.all<Record<string, unknown>>(
        "SELECT * FROM sa_memories WHERE owner_id=? AND scope=? AND (scope_id IS ? OR scope_id=?) AND kind!='summary' ORDER BY pinned DESC, updated_at DESC",
        [ownerId, input.scope, input.scopeId ?? null, input.scopeId ?? null],
      );
      if (rows.length <= keepRecent) return { summary: null, foldedCount: 0 };
      const toFold = rows.slice(keepRecent).map(rowToMemory);
      const bullets = toFold.map(m => `- [${m.kind}] ${m.content.replace(/\s+/g, " ").slice(0, 220)}`);
      const content = `【记忆压缩摘要 · ${toFold.length} 条早期记录 · ${new Date().toISOString().slice(0, 10)}】\n${bullets.join("\n")}`.slice(0, 7800);
      const now = Date.now();
      const mem: MemoryRecord = { id: `mem_${randomUUID().replaceAll("-", "")}`, ownerId, scope: input.scope, scopeId: input.scopeId ?? null, kind: "summary", content, sourceTaskId: null, pinned: true, createdAt: now, updatedAt: now };
      await this.db.run("INSERT INTO sa_memories(id,owner_id,scope,scope_id,kind,content,source_task_id,pinned,created_at,updated_at) VALUES(?,?,?,?,?,?,NULL,1,?,?)",
        [mem.id, ownerId, mem.scope, mem.scopeId, mem.kind, mem.content, now, now]);
      for (const m of toFold) await this.db.run("DELETE FROM sa_memories WHERE owner_id=? AND id=?", [ownerId, m.id]);
      await this.auditRaw(ownerId, "memory.summarized", ownerId, null, { foldedCount: toFold.length });
      return { summary: mem, foldedCount: toFold.length };
    });
  }

  // Roles
  async listRoles(ownerId: string): Promise<RoleDefinition[]> {
    return this.db.serial(() => this.listRolesInTransaction(ownerId));
  }
  async listRolesInTransaction(ownerId: string): Promise<RoleDefinition[]> {
    const rows = await this.db.all<{ definition_json: string }>("SELECT definition_json FROM sa_roles ORDER BY id");
    return mergeRoles(rows.map(r => parseJson<RoleDefinition>(r.definition_json, getRoleDefinition("developer"))).filter(r => r && r.id));
  }
  async saveRole(ownerId: string, raw: unknown): Promise<RoleDefinition> {
    const input = (raw ?? {}) as Partial<RoleDefinition>;
    const existing = input.id ? await this.db.get<{ definition_json: string }>("SELECT definition_json FROM sa_roles WHERE id=?", [input.id]) : undefined;
    const base = existing ? parseJson<RoleDefinition>(existing.definition_json, getRoleDefinition(input.id!)) : getRoleDefinition(input.id ?? "developer");
    const candidate: RoleDefinition = {
      ...base,
      ...input,
      label: String(input.label ?? base.label).slice(0, 64),
      description: String(input.description ?? base.description).slice(0, 500),
      requiredCapabilities: (input.requiredCapabilities ?? base.requiredCapabilities).map(String),
      preferredCapabilities: (input.preferredCapabilities ?? base.preferredCapabilities).map(String),
      preferredTools: (input.preferredTools ?? base.preferredTools).map(String),
      systemInstruction: String(input.systemInstruction ?? base.systemInstruction).slice(0, 4000),
      builtin: base.builtin,
    };
    const error = validateRoleDefinition(candidate);
    if (error) throw new HubError("invalid_role", 400);
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      await this.db.run("INSERT OR REPLACE INTO sa_roles(id,name,definition_json,builtin,updated_at) VALUES(?,?,?,?,?)",
        [candidate.id, candidate.name, JSON.stringify(candidate), candidate.builtin ? 1 : 0, Date.now()]);
      await this.auditRaw(ownerId, "role.saved", ownerId, null, { roleId: candidate.id });
      return candidate;
    });
  }
  async deleteRole(ownerId: string, id: string): Promise<{ deleted: boolean; resetBuiltin: boolean }> {
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const baseBuiltin = mergeRoles([]).some(r => r.id === id);
      await this.db.run("DELETE FROM sa_roles WHERE id=?", [id]); // builtin rows here are overrides; deleting restores default
      await this.auditRaw(ownerId, "role.deleted_or_reset", ownerId, null, { roleId: id, resetBuiltin: baseBuiltin });
      return { deleted: true, resetBuiltin: baseBuiltin };
    });
  }

  // Capability overrides
  async saveCapabilityOverride(ownerId: string, botId: string, hostId: string, raw: unknown): Promise<void> {
    const input = (raw ?? {}) as Record<string, unknown>;
    const tags = Array.isArray(input.capabilityTags) ? input.capabilityTags.map(String).map(s => s.trim()).filter(Boolean).slice(0, 32) : [];
    const tools = Array.isArray(input.tools) ? input.tools.map(String).slice(0, 64) : null;
    const maxConcurrency = input.maxConcurrency === null ? null : input.maxConcurrency !== undefined ? Math.max(1, Math.min(32, Number(input.maxConcurrency) || 1)) : undefined;
    const costScore = input.costScore === null ? null : input.costScore !== undefined ? Math.max(0, Math.min(1, Number(input.costScore) || 0)) : undefined;
    const permissionScope = Array.isArray(input.permissionScope) ? input.permissionScope.map(String).slice(0, 32) : [];
    return this.db.transaction(async () => {
      await this.store.requireOwner(ownerId);
      const prev = await this.db.get<Record<string, unknown>>("SELECT * FROM sa_capabilities WHERE bot_id=? AND host_id=?", [botId, hostId]);
      const nextTags = Array.isArray(input.capabilityTags) ? tags : prev ? parseJson<string[]>(String(prev.tags_json), []) : [];
      const nextTools = input.tools !== undefined ? tools : prev ? (prev.tools_json ? parseJson<string[]>(String(prev.tools_json), []) : null) : null;
      const nextMax = maxConcurrency !== undefined ? maxConcurrency : prev ? (prev.max_concurrency as number | null) : null;
      const nextCost = costScore !== undefined ? costScore : prev ? (prev.cost_score as number | null) : null;
      await this.db.run("INSERT OR REPLACE INTO sa_capabilities(bot_id,host_id,tags_json,tools_json,max_concurrency,permission_scope_json,cost_score,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        [botId, hostId, JSON.stringify(nextTags), nextTools ? JSON.stringify(nextTools) : null, nextMax, JSON.stringify(permissionScope.length ? permissionScope : prev ? parseJson<string[]>(String(prev.permission_scope_json), []) : []), nextCost, ownerId, Date.now()]);
      await this.auditRaw(ownerId, "capability.configured", ownerId, null, { botId, tags: nextTags.length });
    });
  }

  async auditRaw(ownerId: string, action: string, actorId: string, taskId: string | null, detail: Record<string, unknown>, actorType = "user"): Promise<void> {
    await this.db.run(
      "INSERT INTO sa_audit_logs(owner_id,action,actor_type,actor_id,task_id,detail_json,created_at) VALUES(?,?,?,?,?,?,?)",
      [ownerId, action, actorType, actorId, taskId, JSON.stringify(redactSecrets(detail)), Date.now()],
    );
  }

  async exportData(ownerId: string): Promise<Record<string, unknown>> {
    return this.db.serial(async () => {
      const table = async (name: string) => this.db.all(`SELECT * FROM ${name} WHERE owner_id=?`, [ownerId]).catch(() => []);
      const [projects, tasks, approvals, memories, settings] = await Promise.all([
        table("sa_projects"), table("sa_tasks"), table("sa_approvals"), table("sa_memories"), table("sa_settings"),
      ]);
      const taskIds = new Set((tasks as Array<{ id: string }>).map(t => t.id));
      const allEvents = await this.db.all<Record<string, unknown>>("SELECT * FROM sa_task_events ORDER BY id").catch(() => []);
      const allAttempts = await this.db.all<Record<string, unknown>>("SELECT * FROM sa_execution_attempts").catch(() => []);
      const roles = await this.db.all("SELECT * FROM sa_roles").catch(() => []);
      return {
        format: "polaris-superagent-export-v1", exportedAt: Date.now(), ownerId: undefined,
        projects, tasks, approvals, memories, settings, roles,
        events: allEvents.filter(e => taskIds.has(String(e.task_id))),
        attempts: allAttempts.filter(a => taskIds.has(String(a.task_id))),
      };
    });
  }
}

type HubDatabaseLike = MigrationDb & {
  serial<T>(operation: () => Promise<T>): Promise<T>;
};

export function defaultAgentCapabilityFallback(botId: string, name: string, hostId: string, hostName: string): AgentCapabilityProfile {
  return {
    botId, name, hostId, hostName, hostOnline: true, online: true, deleted: false, readOnly: false, hasPermission: true,
    engine: "", model: "", currentLoad: null, maxConcurrency: null, capabilityTags: [], tools: null, workspacePath: null,
    workspaceAccessible: null, permissionScope: [], contextCapacityTokens: null, successRate: null, successSampleCount: 0,
    avgResponseMs: null, quotaRemaining: null, costScore: null, lastHeartbeatAt: null, unknownFields: [], capabilitiesSource: "partially_observed",
  };
}
