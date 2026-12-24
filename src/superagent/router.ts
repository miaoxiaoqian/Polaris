import { assessRisk } from "./risk.js";
import { getRoleDefinition } from "./roles.js";
import { DEFAULT_ROUTER_WEIGHTS, type AgentCapabilityProfile, type FilterRejectionCode, type RiskLevel, type RoleDefinition, type RoleId, type RoutingOutcome, type RouterWeights, type ScoredCandidate, type TaskRequirement } from "./types.js";

export function normalizeWeights(weights?: Partial<RouterWeights>): RouterWeights {
  const merged: RouterWeights = { ...DEFAULT_ROUTER_WEIGHTS, ...(weights ?? {}) };
  const out = { ...DEFAULT_ROUTER_WEIGHTS };
  for (const key of Object.keys(out) as Array<keyof RouterWeights>) {
    const v = merged[key];
    out[key] = Number.isFinite(v) && v >= 0 ? Math.min(1, v) : DEFAULT_ROUTER_WEIGHTS[key];
  }
  return out;
}

export function buildTaskRequirement(prompt: string, roleId: RoleId = "developer", customRoles: readonly RoleDefinition[] = [], override?: Partial<TaskRequirement>): TaskRequirement {
  const role = getRoleDefinition(roleId, customRoles);
  const p = prompt;
  const capabilities = new Set(role.preferredCapabilities);
  const tools = new Set<string>();
  const isCode = /代码|按钮|函数|编译|修复|报错|调试|测试|接口|仓库|页面|组件|\b(?:bug|fix|git|typescript|javascript|python|rust|react|sql|api)\b/i.test(p);
  const isResearch = /检索|调研|搜索|查找|资料|最新|行业|对比|research|look up|search/i.test(p);
  const isReview = /复核|审查|代码审计|审阅|\b(?:review|audit)\b/i.test(p);
  const isOffice = /文档|表格|幻灯片|周报|PPT|Excel|Word|PDF|排版/i.test(p) && !isCode;
  if (isCode) capabilities.add("coding");
  if (isResearch) capabilities.add("research");
  if (isReview) { capabilities.add("review"); if (!roleId || roleId === "developer") capabilities.add("review"); }
  if (isOffice) capabilities.add("office");
  if (isReview && roleId === "developer") tools.add("read_file");

  return {
    prompt,
    requiredCapabilities: Array.from(new Set([...role.requiredCapabilities.filter(c => c !== "review" || isReview || roleId === "reviewer"), ...(isCode && roleId === "developer" ? ["coding"] : []), ...(isResearch && roleId === "researcher" ? ["research"] : []), ...(isOffice ? ["office"] : [])])),
    preferredCapabilities: [...capabilities],
    requiredTools: [...tools],
    role: roleId,
    ...override,
  };
}

const suggestion: Record<FilterRejectionCode, string> = {
  offline: "请等目标 Agent 与主机重新上线",
  deleted: "目标 Agent 已删除，请选择其他执行者",
  no_permission: "请检查当前账号对目标 Agent 的执行权限",
  read_only: "目标只读，请检查主机和 Agent 的权限",
  workspace_unavailable: "工作目录不可用，请检查目标 Agent 的目录是否存在且与任务匹配",
  missing_tools: "目标缺少任务所需工具，请核对执行环境",
  tools_unknown: "无法确认目标是否具备任务所需工具，请检查能力配置",
  concurrency_full: "目标 Agent 正忙，请等待空闲名额",
};

export function explainRejections(reasons: readonly FilterRejectionCode[]) {
  return reasons.map(reason => suggestion[reason]).join("。") + "。";
}

