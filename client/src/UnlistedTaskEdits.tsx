import { deadlineParts } from "../../src/task-deadline.js";
import { editableFields, editedField, type TaskEdit } from "./task-edit.js";

const labels = {
  text: "任务名称",
  deadline: "截止时间",
  notes: "备注",
  criteria: "验收要求",
  category: "分类",
};

function displayValue(key: keyof typeof labels, value: string) {
  if (key !== "deadline" || !value) return value;
  const { day, time } = deadlineParts(value);
  return day + " " + (time || "全天");
}

export default function UnlistedTaskEdits({
  edits,
  discard,
}: {
  edits: [string, TaskEdit][];
  discard: (id: string, expected: TaskEdit) => void;
}) {
  const pending = edits
    .map(([id, edit]) => ({ id, edit, fields: editableFields.filter((key) => editedField(edit, key)) }))
    .filter(({ fields }) => fields.length);
  if (!pending.length) return null;
  return (
    <details className="tt-unlisted-edits">
      <summary>其他任务的未保存改动 · {pending.length}</summary>
      <p>这些任务未在本页显示。可选中下方内容复制。</p>
      {pending.map(({ id, edit, fields }, index) => (
        <section key={id}>
          <header>
            改动 {index + 1}
            <button
              type="button"
              onClick={() => {
                if (window.confirm("丢弃这份未保存的改动？丢弃后无法恢复。")) discard(id, edit);
              }}
            >
              丢弃这份改动
            </button>
          </header>
          {fields.map((key) => {
            const value = displayValue(key, edit[key] ?? "");
            return (
              <label key={key}>
                {labels[key]}
                <textarea
                  readOnly
                  dir="auto"
                  rows={key === "notes" || key === "criteria" ? 3 : 1}
                  value={value}
                  placeholder="已清空"
                />
              </label>
            );
          })}
        </section>
      ))}
    </details>
  );
}
