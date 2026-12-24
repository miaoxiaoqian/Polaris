import { useSyncExternalStore } from "react";
import type { Conversation } from "../../src/client-protocol/index.js";
import type { Bot, HubConnection } from "./connection.js";
import type { ConversationActivity } from "./storage.js";

export type SuperAgentMode = "observe" | "auto" | "off";
export type SuperAgentRisk = "low" | "medium" | "high";

export type SuperAgentHostSource = {
  id: string;
  name: string;
  connection: HubConnection;
  conversations: Conversation[];
  bots: Bot[];
  activity: Record<string, ConversationActivity>;
  open: (conversationId: string) => void;
};

export type SuperAgentRouterDecision = {
  targetHostId: string;
  targetHostName: string;
  targetBotId: string;
  targetBotName: string;
  routeKind: "router" | "direct";
  reviewRecommended: boolean;
  risk: SuperAgentRisk;
  reason: string;
};

export type SuperAgentTicket = {
  id: string;
  title: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  modeAtCreate: SuperAgentMode;
  decision: SuperAgentRouterDecision;
  state: "observing" | "dispatched" | "dismissed";
  hostId?: string;
  conversationId?: string;
  botId?: string;
  botName?: string;
  error?: string;
};

export type SuperAgentAuditEntry = {
  id: string;
  at: number;
  kind: "mode" | "observe" | "approve" | "auto_dispatch" | "dismiss" | "followup" | "error";
  summary: string;
  ticketId?: string;
  targetLabel?: string;
};

export type SuperAgentSnapshot = {
  mode: SuperAgentMode;
  tickets: SuperAgentTicket[];
  audit: SuperAgentAuditEntry[];
};

const STORAGE_KEY = "polaris.superagent.v1";
const MAX_TICKETS = 120;
const MAX_AUDIT = 200;

const DEFAULT_SNAPSHOT: SuperAgentSnapshot = Object.freeze({
  mode: "observe",
  tickets: [],
  audit: [],
});

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedSnapshot: SuperAgentSnapshot = DEFAULT_SNAPSHOT;

function isValidMode(value: unknown): value is SuperAgentMode {
  return value === "observe" || value === "auto" || value === "off";
}

function readSnapshot(): SuperAgentSnapshot {
  if (typeof localStorage === "undefined") return cachedSnapshot;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return cachedSnapshot;
  }
  if (raw === cachedRaw) return cachedSnapshot;
  cachedRaw = raw;
  if (!raw) {
    cachedSnapshot = DEFAULT_SNAPSHOT;
    return cachedSnapshot;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SuperAgentSnapshot>;
    cachedSnapshot = {
      mode: isValidMode(parsed.mode) ? parsed.mode : "observe",
      tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
      audit: Array.isArray(parsed.audit) ? parsed.audit : [],
    };
  } catch {
    cachedSnapshot = DEFAULT_SNAPSHOT;
  }
  return cachedSnapshot;
}

function writeSnapshot(next: SuperAgentSnapshot): void {
  const trimmed: SuperAgentSnapshot = {
    mode: next.mode,
    tickets: next.tickets.slice(0, MAX_TICKETS),
    audit: next.audit.slice(0, MAX_AUDIT),
  };
  const raw = JSON.stringify(trimmed);
  cachedRaw = raw;
  cachedSnapshot = trimmed;
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    /* ignore storage quota / privacy errors */
  }
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      cachedRaw = undefined;
      listener();
    }
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useSuperAgentState(): SuperAgentSnapshot {
  return useSyncExternalStore(subscribe, readSnapshot, () => DEFAULT_SNAPSHOT);
}

function shortPromptTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0]?.trim() ?? "新任务";
  return firstLine.length > 44 ? `${firstLine.slice(0, 44)}…` : firstLine;
}

function makeAudit(
  entry: Omit<SuperAgentAuditEntry, "id" | "at">,
): SuperAgentAuditEntry {
  return {
    id: `sa_log_${crypto.randomUUID().slice(0, 8)}`,
    at: Date.now(),
    ...entry,
  };
}

const MODE_LABELS: Record<SuperAgentMode, string> = {
  observe: "观察模式",
  auto: "自动托管",
  off: "已暂停",
};

export function setSuperAgentMode(mode: SuperAgentMode): void {
  const current = readSnapshot();
  if (current.mode === mode) return;
  writeSnapshot({
    ...current,
    mode,
    audit: [makeAudit({ kind: "mode", summary: `切换运行模式为「${MODE_LABELS[mode]}」` }), ...current.audit],
  });
}

