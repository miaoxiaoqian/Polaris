import type { SubtaskNode, SubtaskStatus, TaskPlan } from "./types.js";

export type GraphLimits = {
  maxNodes: number;
  maxDepth: number;
  maxReplans: number;
  maxRetriesPerNode: number;
};

export const DEFAULT_GRAPH_LIMITS: GraphLimits = {
  maxNodes: 64,
  maxDepth: 6,
  maxReplans: 3,
  maxRetriesPerNode: 2,
};

export type GraphValidation = {
  ok: boolean;
  errors: string[];
  cycle: string[] | null;
  depth: number;
  order: string[];
};

export function topologicalOrder(subtasks: readonly SubtaskNode[]): { order: string[]; cycle: string[] | null } {
  const map = new Map(subtasks.map(node => [node.key, node]));
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const order: string[] = [];
  let cycle: string[] | null = null;

  const visit = (key: string): boolean => {
    const mark = state.get(key) ?? 0;
    if (mark === 2) return true;
    if (mark === 1) {
      const idx = stack.indexOf(key);
      cycle = [...stack.slice(idx), key];
      return false;
    }
    state.set(key, 1);
    stack.push(key);
    for (const dep of map.get(key)?.dependsOn ?? []) {
      if (!map.has(dep)) continue; // reported by validateTaskPlan
      if (!visit(dep)) return false;
    }
    stack.pop();
    state.set(key, 2);
    order.push(key);
    return true;
  };
  for (const node of subtasks) if (!visit(node.key)) break;
  return { order, cycle };
}

export function validateTaskPlan(plan: Pick<TaskPlan, "subtasks">, limits: Partial<GraphLimits> = {}): GraphValidation {
  const maxNodes = limits.maxNodes ?? DEFAULT_GRAPH_LIMITS.maxNodes;
  const maxDepth = limits.maxDepth ?? DEFAULT_GRAPH_LIMITS.maxDepth;
  const errors: string[] = [];
  const subtasks = plan.subtasks;
  if (subtasks.length === 0) errors.push("计划至少包含一个子任务。");
  if (subtasks.length > maxNodes) errors.push(`子任务数量 ${subtasks.length} 超过上限 ${maxNodes}，已拒绝无限拆分。`);
  const keys = new Set<string>();
  for (const node of subtasks) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,48}$/.test(node.key)) errors.push(`子任务 key 无效：${node.key}`);
    if (keys.has(node.key)) errors.push(`子任务 key 重复：${node.key}`);
    keys.add(node.key);
    if (!node.title.trim() || !node.prompt.trim()) errors.push(`子任务 ${node.key} 缺少标题或任务内容。`);
    if (node.dependsOn.includes(node.key)) errors.push(`子任务 ${node.key} 不能依赖自身。`);
    for (const dep of node.dependsOn) if (!subtasks.some(other => other.key === dep)) errors.push(`子任务 ${node.key} 依赖不存在的节点 ${dep}。`);
  }
  const { order, cycle } = topologicalOrder(subtasks);
  if (cycle) errors.push(`检测到循环依赖：${cycle.join(" → ")}`);
  let depth = 0;
  if (!cycle) {
    const depths = new Map<string, number>();
    for (const key of order) {
      const node = subtasks.find(n => n.key === key)!;
      depth = Math.max(depth, (depths.get(key) ?? 1));
      for (const child of subtasks) if (child.dependsOn.includes(key)) depths.set(child.key, Math.max(depths.get(child.key) ?? 0, (depths.get(key) ?? 1) + 1));
      depth = Math.max(depth, depths.get(key) ?? 1);
    }
    depth = depths.size ? Math.max(...depths.values()) : 1;
    if (depth > maxDepth) errors.push(`任务依赖深度 ${depth} 超过上限 ${maxDepth}。`);
  }
  return { ok: errors.length === 0, errors, cycle, depth, order };
}

export function topologicalLayers(subtasks: readonly SubtaskNode[]): string[][] {
  const { order, cycle } = topologicalOrder(subtasks);
  if (cycle) return [];
  const map = new Map(subtasks.map(n => [n.key, n]));
  const layerOf = new Map<string, number>();
  for (const key of order) {
    const node = map.get(key)!;
    layerOf.set(key, node.dependsOn.length ? Math.max(...node.dependsOn.map(dep => (layerOf.get(dep) ?? 0) + 1)) : 0);
  }
  const layers: string[][] = [];
  for (const key of order) {
    const idx = layerOf.get(key) ?? 0;
    (layers[idx] ??= []).push(key);
  }
  return layers;
}

