import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  GitBranch,
  LoaderCircle,
  MessageSquareText,
  Send,
  X,
} from "lucide-react";
import type { CardElement, Conversation, Message } from "../../src/client-protocol/index.js";
import type { Bot, HubConnection } from "./connection.js";
import type { ConversationActivity } from "./storage.js";
import { agentSignal } from "./agent-state.js";
import { Avatar } from "./Avatar.js";
import { BotReferences } from "./BotReferences.js";
import { MessageContent } from "./Content.js";
import { conversationActivityPreview } from "./conversation-preview.js";
import { conversationSortAt, formatMessageTime, formatRowTime } from "./conversation-inbox.js";
import { useConversationMessages } from "./conversation-messages.js";
import { deletedConversationKey, useDeletedConversations } from "./deleted-conversations.js";
import { isDispatcher } from "./dispatcher.js";
import { useLocale } from "./i18n.js";
import { useLocalDay } from "./local-day.js";
import { RuntimeHostActiveContext } from "./RuntimeHost.js";
import "./auto-dispatch-overview.css";

export type DispatchHostSource = {
  id: string;
  name: string;
  connection: HubConnection;
  conversations: Conversation[];
  bots: Bot[];
  activity: Record<string, ConversationActivity>;
  open: (conversationId: string) => void;
};

type DispatchStatus = "ask" | "working" | "failed" | "unread" | "done" | "archived";

type DispatchCandidate = {
  key: string;
  host: DispatchHostSource;
  conversation: Conversation;
  botId: string;
  botName: string;
};

type DispatchItem = DispatchCandidate & {
  status: DispatchStatus;
  unreadCount: number;
  attentionCount: number;
  preview: string;
  sortAt: number;
  matchedTurns: number;
};

const WORKER_TITLE_RE = /^调度\s*[·:：]/i;
const DISPATCHER_BOT_RE = /调度|dispatch|router|路由|中枢/i;
const WORKER_HEX_SUFFIX_RE = /^调度\s*[·:：].*[·:：]\s*([a-f0-9]{8})$/i;
const LOCAL_GREETING_RE = /你好！我是(?:\s*TaroBird)?\s*自动调度/;
const EXPLICIT_CONV_ID_RE = /\bgw_[A-Za-z0-9_]+\b/g;

export function isDispatchMasterConversation(
  conversation: Conversation | undefined,
  bots: readonly Bot[],
): boolean {
  if (!conversation) return false;
  if (conversation.ticket || WORKER_TITLE_RE.test(conversation.title.trim())) return false;
  return conversation.botIds.some(id => {
    const bot = bots.find(item => item.id === id);
    if (!bot) return false;
    return isDispatcher(bot) || DISPATCHER_BOT_RE.test(bot.name);
  });
}

function extractAgentNameFromTitle(title: string): string | undefined {
  const parts = title.split(/[·:：]/).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2 && /^调度$/i.test(parts[0]!)) {
    return parts[1]!;
  }
  return undefined;
}

function cardElementText(element: CardElement): string {
  const parts: string[] = [];
  if (typeof element.text === "string" && element.text.trim()) parts.push(element.text);
  if (Array.isArray(element.children)) {
    for (const child of element.children) {
      const inner = cardElementText(child);
      if (inner) parts.push(inner);
    }
  }
  return parts.join("\n");
}

function messagePlainText(message: Message): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === "text" && block.text.trim()) {
      parts.push(block.text);
    } else if (block.type === "card") {
      for (const element of block.elements) {
        const inner = cardElementText(element);
        if (inner) parts.push(inner);
      }
    }
  }
  return parts.join("\n").trim();
}

