import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { CreationDialog } from "./CreationDialog.js";
import { ExplanationList } from "./ExplanationList.js";
import { permanentlyDeleteConversation } from "./deleted-conversations.js";
import { t, useLocale } from "./i18n.js";
import { routeDiagnosisMessage } from "./route-diagnostics.js";
import type { HubConnection } from "./connection.js";
import type { Conversation } from "../../src/client-protocol/index.js";

export function archiveLabel(conversation: Conversation) {
  return conversation.parentId ? t("归档话题") : conversation.type === "group" ? t("归档群组") : t("归档对话");
}

/** Archive hides a conversation recoverably; delete permanently clears history and removes it from both lists. */
export function RemoveConversation({ connection, conversation, close, removed, returnFocus, mode = "archive" }: {
  connection: HubConnection; conversation: Conversation; mode?: "archive" | "delete"; close: () => void;
  removed: () => void; returnFocus: RefObject<HTMLElement | null>;
}) {
  useLocale();
  const state = useSyncExternalStore(notify => connection.subscribe(notify), () => connection.state);
  const allowed = state.status === "online" && !connection.isReadOnly && state.user?.id === conversation.ownerId;
  const topic = !!conversation.parentId;
  const isDelete = mode === "delete";
  const label = isDelete
    ? (topic ? "彻底删除话题" : conversation.type === "group" ? "彻底删除群组" : "彻底删除对话")
    : archiveLabel(conversation);
  const closeLabel = isDelete ? `关闭${label}` : t("关闭归档确认");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [progress, setProgress] = useState("");
  const alive = useRef(false), saving = useRef(false), cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const submit = async () => {
    if (!allowed || saving.current) return;
    saving.current = true; setBusy(true); setError(""); setProgress("");
    try {
      if (isDelete) {
        await permanentlyDeleteConversation(connection, conversation, status => {
          if (alive.current) setProgress(status);
        });
        if (alive.current) removed();
        return;
      }
      await connection.send({ v: 1, type: "conversation.archive", conversationId: conversation.id, archived: true });
      const deadline = Date.now() + 20_000;
      while (alive.current) {
        const saved = (await connection.cache.conversations()).find(value => value.id === conversation.id);
        if (!alive.current) return;
        if (saved?.archived) { removed(); return; }
        if (connection.state.status !== "online") throw new Error(t("连接恢复后即可操作"));
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (alive.current) throw new Error(t("未能确认操作结果，请核对最新状态后再试。"));
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : t("操作失败")); }
    finally { saving.current = false; if (alive.current) { setBusy(false); setProgress(""); } }
  };
  return <CreationDialog title={label} className="confirmation-dialog" closeLabel={closeLabel} close={close} busy={busy} returnFocus={returnFocus} initialFocus={cancel}>
    <h3 className="confirmation-subject">{conversation.title}</h3>
    <p className="confirmation-lead">
      {isDelete
        ? "永久清空此对话的聊天记录并将其彻底移除，删除后无法恢复。"
        : topic
          ? t("归档后其他话题和群组保持不变。")
          : t("归档后从会话列表隐藏，聊天记录和文件仍会保留。")}
    </p>
    <ExplanationList items={isDelete ? [
      ...(conversation.type === "group" && !topic ? [{ label: "群内话题", description: "一并从所有设备移除，无法恢复。" }] : []),
      { label: "不可恢复", description: "不会进入「已归档对话」，操作后无法撤销。" },
      { label: "清空记录", description: "永久删除此对话在你所有设备上的历史聊天记录。" },
      { label: "不影响 Bot", description: "Bot 本身、工作区文件和长期记忆仍会保留。" },
    ] : [
      ...(conversation.type === "group" && !topic ? [{ label: t("群内话题"), description: t("一并隐藏，恢复群组后重新显示。") }] : []),
      { label: t("可恢复"), description: topic ? t("在群组「全部话题 → 已归档」中恢复。") : t("在「我的 / 工作台 → 已归档对话」中恢复。") },
      { label: t("运行任务"), description: t("继续执行，不会停止。") },
    ]}/>
    {busy && progress && <p className="muted" role="status">{progress}</p>}
    {!allowed && <p className="muted" role="status">{state.status !== "online" ? t("连接恢复后即可操作") : connection.isReadOnly ? t("当前连接为只读模式，无法操作。") : isDelete ? t("仅对话创建者可修改或删除此对话。") : t("仅创建者可以重命名或归档。")}</p>}
    {(error || (state.routeDiagnosis ? routeDiagnosisMessage(state.routeDiagnosis) : state.error)) && <p className="error-text" role="alert">{error || (state.routeDiagnosis ? routeDiagnosisMessage(state.routeDiagnosis) : state.error)}</p>}
    <div className="confirmation-actions">
      <button ref={cancel} disabled={busy} onClick={close}>{t("取消")}</button>
      <button className={isDelete ? "text-danger" : "primary"} disabled={busy || !allowed} onClick={() => { void submit(); }}>
        {busy ? (isDelete ? "正在彻底删除…" : t("正在归档…")) : label}
      </button>
    </div>
  </CreationDialog>;
}
