import type { Conversation } from "../../src/client-protocol/index.js";
import { scheduleDestination, type ScheduledTask, type ScheduleSettings } from "../../src/client-protocol/schedules.js";
import { previewScheduleTime } from "../../src/runtime/cron-timing.js";
import { normalizeCronTimezone } from "../../src/state/cron-timezone.js";
import { t } from "./i18n.js";
import { schedulePreset } from "./schedule-cadence.js";

export type Frequency = "daily" | "weekdays" | "weekly" | "once" | "custom";
export type Draft = { title: string; prompt: string; conversationId: string; frequency: Frequency; time: string; days: number[]; at: string; expression: string; timezone: string; sessionMode: ScheduleSettings["sessionMode"] };
export function fresh(conversationId = ""): Draft {
  return { title: "", prompt: "", conversationId, frequency: "daily", time: "09:00", days: [1], at: "", expression: "0 9 * * *", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", sessionMode: "new_per_run" };
}
function localDate(value: string, timezone: string) {
  if (!Number.isFinite(Date.parse(value)) || !normalizeCronTimezone(timezone)) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value));
  const get = (type: string) => parts.find(p => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
export function editDraft(job: ScheduledTask): Draft {
  const result = { ...fresh(job.conversationId), title: job.title, prompt: job.prompt, timezone: job.timezone, sessionMode: job.sessionMode };
  if (job.timing.kind === "once") return { ...result, frequency: "once", at: job.timing.at ? localDate(job.timing.at, job.timezone) : "" };
  const expression = job.timing.expression;
  const preset = schedulePreset(expression);
  return { ...result, expression, ...(preset ?? { frequency: "custom" as const }) };
}
function cronExpression(draft: Draft, editing?: ScheduledTask) {
  if (draft.frequency === "custom") return draft.expression.trim();
  const original = editing?.timing.kind === "cron" ? editing.timing.expression : "";
  const preset = original && schedulePreset(original);
  if (preset && preset.frequency === draft.frequency && preset.time === draft.time &&
    (preset.frequency !== "weekly" || preset.days.join() === draft.days.join())) return original;
  if (draft.frequency === "weekly" && !draft.days.length) return "";
  const [hour, minute] = draft.time.split(":").map(Number);
  return `${minute} ${hour} * * ${draft.frequency === "daily" ? "*" : draft.frequency === "weekdays" ? "1-5" : draft.days.join(",")}`;
}
export function settings(draft: Draft, editing?: ScheduledTask): ScheduleSettings {
  // The input displays local minutes. A title-only edit must keep any seconds
  // and preserve which occurrence of a repeated autumn hour was selected.
  const original = editing?.timing.kind === "once" && editing.timezone === draft.timezone ? editing.timing.at : "";
  const at = original && draft.at && localDate(original, draft.timezone) === draft.at ? original : draft.at;
  return { title: draft.title.trim(), prompt: draft.prompt.trim(), timezone: draft.timezone.trim(), sessionMode: draft.sessionMode,
    timing: draft.frequency === "once" ? { kind: "once", at } : { kind: "cron", expression: cronExpression(draft, editing) } };
}

/** Only invoked after the user has reviewed the latest host version. The
 * timezone and cadence form one choice, so never mix parts of two plans. */
export function continueDraft(draft: Draft, original: ScheduledTask, latest: ScheduledTask): Draft {
  const before = editDraft(original), next = editDraft(latest);
  const beforePlan = settings(before, original), localPlan = settings(draft, original);
  if (beforePlan.timezone !== localPlan.timezone || JSON.stringify(beforePlan.timing) !== JSON.stringify(localPlan.timing)) {
    const { frequency, time, days, at, expression, timezone } = draft;
    Object.assign(next, { frequency, time, days, at, expression, timezone });
  }
  if (before.title !== draft.title) next.title = draft.title;
  if (before.prompt !== draft.prompt) next.prompt = draft.prompt;
  if (before.sessionMode !== draft.sessionMode) next.sessionMode = draft.sessionMode;
  return next;
}

type Preview = { at: string; error?: never } | { error: string; at?: never };

/** Validate before asking the host to create the dedicated conversation. */
export function previewSchedule(input: Pick<ScheduleSettings, "timing" | "timezone">, now = new Date()): Preview {
  const next = previewScheduleTime(input, now);
  switch (next.error) {
    case "timezone": return { error: t("请选择有效时区，例如 Asia/Shanghai。") };
    case "expression": return { error: t("找不到下次执行时间，请检查计划。") };
    case "date": return { error: t("请选择这个时区内有效的日期和时间。") };
    case "past": return { error: t("单次任务需要选择未来的时间。") };
    default: return { at: next.at };
  }
}

export function dailyPlanPrompt(timezone: string) {
  return [
    t("按 {0} 确定今天的日期和星期。优先用文末的计划，没贴计划时只读工作区的「每日计划.md」。先找指定日期，再按星期查找。", timezone),
    t("今日训练按原计划列出。休息日也要整理采购。"),
    t("合并今天各餐同名、同单位的食材，每项只扣一次今天确认的库存，只列需要购买的差额。"),
    t("仅将确认要买的食材写成清单，每行以「- [ ] 」开头，写明名称和数量。训练和待确认事项用普通文字。"),
    t("缺计划、库存不明或单位不一致时列为待确认，不猜测。只在本对话回复，不改文件、不下单、不转发。"),
  ].join("\n");
}

export function scheduleDestinations(conversations: Conversation[], botId: string) {
  const all = new Map(conversations.map(c => [c.id, c]));
  const destinations = new Map<string, { label: string; group: boolean; available: boolean }>();
  const counts = new Map<string, number>();
  for (const chat of conversations) {
    if (!chat.botIds.includes(botId)) continue;
    const parent = chat.parentId ? all.get(chat.parentId) : undefined;
    const { group, available } = scheduleDestination(chat, parent, botId);
    const name = parent ? `${parent.title} / ${chat.title}` : chat.title;
    const label = group ? t("群聊 · {0}", name) : t("私聊 · {0}", name);
    destinations.set(chat.id, { label, group, available });
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  // Even two rooms of the same kind may share a display name.
  for (const [id, item] of destinations) {
    if (counts.get(item.label)! > 1) item.label += ` · ${id.slice(-8)}`;
  }
  return destinations;
}

export function groupNotice() {
  return t("群成员能看到结果。任务原文可能以你的名义发到群里，并使用群聊上下文。");
}
