import { z } from "zod";
import { HubError } from "../errors.js";
import type { TaskBoard } from "./board.js";
import type { ScheduleBriefs } from "./briefs.js";
import type { MobileConfig } from "./channels.js";
import { childAttentionSQL, needsAcceptanceSQL } from "./list.js";
import { MobileActions, type ActionContext } from "./mobile-actions.js";
import { MobileChat, claimMobileInTransaction, concise, digest, type AnnounceConversation } from "./mobile-chat.js";
import { MobileSpeech, type SpeechConfig } from "./mobile-speech.js";
import { recentMessage, type MobileMessage } from "./mobile-types.js";

type Source = "weixin" | "feishu";
type Peer = {
  binding: string;
  actions: MobileActions;
  reply?: Pick<MobileMessage, "reply" | "sentAt">;
  watching: Map<string, { title: string; state: string; transition: number }>;
};
type WebPeer = { actions: MobileActions; at: number; busy: boolean; previous?: string };
const webInput = z
  .object({
    session: z.string().uuid(),
    id: z.string().uuid(),
    previous: z.string().uuid().optional(),
    agent: z
      .string()
      .regex(/^[a-zA-Z0-9_.-]{1,128}$/)
      .optional(),
    text: z.string().trim().min(1).max(2000).optional(),
    audio: z
      .string()
      .min(4)
      .max(4 * 1024 * 1024)
      .base64()
      .optional(),
    format: z.enum(["webm", "ogg", "mp4", "wav"]).optional(),
  })
  .strict()
  .refine((input) => !!input.text !== !!input.audio && !!input.audio === !!input.format);
function problem(error: unknown) {
  switch (error instanceof Error && error.message) {
    case "mobile_approval_required":
      return "审批设置已变化。请在 Polaris 核对权限后再派发。";
    case "silk_unsupported":
      return "微信未附转写文字，主机暂不能读取此语音。请在微信转成文字再发。";
    case "audio_decoder_unavailable":
      return "主机无法解码这段语音，请检查音频工具或改发文字。";
    case "audio_too_long":
      return "语音太长，请分段发送。";
    case "transcription_failed":
    case "invalid_audio":
      return "没能识别这段语音。请检查主机的语音转写设置，或直接发送文字。";
    default:
      return "暂时无法确认处理结果。请先在 Polaris 核对，避免重复操作。";
  }
}

export class MobileBridge {
  private peers = new Map<Source, Peer>();
  private web = new Map<string, WebPeer>();
  private pendingWeb = 0;
  private chat: MobileChat;
  private config?: SpeechConfig;
  private status: Partial<Record<Source, string>> = {};
  constructor(
    private board: TaskBoard,
    private speech: MobileSpeech,
    announce?: AnnounceConversation,
    private briefs?: ScheduleBriefs,
  ) {
    this.chat = new MobileChat(board, announce);
  }
  configure(speech?: SpeechConfig) {
    this.config = speech;
    this.peers.clear();
    this.status = {};
  }
  summary() {
    return { talk: true, speech: !!this.config, issues: { ...this.status } };
  }
  private actions() {
    return new MobileActions(this.board, this.chat);
  }
  // Claim before calling any external service. On an ambiguous timeout a
  // repeated poll must not execute the same instruction or send it again.
  private async claim(key: string, validate: () => Promise<unknown>) {
    const db = this.board.store.db;
    return db.transaction(async () => {
      await validate();
      return claimMobileInTransaction(this.board.store, key);
    });
  }

  // A read-only prefilter for overlapping history. The write transaction
  // in deliver() still owns the decision to execute a command exactly once.
  async claimedFeishu(scope: string, ids: string[]) {
    const result = new Set<string>();
    if (!ids.length) return result;
    const keys = new Map(ids.map((id) => [digest("feishu", scope, id), id]));
    const db = this.board.store.db;
    const rows = await db.serial(() => db.all<{ digest: string }>(
      "SELECT digest FROM task_plugin_mobile_seen WHERE seen_at>=? AND digest IN (SELECT value FROM json_each(?))",
      [Date.now() - 86_400_000, JSON.stringify([...keys.keys()])],
    ));
    for (const row of rows) result.add(keys.get(row.digest)!);
    return result;
  }

