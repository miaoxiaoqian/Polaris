import { useEffect, useState } from "react";
import { CalendarDays, NotebookPen, Pencil, X } from "lucide-react";
import { deadlineParts, displayDeadline, dueAt, localDay, toDeadline } from "../../src/task-deadline.js";
import type { HubConnection } from "./connection.js";
import {
  compareTaskEdit,
  ended,
  startTaskEdit,
  type TaskItem as Item,
  type TaskEdit as Edit,
  type TaskFields as Fields,
} from "./task-edit.js";

// Preview strings are for list rendering only. Do not pass one to editing,
// copying or delegation, even when a late request resolves after a row change.
export function useTaskFields(connection: HubConnection, summary?: Item) {
  const id = summary?.more_content || summary?.more_notes ? summary.id : undefined;
  const revision = summary?.revision;
  const [attempt, retry] = useState(0);
  const [full, setFull] = useState<Awaited<ReturnType<HubConnection["taskFields"]>>>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    fail(false);
    void connection
      .taskFields(id, ctrl.signal)
      .then((row) => {
        if (ctrl.signal.aborted) return;
        if (row.id !== id || row.revision !== revision) fail(true);
        else setFull(row);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) fail(true);
      });
    return () => ctrl.abort();
  }, [connection, id, revision, attempt]);
  if (!id || !summary) return { item: summary };
  if (!full || full.id !== id || full.revision !== revision) {
    return { item: summary, pending: true, failed, retry: () => retry((v) => v + 1) };
  }
  const item: Item = { ...summary, notes: full.notes, more_notes: 0, more_content: 0 };
  if (!summary.task_state) {
    item.text = full.text;
    item.criteria = full.criteria;
    item.result = full.result;
  }
  return { item };
}

// Plain Enter stays a new line in notes and acceptance criteria. The title
// already handles its own quick submission and IME candidate selection.
export function submitTaskShortcut(event: React.KeyboardEvent<HTMLFormElement>) {
  if (
    event.defaultPrevented ||
    event.key !== "Enter" ||
    !(event.metaKey || event.ctrlKey) ||
    event.altKey ||
    event.shiftKey ||
    !(event.target instanceof HTMLTextAreaElement) ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229
  )
    return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.requestSubmit();
}

