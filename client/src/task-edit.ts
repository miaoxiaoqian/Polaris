import type { TaskState } from "../../src/superagent/types.js";
import type { ChecklistProgress } from "../../src/task-checklist.js";

export const status = {
  queued: "待处理",
  active: "进行中",
  review: "待确认",
  done: "已完成",
  failed: "未完成",
};
export const sources = {
  chat: "聊天",
  feishu: "飞书消息",
  tasklist: "飞书清单",
  weixin: "微信",
  manual: "手动",
  superagent: "中枢",
  handoff: "跨机复核",
};
export type TaskItem = {
  id: string;
  text: string;
  source: keyof typeof sources;
  state: keyof typeof status;
  task_state?: TaskState;
  inferred?: number;
  checked?: number;
  revision?: number;
  criteria?: string;
  needs_acceptance?: number;
  child_attention?: number;
  deadline?: string | null;
  category?: string;
  notes?: string | null;
  checklist?: ChecklistProgress;
  more_notes?: number;
  more_content?: number;
  version?: number;
  bot_id?: string | null;
  bot_name?: string;
  conversation_id?: string;
  origin_conversation_id?: string | null;
  origin_message_id?: string | null;
  personal_title?: 1;
  received_at: number;
  started_at?: number;
  finished_at?: number;
  result?: string;
};
export function hasPersonalTitle(item: TaskItem) {
  return item.source === "manual" || (item.source === "chat" && item.personal_title === 1);
}
export function ended(item: TaskItem) {
  return item.state === "done" || item.task_state === "cancelled";
}

export type TaskFields = {
  text: string;
  category: string;
  deadline: string;
  notes: string;
  criteria: string;
};
export const editableFields = ["text", "deadline", "category", "notes", "criteria"] as const;
export type TaskEdit = TaskFields & {
  base: TaskFields;
  revision: number;
  recovered?: boolean;
  restored?: (keyof TaskFields)[];
};

export function startTaskEdit(fields: TaskFields, revision: number): TaskEdit {
  return { ...fields, base: fields, revision };
}

export function editedField(edit: TaskEdit, key: keyof TaskFields) {
  return edit[key] !== edit.base[key] || (Array.isArray(edit.restored) && edit.restored.includes(key));
}

// Returning to the original value while a write is outstanding is an edit.
// The host may already have saved a different value, even for an empty note.
export function reviseTaskEdit(edit: TaskEdit, patch: Partial<TaskFields>, uncertain: boolean) {
  const next = { ...edit, ...patch };
  const restored = editableFields.filter(
    (key) =>
      next[key] === edit.base[key] &&
      (edit.restored?.includes(key) || (uncertain && next[key] !== edit[key])),
  );
  if (restored.length) next.restored = restored;
  else delete next.restored;
  return next;
}

// Only reuse a new revision when the two edits affect different fields, or
// both writers chose the same value. A conflict requires an explicit choice.
export function compareTaskEdit(local: TaskEdit, latest: TaskFields, revision: number) {
  const mine = startTaskEdit(latest, revision);
  const theirs = startTaskEdit(latest, revision);
  const conflicts: (keyof TaskFields)[] = [];
  for (const key of editableFields) {
    if (!editedField(local, key)) continue;
    mine[key] = local[key];
    if (latest[key] === local.base[key] || latest[key] === local[key]) {
      theirs[key] = local[key];
    } else {
      conflicts.push(key);
    }
  }
  return { mine, theirs, conflicts };
}
