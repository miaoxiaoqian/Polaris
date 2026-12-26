import { createHash } from "node:crypto";
import { ChannelRetry, feishuFailure } from "./channel-retry.js";
import { recentMessage, type MobileMessage, type MobilePoll } from "./mobile-types.js";

const base = "https://open.feishu.cn/open-apis/im/v1/";
const maxAudio = 8 * 1024 * 1024;
const maxJson = 128 * 1024;
const audioFormats = Object.freeze(["opus", "mp3"]);
const identifier = /^[\w-]{1,256}$/;
type Packet = Record<string, unknown>;

function record(value: unknown): Packet {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Packet) : {};
}

function parse(content: string) {
  try {
    return record(JSON.parse(content));
  } catch {
    return {};
  }
}

// Feishu may serve audio as application/octet-stream. Do not send an API
// error body or a renamed attachment to the speech recognizer.
function audioFormat(bytes: Uint8Array) {
  const head = Buffer.from(bytes.subarray(0, 64)).toString("latin1");
  if (head.startsWith("OggS") && head.includes("OpusHead")) return "opus";
  if (head.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return "mp3";
}

function incoming(item: unknown, chat: string, user: string, since: number) {
  const m = record(item);
  const sender = record(m.sender);
  const id = m.message_id;
  const sentAt =
    typeof m.create_time === "string" && /^\d{1,16}$/.test(m.create_time)
      ? Number(m.create_time)
      : m.create_time;
  if (
    typeof sentAt !== "number" ||
    !recentMessage(id, sentAt, since) ||
    !identifier.test(id) ||
    m.chat_id !== chat ||
    (m.chat_type !== undefined && m.chat_type !== "p2p") ||
    (m.chat_mode !== undefined && m.chat_mode !== "p2p") ||
    m.deleted ||
    m.upper_message_id ||
    sender.sender_type !== "user" ||
    sender.id !== user ||
    (sender.id_type !== undefined && sender.id_type !== "open_id")
  )
    return;
  const raw = record(m.body).content;
  if (typeof raw !== "string" || raw.length > 32_768) return;
  const content = parse(raw);
  if (m.msg_type === "text" && typeof content.text === "string") {
    const text = content.text.trim();
    if (text && text.length <= 4000) return { id, sentAt, text };
  }
  if (m.msg_type === "audio" && typeof content.file_key === "string" && identifier.test(content.file_key))
    return { id, sentAt, fileKey: content.file_key };
}

export async function feishuMobile(
  items: unknown[],
  { transport, token, signal, sinceMs, chatId, user }: MobilePoll & { chatId: string; user: string },
): Promise<MobileMessage[]> {
  if (!/^oc_[\w-]{1,252}$/.test(chatId) || !/^ou_[\w-]{1,252}$/.test(user)) throw Error("permissions");
  const seen = new Set<string>();
  const messages = [];
  for (const item of items) {
    const message = incoming(item, chatId, user, sinceMs);
    if (!message || seen.has(message.id)) continue;
    seen.add(message.id);
    messages.push(message);
  }
  if (!messages.length) return [];
  const request = await privateChat({ transport, token, signal, chatId, user });
  return replies(messages, request, user, chatId, sinceMs);
}

type PrivateChat = Omit<MobilePoll, "sinceMs"> & { chatId: string; user: string };

export class FeishuChatError extends Error {
  constructor(readonly issue: "chat_scope" | "not_private") {
    super("permissions");
  }
}

/** Same p2p proof as a reply, without returning any send capability. */
export async function checkPrivateChat(context: PrivateChat) {
  await privateChat(context);
}

async function privateChat({ transport, token, signal, chatId, user }: PrivateChat) {
  if (!/^oc_[\w-]{1,252}$/.test(chatId) || !/^ou_[\w-]{1,252}$/.test(user)) throw Error("permissions");
  if (!/^[!-~]{1,8192}$/.test(token)) throw Error("expired");

  // Never expose fetch errors, response snippets, credential headers or full
  // URLs to the polling diagnostics. Enforce the cap even without a length.
  async function request(path: string, operation: AbortSignal, body?: string | FormData, audio = false) {
    const active = AbortSignal.any([signal, operation, AbortSignal.timeout(15_000)]);
    let failure = "request_failed";
    let classified: Error | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => void reader?.cancel().catch(() => {});
    try {
      active.throwIfAborted();
      const response = await transport(base + path, {
        method: body ? "POST" : "GET",
        redirect: "error",
        credentials: "omit",
        signal: active,
        headers: {
          Authorization: "Bearer " + token,
          ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
        },
        body,
      });
      reader = response.body?.getReader();
      active.throwIfAborted();
      active.addEventListener("abort", cancel, { once: true });
      if ((response.status !== 200 && response.status !== 400) || response.redirected || !reader) {
        if (response.status === 401) failure = "expired";
        if (response.status === 403) failure = "permissions";
        if (response.status === 429) classified = new ChannelRetry("rate_limit", response.headers);
        if (response.status === 503) classified = new ChannelRetry("request_failed", response.headers);
        throw Error();
      }
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      const audioBody =
        audio &&
        response.ok &&
        (!mime || /^(?:audio\/(?:ogg|opus|mpeg|mp3)|application\/(?:ogg|octet-stream))$/.test(mime));
      const limit = audioBody ? maxAudio : maxJson;
      const declared = Number(response.headers.get("content-length"));
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > limit) {
        failure = "response_size";
        throw Error();
      }
      let length = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        active.throwIfAborted();
        if (done) break;
        length += value.byteLength;
        if (length > limit) {
          failure = "response_size";
          throw Error();
        }
        if (value.byteLength) chunks.push(value);
      }
      if (!length) throw Error();
      const bytes = Buffer.concat(chunks, length);
      const format = audioBody && audioFormat(bytes);
      if (format) return { bytes, format };
      if (length > maxJson) throw Error();
      const packet = parse(bytes.toString("utf8"));
      classified = path === "chats/" + chatId && packet.code === 99991672
        ? new FeishuChatError("chat_scope")
        : feishuFailure(packet.code, response.headers);
      if (
        audio ||
        !response.ok ||
        packet.code !== 0 ||
        !packet.data ||
        typeof packet.data !== "object" ||
        Array.isArray(packet.data)
      )
        throw Error();
      return { data: record(packet.data) };
    } catch {
      cancel();
      throw classified ?? Error(failure);
    } finally {
      active.removeEventListener("abort", cancel);
      reader?.releaseLock();
    }
  }

  // History messages have a chat_id but do not establish the chat mode.
  // A group (including a private group) must never reach the mobile session.
  const { data: chat } = await request("chats/" + chatId, signal);
  if (chat?.chat_mode !== "p2p" || (chat.chat_id !== undefined && chat.chat_id !== chatId))
    throw new FeishuChatError("not_private");
  return request;
}

