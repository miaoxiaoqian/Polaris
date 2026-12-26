import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createCoreServiceRuntime } from "../src/core/runtime.js";
import { briefSettingsSchema, hostSchedulesSchema, SCHEDULE_REPLY_CAPABILITY } from "../src/client-protocol/schedule-briefs.js";
import { notifyScheduledReply } from "../src/gateway/schedules.js";
import { currentBriefRun } from "../src/hub/task-panel/briefs.js";
import { attachGateway } from "../src/gateway/service.js";
import { hashSecret } from "../src/hub/auth.js";
import { HubServer } from "../src/hub/server.js";
import { CronScheduler } from "../src/runtime/cron-scheduler.js";
import { CronStore } from "../src/state/cron-store.js";
import { bootstrapTrusted, deviceFields, loginFor, testDevice } from "./helpers/pairing-invite.js";

it("uses the task's calendar day at midnight and across DST, never an earlier successful run", () => {
  const run = { outcome: "completed" as const, scheduled: true as const, resultMessageId: "msg_1", ranAt: "2026-03-08T15:59:59.000Z" };
  const job = { timezone: "Asia/Shanghai", recentRuns: [run] };
  const at = Date.parse(run.ranAt);
  expect(currentBriefRun(job, at - 1, "msg_1", at + 999)).toBe(true);
  expect(currentBriefRun(job, at - 1, undefined, at + 1000)).toBe(false);
  expect(currentBriefRun(job, at, undefined, at)).toBe(false);
  expect(currentBriefRun(job, 0, undefined, at - 1)).toBe(false);
  expect(currentBriefRun(job, 0, "msg_other", at)).toBe(false);
  const local = { ...job, timezone: "America/New_York" };
  expect(currentBriefRun(local, 0, "msg_1", at + 600_000)).toBe(true);
  expect(currentBriefRun(local, 0, "msg_1", at + 600_001)).toBe(false);
  expect(currentBriefRun(local, 0, undefined, at + 600_001)).toBe(true);
  const fallback = { ...run, ranAt: "2026-11-01T05:30:00.000Z" };
  const repeatedHour = Date.parse("2026-11-01T06:30:00.000Z");
  expect(currentBriefRun({ ...local, recentRuns: [fallback] }, 0, undefined, repeatedHour)).toBe(true);
  for (const next of [{ ...run, scheduled: undefined }, { ...run, outcome: "failed" as const }, { ...run, resultMessageId: undefined }]) {
    expect(currentBriefRun({ ...local, recentRuns: [next, run] }, 0, undefined, at + 1)).toBe(false);
  }
});

it("never queues a notification for replay or sends an unsupported method to an older host", async () => {
  const requestLive = vi.fn().mockResolvedValue(null);
  await notifyScheduledReply({ capabilities: [], requestLive }, "1234abcd", "msg_1");
  expect(requestLive).not.toHaveBeenCalled();
  await notifyScheduledReply({ capabilities: [SCHEDULE_REPLY_CAPABILITY], requestLive }, "1234abcd", "msg_1");
  expect(requestLive).toHaveBeenCalledWith("schedule.reply", { jobId: "1234abcd", messageId: "msg_1" }, expect.any(AbortSignal));
});

