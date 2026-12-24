import type { RoleDefinition, RoleId } from "./types.js";

export const BUILTIN_ROLES: readonly RoleDefinition[] = [
  { id: "planner", name: "Planner", label: "规划师", description: "需求分析、目标拆解与执行计划", requiredCapabilities: ["planning"], preferredCapabilities: ["reasoning", "coordination"], preferredTools: [], systemInstruction: "分析目标、约束与风险，输出有向无环任务计划与验收标准。", independentReview: false, builtin: true, enabled: true },
  { id: "architect", name: "Architect", label: "架构师", description: "架构设计与跨模块方案评审", requiredCapabilities: ["architecture"], preferredCapabilities: ["coding", "reasoning"], preferredTools: [], systemInstruction: "设计模块边界、数据模型与兼容迁移方案，明确权衡与风险。", independentReview: true, builtin: true, enabled: true },
  { id: "developer", name: "Developer", label: "开发工程师", description: "代码实现、修复与重构", requiredCapabilities: ["coding"], preferredCapabilities: ["testing", "git"], preferredTools: ["read_file", "edit_file", "shell"], systemInstruction: "在指定工作目录实现需求并补充测试，不执行未授权的高危操作。", independentReview: true, builtin: true, enabled: true },
  { id: "researcher", name: "Researcher", label: "研究员", description: "信息检索、事实核对与调研", requiredCapabilities: ["research"], preferredCapabilities: ["analysis", "web"], preferredTools: ["search"], systemInstruction: "检索并交叉核对来源，给出可引用证据，不臆造数据。", independentReview: false, builtin: true, enabled: true },
  { id: "designer", name: "Designer", label: "设计师", description: "产品、交互与界面视觉设计", requiredCapabilities: ["design"], preferredCapabilities: ["ui", "prototyping"], preferredTools: [], systemInstruction: "产出清晰、可实现的交互流程与视觉规范，保持平台一致性。", independentReview: true, builtin: true, enabled: true },
  { id: "tester", name: "Tester", label: "测试工程师", description: "自动化测试、回归验证与缺陷复现", requiredCapabilities: ["testing"], preferredCapabilities: ["coding", "shell"], preferredTools: ["shell"], systemInstruction: "编写并运行真实测试，报告通过/失败数字与失败栈，不降低断言标准。", independentReview: true, builtin: true, enabled: true },
  { id: "reviewer", name: "Reviewer", label: "独立复核员", description: "独立检查需求符合度、代码、测试与回归", requiredCapabilities: ["review"], preferredCapabilities: ["coding", "testing"], preferredTools: ["read_file", "shell"], systemInstruction: "独立核验交付物；任何关键检查项无法确认时输出 inconclusive，绝不默认通过。", independentReview: false, builtin: true, enabled: true },
  { id: "coordinator", name: "Coordinator", label: "协调员", description: "多智能体协调与成果汇总", requiredCapabilities: ["coordination"], preferredCapabilities: ["planning", "summary"], preferredTools: [], systemInstruction: "汇总各子任务真实交付物、未决问题与证据链接，形成完整交付报告。", independentReview: false, builtin: true, enabled: true },
];

export function mergeRoles(custom: readonly RoleDefinition[]): RoleDefinition[] {
  const map = new Map<string, RoleDefinition>(BUILTIN_ROLES.map(role => [role.id, { ...role }]));
  for (const role of custom) map.set(role.id, { ...role });
  return [...map.values()];
}

export function getRoleDefinition(id: RoleId, custom: readonly RoleDefinition[] = []): RoleDefinition {
  return mergeRoles(custom).find(role => role.id === id) ?? BUILTIN_ROLES[2]!;
}

export function validateRoleDefinition(role: Partial<RoleDefinition>): string | null {
  if (!role.id || !/^[a-z][a-z0-9_-]{1,40}$/.test(role.id)) return "角色 ID 必须为 2-41 位小写字母、数字、连字符或下划线，且以字母开头。";
  if (!role.name || role.name.trim().length > 64) return "角色名称不能为空且不超过 64 字符。";
  for (const key of ["requiredCapabilities", "preferredCapabilities", "preferredTools"] as const) {
    const list = role[key];
    if (list !== undefined && (!Array.isArray(list) || list.length > 32 || list.some(item => typeof item !== "string" || item.length > 64))) {
      return `${key} 格式无效。`;
    }
  }
  if ((role.systemInstruction ?? "").length > 4000) return "角色指令不能超过 4000 字符。";
  return null;
}
