import {
  TERMINAL_TASK_STATES,
  type PauseScope,
  type TaskEventActor,
  type TaskState,
  type TaskTransitionRecord,
} from "./types.js";

export const STATE_TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  draft: ["pending", "awaiting_approval", "queued", "planning", "cancelled"],
  pending: ["analyzing", "planning", "awaiting_approval", "queued", "cancelled", "paused", "needs_attention"],
  analyzing: ["planning", "pending", "awaiting_approval", "failed", "cancelled", "needs_attention"],
  planning: ["awaiting_approval", "queued", "pending", "running", "failed", "cancelled", "needs_attention"],
  awaiting_approval: ["queued", "cancelled", "pending", "paused"],
  queued: ["planning", "dispatching", "paused", "cancelled", "awaiting_approval", "needs_attention", "failed", "retrying", "pending"],
  dispatching: ["accepted", "queued", "retrying", "failed", "cancelled", "needs_attention"],
  accepted: ["running", "waiting_input", "failed", "cancelled", "needs_attention", "paused"],
  running: ["waiting_input", "reviewing", "completed", "paused", "failed", "cancelled", "needs_attention", "retrying"],
  waiting_input: ["running", "queued", "failed", "cancelled", "needs_attention"],
  reviewing: ["completed", "retrying", "failed", "cancelled", "needs_attention", "running"],
  retrying: ["queued", "dispatching", "failed", "cancelled", "needs_attention", "awaiting_approval"],
  completed: ["pending"],
  failed: ["retrying", "pending", "cancelled"],
  cancelled: ["pending", "draft"],
  paused: ["queued", "accepted", "running", "pending", "cancelled"],
  needs_attention: ["queued", "retrying", "pending", "running", "cancelled", "awaiting_approval"],
};

export class TransitionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "TransitionError";
  }
}

export type TransitionContext = {
  reason: string;
  actor: TaskEventActor;
  at?: number;
  evidence?: Record<string, unknown>;
  risk?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  requiresApproval?: boolean;
  pauseScope?: PauseScope;
  canPauseExecution?: boolean;
};

export function canTransition(from: TaskState, to: TaskState): boolean {
  if (from === to) return false;
  return STATE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isTerminalState(state: TaskState): boolean {
  return TERMINAL_TASK_STATES.includes(state);
}

// States with special approval/pause/terminal invariants must never be used merely as a shortcut hop
// when moving toward an unrelated target state (e.g. pending -> paused -> accepted is never acceptable).
const SPECIAL_INTERMEDIATE_STATES = new Set<TaskState>(["paused", "awaiting_approval", "cancelled", "completed", "failed", "needs_attention"]);

/** Shortest legal path (BFS) between states, excluding the starting state; empty if already equal, null if unreachable. */
export function findTransitionPath(from: TaskState, to: TaskState): TaskState[] | null {
  if (from === to) return [];
  const queue: Array<{ state: TaskState; path: TaskState[] }> = [{ state: from, path: [] }];
  const seen = new Set<TaskState>([from]);
  while (queue.length) {
    const item = queue.shift()!;
    for (const next of STATE_TRANSITIONS[item.state] ?? []) {
      if (seen.has(next)) continue;
      if (next !== to && SPECIAL_INTERMEDIATE_STATES.has(next)) continue;
      const path = [...item.path, next];
      if (next === to) return path;
      seen.add(next);
      queue.push({ state: next, path });
    }
  }
  return null;
}

export function validateTransition(from: TaskState, to: TaskState, ctx: TransitionContext): void {
  if (!canTransition(from, to)) {
    throw new TransitionError("illegal_transition", `不允许的任务状态转换：${from} → ${to}`);
  }
  if (!ctx.reason || !ctx.reason.trim()) {
    throw new TransitionError("missing_reason", "每次状态变化必须记录原因。");
  }
  if (!ctx.actor || !ctx.actor.id) {
    throw new TransitionError("missing_actor", "每次状态变化必须记录执行者。");
  }
  if (to === "completed") {
    const evidence = ctx.evidence ?? {};
    if (evidence.verifiedResult !== true || !["delivery_receipt", "reviewer_pass", "merge_verified", "user_accepted_receipt"].includes(String(evidence.source))) {
      throw new TransitionError("unverified_completion", "任务完成必须由真实执行回执、复核通过或结果合并验证支撑，不能以消息发送成功代替。");
    }
  }
  if (from === "awaiting_approval" && to === "queued" && (ctx.requiresApproval || ctx.risk === "HIGH" || ctx.risk === "CRITICAL")) {
    if (ctx.evidence?.approvalVerified !== true) {
      throw new TransitionError("approval_required", "高风险或策略要求审批的任务未经有效审批不得进入派发队列。");
    }
  }
  if (to === "paused") {
    if (ctx.pauseScope === "execution") {
      if (!["accepted", "running", "waiting_input"].includes(from)) {
        throw new TransitionError("invalid_pause_scope", "只有已受理或正在执行的任务才能申请暂停执行。");
      }
      if (ctx.canPauseExecution !== true) {
        throw new TransitionError("engine_pause_unsupported", "当前执行引擎不支持暂停正在运行的任务，仅支持暂停后续派发。");
      }
    } else if (ctx.pauseScope !== "dispatch") {
      throw new TransitionError("missing_pause_scope", "暂停必须明确区分暂停派发（dispatch）与暂停执行（execution）。");
    }
  }
  if (from === "paused" && (to === "accepted" || to === "running")) {
    if (ctx.pauseScope !== "execution" && ctx.evidence?.originalPauseScope !== "execution") {
      throw new TransitionError("invalid_resume", "暂停派发的任务恢复时应先回到队列，而不是直接视为执行中。");
    }
  }
}

export function buildTransitionEvent(
  id: number,
  taskId: string,
  from: TaskState | null,
  to: TaskState,
  ctx: TransitionContext,
): Omit<TaskTransitionRecord, "id"> {
  return {
    taskId,
    fromState: from,
    toState: to,
    reason: ctx.reason.trim(),
    actor: ctx.actor,
    evidence: ctx.evidence ?? {},
    at: ctx.at ?? Date.now(),
  };
}

export type PauseDecision = {
  ok: boolean;
  toState?: TaskState;
  pauseScope?: PauseScope;
  limitation?: string;
  message: string;
};

export function evaluatePauseRequest(state: TaskState, requestedScope: PauseScope | "auto", canPauseExecution: boolean): PauseDecision {
  if (requestedScope === "execution" || (requestedScope === "auto" && ["accepted", "running", "waiting_input"].includes(state))) {
    if (canPauseExecution) {
      return { ok: true, toState: "paused", pauseScope: "execution", message: "已请求暂停当前正在执行的任务。" };
    }
    return {
      ok: false,
      limitation: "engine_pause_unsupported",
      message: "当前执行引擎不支持暂停正在运行的回合。任务继续执行；你可以取消任务，或暂停后续派发。",
    };
  }
  if (["pending", "analyzing", "planning", "awaiting_approval", "queued", "retrying"].includes(state)) {
    return { ok: true, toState: "paused", pauseScope: "dispatch", message: "已暂停派发：该任务在恢复前不会被发送。" };
  }
  if (state === "paused") return { ok: false, message: "任务已经处于暂停状态。" };
  return { ok: false, message: `当前状态（${state}）不支持暂停派发；如需中止请使用取消。` };
}