export function filterCandidates(
  profiles: readonly AgentCapabilityProfile[],
  req: TaskRequirement,
): { eligible: AgentCapabilityProfile[]; rejected: RoutingOutcome["rejected"] } {
  const eligible: AgentCapabilityProfile[] = [];
  const rejected: RoutingOutcome["rejected"] = [];
  for (const profile of profiles) {
    const reasons: FilterRejectionCode[] = [];
    if (profile.deleted) reasons.push("deleted");
    if (!profile.online || !profile.hostOnline) reasons.push("offline");
    if (profile.readOnly) reasons.push("read_only");
    if (!profile.hasPermission) reasons.push("no_permission");
    if (profile.workspaceAccessible === false) reasons.push("workspace_unavailable");
    if (req.workspacePath && profile.workspacePath && req.workspacePath !== profile.workspacePath && !profile.capabilityTags.includes("cross_worktree")) {
      // Different explicit workspace is only rejected when task is bound to this exact path.
      if (req.workspacePath.trim().length > 0) reasons.push("workspace_unavailable");
    }
    if (profile.tools !== null) {
      const owned = new Set(profile.tools.map(t => t.toLowerCase()));
      if (req.requiredTools.some(tool => !owned.has(tool.toLowerCase()))) reasons.push("missing_tools");
    } else if (req.requiredTools.length > 0) {
      reasons.push("tools_unknown");
    }
    if (profile.currentLoad !== null && profile.maxConcurrency !== null && profile.maxConcurrency > 0 && profile.currentLoad >= profile.maxConcurrency) {
      reasons.push("concurrency_full");
    }
    if (reasons.length) rejected.push({ botId: profile.botId, hostId: profile.hostId, botName: profile.name, reasons: [...new Set(reasons)] });
    else eligible.push(profile);
  }
  return { eligible, rejected };
}

function scoreCandidate(profile: AgentCapabilityProfile, req: TaskRequirement, weights: RouterWeights): ScoredCandidate {
  const components: Partial<Record<keyof RouterWeights, number>> = {};
  const missingMetrics: string[] = [];
  const reasons: string[] = [];

  const tags = new Set(profile.capabilityTags.map(c => c.toLowerCase()));
  const engineHint = `${profile.engine} ${profile.model} ${profile.name}`.toLowerCase();
  const hasCap = (cap: string) => tags.has(cap.toLowerCase()) || engineHint.includes(cap.toLowerCase());
  const reqCaps = req.requiredCapabilities;
  const prefCaps = req.preferredCapabilities;
  let capScore: number;
  if (tags.size === 0 && profile.engine === "" && reqCaps.length > 0) {
    // Capability tags unknown for this candidate: neutral-prior score with low confidence penalty via missing metric.
    capScore = 0.4;
    missingMetrics.push("capabilityTags");
    reasons.push("能力标签未完整登记，能力分仅按部分已知引擎信息保守估计");
  } else {
    const reqRatio = reqCaps.length ? reqCaps.filter(hasCap).length / reqCaps.length : 1;
    const prefRatio = prefCaps.length ? prefCaps.filter(hasCap).length / prefCaps.length : 1;
    capScore = Math.max(0, Math.min(1, reqRatio * 0.65 + prefRatio * 0.35));
    reasons.push(`能力匹配 ${Math.round(capScore * 100)}%（匹配标签 ${[...tags].filter(t => reqCaps.includes(t) || prefCaps.includes(t)).slice(0, 4).join("、") || "通用"}）`);
  }
  components.capability = capScore;

  if (profile.currentLoad !== null && profile.maxConcurrency !== null && profile.maxConcurrency > 0) {
    components.load = Math.max(0, Math.min(1, 1 - profile.currentLoad / profile.maxConcurrency));
    reasons.push(`当前负载 ${profile.currentLoad}/${profile.maxConcurrency}`);
  } else missingMetrics.push("load");

  if (profile.successRate !== null && profile.successSampleCount > 0) {
    components.successRate = Math.max(0, Math.min(1, profile.successRate));
    reasons.push(`历史成功率 ${Math.round(profile.successRate * 100)}%（${profile.successSampleCount} 次样本）`);
  } else missingMetrics.push("successRate");

  if (profile.avgResponseMs !== null && profile.avgResponseMs >= 0) {
    components.latency = Math.max(0, Math.min(1, 1 / (1 + profile.avgResponseMs / 15_000)));
    reasons.push(`平均响应 ${(profile.avgResponseMs / 1000).toFixed(1)}s`);
  } else missingMetrics.push("latency");

  const explicitContinuity = req.contextContinuity?.[profile.botId] ?? profile.contextContinuity;
  if (typeof explicitContinuity === "number" && Number.isFinite(explicitContinuity)) {
    components.context = Math.max(0, Math.min(1, explicitContinuity));
  } else missingMetrics.push("context");

  if (profile.costScore !== null && Number.isFinite(profile.costScore)) {
    components.cost = Math.max(0, Math.min(1, 1 - profile.costScore));
    reasons.push("成本指标已知");
  } else missingMetrics.push("cost");

  if (profile.hostOnline) reasons.push(`所属主机在线（${profile.hostName}）`);
  const totalConfigured = (Object.values(weights) as number[]).reduce((a, b) => a + b, 0);
  let weightedSum = 0;
  let availableWeight = 0;
  for (const key of Object.keys(weights) as Array<keyof RouterWeights>) {
    const value = components[key];
    if (typeof value === "number") {
      weightedSum += weights[key] * value;
      availableWeight += weights[key];
    }
  }
  const score = availableWeight > 0 ? weightedSum / availableWeight : null;
  const confidence = totalConfigured > 0 ? availableWeight / totalConfigured : 0;
  return {
    botId: profile.botId,
    botName: profile.name,
    hostId: profile.hostId,
    hostName: profile.hostName,
    score: score === null ? null : Math.round(score * 10000) / 10000,
    confidence: Math.round(confidence * 1000) / 1000,
    components,
    missingMetrics,
    reasons,
  };
}