it("sends only the owner's selected private timer reply, with independent verified mobile channels", async () => {
  const root = await mkdtemp(join(tmpdir(), "polaris-brief-")), stateDir = join(root, "bot"), host = join(root, "host");
  await mkdir(stateDir);
  await writeFile(join(stateDir, "config.json"), JSON.stringify({ engine: "codex", locale: "zh" }));
  const localFetch = fetch;
  const outputs: { to: string; text: string; id?: string }[] = [];
  const unexpected: string[] = [];
  const sinceMs = Date.now() - 60_000;
  const mobile = { mode: "tasks", agents: [], voice: true, notify: false, sinceMs };
  const conf = {
    feishu: { appId: "cli_fixture", chatId: "oc_dm", users: ["ou_bound"], secret: "offline",
      since: Math.floor(sinceMs / 1000), mobile },
    weixin: { base: "https://ilinkai.weixin.qq.com", user: "owner@im.wechat", bot: "fixture@im.bot", token: "offline", mobile },
  };
  let feishu: unknown[] = [], weixin: unknown[] = [], fail = false, group = false, chatChecks = 0;
  let validating: Promise<void> | undefined;
  let release = () => {};
  const holdChat = () => { validating = new Promise<void>(resolve => { release = resolve; }); };
  const ok = (data: unknown) => Response.json({ code: 0, data });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    if (init.redirect !== "error") unexpected.push("redirect");
    if (pathname.endsWith("/tenant_access_token/internal"))
      return Response.json({ code: 0, tenant_access_token: "offline", expire: 7200 });
    if (pathname.endsWith("/chats/oc_dm")) {
      chatChecks++;
      await validating;
      return ok({ chat_mode: group ? "group" : "p2p", chat_id: "oc_dm" });
    }
    if (pathname.endsWith("/messages") && init.method === "GET") return ok({ items: feishu });
    if (pathname.endsWith("/messages") && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      outputs.push({ to: body.receive_id, text: JSON.parse(body.content).text, id: body.uuid });
      return fail ? new Response(null, { status: 503 }) : ok({ message_id: "om_receipt", chat_id: "oc_dm" });
    }
    if (pathname === "/ilink/bot/getupdates") return Response.json({ ret: 0, get_updates_buf: "cursor", msgs: weixin });
    if (pathname === "/ilink/bot/sendmessage") {
      const { msg } = JSON.parse(String(init.body));
      outputs.push({ to: msg.to_user_id, text: msg.item_list[0].text_item.text });
      return Response.json({ ret: 0 });
    }
    unexpected.push(pathname);
    throw Error("unexpected transport");
  });
  const hub = await HubServer.start({ stateDir: host });
  const secret = randomBytes(32).toString("base64url");
  await hub.store.db.run("INSERT INTO bots(id,name,secret_hash) VALUES('alpha','Alpha',?)", [hashSecret(secret)]);
  const runtime = createCoreServiceRuntime();
  let runs = 0;
  const channel = await attachGateway({ stateDir, botId: "alpha", secret, url: hub.instanceUrl.replace("http", "ws") + "/instance", runtime,
    bridge: { handleAuthorizedMessage: async () => ({ text: "Buy 2 tomatoes · " + ++runs }) } });
  const store = new CronStore(stateDir);
  const wake = (jobId: string, messageId: string) => notifyScheduledReply(channel.transport, jobId, messageId);
  const scheduler = new CronScheduler({ store, stateDir, executorManagesAdmission: true, onScheduledReply: wake,
    executor: (job, signal, lifecycle) => channel.runCron!(job, signal, lifecycle) });
  runtime.cronRuntime = { store, scheduler };
  const panel = hub["taskPanel"]!;
  const reload = async () => {
    await writeFile(join(host, "next.json"), JSON.stringify(conf), { mode: 0o600 });
    await rename(join(host, "next.json"), join(host, "task-channels.json"));
    await panel.reloadChannels();
    await expect.poll(async () => !!(await panel.read("owner")).synced.weixin && !!(await panel.read("owner")).synced.feishu).toBe(true);
  };
  try {
    const auth = async (id: string) => {
      const device = testDevice(id);
      await bootstrapTrusted(hub.auth, deviceFields(device), id);
      return (await loginFor(hub.auth, device)).token;
    };
    await hub.store.db.run("INSERT INTO users VALUES('guest','Guest','member')");
    const owner = await auth("owner"), guest = await auth("guest");
    const call = (body?: unknown, token = owner, path = "/api/schedule-briefs") => localFetch(hub.url + path, {
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    });
    const settings = async () => briefSettingsSchema.parse(await (await call()).json());
    const list = async () => hostSchedulesSchema.parse(await (await call(undefined, owner, "/api/bots/alpha/schedules")).json());
    expect((await call(undefined, guest)).status).toBe(403);
    expect(await settings()).toEqual([]);
    await reload();
    const chat = await hub.store.createConversation("owner", ["alpha"], "Meals", "daily_plan");
    const job = await store.add({ channel: "lark", larkChatId: chat.id, conversationKey: "lark:" + chat.id, chatId: 3, userId: 4,
      cronExpr: "0 9 * * *", timezone: "Asia/Shanghai", prompt: "Private menu", deliveryMode: "agent" });
    // Older clients and Hubs reject unknown fields on each job. A separate
    // list extension must also respect conversation visibility.
    const hidden = await store.add({ channel: "lark", larkChatId: "gw_hidden", conversationKey: "lark:gw_hidden",
      chatId: 3, userId: 4, cronExpr: "0 9 * * *", timezone: "UTC", prompt: "Unrelated", deliveryMode: "agent" });
    const wire = await (await call(undefined, owner, "/api/bots/alpha/schedules")).json();
    expect(wire.jobs).toHaveLength(1);
    expect(wire.jobs[0]).not.toHaveProperty("briefRevision");
    expect(wire.briefRevisions).toEqual({ [job.id]: job.createdAt });
    expect(JSON.stringify(wire)).not.toContain(hidden.id);
    // Exercise the same timer entry point without waiting for the next calendar day.
    const fire = async () => {
      await scheduler["runJob"](job.id, "scheduled", job.createdAt);
      const run = (await store.get(job.id))?.runHistory.at(-1);
      expect(run?.scheduled).toBe(true);
      return run!.resultMessageId!;
    };
    const [fs, wx] = await settings();
    expect((await list()).briefs).toEqual([fs, wx]);
    const target = { botId: "alpha", jobId: job.id, conversationId: chat.id, expectedUpdatedAt: job.updatedAt };
    const enable = { ...fs, ...target, mode: "push" };
    expect((await call(enable, guest)).status).toBe(403);
    expect((await call({ ...enable, channel: "weixin" })).status).toBe(400);
    expect((await call({ ...enable, text: "caller-selected text" })).status).toBe(400);
    expect((await call({ ...enable, conversationId: "gw_other" })).status).toBe(409);
    expect((await call(enable)).status).toBe(200);
    expect((await call(enable)).status).toBe(409);
    expect((await call({ ...wx, ...target, mode: "query" })).status).toBe(200);
    expect((await settings())[0]).toMatchObject({ mode: "push", state: "waiting" });
    const beforeConfirmation = await fire();
    expect(outputs).toEqual([]);
    feishu = [{ message_id: "om_verify", chat_id: "oc_dm", create_time: String(Date.now()),
      sender: { sender_type: "user", id_type: "open_id", id: "ou_bound" }, msg_type: "text",
      body: { content: JSON.stringify({ text: "简报" }) } }];
    weixin = [{ message_id: "wx_voice", message_type: 1, message_state: 2, create_time_ms: Date.now(),
      from_user_id: conf.weixin.user, to_user_id: conf.weixin.bot, context_token: "offline-context",
      item_list: [{ type: 3, voice_item: { text: "今日简报。" } }] }];
    await reload();
    expect(outputs).toHaveLength(2);
    expect(outputs.find(o => o.to === "ou_bound")?.text).toContain("已确认飞书单聊");
    expect(outputs.find(o => o.to === conf.weixin.user)?.text).toBe("今日简报\nBuy 2 tomatoes · 1");
    expect((await settings())[0]).toMatchObject({ state: "ready" });
    const priorChecks = chatChecks;
    await panel.briefs.push("alpha", job.id, beforeConfirmation);
    await panel.briefs.push("alpha", job.id, "msg_other");
    expect(chatChecks).toBe(priorChecks);
    await reload();
    feishu = []; weixin = [];
    await scheduler.runJobNow(job.id);
    expect(outputs).toHaveLength(2);
    const sent = await fire();
    await expect.poll(async () => (await settings())[0]).toMatchObject({ state: "sent" });
    expect(outputs[2]).toEqual({ to: "ou_bound", text: "今日简报\nBuy 2 tomatoes · 3", id: expect.stringMatching(/^[a-f0-9]{32}$/) });
    await wake(job.id, sent);
    fail = true;
    holdChat();
    const ambiguous = await fire();
    await expect.poll(async () => (await list()).briefs?.[0]).toMatchObject({ state: "checking" });
    await panel.briefs.push("alpha", job.id, ambiguous);
    expect(outputs).toHaveLength(3);
    release();
    await expect.poll(() => outputs.length).toBe(4);
    await expect.poll(async () => (await settings())[0]).toMatchObject({ state: "unconfirmed" });
    fail = false;
    await panel.briefs.push("alpha", job.id, ambiguous);
    expect(outputs).toHaveLength(4);
    expect(JSON.stringify(await settings())).not.toMatch(/ou_bound|oc_dm|Private menu|tomatoes|offline/);
    expect(JSON.stringify(await hub.store.db.all("SELECT * FROM task_plugin_briefs"))).not.toMatch(/ou_bound|oc_dm|Private menu|tomatoes|offline/);
    expect(await hub.store.db.get("SELECT COUNT(*) n FROM task_plugin_items")).toEqual({ n: 0 });
    const prior = chatChecks;
    group = true;
    const invalidChat = await fire();
    await expect.poll(() => chatChecks).toBeGreaterThan(prior);
    group = false;
    await panel.briefs.push("alpha", job.id, invalidChat);
    expect(outputs).toHaveLength(4);
    // A pause and resume while Feishu validates the destination invalidates
    // the old approval even though the plan ends up enabled again.
    holdChat();
    const beforeEdit = chatChecks;
    await fire();
    await expect.poll(() => chatChecks).toBeGreaterThan(beforeEdit);
    await store.toggleEnabled(job.id);
    await store.toggleEnabled(job.id);
    release();
    await expect.poll(async () => (await settings())[0]).toMatchObject({ state: "unconfirmed" });
    expect(outputs).toHaveLength(4);
    expect((await list()).briefs?.every(b => b.mode !== "off" && b.state === "review")).toBe(true);
    const current = (await settings())[0]!;
    expect((await call({ channel: "feishu", version: current.version, mode: "off" })).status).toBe(200);
    expect((await settings())[0]).toMatchObject({ mode: "off" });
    expect((await call(enable)).status).toBe(409);
    const newJob = (await store.get(job.id))!;
    const bind = { ...enable, version: (await settings())[0]!.version, expectedUpdatedAt: newJob.updatedAt, mode: "query" };
    expect((await call(bind)).status).toBe(200);
    // A different open_id under the very same app and chat is a new recipient.
    conf.feishu.users = ["ou_other"];
    feishu = []; weixin = [];
    await reload();
    expect((await settings()).map(s => s.mode)).toEqual(["off", "query"]);
    await channel.disconnect();
    weixin = [{ message_id: "wx_disable", message_type: 1, message_state: 2, create_time_ms: Date.now(),
      from_user_id: conf.weixin.user, to_user_id: conf.weixin.bot, context_token: "offline-context",
      item_list: [{ type: 1, text_item: { text: "关闭简报" } }] }];
    await reload();
    expect(outputs.at(-1)?.text).toContain("已关闭此渠道");
    expect((await settings()).every(b => b.mode === "off")).toBe(true);
    expect((await store.get(job.id))?.enabled).toBe(true);
    expect(unexpected).toEqual([]);
    expect(runs).toBe(6);
  } finally {
    release();
    await scheduler.stop();
    await channel.disconnect();
    await hub.close();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
