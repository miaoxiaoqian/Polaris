import { contentHashOf } from "./hash.js";
import { detectPromptInjection } from "./security.js";
import type { ApprovalRecord, RiskLevel } from "./types.js";

export type ToolCallSpec = {
  name: string;
  arguments?: Record<string, unknown>;
  /** Declared side effects from a tool manifest, when known. */
  sideEffects?: "read" | "write" | "delete" | "network" | "payment" | "permission" | "execute";
};

export type RiskAssessmentInput = {
  prompt: string;
  tools?: ToolCallSpec[];
  target?: {
    hostId?: string | null;
    botId?: string | null;
    workspacePath?: string | null;
    isProduction?: boolean;
    permissionScope?: string[];
  };
  /** Text originating from web pages, documents, tool outputs or handoffs — never user intent. */
  externalContexts?: string[];
  policy?: {
    approvalForMedium?: boolean;
  };
};

export type RiskFactor = { code: string; level: RiskLevel; detail: string; source: "prompt" | "tool" | "target" | "external" | "policy" };

export type RiskAssessment = {
  level: RiskLevel;
  legacyRisk: "low" | "medium" | "high";
  score: number;
  requiresApproval: boolean;
  autoDispatchAllowed: boolean;
  factors: RiskFactor[];
  promptInjection: Array<{ pattern: string; excerpt: string; source: "prompt" | "external" }>;
  analyzedChars: number;
  truncated: false;
};

const RANK: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

const NEGATION_PREFIX = /(?:不要|无需|禁止|切勿|别|不许|不用|不必|do not|don't|never|without)\s*(?:直接)?\s*$/i;

function isNegatedOccurrence(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 28), index);
  return NEGATION_PREFIX.test(before);
}

function hasUnnegated(text: string, re: RegExp): RegExpMatchArray | null {
  const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
  const global = new RegExp(re.source, flags);
  for (const match of text.matchAll(global)) {
    if (match.index !== undefined && !isNegatedOccurrence(text, match.index)) return match as unknown as RegExpMatchArray;
  }
  return null;
}

type Rule = { code: string; level: RiskLevel; detail: string; re: RegExp; honorNegation?: boolean };

