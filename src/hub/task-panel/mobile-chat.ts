import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Block, Conversation } from "../../client-protocol/index.js";
import { RUN_DELIVERY_ANSWER_ELEMENT, RUN_FINAL_ANSWER_ELEMENT } from "../../client-protocol/run.js";
import { parseStoredDeliveryTurnOutcome } from "../../client-protocol/bot-messages.js";
import { redactSecretsText } from "../../superagent/security.js";
import { redactSecrets } from "../../runtime/secret-redaction.js";
import type { TaskBoard } from "./board.js";
import type { HubStore } from "../store.js";
import { assistantLabel } from "./mobile-assistants.js";

export const digest = (...keys: string[]) => createHash("sha256").update(JSON.stringify(keys)).digest("hex");
// Shared by inbound commands and outbound brief attempts. The caller
// verifies the current owner and binding in the same write transaction.
export async function claimMobileInTransaction(store: HubStore, key: string) {
  const now = Date.now();
  await store.db.run("DELETE FROM task_plugin_mobile_seen WHERE seen_at<?", [now - 86400000]);
  const result = await store.db.run("INSERT OR IGNORE INTO task_plugin_mobile_seen(digest,seen_at) VALUES(?,?)",
    [key, now]);
  return !!result.changes;
}
export const concise = (text: string, limit = 1500) => {
  const cleaned = redactSecrets(redactSecretsText(text)).trim();
  if (cleaned.length <= limit) return cleaned;
  return cleaned.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
};

export type AnnounceConversation = (conversation: Conversation) => Promise<void>;
export type MobileTurn = {
  owner: string;
  session: string;
  id: string;
  label: string;
  signal: AbortSignal;
  validate: () => Promise<unknown>;
  authorized?: string[];
  target?: string;
};

// A reply must belong to the exact input and approved local bot. Do not turn
// arbitrary cards, approval prompts, tool traces or partial runs into DMs.
function finalText(blocks: Block[]) {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text") parts.push(b.text);
    if (b.type !== "card" || b.extra?.scopedRun !== undefined) continue;
    for (const e of b.elements) {
      if (
        e.type === "markdown" &&
        e.text &&
        (e.name === RUN_FINAL_ANSWER_ELEMENT || e.name === RUN_DELIVERY_ANSWER_ELEMENT)
      )
        parts.push(e.text);
    }
  }
  return parts.join("\n").trim();
}

export class MobileChat {
  constructor(
    private board: TaskBoard,
    private announce?: AnnounceConversation,
  ) {}

  async agents(turn: MobileTurn) {
    const bots = await this.board.store.bots(turn.owner);
    return bots.filter(
      (bot) =>
        bot.role !== "worker" &&
        bot.role !== "dispatcher" &&
        (!turn.authorized || turn.authorized.includes(bot.id)),
    );
  }

  async ask(turn: MobileTurn, text: string) {
    const { owner, signal, validate, target } = turn;
    signal.throwIfAborted();
    const { engine, store } = this.board;
    const allowed = await this.agents(turn);
    const route = await engine.routePreview(owner, {
      prompt: text,
      ...(target ? { targetBotId: target } : {}),
    });
    if (route.risk.requiresApproval || !route.risk.autoDispatchAllowed)
      return "这条请求需要在 Polaris 核对权限。请先记成待办，再从任务详情交给中枢。";
    const bot = target
      ? allowed.find((b) => b.id === target)
      : route.eligible
          .filter((c) => c.hostId === engine.localHostId)
          .map((c) => allowed.find((b) => b.id === c.botId))
          .find((b) => b?.online);
    if (!bot?.online)
      return target
        ? "指定的 Agent 未授权或不在线。"
        : "中枢暂时没有可接收这条消息的在线 Agent。可发送「有哪些助手」查看。";
    // A manual preview still ranks the requested candidate when it is
    // rejected. A phone message cannot override those constraints.
    if (
      target &&
      (!route.best || route.rejected.some((r) => r.hostId === engine.localHostId && r.botId === bot.id))
    )
      return "指定的 Agent 暂不可用。请在 Polaris 核对权限、工作目录和负载。";
    // A phone chat is separate from all existing desktop, project and
    // execution threads. A new binding or reset starts an independent chat.
    const key = "mobile_" + digest(owner, turn.session, bot.id);
    const label = assistantLabel(bot, allowed);
    const title = (turn.label + " · " + label).slice(0, 128);
    const conversation = await store.createConversation(
      owner,
      [bot.id],
      title,
      key,
      { type: "direct" },
      validate,
    );
    if (
      conversation.ownerId !== owner ||
      conversation.type !== "direct" ||
      conversation.archived ||
      conversation.botIds.length !== 1 ||
      conversation.botIds[0] !== bot.id
    )
      return "原对话不可用。发送「新对话」后重试。";
    await this.announce?.(conversation);
    signal.throwIfAborted();
    const { message } = await store.sendMessage(
      owner,
      {
        conversationId: conversation.id,
        clientMsgId: "mobile_" + digest(key, turn.id),
        text,
        attachments: [],
      },
      async () => {
        await validate();
        if (
          route.risk.level === "MEDIUM" &&
          (await engine.resources.getSettingsInTransaction(owner)).approvalForMedium
        )
          throw Error("mobile_approval_required");
        const privateChat = await store.db.get(
          "SELECT 1 FROM conversations c WHERE id=? AND owner_id=? AND type='direct' AND archived=0 AND NOT EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND member_type='user' AND member_id<>?)",
          [conversation.id, owner, owner],
        );
        if (!privateChat) throw Error("mobile_session_changed");
      },
    );
    const end = Date.now() + 60_000;
    while (Date.now() < end) {
      await delay(450, undefined, { signal });
      const answer = await store.db.serial(async () => {
        const receipt = await store.db.get<{ status: string; outcome_json: string | null }>(
          "SELECT status,outcome_json FROM deliveries WHERE bot_id=? AND message_id=?",
          [bot.id, message.id],
        );
        if (receipt && ["pending", "steering"].includes(receipt.status)) return;
        if (receipt?.status !== "accepted") return "投递尚未确认，请在 Polaris 对话里查看。";
        const outcome = parseStoredDeliveryTurnOutcome(receipt.outcome_json)?.outcome;
        if (outcome && outcome !== "completed") return "这一轮未正常完成，请在 Polaris 对话里查看。";
        const rows = await store.db.all<{ blocks_json: string }>(
          "SELECT blocks_json FROM messages WHERE conversation_id=? AND reply_to=? AND author_type='bot' AND author_id=? AND status='complete' ORDER BY created_at DESC,rowid DESC LIMIT 8",
          [conversation.id, message.id, bot.id],
        );
        for (const row of rows) {
          const result = finalText(JSON.parse(row.blocks_json) as Block[]);
          if (result) return result;
        }
        return "回复中没有可转发的文字，请在 Polaris 对话里查看。";
      });
      if (answer) return concise(label + " · " + answer);
    }
    return "已发送给" + label + "，仍在等待回复。可在 Polaris 的「" + title + "」里继续查看。";
  }
}