  async deliver(
    source: Source,
    scope: string,
    config: MobileConfig,
    message: MobileMessage,
    infer: boolean,
    signal: AbortSignal,
  ) {
    const { id, sentAt } = message;
    if (!recentMessage(id, sentAt, config.sinceMs)) return;
    const validate = async () => {
      signal.throwIfAborted();
      await this.board.store.requireOwner("owner");
    };
    if (!(await this.claim(digest(source, scope, id), validate))) return;
    signal.throwIfAborted();
    const binding = digest(source, scope, String(config.sinceMs));
    let peer = this.peers.get(source);
    if (!peer || peer.binding !== binding) {
      peer = { binding, actions: this.actions(), watching: new Map() };
      this.peers.set(source, peer);
    }
    const watching = peer.watching;
    if (config.notify) peer.reply = { reply: message.reply, sentAt };
    const ctx: ActionContext = {
      owner: "owner",
      source,
      scope,
      id,
      sentAt,
      infer,
      signal,
      validate,
      session: binding,
      label: source === "feishu" ? "飞书" : "微信",
      authorized: config.agents,
      target: config.mode === "agent" ? config.agents[0] : undefined,
      talkUrl: config.talkUrl,
      unwatch: (id) => {
        watching.delete(id);
      },
      watch: config.notify
        ? (id, title) => {
            if (watching.size >= 32) watching.delete(watching.keys().next().value!);
            watching.set(id, { title: concise(title, 60), state: "queued", transition: 0 });
          }
        : undefined,
    };
    let replySignal = signal;
    let answer: string,
      voiceOk = true;
    try {
      let text = message.text;
      if (!text && message.voice && message.loadAudio) {
        const audio = await message.loadAudio(signal);
        signal.throwIfAborted();
        text = await this.speech.transcribe(audio, signal);
      }
      if (!text) throw Error("invalid_audio");
      signal.throwIfAborted();
      if (/^(?:关闭|今日|今天的?)?简报[。！？!?]?$/u.test(text.trim())) {
        // This is a read-only command, even in Agent mode. A brief never
        // enters a model turn, task inference or speech synthesis.
        voiceOk = false;
        if (text.trim().startsWith("关闭")) {
          answer = await this.briefs?.disable(source, scope, sentAt, signal) ?? "此渠道没有开启手机简报。";
        } else {
          const result = await this.briefs?.query(source, scope, sentAt, signal);
          answer = result?.text ?? "请先在 Polaris 的定时任务中开启手机简报。";
          replySignal = result?.signal ?? signal;
        }
      } else answer = concise(await peer.actions.run(ctx, text));
    } catch (e) {
      signal.throwIfAborted();
      voiceOk = false;
      answer = problem(e);
    }
    try {
      signal.throwIfAborted();
      replySignal.throwIfAborted();
      await message.reply(answer, replySignal);
      signal.throwIfAborted();
      delete this.status[source];
      if (config.voice && voiceOk) {
        if (!this.config || !message.replyAudio || !message.audioFormats?.length) {
          this.status[source] = "仅文字回复，请配置语音服务";
          return;
        }
        try {
          const audio = await this.speech.synthesize(this.config, answer, message.audioFormats, signal);
          signal.throwIfAborted();
          await message.replyAudio(audio, signal);
        } catch {
          signal.throwIfAborted();
          this.status[source] = "已发文字，语音回复未确认";
        }
      }
    } catch (error) {
      // Delivery is ambiguous. Neither the prior numbers nor the replacement
      // list can safely be assumed to be the one visible on the phone.
      peer.actions.clearNumbers(sentAt);
      signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : "";
      this.status[source] =
        reason === "permissions"
          ? "回信未确认，请检查发信权限"
          : reason === "rate_limit"
            ? "回信受限，请先核对任务或会话"
            : "回信未确认，请先核对任务或会话";
    }
  }