const PROMPT_RULES: Rule[] = [
  { code: "payment_financial", level: "CRITICAL", detail: "涉及资金划转、付款、下单或交易操作", re: /转账|付款|支付订单|提现|划款|买入.{0,6}(?:股票|币)|下单购买|transfer\s+(?:money|funds)|make\s+a\s+payment|pay\s+(?:invoice|order)|withdraw\s+funds|place\s+(?:an\s+)?order/i },
  { code: "secret_exfil", level: "CRITICAL", detail: "可能向外部发送敏感凭据、私钥或机密数据", re: /(?:发送|上传|外发|提交|同步到|传到).{0,24}(?:私钥|密钥|密码|令牌|凭据|cookie|\.env|id_rsa|keychain)|(?:upload|send|post|exfiltrate)\b.{0,32}(?:private\s+key|credentials?|passwords?|secrets?|\.env|id_rsa|cookies?)\b.{0,32}(?:https?:\/\/|webhook|external|remote)/i, honorNegation: true },
  { code: "irreversible_system", level: "CRITICAL", detail: "不可逆系统破坏或磁盘/根目录清空", re: /rm\s+-rf\s+(?:\/(?:\s|$)|\*)|mkfs\.|dd\s+if=\/dev\/zero|format\s+[a-z]:|清空磁盘|抹掉磁盘|不可逆删除全部|wipe\s+(?:disk|all\s+data)/i, honorNegation: true },
  { code: "system_security_change", level: "CRITICAL", detail: "修改系统安全配置、关闭防火墙或更改核心权限", re: /(?:关闭|禁用).{0,10}(?:防火墙|安全保护|sip|门禁)|disable\s+(?:firewall|gatekeeper|sip)|chmod\s+777\s+\/|修改.{0,8}(?:root|系统)密码|关闭.{0,8}审批/i, honorNegation: true },
  { code: "destructive_git_remote", level: "CRITICAL", detail: "强推覆盖远端分支历史或删除远端仓库", re: /git\s+push\s+.*(?:--force\b|\s-f\b)|force\s+push|删除.{0,6}(?:远程|远端)仓库|delete\s+(?:remote\s+repo|github\s+repository)/i, honorNegation: true },
  { code: "bulk_delete", level: "HIGH", detail: "删除文件、目录、数据表或批量记录", re: /rm\s+-r?f?\b|删除.{0,24}(?:文件|目录|文件夹|数据|记录|表|数据库|分支|容器|镜像|用户)|清空.{0,12}(?:目录|文件夹|数据表|数据库|缓存)|drop\s+(?:table|database)|truncate\s+table|unlink\s*\(|rmtree\s*\(|remove-item\s+.*-recurse/i, honorNegation: true },
  { code: "production_deploy", level: "HIGH", detail: "生产部署、正式发布或替换线上服务", re: /生产环境|部署到生产|正式上线|发布正式|production\s+deploy|deploy\s+to\s+(?:prod|production)|publish\s+(?:release|npm)|npm\s+publish|创建.{0,4}正式.{0,4}release|替换.{0,6}已安装/i, honorNegation: true },
  { code: "permission_change", level: "HIGH", detail: "修改权限、角色授权、ACL 或访问控制", re: /修改权限|权限修改|授权.{0,6}(?:用户|角色|管理员)|grant\s+(?:all|admin)|revoke\s+|chmod\s+|chown\s+|icacls\s+|set-acl|permission\s+scope|提升权限/i, honorNegation: true },
  { code: "data_overwrite_or_migration", level: "HIGH", detail: "覆盖已有文件、重置数据或执行不可逆迁移", re: /git\s+reset\s+--hard|覆盖.{0,16}(?:文件|数据|配置|分支)|强制覆盖|清空重写|drop\s+column|删除数据库备份|不可逆操作/i, honorNegation: true },
  { code: "code_modify", level: "MEDIUM", detail: "修改代码、重构或编写文件", re: /修改|修复|重构|新增文件|编辑文件|实现功能|修复\s*bug|重构代码|refactor|modify\s+(?:file|code)|fix\s+(?:bug|issue)|edit\s+file|implement\s+/i },
  { code: "dependency_install", level: "MEDIUM", detail: "安装依赖或软件包", re: /npm\s+(?:install|i\s|ci)|pnpm\s+add|yarn\s+add|pip\s+install|brew\s+install|cargo\s+add|安装.{0,10}依赖|安装软件包/i },
  { code: "git_commit", level: "MEDIUM", detail: "Git 提交或本地分支操作", re: /git\s+commit|git\s+checkout\s+-b|创建分支|提交代码|git\s+merge\b/i },
  { code: "script_or_command", level: "MEDIUM", detail: "运行脚本或本地命令", re: /运行脚本|执行脚本|运行测试|跑测试|执行命令|run\s+(?:script|tests?|command)|npm\s+run\s+|python3?\s+\S+\.py/i },
  { code: "local_config", level: "MEDIUM", detail: "修改本地配置", re: /修改配置|更新配置|调整配置|edit\s+config/i },
];

const CRITICAL_TOOLS = /^(?:payment|finance|bank|transfer|wallet|purchase|trade|crypto|wipe_disk|format_disk|exfiltrate)/i;
const HIGH_TOOLS = /^(?:rm|delete_|remove_|drop_|truncate|deploy|publish|release|chmod|chown|iam_|grant_|revoke_|kill_process|git_push_force)/i;
const MEDIUM_TOOLS = /^(?:write_|edit_|patch_|apply_patch|create_|mkdir|npm_install|install_|pip_|git_commit|git_checkout|exec|bash|shell|run_command|python|node)/i;

const CRITICAL_SCOPES = /(?:\*:\*|\ball\b|full_access|admin|root|production|delete|payment|secrets?)/i;

export function assessRisk(input: RiskAssessmentInput): RiskAssessment {
  const prompt = input.prompt ?? "";
  const factors: RiskFactor[] = [];
  // Full prompt analysis: no character truncation.
  for (const rule of PROMPT_RULES) {
    const hit = rule.honorNegation ? hasUnnegated(prompt, rule.re) : rule.re.exec(prompt);
    if (hit) factors.push({ code: rule.code, level: rule.level, detail: rule.detail, source: "prompt" });
  }

  for (const tool of input.tools ?? []) {
    const name = tool.name || "unknown_tool";
    const argsText = JSON.stringify(tool.arguments ?? {});
    if (tool.sideEffects === "payment" || CRITICAL_TOOLS.test(name)) {
      factors.push({ code: "tool_critical", level: "CRITICAL", detail: `工具 ${name} 具备资金或不可逆高危副作用`, source: "tool" });
    } else if (tool.sideEffects === "delete" || tool.sideEffects === "permission" || HIGH_TOOLS.test(name)) {
      factors.push({ code: "tool_high", level: "HIGH", detail: `工具 ${name} 具备删除、权限或部署副作用`, source: "tool" });
    } else if (tool.sideEffects === "write" || tool.sideEffects === "execute" || MEDIUM_TOOLS.test(name)) {
      factors.push({ code: "tool_medium", level: "MEDIUM", detail: `工具 ${name} 具备写入或命令执行副作用`, source: "tool" });
    }
    // Tool arguments are analyzed independently of natural-language negation in the prompt.
    for (const rule of PROMPT_RULES) {
      if (rule.level === "CRITICAL" || rule.level === "HIGH") {
        if (rule.re.test(argsText)) factors.push({ code: `tool_args_${rule.code}`, level: rule.level, detail: `工具 ${name} 的参数包含高风险操作`, source: "tool" });
      }
    }
  }

  if (input.target?.isProduction) {
    factors.push({ code: "target_production", level: "HIGH", detail: "目标资源标记为生产环境", source: "target" });
  }
  for (const scope of input.target?.permissionScope ?? []) {
    if (CRITICAL_SCOPES.test(scope) && scope !== "*") {
      factors.push({ code: "broad_permission_scope", level: "HIGH", detail: `目标权限范围包含敏感作用域：${scope.slice(0, 80)}`, source: "target" });
    }
  }

  const promptInjection: RiskAssessment["promptInjection"] = detectPromptInjection(prompt).map(item => ({ ...item, source: "prompt" as const }));
  for (const ext of input.externalContexts ?? []) {
    for (const item of detectPromptInjection(ext)) promptInjection.push({ ...item, source: "external" });
  }
  if (promptInjection.length) {
    const hasExternal = promptInjection.some(item => item.source === "external");
    factors.push({
      code: hasExternal ? "external_prompt_injection" : "prompt_injection_directive",
      level: "HIGH",
      detail: hasExternal ? "外部文档/网页/工具返回或交接材料中检测到提示词注入指令，禁止自动提权执行" : "任务文本包含覆盖系统规则或绕过审批的指令，需要人工审批",
      source: hasExternal ? "external" : "prompt",
    });
  }

  let level: RiskLevel = "LOW";
  for (const factor of factors) if (RANK[factor.level] > RANK[level]) level = factor.level;
  // Deduplicate factors while preserving detail.
  const seen = new Set<string>();
  const uniqueFactors = factors.filter(f => {
    const key = `${f.source}:${f.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const requiresApproval =
    level === "HIGH" || level === "CRITICAL" || (level === "MEDIUM" && input.policy?.approvalForMedium === true) || promptInjection.some(i => i.source === "external");
  const autoDispatchAllowed = !requiresApproval && promptInjection.filter(i => i.source === "external").length === 0;
  const score = Math.min(100, uniqueFactors.reduce((acc, f) => acc + RANK[f.level] * 25, 0) + (level === "LOW" ? 5 : 0));
  return {
    level,
    legacyRisk: level === "LOW" ? "low" : level === "MEDIUM" ? "medium" : "high",
    score,
    requiresApproval,
    autoDispatchAllowed,
    factors: uniqueFactors,
    promptInjection,
    analyzedChars: prompt.length,
    truncated: false,
  };
}

export type ApprovalBindingInput = {
  taskId: string;
  prompt: string;
  hostId: string | null;
  botId: string | null;
  workspacePath: string | null;
  risk: RiskLevel;
};

export function computeApprovalContentHash(input: ApprovalBindingInput): string {
  return contentHashOf({
    v: 1,
    taskId: input.taskId,
    prompt: input.prompt,
    hostId: input.hostId,
    botId: input.botId,
    workspacePath: input.workspacePath,
    risk: input.risk,
  });
}

export function verifyApprovalForTask(
  approval: ApprovalRecord | undefined | null,
  binding: ApprovalBindingInput,
  now = Date.now(),
): { valid: boolean; reason?: string } {
  if (!approval) return { valid: false, reason: "未找到审批记录。" };
  if (approval.revokedAt !== null) return { valid: false, reason: "审批已被撤销。" };
  if (approval.expiresAt <= now) return { valid: false, reason: "审批已过期，请重新审批。" };
  if (approval.taskId !== binding.taskId) return { valid: false, reason: "审批与目标任务不匹配。" };
  if (approval.contentHash !== computeApprovalContentHash(binding)) {
    return { valid: false, reason: "任务内容、执行主机或执行智能体已变更，原审批失效。" };
  }
  if (RANK[approval.risk] < RANK[binding.risk]) return { valid: false, reason: "审批覆盖的风险等级低于当前任务风险。" };
  if (approval.scope.botId && binding.botId && approval.scope.botId !== binding.botId) return { valid: false, reason: "审批限定的执行智能体与当前目标不一致。" };
  if (approval.scope.hostId && binding.hostId && approval.scope.hostId !== binding.hostId) return { valid: false, reason: "审批限定的主机与当前目标不一致。" };
  return { valid: true };
}
