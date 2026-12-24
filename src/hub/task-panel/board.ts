import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HubError, type HubStore } from "../store.js";
import { blocksText, type Block, type Conversation } from "../../client-protocol/index.js";
import {
  anyRun,
  isRunActive,
  RUN_DELIVERY_ANSWER_ELEMENT,
  RUN_FINAL_ANSWER_ELEMENT,
} from "../../client-protocol/run.js";
import { parseStoredDeliveryTurnOutcome } from "../../client-protocol/bot-messages.js";
import type { Incoming } from "./inbox.js";

type Channel = "feishu" | "tasklist" | "weixin";
const uid = z.string().uuid();
const action = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), requestId: uid, text: z.string().trim().min(1).max(4000) }).strict(),
  z.object({ op: z.literal("dispatch"), id: uid, botId: z.string().min(1).max(128) }).strict(),
  z.object({ op: z.literal("dismiss"), id: uid }).strict(),
]);
type Receipt = {
  id: string;
  bot_id: string;
  message_id: string;
  conversation_id: string;
  started_at: number;
  status: string | null;
  outcome_json: string | null;
};
type Reply = { status: string; blocks_json: string };
function settlement(row: Receipt, replies: Reply[]) {
  const outcome = parseStoredDeliveryTurnOutcome(row.outcome_json)?.outcome;
  let failed = ["failed", "cancelled"].includes(row.status ?? "") || (!!outcome && outcome !== "completed");
  let incomplete = false;
  const parts: string[] = [];
  for (const m of replies) {
    failed ||= m.status === "error";
    incomplete ||= m.status === "streaming" || m.status === "pending";
    for (const b of JSON.parse(m.blocks_json) as Block[]) {
      if (b.type === "text") parts.push(b.text);
      if (b.type === "card" && b.extra?.scopedRun !== undefined) continue;
      const run = b.type === "run" ? b : b.type === "card" ? anyRun(b) : undefined;
      if (run) {
        incomplete ||=
          b.type === "card"
            ? isRunActive(run.phase as Parameters<typeof isRunActive>[0])
            : !["done", "error", "interrupted", "completed", "stopped"].includes(run.phase);
        failed ||= ["error", "interrupted", "stopped", "partial"].includes(run.phase);
      }
      if (b.type === "card") {
        if (!run) parts.push(blocksText([b]));
        else
          for (const e of b.elements)
            if (
              e.type === "markdown" &&
              e.text &&
              (e.name === RUN_FINAL_ANSWER_ELEMENT ||
                e.name === RUN_DELIVERY_ANSWER_ELEMENT ||
                /^md_\d+$/.test(e.id ?? ""))
            )
              parts.push(e.text);
      }
    }
  }
  const result = parts.join("\n\n").trim();
  if (/^【[^】\n]+】\s*未完成|^只接受 TaroBird 单聊|暂不可达或未授权，未向它发任务/m.test(result))
    failed = true;
  const unsure =
    !result ||
    incomplete ||
    row.status !== "accepted" ||
    /已提交，尚未拿到最终答复|投递未确认|回执未取回|没有完整的执行结果|无文本答复，请检查目标会话|答复有截断|上次任务尚未确认/.test(
      result,
    );
  const state = failed ? "failed" : unsure ? "review" : "done";
  return {
    state,
    result: (
      result || (failed ? `执行未成功：${outcome ?? row.status}` : "没有收到明确的最终答复，请核对会话。")
    ).slice(0, 65536),
  };
}
export class TaskBoard {
  private get db() {
    return this.store.db;
  }
  constructor(
    private store: HubStore,
    private workspace: (id: string) => Promise<string | undefined>,
    private announce: (c: Conversation, owner: string) => Promise<void>,
  ) {}
  async init() {
    await this.db.transaction(async () => {
      await this.db.run(`CREATE TABLE IF NOT EXISTS task_plugin_items(
        id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,external_id TEXT NOT NULL,
        text TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued',received_at INTEGER NOT NULL,
        started_at INTEGER,finished_at INTEGER,bot_id TEXT,bot_name TEXT,conversation_id TEXT,message_id TEXT,result TEXT,
        UNIQUE(owner_id,source,scope,external_id))`);
      await this.db.run(
        "CREATE INDEX IF NOT EXISTS task_plugin_state ON task_plugin_items(state,received_at)",
      );
      await this.db.run(
        `CREATE TABLE IF NOT EXISTS task_plugin_offsets(source TEXT,scope TEXT,pos TEXT NOT NULL,PRIMARY KEY(source,scope))`,
      );
    });
  }
  cursor(source: Channel, scope: string) {
    return this.db.serial(
      async () =>
        (
          await this.db.get<{ pos: string }>(
            "SELECT pos FROM task_plugin_offsets WHERE source=? AND scope=?",
            [source, scope],
          )
        )?.pos,
    );
  }
  private insert(owner: string, source: string, scope: string, item: Incoming) {
    return this.db.run(
      `INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,source,scope,external_id) DO NOTHING`,
      [randomUUID(), owner, source, scope, item.id, item.text, Date.now()],
    );
  }
  async importPage(source: Channel, scope: string, items: Incoming[], pos: string) {
    await this.db.transaction(async () => {
      await this.store.requireOwner("owner");
      for (const item of items) await this.insert("owner", source, scope, item);
      await this.db.run("INSERT OR REPLACE INTO task_plugin_offsets VALUES(?,?,?)", [source, scope, pos]);
    });
  }
  async read(owner: string) {
    const items = await this.db.serial(async () => {
      await this.store.requireOwner(owner);
      return this.db.all(
        `SELECT id,source,text,CASE WHEN state='active' AND started_at<? THEN 'review' ELSE state END AS state,received_at,started_at,finished_at,bot_id,bot_name,conversation_id,result
        FROM task_plugin_items WHERE owner_id=? AND state!='dismissed'
        ORDER BY state IN ('queued','active','review') DESC,received_at DESC,rowid DESC LIMIT 300`,
        [Date.now() - 86400000, owner],
      );
    });
    const bots = (await this.store.bots(owner))
      .filter((b) => b.role !== "worker" && b.role !== "dispatcher")
      .map((b) => ({ id: b.id, name: b.name, online: !!b.online }));
    return { items, bots };
  }
  async act(owner: string, raw: unknown, validate: () => Promise<unknown>) {
    const parsed = action.safeParse(raw);
    if (!parsed.success) throw new HubError("invalid_task");
    const input = parsed.data;
    await this.db.serial(async () => {
      await validate();
      await this.store.requireOwner(owner);
    });
    const workspacePath = input.op === "dispatch" ? await this.workspace(input.botId) : undefined;
    const sent = await this.db.transaction(async () => {
      await validate();
      await this.store.requireOwner(owner);
      if (input.op === "create") {
        await this.insert(owner, "manual", "manual", { id: input.requestId, text: input.text });
        return;
      }
      const row = await this.db.get<{ text: string }>(
        "SELECT text FROM task_plugin_items WHERE owner_id=? AND id=? AND state='queued'",
        [owner, input.id],
      );
      if (!row) throw new HubError("task_not_queued", 409);
      if (input.op === "dismiss") {
        await this.db.run("UPDATE task_plugin_items SET state='dismissed',finished_at=? WHERE id=?", [
          Date.now(),
          input.id,
        ]);
        return;
      }
      const bot = await this.db.get<{ name: string }>(
        "SELECT name FROM bots WHERE id=? AND deleted_at IS NULL AND online=1 AND role NOT IN ('worker','dispatcher')",
        [input.botId],
      );
      if (!bot) throw new HubError("bot_unavailable", 409);
      const cid = randomUUID();
      const c = await this.store.createConversationInTransaction(
        owner,
        [input.botId],
        "任务 · " + row.text.replace(/\s+/g, " ").slice(0, 48),
        cid,
        { type: "direct", workspacePath },
      );
      const { message, event } = await this.store.sendMessageInTransaction(owner, {
        conversationId: c.id,
        clientMsgId: randomUUID(),
        text: row.text,
        attachments: [],
      });
      await this.db.run(
        "UPDATE task_plugin_items SET state='active',bot_id=?,bot_name=?,conversation_id=?,message_id=?,started_at=? WHERE id=?",
        [input.botId, bot.name, c.id, message.id, Date.now(), input.id],
      );
      return { event, c };
    });
    if (sent) {
      try {
        await this.announce(sent.c, owner);
      } finally {
        if (sent.event) this.store.emitCommitted([sent.event]);
      }
    }
  }
  async reconcile() {
    const ready = await this.db.serial(() =>
      this.db
        .all<Receipt>(`SELECT i.id,i.bot_id,i.message_id,i.conversation_id,i.started_at,d.status,d.outcome_json
      FROM task_plugin_items i LEFT JOIN deliveries d ON d.message_id=i.message_id AND d.bot_id=i.bot_id
      WHERE i.state='active' AND (d.status IS NULL OR d.status NOT IN ('pending','steering'))`),
    );
    for (const row of ready)
      await this.db.transaction(async () => {
        const replies = await this.db.all<Reply>(
          `SELECT status,blocks_json FROM messages WHERE conversation_id=? AND reply_to=? AND author_id=?
        AND author_type='bot' AND status!='deleted' ORDER BY created_at,rowid`,
          [row.conversation_id, row.message_id, row.bot_id],
        );
        const { state, result } = settlement(row, replies);
        await this.db.run(
          "UPDATE task_plugin_items SET state=?,result=?,finished_at=? WHERE id=? AND state='active'",
          [state, result, Date.now(), row.id],
        );
      });
  }
}
