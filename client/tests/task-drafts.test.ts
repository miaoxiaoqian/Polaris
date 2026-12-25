import { afterEach, expect, it, vi } from "vitest";
import { compareTaskEdit, reviseTaskEdit, startTaskEdit } from "../src/task-edit.js";

const sessions = () => import("../src/task-drafts.js");
const scope = ["home", "key-a", "device-a", "owner"] as const;
const fields = {
  text: "整理记录",
  deadline: "2027-01-08",
  notes: "第一段\n第二段",
  category: "工作",
  criteria: "列出具体日期",
};
const draft = { ...fields, open: true, requestId: crypto.randomUUID() };

function tab() {
  const values = new Map<string, string>();
  const storage = {
    get length() {
      return values.size;
    },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => {
      values.set(name, value);
    },
    removeItem: (name: string) => {
      values.delete(name);
    },
  };
  vi.stubGlobal("sessionStorage", storage);
  return { values, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("recovers a collapsed request only for the same paired owner without submitting or changing its ID", async () => {
  const { values } = tab();
  const first = (await sessions()).taskDrafts(...scope);
  first.updateDraft(() => draft);
  expect(values.size).toBe(1);
  vi.resetModules();
  const { taskDrafts, emptyDraft } = await sessions();
  for (let index = 0; index < scope.length; index++) {
    const other = scope.map((s, i) => (i === index ? "different" : s));
    expect(taskDrafts(other[0]!, other[1], other[2], other[3]).get().draft).toEqual(emptyDraft);
  }
  const store = taskDrafts(...scope);
  expect(store.get().draft).toEqual({ ...draft, open: false });
  store.updateDraft(() => emptyDraft);
  expect(values.size).toBe(0);
});

it("keeps the quick date on reload but follows a corrected date in the expanded title", async () => {
  tab();
  const { emptyDraft, taskDrafts, reviseDraft } = await sessions();
  const tonight = new Date(2027, 0, 7, 23, 55).getTime();
  const morning = new Date(2027, 0, 8, 6).getTime();
  const quick = reviseDraft(emptyDraft, { text: "明天 15:00 提交周报" }, false, tonight);
  expect(quick.deadline).toBe(new Date(2027, 0, 8, 15).toISOString());
  taskDrafts(...scope).updateDraft(() => quick);
  vi.resetModules();
  const restored = (await sessions()).taskDrafts(...scope).get().draft;
  expect(restored).toEqual(quick);
  const renamed = reviseDraft(restored, { text: "明天 15:00 提交财务周报" }, true, morning);
  expect(renamed.deadline).toBe(quick.deadline);
  const corrected = reviseDraft(renamed, { text: "后天 10:00 提交财务周报" }, true, morning);
  expect(corrected.deadline).toBe(new Date(2027, 0, 10, 10).toISOString());
  expect(corrected.requestId).not.toBe(quick.requestId);
  const partial = reviseDraft(corrected, { text: "后天 1" }, true, morning);
  expect(partial.deadline).toBe("");
  const complete = reviseDraft(partial, { text: "后天 11:00 提交财务周报" }, true, morning);
  expect(complete.deadline).toBe(new Date(2027, 0, 10, 11).toISOString());
});

it("does not replace a manual date, a cleared date or an expanded form's unconfirmed suggestion", async () => {
  const { emptyDraft, reviseDraft } = await sessions();
  const text = "明天 15:00 提交周报";
  expect(reviseDraft(emptyDraft, { text }, true).deadline).toBe("");
  const quick = reviseDraft(emptyDraft, { text }, false);
  for (const deadline of ["2027-01-11", "", quick.deadline]) {
    const chosen = reviseDraft(quick, { deadline }, true);
    const corrected = reviseDraft(chosen, { text: "后天 10:00 提交周报" }, true);
    expect(corrected.deadline).toBe(deadline);
    expect(corrected.autoDeadlineAt).toBeUndefined();
  }
});

it("recovers field-level edits without caching the incoming message or unrelated requirements", async () => {
  const { values } = tab();
  const first = (await sessions()).taskDrafts(...scope);
  first.setEdit("ticket", startTaskEdit(fields, 7));
  expect(values.size).toBe(0);
  const mine = { ...startTaskEdit(fields, 7), notes: "新备注", deadline: "" };
  first.setEdit("ticket", mine);
  const stored = [...values.values()].join("");
  expect(stored).not.toContain(fields.text);
  expect(stored).not.toContain(fields.category);
  expect(stored).not.toContain(fields.criteria);
  vi.resetModules();
  const { taskDrafts, fillRecoveredFields } = await sessions();
  const store = taskDrafts(...scope);
  const edit = store.get().edits.get("ticket")!;
  expect(edit.recovered).toBe(true);
  expect(fillRecoveredFields(edit, fields)).toEqual(mine);
  const other = { ...fields, criteria: "更新后的要求", notes: "另一端的记录" };
  const merged = compareTaskEdit(fillRecoveredFields(edit, other), other, 8);
  expect(merged.conflicts).toEqual(["notes"]);
  expect(merged.mine).toMatchObject({ notes: "新备注", deadline: "", criteria: other.criteria });
  expect(merged.theirs).toMatchObject({ notes: other.notes, deadline: "", criteria: other.criteria });
  store.setEdit("ticket", merged.theirs);
  store.setEdit("ticket", undefined, edit);
  expect(store.get().edits.get("ticket")).toEqual(merged.theirs);
  store.setEdit("ticket", undefined, merged.theirs);
  expect(values.size).toBe(0);
});

it("keeps an intentional return to the original note across a pending write and reload", async () => {
  const { values } = tab();
  const { taskDrafts, hasEdits } = await sessions();
  const original = { ...fields, notes: "" };
  const sent = { ...startTaskEdit(original, 4), notes: "待回执的文字" };
  expect(hasEdits(reviseTaskEdit(sent, { notes: "" }, false))).toBe(false);
  const store = taskDrafts(...scope);
  store.setEdit("item", sent);
  store.setEdit("item", reviseTaskEdit(sent, { notes: "" }, true));
  store.setEdit("item", undefined, sent);
  expect(values.size).toBe(1);
  expect([...values.values()][0]).not.toContain(fields.text);
  vi.resetModules();
  const session = await sessions();
  const saved = session
    .taskDrafts(...scope)
    .get()
    .edits.get("item")!;
  const latest = { ...fields, notes: sent.notes, deadline: "2027-01-12" };
  const result = compareTaskEdit(session.fillRecoveredFields(saved, latest), latest, 5);
  expect(result.conflicts).toEqual(["notes"]);
  expect(result.mine.notes).toBe("");
  expect(result.mine.deadline).toBe(latest.deadline);
  expect(result.theirs.notes).toBe(sent.notes);
});

it("preserves pre-category drafts and never clears the category selected on another device", async () => {
  const { values } = tab();
  const first = (await sessions()).taskDrafts(...scope);
  first.updateDraft(() => draft);
  first.setEdit("existing", { ...startTaskEdit(fields, 3), notes: "旧草稿" });
  for (const [key, raw] of values) {
    const saved = JSON.parse(raw);
    delete saved.category;
    if (saved.base) delete saved.base.category;
    values.set(key, JSON.stringify(saved));
  }
  vi.resetModules();
  const { taskDrafts, fillRecoveredFields } = await sessions();
  const saved = taskDrafts(...scope).get();
  expect(saved.draft).toMatchObject({ text: draft.text, category: "", requestId: draft.requestId });
  const latest = { ...fields, category: "设计" };
  const mine = fillRecoveredFields(saved.edits.get("existing")!, latest);
  const merged = compareTaskEdit(mine, latest, 4);
  expect(merged.conflicts).toEqual([]);
  expect(merged.mine).toMatchObject({ notes: "旧草稿", category: "设计" });
});

it("keeps normal typing and emoji intact when cleaning pasted category separators", async () => {
  const { categoryInput } = await sessions();
  expect(categoryInput("  项目 👩‍💻  ")).toBe("  项目 👩‍💻  ");
  expect(categoryInput("工作\t资料\u2028周会\u2029计划")).toBe("工作 资料 周会 计划");
  expect(categoryInput("甲\u0000乙\ud800丙")).toBe("甲 乙 丙");
});

it("recovers older pasted categories without losing notes, clears or the original merge base", async () => {
  tab();
  const store = (await sessions()).taskDrafts(...scope);
  store.updateDraft(() => ({ ...draft, category: "工作\t资料" }));
  store.setEdit("edited", { ...startTaskEdit(fields, 4), notes: "未保存的备注", category: "项目\u2028回顾" });
  store.setEdit("cleared", { ...startTaskEdit(fields, 5), notes: "", category: "日程\t安排" });
  vi.resetModules();
  const saved = (await sessions()).taskDrafts(...scope).get();
  expect(saved.draft).toEqual({ ...draft, open: false, category: "工作 资料" });
  expect(saved.edits.get("edited")).toMatchObject({
    category: "项目 回顾",
    notes: "未保存的备注",
    base: { category: fields.category, notes: fields.notes },
    revision: 4,
  });
  expect(saved.edits.get("cleared")).toMatchObject({ category: "日程 安排", notes: "", revision: 5 });
});

it("saves only the changed category, handles a concurrent rename and omits empty filtered drafts", async () => {
  const { values } = tab();
  const { taskDrafts, emptyDraft } = await sessions();
  const first = taskDrafts(...scope);
  first.updateDraft(() => ({ ...emptyDraft, open: true, category: "项目" }));
  expect(values.size).toBe(0);
  first.setEdit("item", { ...startTaskEdit(fields, 4), category: "" });
  expect([...values.values()].join("")).not.toContain(fields.text);
  vi.resetModules();
  const next = await sessions();
  const latest = { ...fields, category: "新分类", notes: "最新备注" };
  const edit = next.fillRecoveredFields(
    next
      .taskDrafts(...scope)
      .get()
      .edits.get("item")!,
    latest,
  );
  const result = compareTaskEdit(edit, latest, 5);
  expect(result.conflicts).toEqual(["category"]);
  expect(result.mine).toMatchObject({ category: "", notes: "最新备注" });
  expect(result.theirs).toMatchObject({ category: "新分类", notes: "最新备注" });
});

it("clears only a forgotten device including unloaded records and refuses its delayed callbacks", async () => {
  const { values } = tab();
  let { taskDrafts } = await sessions();
  taskDrafts(...scope).updateDraft(() => draft);
  taskDrafts("work", "key-b", "device-a", "owner").setEdit("task", {
    ...startTaskEdit(fields, 1),
    notes: "改动",
  });
  taskDrafts("home", "key-a", "device-a2", "owner").updateDraft(() => draft);
  vi.resetModules();
  const next = await sessions();
  taskDrafts = next.taskDrafts;
  const old = taskDrafts(...scope);
  const listener = vi.fn();
  old.subscribe(listener);
  next.clearTaskDrafts("device-a");
  old.updateDraft(() => draft);
  old.setEdit("task", { ...startTaskEdit(fields, 1), text: "推迟到达的编辑" });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(old.get().draft).toEqual(next.emptyDraft);
  expect(taskDrafts(...scope).get().draft).toEqual(next.emptyDraft);
  expect(values.size).toBe(1);
  expect(taskDrafts("home", "key-a", "device-a2", "owner").get().draft.text).toBe(fields.text);
});

it("ignores malformed data and keeps editing in memory if the browser denies storage", async () => {
  const { values, storage } = tab();
  const first = (await sessions()).taskDrafts(...scope);
  first.updateDraft(() => draft);
  const name = [...values.keys()][0]!;
  values.set(name, JSON.stringify({ ...draft, deadline: "2028-02-31" }));
  values.set(name + "bad", "{");
  values.set(name + "unsafe", JSON.stringify({ ...fields, base: { ...fields, notes: "" }, revision: -1 }));
  vi.resetModules();
  const { taskDrafts, emptyDraft } = await sessions();
  const store = taskDrafts(...scope);
  expect(store.get().draft).toEqual(emptyDraft);
  expect(store.get().edits.size).toBe(0);
  storage.setItem = () => {
    throw Error("quota");
  };
  store.updateDraft(() => draft);
  expect(values.has(name)).toBe(false);
  expect(store.get().volatile).toBe(true);
  expect(store.get().draft).toEqual(draft);
  vi.stubGlobal("sessionStorage", undefined);
  const isolated = taskDrafts("third", "key-c", "device-c", "owner");
  isolated.updateDraft(() => draft);
  expect(isolated.get().draft).toEqual(draft);
  expect(isolated.get().volatile).toBe(true);
});
