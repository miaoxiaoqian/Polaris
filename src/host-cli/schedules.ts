import { randomUUID } from "node:crypto";
import { z } from "zod";
import { conversationSchema, idSchema } from "../client-protocol/index.js";
import {
  scheduleDestination, scheduledTasksSchema, scheduleMutationSchema, scheduleResultSchema, scheduleSettingsSchema,
} from "../client-protocol/schedules.js";
import { previewScheduleTime } from "../runtime/cron-timing.js";
import { readInput } from "./read-input.js";

type Options = {
  bot?: string; conversation?: string; from?: string; revision?: string; yes?: boolean;
  "request-id"?: string; "confirm-group"?: string;
};
type Connection = { request(route: string, method?: string, body?: unknown): Promise<unknown> };

export function scheduleFlags(command?: string) {
  const change = ["bot", "conversation", "request-id"];
  switch (command) {
    case "preview": return ["from"];
    case "list": return ["bot"];
    case "create": return [...change, "from", "confirm-group"];
    case "update": return [...change, "revision", "from", "confirm-group"];
    case "resume": return [...change, "revision", "confirm-group"];
    case "pause": return [...change, "revision"];
    case "remove": return [...change, "revision", "yes"];
    default: return [];
  }
}

async function readPlan(file?: string, replay = false) {
  if (!file) throw new Error("缺少 --from 计划.json。");
  const text = await readInput(file, 64 * 1024);
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch { throw new Error("定时任务文件必须是有效的 JSON。"); }
  const parsed = scheduleSettingsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("请检查计划文件的 title、prompt、timezone、timing 和 sessionMode，不要添加其他字段。");
  const next = previewScheduleTime(parsed.data);
  if (next.error === "timezone") throw new Error("时区无效，请使用 Asia/Shanghai 等时区。");
  if (next.error === "expression") throw new Error("找不到下次执行时间，请检查五段计划表达式。");
  if (next.error && !(replay && next.error === "past")) throw new Error("请选择任务时区中有效的未来日期和时间。");
  return { settings: parsed.data, nextRunAt: next.at };
}

/** No identity, network, directory lookup or active timer is needed for a preview. */
export async function previewScheduleFile(file?: string) {
  const { settings: plan, nextRunAt } = await readPlan(file);
  if (!nextRunAt) throw new Error("请选择未来的时间。");
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: plan.timezone, dateStyle: "short", timeStyle: "medium" });
  return { timezone: plan.timezone, nextRunAt, localTime: local.format(new Date(nextRunAt)) };
}

export async function runScheduleCommand(
  client: Connection, command: string | undefined, id: string | undefined, options: Options,
  announce: (requestId: string) => void,
) {
  if (!scheduleFlags(command).length || command === "preview") throw new Error("请执行 schedules --help 查看可用操作。");
  const botId = idSchema.safeParse(options.bot);
  if (!botId.success) throw new Error("请用 --bot 指定有效的 Bot ID。");
  const route = `/api/bots/${botId.data}/schedules`;
  if (command === "list") {
    const { jobs, schedulerAvailable } = scheduledTasksSchema.parse(await client.request(route));
    if (id !== undefined) {
      const job = jobs.find(item => item.id === id);
      if (!job) throw new Error("找不到此任务，请核对 Bot 和任务编号。");
      return job;
    }
    // Keep the plan and detailed failure messages out of ordinary list output.
    return { schedulerAvailable, jobs: jobs.map(({ prompt, lastError, recentRuns, ...job }) => ({
      ...job, failed: !!lastError, ...(recentRuns?.[0] && { latestRun: recentRuns[0] }),
    })) };
  }

  if (command === "remove" && !options.yes) throw new Error("删除定时任务需加 --yes 确认。");
  if (!idSchema.safeParse(options.conversation).success) throw new Error("请用 --conversation 指定接收结果的对话 ID。");
  const requestId = options["request-id"] ?? randomUUID();
  if (!z.string().uuid().safeParse(requestId).success) throw new Error("--request-id 必须是 UUID。");
  const base = { requestId, conversationId: options.conversation };
  const existing = { ...base, id, expectedUpdatedAt: options.revision };
  // Let the host validate the actual time on writes. Replaying an accepted
  // one-shot after its deadline must still be able to return its receipt.
  const input = scheduleMutationSchema.safeParse(command === "create" || command === "update"
    ? { ...(command === "create" ? base : existing), action: command, settings: (await readPlan(options.from, !!options["request-id"])).settings }
    : command === "remove" ? { ...existing, action: "remove" }
    : { ...existing, action: "enabled", enabled: command === "resume" });
  if (!input.success) throw new Error("请从 schedules list 核对任务 ID 和 --revision 对应的 updatedAt。");
  const mutation = input.data;
  if (command !== "pause" && command !== "remove") {
    const chats = z.array(conversationSchema).parse(await client.request("/api/conversations"));
    const chat = chats.find(c => c.id === mutation.conversationId);
    const target = chat && scheduleDestination(chat, chats.find(c => c.id === chat.parentId), botId.data);
    if (!target?.available) throw new Error("对话不可用，请核对归档状态和 Bot 成员资格。");
    if (target.group && options["confirm-group"] !== mutation.conversationId) {
      throw new Error("群成员可见结果，任务原文可能以你的名义发到群里并使用群聊上下文。确认后加 --confirm-group 并填写同一对话 ID。");
    }
    if (!target.group && options["confirm-group"] !== undefined) throw new Error("这是私聊，请核对接收位置。");
  }
  announce(requestId);
  const result = scheduleResultSchema.parse(await client.request(route, "POST", { mutation, locale: "zh" }));
  if (!result.ok) throw new Error(result.error);
  return { ...result, requestId };
}