/** Only for a separately approved schedule after an inbound p2p handshake.
 * Resolve the recipient before the Hub reads the answer and claims delivery. */
export async function prepareFeishuBrief(context: PrivateChat) {
  const request = await privateChat(context);
  return async (text: string, key: string) => {
    if (!text.trim() || text.length > 4000) throw Error("invalid_text");
    const { data } = await request("messages?receive_id_type=open_id", context.signal, JSON.stringify({
      receive_id: context.user, msg_type: "text", content: JSON.stringify({ text }), uuid: key.slice(0, 32),
    }));
    if (typeof data?.message_id !== "string" || !identifier.test(data.message_id) ||
      data.chat_id !== undefined && data.chat_id !== context.chatId) throw Error("unconfirmed");
  };
}

function replies(
  messages: NonNullable<ReturnType<typeof incoming>>[],
  request: Awaited<ReturnType<typeof privateChat>>, user: string, chatId: string, sinceMs: number,
) {
  return messages.map(({ id, sentAt, text, fileKey }): MobileMessage => {
    function current() {
      if (!recentMessage(id, sentAt, sinceMs)) throw Error("message_expired");
    }
    async function send(
      type: "text" | "audio" | "file",
      content: Packet,
      operation: AbortSignal,
      notice?: string,
    ) {
      current();
      // Idempotent across overlapping polls. Only the bound user receives a
      // reply, even if the originating conversation becomes unavailable.
      const uuid = createHash("sha256")
        .update([chatId, user, id, type, notice ?? ""].join(":"))
        .digest("hex")
        .slice(0, 32);
      await request(
        "messages?receive_id_type=open_id",
        operation,
        JSON.stringify({
          receive_id: user,
          msg_type: type,
          content: JSON.stringify(content),
          uuid,
        }),
      );
    }
    return {
      id,
      sentAt,
      ...(fileKey
        ? {
            voice: true as const,
            async loadAudio(operation: AbortSignal) {
              current();
              const result = await request(
                `messages/${id}/resources/${fileKey}?type=file`,
                operation,
                undefined,
                true,
              );
              if (!result.bytes) throw Error("request_failed");
              return { bytes: result.bytes, format: result.format };
            },
          }
        : { text }),
      async reply(value, operation, notice) {
        if (!value.trim() || value.length > 4000) throw Error("invalid_text");
        await send("text", { text: value }, operation, notice);
      },
      audioFormats,
      async replyAudio({ bytes, format }, operation) {
        current();
        if (
          !(bytes instanceof Uint8Array) ||
          !bytes.byteLength ||
          bytes.byteLength > maxAudio ||
          !audioFormats.includes(format) ||
          audioFormat(bytes) !== format
        )
          throw Error("invalid_audio");
        const voice = format === "opus";
        const name = "reply." + format;
        const body = new FormData();
        body.set("file_type", voice ? "opus" : "stream");
        body.set("file_name", name);
        body.set(
          "file",
          new Blob([new Uint8Array(bytes)], { type: voice ? "audio/ogg" : "audio/mpeg" }),
          name,
        );
        const { data } = await request("files", operation, body);
        if (typeof data?.file_key !== "string" || !identifier.test(data.file_key))
          throw Error("request_failed");
        await send(voice ? "audio" : "file", { file_key: data.file_key }, operation);
      },
    };
  });
}
