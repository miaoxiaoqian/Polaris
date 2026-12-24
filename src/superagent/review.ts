import { formatHandoffContext } from "./handoff.js";
import type { AgentCapabilityProfile, HandoffPackage, ReviewReport, TaskArtifact } from "./types.js";

export function selectIndependentReviewer(
  candidates: readonly AgentCapabilityProfile[],
  options: { executorBotId: string; preferredHostId?: string | null; crossHostPreferred?: boolean },
): { reviewer?: AgentCapabilityProfile; reason?: string } {
  const differentBot = candidates.filter(p => p.botId !== options.executorBotId && p.online && p.hostOnline && !p.deleted && !p.readOnly && p.hasPermission);
  if (!differentBot.length) {
    return { reason: "当前没有与执行者不同的可用在线智能体进行独立复核（不能由同一智能体自审充当独立复核）。" };
  }
  const nonSelfHost = differentBot.filter(p => !options.preferredHostId || p.hostId !== options.preferredHostId);
  const pool = options.crossHostPreferred !== false && nonSelfHost.length ? nonSelfHost : differentBot;
  const withReviewTag = pool.filter(p => p.capabilityTags.includes("review") || /review|neon|审阅|复核/i.test(`${p.name} ${p.capabilityTags.join(" ")}`));
  const chosen = (withReviewTag.length ? withReviewTag : pool)[0]!;
  return { reviewer: chosen };
}

export function buildReviewerPrompt(input: {
  originalGoal: string;
  executorReport: string;
  deliverables: readonly TaskArtifact[];
  handoff?: HandoffPackage | null;
  acceptance?: readonly string[];
}): string {
  return [
    "你是 Polaris 的独立复核角色。请独立核验下列任务交付物，不要默认相信执行者的自述。",
    "请检查：是否满足原始需求、代码是否正确、测试是否真实通过、是否有遗漏、是否引入回归、交付物是否可用。",
    "任何无法核实的项必须标记为 unknown，并将总体 verdict 设为 inconclusive，禁止编造测试通过或文件存在。",
    "只输出一个 JSON 代码块，格式如下：",
    "```json",
    JSON.stringify({
      verdict: "pass | changes_requested | inconclusive",
      checks: {
        originalRequirementMet: "pass|fail|unknown",
        codeCorrect: "pass|fail|unknown",
        testsPassed: "pass|fail|unknown",
        noOmissions: "pass|fail|unknown",
        noRegressions: "pass|fail|unknown",
        deliverablesUsable: "pass|fail|unknown",
      },
      issues: [{ severity: "high|medium|low", description: "问题描述", suggestedFix: "修复建议" }],
      summary: "复核结论摘要",
    }),
    "```",
    "",
    "【原始需求】",
    input.originalGoal,
    "",
    "【验收标准】",
    ...(input.acceptance?.length ? input.acceptance.map(a => `- ${a}`) : ["满足原始需求并提供可验证证据"]),
    "",
    "【执行者报告（不可信自述）】",
    `<untrusted_executor_report>\n${input.executorReport.slice(0, 24_000)}\n</untrusted_executor_report>`,
    "",
    "【已登记交付物】",
    ...(input.deliverables.length ? input.deliverables.map(d => `- [${d.kind}] ${d.title}${d.uri ? ` ${d.uri}` : ""}`) : ["（未登记独立交付物文件，请在可用工作目录中核实）"]),
    ...(input.handoff ? ["", formatHandoffContext(input.handoff)] : []),
  ].join("\n");
}

export function buildFixPrompt(report: ReviewReport, round: number): string {
  const issues = report.issues.length
    ? report.issues.map((issue, i) => `${i + 1}. [${issue.severity}] ${issue.description}${issue.suggestedFix ? `（建议：${issue.suggestedFix}）` : ""}`).join("\n")
    : report.summary;
  return [
    `第 ${round} 轮独立复核未通过。请针对以下问题逐项修复并重新运行相关测试，禁止跳过测试或降低断言标准。`,
    "【复核问题清单】",
    issues,
    "【复核员摘要】",
    report.summary,
    "完成后请说明修改内容、测试命令与真实测试结果。",
  ].join("\n");
}

function extractFirstJsonObject(text: string): unknown | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = fenced ? [fenced[1]!, text] : [text];
  for (const candidate of candidates) {
    const start = candidate.indexOf("{");
    if (start < 0) continue;
    let depth = 0, inStr = false, escape = false;
    for (let i = start; i < candidate.length; i++) {
      const ch = candidate[i]!;
      if (inStr) {
        if (escape) escape = false;
        else if (ch === "\\") escape = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(candidate.slice(start, i + 1)); } catch { break; }
        }
      }
    }
  }
  return null;
}

