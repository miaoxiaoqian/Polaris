import type { TaskState } from "../../src/superagent/types.js";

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
  notes?: string | null;
  more_notes?: number;
  more_content?: number;
  version?: number;
  bot_name?: string;
  conversation_id?: string;
  origin_conversation_id?: string | null;
  origin_message_id?: string | null;
  received_at: number;
  started_at?: number;
  finished_at?: number;
  result?: string;
};
export function ended(item: TaskItem) {
  return item.state === "done" || item.task_state === "cancelled";
}

export type TaskFields = { text: string; deadline: string; notes: string; criteria: string };
export type TaskEdit = TaskFields & { base: TaskFields; revision: number };

export function startTaskEdit(fields: TaskFields, revision: number): TaskEdit {
  return { ...fields, base: fields, revision };
}

// Only reuse a new revision when the two edits affect different fields, or
// both writers chose the same value. A conflict requires an explicit choice.
export function compareTaskEdit(local: TaskEdit, latest: TaskFields, revision: number) {
  const mine = startTaskEdit(latest, revision);
  const theirs = startTaskEdit(latest, revision);
  const conflicts: (keyof TaskFields)[] = [];
  for (const key of ["text", "deadline", "notes", "criteria"] as const) {
    if (local[key] === local.base[key]) continue;
    mine[key] = local[key];
    if (latest[key] === local.base[key] || latest[key] === local[key]) {
      theirs[key] = local[key];
    } else {
      conflicts.push(key);
    }
  }
  return { mine, theirs, conflicts };
}
