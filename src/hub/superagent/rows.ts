import { computeApprovalContentHash } from "../../superagent/risk.js";
import type {
  ApprovalRecord, ExecutionAttempt, MemoryRecord, ProjectPolicy, ProjectRecord,
  SuperAgentTask, TaskArtifact, TaskPlan, RoleId, RiskLevel, TaskState, HandoffPackage, ReviewReport, PauseScope,
} from "../../superagent/types.js";

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export type TaskRow = Record<string, unknown> & { id: string };

export function bindingForTask(task: Pick<SuperAgentTask, "id" | "prompt" | "targetHostId" | "targetBotId" | "workspacePath" | "risk">) {
  return {
    taskId: task.id,
    prompt: task.prompt,
    hostId: task.targetHostId,
    botId: task.targetBotId,
    workspacePath: task.workspacePath,
    risk: task.risk,
  };
}

export function computeTaskBindingHash(task: Parameters<typeof bindingForTask>[0]): string {
  return computeApprovalContentHash(bindingForTask(task));
}

export function rowToTask(row: Record<string, unknown>): SuperAgentTask {
  const str = (key: string): string | null => (typeof row[key] === "string" ? (row[key] as string) : null);
  const num = (key: string, fallback = 0): number => (typeof row[key] === "number" ? (row[key] as number) : fallback);
  const nullableNum = (key: string): number | null => (typeof row[key] === "number" ? (row[key] as number) : null);
  return {
    id: String(row.id),
    requestId: str("request_id") ?? "",
    ownerId: str("owner_id") ?? "",
    projectId: str("project_id"),
    parentId: str("parent_id"),
    kind: (str("kind") ?? "task") as SuperAgentTask["kind"],
    title: str("title") ?? "",
    prompt: str("prompt") ?? "",
    contentHash: str("content_hash") ?? "",
    role: (str("role") ?? "developer") as RoleId,
    state: (str("state") ?? "pending") as TaskState,
    risk: (str("risk") ?? "LOW") as RiskLevel,
    riskFactors: parseJson<string[]>(str("risk_factors_json"), []),
    targetHostId: str("target_host_id"),
    targetHostName: str("target_host_name"),
    targetBotId: str("target_bot_id"),
    botName: str("bot_name"),
    workspacePath: str("workspace_path"),
    manualTarget: num("manual_target") === 1,
    conversationId: str("conversation_id"),
    messageId: str("message_id"),
    dispatchRequestId: str("dispatch_request_id"),
    pauseScope: str("pause_scope") as PauseScope | null,
    requiredTools: parseJson<string[]>(str("required_tools_json"), []),
    capabilityLimits: parseJson<string[]>(str("capability_limits_json"), []),
    plan: parseJson<TaskPlan | null>(str("plan_json"), null),
    handoff: parseJson<HandoffPackage | null>(str("handoff_json"), null),
    reviewRound: num("review_round"),
    maxReviewRounds: num("max_review_rounds", 2),
    maxRetries: num("max_retries", 2),
    retryCount: num("retry_count"),
    independentReview: num("independent_review", 1) === 1,
    reviewerBotId: str("reviewer_bot_id"),
    reviewerTaskId: str("reviewer_task_id"),
    lastReview: parseJson<ReviewReport | null>(str("last_review_json"), null),
    result: str("result"),
    acceptanceCriteria: str("acceptance_criteria"),
    userAcceptedAt: nullableNum("user_accepted_at"),
    deliverables: parseJson<TaskArtifact[]>(str("deliverables_json"), []),
    error: str("error"),
    nextAttemptAt: nullableNum("next_attempt_at"),
    priority: num("priority"),
    modeAtCreate: str("mode_at_create") ?? "observe",
    version: num("version", 1),
    createdAt: num("created_at"),
    updatedAt: num("updated_at"),
    startedAt: nullableNum("started_at"),
    finishedAt: nullableNum("finished_at"),
  };
}

export function rowToApproval(row: Record<string, unknown>): ApprovalRecord {
  const s = (k: string) => (typeof row[k] === "string" ? row[k] as string : "");
  return {
    id: s("id"), ownerId: s("owner_id"), taskId: s("task_id"), contentHash: s("content_hash"),
    risk: (s("risk") || "LOW") as ApprovalRecord["risk"],
    scope: parseJson<ApprovalRecord["scope"]>(s("scope_json"), { botId: null, hostId: null, workspacePath: null, allowedTools: [], maxScope: "" }),
    createdBy: s("created_by"),
    createdAt: Number(row.created_at) || 0, expiresAt: Number(row.expires_at) || 0,
    revokedAt: typeof row.revoked_at === "number" ? row.revoked_at : null,
    usedAt: typeof row.used_at === "number" ? row.used_at : null,
  };
}

export function rowToAttempt(row: Record<string, unknown>): ExecutionAttempt {
  const s = (k: string) => (typeof row[k] === "string" ? row[k] as string : "");
  const ns = (k: string) => (typeof row[k] === "string" ? row[k] as string : null);
  return {
    id: s("id"), taskId: s("task_id"), requestId: s("request_id"), attemptNo: Number(row.attempt_no) || 1,
    botId: s("bot_id"), hostId: ns("host_id"), conversationId: ns("conversation_id"), clientMsgId: s("client_msg_id"),
    messageId: ns("message_id"),
    status: (s("status") || "prepared") as ExecutionAttempt["status"],
    sideEffectUncertain: Number(row.side_effect_uncertain) === 1,
    error: ns("error"),
    createdAt: Number(row.created_at) || 0,
    startedAt: typeof row.started_at === "number" ? row.started_at : null,
    finishedAt: typeof row.finished_at === "number" ? row.finished_at : null,
  };
}

export const DEFAULT_PROJECT_POLICY: ProjectPolicy = {
  approvalForMedium: false, autoDispatchLowMedium: false, maxConcurrentTasks: 8, maxReviewRounds: 2, defaultReview: false,
};

export function rowToProject(row: Record<string, unknown>): ProjectRecord {
  const s = (k: string) => (typeof row[k] === "string" ? row[k] as string : "");
  return {
    id: s("id"), ownerId: s("owner_id"), name: s("name"), description: s("description"),
    workspacePath: (row.workspace_path as string | null) ?? null, preferredHostId: (row.preferred_host_id as string | null) ?? null,
    policy: { ...DEFAULT_PROJECT_POLICY, ...parseJson<Partial<ProjectPolicy>>(s("policy_json"), {}) },
    createdAt: Number(row.created_at) || 0, updatedAt: Number(row.updated_at) || 0,
  };
}

export function rowToMemory(row: Record<string, unknown>): MemoryRecord {
  const s = (k: string) => (typeof row[k] === "string" ? row[k] as string : "");
  return {
    id: s("id"), ownerId: s("owner_id"), scope: (s("scope") || "project") as MemoryRecord["scope"], scopeId: (row.scope_id as string | null) ?? null,
    kind: (s("kind") || "experience") as MemoryRecord["kind"], content: s("content"), sourceTaskId: (row.source_task_id as string | null) ?? null,
    pinned: Number(row.pinned) === 1, createdAt: Number(row.created_at) || 0, updatedAt: Number(row.updated_at) || 0,
  };
}