export type SubtaskExecutionState = {
  status: SubtaskStatus;
  retries: number;
};

function isDoneForCondition(status: SubtaskStatus, on: "success" | "failure" | "always"): boolean {
  if (on === "always") return ["completed", "failed", "skipped", "cancelled"].includes(status);
  if (on === "failure") return ["failed", "blocked", "cancelled"].includes(status);
  return status === "completed";
}

export function evaluateReadySubtasks(plan: TaskPlan, states: Record<string, SubtaskExecutionState>, maxParallel = plan.maxParallel || 4): string[] {
  const map = new Map(plan.subtasks.map(n => [n.key, n]));
  const activeCount = Object.values(states).filter(s => ["queued", "running", "reviewing", "ready"].includes(s.status)).length;
  let slots = Math.max(0, Math.min(maxParallel, plan.maxParallel || maxParallel) - activeCount);
  if (slots === 0) return [];
  const ready: string[] = [];
  for (const key of topologicalOrder(plan.subtasks).order) {
    const node = map.get(key)!;
    const current = states[key]?.status ?? "pending";
    if (!["pending"].includes(current)) continue;
    const depStatuses = node.dependsOn.map(dep => states[dep]?.status ?? "pending");
    const on = node.condition?.on ?? "success";
    let satisfied: boolean;
    if (on === "always") satisfied = depStatuses.every(s => isDoneForCondition(s, "always"));
    else if (on === "failure") satisfied = depStatuses.some(s => isDoneForCondition(s, "failure")) && !depStatuses.includes("running") && !depStatuses.includes("queued");
    else satisfied = depStatuses.every(s => isDoneForCondition(s, "success"));
    if (satisfied) {
      ready.push(key);
      slots--;
      if (slots <= 0) break;
    }
  }
  return ready;
}

/** Marks nodes whose upstream failed and have no failure-tolerant fallback, or exceeded retry budget. */
export function propagateBlockedSubtasks(plan: TaskPlan, states: Record<string, SubtaskExecutionState>): string[] {
  const blocked: string[] = [];
  const next = { ...states };
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of plan.subtasks) {
      const status = next[node.key]?.status ?? "pending";
      if (status !== "pending") continue;
      const failedDeps = node.dependsOn.filter(dep => ["failed", "cancelled", "blocked"].includes(next[dep]?.status ?? "pending"));
      if (!failedDeps.length) continue;
      const on = node.condition?.on ?? "success";
      const stillRecoverable = failedDeps.some(dep => {
        const s = next[dep]!;
        return s.status === "failed" && s.retries < (plan.maxRetriesPerNode ?? DEFAULT_GRAPH_LIMITS.maxRetriesPerNode);
      });
      const hasFailureBranch = plan.subtasks.some(other => other.key !== node.key && other.dependsOn.includes(node.key) && other.condition?.on === "failure");
      if ((on === "success" && !stillRecoverable) || (on === "failure" && !stillRecoverable && !hasFailureBranch)) {
        next[node.key] = { status: "blocked", retries: next[node.key]?.retries ?? 0 };
        blocked.push(node.key);
        changed = true;
      }
    }
  }
  return blocked;
}

export function isPlanComplete(states: Record<string, SubtaskExecutionState>, plan: TaskPlan): { complete: boolean; succeeded: boolean } {
  const statuses = plan.subtasks.map(n => states[n.key]?.status ?? "pending");
  const unfinished = statuses.some(s => ["pending", "ready", "queued", "running", "reviewing", "awaiting_approval"].includes(s));
  if (unfinished) return { complete: false, succeeded: false };
  return { complete: true, succeeded: statuses.every(s => s === "completed" || s === "skipped") };
}

