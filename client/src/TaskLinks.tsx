import { useEffect, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import type { TaskState } from "../../src/superagent/types.js";
import {
  writableHost,
  type SuperAgentHostSource as Host,
  type SuperAgentTicket as Ticket,
} from "./superagent-store.js";
import { states } from "./PolarisTasks.js";
import { pollVisible } from "./visible-poll.js";
import { deletedConversationKey, useDeletedConversations } from "./deleted-conversations.js";

type Links = {
  links: { conversationId: string; rootId: string }[];
  current?: {
    id: string;
    state: TaskState;
    needsAcceptance: number;
    botName: string | null;
    updatedAt: number;
  };
};

export function matchesHost(host: Host, ticket: Ticket) {
  const binding = ticket.submission;
  return (
    !!binding &&
    host.id === binding.hostId &&
    host.connection.identity.hubPublicKey === binding.hub &&
    host.connection.state.user?.id === binding.owner &&
    writableHost(host)
  );
}

export function useTaskLinks(hosts: Host[], active: boolean, latest?: Ticket) {
  const live = useRef(hosts);
  live.current = hosts;
  const key = JSON.stringify([
    latest?.taskId,
    ...hosts
      .filter(writableHost)
      .map((h) => [
        h.id,
        h.connection.identity.hubPublicKey,
        h.connection.state.user?.id,
        h.conversations.length,
      ]),
  ]);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    byHost: Map<string, Map<string, string>>;
    current?: Links["current"];
  }>();
  useEffect(() => {
    if (!active) return;
    return pollVisible(async (signal) => {
      const byHost = new Map<string, Map<string, string>>();
      let current: Links["current"];
      await Promise.all(
        live.current.filter(writableHost).map(async (host) => {
          const focus = latest && matchesHost(host, latest) ? latest.taskId : undefined;
          try {
            const data = await host.connection.superAgentRequest<Links>(
              "conversations" + (focus ? "?focus=" + encodeURIComponent(focus) : ""),
              undefined,
              "GET",
              signal,
            );
            if (data.current?.id === focus && focus) current = data.current;
            const ids = new Map<string, string>();
            for (const row of data.links)
              if (!ids.has(row.conversationId)) ids.set(row.conversationId, row.rootId);
            byHost.set(host.id, ids);
          } catch {
            // A host without this endpoint has no verified task links.
          }
        }),
      );
      if (!signal.aborted) setSnapshot({ key, byHost, current });
    }, 12000);
  }, [active, key, latest]);
  return key === snapshot?.key ? snapshot : undefined;
}

export function RecentStatus({ current }: { current?: Links["current"] }) {
  if (!current) return null;
  return (
    <span className="sa-current">
      {current.botName && <span>{current.botName} · </span>}
      {current.needsAcceptance ? "待验收" : states[current.state]}
    </span>
  );
}

// Opening an existing dispatcher or preparing a blank conversation never
// sends the goal. The owner decides what to share in the conversation.
export function DispatcherShortcut({
  hosts,
  open,
  fail,
}: {
  hosts: Host[];
  open: (hostId: string, id: string) => void;
  fail: (message: string) => void;
}) {
  const deleted = useDeletedConversations();
  const [selected, choose] = useState("");
  const [opening, setOpening] = useState(false);
  const currentHosts = useRef(hosts);
  currentHosts.current = hosts;
  const pending = useRef(new Map<string, string>());
  const candidates = hosts
    .filter((h) => writableHost(h) && h.connection.state.dispatchAvailable)
    .flatMap((host) =>
      host.connection.state.bots
        .filter((b) => b.role === "dispatcher" && !b.deletedAt)
        .map((bot) => ({
          bot,
          host,
          key: JSON.stringify([
            host.id,
            host.connection.identity.hubPublicKey,
            host.connection.state.user?.id,
            bot.id,
          ]),
        })),
    );
  const target = candidates.find((c) => c.key === selected) ?? candidates[0];
  if (!target) return null;
  const { host, bot, key } = target;
  const existing = host.conversations
    .filter(
      (c) =>
        c.type === "direct" &&
        !c.archived &&
        !c.ticket &&
        c.botIds.length === 1 &&
        c.botIds[0] === bot.id &&
        !deleted.has(deletedConversationKey(host.connection.identity.hubPublicKey, c.id)),
    )
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  const discuss = async () => {
    if (opening) return;
    if (existing) {
      open(host.id, existing.id);
      return;
    }
    setOpening(true);
    const clientActionId = pending.current.get(key) ?? "lead_" + crypto.randomUUID();
    pending.current.set(key, clientActionId);
    const hub = host.connection.identity.hubPublicKey;
    const owner = host.connection.state.user?.id;
    try {
      const conversation = await host.connection.createConversation({
        v: 1,
        type: "conversation.create",
        conversationType: "direct",
        title: ("与 " + bot.name + " 讨论").slice(0, 256),
        clientActionId,
        botIds: [bot.id],
        titleFromFirstPrompt: true,
      });
      if (
        !currentHosts.current.some((h) => h.id === host.id && h.connection === host.connection) ||
        !writableHost(host) ||
        hub !== host.connection.identity.hubPublicKey ||
        owner !== host.connection.state.user?.id
      ) {
        fail("主机连接已变化，请在原主机核对会话。");
        return;
      }
      pending.current.delete(key);
      open(host.id, conversation.id);
    } catch {
      fail("暂时无法打开负责人会话，重试会沿用原请求。");
    } finally {
      setOpening(false);
    }
  };
  return (
    <div className="sa-lead">
      {candidates.length > 1 && (
        <select
          className="sa-target-select"
          aria-label="选择调度负责人"
          value={key}
          disabled={opening}
          onChange={(e) => choose(e.target.value)}
        >
          {candidates.map((c) => (
            <option key={c.key} value={c.key}>
              {c.bot.name} · {c.host.name}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className="sa-btn"
        disabled={opening || (!existing && !bot.online)}
        onClick={() => void discuss()}
        title={"打开 " + host.name + " 的调度会话，目标由你决定是否发送"}
      >
        <MessagesSquare size={15} />
        {opening ? "正在打开…" : "与 " + bot.name + " 讨论"}
      </button>
    </div>
  );
}
