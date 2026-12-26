import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { HubError } from "../errors.js";
import { feishuCheckSchema } from "../../client-protocol/feishu-check.js";
import { TaskBoard } from "./board.js";
import { Feishu, Weixin } from "./channels.js";
import { FeishuChatError } from "./feishu-mobile.js";
import { pollDelay } from "./channel-retry.js";
import { MobileBridge } from "./mobile.js";
import { MobileSpeech } from "./mobile-speech.js";
import type { AnnounceConversation } from "./mobile-chat.js";
import { readChannelConfig } from "./channel-config.js";
import { ScheduleBriefs, type ReadSchedules } from "./briefs.js";

function channelStatus(error: unknown, willRevalidate: boolean) {
  if (error instanceof FeishuChatError)
    return error.issue === "chat_scope" ? "单聊核验缺少权限，请检查 im:chat:read" : "未确认是所选单聊，请核对会话";
  switch (error instanceof Error && error.message) {
    case "expired":
      return willRevalidate ? "正在重新验证" : "需重新授权";
    case "permissions":
      return "请检查访问权限";
    case "rate_limit":
      return "服务限流，稍后重试";
    default:
      return "重连中";
  }
}

export class TaskPanelPlugin {
  private root = new AbortController();
  private subscriptions = new AbortController();
  private jobs = new Set<Promise<void>>();
  private revision?: string;
  private feishuProbe?: { key: string; busy: boolean };
  private channels = { feishu: "未配置", tasklist: "未配置", weixin: "未配置" };
  private error = false;
  private readonly bridge: MobileBridge;
  readonly briefs: ScheduleBriefs;
  private modes: Partial<
    Record<"weixin" | "feishu", { mode: "tasks" | "hub" | "agent"; voice: boolean; notify: boolean }>
  > = {};
  private defaultCapture: "marked" | "requests" = "marked";
  private synced: Partial<Record<"feishu" | "tasklist" | "weixin", number>> = {};

  constructor(
    readonly board: TaskBoard,
    private dir: string,
    private transport: typeof fetch = fetch,
    announce?: AnnounceConversation,
    speech = new MobileSpeech(dir, transport),
    readSchedules?: ReadSchedules,
  ) {
    this.briefs = new ScheduleBriefs(board.store, dir, readSchedules);
    this.bridge = new MobileBridge(board, speech, announce, this.briefs);
  }
  async start() {
    await this.board.init();
    await this.reloadChannels();
    this.run(
      this.root.signal,
      async () => {
        await this.reloadChannels();
        await this.board.reconcile();
        this.error = false;
        return 3000;
      },
      () => {
        this.error = true;
      },
    );
  }

  async reloadChannels() {
    const previous = this.revision;
    const state = await readChannelConfig(this.dir, previous).catch(() => ({
      revision: "invalid",
      config: undefined,
    }));
    if (!state || this.root.signal.aborted || previous !== this.revision || state.revision === previous)
      return;
    this.revision = state.revision;
    this.feishuProbe = state.config?.feishu ? { key: randomUUID(), busy: false } : undefined;
    // An old long poll must not import items, save its cursor or turn the
    // status green after the user changes accounts or removes access.
    this.subscriptions.abort();
    this.subscriptions = new AbortController();
    this.synced = {};
    const { config } = state;
    const status = config ? "未配置" : "配置或权限有误";
    this.channels = { feishu: status, tasklist: status, weixin: status };
    this.defaultCapture = config?.capture ?? "marked";
    this.bridge.configure(config?.speech);
    this.modes = {};
    for (const key of ["feishu", "weixin"] as const) {
      const mobile = config?.[key]?.mobile;
      if (mobile) {
        const { mode, voice, notify } = mobile;
        this.modes[key] = { mode, voice, notify };
      }
    }
    if (Object.values(this.modes).some((m) => m.notify)) {
      const signal = AbortSignal.any([this.root.signal, this.subscriptions.signal]);
      this.run(
        signal,
        async () => {
          await this.bridge.notify(signal);
          return 6000;
        },
        () => {
          this.error = true;
        },
      );
    }
    const feishu = config?.feishu && new Feishu(config.feishu, this.transport,
      (scope, ids) => this.bridge.claimedFeishu(scope, ids));
    const weixin = config?.weixin && new Weixin(config.weixin, this.transport);
    const signal = AbortSignal.any([this.root.signal, this.subscriptions.signal]);
    await this.briefs.configure(state.revision, signal, feishu, weixin);
    if (signal.aborted) return;
    if (feishu) this.connect(feishu);
    if (config?.tasklist) this.connect(new Feishu(config.tasklist, this.transport));
    if (weixin) this.connect(weixin);
  }