export function replanSubgraph(
  plan: TaskPlan,
  replaceKeys: readonly string[],
  replacements: readonly SubtaskNode[],
  limits: Partial<GraphLimits> = {},
): { ok: true; plan: TaskPlan } | { ok: false; error: string; plan: TaskPlan } {
  const maxReplans = limits.maxReplans ?? DEFAULT_GRAPH_LIMITS.maxReplans;
  const usedReplans = plan.replanCount ?? 0;
  if (usedReplans >= maxReplans) return { ok: false, error: `局部重规划次数已达上限 ${maxReplans}，停止自动重规划。`, plan };
  const targets = new Set(replaceKeys);
  // Completed subtasks are immutable anchors of verified work.
  for (const node of plan.subtasks) {
    if (targets.has(node.key) && node.acceptance?.includes("__verified_completed__")) {
      return { ok: false, error: `已完成子任务 ${node.key} 不可替换。`, plan };
    }
  }
  const replacementMap = new Map(replacements.map(n => [n.key, n]));
  const kept = plan.subtasks.filter(n => !targets.has(n.key)).map(n => ({ ...n }));
  const merged = [...kept, ...replacements.map(n => ({ ...n }))].map(node => {
    const mappedDeps = new Set<string>();
    for (const dep of node.dependsOn) {
      if (targets.has(dep)) {
        // Redirect dependency on replaced node to replacement roots (nodes with no replaced deps).
        const replacementRoots = replacements.filter(r => r.dependsOn.every(rd => !targets.has(rd)));
        for (const root of replacementRoots) mappedDeps.add(root.key);
        if (!replacementRoots.length && replacementMap.size === 1) mappedDeps.add(replacements[0]!.key);
      } else mappedDeps.add(dep);
    }
    return { ...node, dependsOn: [...mappedDeps] };
  });
  const nextPlan: TaskPlan = { ...plan, subtasks: merged, replanCount: usedReplans + 1 };
  const validation = validateTaskPlan(nextPlan, limits);
  if (!validation.ok) return { ok: false, error: validation.errors.join("；"), plan };
  return { ok: true, plan: nextPlan };
}

/** Deterministic rule-based decomposition used when no LLM planner output is supplied. */
export function heuristicDecompose(goal: string, roleHint?: string): { plan: TaskPlan; source: "rule_planner" } {
  const clean = goal.trim();
  const isCode = /代码|修复|实现|开发|重构|bug|函数|接口|测试|应用|网站|系统|模块/i.test(clean);
  const subtasks: SubtaskNode[] = [];
  if (!isCode) {
    subtasks.push({ key: "analyze", title: "需求分析与资料梳理", prompt: clean, role: "researcher", dependsOn: [], deliverables: ["需求与约束摘要"], acceptance: ["覆盖用户目标与约束"], risk: "LOW" });
    subtasks.push({ key: "deliver", title: "汇总形成交付成果", prompt: clean, role: "coordinator", dependsOn: ["analyze"], deliverables: ["结构化结果汇总"], acceptance: ["结果回应原始目标"], risk: "LOW" });
  } else {
    subtasks.push({ key: "design", title: "方案与边界分析", prompt: clean, role: roleHint && roleHint !== "developer" ? roleHint : "architect", dependsOn: [], deliverables: ["实现方案与影响面清单"], acceptance: ["明确修改边界与兼容策略"], risk: "LOW" });
    subtasks.push({ key: "implement", title: "核心实现与自测", prompt: clean, role: "developer", dependsOn: ["design"], deliverables: ["代码变更与自测说明"], acceptance: ["实现目标功能", "不破坏现有正常功能"], risk: "MEDIUM" });
    subtasks.push({ key: "verify", title: "独立测试与回归检查", prompt: clean, role: "tester", dependsOn: ["implement"], deliverables: ["测试结果与失败详情"], acceptance: ["相关测试真实运行"], risk: "MEDIUM" });
  }
  return { plan: { goal: clean, subtasks, maxParallel: 3, maxRetriesPerNode: 1, replanCount: 0 }, source: "rule_planner" };
}

export function mergeSubtaskResults(subtasks: readonly SubtaskNode[], results: Record<string, string | null | undefined>): { summary: string; succeededCount: number; failedCount: number } {
  const order = topologicalOrder(subtasks).order;
  const lines: string[] = [];
  let succeededCount = 0;
  let failedCount = 0;
  for (const key of order) {
    const node = subtasks.find(n => n.key === key)!;
    const output = (results[key] ?? "").trim();
    if (output) { succeededCount++; lines.push(`### ${node.title}（${key}）\n${output.slice(0, 8000)}`); }
    else { failedCount++; lines.push(`### ${node.title}（${key}）\n未收到有效交付内容。`); }
  }
  return { summary: lines.join("\n\n"), succeededCount, failedCount };
}
