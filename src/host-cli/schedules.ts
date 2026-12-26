import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { conversationSchema, idSchema } from "../client-protocol/index.js";
import { briefChangeSchema, briefSettingsSchema, hostSchedulesSchema } from "../client-protocol/schedule-briefs.js";
import {
  scheduleAnswerSchema, scheduleDestination, scheduleMutationSchema, scheduleResultSchema, scheduleSettingsSchema,
  scheduleTodoReceiptSchema, scheduleTodoSchema,
} from "../client-protocol/schedules.js";
import { previewScheduleTime } from "../runtime/cron-timing.js";
import { readInput } from "./read-input.js";

type Options = {
  bot?: string; conversation?: string; from?: string; revision?: string; yes?: boolean; message?: string; title?: string;
  "request-id"?: string; "confirm-group"?: string; mode?: string; channel?: string;
};
type Connection = { request(route: string, method?: string, body?: unknown): Promise<unknown> };

export function scheduleFlags(command?: string) {
  const change = ["bot", "conversation", "request-id"];
  switch (command) {
    case "preview": return ["from"];
    case "list": return ["bot"];
    case "result": return ["bot", "message"];
    case "todo": return ["bot", "message", "title", "revision", "yes"];
    case "brief": return ["bot", "channel", "mode", "revision", "yes"];
    case "create": return [...change, "from", "confirm-group"];
    case "update": return [...change, "revision", "from", "confirm-group"];
    case "resume": return [...change, "revision", "confirm-group"];
    case "pause": return [...change, "revision"];
    case "remove": return [...change, "revision", "yes"];
    default: return [];
  }
}

async function mobileBrief(client: Connection, id: string | undefined, options: Options) {
  const { channel, mode, bot, revision, yes } = options;
  const route = "/api/schedule-briefs";
  if ([id, channel, mode, bot, revision, yes].every(v => v === undefined))
    return briefSettingsSchema.parse(await client.request(route));
  if (channel !== "feishu" && channel !== "weixin") throw Error("请使用 --channel feishu 或 --channel weixin。");
  if (mode !== "query" && mode !== "off" && !(mode === "push" && channel === "feishu"))
    throw Error("请选择 --mode query 或 off。飞书还支持 push。");
  if (!!yes !== (revision !== undefined)) throw Error("请在预览后同时提供 --revision 和 --yes。");
  if (mode === "off" ? id !== undefined || bot !== undefined : !id || !/^[a-f0-9]{8}$/.test(id) || !idSchema.safeParse(bot).success)
    throw Error("开启简报时请指定任务 ID 和 --bot。关闭时只选渠道。");

  const list = mode !== "off" ? hostSchedulesSchema.parse(await client.request(`/api/bots/${bot}/schedules`)) : undefined;
  const settings = list ? list.briefs : briefSettingsSchema.parse(await client.request(route));
  const previous = settings?.find(s => s.channel === channel);
  if (!previous) throw Error("此渠道尚未开启本人单聊回信。");
  const job = list?.jobs.find(j => j.id === id);
  if (mode !== "off" && (!job || !list?.schedulerAvailable || !list.briefRevisions?.[job.id]))
    throw Error("请先启用一条由 Bot 向本人私聊发送结果的重复计划。");
  const change = briefChangeSchema.parse({ mode, channel, version: previous.version,
    ...(job && { botId: bot, jobId: id, conversationId: job.conversationId, expectedUpdatedAt: job.updatedAt }) });
  const expected = createHash("sha256").update(JSON.stringify(change)).digest("hex").slice(0, 24);
  if (!yes) return {
    preview: true, channel, mode, revision: expected, ...(job && { botId: bot, jobId: id, title: job.title, conversationId: job.conversationId }),
    ...(previous.mode !== "off" && { replaces: { botId: previous.botId, jobId: previous.jobId, mode: previous.mode } }),
    notice: mode === "off" ? "关闭此渠道的手机简报。" : mode === "push"
      ? "在绑定的飞书单聊发送「简报」确认后，自动发送新定时结果的正文。"
      : "允许绑定的本人单聊用「简报」查询新定时结果的正文。",
    confirm: `--revision ${expected} --yes`,
  };
  if (revision !== expected) throw Error("计划或手机简报设置已变化，请重新预览后再确认。");
  return briefSettingsSchema.parse(await client.request(route, "POST", change));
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
  if (command === "brief") return mobileBrief(client, id, options);
  const botId = idSchema.safeParse(options.bot);
  if (!botId.success) throw new Error("请用 --bot 指定有效的 Bot ID。");
  const route = `/api/bots/${botId.data}/schedules`;
  if (command === "result" || command === "todo") {
    if (!id || !/^[a-f0-9]{8}$/.test(id)) throw new Error("请用 schedules list 核对任务 ID。");
    if (options.message !== undefined && !idSchema.safeParse(options.message).success) throw new Error("请核对结果消息 ID。");
    const query = options.message ? `?messageId=${options.message}` : "";
    const answer = scheduleAnswerSchema.parse(await client.request(`${route}/${id}/result${query}`));
    if (answer.jobId !== id || options.message && answer.messageId !== options.message) throw new Error("结果与所选记录不一致，请重新查看。");
    if (command === "result") return answer;
    if (answer.text.length > 4000) throw Error("结果超过 4000 字，请复制所需部分另建待办。");
    if (!answer.todo) throw Error("当前主机不支持将结果加入待办。");
    if (answer.todo.removed) throw Error("此待办已移除。");
    if (answer.todo.taskId) return { jobId: id, messageId: answer.messageId, taskId: answer.todo.taskId, created: false };
    const task = scheduleTodoSchema.safeParse({
      action: "todo", messageId: answer.messageId, version: answer.todo.version, title: options.title,
    });
    if (!task.success) throw Error("请用 --title 指定 1 到 200 字的单行待办标题。");
    const revision = createHash("sha256").update(JSON.stringify([botId.data, id, answer, task.data])).digest("hex").slice(0, 24);
    if (!options.yes && options.revision === undefined) return {
      preview: true, jobId: id, messageId: answer.messageId, title: task.data.title, notes: answer.text,
      notice: "回复将单独保存在个人备注里，删除原消息后备注仍在。不会自动派发。",
      revision, confirm: `--revision ${revision} --yes`,
    };
    if (!options.yes || options.revision !== revision) throw Error("请核对结果和标题，重新预览后追加 --revision REV --yes。");
    const saved = scheduleTodoReceiptSchema.parse(await client.request(`${route}/${id}/result`, "POST", task.data));
    if (saved.jobId !== id || saved.messageId !== answer.messageId) throw Error("未能确认，先核对任务清单。");
    return saved;
  }
  if (command === "list") {
    const { jobs, schedulerAvailable, briefs } = hostSchedulesSchema.parse(await client.request(route));
    if (id !== undefined) {
      const job = jobs.find(item => item.id === id);
      if (!job) throw new Error("找不到此任务，请核对 Bot 和任务编号。");
      return job;
    }
    // Keep the plan and detailed failure messages out of ordinary list output.
    return { schedulerAvailable, ...(briefs?.length && { briefs }), jobs: jobs.map(({ prompt, lastError, recentRuns, ...job }) => ({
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