  private connect(channel: Feishu | Weixin) {
    const { kind, scope } = channel;
    let revalidating = false;
    const signal = AbortSignal.any([this.root.signal, this.subscriptions.signal]);
    this.channels[kind] = "连接中";
    this.run(
      signal,
      async () => {
        const pos = await this.board.cursor(kind, scope);
        const capture = (await this.board.capture("owner")) ?? this.defaultCapture;
        signal.throwIfAborted();
        const page = await channel.poll(pos, signal, capture === "requests");
        signal.throwIfAborted();
        if (kind !== "tasklist" && channel.mobile && "mobile" in page && page.mobile) {
          for (const message of page.mobile) {
            signal.throwIfAborted();
            const enabled = ((await this.board.capture("owner")) ?? this.defaultCapture) === "requests";
            await this.bridge.deliver(kind, scope, channel.mobile, message, enabled, signal);
          }
        }
        signal.throwIfAborted();
        if (page.items.length || pos !== page.pos)
          await this.board.importPage(kind, scope, page.items, page.pos, signal);
        signal.throwIfAborted();
        this.synced[kind] = Date.now();
        revalidating = false;
        this.channels[kind] = "已连接";
        return page.delay;
      },
      (e) => {
        // Feishu can obtain a new tenant token, iLink requires a new binding.
        this.channels[kind] = channelStatus(e, kind !== "weixin" && !revalidating);
        if (e instanceof Error && e.message === "expired") revalidating = true;
      },
    );
  }
  private run(signal: AbortSignal, run: () => Promise<number>, error: (e: unknown) => void) {
    const job = this.loop(signal, run, error);
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job));
  }
  private async loop(signal: AbortSignal, run: () => Promise<number>, error: (e: unknown) => void) {
    let backoff = 5000;
    while (!signal.aborted) {
      let delay: number;
      try {
        delay = await run();
        backoff = 5000;
      } catch (e) {
        if (signal.aborted) return;
        error(e);
        delay = pollDelay(backoff, e);
        backoff = Math.min(300000, backoff * 2);
      }
      await wait(delay, undefined, { signal, ref: false }).catch(() => {});
    }
  }
  // The paired device can inspect only the binding it just saw. Neither
  // the revision on disk nor any provider identifier leaves the host.
  async checkFeishu(key: string, signal: AbortSignal, validate: () => Promise<unknown>) {
    const probe = this.feishuProbe;
    const revision = this.revision;
    const changed = () => new HubError("channel_changed", 409);
    if (!probe || probe.key !== key || !revision) throw changed();
    if (probe.busy) throw new HubError("channel_check_busy", 409);
    probe.busy = true;
    const active = AbortSignal.any([
      this.root.signal, this.subscriptions.signal, signal, AbortSignal.timeout(32_000),
    ]);
    try {
      const state = await readChannelConfig(this.dir);
      if (!state?.config.feishu || state.revision !== revision) throw changed();
      // The owner or the selected account can change between the grant,
      // the history sample and the private chat lookup. Stop at that step.
      const inspect: typeof fetch = async (url, options) => {
        if (await readChannelConfig(this.dir, revision)) throw changed();
        await validate();
        active.throwIfAborted();
        return this.transport(url, options);
      };
      const result = await new Feishu(state.config.feishu, inspect).check(active);
      if (await readChannelConfig(this.dir, revision)) throw changed();
      active.throwIfAborted();
      return feishuCheckSchema.parse(result);
    } catch (error) {
      if (this.feishuProbe !== probe) throw changed();
      if (error instanceof HubError) throw error;
      throw new HubError("channel_check_unavailable", 503);
    } finally {
      probe.busy = false;
    }
  }
  async talk(
    owner: string,
    device: string,
    raw: unknown,
    signal: AbortSignal,
    validate: () => Promise<unknown>,
  ) {
    const active = AbortSignal.any([
      signal,
      this.root.signal,
      this.subscriptions.signal,
      AbortSignal.timeout(150_000),
    ]);
    return this.bridge.turn(owner, device, raw, active, validate);
  }
  async read(owner: string, view?: Parameters<TaskBoard["read"]>[1]) {
    const page = await this.board.read(owner, view);
    const capture = await this.board.capture(owner);
    // A poll or account reload can finish during either read. Copy the channel
    // status, mode and last successful sync together without yielding.
    return {
      ...page,
      channels: { ...this.channels },
      ...(this.feishuProbe && { feishuCheck: this.feishuProbe.key }),
      mobile: { ...this.bridge.summary(), modes: { ...this.modes } },
      receiptError: this.error,
      capture: capture ?? this.defaultCapture,
      synced: { ...this.synced },
    };
  }
  stop() {
    this.root.abort();
  }
  async close() {
    this.stop();
    await Promise.allSettled(this.jobs);
  }
}
