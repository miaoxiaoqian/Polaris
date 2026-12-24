import { join } from "node:path";
import { lstat, readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { TaskBoard } from "./board.js";
import { Feishu, Weixin, configSchema } from "./channels.js";

export class TaskPanelPlugin {
  private root = new AbortController();
  private jobs: Promise<void>[] = [];
  private channels = { feishu: "未配置", tasklist: "未配置", weixin: "未配置" };
  private error = false;
  constructor(
    readonly board: TaskBoard,
    private dir: string,
  ) {}
  async start() {
    await this.board.init();
    this.jobs.push(
      this.loop(
        async () => {
          await this.board.reconcile();
          this.error = false;
          return 3000;
        },
        () => {
          this.error = true;
        },
      ),
    );
    const file = join(this.dir, "task-channels.json");
    try {
      const stat = await lstat(file);
      if (
        !stat.isFile() ||
        stat.size > 32768 ||
        stat.mode & 0o077 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw Error("unsafe");
      const config = configSchema.parse(JSON.parse(await readFile(file, "utf8")));
      if (config.feishu) this.connect(new Feishu(config.feishu));
      if (config.tasklist) this.connect(new Feishu(config.tasklist));
      if (config.weixin) this.connect(new Weixin(config.weixin));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        this.channels = { feishu: "配置或权限有误", tasklist: "配置或权限有误", weixin: "配置或权限有误" };
    }
  }
  private connect(channel: Feishu | Weixin) {
    const { kind, scope } = channel;
    this.channels[kind] = "连接中";
    this.jobs.push(
      this.loop(
        async () => {
          const pos = await this.board.cursor(kind, scope);
          const page = await channel.poll(pos, this.root.signal);
          if (!this.root.signal.aborted && (page.items.length || pos !== page.pos))
            await this.board.importPage(kind, scope, page.items, page.pos);
          this.channels[kind] = "已连接";
          return page.delay;
        },
        (e) => {
          this.channels[kind] =
            e instanceof Error && e.message === "expired"
              ? "需重新授权"
              : e instanceof Error && e.message === "permissions"
                ? "请检查会话权限"
                : "重连中";
        },
      ),
    );
  }
  private async loop(run: () => Promise<number>, error: (e: unknown) => void) {
    const { signal } = this.root;
    let backoff = 5000;
    while (!signal.aborted) {
      let delay: number;
      try {
        delay = await run();
        backoff = 5000;
      } catch (e) {
        error(e);
        delay = backoff;
        backoff = Math.min(300000, backoff * 2);
      }
      await wait(delay, undefined, { signal, ref: false }).catch(() => {});
    }
  }
  async read(owner: string) {
    return { ...(await this.board.read(owner)), channels: { ...this.channels }, receiptError: this.error };
  }
  stop() {
    this.root.abort();
  }
  async close() {
    this.stop();
    await Promise.allSettled(this.jobs);
  }
}
