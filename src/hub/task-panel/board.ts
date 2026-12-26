import { messageDeadline, validDeadline } from "../../task-deadline.js";
import { checklistEntries, checklistProgress, setChecklistEntry } from "../../task-checklist.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HubError, type HubStore } from "../store.js";
import { blocksText, type Block } from "../../client-protocol/index.js";
import {
  anyRun,
  isRunActive,
  RUN_DELIVERY_ANSWER_ELEMENT,
  RUN_FINAL_ANSWER_ELEMENT,
} from "../../client-protocol/run.js";
import { parseStoredDeliveryTurnOutcome } from "../../client-protocol/bot-messages.js";
import type { SuperAgentEngine } from "../superagent/engine.js";
import { readBoard, type PanelView } from "./list.js";
import type { Incoming } from "./inbox.js";

type Channel = "feishu" | "tasklist" | "weixin";
const uid = z.string().uuid();
const revision = z.string().regex(/^\d+$/).max(15);
const checklistInput = z.object({
  id: z.string().min(1).max(160),
  revision: z.number().int().nonnegative().safe(),
  item: z.number().int().positive().safe(),
  done: z.boolean(),
}).strict();
const detailInput = {
  notes: z.string().max(4000),
  deadline: z.string().max(24).refine(validDeadline),
  category: z
    .string()
    .refine((value) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    .transform((value) => value.trim())
    .refine((value) => value.length <= 32) // Match the input's UTF-16 maxlength.
    .optional(),
};
const requirements = z.string().trim().max(2000).optional();
const update = z
  .object({
    op: z.literal("update"),
    criteria: requirements,
    id: z.string().min(1).max(160),
    revision,
    text: z.string().trim().min(1).max(4000).optional(),
    deadline: detailInput.deadline,
    notes: detailInput.notes.optional(),
    category: detailInput.category,
  })
  .strict();
const action = z.discriminatedUnion("op", [
  update,
  z
    .object({
      op: z.literal("chat"),
      conversationId: z.string().min(1).max(256),
      messageId: z.string().min(1).max(256),
    })
    .strict(),
  z
    .object({ op: z.literal("check"), id: uid, revision: revision.optional(), done: z.enum(["yes", "no"]) })
    .strict(),
  z
    .object({
      op: z.literal("create"),
      requestId: uid,
      text: z.string().trim().min(1).max(4000),
      criteria: requirements,
      notes: detailInput.notes.optional(),
      deadline: detailInput.deadline.optional(),
      category: detailInput.category,
    })
    .strict(),
  z.object({ op: z.literal("capture"), mode: z.enum(["requests", "marked"]) }).strict(),
  z
    .object({
      op: z.literal("dispatch"),
      id: uid,
      revision: revision.optional(),
      botId: z.string().min(1).max(128),
    })
    .strict(),
  z.object({ op: z.literal("restore"), id: uid, revision }).strict(),
  z.object({ op: z.literal("dismiss"), id: uid, revision: revision.optional() }).strict(),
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
  if (/^【[^】\n]+】\s*未完成|^只接受 (?:Polaris|TaroBird) 单聊|暂不可达或未授权，未向它发任务/m.test(result))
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
    readonly store: HubStore,
    readonly engine: SuperAgentEngine,
  ) {}
  async init() {
    await this.db.transaction(async () => {
      await this.db.run(`CREATE TABLE IF NOT EXISTS task_plugin_items(
        id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,external_id TEXT NOT NULL,
        text TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued',received_at INTEGER NOT NULL,
        started_at INTEGER,finished_at INTEGER,bot_id TEXT,bot_name TEXT,conversation_id TEXT,message_id TEXT,result TEXT,
        UNIQUE(owner_id,source,scope,external_id))`);
      await this.db.run(`CREATE TABLE IF NOT EXISTS task_plugin_details(
        owner_id TEXT NOT NULL,task_id TEXT NOT NULL,notes TEXT NOT NULL,deadline TEXT NOT NULL,revision INTEGER NOT NULL,
        category TEXT NOT NULL DEFAULT '',PRIMARY KEY(owner_id,task_id))`);
      const details = await this.db.all<{ name: string }>("PRAGMA table_info(task_plugin_details)");
      if (!details.some((f) => f.name === "category"))
        await this.db.run("ALTER TABLE task_plugin_details ADD COLUMN category TEXT NOT NULL DEFAULT ''");
      await this.db.run(
        "CREATE INDEX IF NOT EXISTS task_plugin_categories ON task_plugin_details(owner_id,category,task_id) WHERE category<>''",
      );
      const fields = await this.db.all<{ name: string }>("PRAGMA table_info(task_plugin_items)");
      if (!fields.some((f) => f.name === "inferred"))
        await this.db.run("ALTER TABLE task_plugin_items ADD COLUMN inferred INTEGER NOT NULL DEFAULT 0");
      if (!fields.some((f) => f.name === "criteria"))
        await this.db.run("ALTER TABLE task_plugin_items ADD COLUMN criteria TEXT NOT NULL DEFAULT ''");
      // Only schedule results have a title chosen separately from the chat
      // body. Existing message captures keep their immutable original text.
      if (!fields.some((f) => f.name === "personal_title"))
        await this.db.run("ALTER TABLE task_plugin_items ADD COLUMN personal_title INTEGER NOT NULL DEFAULT 0");
      await this.db.run(
        "CREATE TABLE IF NOT EXISTS task_plugin_settings(owner_id TEXT PRIMARY KEY,capture TEXT NOT NULL)",
      );
      await this.db.run(
        "CREATE INDEX IF NOT EXISTS task_plugin_state ON task_plugin_items(state,received_at)",
      );
      await this.db.run(
        `CREATE TABLE IF NOT EXISTS task_plugin_offsets(source TEXT,scope TEXT,pos TEXT NOT NULL,PRIMARY KEY(source,scope))`,
      );
      // A history page can overlap the previous page, even after a restart.
      // Never persist chat bodies, transcripts or reply credentials here.
      await this.db.run(
        "CREATE TABLE IF NOT EXISTS task_plugin_mobile_seen(digest TEXT PRIMARY KEY,seen_at INTEGER NOT NULL)",
      );
      await this.db.run(
        "CREATE INDEX IF NOT EXISTS task_plugin_seen_age ON task_plugin_mobile_seen(seen_at)",
      );
      // A disabled row retains only a version so a stale enable cannot win
      // after a later revocation. Recipients stay in the local channel file.
      await this.db.run(
        `CREATE TABLE IF NOT EXISTS task_plugin_briefs(
          source TEXT PRIMARY KEY, revision TEXT NOT NULL, binding TEXT, mode TEXT,
          bot_id TEXT, job_id TEXT, plan TEXT, since_ms INTEGER, verified_ms INTEGER, state TEXT, attempt TEXT)`,
      );
    });
  }
  async capture(owner: string) {
    return this.db.serial(
      async () =>
        (
          await this.db.get<{ capture: "marked" | "requests" }>(
            "SELECT capture FROM task_plugin_settings WHERE owner_id=?",
            [owner],
          )
        )?.capture,
    );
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
  private async insert(
    owner: string,
    source: string,
    scope: string,
    item: Incoming,
    criteria = "",
    category = "",
  ) {
    const id = randomUUID();
    await this.db.run(
      `INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at,inferred,criteria)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,source,scope,external_id) DO NOTHING`,
      [id, owner, source, scope, item.id, item.text.trim(), Date.now(), item.inferred ? 1 : 0, criteria],
    );
    const saved = await this.db.get<{ id: string }>(
      "SELECT id FROM task_plugin_items WHERE owner_id=? AND source=? AND scope=? AND external_id=?",
      [owner, source, scope, item.id],
    );
    // Replayed requests must never overwrite the owner's personal fields.
    if (saved?.id === id && (item.notes || item.deadline || category)) {
      await this.db.run(
        "INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,category,revision) VALUES(?,?,?,?,?,1)",
        [owner, id, item.notes ?? "", item.deadline ?? "", category],
      );
    }
    return saved?.id;
  }
  // Called only after the Hub resolves a specific completed schedule reply
  // and validates the owner inside this same queue/transaction. Keep the
  // existing chat source so deduplication and "View original" work unchanged.
  async scheduleTodoInTransaction(owner: string, conversationId: string, messageId: string,
    save?: { title: string; notes: string }) {
    const existing = await this.db.get<{ id: string; state: string }>(
      "SELECT id,state FROM task_plugin_items WHERE owner_id=? AND source='chat' AND scope=? AND external_id=?",
      [owner, conversationId, messageId],
    );
    if (existing?.state === "dismissed") return { removed: true as const };
    if (existing) return { taskId: existing.id, ...(save && { created: false }) };
    if (!save) return;
    const taskId = await this.insert(owner, "chat", conversationId, {
      id: messageId, text: save.title, notes: detailInput.notes.parse(save.notes),
    });
    if (!taskId) throw new HubError("task_unavailable", 409);
    await this.db.run("UPDATE task_plugin_items SET personal_title=1 WHERE owner_id=? AND id=?", [owner, taskId]);
    return { taskId, created: true };
  }

  async details(owner: string, id: string) {
    return this.db.serial(() => this.detailsInTransaction(owner, id));
  }
  private async detailsInTransaction(owner: string, id: string) {
    await this.store.requireOwner(owner);
    const row = await this.db.get<{
      text: string;
      criteria: string;
      notes: string;
      category: string | null;
      deadline: string;
      revision: number;
      result: string | null;
    }>(
      `SELECT COALESCE(d.notes,'') AS notes, COALESCE(d.deadline,'') AS deadline,
       COALESCE(d.revision,0) AS revision, COALESCE(i.text,t.title) AS text,
       COALESCE(i.criteria,t.acceptance_criteria,'') AS criteria,i.result,d.category
       FROM (SELECT ? AS id) k
       LEFT JOIN task_plugin_items i ON i.owner_id=? AND i.id=k.id
       LEFT JOIN sa_tasks t ON t.owner_id=? AND t.id=k.id AND t.parent_id IS NULL
       LEFT JOIN task_plugin_details d ON d.owner_id=? AND d.task_id=k.id
       WHERE i.state NOT IN ('dismissed','managed') OR t.id IS NOT NULL`,
      [id, owner, owner, owner],
    );
    if (!row) throw new HubError("task_not_found", 404);
    const { result, category, ...fields } = row;
    return { ...fields, ...(result === null ? {} : { result }), ...(category ? { category } : {}) };
  }

  async markChecklist(owner: string, raw: unknown, validate: () => Promise<unknown>) {
    const { id, revision, item, done } = checklistInput.parse(raw);
    return this.db.transaction(async () => {
      await validate();
      const row = await this.detailsInTransaction(owner, id);
      if (row.revision !== revision) throw new HubError("task_edit_conflict", 409);
      const entries = checklistEntries(row.notes);
      const notes = setChecklistEntry(row.notes, entries, item, done);
      if (notes === undefined) throw new HubError("task_edit_conflict", 409);
      if (notes !== row.notes) {
        const saved = await this.db.get<{ revision: number }>(
          `UPDATE task_plugin_details SET notes=?,revision=revision+1
           WHERE owner_id=? AND task_id=? AND revision=? RETURNING revision`,
          [notes, owner, id, revision],
        );
        if (!saved) throw new HubError("task_edit_conflict", 409);
        row.revision = saved.revision;
        entries[item - 1]!.done = done;
      }
      return { id, revision: row.revision, item, done, ...checklistProgress(entries) };
    });
  }
  private async updateDetails(owner: string, input: z.infer<typeof update>) {
    const row = await this.db.get<{ state: string; source: string; personal_title: number; revision: number }>(
      `SELECT i.state,i.source,i.personal_title,COALESCE(d.revision,0) AS revision FROM (SELECT ? AS id) k
       LEFT JOIN task_plugin_items i ON i.owner_id=? AND i.id=k.id
       LEFT JOIN sa_tasks t ON t.owner_id=? AND t.id=k.id AND t.parent_id IS NULL
       LEFT JOIN task_plugin_details d ON d.owner_id=? AND d.task_id=k.id
       WHERE i.state NOT IN ('dismissed','managed') OR t.id IS NOT NULL`,
      [input.id, owner, owner, owner],
    );
    if (!row) throw new HubError("task_not_found", 404);
    if (String(row.revision) !== input.revision) throw new HubError("task_edit_conflict", 409);
    if (input.criteria !== undefined) {
      if (row.state !== "queued") throw new HubError("task_not_editable", 409);
      await this.db.run("UPDATE task_plugin_items SET criteria=? WHERE id=? AND owner_id=?", [
        input.criteria,
        input.id,
        owner,
      ]);
    }
    if (input.text !== undefined) {
      const personal = row.source === "manual" || (row.source === "chat" && row.personal_title === 1);
      if (!personal || row.state !== "queued") throw new HubError("task_not_editable", 409);
      await this.db.run("UPDATE task_plugin_items SET text=? WHERE id=? AND owner_id=?", [
        input.text,
        input.id,
        owner,
      ]);
    }
    // Date-only edits and older clients omit personal fields. Only explicit
    // empty strings clear them. The revision was checked in this transaction.
    await this.db.run(
      `INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,category,revision) VALUES(?,?,?,?,?,1)
        ON CONFLICT(owner_id,task_id) DO UPDATE SET
          notes=COALESCE(?,task_plugin_details.notes),category=COALESCE(?,task_plugin_details.category),
          deadline=excluded.deadline,revision=revision+1`,
      [
        owner,
        input.id,
        input.notes ?? "",
        input.deadline,
        input.category ?? "",
        input.notes ?? null,
        input.category ?? null,
      ],
    );
  }

  async mobileTask(
    source: "feishu" | "weixin",
    scope: string,
    item: Incoming,
    category: string,
    validate: () => Promise<unknown>,
  ) {
    return this.db.transaction(async () => {
      await validate();
      await this.store.requireOwner("owner");
      return this.insert("owner", source, scope, item, "", detailInput.category.parse(category));
    });
  }
  async importPage(source: Channel, scope: string, items: Incoming[], pos: string, signal?: AbortSignal) {
    await this.db.transaction(async () => {
      await this.store.requireOwner("owner");
      // A long poll may finish after the owner switched back to markers only.
      const mode = (
        await this.db.get<{ capture: string }>(
          "SELECT capture FROM task_plugin_settings WHERE owner_id='owner'",
        )
      )?.capture;
      for (const item of items) {
        signal?.throwIfAborted();
        if (item.inferred && mode === "marked") continue;
        await this.insert("owner", source, scope, item);
      }
      await this.db.run("INSERT OR REPLACE INTO task_plugin_offsets VALUES(?,?,?)", [source, scope, pos]);
      signal?.throwIfAborted();
    });
  }
  async read(owner: string, view?: PanelView) {
    const page = await this.db.serial(async () => {
      await this.store.requireOwner(owner);
      return readBoard(this.db, owner, view);
    });
    // A private task command never needs the agent picker. The separate
    // assistant directory applies its own conversation permissions.
    if (view?.mobile) return { ...page, bots: [] };
    const bots = (await this.store.bots(owner))
      .filter((b) => b.role !== "worker" && b.role !== "dispatcher")
      .map((b) => ({ id: b.id, name: b.name, online: !!b.online }));
    return { ...page, bots };
  }
  private async checkRevision(owner: string, id: string, revision?: string) {
    if (revision == null) return;
    const row = await this.db.get<{ revision: number }>(
      "SELECT revision FROM task_plugin_details WHERE owner_id=? AND task_id=?",
      [owner, id],
    );
    if (String(row?.revision ?? 0) !== revision) throw new HubError("task_edit_conflict", 409);
  }

  // A personal state change also invalidates pending edits and undo receipts
  // on other devices. Never replace the saved deadline or note.
  private async changePersonal(owner: string, id: string, state: "queued" | "checked" | "dismissed") {
    await this.db.run("UPDATE task_plugin_items SET state=?,finished_at=? WHERE id=? AND owner_id=?", [
      state,
      state === "queued" ? null : Date.now(),
      id,
      owner,
    ]);
    return this.db.get<{ revision: number }>(
      `INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision)
      VALUES(?,?,'','',1) ON CONFLICT(owner_id,task_id) DO UPDATE SET revision=revision+1 RETURNING revision`,
      [owner, id],
    );
  }

  async act(owner: string, raw: unknown, validate: () => Promise<unknown>) {
    const parsed = action.safeParse(raw);
    if (!parsed.success) throw new HubError("invalid_task");
    const input = parsed.data;
    if (input.op === "dispatch") {
      const row = await this.db.serial(async () => {
        await validate();
        await this.store.requireOwner(owner);
        await this.checkRevision(owner, input.id, input.revision);
        return this.db.get<{ text: string }>(
          "SELECT text FROM task_plugin_items WHERE owner_id=? AND id=? AND state='queued'",
          [owner, input.id],
        );
      });
      if (!row) throw new HubError("task_not_queued", 409);
      const result = await this.engine.createTask(
        owner,
        {
          inboxId: input.id,
          requestId: "inbox_" + input.id,
          prompt: row.text,
          targetBotId: input.botId,
          autoStart: true,
        },
        async () => {
          await validate();
          await this.checkRevision(owner, input.id, input.revision);
        },
      );
      if (!result.created) throw new HubError("task_not_queued", 409);
      return;
    }
    return this.db.transaction(async () => {
      await validate();
      await this.store.requireOwner(owner);
      if (input.op === "update") {
        await this.updateDetails(owner, input);
        return;
      }
      if (input.op === "check" || input.op === "dismiss" || input.op === "restore")
        await this.checkRevision(owner, input.id, input.revision);
      if (input.op === "check") {
        const done = input.done === "yes";
        const row = await this.db.get<{ state: string }>(
          "SELECT state FROM task_plugin_items WHERE id=? AND owner_id=?",
          [input.id, owner],
        );
        if (!row || !["queued", "checked"].includes(row.state)) throw new HubError("task_not_editable", 409);
        const target = done ? "checked" : "queued";
        if (row.state === target) return;
        // The row may leave the filtered page or change again before the
        // next read. Only this write's revision can undo its own change.
        const saved = await this.changePersonal(owner, input.id, target);
        if (saved) return { checkChange: { id: input.id, revision: saved.revision, done } };
        return;
      }
      if (input.op === "capture") {
        await this.db.run("INSERT OR REPLACE INTO task_plugin_settings(owner_id,capture) VALUES(?,?)", [
          owner,
          input.mode,
        ]);
        return;
      }
      if (input.op === "chat") {
        // Re-read the live message, including membership and deletion checks.
        // Never accept a pasted body or forward hidden tools and attachments.
        const m = await this.store.messageForUserInTransaction(owner, input.messageId);
        if (m.status !== "complete" || m.conversationId !== input.conversationId)
          throw new HubError("message_not_available", 409);
        const text = m.blocks
          .flatMap((b) => (b.type === "text" ? [b.text] : []))
          .join("\n")
          .trim();
        if (!text || text.length > 4000) throw new HubError("invalid_task_message", 400);
        const id = await this.insert(owner, "chat", m.conversationId, {
          id: m.id,
          text,
          deadline: messageDeadline(text, m.createdAt),
        });
        if (
          id &&
          (await this.db.get(
            "SELECT 1 FROM task_plugin_items WHERE id=? AND owner_id=? AND state='dismissed'",
            [id, owner],
          ))
        )
          await this.changePersonal(owner, id, "queued");
        return id;
      }
      if (input.op === "create") {
        return this.insert(
          owner,
          "manual",
          "manual",
          { id: input.requestId, text: input.text, notes: input.notes, deadline: input.deadline },
          input.criteria,
          input.category,
        );
      }
      const undo = input.op === "restore";
      const row = await this.db.get(
        "SELECT id FROM task_plugin_items WHERE owner_id=? AND id=? AND state=?",
        [owner, input.id, undo ? "dismissed" : "queued"],
      );
      if (!row) throw new HubError("task_not_queued", 409);
      const saved = await this.changePersonal(owner, input.id, undo ? "queued" : "dismissed");
      if (!undo && saved) return { dismissed: { id: input.id, revision: saved.revision } };
    });
  }
  // Only previously dispatched standalone records still use this receipt path.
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