export function appendSuperAgentAudit(entry: Omit<SuperAgentAuditEntry, "id" | "at">): void {
  const current = readSnapshot();
  writeSnapshot({
    ...current,
    audit: [makeAudit(entry), ...current.audit],
  });
}

export function clearSuperAgentAudit(): void {
  const current = readSnapshot();
  writeSnapshot({ ...current, audit: [] });
}

export function createSuperAgentTicket(
  prompt: string,
  decision: SuperAgentRouterDecision,
  state: SuperAgentTicket["state"],
  modeAtCreate: SuperAgentMode,
): SuperAgentTicket {
  const now = Date.now();
  const ticket: SuperAgentTicket = {
    id: `sa_${crypto.randomUUID().slice(0, 8)}`,
    title: shortPromptTitle(prompt),
    prompt: prompt.trim(),
    createdAt: now,
    updatedAt: now,
    modeAtCreate,
    decision,
    state,
  };
  const current = readSnapshot();
  const targetLabel = `${decision.targetBotName} · ${decision.targetHostName}`;
  const auditEntry = state === "observing"
    ? makeAudit({
        kind: "observe",
        ticketId: ticket.id,
        targetLabel,
        summary: `已收录观察工单「${ticket.title}」，等待批准派发至 ${targetLabel}`,
      })
    : undefined;
  writeSnapshot({
    ...current,
    tickets: [ticket, ...current.tickets],
    audit: auditEntry ? [auditEntry, ...current.audit] : current.audit,
  });
  return ticket;
}

export function updateSuperAgentTicket(
  id: string,
  patch: Partial<SuperAgentTicket>,
  auditEntry?: Omit<SuperAgentAuditEntry, "id" | "at">,
): void {
  const current = readSnapshot();
  const tickets = current.tickets.map(ticket =>
    ticket.id === id ? { ...ticket, ...patch, updatedAt: Date.now() } : ticket,
  );
  writeSnapshot({
    ...current,
    tickets,
    audit: auditEntry ? [makeAudit(auditEntry), ...current.audit] : current.audit,
  });
}

export function dismissSuperAgentTicket(ticket: SuperAgentTicket): void {
  updateSuperAgentTicket(
    ticket.id,
    { state: "dismissed" },
    {
      kind: "dismiss",
      ticketId: ticket.id,
      summary: `已驳回/关闭观察工单「${ticket.title}」`,
    },
  );
}

export function removeSuperAgentTicket(id: string): void {
  const current = readSnapshot();
  writeSnapshot({
    ...current,
    tickets: current.tickets.filter(ticket => ticket.id !== id),
  });
}

type FlatBot = {
  host: SuperAgentHostSource;
  bot: Bot;
  online: boolean;
  isMini: boolean;
  isBook: boolean;
};

function flattenBots(hosts: readonly SuperAgentHostSource[]): FlatBot[] {
  const result: FlatBot[] = [];
  for (const host of hosts) {
    const hostOnline = host.connection.state.status === "online";
    const isMini = /mini/i.test(host.name);
    const isBook = /macbook|pro|book/i.test(host.name);
    for (const bot of host.bots) {
      if (bot.deletedAt) continue;
      result.push({
        host,
        bot,
        online: hostOnline && !!bot.online,
        isMini,
        isBook,
      });
    }
  }
  return result;
}

function findBot(
  candidates: readonly FlatBot[],
  predicate: (entry: FlatBot) => boolean,
): FlatBot | undefined {
  return candidates.find(entry => entry.online && predicate(entry))
    ?? candidates.find(predicate);
}

const HIGH_RISK_RE = /删除|清空|rm\s+-rf|drop\s+table|force\s+push|生产|重启|覆盖|deploy|发布|迁移数据库|权限/i;
const MEDIUM_RISK_RE = /修改|重构|提交|commit|同步|安装|配置|脚本|修复|补丁|refactor/i;
const REVIEW_RE = /并复核|并跨机复核|代码审查|代码审计|refactor|架构|迁移/i;

