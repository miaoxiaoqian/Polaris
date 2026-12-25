import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { recentMessage, type MobileAudio, type MobileMessage, type MobilePoll } from "./mobile-types.js";
import { directWeixin } from "./inbox.js";

// https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md
export const weixinBaseInfo = Object.freeze({
  channel_version: "3.0.0/polaris-1.0.0",
  bot_agent: "Polaris/1.0.0",
});
export function weixinHeaders(post = true): Record<string, string> {
  return {
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": String(3 << 16),
    ...(post && {
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64"),
    }),
  };
}

type Binding = MobilePoll & { base: string; bot: string; user: string };
type Fields = Record<string, unknown>;
const cdn = "https://novac2c.cdn.weixin.qq.com/c2c/";
const maxAudio = 8 * 1024 * 1024;
const audioFormats = Object.freeze(["mp3", "opus"]);
const voiceCodecs = new Map([
  [5, "amr"],
  [6, "silk"],
  [7, "mp3"],
  [8, "ogg"],
]);
const record = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const opaque = (v: unknown): v is string => typeof v === "string" && /^[!-~]{1,8192}$/.test(v);
const failed = () => new Error("weixin_mobile_failed");

// An API token never travels to the CDN. Never follow a redirect or forward
// response text, signed URLs or transport error details to the caller.
async function transfer(
  transport: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  limit: number,
) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancel = () => void reader?.cancel().catch(() => {});
  let reason = "weixin_mobile_failed";
  try {
    stop.throwIfAborted();
    const response = await transport(url, { ...init, signal: stop, redirect: "error", credentials: "omit" });
    if (
      response.redirected ||
      response.status !== 200 ||
      (limit && Number(response.headers.get("content-length")) > limit)
    ) {
      if (response.status === 401) reason = "expired";
      if (response.status === 403) reason = "permissions";
      if (response.status === 429) reason = "rate_limit";
      void response.body?.cancel().catch(() => {});
      throw failed();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (!limit) void response.body?.cancel().catch(() => {});
    else if (response.body) {
      reader = response.body.getReader();
      stop.throwIfAborted();
      stop.addEventListener("abort", cancel, { once: true });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit || stop.aborted) {
          throw failed();
        }
        chunks.push(value);
      }
    }
    stop.throwIfAborted();
    return { bytes: Buffer.concat(chunks, size), headers: response.headers };
  } catch {
    cancel();
    throw new Error(reason);
  } finally {
    stop.removeEventListener("abort", cancel);
    reader?.releaseLock();
  }
}

function mediaUrl(kind: "upload" | "download", full: unknown, param: unknown, filekey?: string) {
  const prefix = cdn + kind + "?";
  if (full !== undefined && full !== "") {
    if (!opaque(full) || !full.startsWith(prefix) || full.length === prefix.length || full.includes("#"))
      throw failed();
    return full;
  }
  if (!opaque(param)) throw failed();
  return (
    prefix + "encrypted_query_param=" + encodeURIComponent(param) + (filekey ? "&filekey=" + filekey : "")
  );
}

function audioType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 64)).toString("latin1");
  if (head.startsWith("#!SILK_V3") || head.startsWith("\x02#!SILK_V3")) return "silk";
  if (head.startsWith("#!AMR\n") || head.startsWith("#!AMR-WB\n")) return "amr";
  if (head.startsWith("OggS")) return head.includes("OpusHead") ? "opus" : "ogg";
  if (head.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return "mp3";
}

function voiceLoader(voice: Fields, transport: typeof fetch, fresh: (signal: AbortSignal) => AbortSignal) {
  const media = voice.media;
  if (!record(media) || (media.encrypt_type !== undefined && media.encrypt_type !== 1)) return;
  const encoded = media.aes_key;
  if (typeof encoded !== "string" || ![24, 44].includes(encoded.length)) return;
  // iLink accepts base64 of either a raw 16-byte key or its 32 ASCII hex digits.
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.toString("base64") !== encoded) return;
  const hex = decoded.toString("latin1");
  const key = /^[a-fA-F0-9]{32}$/.test(hex) ? Buffer.from(hex, "hex") : decoded;
  if (key.length !== 16) return;
  const full = media.full_url,
    param = media.encrypt_query_param,
    codec = voice.encode_type;
  if (codec !== undefined && (typeof codec !== "number" || !voiceCodecs.has(codec))) return;
  return async (signal: AbortSignal): Promise<MobileAudio> => {
    const url = mediaUrl("download", full, param);
    const { bytes } = await transfer(transport, url, { method: "GET" }, fresh(signal), maxAudio + 16);
    try {
      const cipher = createDecipheriv("aes-128-ecb", key, null);
      const plain = Buffer.concat([cipher.update(bytes), cipher.final()]);
      const format = audioType(plain);
      if (!format || plain.length > maxAudio || (codec !== undefined && voiceCodecs.get(codec) !== format))
        throw failed();
      return { bytes: plain, format };
    } catch {
      throw failed();
    }
  };
}

