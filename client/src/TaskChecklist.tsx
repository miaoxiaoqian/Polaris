import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ListChecks, NotebookPen, Undo2 } from "lucide-react";
import {
  checklistEntries,
  checklistProgress,
  setChecklistEntry,
  type ChecklistProgress,
  type ChecklistRequest,
} from "../../src/task-checklist.js";
import { t } from "./i18n.js";
import { continueChecklist, formatChecklist, noteOffset } from "./task-note.js";
import type { TaskItem } from "./task-edit.js";

export type ChecklistChange = { request: ChecklistRequest; notes: string; progress: ChecklistProgress };

const limit = 4000;

export function TaskNoteEditor({ value, change, create, focus }: {
  value: string;
  change: (value: string) => void;
  create?: boolean;
  focus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | undefined>(undefined);
  const [error, setError] = useState("");
  const [conversion, setConversion] = useState<{ from: string; to: string; caret: number }>();
  const undo = conversion?.to === value ? conversion : undefined;
  useLayoutEffect(() => {
    if (caret.current === undefined) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [value]);
  const apply = (edit: { value: string; caret: number }) => {
    if (edit.value.length > limit) {
      setError(t("加上清单标记会超过 4000 字符，请缩短备注后重试。"));
      return;
    }
    setError("");
    if (edit.value === value) return;
    caret.current = edit.value.slice(0, edit.caret).replace(/\r\n/g, "\n").length;
    setConversion(undefined);
    change(edit.value);
  };
  const format = () => {
    const field = input.current!;
    const start = noteOffset(value, field.selectionStart), end = noteOffset(value, field.selectionEnd);
    field.focus();
    if (undo) return apply({ value: undo.from, caret: undo.caret });
    let next = formatChecklist(value, start, end);
    if (next.value === value && start === end) {
      const append = continueChecklist(value, value.length);
      if (append && append.value.length > value.length) next = append;
    }
    if (next.value === value) {
      setError(t("请选择清单和代码块以外的文字。"));
      return;
    }
    apply(next);
    if (value.trim() && next.value.length <= limit) setConversion({ from: value, to: next.value, caret: end });
  };
  return (
    <div className="tt-note-editor">
      <div className="tt-format">
        <label htmlFor={id}>
          {t("备注")} {create && <small>{t("不会发给 Agent")}</small>}
        </label>
        <button type="button" className="tt-quiet" title={undo ? undefined : t("每行一项，也可以先选中几行")}
          onMouseDown={(event) => event.preventDefault()} onClick={format}>
          {undo ? <Undo2 size={15} /> : <ListChecks size={15} />}
          {undo ? t("撤销转换") : value.trim() ? t("转为清单") : t("插入清单")}
        </button>
      </div>
      <textarea
        ref={input}
        id={id}
        className="tt-notes"
        aria-label={t("详细备注")}
        autoFocus={focus}
        maxLength={limit}
        placeholder={create ? t("可选，记录背景、链接或检查清单") : t("补充背景、链接或检查清单")}
        value={value}
        onChange={(event) => { setError(""); setConversion(undefined); change(event.target.value); }}
        onKeyDown={(event) => {
          if (event.shiftKey || event.altKey ||
            event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.ctrlKey || event.metaKey) {
            if (undo && event.key.toLowerCase() === "z") {
              event.preventDefault();
              format();
            }
            return;
          }
          if (event.key !== "Enter") return;
          const { selectionStart, selectionEnd } = event.currentTarget;
          if (selectionStart !== selectionEnd) return;
          const next = continueChecklist(value, noteOffset(value, selectionStart));
          if (!next) return;
          event.preventDefault();
          if (!event.repeat) apply(next);
        }}
      />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function TaskMemo({ item, disabled, mark }: {
  item: TaskItem;
  disabled: boolean;
  mark?: (change: ChecklistChange) => Promise<boolean>;
}) {
  const [saving, setSaving] = useState(false);
  const notes = item.notes ?? "";
  // Older hosts have plain text only. A preview is never a write target.
  const entries = item.checklist && !item.more_notes ? checklistEntries(notes) : [];
  const { checked, total } = checklistProgress(entries);
  const interactive = total > 0 && item.checklist?.total === total && item.checklist.checked === checked &&
    item.revision !== undefined;
  const parts: ReactNode[] = [];
  if (interactive) {
    let offset = 0;
    entries.forEach((entry, index) => {
      const text = notes.slice(offset, entry.start).replace(/(?:\r\n?|\n)$/u, "");
      if (text) parts.push(<div key={offset} dir="auto">{text}</div>);
      const number = index + 1;
      parts.push(
        <label key={entry.start} className="tt-check-item">
          <input
            type="checkbox"
            checked={entry.done}
            aria-disabled={disabled || saving || !mark}
            onChange={(event) => {
              const done = event.target.checked;
              if (!mark || disabled || saving || done === entry.done) return;
              const next = setChecklistEntry(notes, entries, number, done);
              if (next === undefined) return;
              setSaving(true);
              void mark({
                request: { id: item.id, revision: item.revision!, item: number, done },
                notes: next,
                progress: { checked: checked + (done ? 1 : -1), total },
              }).finally(() => setSaving(false));
            }}
          />
          <span dir="auto">{entry.text}</span>
        </label>,
      );
      offset = entry.end + (notes.startsWith("\r\n", entry.end) ? 2 : 1);
    });
    if (offset < notes.length) parts.push(<div key={offset} dir="auto">{notes.slice(offset)}</div>);
  }
  return (
    <div className="tt-memo">
      <div className="tt-memo-label">
        <NotebookPen size={14} />
        {t("备注")}
        {interactive && <span className="tt-progress" role="status"
          aria-label={t("清单已完成 {0} 项，共 {1} 项", checked, total)}>{checked}/{total}</span>}
        {saving && <span className="tt-check-saving">{t("保存中…")}</span>}
      </div>
      <div className="tt-note" dir="auto">{interactive ? parts : notes}</div>
    </div>
  );
}
