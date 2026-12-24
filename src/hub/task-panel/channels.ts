import { localDay } from "../../task-deadline.js";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { feishuPage, weixinPage, parsePacket } from "./inbox.js";

const secret = z.string().min(1).max(8192).regex(/^\S+$/);
const fsConfig = z
  .object({
    appId: z.string().regex(/^cli_[\w-]+$/),
    secret,
    chatId: z.string().regex(/^oc_[\w-]+$/),
    users: z.array(z.string().regex(/^ou_[\w-]+$/)).nonempty(),
    since: z.number().int().positive(),
  })
  .strict();
const listConfig = z
  .object({
    appId: z.string().regex(/^cli_[\w-]+$/),
    secret,
    listId: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/),
  })
  .strict();
const wxConfig = z
  .object({
    bot: secret,
    user: secret,
    token: secret,
    base: z.string().regex(/^https:\/\/(?:[a-z0-9-]+\.)*weixin\.qq\.com\/?$/),
  })
  .strict();
export const configSchema = z
  .object({
    capture: z.enum(["marked", "requests"]).optional(),
    feishu: fsConfig.optional(),
    tasklist: listConfig.optional(),
    weixin: wxConfig.optional(),
  })
  .strict();
function key(...data: string[]) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
async function call(
  transport: typeof fetch,
  signal: AbortSignal,
  url: string,
  init: RequestInit,
  ms = 15000,
) {
  const response = await transport(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401) throw Error("expired");
    if (response.status === 403) throw Error("permissions");
    if (response.status === 429) throw Error("rate_limit");
    throw Error("request_failed");
  }
  const raw = await response.text();
  if (raw.length > 8_000_000) throw Error("response_size");
  return parsePacket(raw);
}
export class Feishu {
  readonly kind: "feishu" | "tasklist";
  readonly scope: string;
  private token = "";
  private until = 0;
  constructor(
    private conf: z.infer<typeof fsConfig> | z.infer<typeof listConfig>,
    private transport = fetch,
  ) {
    this.kind = "listId" in conf ? "tasklist" : "feishu";
    this.scope = key(conf.appId, "listId" in conf ? conf.listId : conf.chatId);
  }
  async poll(pos: string | undefined, signal: AbortSignal, infer = true) {
    try {
      return await this.readPage(pos, signal, infer);
    } catch (e) {
      if (e instanceof Error && ["expired", "permissions"].includes(e.message)) this.until = 0;
      throw e;
    }
  }
  private async readPage(pos: string | undefined, signal: AbortSignal, infer: boolean) {
    const base = "https://open.feishu.cn/open-apis/";
    const c = this.conf;
    if (Date.now() >= this.until) {
      const auth = await call(this.transport, signal, base + "auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: c.appId, app_secret: c.secret }),
      });
      if (auth.code !== 0 || !auth.tenant_access_token) throw Error("expired");
      this.token = auth.tenant_access_token;
      this.until = Date.now() + Math.max(0, Number(auth.expire ?? 7200) - 300) * 1000;
    }
    if ("listId" in c) {
      const params = new URLSearchParams({ completed: "false", page_size: "50" });
      if (pos) params.set("page_token", pos);
      const data = await call(
        this.transport,
        signal,
        base + "task/v2/tasklists/" + encodeURIComponent(c.listId) + "/tasks?" + params,
        { method: "GET", headers: { Authorization: "Bearer " + this.token } },
      );
      if (data.code !== 0 || !data.data) {
        this.until = 0;
        throw Error("permissions");
      }
      const { has_more, page_token, items } = data.data;
      if (has_more && (!page_token || page_token === pos)) throw Error("page");
      const open = (items ?? []).flatMap(
        (item: {
          guid?: string;
          summary?: string;
          completed_at?: string;
          description?: string;
          due?: { timestamp?: string; is_all_day?: boolean };
        }) => {
          const text = item.summary?.trim();
          const notes = item.description?.trim().slice(0, 4000);
          const ts = Number(item.due?.timestamp);
          const deadline =
            ts > 0 && ts <= 253402300799999
              ? item.due?.is_all_day
                ? localDay(new Date(ts))
                : new Date(ts).toISOString()
              : "";
          return item.guid && text && text.length <= 4000 && Number(item.completed_at ?? 0) === 0
            ? [{ id: item.guid, text, ...(notes ? { notes } : {}), ...(deadline ? { deadline } : {}) }]
            : [];
        },
      );
      return { items: open, pos: has_more ? page_token : "", delay: has_more ? 1200 : 120000 };
    }
    // The cursor is scoped to an app and chat, which may be re-authorized.
    // A page token is only valid for its original start/end window.
    const saved = pos ? JSON.parse(pos) : undefined;
    const prior = Number.isSafeInteger(saved?.start) && saved.start >= c.since ? saved : {};
    const start = prior.start ?? c.since;
    const end = prior.end ?? Math.min(start + 86400, Math.floor(Date.now() / 1000) - 2);
    if (end <= start) return { items: [], pos: JSON.stringify({ start }), delay: 3000 };
    const params = new URLSearchParams({
      container_id_type: "chat",
      container_id: c.chatId,
      start_time: String(start),
      end_time: String(end),
      sort_type: "ByCreateTimeAsc",
      page_size: "50",
    });
    if (prior.page) params.set("page_token", prior.page);
    const data = await call(this.transport, signal, base + "im/v1/messages?" + params, {
      method: "GET",
      headers: { Authorization: "Bearer " + this.token },
    });
    if (data.code !== 0 || !data.data) {
      this.until = 0;
      throw Error("permissions");
    }
    const { has_more, page_token, items } = data.data;
    if (has_more && (!page_token || page_token === prior.page)) throw Error("page");
    const next = has_more ? { start, end, page: page_token } : { start: Math.max(c.since, end - 30) };
    return {
      items: feishuPage(items ?? [], c.chatId, c.users, infer, c.since * 1000),
      pos: JSON.stringify(next),
      delay: has_more || end + 60 < Date.now() / 1000 ? 1200 : 20000,
    };
  }
}
export function weixinHeaders() {
  return {
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": String((2 << 16) | (4 << 8) | 10),
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64"),
  };
}
export class Weixin {
  readonly kind = "weixin";
  readonly scope: string;
  constructor(
    private conf: z.infer<typeof wxConfig>,
    private transport = fetch,
  ) {
    this.scope = key(conf.bot, conf.user);
  }
  async poll(pos: string | undefined, signal: AbortSignal, infer = true) {
    const c = this.conf;
    const data = await call(
      this.transport,
      signal,
      new URL("/ilink/bot/getupdates", c.base).href,
      {
        method: "POST",
        headers: { ...weixinHeaders(), Authorization: "Bearer " + c.token },
        body: JSON.stringify({
          get_updates_buf: pos ?? "",
          base_info: { channel_version: "2.4.10", bot_agent: "PolarisTasks/1.0.0" },
        }),
      },
      40000,
    );
    if (data.ret === -14 || data.errcode === -14) throw Error("expired");
    if (data.ret || data.errcode || (!data.get_updates_buf && data.msgs?.length)) throw Error("getupdates");
    return {
      items: weixinPage(data.msgs ?? [], c.user, infer),
      pos: data.get_updates_buf || pos || "",
      delay: 1000,
    };
  }
}
