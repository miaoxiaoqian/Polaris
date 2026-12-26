import { z } from "zod";
import { idSchema } from "./id.js";
import { scheduledTasksSchema } from "./schedules.js";

const channel = z.enum(["feishu", "weixin"]);
const version = z.string().regex(/^[a-f0-9]{64}$/);
const target = { botId: idSchema, jobId: z.string().regex(/^[a-f0-9]{8}$/) };
const approval = { ...target, conversationId: idSchema, expectedUpdatedAt: z.string().datetime(), version };

// The host selects the recipient from its private binding. Clients cannot
// supply an address, a text body, or a message ID for external delivery.
export const briefChangeSchema = z.discriminatedUnion("mode", [
  z.object({ channel, version, mode: z.literal("off") }).strict(),
  z.object({ channel, ...approval, mode: z.literal("query") }).strict(),
  z.object({ channel: z.literal("feishu"), ...approval, mode: z.literal("push") }).strict(),
]);
export type BriefChange = z.infer<typeof briefChangeSchema>;

export const briefSettingSchema = z.discriminatedUnion("mode", [
  z.object({ channel, version, mode: z.literal("off") }),
  z.object({ channel, version, ...target, mode: z.enum(["query", "push"]),
    state: z.enum(["waiting", "ready", "checking", "sent", "unconfirmed", "review"]) }),
]);
export type BriefSetting = z.infer<typeof briefSettingSchema>;
export const briefSettingsSchema = z.array(briefSettingSchema).max(2);
export const hostSchedulesSchema = scheduledTasksSchema.extend({ briefs: briefSettingsSchema.optional() });

export const SCHEDULE_REPLY_CAPABILITY = "scheduleReply.v1";
export const scheduledReplySchema = z.object({ jobId: target.jobId, messageId: idSchema }).strict();
