import { createHash } from "node:crypto";
import { z } from "zod";
import { conversationSchema, idSchema } from "../client-protocol/index.js";
import { scheduleMutationSchema, scheduleResultSchema, type ScheduledTask, type ScheduleRun } from "../client-protocol/schedules.js";
import type { CronJobRecord } from "../state/cron-store-schema.js";
import { buildCronInput } from "../tools/cron-add-tool.js";
import { LocaleSchema } from "../runtime/locale.js";
import { buildCoreConversationKey, stableCoreNumericId } from "../core/message-normalizer.js";
import { createCronSnapshotter } from "../runtime/cron-snapshot.js";
import { redactSecrets } from "../runtime/secret-redaction.js";
import { GatewayReceipts } from "./receipts.js";
import type { GatewayChannel } from "./channel.js";
import type { GatewayServiceOptions } from "./service.js";
import { SCHEDULE_REPLY_CAPABILITY } from "../client-protocol/schedule-briefs.js";

/** Live hint only. Older hosts reject unknown socket methods. Never replay
 * a notification from the durable outbox after a restart or a disconnect. */
export async function notifyScheduledReply(
  hub: Pick<GatewayChannel["transport"], "capabilities" | "requestLive">, jobId: string, messageId: string,
) {
  if (hub.capabilities.includes(SCHEDULE_REPLY_CAPABILITY))
    await hub.requestLive("schedule.reply", { jobId, messageId }, AbortSignal.timeout(3_000));
}

function recentRuns(job: CronJobRecord): ScheduleRun[] {
  const runs = job.runHistory.map<ScheduleRun>(({ ranAt, success, outcome, resultMessageId, scheduled }) => ({
    ranAt, outcome: outcome ?? (success ? "completed" : "failed"),
    ...(success && !outcome && resultMessageId && { resultMessageId, ...(scheduled && { scheduled }) }),
  })).reverse();
  // Admission disables a one-shot before it has an outcome. A recovered
  // unknown claim already has a history row, including on older stores.
  const claim = job.runOnceExecution;
  if (job.runOnce && claim?.status === "started") runs.unshift({ ranAt: claim.startedAt, outcome: "started" });
  if (claim?.status === "unknown" && runs[0]?.ranAt === claim.startedAt) runs[0] = { ranAt: claim.startedAt, outcome: "unconfirmed" };
  return runs.slice(0, 10);
}

/** App task management uses the worker's existing durable store and scheduler.
 * Historical lark:gw_ keys are retained; no Feishu transport is involved. */
