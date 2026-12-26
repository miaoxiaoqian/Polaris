import { randomUUID } from "node:crypto";
import type { BriefChange, BriefSetting } from "../../client-protocol/schedule-briefs.js";
import { scheduledTasksSchema, type ScheduledTask } from "../../client-protocol/schedules.js";
import { privateScheduleChatInTransaction, scheduleAnswerInTransaction } from "../schedule-answer.js";
import { HubError, type HubStore } from "../store.js";
import { readChannelConfig } from "./channel-config.js";
import type { Feishu, Weixin } from "./channels.js";
import { claimMobileInTransaction, concise, digest } from "./mobile-chat.js";

type Source = BriefSetting["channel"];
type Subscription = {
  source: Source; revision: string; binding: string; bot_id: string; job_id: string;
  mode: "query" | "push"; plan: string; since_ms: number; verified_ms: number | null; attempt: string | null;
  state: "waiting" | "ready" | "sent" | "unconfirmed";
};
type Binding = {
  id: string; scope: string; file: string; signal: AbortSignal; lease: AbortController;
  prepare?: Feishu["prepareBrief"];
};
export type ReadSchedules = (botId: string) => Promise<unknown>;
const conflict = () => new HubError("brief_conflict", 409);
const receiptKey = (row: Subscription, messageId: string) =>
  digest("schedule", row.binding, row.bot_id, row.job_id, messageId);
const noBrief = "还没开启手机简报。请在 Polaris 的定时任务中选择一条私聊计划。";
const unavailable = "暂时无法读取今天的简报，请在 Polaris 核对计划和结果对话。";
const pending = "今天还没有新的定时简报。只读取开启后按时执行的结果。";

function plan(job: ScheduledTask | undefined, revisions?: Record<string, string>) {
  if (!job?.enabled || !revisions?.[job.id] || job.deliveryMode !== "agent" || job.timing.kind !== "cron") return;
  return digest(job.id, job.conversationId, revisions[job.id]!, job.title, job.prompt,
    job.timing.expression, job.timezone, job.sessionMode);
}

export function currentBriefRun(job: Pick<ScheduledTask, "recentRuns" | "timezone">, since: number,
  push?: string, now = Date.now()) {
  const run = job.recentRuns?.[0];
  if (run?.outcome !== "completed" || !run.scheduled || !run.resultMessageId) return false;
  const at = Date.parse(run.ranAt);
  if (!Number.isFinite(at) || at <= since || at > now ||
    (push !== undefined && (run.resultMessageId !== push || now - at > 600_000))) return false;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: job.timezone });
  return day.format(at) === day.format(now);
}

function format(text: string) {
  const clean = concise(text, 32768).replace(/<(?=at\b)/gi, "＜");
  const body = clean.length > 3500 ? concise(clean, 3500) + "\n全文请在 Polaris 查看。" : clean;
  return "今日简报\n" + body;
}

/** One explicitly selected private plan per channel. Configuration, opt-in,
 * inbound verification and the successful timer result are independent gates. */
export class ScheduleBriefs {
  private bindings = new Map<Source, Binding>();
  private sending = new Set<string>();

  constructor(private store: HubStore, private dir: string, private read?: ReadSchedules) {}

  async configure(file: string, signal: AbortSignal, feishu?: Feishu, weixin?: Weixin) {
    this.bindings.clear();
    for (const channel of [feishu, weixin]) {
      if (!channel?.briefBinding || channel.kind === "tasklist") continue;
      this.bindings.set(channel.kind, {
        id: channel.briefBinding, scope: channel.scope, file, signal, lease: new AbortController(),
        ...("prepareBrief" in channel && { prepare: channel.prepareBrief.bind(channel) }),
      });
    }
    await this.store.db.transaction(async () => {
      for (const source of ["feishu", "weixin"] as const) {
        signal.throwIfAborted();
        const row = await this.row(source);
        if (row?.binding && row.binding !== this.bindings.get(source)?.id) await this.clear(source);
      }
    });
  }

