import { useSyncExternalStore } from "react";
import { clearMessageHistory } from "../../src/client-protocol/clear-messages-operation.js";
import type { Conversation } from "../../src/client-protocol/index.js";
import type { HubConnection } from "./connection.js";
import { HubHttpError } from "./http-error.js";

const STORAGE_KEY = "polaris.deletedConversations.v1";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedSet: ReadonlySet<string> = new Set();

export function deletedConversationKey(hubKey: string | undefined, conversationId: string): string {
  return `${hubKey ?? ""}:${conversationId}`;
}

function readDeletedSet(): ReadonlySet<string> {
  if (typeof localStorage === "undefined") return cachedSet;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return cachedSet;
  }
  if (raw === cachedRaw) return cachedSet;
  cachedRaw = raw;
  if (!raw) {
    cachedSet = new Set();
    return cachedSet;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedSet = new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0));
    } else {
      cachedSet = new Set();
    }
  } catch {
    cachedSet = new Set();
  }
  return cachedSet;
}

function emit(): void {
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

export function markConversationDeleted(hubKey: string | undefined, conversationId: string): void {
  const key = deletedConversationKey(hubKey, conversationId);
  const next = new Set(readDeletedSet());
  next.add(key);
  const raw = JSON.stringify([...next]);
  cachedRaw = raw;
  cachedSet = next;
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    /* ignore storage quota or privacy-mode errors; keep in-memory state */
  }
  emit();
}

export function isConversationDeleted(hubKey: string | undefined, conversationId: string): boolean {
  return readDeletedSet().has(deletedConversationKey(hubKey, conversationId));
}

export function useDeletedConversations(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, readDeletedSet, () => cachedSet);
}

/**
 * Permanently deletes a conversation by:
 * 1) wiping all message history via the Hub's clear-messages protocol (when available),
 * 2) archiving it out of the active conversation list on all devices, and
 * 3) recording it in the local permanently-deleted set so it never appears under "已归档对话".
 */
export async function permanentlyDeleteConversation(
  connection: HubConnection,
  conversation: Conversation,
  onProgress?: (status: string) => void,
): Promise<void> {
  if (connection.state.status !== "online") {
    throw new Error("连接恢复后即可操作");
  }
  if (connection.isReadOnly) {
    throw new Error("当前连接为只读模式，无法彻底删除对话。");
  }
  if (connection.state.user?.id !== conversation.ownerId) {
    throw new Error("仅对话创建者可彻底删除此对话。");
  }

  if (connection.state.messageClearAvailable && !connection.state.syncProgress) {
    onProgress?.("正在统计历史记录…");
    let plan;
    try {
      plan = await connection.planClearMessages(conversation.id);
    } catch (error) {
      throw error instanceof Error ? error : new Error("无法统计聊天记录，请检查连接后重试。");
    }
    if (plan.count > 0) {
      onProgress?.(`正在清理 ${plan.count} 条历史记录…`);
      try {
        await clearMessageHistory(
          plan,
          throughId => connection.clearMessagesBatch(conversation.id, throughId),
          async result => {
            await connection.confirmHistoryClear(conversation.id, result.seq);
            onProgress?.(`已清理 ${plan.count - result.remaining} / ${plan.count} 条记录…`);
          },
        );
      } catch (cause) {
        if (cause instanceof HubHttpError && cause.code === "message_clear_active") {
          throw new Error("此对话存在运行中的任务、待回答问题或待审批项，请先停止或处理后再彻底删除。");
        }
        throw new Error("清理历史记录未完成，请稍后重试。");
      }
    }
  }

  if (!conversation.archived) {
    onProgress?.("正在移除会话…");
    await connection.send({ v: 1, type: "conversation.archive", conversationId: conversation.id, archived: true });
    const deadline = Date.now() + 20_000;
    let confirmed = false;
    while (Date.now() < deadline) {
      const saved = (await connection.cache.conversations()).find(value => value.id === conversation.id);
      if (saved?.archived) {
        confirmed = true;
        break;
      }
      if (connection.state.status !== "online") throw new Error("连接恢复后即可操作");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!confirmed) throw new Error("未能确认操作结果，请核对最新状态后再试。");
  }

  markConversationDeleted(connection.identity.hubPublicKey, conversation.id);
}