export function gatewaySchedules(options: GatewayServiceOptions, channel: GatewayChannel) {
  const receipts = new GatewayReceipts(options.stateDir);
  return async (method: string, raw: unknown) => {
    const runtime = options.runtime.cronRuntime;
    if (!runtime) return { ok: false, error: "scheduler_unavailable" };
    if (method === "schedules.list") {
      z.object({}).strict().parse(raw);
      const now = new Date();
      const snapshot = createCronSnapshotter(now);
      const visible = (await runtime.store.list()).filter(job => job.channel === "lark" && job.larkChatId?.startsWith("gw_"));
      const jobs: ScheduledTask[] = visible.map(job => ({
        id: job.id, conversationId: job.larkChatId!, title: job.description || job.prompt.slice(0, 80), prompt: job.prompt,
        timezone: job.timezone ?? "UTC", timing: job.runOnce ? { kind: "once", at: job.targetAt ?? "" } : { kind: "cron", expression: job.cronExpr },
        ...(job.runOnce && !job.targetAt ? { validationError: "missing_run_time" as const } : {}),
        ...(job.runOnce && !job.enabled && job.targetAt && Date.parse(job.targetAt) <= now.getTime()
          ? { resumeRequiresNewTime: true as const } : {}),
        sessionMode: job.sessionMode, deliveryMode: job.deliveryMode, enabled: job.enabled, updatedAt: job.updatedAt,
        nextRunAt: snapshot(job).nextRunAt, lastRunAt: job.lastRunAt ?? null, lastError: job.lastError ? redactSecrets(job.lastError) : null,
        recentRuns: recentRuns(job),
      }));
      const eligible = visible.filter(job => !job.runOnce && !job.mute && job.enabled && job.deliveryMode === "agent"
        && job.chatType === "private" && /^[a-f0-9]{8}$/.test(job.id));
      return { jobs, schedulerAvailable: true, ...(eligible.length && {
        briefRevisions: Object.fromEntries(eligible.map(job => [job.id, job.scheduleUpdatedAt ?? job.createdAt])),
      }) };
    }
    const { userId, locale, mutation } = z.object({ userId: idSchema, locale: LocaleSchema, mutation: scheduleMutationSchema }).strict().parse(raw);
    // Even replays check the Bot's current membership before accessing receipts.
    const conversation = conversationSchema.parse(await channel.transport.request("conversation", { conversationId: mutation.conversationId }));
    if (!conversation.botIds.includes(options.botId)) throw new Error("bot_forbidden");
    const key = buildCoreConversationKey(conversation.id);
    // Keep the original key for at-most-once execution. Reusing it for a
    // different destination or edit must never replay a success to the Hub.
    const requestDigest = createHash("sha256").update(JSON.stringify(mutation)).digest("hex");
    const apply = async (): Promise<z.infer<typeof scheduleResultSchema>> => {
      let input;
      if (mutation.action === "create" || mutation.action === "update") {
        const s = mutation.settings;
        try {
          input = await buildCronInput({ prompt: s.prompt, description: s.title, timezone: s.timezone, sessionMode: s.sessionMode, deliveryMode: "agent",
            ...(s.timing.kind === "once" ? { at: s.timing.at } : { cron: s.timing.expression }) }, {
            stateDir: options.stateDir, channel: "lark", chatId: stableCoreNumericId(key), userId: stableCoreNumericId(`user:gwuser_${userId}`),
            chatType: conversation.type === "group" ? "group" : "private", conversationKey: key, larkChatId: conversation.id, locale,
          });
        } catch { return { ok: false, error: "invalid_schedule" }; }
      }
      let created: string | undefined, editedEnabled: boolean | undefined;
      if (mutation.action === "create") created = (await runtime.store.add(input!)).id;
      else {
        const old = await runtime.store.get(mutation.id);
        if (!old || old.channel !== "lark" || old.larkChatId !== conversation.id) return { ok: false, error: "schedule_not_found" };
        if (mutation.action === "update" && conversation.type === "group") editedEnabled = old.enabled;
        if (old.updatedAt !== mutation.expectedUpdatedAt) return { ok: false, error: "schedule_conflict" };
        if (mutation.action === "enabled" && mutation.enabled && old.runOnce && (!old.targetAt || Date.parse(old.targetAt) <= Date.now())) return { ok: false, error: "invalid_schedule" };
        try {
          if (mutation.action === "remove") await runtime.store.remove(old.id, mutation.expectedUpdatedAt);
          else await runtime.store.update(old.id, mutation.action === "enabled" ? { enabled: mutation.enabled } : {
            // An edit in the owner panel or CLI is not a request to retry a
            // disabled one-shot whose previous outcome is unknown.
            enabled: old.enabled,
            prompt: input!.prompt, description: input!.description, cronExpr: input!.cronExpr, timezone: input!.timezone,
            runOnce: input!.runOnce ?? false, targetAt: input!.targetAt ?? null, sessionMode: input!.sessionMode,
          }, mutation.expectedUpdatedAt);
        } catch (error) {
          if (error instanceof Error && error.message === "schedule_conflict") return { ok: false, error: "schedule_conflict" };
          throw error;
        }
      }
      await runtime.scheduler.refresh();
      // The Hub records an App-created group task by this ID (`group-schedules.ts`).
      return { ok: true, ...(created ? { id: created } : {}), ...(editedEnabled !== undefined ? { enabled: editedEnabled } : {}) };
    };
    const receipt = await receipts.run(`schedule:${userId}:${mutation.requestId}`, async () => ({ ...await apply(), requestDigest }));
    // Older receipts do not prove which parameters were accepted. The
    // operator can check the list without replaying an ambiguous change.
    const saved = z.object({ requestDigest: z.string() }).safeParse(receipt.result);
    if (!receipt.ok || !saved.success || saved.data.requestDigest !== requestDigest) return { ok: false, error: "operation_uncertain" };
    return scheduleResultSchema.parse(receipt.result);
  };
}