function normalizeDispatchPrompt(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:\/?(?:预览|preview)[\s：:]*)/i, "")
    .replace(/^@(?:hermes|workbuddy|codex|astra|neon|跨机复核|♾️?)[\s:：]*/iu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function statusPriority(status: DispatchStatus): number {
  switch (status) {
    case "ask": return 5;
    case "working": return 4;
    case "failed": return 3;
    case "unread": return 2;
    case "done": return 1;
    case "archived": return 0;
  }
}

function statusLabel(status: DispatchStatus): string {
  switch (status) {
    case "ask": return "待处理";
    case "working": return "执行中";
    case "failed": return "异常";
    case "unread": return "有新进展";
    case "done": return "已完成";
    case "archived": return "已归档";
  }
}

function collectCandidates(
  hosts: readonly DispatchHostSource[],
  currentConversationId: string,
  dispatcherBotIds: ReadonlySet<string>,
  deleted: ReadonlySet<string>,
): DispatchCandidate[] {
  const candidates: DispatchCandidate[] = [];
  for (const host of hosts) {
    for (const conversation of host.conversations) {
      if (conversation.id === currentConversationId) continue;
      if (deleted.has(deletedConversationKey(host.connection.identity.hubPublicKey, conversation.id))) continue;
      if (conversation.botIds.some(id => dispatcherBotIds.has(id))) continue;
      const isWorker = !!conversation.ticket || WORKER_TITLE_RE.test(conversation.title.trim());
      if (!isWorker) continue;
      const botId = conversation.botIds[0] ?? "";
      const bot = host.bots.find(b => b.id === botId)
        ?? host.connection.state.bots.find(b => b.id === botId)
        ?? host.connection.state.dispatchWorkers?.find(b => b.id === botId);
      const botName = bot?.name ?? extractAgentNameFromTitle(conversation.title) ?? "Agent";
      candidates.push({
        key: `${host.id}:${conversation.id}`,
        host,
        conversation,
        botId,
        botName,
      });
    }
  }
  return candidates;
}

function buildScopedDispatchItems(
  candidates: readonly DispatchCandidate[],
  currentConversation: Conversation,
  masterMessages: readonly Message[],
  dispatcherBotIds: ReadonlySet<string>,
  workerMessagesByKey: Record<string, readonly Message[]>,
): DispatchItem[] {
  const explicitWorkerIds = new Set<string>();
  const visibleMaster = masterMessages.filter(m => m.status !== "deleted");
  const masterUserTurns: Array<{ createdAt: number; norm: string; isPureLocalGreeting: boolean }> = [];

  for (let i = 0; i < visibleMaster.length; i++) {
    const msg = visibleMaster[i]!;
    const raw = messagePlainText(msg);
    for (const match of raw.matchAll(EXPLICIT_CONV_ID_RE)) {
      if (match[0] !== currentConversation.id) explicitWorkerIds.add(match[0]);
    }
    if (msg.authorType === "user") {
      const nextMsg = visibleMaster.slice(i + 1).find(m => m.authorType === "bot");
      const nextText = nextMsg ? messagePlainText(nextMsg) : "";
      masterUserTurns.push({
        createdAt: msg.createdAt,
        norm: normalizeDispatchPrompt(raw),
        isPureLocalGreeting: !!nextMsg && LOCAL_GREETING_RE.test(nextText),
      });
    }
  }

  const matchedTurnCountByKey = new Map<string, number>();
  const matchedKeys = new Set<string>();
  const matchedSessionPrefixes = new Set<string>();
  const dispatchedByKey = new Map<string, Message[]>();

  // Pass 1: Direct correlation (parentId, explicit gw_ ID, or botSource + prompt + timing)
  for (const candidate of candidates) {
    const wMsgs = workerMessagesByKey[candidate.key] ?? [];
    const dispatchedMsgs = wMsgs.filter(
      m => m.authorType === "user" && m.status !== "deleted" && !!m.botSource?.botId && dispatcherBotIds.has(m.botSource.botId),
    );
    dispatchedByKey.set(candidate.key, dispatchedMsgs);

    let matchedTurns = 0;
    for (const wMsg of dispatchedMsgs) {
      const wNorm = normalizeDispatchPrompt(messagePlainText(wMsg));
      if (!wNorm) continue;
      const isTurnMatch = masterUserTurns.some(u => {
        if (u.isPureLocalGreeting || !u.norm) return false;
        const dt = wMsg.createdAt - u.createdAt;
        if (u.norm.length < 6) {
          return dt >= -5_000 && dt <= 30_000 && wNorm === u.norm;
        }
        if (dt < -5_000 || dt > 1_200_000) return false;
        return (
          wNorm === u.norm
          || wNorm.endsWith(u.norm)
          || wNorm.includes(u.norm.slice(0, 100))
          || (wNorm.includes('"需求":') && wNorm.includes(u.norm.slice(0, 60)))
        );
      });
      if (isTurnMatch) matchedTurns++;
    }

    const explicitMatch = candidate.conversation.parentId === currentConversation.id || explicitWorkerIds.has(candidate.conversation.id);
    if (explicitMatch || matchedTurns > 0) {
      matchedKeys.add(candidate.key);
      matchedTurnCountByKey.set(candidate.key, matchedTurns);
      const suffixMatch = WORKER_HEX_SUFFIX_RE.exec(candidate.conversation.title.trim());
      if (suffixMatch) {
        const suffix = suffixMatch[1]!.toLowerCase();
        const reqPrefix = dispatchedMsgs[0]?.botSource?.requestId?.replace(/^route_/, "").slice(0, 8).toLowerCase();
        if (!reqPrefix || suffix !== reqPrefix) {
          matchedSessionPrefixes.add(suffix);
        }
      }
    }
  }

  // Pass 2: Shared session-ID 8-char suffix propagation across hosts
  if (matchedSessionPrefixes.size > 0) {
    for (const candidate of candidates) {
      if (matchedKeys.has(candidate.key)) continue;
      const dispatchedMsgs = dispatchedByKey.get(candidate.key) ?? [];
      if (!dispatchedMsgs.length) continue;
      const suffixMatch = WORKER_HEX_SUFFIX_RE.exec(candidate.conversation.title.trim());
      if (suffixMatch && matchedSessionPrefixes.has(suffixMatch[1]!.toLowerCase())) {
        matchedKeys.add(candidate.key);
        matchedTurnCountByKey.set(candidate.key, dispatchedMsgs.length);
      }
    }
  }

  const items: DispatchItem[] = [];
  for (const candidate of candidates) {
    if (!matchedKeys.has(candidate.key)) continue;
    const { host, conversation } = candidate;
    const act = host.activity[conversation.id];
    const sig = agentSignal([act]);
    const unreadCount = Object.keys(act?.unread ?? {}).length;
    const attentionCount = Object.keys(act?.attention ?? {}).length;
    let status: DispatchStatus = "done";
    if (attentionCount > 0 || sig.state === "ask") status = "ask";
    else if (sig.state === "working") status = "working";
    else if (sig.state === "failed") status = "failed";
    else if (conversation.archived) status = "archived";
    else if (unreadCount > 0) status = "unread";
    const preview = conversationActivityPreview(act) || (conversation.archived ? "已归档任务" : "等待或已结束");
    const sortAt = conversationSortAt(act, conversation.createdAt);
    items.push({
      ...candidate,
      status,
      unreadCount,
      attentionCount,
      preview,
      sortAt,
      matchedTurns: matchedTurnCountByKey.get(candidate.key) ?? 0,
    });
  }
  items.sort((a, b) => statusPriority(b.status) - statusPriority(a.status) || b.sortAt - a.sortAt);
  return items;
}

export function AutoDispatchOverview({
  currentConversation,
  masterMessages,
  hosts,
  multiHost,
}: {
  currentConversation: Conversation;
  masterMessages: readonly Message[];
  hosts: DispatchHostSource[];
  multiHost: boolean;
}) {
  const locale = useLocale();
  useLocalDay();
  const deleted = useDeletedConversations();
  const [cacheBump, setCacheBump] = useState(0);

  const dispatcherBotIds = useMemo(() => new Set(currentConversation.botIds), [currentConversation.botIds]);

  const candidates = useMemo(
    () => collectCandidates(hosts, currentConversation.id, dispatcherBotIds, deleted),
    [hosts, currentConversation.id, dispatcherBotIds, deleted],
  );

  // Subscribe to history revisions for every candidate worker so live dispatches re-correlate immediately.
  const candidateSubKey = useMemo(
    () => candidates.map(c => c.key).sort().join("|"),
    [candidates],
  );

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const candidate of candidates) {
      unsubs.push(
        candidate.host.connection.subscribeConversationHistory(candidate.conversation.id, () => {
          setCacheBump(value => value + 1);
        }),
      );
    }
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [candidateSubKey]);

  const syncKey = useMemo(() => {
    const parts = candidates.map(c => {
      const rev = c.host.connection.conversationRevision(c.conversation.id);
      const lastAt = c.host.activity[c.conversation.id]?.lastMessageAt ?? 0;
      return `${c.key}:${rev}:${lastAt}`;
    });
    return `${parts.join("|")}#${masterMessages.length}#${cacheBump}`;
  }, [candidates, masterMessages.length, cacheBump]);

  const [workerMessagesByKey, setWorkerMessagesByKey] = useState<Record<string, readonly Message[]>>({});

  useEffect(() => {
    let alive = true;
    const immediate: Record<string, readonly Message[]> = {};
    const pendingReads: Array<Promise<[string, readonly Message[]]>> = [];

    for (const candidate of candidates) {
      const peeked = (candidate.host.connection.cache as { peekMessages?: (id: string) => readonly Message[] | undefined }).peekMessages?.(candidate.conversation.id);
      if (peeked) {
        immediate[candidate.key] = peeked;
      } else {
        pendingReads.push(
          candidate.host.connection.cache
            .messages(candidate.conversation.id)
            .then(msgs => [candidate.key, msgs] as [string, readonly Message[]])
            .catch(() => [candidate.key, []] as [string, readonly Message[]]),
        );
      }
    }

    if (pendingReads.length === 0) {
      setWorkerMessagesByKey(immediate);
      return () => { alive = false; };
    }

    if (Object.keys(immediate).length > 0) {
      setWorkerMessagesByKey(prev => ({ ...prev, ...immediate }));
    }

    void Promise.all(pendingReads).then(entries => {
      if (!alive) return;
      const next: Record<string, readonly Message[]> = { ...immediate };
      for (const [key, msgs] of entries) next[key] = msgs;
      setWorkerMessagesByKey(next);
    });

    return () => { alive = false; };
  }, [syncKey]);

  const allItems = useMemo(
    () => buildScopedDispatchItems(candidates, currentConversation, masterMessages, dispatcherBotIds, workerMessagesByKey),
    [candidates, currentConversation, masterMessages, dispatcherBotIds, workerMessagesByKey],
  );

  const activeCount = useMemo(() => allItems.filter(item => !item.conversation.archived).length, [allItems]);
  const archivedCount = useMemo(() => allItems.filter(item => item.conversation.archived).length, [allItems]);
  const workingCount = useMemo(() => allItems.filter(item => item.status === "working").length, [allItems]);
  const askCount = useMemo(() => allItems.filter(item => item.status === "ask").length, [allItems]);

  const [expanded, setExpanded] = useState(false);
  const [hostFilter, setHostFilter] = useState<string>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [inspectedKey, setInspectedKey] = useState<string>();
  const autoExpandedRef = useRef(false);

  useEffect(() => {
    if (activeCount > 0 && !autoExpandedRef.current) {
      autoExpandedRef.current = true;
      setExpanded(true);
    }
  }, [activeCount]);

  useEffect(() => {
    if (hostFilter !== "all" && !hosts.some(h => h.id === hostFilter)) setHostFilter("all");
  }, [hosts, hostFilter]);

  const visibleItems = useMemo(() => allItems.filter(item => {
    if (hostFilter !== "all" && item.host.id !== hostFilter) return false;
    if (!includeArchived && item.conversation.archived) return false;
    return true;
  }), [allItems, hostFilter, includeArchived]);

  const inspectedItem = useMemo(
    () => inspectedKey ? allItems.find(item => item.key === inspectedKey) : undefined,
    [allItems, inspectedKey],
  );

  const switcherItems = useMemo(() => {
    if (visibleItems.length > 0 && inspectedItem && visibleItems.some(i => i.key === inspectedItem.key)) {
      return visibleItems;
    }
    return allItems;
  }, [visibleItems, allItems, inspectedItem]);

  return <>
    <section className="dispatch-overview" aria-label="本调度任务分发" data-expanded={expanded || undefined}>
      <div className="dispatch-overview-bar">
        <button
          type="button"
          className="dispatch-overview-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? <ChevronDown size={14} aria-hidden="true"/> : <ChevronRight size={14} aria-hidden="true"/>}
          <GitBranch size={14} className="dispatch-overview-icon" aria-hidden="true"/>
          <span className="dispatch-overview-title">本调度任务分发</span>
          <span className="dispatch-count-pill">{activeCount} 个任务</span>
          {workingCount > 0 && <span className="dispatch-count-pill is-working">{workingCount} 执行中</span>}
          {askCount > 0 && <span className="dispatch-count-pill is-ask">{askCount} 待处理</span>}
        </button>
        <div className="dispatch-overview-filters">
          {hosts.length > 1 && allItems.length > 0 && <>
            <button
              type="button"
              className={`dispatch-filter-chip${hostFilter === "all" ? " is-active" : ""}`}
              onClick={() => setHostFilter("all")}
            >全部主机</button>
            {hosts.map(host => (
              <button
                key={host.id}
                type="button"
                className={`dispatch-filter-chip${hostFilter === host.id ? " is-active" : ""}`}
                onClick={() => setHostFilter(host.id)}
              >{host.name}</button>
            ))}
          </>}
          {archivedCount > 0 && (
            <button
              type="button"
              className={`dispatch-filter-chip${includeArchived ? " is-active" : ""}`}
              aria-pressed={includeArchived}
              onClick={() => setIncludeArchived(value => !value)}
            >含已归档 ({archivedCount})</button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="dispatch-overview-body">
          {visibleItems.length > 0 ? (
            <div className="dispatch-card-grid">
              {visibleItems.map(item => (
                <article
                  key={item.key}
                  className={`dispatch-card is-${item.status}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setInspectedKey(item.key)}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setInspectedKey(item.key);
                    }
                  }}
                >
                  <div className="dispatch-card-head">
                    <div className="dispatch-card-agent">
                      <Avatar kind="bot" id={item.botId} name={item.botName} size={22}/>
                      <strong title={item.botName}>{item.botName}</strong>
                      {multiHost && <span className="dispatch-host-pill" title={item.host.name}>{item.host.name}</span>}
                    </div>
                    <span className={`dispatch-status is-${item.status}`}>
                      {item.status === "working" && <i className="dispatch-status-dot" aria-hidden="true"/>}
                      {statusLabel(item.status)}
                    </span>
                  </div>
                  <div className="dispatch-card-title" title={item.conversation.title}>{item.conversation.title}</div>
                  <div className="dispatch-card-preview" title={item.preview}>{item.preview}</div>
                  <div className="dispatch-card-foot">
                    <time>
                      {item.sortAt > 0 ? formatRowTime(item.sortAt, locale) : ""}
                      {item.matchedTurns > 0 ? `${item.sortAt > 0 ? " · " : ""}已派发 ${item.matchedTurns} 次` : ""}
                    </time>
                    <div className="dispatch-card-actions">
                      <button
                        type="button"
                        className="dispatch-card-btn"
                        onClick={event => {
                          event.stopPropagation();
                          setInspectedKey(item.key);
                        }}
                      ><MessageSquareText size={12} aria-hidden="true"/>查看对话</button>
                      <button
                        type="button"
                        className="dispatch-card-btn"
                        title="在主视图打开此会话"
                        onClick={event => {
                          event.stopPropagation();
                          item.host.open(item.conversation.id);
                        }}
                      ><ArrowUpRight size={12} aria-hidden="true"/>前往</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="dispatch-empty">
              {archivedCount > 0 && !includeArchived
                ? `当前无活跃分发任务，还有 ${archivedCount} 个已归档记录可点击右上角查看。`
                : "此调度会话尚未向子 Agent 分发任务；派发后将自动关联对应的详细对话。"}
            </p>
          )}
        </div>
      )}
    </section>
    {inspectedItem && createPortal(
      <SubAgentConversationModal
        item={inspectedItem}
        items={switcherItems}
        multiHost={multiHost}
        selectItem={setInspectedKey}
        close={() => setInspectedKey(undefined)}
      />,
      document.body,
    )}
  </>;
}

function SubAgentConversationModal({
  item,
  items,
  multiHost,
  selectItem,
  close,
}: {
  item: DispatchItem;
  items: DispatchItem[];
  multiHost: boolean;
  selectItem: (key: string) => void;
  close: () => void;
}) {
  const locale = useLocale();
  const connection = item.host.connection;
  const connState = useSyncExternalStore(notify => connection.subscribe(notify), () => connection.state);
  const { messages, ready, failed, retry } = useConversationMessages(connection, item.conversation.id, true, true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const scrolledKeyRef = useRef<string>("");

  const hostBots = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const bot of connState.dispatchWorkers ?? []) map.set(bot.id, { id: bot.id, name: bot.name });
    for (const bot of connState.bots) map.set(bot.id, { id: bot.id, name: bot.name });
    for (const bot of item.host.bots) map.set(bot.id, { id: bot.id, name: bot.name });
    return [...map.values()];
  }, [connState.bots, connState.dispatchWorkers, item.host.bots]);

  const botNameById = useMemo(() => new Map(hostBots.map(bot => [bot.id, bot.name])), [hostBots]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  useEffect(() => {
    if (!ready) return;
    const node = scrollRef.current;
    if (!node) return;
    if (scrolledKeyRef.current !== item.key) {
      scrolledKeyRef.current = item.key;
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          setShowJumpBottom(false);
        }
      });
    }
  }, [item.key, ready, messages.length]);

  useEffect(() => {
    setSendError("");
    setDraft("");
  }, [item.key]);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    setShowJumpBottom(distance > 140);
  };

  const scrollToBottom = () => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
    setShowJumpBottom(false);
  };

  const canReply = !item.conversation.archived && connState.status === "online" && !connection.isReadOnly;

  const sendReply = async () => {
    const text = draft.trim();
    if (!text || !canReply || sending) return;
    setSending(true);
    setSendError("");
    try {
      await connection.send({
        v: 1,
        type: "message.send",
        clientMsgId: `client_${crypto.randomUUID()}`,
        conversationId: item.conversation.id,
        text,
        attachments: [],
        mentions: item.conversation.botIds,
      });
      setDraft("");
      requestAnimationFrame(scrollToBottom);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "发送失败，请重试。");
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="dispatch-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${item.botName} 详细对话`}
      onMouseDown={event => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="dispatch-modal">
        {items.length > 1 && (
          <nav className="dispatch-switcher" aria-label="切换子 Agent">
            {items.map(candidate => (
              <button
                key={candidate.key}
                type="button"
                className={`dispatch-switcher-pill${candidate.key === item.key ? " is-active" : ""}`}
                onClick={() => selectItem(candidate.key)}
              >
                <Avatar kind="bot" id={candidate.botId} name={candidate.botName} size={18}/>
                <span className="dispatch-switcher-name">{candidate.botName}</span>
                {multiHost && <span className="dispatch-switcher-host">{candidate.host.name}</span>}
                <i className={`dispatch-switcher-dot is-${candidate.status}`} aria-hidden="true"/>
              </button>
            ))}
          </nav>
        )}

        <header className="dispatch-modal-header">
          <div className="dispatch-modal-identity">
            <Avatar kind="bot" id={item.botId} name={item.botName} size={28}/>
            <div className="dispatch-modal-heading">
              <div className="dispatch-modal-title-row">
                <strong>{item.botName}</strong>
                {multiHost && <span className="dispatch-host-pill">{item.host.name}</span>}
                <span className={`dispatch-status is-${item.status}`}>
                  {item.status === "working" && <i className="dispatch-status-dot" aria-hidden="true"/>}
                  {statusLabel(item.status)}
                </span>
              </div>
              <p className="dispatch-modal-subtitle" title={item.conversation.title}>
                {item.conversation.title} · {ready ? `${messages.length} 条消息` : "加载中…"}
              </p>
            </div>
          </div>
          <div className="dispatch-modal-actions">
            <button
              type="button"
              className="dispatch-modal-open"
              onClick={() => {
                close();
                item.host.open(item.conversation.id);
              }}
            ><ArrowUpRight size={14} aria-hidden="true"/>在主视图打开</button>
            <button
              type="button"
              className="icon-button dispatch-modal-close"
              aria-label="关闭详细对话"
              onClick={close}
            ><X size={18} aria-hidden="true"/></button>
          </div>
        </header>

        <div ref={scrollRef} className="dispatch-detail-body" onScroll={onScroll}>
          {failed ? (
            <div className="dispatch-detail-state" role="alert">
              <p>无法加载此会话的消息记录。</p>
              <button type="button" onClick={retry}>重试</button>
            </div>
          ) : !ready ? (
            <div className="dispatch-detail-state" role="status">
              <LoaderCircle size={16} className="spin" aria-hidden="true"/>
              <span>正在加载对话记录…</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="dispatch-detail-state" role="status">
              <span>{connState.status === "online" ? "此任务会话暂时没有消息记录。" : "主机离线，本地暂无缓存消息。"}</span>
            </div>
          ) : (
            <BotReferences bots={hostBots}>
              <RuntimeHostActiveContext.Provider value={true}>
                <div className="dispatch-message-list">
                  {messages.map(msg => {
                    const isUser = msg.authorType === "user";
                    const authorLabel = isUser
                      ? "调度指令 / 我"
                      : (botNameById.get(msg.authorId) ?? item.botName);
                    return (
                      <article
                        key={msg.id}
                        className={`dispatch-msg${isUser ? " is-user" : " is-bot"}`}
                      >
                        <div className="dispatch-msg-meta">
                          {!isUser && <Avatar kind="bot" id={msg.authorId || item.botId} name={authorLabel} size={18}/>}
                          <strong>{authorLabel}</strong>
                          <time>{formatMessageTime(msg.createdAt, locale, true)}</time>
                          {msg.status === "streaming" && <span className="dispatch-msg-streaming">生成中…</span>}
                          {msg.status === "error" && <span className="dispatch-msg-error">执行异常</span>}
                        </div>
                        <div className="dispatch-msg-content">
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
            <button type="button" className="dispatch-jump-bottom" onClick={scrollToBottom}>
              <ArrowDown size={13} aria-hidden="true"/>回到底部
            </button>
          )}
        </div>

        <footer className="dispatch-modal-footer">
          {sendError && <p className="dispatch-send-error" role="alert">{sendError}</p>}
          {canReply ? (
            <form
              className="dispatch-reply-form"
              onSubmit={event => {
                event.preventDefault();
                void sendReply();
              }}
            >
              <input
                type="text"
                placeholder={`向 ${item.botName} 补充指令…`}
                value={draft}
                disabled={sending}
                onChange={event => setDraft(event.target.value)}
              />
              <button type="submit" className="primary dispatch-send-btn" disabled={sending || !draft.trim()}>
                {sending ? <LoaderCircle size={14} className="spin" aria-hidden="true"/> : <Send size={14} aria-hidden="true"/>}
                <span>发送</span>
              </button>
            </form>
          ) : (
            <p className="dispatch-readonly-note">
              {item.conversation.archived ? "此分发任务已归档，当前为只读历史记录" : "主机离线，仅展示本地缓存记录"}
            </p>
          )}
        </footer>
      </div>
    </div>
  );
}