export function analyzeSuperAgentTask(
  rawPrompt: string,
  hosts: readonly SuperAgentHostSource[],
): SuperAgentRouterDecision | undefined {
  const candidates = flattenBots(hosts);
  if (!candidates.length) return undefined;

  const prompt = rawPrompt.trim();
  const sample = prompt.slice(0, 1600);
  const risk: SuperAgentRisk = HIGH_RISK_RE.test(sample)
    ? "high"
    : MEDIUM_RISK_RE.test(sample)
      ? "medium"
      : "low";
  const reviewRecommended = REVIEW_RE.test(sample);

  const choose = (entry: FlatBot, reason: string, routeKind: "router" | "direct" = "direct"): SuperAgentRouterDecision => ({
    targetHostId: entry.host.id,
    targetHostName: entry.host.name,
    targetBotId: entry.bot.id,
    targetBotName: entry.bot.name,
    routeKind,
    reviewRecommended,
    risk,
    reason,
  });

  // 1. Explicit @mention override
  const tag = /^@(hermes|workbuddy|codex|astra|neon|跨机复核|自动调度|♾️?)/iu.exec(prompt);
  if (tag) {
    const key = tag[1]!.toLowerCase();
    if (key === "codex") {
      const target = findBot(candidates, e => /codex\s*cli/i.test(e.bot.name)) ?? findBot(candidates, e => /codex/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @${tag[1]}，直接派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key === "astra") {
      const target = findBot(candidates, e => /astra/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @${tag[1]}，直接派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key === "跨机复核") {
      const target = findBot(candidates, e => e.isBook && /neon/i.test(e.bot.name)) ?? findBot(candidates, e => /neon/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @跨机复核，推荐派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key === "neon") {
      const target = findBot(candidates, e => e.isMini && /neon/i.test(e.bot.name)) ?? findBot(candidates, e => /neon/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @${tag[1]}，直接派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key === "hermes") {
      const target = findBot(candidates, e => /hermes/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @${tag[1]}，直接派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key === "workbuddy") {
      const target = findBot(candidates, e => /workbuddy/i.test(e.bot.name));
      if (target) return choose(target, `显式指定 @${tag[1]}，直接派发至 ${target.host.name} 的 ${target.bot.name}`);
    } else if (key.includes("自动调度")) {
      const target = findBot(candidates, e => /自动调度/.test(e.bot.name));
      if (target) return choose(target, "显式交由自动调度中枢路由执行", "router");
    } else if (key.startsWith("♾")) {
      const target = findBot(candidates, e => e.bot.name.includes("♾"));
      if (target) return choose(target, `显式指定 @♾️，派发至 ${target.host.name}`);
    }
  }

  // 2. Intent-based dual-Mac routing mirroring tarobird-router/route.mjs
  const wantsCrossReview = /跨机|跨设备|macbook/i.test(sample);
  const isReview = /(复核|审查|代码审计|审阅代码|code review|\breview\b)/i.test(sample)
    && !/(?:无需|不要|不用|不需要|别|跳过)(?:再|进行|做|额外)?(?:跨机|代码)?(?:复核|审查|审阅|review)/i.test(sample);
  const isArch = /调度设计|调度策略|会话映射|架构|重构|跨模块|迁移数据库|复杂开发|全栈|从零|(?:开发|搭建|写一个|写个|做一个|设计一个).{0,22}(?:应用|程序|系统|客户端|项目|网站|软件|app)|安全设计|系统设计/i.test(sample);
  const isOffice = /工作簿|表格|电子表|文档排版|合同|演示稿|幻灯片|报告排版|会议纪要|邮件|日程|报表|周报|月报|Excel|Word\b|PowerPoint|PPTX?|DOCX|XLSX|PDF/i.test(sample)
    && !/插件|解析器|代码实现|脚本|Python|JavaScript|Swift/i.test(sample);
  const isCode = /代码|编程|爬虫|小程序|命令行|按钮|页面|补丁|单测|函数|脚本|开发|实现|编译|修复|报错|调试|接口|运行测试|仓库|\b(?:bug|git|css|html|python|rust|typescript|nodejs|swift|npm|fix|refactor|implement|debug|javascript|sql|golang|java|kotlin|docker|react|vue|xcode)\b/i.test(sample);
  const isResearch = /检索|行业新闻|上网|搜索|查找|查一下|调研|研究|最新|资料来源|对比|规划|计划|research|browse|look up/i.test(sample);

  if (isReview && !isCode && !isArch) {
    const target = wantsCrossReview
      ? findBot(candidates, e => e.isBook && /neon/i.test(e.bot.name)) ?? findBot(candidates, e => /neon/i.test(e.bot.name))
      : findBot(candidates, e => e.isMini && /neon/i.test(e.bot.name)) ?? findBot(candidates, e => /neon/i.test(e.bot.name));
    if (target) {
      return choose(target, wantsCrossReview ? `命中跨机复核规则，推荐派发至 ${target.host.name} 的 ${target.bot.name}` : `命中代码审查规则，推荐派发至 ${target.host.name} 的 ${target.bot.name}`);
    }
  }
  if (isArch) {
    const target = findBot(candidates, e => /astra/i.test(e.bot.name));
    if (target) return choose(target, `命中架构/复杂开发规则，推荐由 ${target.host.name} 的 ${target.bot.name} 统筹`);
  }
  if (isOffice) {
    const target = findBot(candidates, e => /workbuddy/i.test(e.bot.name));
    if (target) return choose(target, `命中办公文档/表格规则，推荐派发至 ${target.host.name} 的 ${target.bot.name}`);
  }
  if (isCode) {
    const target = findBot(candidates, e => e.isMini && /codex\s*cli/i.test(e.bot.name))
      ?? findBot(candidates, e => /codex/i.test(e.bot.name));
    if (target) return choose(target, `命中编程/调试规则，推荐派发至 ${target.host.name} 的 ${target.bot.name} 执行`);
  }
  if (isResearch) {
    const target = findBot(candidates, e => /hermes/i.test(e.bot.name));
    if (target) return choose(target, `命中检索/调研规则，推荐派发至 ${target.host.name} 的 ${target.bot.name}`);
  }

  const router = findBot(candidates, e => /自动调度/.test(e.bot.name));
  if (router) return choose(router, "未命中特定专长关键词，默认交由自动调度中枢分拣", "router");
  const astra = findBot(candidates, e => /astra/i.test(e.bot.name));
  if (astra) return choose(astra, `默认路由至 ${astra.host.name} 的 ${astra.bot.name}`);
  const firstOnline = candidates.find(e => e.online) ?? candidates[0]!;
  return choose(firstOnline, `默认路由至在线节点 ${firstOnline.host.name} 的 ${firstOnline.bot.name}`);
}

export async function dispatchSuperAgentTicket(
  ticket: SuperAgentTicket,
  hosts: readonly SuperAgentHostSource[],
  override?: { hostId: string; botId: string },
  auditKind: "approve" | "auto_dispatch" = "approve",
): Promise<{ host: SuperAgentHostSource; conversation: Conversation; botId: string; botName: string }> {
  const targetHostId = override?.hostId ?? ticket.decision.targetHostId;
  const targetBotId = override?.botId ?? ticket.decision.targetBotId;
  const host = hosts.find(h => h.id === targetHostId);
  if (!host) throw new Error("目标主机当前不可用或已离线。");
  if (host.connection.state.status !== "online") throw new Error(`主机「${host.name}」当前离线，请恢复连接后再派发。`);
  if (host.connection.isReadOnly) throw new Error(`主机「${host.name}」当前为只读连接，无法创建执行会话。`);
  const bot = host.bots.find(b => b.id === targetBotId) ?? host.connection.state.bots.find(b => b.id === targetBotId);
  if (!bot) throw new Error("未在目标主机上找到对应的 Agent。");

  const shortTitle = shortPromptTitle(ticket.prompt);
  try {
    const conversation = await host.connection.createConversation({
      v: 1,
      type: "conversation.create",
      conversationType: "direct",
      botIds: [targetBotId],
      title: `SuperAgent · ${shortTitle}`.slice(0, 256),
      clientActionId: `sa_${crypto.randomUUID()}`,
    });
    await host.connection.send({
      v: 1,
      type: "message.send",
      clientMsgId: `client_${crypto.randomUUID()}`,
      conversationId: conversation.id,
      text: ticket.prompt,
      attachments: [],
      mentions: [targetBotId],
    });
    updateSuperAgentTicket(
      ticket.id,
      {
        state: "dispatched",
        hostId: host.id,
        conversationId: conversation.id,
        botId: bot.id,
        botName: bot.name,
        error: undefined,
      },
      {
        kind: auditKind,
        ticketId: ticket.id,
        targetLabel: `${bot.name} · ${host.name}`,
        summary: auditKind === "auto_dispatch"
          ? `自动托管已派发「${ticket.title}」→ ${bot.name} · ${host.name}`
          : `已批准并派发「${ticket.title}」→ ${bot.name} · ${host.name}`,
      },
    );
    return { host, conversation, botId: bot.id, botName: bot.name };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "派发失败，请检查目标主机状态。";
    updateSuperAgentTicket(
      ticket.id,
      { error: message },
      {
        kind: "error",
        ticketId: ticket.id,
        targetLabel: `${bot.name} · ${host.name}`,
        summary: `派发「${ticket.title}」失败：${message}`,
      },
    );
    throw cause;
  }
}
