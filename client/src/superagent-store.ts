import { routeLegacyPrompt, filterCandidates, buildTaskRequirement } from "../../src/superagent/router.js";
import type { AgentCapabilityProfile, SuperAgentTask } from "../../src/superagent/types.js";
import { useSyncExternalStore } from "react";
import type { Conversation } from "../../src/client-protocol/index.js";
import type { Bot, HubConnection } from "./connection.js";
import type { ConversationActivity } from "./storage.js";

export type SuperAgentMode = "observe" | "auto" | "off";
export type SuperAgentRisk = "low" | "medium" | "high" | "critical";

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
  submission?: { hostId: string; botId: string; hub: string; owner: string; autoStart: boolean };
  projectId?: string;
  decompose?: boolean;
  independentReview?: boolean;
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
    tickets: [...next.tickets.filter(t => t.state === "observing"), ...next.tickets.filter(t => t.state !== "observing").slice(0, MAX_TICKETS)],
    audit: next.audit.slice(0, MAX_AUDIT),
  };
  const raw = JSON.stringify(trimmed);
  if (typeof localStorage !== "undefined") {
    try { localStorage.setItem(STORAGE_KEY, raw); }
    catch { throw new Error("本地存储不可用，无法保存工单。请检查空间和浏览器权限。"); }
  }
  cachedRaw = raw;
  cachedSnapshot = trimmed;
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
  options: Pick<SuperAgentTicket, "decompose" | "independentReview" | "projectId"> = {},
): SuperAgentTicket {
  const now = Date.now();
  const ticket: SuperAgentTicket = {
    ...options,
    id: `sa_${crypto.randomUUID()}`,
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

export function writableHost(host: SuperAgentHostSource) {
  return host.connection.state.status === "online" && !host.connection.isReadOnly &&
    host.connection.state.user?.role === "owner";
}

export function analyzeSuperAgentTask(
  prompt: string,
  profiles: AgentCapabilityProfile[],
  target?: { hostId: string; botId: string },
): SuperAgentRouterDecision | undefined {
  const { eligible } = filterCandidates(profiles, buildTaskRequirement(prompt));
  let manual = target;
  const explicit = /^@([^\s，,。:：]+)/u.exec(prompt.trim())?.[1]?.toLowerCase();
  if (!manual && explicit) {
    const matches = eligible.filter(p => explicit === "跨机复核"
      ? /book/i.test(p.hostName) && /neon/i.test(p.name)
      : p.name.toLowerCase().includes(explicit) || p.botId.toLowerCase() === explicit);
    if (matches.length !== 1) return undefined;
    manual = matches[0];
  }
  if (manual && !eligible.some(p => p.hostId === manual.hostId && p.botId === manual.botId)) return undefined;
  const result = routeLegacyPrompt(prompt, eligible, manual);
  if (!result) return undefined;
  const { targetHostId, targetHostName, targetBotId, targetBotName, reason, reviewRecommended, routeKind } = result;
  return { targetHostId, targetHostName, targetBotId, targetBotName, reason, reviewRecommended, routeKind,
    risk: result.riskLevel === "CRITICAL" ? "critical" : result.risk };
}

// Persist the exact host and request ID before I/O. An ambiguous response must
// never cause the client to fall back to a second, direct conversation.
export async function submitTicket(
  ticket: SuperAgentTicket, hosts: readonly SuperAgentHostSource[], autoStart: boolean,
  override?: { hostId: string; botId: string },
) {
  const submit = async () => {
    const saved = readSnapshot().tickets.find(t => t.id === ticket.id);
    if (!saved || saved.state !== "observing") throw Error("工单已处理，请刷新主机任务");
    const hostId = saved.submission?.hostId ?? override?.hostId ?? saved.decision.targetHostId;
    if (saved.projectId && hostId !== saved.decision.targetHostId) throw Error("请先在项目所在的主机处理此工单");
    const botId = saved.submission?.botId ?? override?.botId ?? saved.decision.targetBotId;
    const host = hosts.find(h => h.id === hostId);
    if (!host || !writableHost(host)) throw Error("目标主机离线、只读或当前账号没有管理权限");
    const bot = host.bots.find(b => b.id === botId);
    if (!saved.submission && (!bot?.online || bot.deletedAt)) throw Error("目标智能体不可用，请重新选择");
    const hub = host.connection.identity.hubPublicKey;
    if (!hub) throw Error("请先验证主机身份");
    const owner = host.connection.state.user!.id;
    const submission = saved.submission ?? { hostId, botId, hub, owner, autoStart };
    if (hub !== submission.hub || owner !== submission.owner) throw Error("主机或账号已变更，请在原主机核对任务");
    updateSuperAgentTicket(saved.id, { submission });
    const { task, dispatch } = await host.connection.superAgentRequest<{
      task: SuperAgentTask; dispatch?: { reason?: string };
    }>("tasks", {
      requestId: saved.id, targetBotId: botId, prompt: saved.prompt,
      projectId: saved.projectId, autoStart: submission.autoStart, independentReview: saved.independentReview, decompose: saved.decompose,
    });
    if (!task?.id || task.requestId !== saved.id || task.ownerId !== owner) throw Error("主机回执未匹配，请核对任务");
    updateSuperAgentTicket(saved.id, {
      state: "dispatched", hostId, botId, botName: bot?.name, conversationId: task.conversationId ?? undefined,
    }, { kind: submission.autoStart ? "auto_dispatch" : "observe", ticketId: saved.id,
      summary: `主机已登记「${saved.title}」· ${host.name} · ${task.state}` });
    return { hostId, task, reason: dispatch?.reason };
  };
  return globalThis.navigator?.locks
    ? navigator.locks.request("polaris.submit." + ticket.id, submit) : submit();
}