  private row(source: Source) {
    return this.store.db.get<Subscription>("SELECT * FROM task_plugin_briefs WHERE source=?", [source]);
  }
  private async clear(source: Source) {
    await this.store.db.run("INSERT OR REPLACE INTO task_plugin_briefs(source,revision) VALUES(?,?)", [source, randomUUID()]);
  }
  private async fresh(binding: Binding, signal: AbortSignal) {
    signal.throwIfAborted();
    if (await readChannelConfig(this.dir, binding.file).catch(() => { throw conflict(); })) throw conflict();
    signal.throwIfAborted();
  }
  private version(binding: Binding, row?: Subscription) {
    return digest(binding.id, row?.revision ?? "");
  }

  async settingsInTransaction(botId?: string, visible?: ScheduledTask[], revisions?: Record<string, string>): Promise<BriefSetting[]> {
    const settings: BriefSetting[] = [];
    for (const [channel, binding] of this.bindings) {
      const row = await this.row(channel);
      const version = this.version(binding, row);
      if (!row?.binding || row.binding !== binding.id) settings.push({ channel, version, mode: "off" });
      else {
        const job = botId === row.bot_id ? visible?.find(j => j.id === row.job_id) : undefined;
        const stale = botId === row.bot_id && plan(job, revisions) !== row.plan;
        settings.push({ channel, version, mode: row.mode, botId: row.bot_id, jobId: row.job_id,
          state: stale ? "review" : this.status(row, job) });
      }
    }
    return settings;
  }

  private status(row: Subscription, job?: ScheduledTask) {
    if (row.mode !== "push" || !row.verified_ms) return row.state;
    // A fresh list may arrive before the worker's notification. Never
    // display yesterday's success as the receipt for a new execution.
    if (job) {
      if (!currentBriefRun(job, row.verified_ms)) return "ready";
      if (row.attempt !== receiptKey(row, job.recentRuns![0]!.resultMessageId!))
        return Date.now() - Date.parse(job.updatedAt) < 5_000 ? "checking" : "unconfirmed";
    }
    return row.attempt && this.sending.has(row.attempt) ? "checking" : row.state;
  }

  private async find(botId: string, jobId: string) {
    if (!this.read) throw conflict();
    const list = scheduledTasksSchema.safeParse(await this.read(botId));
    if (!list.success || !list.data.schedulerAvailable) throw new HubError("scheduler_unavailable", 503);
    const jobs = list.data.jobs.filter(j => j.id === jobId);
    if (jobs.length !== 1) throw conflict();
    const job = jobs[0]!;
    return { job, key: plan(job, list.data.briefRevisions) };
  }

  async change(input: BriefChange, validate: () => Promise<unknown>) {
    const binding = this.bindings.get(input.channel);
    if (!binding) throw conflict();
    const selection = input.mode === "off" ? undefined : await this.find(input.botId, input.jobId);
    const signal = AbortSignal.any([binding.signal, binding.lease.signal]);
    await this.fresh(binding, signal);
    await this.store.db.transaction(async () => {
      await validate();
      const row = await this.row(input.channel);
      if (input.version !== this.version(binding, row) || signal.aborted) throw conflict();
      if (input.mode === "off") return this.clear(input.channel);
      if (!selection?.key) throw conflict();
      const { job, key } = selection;
      if (job.conversationId !== input.conversationId || job.updatedAt !== input.expectedUpdatedAt)
        throw conflict();
      await privateScheduleChatInTransaction(this.store, "owner", input.botId, job);
      signal.throwIfAborted();
      await this.store.db.run(
        `INSERT OR REPLACE INTO task_plugin_briefs
          (source,revision,binding,mode,bot_id,job_id,plan,since_ms,state) VALUES(?,?,?,?,?,?,?,?,?)`,
        [input.channel, randomUUID(), binding.id, input.mode, input.botId, job.id, key, Date.now(),
          input.mode === "push" ? "waiting" : "ready"],
      );
    });
    binding.lease.abort();
    binding.lease = new AbortController();
  }

  private async check(row: Subscription, signal: AbortSignal) {
    signal.throwIfAborted();
    await this.store.requireOwner("owner");
    if ((await this.row(row.source))?.revision !== row.revision) throw conflict();
  }

