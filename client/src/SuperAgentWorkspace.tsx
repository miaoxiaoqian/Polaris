import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  LoaderCircle,
  Orbit,
  PauseCircle,
  ScrollText,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import { agentSignal } from "./agent-state.js";
import { Avatar } from "./Avatar.js";
import { BotReferences } from "./BotReferences.js";
import { MessageContent } from "./Content.js";
import { conversationActivityPreview } from "./conversation-preview.js";
import { conversationSortAt, formatMessageTime, formatRowTime } from "./conversation-inbox.js";
import { useConversationMessages } from "./conversation-messages.js";
import { deletedConversationKey, useDeletedConversations } from "./deleted-conversations.js";
import { useLocale } from "./i18n.js";
import { useLocalDay } from "./local-day.js";
import { RuntimeHostActiveContext } from "./RuntimeHost.js";
import {
  analyzeSuperAgentTask,
  appendSuperAgentAudit,
  clearSuperAgentAudit,
  createSuperAgentTicket,
  dismissSuperAgentTicket,
  dispatchSuperAgentTicket,
  removeSuperAgentTicket,
  setSuperAgentMode,
  useSuperAgentState,
  type SuperAgentHostSource,
  type SuperAgentMode,
  type SuperAgentRisk,
  type SuperAgentTicket,
} from "./superagent-store.js";
import "./superagent-workspace.css";

type QueueTab = "attention" | "running" | "all" | "audit";

type WorkerEntry = {
  kind: "worker";
  key: string;
  host: SuperAgentHostSource;
  conversationId: string;
  title: string;
  botId: string;
  botName: string;
  status: "ask" | "working" | "failed" | "unread" | "done" | "archived";
  attentionCount: number;
  unreadCount: number;
  preview: string;
  sortAt: number;
  archived: boolean;
  ticket?: SuperAgentTicket;
};

type TicketEntry = {
  kind: "ticket";
  key: string;
  ticket: SuperAgentTicket;
};

type QueueEntry = TicketEntry | WorkerEntry;

const WORKER_TITLE_RE = /^(?:SuperAgent|调度)\s*[·:：]/i;

const RISK_LABEL: Record<SuperAgentRisk, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
};

const WORKER_STATUS_LABEL: Record<WorkerEntry["status"], string> = {
  ask: "待你决策",
  working: "执行中",
  failed: "异常",
  unread: "有新进展",
  done: "已完成",
  archived: "已归档",
};

function shortHostName(name: string): string {
  if (/macbook/i.test(name)) return "MacBook";
  if (/mini/i.test(name)) return "Mac mini";
  return name.replace(/\.local$/i, "");
}

function workerPriority(status: WorkerEntry["status"]): number {
  switch (status) {
    case "ask": return 5;
    case "failed": return 4;
    case "working": return 3;
    case "unread": return 2;
    case "done": return 1;
    case "archived": return 0;
  }
}

