import { setTimeout as wait } from "node:timers/promises";
import { TaskBoard } from "./board.js";
import { Feishu, Weixin } from "./channels.js";
import { readChannelConfig } from "./channel-config.js";

function channelStatus(error: unknown) {
  switch (error instanceof Error && error.message) {
    case "expired":
      return "需重新授权";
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
  private channels = { feishu: "未配置", tasklist: "未配置", weixin: "未配置" };
  private error = false;
  private defaultCapture: "marked" | "requests" = "marked";
  private synced: Partial<Record<"feishu" | "tasklist" | "weixin", number>> = {};

  constructor(
    readonly board: TaskBoard,
    private dir: string,
    private transport: typeof fetch = fetch,
  ) {}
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
    // An old long poll must not import items, save its cursor or turn the
    // status green after the user changes accounts or removes access.
    this.subscriptions.abort();
    this.subscriptions = new AbortController();
    this.synced = {};
    const { config } = state;
    const status = config ? "未配置" : "配置或权限有误";
    this.channels = { feishu: status, tasklist: status, weixin: status };
    this.defaultCapture = config?.capture ?? "marked";
    if (config?.feishu) this.connect(new Feishu(config.feishu, this.transport));
    if (config?.tasklist) this.connect(new Feishu(config.tasklist, this.transport));
    if (config?.weixin) this.connect(new Weixin(config.weixin, this.transport));
  }

  private connect(channel: Feishu | Weixin) {
    const { kind, scope } = channel;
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
        if (page.items.length || pos !== page.pos)
          await this.board.importPage(kind, scope, page.items, page.pos, signal);
        signal.throwIfAborted();
        this.synced[kind] = Date.now();
        this.channels[kind] = "已连接";
        return page.delay;
      },
      (e) => {
        this.channels[kind] = channelStatus(e);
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
        delay = backoff;
        backoff = Math.min(300000, backoff * 2);
      }
      await wait(delay, undefined, { signal, ref: false }).catch(() => {});
    }
  }
  async read(owner: string, view?: Parameters<TaskBoard["read"]>[1]) {
    return {
      ...(await this.board.read(owner, view)),
      channels: { ...this.channels },
      receiptError: this.error,
      capture: (await this.board.capture(owner)) ?? this.defaultCapture,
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