  /** Revoke this one channel even when the worker has been removed or is offline. */
  async disable(source: Source, scope: string, sentAt: number, incoming: AbortSignal) {
    const binding = this.bindings.get(source);
    if (!binding || binding.scope !== scope) return noBrief;
    const row = await this.store.db.serial(() => this.row(source));
    if (!row || row.binding !== binding.id) return "此渠道没有开启手机简报。";
    if (sentAt <= row.since_ms) return "设置刚刚变更，请核对后再发送「关闭简报」。";
    await this.change({ mode: "off", channel: source, version: this.version(binding, row) }, async () => {
      incoming.throwIfAborted();
      await this.store.requireOwner("owner");
    });
    return "已关闭此渠道的手机简报。定时任务和其他渠道不受影响。";
  }

  /** Only called from a validated, deduplicated inbound private message. */
  async query(source: Source, scope: string, sentAt: number, incoming: AbortSignal) {
    const binding = this.bindings.get(source);
    if (!binding || binding.scope !== scope) return { text: noBrief, signal: incoming };
    const signal = AbortSignal.any([incoming, binding.signal, binding.lease.signal]);
    try {
      const row = await this.store.db.serial(() => this.row(source));
      if (!row || row.binding !== binding.id || sentAt <= row.since_ms) return { text: noBrief, signal };
      const { job, key } = await this.find(row.bot_id, row.job_id);
      if (key !== row.plan) return { text: "计划已更改或暂停，请回到 Polaris 重新选择。", signal };
      const text = await this.store.db.transaction(async () => {
        await this.check(row, signal);
        await privateScheduleChatInTransaction(this.store, "owner", row.bot_id, job);
        const confirming = row.state === "waiting";
        if (confirming) await this.store.db.run(
          "UPDATE task_plugin_briefs SET state='ready',verified_ms=? WHERE source=? AND revision=?", [Date.now(), source, row.revision],
        );
        const prefix = confirming ? "已确认飞书单聊。以后计划完成时会发来简报。发「关闭简报」可停用。\n" : "";
        if (!currentBriefRun(job, row.since_ms)) return prefix + pending;
        const answer = await scheduleAnswerInTransaction(this.store, "owner", row.bot_id, job);
        return prefix + format(answer.text);
      });
      await this.fresh(binding, signal);
      return { text, signal };
    } catch {
      signal.throwIfAborted();
      return { text: unavailable, signal };
    }
  }

  /** The event is a wake-up, never authority to send text supplied by a Bot.
   * Read the latest run again and claim once before the outbound request. */
  async push(botId: string, jobId: string, messageId: string) {
    const binding = this.bindings.get("feishu");
    if (!binding?.prepare) return;
    const signal = AbortSignal.any([binding.signal, binding.lease.signal, AbortSignal.timeout(35_000)]);
    const db = this.store.db;
    const row = await db.serial(() => this.row("feishu"));
    if (row?.binding !== binding.id || row.mode !== "push" || row.state === "waiting" || !row.verified_ms ||
      row.bot_id !== botId || row.job_id !== jobId) return;
    await this.fresh(binding, signal);
    const key = receiptKey(row, messageId);
    const since = Math.max(row.since_ms, row.verified_ms);
    const initial = await this.find(botId, jobId);
    if (initial.key !== row.plan || !currentBriefRun(initial.job, since, messageId)) return;
    const claimed = await db.transaction(async () => {
      await this.check(row, signal);
      await privateScheduleChatInTransaction(this.store, "owner", botId, initial.job);
      if (!await claimMobileInTransaction(this.store, key)) return;
      await db.run("UPDATE task_plugin_briefs SET state='unconfirmed',attempt=? WHERE source='feishu' AND revision=?",
        [key, row.revision]);
      return true;
    });
    if (!claimed) return;
    this.sending.add(key);
    try {
      // Recipient validation can cross an edit, account change or deletion.
      // Resolve the original message only when the transport is ready.
      await this.fresh(binding, signal);
      const send = await binding.prepare(signal);
      signal.throwIfAborted();
      const { job, key: latest } = await this.find(botId, jobId);
      if (latest !== row.plan || !currentBriefRun(job, since, messageId)) return;
      const text = await db.serial(async () => {
        await this.check(row, signal);
        const answer = await scheduleAnswerInTransaction(this.store, "owner", botId, job);
        return format(answer.text);
      });
      await this.fresh(binding, signal);
      await send(text, key);
      await db.serial(() => db.run(
        "UPDATE task_plugin_briefs SET state='sent' WHERE source='feishu' AND revision=? AND attempt=?", [row.revision, key],
      ));
    } finally {
      this.sending.delete(key);
    }
  }
}
