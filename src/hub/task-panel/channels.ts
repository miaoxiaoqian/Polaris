import { localDay } from "../../task-deadline.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { feishuPage, weixinPage, parsePacket } from "./inbox.js";

import { weixinMobile, weixinBaseInfo, weixinHeaders } from "./weixin-mobile.js";
import { feishuMobile } from "./feishu-mobile.js";
import { speechConfig } from "./mobile-speech.js";
import type { MobileMessage } from "./mobile-types.js";

export { weixinHeaders };
export const mobileConfig = z
  .object({
    sinceMs: z.number().int().positive().safe(),
    mode: z.enum(["tasks", "hub", "agent"]),
    agents: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/)).max(20),
    voice: z.boolean(),
    notify: z.boolean(),
    talkUrl: z
      .string()
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === "https:" && (value === url.origin || value === url.origin + "/");
        } catch {
          return false;
        }
      })
      .optional(),
  })
  .strict()
  .refine(
    ({ mode, agents }) =>
      (mode === "tasks") === (agents.length === 0) && new Set(agents).size === agents.length,
  );
export type MobileConfig = z.infer<typeof mobileConfig>;

function separate<T extends { id: string }>(items: T[], mobile: MobileMessage[]) {
  if (!mobile.length) return { items, mobile };
  const ids = new Set(mobile.map((m) => m.id));
  return { items: items.filter((item) => !ids.has(item.id)), mobile };
}

const secret = z.string().min(1).max(8192).regex(/^\S+$/);
const fsConfig = z
  .object({
    appId: z.string().regex(/^cli_[\w-]+$/),
    secret,
    chatId: z.string().regex(/^oc_[\w-]+$/),
    users: z.array(z.string().regex(/^ou_[\w-]+$/)).nonempty(),
    since: z.number().int().positive(),
    mobile: mobileConfig.optional(),
  })
  .strict()
  .refine((c) => !c.mobile || c.users.length === 1);
const listConfig = z
  .object({
    appId: z.string().regex(/^cli_[\w-]+$/),
    secret,
    listId: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/),
  })
  .strict();
const wxConfig = z
  .object({
    mobile: mobileConfig.optional(),
    bot: secret,
    user: secret,
    token: secret,
    base: z.string().regex(/^https:\/\/(?:[a-z0-9-]+\.)*weixin\.qq\.com\/?$/),
  })
  .strict();
export const configSchema = z
  .object({
    speech: speechConfig.optional(),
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
  get mobile() {
    return "chatId" in this.conf ? this.conf.mobile : undefined;
  }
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
    const inbox = feishuPage(items ?? [], c.chatId, c.users, infer, c.since * 1000);
    const mobile =
      c.mobile &&
      (await feishuMobile(items ?? [], {
        token: this.token,
        user: c.users[0]!,
        chatId: c.chatId,
        transport: this.transport,
        sinceMs: Math.max(c.since * 1000, c.mobile.sinceMs),
        signal,
      }));
    return {
      ...(mobile ? separate(inbox, mobile) : { items: inbox }),
      pos: JSON.stringify(next),
      delay: has_more || end + 60 < Date.now() / 1000 ? 1200 : c.mobile ? 4000 : 20000,
    };
  }
}
export class Weixin {
  readonly kind = "weixin";
  get mobile() {
    return this.conf.mobile;
  }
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
          base_info: weixinBaseInfo,
        }),
      },
      40000,
    );
    if (data.ret === -14 || data.errcode === -14) throw Error("expired");
    if (data.ret || data.errcode || (!data.get_updates_buf && data.msgs?.length)) throw Error("getupdates");
    const inbox = weixinPage(data.msgs ?? [], c.user, infer, c.bot);
    const mobile =
      c.mobile &&
      (await weixinMobile(data.msgs ?? [], {
        token: c.token,
        base: c.base,
        user: c.user,
        bot: c.bot,
        transport: this.transport,
        sinceMs: c.mobile.sinceMs,
        signal,
      }));
    return {
      ...(mobile ? separate(inbox, mobile) : { items: inbox }),
      pos: data.get_updates_buf || pos || "",
      delay: 1000,
    };
  }
}