export function SuperAgentWorkspace({
  hosts,
  active,
  close,
  sidebarToggle,
  openConversation,
}: {
  hosts: SuperAgentHostSource[];
  active: boolean;
  close: () => void;
  sidebarToggle?: ReactNode;
  openConversation: (hostId: string, conversationId: string) => void;
}) {
  const locale = useLocale();
  useLocalDay();
  const sa = useSuperAgentState();
  const deleted = useDeletedConversations();

  const [tab, setTab] = useState<QueueTab>("attention");
  const [prompt, setPrompt] = useState("");
  const [overrideTarget, setOverrideTarget] = useState(""); // `${hostId}::${botId}`
  const [botFilter, setBotFilter] = useState(""); // `${hostId}::${botId}`
  const [selectedKey, setSelectedKey] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");

  const hostOptions = useMemo(() => {
    const options: Array<{ value: string; host: SuperAgentHostSource; botId: string; botName: string; online: boolean }> = [];
    for (const host of hosts) {
      const hostOnline = host.connection.state.status === "online";
      for (const bot of host.bots) {
        if (bot.deletedAt) continue;
        options.push({
          value: `${host.id}::${bot.id}`,
          host,
          botId: bot.id,
          botName: bot.name,
          online: hostOnline && !!bot.online,
        });
      }
    }
    return options;
  }, [hosts]);

  const onlineHostCount = useMemo(
    () => hosts.filter(h => h.connection.state.status === "online").length,
    [hosts],
  );

  const previewDecision = useMemo(() => {
    if (!prompt.trim()) return undefined;
    return analyzeSuperAgentTask(prompt, hosts);
  }, [prompt, hosts]);

  const resolvedOverride = useMemo(() => {
    if (!overrideTarget) return undefined;
    const [hostId, botId] = overrideTarget.split("::");
    if (!hostId || !botId) return undefined;
    return { hostId, botId };
  }, [overrideTarget]);

  const ticketsByConvKey = useMemo(() => {
    const map = new Map<string, SuperAgentTicket>();
    for (const ticket of sa.tickets) {
      if (ticket.hostId && ticket.conversationId) {
        map.set(`${ticket.hostId}:${ticket.conversationId}`, ticket);
      }
    }
    return map;
  }, [sa.tickets]);

  // Build unified cross-host worker list (all active conversations with attention/working/failed OR SuperAgent/调度 sessions)
  const workerEntries = useMemo<WorkerEntry[]>(() => {
    const entries: WorkerEntry[] = [];
    for (const host of hosts) {
      for (const conv of host.conversations) {
        if (deleted.has(deletedConversationKey(host.connection.identity.hubPublicKey, conv.id))) continue;
        const convKey = `${host.id}:${conv.id}`;
        const ticket = ticketsByConvKey.get(convKey);
        const act = host.activity[conv.id];
        const sig = agentSignal([act]);
        const attentionCount = Object.keys(act?.attention ?? {}).length;
        const unreadCount = Object.keys(act?.unread ?? {}).length;
        const isManagedWorker = !!ticket || !!conv.ticket || WORKER_TITLE_RE.test(conv.title.trim());
        const needsAttention = attentionCount > 0 || sig.state === "ask" || sig.state === "failed";
        const isWorking = sig.state === "working";
        if (!isManagedWorker && !needsAttention && !isWorking) continue;

        const botId = conv.botIds[0] ?? ticket?.botId ?? "";
        const bot = host.bots.find(b => b.id === botId)
          ?? host.connection.state.bots.find(b => b.id === botId)
          ?? host.connection.state.dispatchWorkers?.find(b => b.id === botId);
        const botName = bot?.name ?? ticket?.botName ?? "Agent";

        let status: WorkerEntry["status"] = "done";
        if (attentionCount > 0 || sig.state === "ask") status = "ask";
        else if (sig.state === "working") status = "working";
        else if (sig.state === "failed") status = "failed";
        else if (conv.archived) status = "archived";
        else if (unreadCount > 0) status = "unread";

        entries.push({
          kind: "worker",
          key: `worker:${convKey}`,
          host,
          conversationId: conv.id,
          title: conv.title,
          botId,
          botName,
          status,
          attentionCount,
          unreadCount,
          preview: conversationActivityPreview(act) || (conv.archived ? "已归档会话" : "等待或已就绪"),
          sortAt: conversationSortAt(act, conv.createdAt),
          archived: !!conv.archived,
          ticket,
        });
      }
    }
    entries.sort((a, b) => workerPriority(b.status) - workerPriority(a.status) || b.sortAt - a.sortAt);
    return entries;
  }, [hosts, deleted, ticketsByConvKey]);

  const observingTickets = useMemo<TicketEntry[]>(() =>
    sa.tickets
      .filter(ticket => ticket.state === "observing")
      .map(ticket => ({ kind: "ticket", key: `ticket:${ticket.id}`, ticket })),
    [sa.tickets],
  );

  // Bot fleet live status rollup
  const fleet = useMemo(() => {
    return hostOptions.map(opt => {
      const related = workerEntries.filter(w => w.host.id === opt.host.id && w.botId === opt.botId);
      const ask = related.some(w => w.status === "ask");
      const working = related.some(w => w.status === "working");
      const failed = related.some(w => w.status === "failed");
      return {
        ...opt,
        state: ask ? "ask" : failed ? "failed" : working ? "working" : opt.online ? "idle" : "offline",
        activeCount: related.filter(w => !w.archived && (w.status === "ask" || w.status === "working")).length,
      };
    });
  }, [hostOptions, workerEntries]);

  const attentionItems = useMemo<QueueEntry[]>(() => {
    const urgentWorkers = workerEntries.filter(w => w.status === "ask" || w.status === "failed");
    return [...observingTickets, ...urgentWorkers];
  }, [observingTickets, workerEntries]);

  const runningItems = useMemo<QueueEntry[]>(
    () => workerEntries.filter(w => w.status === "working"),
    [workerEntries],
  );

  const allItems = useMemo<QueueEntry[]>(() => {
    const dismissedTickets: TicketEntry[] = sa.tickets
      .filter(ticket => ticket.state === "dismissed")
      .map(ticket => ({ kind: "ticket", key: `ticket:${ticket.id}`, ticket }));
    return [...observingTickets, ...workerEntries.filter(w => !w.archived), ...dismissedTickets];
  }, [observingTickets, workerEntries, sa.tickets]);

  const baseTabItems = tab === "attention" ? attentionItems : tab === "running" ? runningItems : allItems;

  const filteredItems = useMemo(() => {
    if (!botFilter) return baseTabItems;
    const [fHost, fBot] = botFilter.split("::");
    return baseTabItems.filter(item => {
      if (item.kind === "ticket") {
        return item.ticket.decision.targetHostId === fHost && item.ticket.decision.targetBotId === fBot;
      }
      return item.host.id === fHost && item.botId === fBot;
    });
  }, [baseTabItems, botFilter]);

  const selectedEntry = useMemo<QueueEntry | undefined>(() => {
    if (selectedKey) {
      const exact = [...attentionItems, ...runningItems, ...allItems].find(item => item.key === selectedKey);
      if (exact) return exact;
    }
    return filteredItems[0];
  }, [selectedKey, attentionItems, runningItems, allItems, filteredItems]);

  const handleSubmit = async (forceDispatch = false) => {
    const text = prompt.trim();
    if (!text || submitting) return;
    setActionError("");
    const decision = analyzeSuperAgentTask(text, hosts);
    if (!decision) {
      setActionError("当前没有可用的在线主机或 Agent，请先连接主机。");
      return;
    }
    const finalDecision = resolvedOverride
      ? (() => {
          const match = hostOptions.find(opt => opt.value === overrideTarget);
          if (!match) return decision;
          return {
            ...decision,
            targetHostId: match.host.id,
            targetHostName: match.host.name,
            targetBotId: match.botId,
            targetBotName: match.botName,
            reason: `已手动指定派发至 ${match.host.name} 的 ${match.botName}`,
          };
        })()
      : decision;

    const shouldDispatch = forceDispatch || sa.mode === "auto";
    const ticket = createSuperAgentTicket(text, finalDecision, "observing", sa.mode);
    setPrompt("");
    setSelectedKey(`ticket:${ticket.id}`);
    setTab("attention");

    if (shouldDispatch) {
      setSubmitting(true);
      try {
        const res = await dispatchSuperAgentTicket(
          ticket,
          hosts,
          resolvedOverride,
          sa.mode === "auto" && !forceDispatch ? "auto_dispatch" : "approve",
        );
        setSelectedKey(`worker:${res.host.id}:${res.conversation.id}`);
        setTab("running");
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "派发失败，工单已保留在待审队列。");
      } finally {
        setSubmitting(false);
      }
    }
  };

  const approveTicket = async (ticket: SuperAgentTicket, override?: { hostId: string; botId: string }) => {
    if (submitting) return;
    setSubmitting(true);
    setActionError("");
    try {
      const res = await dispatchSuperAgentTicket(ticket, hosts, override, "approve");
      setSelectedKey(`worker:${res.host.id}:${res.conversation.id}`);
      setTab("running");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "派发失败，请检查目标主机是否在线。");
    } finally {
      setSubmitting(false);
    }
  };

  const modeButtons: Array<{ mode: SuperAgentMode; label: string; desc: string; icon: typeof Eye }> = [
    { mode: "observe", label: "观察模式", desc: "先评估路由与风险，等你批准再执行", icon: Eye },
    { mode: "auto", label: "自动托管", desc: "评估后立即创建隔离会话并派发", icon: Zap },
    { mode: "off", label: "暂停", desc: "仅收录工单，不自动派发", icon: PauseCircle },
  ];

  const attentionCount = attentionItems.length;
  const runningCount = runningItems.length;

  return (
    <div className="sa-shell" data-active={active || undefined}>
      <header className="sa-header">
        <div className="sa-header-left">
          {sidebarToggle}
          <button type="button" className="icon-button" aria-label="返回聊天" title="返回聊天 (⌘1)" onClick={close}>
            <ArrowLeft size={18}/>
          </button>
          <div className="sa-brand">
            <span className="sa-brand-mark" aria-hidden="true"><Orbit size={16} strokeWidth={1.9}/></span>
            <div>
              <h1>SuperAgent 中枢</h1>
              <p>少打扰，只呈现需你决策的事项</p>
            </div>
          </div>
        </div>

        <div className="sa-mode-switch" role="radiogroup" aria-label="运行模式">
          {modeButtons.map(item => {
            const Icon = item.icon;
            const selected = sa.mode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                role="radio"
                aria-checked={selected}
                title={item.desc}
                className={`sa-mode-btn${selected ? ` is-active is-${item.mode}` : ""}`}
                onClick={() => setSuperAgentMode(item.mode)}
              >
                <Icon size={14} aria-hidden="true"/>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="sa-header-stats">
          {attentionCount > 0 && <span className="sa-stat-pill is-attention">{attentionCount} 项需处理</span>}
          {runningCount > 0 && <span className="sa-stat-pill is-running">{runningCount} 执行中</span>}
          <span className="sa-stat-pill">{onlineHostCount} / {hosts.length} 主机在线</span>
        </div>
      </header>

      <section className="sa-intake" aria-label="派发新目标">
        <div className="sa-intake-row">
          <textarea
            className="sa-intake-input"
            rows={2}
            placeholder="输入目标或任务，SuperAgent 将自动分析路由、风险与是否需复核…（⌘Enter 提交）"
            value={prompt}
            disabled={submitting}
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void handleSubmit(false);
              }
            }}
          />
          <div className="sa-intake-controls">
            <select
              className="sa-target-select"
              aria-label="指定执行目标"
              value={overrideTarget}
              onChange={event => setOverrideTarget(event.target.value)}
            >
              <option value="">跟随智能路由</option>
              {hostOptions.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.botName} · {shortHostName(opt.host.name)}{opt.online ? "" : " (离线)"}
                </option>
              ))}
            </select>
            <div className="sa-intake-actions">
              {sa.mode === "observe" && (
                <>
                  <button
                    type="button"
                    className="primary sa-btn"
                    disabled={!prompt.trim() || submitting}
                    onClick={() => void handleSubmit(false)}
                  >
                    <Eye size={14} aria-hidden="true"/>加入观察待审
                  </button>
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={!prompt.trim() || submitting}
                    onClick={() => void handleSubmit(true)}
                  >
                    <Zap size={14} aria-hidden="true"/>直接派发
                  </button>
                </>
              )}
              {sa.mode === "auto" && (
                <button
                  type="button"
                  className="primary sa-btn"
                  disabled={!prompt.trim() || submitting}
                  onClick={() => void handleSubmit(false)}
                >
                  {submitting ? <LoaderCircle size={14} className="spin" aria-hidden="true"/> : <Zap size={14} aria-hidden="true"/>}
                  自动派发执行
                </button>
              )}
              {sa.mode === "off" && (
                <button
                  type="button"
                  className="primary sa-btn"
                  disabled={!prompt.trim() || submitting}
                  onClick={() => void handleSubmit(false)}
                >
                  暂存工单
                </button>
              )}
            </div>
          </div>
        </div>
        {previewDecision && (
          <div className="sa-route-preview">
            <Sparkles size={13} className="sa-route-icon" aria-hidden="true"/>
            <span>推荐：</span>
            <strong>{resolvedOverride ? (hostOptions.find(o => o.value === overrideTarget)?.botName ?? previewDecision.targetBotName) : previewDecision.targetBotName}</strong>
            <span className="sa-host-chip">{shortHostName(resolvedOverride ? (hostOptions.find(o => o.value === overrideTarget)?.host.name ?? previewDecision.targetHostName) : previewDecision.targetHostName)}</span>
            <span className={`sa-risk-pill is-${previewDecision.risk}`}>{RISK_LABEL[previewDecision.risk]}</span>
            {previewDecision.reviewRecommended && <span className="sa-review-pill">建议附带复核</span>}
            <span className="sa-route-reason">{previewDecision.reason}</span>
          </div>
        )}
        {actionError && <p className="sa-inline-error" role="alert">{actionError}</p>}
      </section>

      {fleet.length > 0 && (
        <section className="sa-fleet" aria-label="跨机 Worker 节点">
          {fleet.map(node => {
            const filtered = botFilter === node.value;
            return (
              <button
                key={node.value}
                type="button"
                className={`sa-fleet-pill is-${node.state}${filtered ? " is-selected" : ""}`}
                title={`${node.botName} · ${node.host.name}（点击筛选相关任务）`}
                onClick={() => setBotFilter(prev => prev === node.value ? "" : node.value)}
              >
                <Avatar kind="bot" id={node.botId} name={node.botName} size={18}/>
                <span className="sa-fleet-name">{node.botName}</span>
                <span className="sa-fleet-host">{shortHostName(node.host.name)}</span>
                <i className={`sa-fleet-dot is-${node.state}`} aria-hidden="true"/>
                {node.activeCount > 0 && <b className="sa-fleet-count">{node.activeCount}</b>}
              </button>
            );
          })}
        </section>
      )}

      <div className="sa-split">
        <aside className="sa-queue">
          <nav className="sa-tabs" aria-label="工单筛选">
            <button type="button" className={tab === "attention" ? "is-active" : undefined} onClick={() => setTab("attention")}>
              需我处理 {attentionCount > 0 && <span className="sa-tab-count is-warn">{attentionCount}</span>}
            </button>
            <button type="button" className={tab === "running" ? "is-active" : undefined} onClick={() => setTab("running")}>
              执行中 {runningCount > 0 && <span className="sa-tab-count">{runningCount}</span>}
            </button>
            <button type="button" className={tab === "all" ? "is-active" : undefined} onClick={() => setTab("all")}>
              全部工单
            </button>
            <button type="button" className={tab === "audit" ? "is-active" : undefined} onClick={() => setTab("audit")}>
              决策日志
            </button>
          </nav>

          <div className="sa-queue-list">
            {tab === "audit" ? (
              sa.audit.length === 0 ? (
                <p className="sa-queue-empty">暂无决策记录。切换模式、收录工单或批准派发后会在此留痕。</p>
              ) : (
                <>
                  <div className="sa-audit-toolbar">
                    <span>共 {sa.audit.length} 条记录</span>
                    <button type="button" className="sa-audit-clear" onClick={clearSuperAgentAudit}>
                      <Trash2 size={12} aria-hidden="true"/>清空
                    </button>
                  </div>
                  {sa.audit.map(entry => (
                    <div key={entry.id} className={`sa-audit-row is-${entry.kind}`}>
                      <ScrollText size={13} className="sa-audit-icon" aria-hidden="true"/>
                      <div className="sa-audit-body">
                        <p>{entry.summary}</p>
                        <time>{formatMessageTime(entry.at, locale, true)}</time>
                      </div>
                    </div>
                  ))}
                </>
              )
            ) : filteredItems.length === 0 ? (
              <p className="sa-queue-empty">
                {botFilter
                  ? "该节点在此分类下暂无任务，点击上方节点可取消筛选。"
                  : tab === "attention"
                    ? "当前没有需要你介入的事项。"
                    : tab === "running"
                      ? "目前没有执行中的 Worker。"
                      : "暂无工单或调度会话，在上方输入目标即可创建。"}
              </p>
            ) : (
              filteredItems.map(item => {
                const isSelected = selectedEntry?.key === item.key;
                if (item.kind === "ticket") {
                  const tkt = item.ticket;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={`sa-row is-ticket is-${tkt.state}${isSelected ? " is-selected" : ""}`}
                      onClick={() => setSelectedKey(item.key)}
                    >
                      <div className="sa-row-head">
                        <div className="sa-row-agent">
                          <Avatar kind="bot" id={tkt.decision.targetBotId} name={tkt.decision.targetBotName} size={20}/>
                          <strong>{tkt.decision.targetBotName}</strong>
                          <span className="sa-host-chip">{shortHostName(tkt.decision.targetHostName)}</span>
                        </div>
                        <span className={`sa-badge is-${tkt.state}`}>
                          {tkt.state === "observing" ? "待批准" : tkt.state === "dismissed" ? "已关闭" : "已派发"}
                        </span>
                      </div>
                      <div className="sa-row-title">{tkt.title}</div>
                      <div className="sa-row-meta">
                        <span className={`sa-risk-pill is-${tkt.decision.risk}`}>{RISK_LABEL[tkt.decision.risk]}</span>
                        <time>{formatRowTime(tkt.updatedAt, locale)}</time>
                      </div>
                    </button>
                  );
                }
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`sa-row is-worker is-${item.status}${isSelected ? " is-selected" : ""}`}
                    onClick={() => setSelectedKey(item.key)}
                  >
                    <div className="sa-row-head">
                      <div className="sa-row-agent">
                        <Avatar kind="bot" id={item.botId} name={item.botName} size={20}/>
                        <strong>{item.botName}</strong>
                        <span className="sa-host-chip">{shortHostName(item.host.name)}</span>
                      </div>
                      <span className={`sa-badge is-${item.status}`}>{WORKER_STATUS_LABEL[item.status]}</span>
                    </div>
                    <div className="sa-row-title">{item.title}</div>
                    <div className="sa-row-preview">{item.preview}</div>
                    <div className="sa-row-meta">
                      <time>{item.sortAt > 0 ? formatRowTime(item.sortAt, locale) : ""}</time>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <section className="sa-inspector" aria-label="工单与执行详情">
          {!selectedEntry ? (
            <div className="sa-empty-detail">
              <Orbit size={32} strokeWidth={1.5} aria-hidden="true"/>
              <h2>一切井然有序</h2>
              <p>所有 Worker 均在静默运行或待命中。只有需要批准、回答问题或出现异常时才会出现在「需我处理」队列。</p>
            </div>
          ) : selectedEntry.kind === "ticket" ? (
            <TicketInspector
              ticket={selectedEntry.ticket}
              hostOptions={hostOptions}
              busy={submitting}
              onApprove={override => void approveTicket(selectedEntry.ticket, override)}
              onDismiss={() => dismissSuperAgentTicket(selectedEntry.ticket)}
              onRemove={() => { removeSuperAgentTicket(selectedEntry.ticket.id); setSelectedKey(undefined); }}
            />
          ) : (
            <WorkerInspector
              worker={selectedEntry}
              openConversation={openConversation}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function TicketInspector({
  ticket,
  hostOptions,
  busy,
  onApprove,
  onDismiss,
  onRemove,
}: {
  ticket: SuperAgentTicket;
  hostOptions: Array<{ value: string; host: SuperAgentHostSource; botId: string; botName: string; online: boolean }>;
  busy: boolean;
  onApprove: (override?: { hostId: string; botId: string }) => void;
  onDismiss: () => void;
  onRemove: () => void;
}) {
  const defaultValue = `${ticket.decision.targetHostId}::${ticket.decision.targetBotId}`;
  const [target, setTarget] = useState(defaultValue);
  useEffect(() => { setTarget(defaultValue); }, [ticket.id, defaultValue]);

  const override = useMemo(() => {
    if (!target || target === defaultValue) return undefined;
    const [hostId, botId] = target.split("::");
    return hostId && botId ? { hostId, botId } : undefined;
  }, [target, defaultValue]);

  return (
    <div className="sa-ticket-detail">
      <header className="sa-detail-header">
        <div>
          <div className="sa-detail-badges">
            <span className={`sa-badge is-${ticket.state}`}>
              {ticket.state === "observing" ? "观察待批准" : ticket.state === "dismissed" ? "已关闭" : "已派发"}
            </span>
            <span className={`sa-risk-pill is-${ticket.decision.risk}`}>{RISK_LABEL[ticket.decision.risk]}</span>
            {ticket.decision.reviewRecommended && <span className="sa-review-pill">建议复核</span>}
          </div>
          <h2>{ticket.title}</h2>
        </div>
        {ticket.state === "dismissed" && (
          <button type="button" className="sa-btn" onClick={onRemove}>
            <Trash2 size={14} aria-hidden="true"/>移除记录
          </button>
        )}
      </header>

      <div className="sa-ticket-body">
        <div className="sa-card">
          <h3>任务内容</h3>
          <pre className="sa-prompt-block">{ticket.prompt}</pre>
        </div>

        <div className="sa-card">
          <h3><ShieldAlert size={14} aria-hidden="true"/>路由与风险评估</h3>
          <p className="sa-card-reason">{ticket.decision.reason}</p>
          <div className="sa-target-edit">
            <label htmlFor={`sa-edit-${ticket.id}`}>执行节点：</label>
            <select
              id={`sa-edit-${ticket.id}`}
              value={target}
              disabled={busy || ticket.state !== "observing"}
              onChange={event => setTarget(event.target.value)}
            >
              {hostOptions.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.botName} · {opt.host.name}{opt.online ? "" : " (离线)"}
                </option>
              ))}
            </select>
          </div>
          {ticket.error && (
            <p className="sa-inline-error" role="alert">
              <AlertTriangle size={14} aria-hidden="true"/> {ticket.error}
            </p>
          )}
        </div>

        {ticket.state === "observing" && (
          <div className="sa-ticket-actions">
            <button type="button" className="primary sa-btn" disabled={busy} onClick={() => onApprove(override)}>
              {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true"/> : <CheckCircle2 size={15} aria-hidden="true"/>}
              批准并派发执行
            </button>
            <button type="button" className="sa-btn" disabled={busy} onClick={onDismiss}>
              <XCircle size={15} aria-hidden="true"/>驳回 / 关闭
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function WorkerInspector({
  worker,
  openConversation,
}: {
  worker: WorkerEntry;
  openConversation: (hostId: string, conversationId: string) => void;
}) {
  const locale = useLocale();
  const connection = worker.host.connection;
  const connState = useSyncExternalStore(notify => connection.subscribe(notify), () => connection.state);
  const { messages, ready, failed, retry } = useConversationMessages(connection, worker.conversationId, true, true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const scrolledKeyRef = useRef("");

  const hostBots = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const bot of connState.dispatchWorkers ?? []) map.set(bot.id, { id: bot.id, name: bot.name });
    for (const bot of connState.bots) map.set(bot.id, { id: bot.id, name: bot.name });
    for (const bot of worker.host.bots) map.set(bot.id, { id: bot.id, name: bot.name });
    return [...map.values()];
  }, [connState.bots, connState.dispatchWorkers, worker.host.bots]);

  const botNameById = useMemo(() => new Map(hostBots.map(bot => [bot.id, bot.name])), [hostBots]);

  useEffect(() => {
    setDraft("");
    setSendError("");
  }, [worker.key]);

  useEffect(() => {
    if (!ready || !scrollRef.current) return;
    if (scrolledKeyRef.current !== worker.key) {
      scrolledKeyRef.current = worker.key;
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          setShowJumpBottom(false);
        }
      });
    }
  }, [worker.key, ready, messages.length]);

  const canReply = !worker.archived && connState.status === "online" && !connection.isReadOnly;

  const sendFollowUp = async () => {
    const text = draft.trim();
    if (!text || !canReply || sending) return;
    setSending(true);
    setSendError("");
    try {
      await connection.send({
        v: 1,
        type: "message.send",
        clientMsgId: `client_${crypto.randomUUID()}`,
        conversationId: worker.conversationId,
        text,
        attachments: [],
        mentions: worker.botId ? [worker.botId] : [],
      });
      appendSuperAgentAudit({
        kind: "followup",
        ticketId: worker.ticket?.id,
        targetLabel: `${worker.botName} · ${worker.host.name}`,
        summary: `在「${worker.title}」中向 ${worker.botName} 补充指令`,
      });
      setDraft("");
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
      });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "发送失败，请重试。");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="sa-worker-detail">
      <header className="sa-detail-header">
        <div className="sa-worker-heading">
          <Avatar kind="bot" id={worker.botId} name={worker.botName} size={28}/>
          <div>
            <div className="sa-detail-badges">
              <strong>{worker.botName}</strong>
              <span className="sa-host-chip">{shortHostName(worker.host.name)}</span>
              <span className={`sa-badge is-${worker.status}`}>{WORKER_STATUS_LABEL[worker.status]}</span>
            </div>
            <p title={worker.title}>{worker.title} · {ready ? `${messages.length} 条消息` : "加载中…"}</p>
          </div>
        </div>
        <button
          type="button"
          className="sa-btn"
          onClick={() => openConversation(worker.host.id, worker.conversationId)}
        >
          <ArrowUpRight size={14} aria-hidden="true"/>在主视图打开
        </button>
      </header>

      <div
        ref={scrollRef}
        className="sa-worker-stream"
        onScroll={() => {
          const node = scrollRef.current;
          if (!node) return;
          setShowJumpBottom(node.scrollHeight - node.scrollTop - node.clientHeight > 140);
        }}
      >
        {failed ? (
          <div className="sa-empty-detail" role="alert">
            <p>无法加载此会话记录。</p>
            <button type="button" className="sa-btn" onClick={retry}>重试</button>
          </div>
        ) : !ready ? (
          <div className="sa-empty-detail" role="status">
            <LoaderCircle size={18} className="spin" aria-hidden="true"/>
            <span>正在加载执行会话…</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="sa-empty-detail" role="status">
            <span>{connState.status === "online" ? "此执行会话暂无消息。" : "主机离线，本地暂无缓存消息。"}</span>
          </div>
        ) : (
          <BotReferences bots={hostBots}>
            <RuntimeHostActiveContext.Provider value={true}>
              <div className="sa-message-list">
                {messages.map(msg => {
                  const isUser = msg.authorType === "user";
                  const authorLabel = isUser ? "指令 / 我" : (botNameById.get(msg.authorId) ?? worker.botName);
                  return (
                    <article key={msg.id} className={`sa-msg${isUser ? " is-user" : " is-bot"}`}>
                      <div className="sa-msg-meta">
                        {!isUser && <Avatar kind="bot" id={msg.authorId || worker.botId} name={authorLabel} size={18}/>}
                        <strong>{authorLabel}</strong>
                        <time>{formatMessageTime(msg.createdAt, locale, true)}</time>
                        {msg.status === "streaming" && <span className="sa-msg-live">生成中…</span>}
                        {msg.status === "error" && <span className="sa-msg-err">异常</span>}
                      </div>
                      <div className="sa-msg-content">
                        <MessageContent message={msg} connection={connection}/>
                      </div>
                    </article>
                  );
                })}
              </div>
            </RuntimeHostActiveContext.Provider>
          </BotReferences>
        )}
        {showJumpBottom && (
          <button
            type="button"
            className="sa-jump-bottom"
            onClick={() => {
              scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
              setShowJumpBottom(false);
            }}
          >
            <ArrowDown size={13} aria-hidden="true"/>回到底部
          </button>
        )}
      </div>

      <footer className="sa-worker-footer">
        {sendError && <p className="sa-inline-error" role="alert">{sendError}</p>}
        {canReply ? (
          <form className="sa-reply-form" onSubmit={event => { event.preventDefault(); void sendFollowUp(); }}>
            <input
              type="text"
              placeholder={`向 ${worker.botName} 补充指令，直接回到该执行会话…`}
              value={draft}
              disabled={sending}
              onChange={event => setDraft(event.target.value)}
            />
            <button type="submit" className="primary sa-btn" disabled={sending || !draft.trim()}>
              {sending ? <LoaderCircle size={14} className="spin" aria-hidden="true"/> : <Send size={14} aria-hidden="true"/>}
              发送
            </button>
          </form>
        ) : (
          <p className="sa-readonly-hint">
            {worker.archived ? "此会话已归档，当前为只读历史。" : "目标主机离线，仅展示本地缓存记录。"}
          </p>
        )}
      </footer>
    </div>
  );
}