function responses(conf: Binding, id: string, sentAt: number, context: string) {
  const { transport, token, base, user, signal: poll, sinceMs } = conf;
  const fresh = (signal: AbortSignal) => {
    if (poll.aborted || signal.aborted || !recentMessage(id, sentAt, sinceMs)) throw failed();
    return AbortSignal.any([poll, signal]);
  };
  const post = async (name: "sendmessage" | "getuploadurl", data: Fields, signal: AbortSignal) => {
    const { bytes } = await transfer(
      transport,
      new URL("/ilink/bot/" + name, base).href,
      {
        method: "POST",
        headers: { ...weixinHeaders(), Authorization: "Bearer " + token },
        body: JSON.stringify({ ...data, base_info: weixinBaseInfo }),
      },
      fresh(signal),
      64 * 1024,
    );
    let reply: unknown;
    try {
      reply = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw failed();
    }
    if (!record(reply)) throw failed();
    if (reply.ret === -14 || reply.errcode === -14) throw new Error("expired");
    // The server may acknowledge with just the assigned message ID.
    const acknowledged =
      reply.ret === 0 ||
      reply.errcode === 0 ||
      opaque(reply.message_id) ||
      (typeof reply.message_id === "number" && Number.isInteger(reply.message_id) && reply.message_id > 0);
    if (
      (reply.ret !== undefined && reply.ret !== 0) ||
      (reply.errcode !== undefined && reply.errcode !== 0) ||
      (name === "sendmessage" && !acknowledged)
    )
      throw failed();
    return reply;
  };
  const send = async (item: Fields, signal: AbortSignal) => {
    await post(
      "sendmessage",
      {
        msg: {
          from_user_id: "",
          to_user_id: user,
          client_id: randomUUID(),
          message_type: 2,
          message_state: 2,
          context_token: context,
          item_list: [item],
        },
      },
      signal,
    );
  };
  const reply = async (text: string, signal: AbortSignal) => {
    if (typeof text !== "string" || !text.trim() || text.length > 4096) throw failed();
    await send({ type: 1, text_item: { text } }, signal);
  };
  // The public client sends audio through its file pipeline, not as a voice bubble.
  const replyAudio = async ({ bytes, format }: MobileAudio, signal: AbortSignal) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > maxAudio || !audioFormats.includes(format))
      throw failed();
    if (format !== audioType(bytes)) throw failed();
    const key = randomBytes(16),
      filekey = randomBytes(16).toString("hex");
    const cipher = createCipheriv("aes-128-ecb", key, null);
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const upload = await post(
      "getuploadurl",
      {
        filekey,
        media_type: 3,
        to_user_id: user,
        rawsize: bytes.length,
        rawfilemd5: createHash("md5").update(bytes).digest("hex"),
        filesize: ciphertext.length,
        no_need_thumb: true,
        aeskey: key.toString("hex"),
      },
      signal,
    );
    const url = mediaUrl("upload", upload.upload_full_url, upload.upload_param, filekey);
    const { headers } = await transfer(
      transport,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: ciphertext,
      },
      fresh(signal),
      0,
    );
    const param = headers.get("x-encrypted-param");
    if (!opaque(param)) throw failed();
    await send(
      {
        type: 4,
        file_item: {
          file_name: "Polaris." + format,
          len: String(bytes.length),
          media: {
            encrypt_type: 1,
            encrypt_query_param: param,
            aes_key: Buffer.from(key.toString("hex")).toString("base64"),
          },
        },
      },
      signal,
    );
  };
  return { fresh, reply, replyAudio };
}

export async function weixinMobile(items: unknown[], options: Binding): Promise<MobileMessage[]> {
  const { base, user, bot, token, sinceMs, transport, signal } = options;
  if (
    !Array.isArray(items) ||
    signal.aborted ||
    !opaque(token) ||
    !opaque(user) ||
    !opaque(bot) ||
    user === bot ||
    !/^[\w.-]+(?:@im\.wechat)?$/.test(user) ||
    !/^[\w.-]+(?:@im\.bot)?$/.test(bot) ||
    !/^https:\/\/(?:[a-z0-9-]+\.)*weixin\.qq\.com\/?$/.test(base) ||
    /[./]cdn\.weixin\.qq\.com\/?$/.test(base)
  )
    return [];
  const result: MobileMessage[] = [];
  const seen = new Set<string>();
  for (const msg of items) {
    if (
      !record(msg) ||
      !directWeixin(msg, user, bot) ||
      msg.to_user_id !== bot ||
      !opaque(msg.context_token) ||
      !Array.isArray(msg.item_list) ||
      !msg.item_list.length
    )
      continue;
    const id =
      typeof msg.message_id === "number" && Number.isSafeInteger(msg.message_id) && msg.message_id > 0
        ? String(msg.message_id)
        : msg.message_id;
    const sentAt = msg.create_time_ms;
    if (typeof sentAt !== "number" || !recentMessage(id, sentAt, sinceMs) || !opaque(id) || seen.has(id))
      continue;
    const parts: unknown[] = msg.item_list;
    if (
      !parts.every((part) => record(part) && (part.is_completed === undefined || part.is_completed === true))
    )
      continue;
    const first = parts[0];
    const voice =
      record(first) && first.type === 3 && parts.length === 1 && record(first.voice_item)
        ? first.voice_item
        : undefined;
    let text: string | undefined;
    if (voice) {
      if (voice.text !== undefined && typeof voice.text !== "string") continue;
      text = typeof voice.text === "string" ? voice.text.trim() || undefined : undefined;
    } else {
      const texts = parts.map((p) =>
        record(p) && p.type === 1 && record(p.text_item) ? p.text_item.text : undefined,
      );
      if (!texts.every((t) => typeof t === "string")) continue;
      text = texts.join("\n").trim();
      if (!text) continue;
    }
    if (text && text.length > 4096) continue;
    const { fresh, reply, replyAudio } = responses(options, id, sentAt, msg.context_token);
    const loadAudio = voice && !text ? voiceLoader(voice, transport, fresh) : undefined;
    seen.add(id);
    result.push({
      id,
      sentAt,
      text,
      ...(voice && { voice: true as const }),
      ...(loadAudio && { loadAudio }),
      reply,
      audioFormats,
      replyAudio,
    });
  }
  return result;
}
