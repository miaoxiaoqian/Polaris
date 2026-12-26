import { z } from "zod";
import { idSchema, type Conversation } from "./index.js";

/** A topic inherits its parent room's visibility and availability. */
export function scheduleDestination(chat: Conversation, parent: Conversation | undefined, botId: string) {
  return {
    group: chat.type === "group" || parent?.type === "group",
    available: chat.botIds.includes(botId) && !chat.archived &&
      (!chat.parentId || parent?.id === chat.parentId && !parent.archived && parent.botIds.includes(botId)),
  };
}

export const scheduleTimingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cron"), expression: z.string().trim().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("once"), at: z.string().trim().min(1).max(120) }).strict(),
]);
export const scheduleSettingsSchema = z.object({
  title: z.string().trim().min(1).max(200), prompt: z.string().trim().min(1).max(4000),
  timezone: z.string().trim().min(1).max(100), timing: scheduleTimingSchema,
  sessionMode: z.enum(["new_per_run", "reuse"]),
}).strict();
const base = { requestId: idSchema, conversationId: idSchema };
const existing = { ...base, id: z.string().regex(/^[a-f0-9]{8}$/), expectedUpdatedAt: z.string().datetime() };
export const scheduleMutationSchema = z.discriminatedUnion("action", [
  z.object({ ...base, action: z.literal("create"), settings: scheduleSettingsSchema }).strict(),
  z.object({ ...existing, action: z.literal("update"), settings: scheduleSettingsSchema }).strict(),
  z.object({ ...existing, action: z.literal("enabled"), enabled: z.boolean() }).strict(),
  z.object({ ...existing, action: z.literal("remove") }).strict(),
]);
// Newest first, with no raw error strings, engine output or process/claim IDs.
const scheduleRunSchema = z.object({
  ranAt: z.string().datetime(),
  resultMessageId: idSchema.optional(),
  scheduled: z.literal(true).optional(),
  outcome: z.enum(["started", "completed", "failed", "missed", "budget_exhausted", "unconfirmed", "muted", "submitted"]),
});
export type ScheduleRun = z.infer<typeof scheduleRunSchema>;
const taskVersion = z.number().int().nonnegative();
export const scheduleTodoSchema = z.object({
  action: z.literal("todo"), messageId: idSchema, version: taskVersion,
  title: z.string().trim().min(1).max(200).regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+$/u),
}).strict();
export type ScheduleTodo = z.infer<typeof scheduleTodoSchema>;
export const scheduleTodoReceiptSchema = z.object({
  jobId: z.string().regex(/^[a-f0-9]{8}$/), messageId: idSchema, taskId: z.string().uuid(), created: z.boolean(),
});
// The text is read separately, after verifying the original message still exists.
export const scheduleAnswerSchema = z.object({
  jobId: z.string().regex(/^[a-f0-9]{8}$/), conversationId: idSchema, messageId: idSchema,
  ranAt: z.string().datetime(), text: z.string().trim().min(1).max(32768),
  todo: z.object({ version: taskVersion, taskId: z.string().uuid().optional(), removed: z.literal(true).optional() }).optional(),
});
export type ScheduleAnswer = z.infer<typeof scheduleAnswerSchema>;
export const scheduledTaskSchema = scheduleSettingsSchema.extend({
  // Legacy stores allow one-shot jobs without targetAt. Keep those visible for
  // repair/removal; the mutation schema above still requires a nonempty time.
  timing: z.union([scheduleTimingSchema, z.object({ kind: z.literal("once"), at: z.literal("") }).strict()]),
  validationError: z.literal("missing_run_time").optional(),
  id: z.string(), conversationId: idSchema, enabled: z.boolean(), updatedAt: z.string(),
  nextRunAt: z.string().nullable(), lastRunAt: z.string().nullable(), lastError: z.string().nullable(),
  recentRuns: z.array(scheduleRunSchema).max(10).optional(),
  resumeRequiresNewTime: z.literal(true).optional(),
  deliveryMode: z.enum(["agent", "notify"]),
});
export const scheduledTasksSchema = z.object({
  jobs: z.array(scheduledTaskSchema), schedulerAvailable: z.boolean(),
  // Older Hubs and clients strictly validate each job, but ignore new list
  // fields. Keep the consent revision stable across normal executions.
  briefRevisions: z.record(z.string().regex(/^[a-f0-9]{8}$/), z.string().datetime()).optional(),
});
export const scheduleResultSchema = z.discriminatedUnion("ok", [
  /** `id` is the created job, when the Bot reports it. */
  z.object({ ok: z.literal(true), id: z.string().regex(/^[a-f0-9]{8}$/).optional(), enabled: z.boolean().optional() }),
  z.object({ ok: z.literal(false), error: z.enum(["invalid_schedule", "schedule_conflict", "schedule_not_found", "scheduler_unavailable", "operation_uncertain"]) }),
]);
export type ScheduleSettings = z.infer<typeof scheduleSettingsSchema>;
export type ScheduleMutation = z.infer<typeof scheduleMutationSchema>;
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;