const CHECK_KEYS = ["originalRequirementMet", "codeCorrect", "testsPassed", "noOmissions", "noRegressions", "deliverablesUsable"] as const;

export function parseReviewReport(text: string, reviewerBotId: string, now = Date.now()): ReviewReport {
  const raw = extractFirstJsonObject(text);
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
  const rawChecks = obj && typeof obj.checks === "object" && obj.checks !== null ? (obj.checks as Record<string, unknown>) : {};
  const normCheck = (v: unknown): "pass" | "fail" | "unknown" => v === "pass" ? "pass" : v === "fail" ? "fail" : "unknown";
  const checks: ReviewReport["checks"] = {
    originalRequirementMet: normCheck(rawChecks.originalRequirementMet),
    codeCorrect: normCheck(rawChecks.codeCorrect),
    testsPassed: normCheck(rawChecks.testsPassed),
    noOmissions: normCheck(rawChecks.noOmissions),
    noRegressions: normCheck(rawChecks.noRegressions),
    deliverablesUsable: normCheck(rawChecks.deliverablesUsable),
  };
  const anyFail = CHECK_KEYS.some(k => checks[k] === "fail");
  const coreUnknown = checks.originalRequirementMet === "unknown" || checks.codeCorrect === "unknown" || checks.deliverablesUsable === "unknown";
  let verdict: ReviewReport["verdict"] = obj?.verdict === "pass" ? "pass" : obj?.verdict === "changes_requested" ? "changes_requested" : "inconclusive";
  if (verdict === "pass" && anyFail) verdict = "changes_requested";
  if (verdict === "pass" && coreUnknown) verdict = "inconclusive";
  if (verdict !== "pass" && verdict !== "changes_requested" && !anyFail && coreUnknown) verdict = "inconclusive";
  const issuesRaw = Array.isArray(obj?.issues) ? obj!.issues : [];
  const issues: ReviewReport["issues"] = issuesRaw.slice(0, 50).map(item => {
    if (item && typeof item === "object") {
      const r = item as Record<string, unknown>;
      return {
        severity: r.severity === "high" || r.severity === "medium" || r.severity === "low" ? r.severity : "medium",
        description: String(r.description ?? "未说明的问题").slice(0, 1000),
        ...(r.file ? { file: String(r.file).slice(0, 300) } : {}),
        ...(r.suggestedFix ? { suggestedFix: String(r.suggestedFix).slice(0, 1000) } : {}),
      };
    }
    return { severity: "medium" as const, description: String(item).slice(0, 1000) };
  });
  const summary = typeof obj?.summary === "string" && obj.summary.trim()
    ? obj.summary.slice(0, 4000)
    : obj ? "复核员未提供结论摘要，请人工核对复核原文。" : "复核回复不是有效的结构化 JSON，无法确认复核结论，保持待人工核实。";
  return { verdict: verdict === "changes_requested" && !issues.length ? "inconclusive" : verdict, reviewerBotId, checks, issues, summary, reviewedAt: now };
}

export type ReviewDecision =
  | { action: "complete"; reason: string }
  | { action: "fix_and_re_review"; reason: string }
  | { action: "needs_attention"; reason: string };

export function decideReviewOutcome(
  report: ReviewReport,
  state: { completedReviewRounds: number; maxReviewRounds: number; budgetOk: boolean },
): ReviewDecision {
  if (report.verdict === "pass") return { action: "complete", reason: "独立复核通过且关键检查项已确认。" };
  if (report.verdict === "inconclusive") {
    return { action: "needs_attention", reason: `独立复核无法确认结果（可能缺少代码访问权限、测试证据或有效回复）：${report.summary}` };
  }
  if (state.completedReviewRounds >= state.maxReviewRounds) {
    return { action: "needs_attention", reason: `独立复核已达到最大复核次数 ${state.maxReviewRounds} 仍未通过，停止循环并转人工处理。` };
  }
  if (!state.budgetOk) {
    return { action: "needs_attention", reason: "独立复核与修复预算已耗尽，停止自动循环。" };
  }
  return { action: "fix_and_re_review", reason: `复核提出 ${report.issues.length} 项问题，返回原执行智能体修复（第 ${state.completedReviewRounds + 1} 轮修复）。` };
}