export function routeTask(
  profiles: readonly AgentCapabilityProfile[],
  req: TaskRequirement,
  options?: { weights?: Partial<RouterWeights>; manualOverride?: { hostId: string; botId: string }; limitAlternatives?: number },
): RoutingOutcome {
  const weights = normalizeWeights(options?.weights);
  const manual = options?.manualOverride ?? req.manualTarget;
  let pool = profiles;
  if (manual) {
    pool = profiles.filter(p => p.botId === manual.botId && p.hostId === manual.hostId);
  }
  const { eligible, rejected } = filterCandidates(pool, req);
  const eligibleSet = new Set(eligible);
  const candidates = (manual ? pool : eligible).map(profile => {
    const scored = scoreCandidate(profile, req, weights);
    return { profile, scored };
  });
  // For manual override, score the manual candidate even if filtered, and report its filter reasons honestly.
  const sorted = candidates
    .filter(({ profile }) => manual ? true : eligibleSet.has(profile))
    .sort((a, b) => (b.scored.score ?? -1) - (a.scored.score ?? -1) || b.scored.confidence - a.scored.confidence || a.scored.botId.localeCompare(b.scored.botId));
  const limit = Math.max(1, Math.min(10, options?.limitAlternatives ?? 3));
  const ranked: ScoredCandidate[] = sorted.map(s => s.scored);
  if (manual && ranked[0]) {
    const manualRejected = rejected.filter(r => r.botId === manual.botId && r.hostId === manual.hostId);
    if (manualRejected.length) {
      ranked[0] = { ...ranked[0], reasons: [`手动指定目标存在限制：${manualRejected.flatMap(r => r.reasons).join("、")}`, ...ranked[0].reasons] };
    }
  }
  return {
    eligible: ranked,
    best: ranked[0],
    alternatives: ranked.slice(1, limit),
    rejected: manual ? rejected : rejected,
    weights,
  };
}

