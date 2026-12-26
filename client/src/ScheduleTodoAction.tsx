import { useState } from "react";
import { CircleCheck, CirclePlus } from "lucide-react";
import { scheduleTodoReceiptSchema, scheduleTodoSchema, type ScheduleAnswer } from "../../src/client-protocol/schedules.js";
import type { HubConnection } from "./connection.js";
import { t } from "./i18n.js";

type Props = {
  answer: ScheduleAnswer;
  title: string;
  botId: string;
  reader: HubConnection;
  openTask?: (id: string) => void;
  initialDraft?: string;
  recheck: (draft: string, version: number) => void;
};

/** A one-time save of the visible reply. The Hub checks the source again
 * before it writes the notes, including on a retry from a second device. */
export function ScheduleTodoAction({ answer, title, botId, reader, openTask, initialDraft, recheck }: Props) {
  const [draft, setDraft] = useState(initialDraft);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(answer.todo?.taskId);
  const { todo, messageId, jobId } = answer;
  if (answer.text.length > 4000) return <p>{t("结果超过 4000 字，请复制需要的部分另建待办。")}</p>;
  if (!todo) return null;
  if (todo.removed) return <span className="schedule-saved">{t("此待办已移除")}</span>;
  if (saved) return openTask
    ? <button type="button" onClick={() => openTask(saved)}><CircleCheck size={15} aria-hidden="true"/>{t("查看待办")}</button>
    : <span className="schedule-saved" role="status">{t("已加入待办")}</span>;
  if (draft === undefined) return <button type="button" onClick={() => {
    setDraft(title.replace(/\s+/g, " ").trim());
    setFailed(false);
  }}><CirclePlus size={15} aria-hidden="true"/>{t("加入待办")}</button>;

  const input = scheduleTodoSchema.safeParse({ action: "todo", messageId, version: todo.version, title: draft });
  const submit = async () => {
    if (pending || failed || !input.success) return;
    setPending(true);
    try {
      const result = scheduleTodoReceiptSchema.parse(await reader.http(`/api/bots/${botId}/schedules/${jobId}/result`, {
        method: "POST", body: JSON.stringify(input.data),
      }));
      if (result.jobId !== jobId || result.messageId !== messageId) throw Error();
      setSaved(result.taskId);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  return <form className="schedule-todo" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label>{t("待办标题")}
      <input autoFocus maxLength={200} value={draft} readOnly={pending || failed}
        onChange={e => setDraft(e.currentTarget.value)} />
    </label>
    <p>{t("这份回复会存入个人备注，删除原消息后仍会保留。不会自动派发。")}</p>
    {failed && <p role="alert" className="error-text">{t("未能确认保存结果，请先核对是否已加入待办。")}</p>}
    <div className="schedule-actions">
      <button type="button" disabled={pending} onClick={() => setDraft(undefined)}>{t("取消")}</button>
      {failed
        ? <button type="button" className="primary" onClick={() => recheck(draft, todo.version)}>{t("重新核对")}</button>
        : <button type="submit" className="primary" disabled={pending || !input.success}>{pending ? t("正在保存…") : t("保存待办")}</button>}
    </div>
  </form>;
}