  // A notification can only use a live, inbound reply capability. It can
  // refer only to tasks created by this exact private channel, never results.
  async notify(signal: AbortSignal) {
    for (const [source, peer] of this.peers) {
      const latest = peer.reply;
      if (!latest || Date.now() - latest.sentAt >= 600000) {
        peer.reply = undefined;
        peer.watching.clear();
        continue;
      }
      if (!peer.watching.size) continue;
      const ids = [...peer.watching.keys()];
      const db = this.board.store.db;
      const rows = await db.serial(async () => {
        signal.throwIfAborted();
        await this.board.store.requireOwner("owner");
        return db.all<{ id: string; state: string }>(
          `SELECT i.id, CASE WHEN i.state='managed' THEN
            CASE WHEN ${needsAcceptanceSQL} OR ${childAttentionSQL} THEN 'review' ELSE t.state END
            ELSE i.state END AS state FROM task_plugin_items i
            LEFT JOIN sa_tasks t ON t.id=i.id AND t.owner_id=i.owner_id
            WHERE i.owner_id='owner' AND i.source=? AND i.id IN (${ids.map(() => "?").join(",")})`,
          [source, ...ids],
        );
      });
      const labels: Record<string, string> = {
        checked: "已完成",
        done: "已完成",
        completed: "已完成",
        cancelled: "已取消",
        failed: "未完成",
        review: "待确认",
        waiting_input: "等待补充",
        needs_attention: "需查看",
        planning: "进行中",
        reviewing: "进行中",
        running: "进行中",
        active: "进行中",
        awaiting_approval: "请在 Polaris 核对权限",
      };
      for (const { id, state } of rows) {
        signal.throwIfAborted();
        const watch = peer.watching.get(id);
        if (!watch || watch.state === state) continue;
        const lastLabel = labels[watch.state];
        watch.state = state;
        if (["checked", "done", "completed", "cancelled", "dismissed"].includes(state))
          peer.watching.delete(id);
        if (!labels[state] || labels[state] === lastLabel) continue;
        try {
          await latest.reply(
            "「" + watch.title + "」" + labels[state] + "。",
            signal,
            id + "-" + ++watch.transition,
          );
        } catch {
          signal.throwIfAborted();
          this.status[source] = "进度回信未确认";
        }
      }
    }
  }

  async turn(
    owner: string,
    device: string,
    raw: unknown,
    signal: AbortSignal,
    validate: () => Promise<unknown>,
  ) {
    const parsed = webInput.safeParse(raw);
    if (!parsed.success) throw new HubError("invalid_talk", 400);
    const { session, id, agent, audio, format, text } = parsed.data;
    const scope = digest("web", owner, device, session);
    const now = Date.now();
    for (const [key, value] of this.web) if (!value.busy && value.at < now - 600000) this.web.delete(key);
    const peer: WebPeer = this.web.get(scope) ?? { actions: this.actions(), busy: false, at: now };
    if (peer.busy || this.pendingWeb >= 3) throw new HubError("talk_busy", 429);
    if (this.web.size >= 64 && !this.web.has(scope))
      this.web.delete([...this.web].find(([, v]) => !v.busy)![0]);
    this.web.set(scope, peer);
    this.pendingWeb++;
    peer.at = now;
    peer.busy = true;
    const check = async () => {
      signal.throwIfAborted();
      await validate();
    };
    try {
      if (!(await this.claim(digest(scope, id), check))) throw new HubError("duplicate_talk", 409);
      signal.throwIfAborted();
      // A lost HTTP response must never let a visible "1" apply to the
      // unseen replacement list. The phone echoes its last received turn.
      if (peer.previous !== parsed.data.previous) peer.actions.clearNumbers();
      peer.previous = id;
      let transcript = text ?? "";
      let answer: string;
      try {
        if (audio && format)
          transcript = await this.speech.transcribe({ bytes: Buffer.from(audio, "base64"), format }, signal);
        await this.board.store.db.serial(check);
        answer = concise(
          await peer.actions.run(
            {
              owner,
              scope,
              session: scope,
              id,
              label: "手机对话",
              source: "web",
              target: agent,
              sentAt: now,
              infer: false,
              validate: check,
              signal,
            },
            transcript,
          ),
        );
      } catch (e) {
        signal.throwIfAborted();
        return { transcript, text: problem(e) };
      }
      const reply = { transcript, text: answer };
      if (this.config) {
        await this.board.store.db.serial(check);
        try {
          const media = await this.speech.synthesize(this.config, answer, ["mp3"], signal);
          return { ...reply, format: media.format, audio: Buffer.from(media.bytes).toString("base64") };
        } catch {
          signal.throwIfAborted();
        }
      }
      return reply;
    } finally {
      this.pendingWeb--;
      peer.busy = false;
    }
  }
}