export function DeadlineFields({
  value,
  change,
  now,
}: {
  value: string;
  change: (value: string) => void;
  now: number;
}) {
  const { day, time } = deadlineParts(value);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return (
    <div className="tt-date-edit">
      <span>
        <CalendarDays size={15} />
        截止时间
      </span>
      <div>
        <input
          type="date"
          aria-label="截止日期"
          max="9999-12-31"
          value={day}
          onChange={(e) => change(toDeadline(e.target.value, time))}
        />
        {day && (
          <input
            type="time"
            aria-label="截止时刻"
            value={time}
            onChange={(e) => change(toDeadline(day, e.target.value))}
          />
        )}
        {!day && (
          <>
            <button type="button" onClick={() => change(localDay(new Date(now)))}>
              今天
            </button>
            <button type="button" onClick={() => change(localDay(tomorrow))}>
              明天
            </button>
          </>
        )}
        {day && (
          <button type="button" aria-label="清除截止时间" onClick={() => change("")}>
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
export function Deadline({ item, now }: { item: Item; now: number }) {
  if (!item.deadline) return null;
  const { day, time } = deadlineParts(item.deadline);
  const overdue = !ended(item) && dueAt(item.deadline) < now;
  return (
    <time
      className="tt-due"
      dateTime={item.deadline}
      data-overdue={overdue}
      data-today={!ended(item) && day === localDay(new Date(now))}
      title={day + " " + time}
    >
      <CalendarDays size={14} />
      {overdue && "逾期 · "}
      {displayDeadline(item.deadline, now)}
    </time>
  );
}

export function Requirements({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <details className="tt-more">
      <summary>Agent 验收要求{value.trim() && " · 已填"}</summary>
      <textarea
        className="tt-notes"
        aria-label="验收要求"
        maxLength={2000}
        value={value}
        onChange={(e) => change(e.target.value)}
        placeholder="指派时发给 Agent，例如附上测试结果"
      />
    </details>
  );
}

export function NoteFields({
  item,
  working,
  now,
  edit: draft,
  update,
  save,
}: {
  item: Item;
  working: boolean;
  now: number;
  edit?: Edit;
  update: (edit?: Edit) => void;
  save: (fields: Edit) => Promise<boolean>;
}) {
  const notes = item.notes ?? "";
  const personal = !item.task_state && item.state === "queued";
  const editableTitle = item.source === "manual" && personal;
  const revision = item.revision ?? 0;
  const fields = { text: item.text, deadline: item.deadline ?? "", notes, criteria: item.criteria ?? "" };
  const begin = () => update(startTaskEdit(fields, revision));
  const locked =
    !!draft && !personal && (draft.text !== draft.base.text || draft.criteria !== draft.base.criteria);
  const changed = !!draft && (draft.revision !== revision || locked);
  const comparison = changed ? compareTaskEdit(draft, fields, revision) : undefined;
  const conflicts = comparison?.conflicts ?? [];
  const stale = changed && (!!conflicts.length || locked);
  const edit = comparison?.mine ?? draft;
  const [saving, setSaving] = useState(false);
  if (!edit)
    return (
      <section className="tt-note-block">
        <div className="tt-note-line">
          {item.deadline ? (
            <Deadline item={item} now={now} />
          ) : (
            <span>
              <CalendarDays size={15} />
              无截止时间
            </span>
          )}
          <button type="button" className="tt-quiet" disabled={working} onClick={begin}>
            <Pencil size={13} />
            编辑
          </button>
        </div>
        {notes ? (
          <div className="tt-note" dir="auto">
            {notes}
          </div>
        ) : (
          <button type="button" className="tt-quiet tt-note-add" disabled={working} onClick={begin}>
            <NotebookPen size={15} />
            添加备注
          </button>
        )}
      </section>
    );
  const setField = (patch: Partial<Fields>) => update({ ...((stale && draft) || edit), ...patch });
  return (
    <form
      className="tt-note-block"
      onKeyDown={submitTaskShortcut}
      onSubmit={(event) => {
        event.preventDefault();
        if (working || saving || stale || !edit.text.trim()) return;
        setSaving(true);
        void save(edit)
          .then((ok) => {
            if (ok) update();
          })
          .finally(() => setSaving(false));
      }}
    >
      <fieldset disabled={saving}>
        {editableTitle && (
          <label>
            任务名称
            <textarea
              className="tt-title-field"
              rows={2}
              aria-label="任务名称"
              value={edit.text}
              maxLength={4000}
              required
              onChange={(e) => setField({ text: e.target.value })}
            />
          </label>
        )}
        <DeadlineFields value={edit.deadline} change={(deadline) => setField({ deadline })} now={now} />
        <label>
          备注
          <textarea
            aria-label="详细备注"
            className="tt-notes"
            autoFocus
            maxLength={4000}
            placeholder="补充背景、链接或检查清单"
            value={edit.notes}
            onChange={(e) => setField({ notes: e.target.value })}
          />
        </label>
        <small>备注保存在任务中，不会发给 Agent。</small>
        {personal && <Requirements value={edit.criteria} change={(criteria) => setField({ criteria })} />}
        {changed && !stale && <p role="status">已合并另一端的更改，请核对后保存。</p>}
        {stale && comparison && (
          <div className="tt-conflict">
            <p role="alert">
              {locked
                ? "任务状态已更新，名称和验收要求无法再修改。"
                : "另一端也修改了相同的内容。请选择要保留的版本。"}
            </p>
            {locked && draft.text !== draft.base.text && <div>未保存的名称 · {draft.text}</div>}
            {locked && draft.criteria !== draft.base.criteria && (
              <div>未保存的验收要求 · {draft.criteria}</div>
            )}
            {conflicts.map((key) => (
              <div key={key} dir="auto">
                另一端的
                {key === "text"
                  ? "任务名称"
                  : key === "deadline"
                    ? "截止时间"
                    : key === "criteria"
                      ? "验收要求"
                      : "备注"}{" "}
                ·{" "}
                {key === "deadline" && fields[key]
                  ? displayDeadline(fields[key], now)
                  : fields[key] || "已清空"}
              </div>
            ))}
            <div className="tt-actions">
              {locked ? (
                <button
                  type="button"
                  onClick={() =>
                    update({
                      ...draft,
                      text: fields.text,
                      criteria: fields.criteria,
                      base: { ...draft.base, text: fields.text, criteria: fields.criteria },
                    })
                  }
                >
                  只保留时间和备注
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => update(comparison.theirs)}>
                    采用另一端修改
                  </button>
                  <button type="button" onClick={() => update(comparison.mine)}>
                    保留我的修改
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        <div className="tt-actions">
          <button type="button" onClick={() => update()}>
            取消
          </button>
          <button
            className="tt-main"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            title="保存 · Ctrl / ⌘ + Enter"
            disabled={working || stale || !edit.text.trim()}
          >
            保存
          </button>
        </div>
      </fieldset>
    </form>
  );
}