export type LegacySuperAgentDecision = {
  targetHostId: string;
  targetHostName: string;
  targetBotId: string;
  targetBotName: string;
  routeKind: "router" | "direct";
  reviewRecommended: boolean;
  risk: "low" | "medium" | "high";
  riskLevel: RiskLevel;
  requiresApproval: boolean;
  reason: string;
  alternatives: Array<{ hostId: string; hostName: string; botId: string; botName: string; score: number | null }>;
  confidence?: number;
};

export function routeLegacyPrompt(
  prompt: string,
  profiles: readonly AgentCapabilityProfile[],
  override?: { hostId: string; botId: string },
): LegacySuperAgentDecision | undefined {
  const trimmed = prompt.trim();
  if (!trimmed) return undefined;
  const explicit = /^@([A-Za-z0-9_\-\u4e00-\u9fa5♾️]+)/u.exec(trimmed);
  let manual = override;
  if (!manual && explicit) {
    const key = explicit[1]!.replace(/️/g, "").toLowerCase();
    const map: Record<string, string> = { hermes: "hermes", workbuddy: "workbuddy", codex: "codex", astra: "astra", neon: "neon" };
    const match = map[key] ? profiles.find(p => p.name.toLowerCase().includes(map[key]!) || p.botId.toLowerCase().includes(map[key]!)) : profiles.find(p => p.name.toLowerCase().includes(key));
    if (match) manual = { hostId: match.hostId, botId: match.botId };
  }
  const roleId: RoleId = /复核|审查|审阅|code review|\breview\b/i.test(trimmed) ? "reviewer"
    : /架构|系统设计|跨模块/i.test(trimmed) ? "architect"
    : /调研|检索|搜索|research/i.test(trimmed) ? "researcher"
    : "developer";
  const req = buildTaskRequirement(trimmed, roleId, [], {
    ...(manual ? { manualTarget: manual } : {}),
    preferredHostId: manual?.hostId ?? null,
  });
  const outcome = routeTask(profiles, req, { manualOverride: manual });
  if (!outcome.best) {
    // No executable candidate after filtering: if profiles exist, never pretend an offline agent is healthy;
    // report the best known profile with an explicit offline reason so UI can ask user to bring host online.
    const fallback = manual
      ? profiles.find(p => p.botId === manual!.botId && p.hostId === manual!.hostId)
      : profiles.find(p => !p.deleted);
    if (!fallback) return undefined;
    const risk = assessRisk({ prompt });
    return {
      targetHostId: fallback.hostId, targetHostName: fallback.hostName, targetBotId: fallback.botId, targetBotName: fallback.name,
      routeKind: "direct", reviewRecommended: roleId === "reviewer", risk: risk.legacyRisk, riskLevel: risk.level, requiresApproval: risk.requiresApproval,
      reason: `当前没有可立即执行的在线候选（已排除离线、只读、无权限、并发已满目标），保留推荐 ${fallback.name} · ${fallback.hostName}，需恢复在线后再派发`,
      alternatives: [],
    };
  }
  const best = outcome.best;
  const risk = assessRisk({ prompt });
  return {
    targetHostId: best.hostId, targetHostName: best.hostName, targetBotId: best.botId, targetBotName: best.botName,
    routeKind: "direct", reviewRecommended: roleId === "reviewer" || /复杂|重构|架构|跨机/i.test(trimmed),
    risk: risk.legacyRisk, riskLevel: risk.level, requiresApproval: risk.requiresApproval,
    reason: `${manual ? "按指定目标评估" : "能力注册与动态评分推荐"}：${best.reasons.slice(0, 2).join("；")}${best.missingMetrics.length ? `（未知指标：${best.missingMetrics.length} 项，已动态归一化）` : ""}`,
    alternatives: outcome.alternatives.map(alt => ({ hostId: alt.hostId, hostName: alt.hostName, botId: alt.botId, botName: alt.botName, score: alt.score })),
    confidence: best.confidence,
  };
}
