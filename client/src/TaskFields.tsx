import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, NotebookPen, Pencil, Tag, X } from "lucide-react";
import { deadlineParts, displayDeadline, dueAt, localDay, toDeadline } from "../../src/task-deadline.js";
import type { HubConnection } from "./connection.js";
import { categoryInput, fillRecoveredFields } from "./task-drafts.js";
import { useBackAction } from "./back-navigation.js";
import { TaskMemo, TaskNoteEditor, type ChecklistChange } from "./TaskChecklist.js";
import {
  compareTaskEdit,
  editedField,
  ended,
  hasPersonalTitle,
  reviseTaskEdit,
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
  const cached = !!id && full?.id === id && full.revision === revision;
  useEffect(() => {
    if (cached) return;
    setFull(undefined);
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
  }, [connection, id, revision, attempt, cached]);
  if (!id || !summary) return { item: summary };
  if (!full || full.id !== id || full.revision !== revision) {
    return { item: summary, pending: true, failed, retry: () => retry((v) => v + 1) };
  }
  const item: Item = {
    ...summary,
    category: full.category ?? summary.category,
    notes: full.notes,
    more_notes: 0,
    more_content: 0,
  };
  if (!summary.task_state) {
    item.text = full.text;
    item.criteria = full.criteria;
    item.result = full.result;
  }
  // A confirmed marker change updates the full note and preview together.
  // Keep the scroll position, even when checking the last row of a long list.
  const accept = (notes: string, next: number) => {
    setFull((row) => row?.id === id && row.revision === revision ? { ...row, notes, revision: next } : row);
  };
  return { item, accept };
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
  compact = false,
}: {
  value: string;
  change: (value: string) => void;
  now: number;
  compact?: boolean;
}) {
  const [invalid, setInvalid] = useState<{ day: string; time: string }>();
  const { day, time } = invalid ?? deadlineParts(value);
  const clock = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const error = invalid ? `本地时区当天没有 ${time}，请调整日期或时刻。` : "";
  useLayoutEffect(() => {
    clock.current?.setCustomValidity(error);
  }, [error]);
  const choose = (day: string, time: string) => {
    const deadline = toDeadline(day, time);
    if (day && time && !deadline) {
      // Keep both inputs editable without replacing the last valid draft.
      setInvalid({ day, time });
      return;
    }
    setInvalid(undefined);
    change(deadline);
  };
  const today = new Date(now);
  const nextMonday = 8 - (today.getDay() || 7);
  const shortcuts = [
    ["今天", 0],
    ["明天", 1],
    ["下周一", nextMonday],
  ] as const;
  return (
    <div className="tt-date-edit">
      {!compact && (
        <span>
          <CalendarDays size={15} />
          截止时间
        </span>
      )}
      <div className="tt-date-shortcuts">
        {shortcuts.map(([label, offset]) => {
          const date = new Date(now);
          date.setDate(date.getDate() + offset);
          const target = localDay(date);
          return (
            <button
              key={label}
              type="button"
              title={target}
              aria-pressed={target === day}
              onClick={() => choose(target, time)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="tt-date-inputs">
        <input
          type="date"
          aria-label="截止日期"
          min="0001-01-01"
          max="9999-12-31"
          value={day}
          onChange={(e) => choose(e.target.value, time)}
        />
        <input
          type="time"
          ref={clock}
          aria-label="截止时刻"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? errorId : undefined}
          title="不填时刻则为全天"
          disabled={!day}
          value={time}
          onChange={(e) => choose(day, e.target.value)}
        />
        {day && !compact && (
          <button type="button" aria-label="清除截止时间" title="清除截止时间" onClick={() => choose("", "")}>
            <X size={14} />
          </button>
        )}
      </div>
      {invalid && (
        <p id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// The user is editing the date on the row they opened. Keep that revision
// until they close it or explicitly load an updated version.
export function DeadlineDialog({
  item,
  now,
  latest,
  reload,
  busy,
  blocked,
  save,
  close,
}: {
  item: Item;
  now: number;
  latest?: Item;
  reload: (item: Item) => void;
  busy: boolean;
  blocked: boolean;
  save: (deadline: string) => Promise<boolean>;
  close: () => void;
}) {
  const popup = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const original = item.deadline ?? "";
  const [value, setValue] = useState(original);
  useLayoutEffect(() => {
    const dialog = popup.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const workspace = dialog.closest(".tb-task");
    const keyboard = opener?.matches(":focus-visible");
    dialog.showModal();
    return () => {
      dialog.close();
      // A save can disable or remove the opener before native focus return.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target =
          opener?.isConnected && !opener.matches(":disabled")
            ? opener
            : workspace?.querySelector<HTMLButtonElement>(".tt-tabs [aria-pressed=true]");
        target?.focus({ preventScroll: !keyboard });
      });
    };
  }, []);
  useBackAction(popup, close);
  const changed = !latest || latest.revision !== item.revision;
  const disabled = busy || blocked || changed;
  const submit = async (deadline: string) => {
    if (disabled || deadline === original) return;
    if (await save(deadline)) close();
  };
  return (
    <dialog
      className="tt-calendar"
      aria-labelledby={titleId}
      ref={popup}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(value);
        }}
      >
        <header>
          <h3 id={titleId}>截止时间</h3>
          <button type="button" aria-label="关闭日期选择" onClick={close}>
            <X size={17} />
          </button>
        </header>
        <p dir="auto" className="tt-calendar-task">
          {item.text.split("\n")[0]}
        </p>
        <fieldset disabled={changed || busy}>
          <DeadlineFields value={value} change={setValue} now={now} compact />
        </fieldset>
        {blocked ? (
          <p role="alert">任务暂时无法更新，请关闭后刷新清单。</p>
        ) : changed ? (
          <p role="alert">
            {!latest
              ? "任务已变化，请关闭后核对。"
              : latest.deadline
                ? "任务已更新，最新截止时间为" + displayDeadline(latest.deadline, now) + "。"
                : "任务已更新，目前没有截止时间。"}
          </p>
        ) : (
          <p role="status">
            {value
              ? displayDeadline(value, now) + (value.length === 10 ? " · 全天" : "")
              : "选择日期，时刻可留空"}
          </p>
        )}
        <footer>
          {original && !changed && (
            <button type="button" disabled={disabled} onClick={() => void submit("")}>
              清除截止时间
            </button>
          )}
          {changed && latest && !blocked ? (
            <button type="button" className="tt-main" disabled={busy} onClick={() => reload(latest)}>
              载入最新日期
            </button>
          ) : (
            <button className="tt-main" disabled={disabled || !value || value === original}>
              保存日期
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
export function Deadline({ item, now }: { item: Item; now: number }) {
  if (!item.deadline) return null;
  const { day, time } = deadlineParts(item.deadline);
  const overdue = !ended(item) && dueAt(item.deadline) < now;
  const label = displayDeadline(day, now);
  const compact = label.includes("月") ? day.slice(5).replace("-", "/") : undefined;
  return (
    <time
      className="tt-due"
      dateTime={item.deadline}
      data-overdue={overdue}
      data-today={!ended(item) && day === localDay(new Date(now))}
      title={day + " " + time}
    >
      <CalendarDays size={14} />
      <span className="tt-date-label">
        {overdue && (
          <span className="tt-past">
            逾期<span> · </span>
          </span>
        )}
        <span className={compact ? "tt-day-full" : undefined}>{label}</span>
        {compact && <span className="tt-day-short">{compact}</span>}
        {time && (
          <>
            {" "}
            <span>{time}</span>
          </>
        )}
      </span>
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

export function CategoryField({
  value,
  categories,
  change,
  focus,
}: {
  value: string;
  categories: string[];
  change: (value: string) => void;
  focus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.setCustomValidity(value !== categoryInput(value) ? "分类不能包含控制字符或换行" : "");
  }, [value]);
  return (
    <div className="tt-category-field">
      <label htmlFor={id}>分类</label>
      <div>
        <input
          id={id}
          ref={input}
          aria-label="任务分类"
          type="text"
          autoComplete="off"
          autoFocus={focus}
          value={value}
          maxLength={32}
          placeholder={categories.length ? "输入或选择分类" : "未分类，输入新分类"}
          onChange={(event) => change(categoryInput(event.target.value))}
        />
        {value && (
          <button
            type="button"
            aria-label="清除分类"
            onClick={() => {
              change("");
              input.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
        {!!categories.length && (
          <span>
            <ChevronDown size={17} aria-hidden />
            <select
              aria-label="选择已有分类"
              title="选择已有分类"
              value={categories.includes(value) ? value : ""}
              onChange={(event) => change(event.target.value)}
            >
              <option value="">未分类</option>
              {categories.map((name) => (
                <option value={name} key={name}>
                  {categoryLabel(name)}
                </option>
              ))}
            </select>
          </span>
        )}
      </div>
    </div>
  );
}

// Keep user-created names distinct from the built-in filters.
export function categoryLabel(name: string) {
  return name === "未分类" || name === "全部分类" ? "「" + name + "」" : name;
}

export function NoteFields({
  item,
  categories,
  working,
  now,
  edit: stored,
  schedule,
  mark,
  update,
  save,
}: {
  item: Item;
  categories?: string[];
  working: boolean;
  now: number;
  edit?: Edit;
  schedule?: (item: Item) => void;
  mark?: (change: ChecklistChange) => Promise<boolean>;
  update: (edit?: Edit) => void;
  save: (fields: Edit) => Promise<boolean>;
}) {
  const notes = item.notes ?? "";
  const personal = !item.task_state && item.state === "queued";
  const editableTitle = hasPersonalTitle(item) && personal;
  const revision = item.revision ?? 0;
  const fields = {
    text: item.text,
    deadline: item.deadline ?? "",
    category: item.category ?? "",
    notes,
    criteria: item.criteria ?? "",
  };
  // During a conflict, new edits start from the values on screen. Keep the
  // original merge bases only for fields the user has already changed.
  const draft =
    stored && (stored.recovered || stored.revision !== revision)
      ? fillRecoveredFields(stored, fields)
      : stored;
  const [focusCategory, setFocusCategory] = useState(false);
  const begin = () => {
    setFocusCategory(false);
    update(startTaskEdit(fields, revision));
  };
  const locked = !!draft && !personal && (editedField(draft, "text") || editedField(draft, "criteria"));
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
          {schedule ? (
            <button
              type="button"
              className="tt-quiet tt-note-date"
              disabled={working}
              aria-haspopup="dialog"
              onClick={() => schedule(item)}
            >
              {item.deadline ? (
                <>
                  <span className="tt-sr">调整截止时间 · </span>
                  <Deadline item={item} now={now} />
                </>
              ) : (
                <>
                  <CalendarDays size={15} />
                  设置截止时间
                </>
              )}
            </button>
          ) : item.deadline ? (
            <Deadline item={item} now={now} />
          ) : (
            <span>
              <CalendarDays size={15} />
              无截止时间
            </span>
          )}
          {categories && (
            <button
              type="button"
              className="tt-quiet tt-note-category"
              disabled={working}
              title="修改分类"
              aria-label={"修改分类 · " + (item.category || "未分类")}
              onClick={() => {
                setFocusCategory(true);
                update(startTaskEdit(fields, revision));
              }}
            >
              <Tag size={14} />
              <span dir="auto">{categoryLabel(item.category || "") || "未分类"}</span>
            </button>
          )}
          <button type="button" className="tt-quiet" disabled={working} onClick={begin}>
            <Pencil size={13} />
            编辑
          </button>
        </div>
        {notes ? (
          <TaskMemo item={item} disabled={working} mark={mark} />
        ) : (
          <button type="button" className="tt-quiet tt-note-add" disabled={working} onClick={begin}>
            <NotebookPen size={15} />
            添加备注
          </button>
        )}
      </section>
    );
  const setField = (patch: Partial<Fields>) =>
    update(reviseTaskEdit((stale && draft) || edit, patch, working || stale));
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
        {categories && (
          <CategoryField
            categories={categories}
            value={edit.category}
            focus={focusCategory}
            change={(category) => setField({ category })}
          />
        )}
        <TaskNoteEditor focus={!focusCategory} value={edit.notes} change={(notes) => setField({ notes })} />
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
            {locked && editedField(draft, "text") && <div>未保存的名称 · {draft.text}</div>}
            {locked && editedField(draft, "criteria") && <div>未保存的验收要求 · {draft.criteria}</div>}
            {conflicts.map((key) => (
              <div key={key} dir="auto">
                另一端的
                {key === "text"
                  ? "任务名称"
                  : key === "deadline"
                    ? "截止时间"
                    : key === "category"
                      ? "分类"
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
                      restored: draft.restored?.filter(
                        (field) => field === "deadline" || field === "notes" || field === "category",
                      ),
                      text: fields.text,
                      criteria: fields.criteria,
                      base: { ...draft.base, text: fields.text, criteria: fields.criteria },
                    })
                  }
                >
                  {categories ? "只保留时间、分类和备注" : "只保留时间和备注"}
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
