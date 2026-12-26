import { HubError } from "../errors.js";
import type { SuperAgentEngine, CreateTaskInput, DispatchOptions, ApproveOptions, UpdateTaskInput, ExternalReviewInput } from "./engine.js";

export type SuperAgentRouteContext = {
  route: string;
  method: string;
  query: URLSearchParams;
  userId: string;
  engine: SuperAgentEngine | undefined;
  validateInQueue: () => Promise<void>;
  requireOwner: () => Promise<void>;
  readBody: (limit?: number) => Promise<unknown>;
  reply: (status: number, value: unknown) => Promise<void>;
};

const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;

function idFromParam(raw: string): string {
  if (!SAFE_ID.test(raw)) throw new HubError("invalid_id", 400);
  return raw;
}

/** Handles /api/superagent/* routes. Returns true when the route matched (even on 404 method mismatch). */
export async function handleSuperAgentRoute(ctx: SuperAgentRouteContext): Promise<boolean> {
  const { route, method } = ctx;
  if (route !== "/api/superagent" && !route.startsWith("/api/superagent/")) return false;
  if (!ctx.engine) throw new HubError("superagent_unavailable", 503);
  const engine = ctx.engine;
  const sub = route.slice("/api/superagent".length) || "/";
  const seg = sub.split("/").filter(Boolean).map(decodeURIComponent);

  if (seg.length === 0) {
    await ctx.requireOwner();
    if (method !== "GET") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, await engine.overview(ctx.userId));
    return true;
  }

  const head = seg[0]!;

  if (head === "overview" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "GET") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, await engine.overview(ctx.userId));
    return true;
  }

  if (head === "capabilities") {
    await ctx.requireOwner();
    if (seg.length === 1 && method === "GET") {
      await ctx.reply(200, { capabilities: await engine.listCapabilityProfiles(ctx.userId) });
      return true;
    }
    if (seg.length === 2 && method === "PUT") {
      const botId = idFromParam(seg[1]!);
      const body = (await ctx.readBody()) as Record<string, unknown>;
      await engine.resources.saveCapabilityOverride(ctx.userId, botId, String(body.hostId ?? engine.localHostId), body);
      await ctx.reply(200, { ok: true, capabilities: await engine.listCapabilityProfiles(ctx.userId) });
      return true;
    }
    throw new HubError("method_not_allowed", 405);
  }

  if (head === "route-preview" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "POST") throw new HubError("method_not_allowed", 405);
    const body = (await ctx.readBody()) as Record<string, unknown>;
    await ctx.reply(200, await engine.routePreview(ctx.userId, {
      prompt: String(body.prompt ?? ""),
      ...(body.role ? { role: String(body.role) } : {}),
      ...(body.workspacePath !== undefined ? { workspacePath: body.workspacePath as string | null } : {}),
      ...(Array.isArray(body.requiredTools) ? { requiredTools: body.requiredTools.map(String) } : {}),
      ...(body.targetBotId ? { targetBotId: String(body.targetBotId) } : {}),
      ...(body.targetHostId ? { targetHostId: String(body.targetHostId) } : {}),
    }));
    return true;
  }

  if (head === "conversations" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "GET") throw new HubError("method_not_allowed",405);
    const focus = ctx.query.get("focus");
    await ctx.reply(200,await engine.conversationLinks(ctx.userId,focus ? idFromParam(focus) : undefined));
    return true;
  }

  if (head === "tasks") {
    await ctx.requireOwner();
    if (seg.length === 1) {
      if (method === "GET") {
        await ctx.reply(200, {
          tasks: await engine.listTasks(ctx.userId, {
            ...(ctx.query.get("state") ? { state: ctx.query.get("state")! } : {}),
            ...(ctx.query.get("projectId") ? { projectId: ctx.query.get("projectId")! } : {}),
            ...(ctx.query.get("kind") ? { kind: ctx.query.get("kind")! } : {}),
            ...(ctx.query.get("query") ? { query: ctx.query.get("query")! } : {}),
            ...(ctx.query.get("limit") ? { limit: Number(ctx.query.get("limit")) } : {}),
          }, ctx.query.get("compact") === "1"),
        });
        return true;
      }
      if (method === "POST") {
        const body = (await ctx.readBody(1024 * 1024)) as CreateTaskInput;
        const result = await engine.createTask(ctx.userId, body, ctx.validateInQueue);
        await ctx.reply(result.created ? 201 : 200, result);
        return true;
      }
      throw new HubError("method_not_allowed", 405);
    }
    if (seg[1] === "legacy-migrate" && seg.length === 2) {
      if (method !== "POST") throw new HubError("method_not_allowed", 405);
      const body = (await ctx.readBody(4 * 1024 * 1024)) as { items?: unknown };
      await ctx.reply(200, await engine.migrateLegacy(ctx.userId, body.items ?? body, ctx.validateInQueue));
      return true;
    }

    const taskId = idFromParam(seg[1]!);
    if (seg.length === 2) {
      if (method === "GET") { await ctx.reply(200, await engine.taskDetail(ctx.userId, taskId)); return true; }
      if (method === "PATCH" || method === "PUT") {
        const body = (await ctx.readBody()) as UpdateTaskInput;
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new HubError("invalid_task_action", 400);
        await ctx.reply(200, { task: await engine.updateTask(ctx.userId, taskId, body, ctx.validateInQueue) });
        return true;
      }
      throw new HubError("method_not_allowed", 405);
    }
    const action = seg[2];
    if (seg.length !== 3 || method !== "POST") throw new HubError("method_not_allowed", 405);
    const body = await ctx.readBody(1024 * 1024) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HubError("invalid_task_action", 400);
    if (body.expectedVersion !== undefined && (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1))
      throw new HubError("invalid_task_version", 400);
    switch (action) {
      case "accept":
      case "revise":
        await ctx.reply(200, { task: await engine.decideDelivery(ctx.userId, taskId, action, body.expectedVersion, body.feedback, ctx.validateInQueue) });
        return true;
      case "dispatch":
        await ctx.reply(200, await engine.dispatchTask(ctx.userId, taskId, body as DispatchOptions, ctx.validateInQueue));
        return true;
      case "approve":
        await ctx.reply(200, await engine.approveTask(ctx.userId, taskId, body as ApproveOptions, ctx.validateInQueue));
        return true;
      case "pause":
        await ctx.reply(200, await engine.pauseTask(ctx.userId, taskId, (body.scope as "dispatch" | "execution" | "auto") ?? "auto", ctx.validateInQueue, body.expectedVersion as number | undefined));
        return true;
      case "resume":
        await ctx.reply(200, await engine.resumeTask(ctx.userId, taskId, body, ctx.validateInQueue));
        return true;
      case "cancel":
        await ctx.reply(200, await engine.cancelTask(ctx.userId, taskId, ctx.validateInQueue, body.expectedVersion as number | undefined));
        return true;
      case "retry":
        await ctx.reply(200, await engine.retryTask(ctx.userId, taskId, body, ctx.validateInQueue));
        return true;
      case "review-report":
        await ctx.reply(200, await engine.submitExternalReview(ctx.userId, taskId, body as ExternalReviewInput, ctx.validateInQueue));
        return true;
      case "handoff":
        await ctx.reply(200, { handoff: await engine.createHandoffForTask(ctx.userId, taskId, body as Parameters<SuperAgentEngine["createHandoffForTask"]>[2]) });
        return true;
      default:
        throw new HubError("not_found", 404);
    }
  }

  if (head === "approvals" && seg.length === 3 && seg[2] === "revoke") {
    await ctx.requireOwner();
    if (method !== "POST") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, await engine.revokeApproval(ctx.userId, idFromParam(seg[1]!), ctx.validateInQueue));
    return true;
  }

  if (head === "projects") {
    await ctx.requireOwner();
    if (seg.length === 1) {
      if (method === "GET") { await ctx.reply(200, { projects: await engine.resources.listProjects(ctx.userId) }); return true; }
      if (method === "POST") { await ctx.reply(201, { project: await engine.resources.saveProject(ctx.userId, await ctx.readBody()) }); return true; }
    }
    if (seg.length === 2) {
      const id = idFromParam(seg[1]!);
      if (method === "PUT") { await ctx.reply(200, { project: await engine.resources.saveProject(ctx.userId, await ctx.readBody(), id) }); return true; }
      if (method === "DELETE") { await ctx.reply(200, await engine.resources.deleteProject(ctx.userId, id)); return true; }
    }
    throw new HubError("method_not_allowed", 405);
  }

  if (head === "memories") {
    await ctx.requireOwner();
    if (seg.length === 1) {
      if (method === "GET") {
        await ctx.reply(200, { memories: await engine.resources.listMemories(ctx.userId, {
          ...(ctx.query.get("scope") ? { scope: ctx.query.get("scope")! } : {}),
          ...(ctx.query.get("scopeId") ? { scopeId: ctx.query.get("scopeId")! } : {}),
          ...(ctx.query.get("kind") ? { kind: ctx.query.get("kind")! } : {}),
          ...(ctx.query.get("query") ? { query: ctx.query.get("query")! } : {}),
        }) });
        return true;
      }
      if (method === "POST") { await ctx.reply(201, { memory: await engine.resources.saveMemory(ctx.userId, await ctx.readBody()) }); return true; }
    }
    if (seg.length === 2 && seg[1] === "summarize" && method === "POST") {
      await ctx.reply(200, await engine.resources.summarizeMemories(ctx.userId, (await ctx.readBody()) as Parameters<SuperAgentEngine["resources"]["summarizeMemories"]>[1]));
      return true;
    }
    if (seg.length === 2) {
      const id = idFromParam(seg[1]!);
      if (method === "PUT") { await ctx.reply(200, { memory: await engine.resources.saveMemory(ctx.userId, await ctx.readBody(), id) }); return true; }
      if (method === "DELETE") { await ctx.reply(200, await engine.resources.deleteMemory(ctx.userId, id)); return true; }
    }
    throw new HubError("method_not_allowed", 405);
  }

  if (head === "roles") {
    await ctx.requireOwner();
    if (seg.length === 1) {
      if (method === "GET") { await ctx.reply(200, { roles: await engine.resources.listRoles(ctx.userId) }); return true; }
      if (method === "POST" || method === "PUT") { await ctx.reply(200, { role: await engine.resources.saveRole(ctx.userId, await ctx.readBody()) }); return true; }
    }
    if (seg.length === 2) {
      const id = idFromParam(seg[1]!);
      if (method === "PUT") { await ctx.reply(200, { role: await engine.resources.saveRole(ctx.userId, { ...((await ctx.readBody()) as object), id }) }); return true; }
      if (method === "DELETE") { await ctx.reply(200, await engine.resources.deleteRole(ctx.userId, id)); return true; }
    }
    throw new HubError("method_not_allowed", 405);
  }

  if (head === "settings" && seg.length === 1) {
    await ctx.requireOwner();
    if (method === "GET") { await ctx.reply(200, { settings: await engine.resources.getSettings(ctx.userId) }); return true; }
    if (method === "PUT") { await ctx.reply(200, { settings: await engine.resources.saveSettings(ctx.userId, await ctx.readBody()) }); return true; }
    throw new HubError("method_not_allowed", 405);
  }

  if (head === "export" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "GET") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, await engine.resources.exportData(ctx.userId));
    return true;
  }

  if (head === "reconcile" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "POST") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, await engine.reconcile(ctx.userId));
    return true;
  }

  if (head === "health-check" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "POST") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, { flags: await engine.inspectHealth(ctx.userId) });
    return true;
  }

  if (head === "migrations" && seg.length === 1) {
    await ctx.requireOwner();
    if (method !== "GET") throw new HubError("method_not_allowed", 405);
    await ctx.reply(200, { migrations: await engine.listMigrations() });
    return true;
  }

  throw new HubError("not_found", 404);
}
