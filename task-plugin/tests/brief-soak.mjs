// Run after npm run build. One real scheduler tick per minute, isolated
// loopback Hub, built CLI and Gateway. Both messenger transports are local.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createCoreServiceRuntime } from "../../dist/src/core/runtime.js";
import { notifyScheduledReply } from "../../dist/src/gateway/schedules.js";
import { attachGateway } from "../../dist/src/gateway/service.js";
import { initializeHost } from "../../dist/src/host-cli/setup.js";
import { hashSecret } from "../../dist/src/hub/auth.js";
import { HubServer } from "../../dist/src/hub/server.js";
import { startHubControl } from "../../dist/src/hub/service.js";
import { CronScheduler } from "../../dist/src/runtime/cron-scheduler.js";
import { CronStore } from "../../dist/src/state/cron-store.js";

const ticks = Number(process.env.BRIEF_TICKS ?? 6);
assert.ok(Number.isSafeInteger(ticks) && ticks >= 3 && ticks <= 60);
const run = promisify(execFile);
const bin = fileURLToPath(new URL("../../bin/polaris.mjs", import.meta.url));
const bot = "alpha";
const root = await mkdtemp(join(tmpdir(), "polaris-brief-lab-"));
const stateDir = join(root, "bot");
const sinceMs = Date.now() - 70_000;
const mobile = { sinceMs, mode: "tasks", agents: [], voice: true, notify: false };
const feishu = { appId: "cli_fixture", chatId: "oc_demo", users: ["ou_me"], secret: "offline",
  since: Math.floor(sinceMs / 1000), mobile };
const weixin = { user: "reader", bot: "assistant", token: "offline", mobile, base: "https://ilinkai.weixin.qq.com" };
const inbox = { weixin: [], feishu: [] };
const out = { weixin: [], feishu: [] };
let failSend = false, blocked = 0, serial = 0, calls = 0, turns = 0;
let historyReads = 0, chatChecks = 0;
let scheduler, control, hub, channel;

function say(source, text) {
  const id = "m_" + ++serial;
  inbox[source] = [source === "weixin" ? {
    message_id: id, from_user_id: weixin.user, to_user_id: weixin.bot, message_type: 1,
    message_state: 2, create_time_ms: Date.now(), context_token: "local-" + id,
    item_list: [{ type: 3, voice_item: { text } }],
  } : {
    message_id: id, chat_id: feishu.chatId, create_time: String(Date.now()),
    sender: { sender_type: "user", id_type: "open_id", id: feishu.users[0] },
    msg_type: "text", body: { content: JSON.stringify({ text }) },
  }];
}

async function transport(url, init) {
  const { origin, pathname } = new URL(url);
  assert.equal(init.redirect, "error");
  if (origin === "https://open.feishu.cn") {
    if (pathname.endsWith("/tenant_access_token/internal"))
      return Response.json({ code: 0, tenant_access_token: "offline", expire: 7200 });
    if (pathname.endsWith("/chats/" + feishu.chatId)) {
      chatChecks++;
      return Response.json({ code: 0, data: { chat_mode: "p2p", chat_id: feishu.chatId } });
    }
    if (pathname.endsWith("/messages") && init.method === "GET") {
      if (inbox.feishu.length) historyReads++;
      return Response.json({ code: 0, data: { items: inbox.feishu } });
    }
    if (pathname.endsWith("/messages") && init.method === "POST") {
      const packet = JSON.parse(init.body);
      assert.equal(packet.receive_id, feishu.users[0]);
      assert.equal(packet.msg_type, "text");
      out.feishu.push({ at: Date.now(), text: JSON.parse(packet.content).text, id: packet.uuid });
      if (failSend) return new Response(null, { status: 503 });
      return Response.json({ code: 0, data: { message_id: "om_ok_" + out.feishu.length, chat_id: feishu.chatId } });
    }
  }
  if (origin === weixin.base && pathname.endsWith("/getupdates"))
    return Response.json({ ret: 0, get_updates_buf: "cursor", msgs: inbox.weixin });
  if (origin === weixin.base && pathname.endsWith("/sendmessage")) {
    const m = JSON.parse(init.body).msg;
    assert.equal(m.to_user_id, weixin.user);
    assert.equal(m.context_token, "local-" + inbox.weixin[0].message_id);
    out.weixin.push(m.item_list[0].text_item.text);
    return Response.json({ ret: 0 });
  }
  blocked++;
  throw Error("unexpected channel request");
}

async function cli(...args) {
  calls++;
  const { stdout } = await run(process.execPath, [bin, ...args, "--state-dir", root, "--json"], {
    timeout: 18_000, env: { ...process.env, TZ: "America/New_York" },
  });
  return JSON.parse(stdout);
}
const schedules = (...args) => cli("schedules", ...args);

async function until(label, predicate, ms = 13_000) {
  const end = Date.now() + ms;
  do {
    if (predicate()) return;
    await wait(180);
  } while (Date.now() < end);
  throw Error("timeout waiting for " + label);
}

try {
  await mkdir(stateDir);
  await writeFile(join(stateDir, "config.json"), JSON.stringify({ engine: "codex", locale: "zh", timezone: "UTC" }));
  await initializeHost(root, "Schedule lab");
  hub = await HubServer.start({ stateDir: root });
  assert.match(hub.url, /^http:\/\/(127\.0\.0\.1|localhost):/);
  // Inject the fake transports before any channel settings exist.
  hub.taskPanel.transport = transport;
  const secret = randomBytes(32).toString("base64url");
  await hub.store.db.run("INSERT INTO bots(id,name,secret_hash) VALUES('alpha','Alpha',?)", [hashSecret(secret)]);
  const runtime = createCoreServiceRuntime();
  const store = new CronStore(stateDir);
  channel = await attachGateway({
    stateDir, botId: bot, secret, url: hub.instanceUrl.replace("http", "ws") + "/instance", runtime,
    bridge: { handleAuthorizedMessage: async () => ({ text: "Buy 2 tomatoes · " + ++turns }) },
  });
  const wake = (id, messageId) => notifyScheduledReply(channel.transport, id, messageId);
  scheduler = new CronScheduler({
    store, stateDir, executorManagesAdmission: true, onScheduledReply: wake,
    executor: (job, signal, lifecycle) => channel.runCron(job, signal, lifecycle),
  });
  // Finish both approvals before a minute boundary can start a turn.
  runtime.cronRuntime = { store, scheduler: { refresh: async () => {} } };
  const dm = await hub.store.createConversation("owner", [bot], "Plan", "dm");
  control = await startHubControl(root, {
    running: true, pid: process.pid, url: hub.url, instanceUrl: hub.instanceUrl, publicKey: hub.auth.publicKey,
  }, () => {}, { enrollController: value => hub.enrollLocalController(value) });
  await cli("enroll");
  await writeFile(join(root, "task-channels.json"), JSON.stringify({ weixin, feishu }), { mode: 0o600 });
  await hub.taskPanel.reloadChannels();
  assert.equal((await schedules("brief")).length, 2);
  const from = join(root, "plan.json");
  await writeFile(from, JSON.stringify({
    title: "Minute plan", prompt: "Fixture data", timing: { kind: "cron", expression: "* * * * *" },
    timezone: "Asia/Shanghai", sessionMode: "new_per_run",
  }));
  const { id } = await schedules("create", "--from", from, "--bot", bot, "--conversation", dm.id);

  async function confirm(source, mode) {
    const args = ["brief", ...(mode === "off" ? [] : [id, "--bot", bot]), "--channel", source, "--mode", mode];
    const p = await schedules(...args);
    assert.ok(p.preview);
    assert.equal(p.mode, mode);
    const saved = await schedules(...args, "--revision", p.revision, "--yes");
    assert.equal(saved.find(c => c.channel === source).mode, mode);
  }
  await confirm("feishu", "push");
  await confirm("weixin", "query");
  say("feishu", "简报");
  await until("handshake", () => out.feishu.length === 1);
  assert.match(out.feishu[0].text, /已确认/);
  // Model a 30-second overlap across nine reads, not one unique command
  // per page. Only the handshake and each fresh push may need p2p proof.
  await until("overlapping history", () => historyReads >= 9, 55_000);
  inbox.feishu = [];
  assert.equal(chatChecks, 1);
  assert.equal(out.feishu.length, 1);
  assert.equal((await schedules("brief")).find(s => s.channel === "feishu").state, "ready");
  runtime.cronRuntime = { store, scheduler };
  await scheduler.start();
  console.log(JSON.stringify({ phase: "active", ticks, calls }));

  const messages = [], latencies = [];
  const todo = (...args) => schedules("todo", id, "--bot", bot, "--title", "Groceries", ...args);
  let firstPreview;
  for (let i = 1; i <= ticks; i++) {
    failSend = i === 2;
    await until("timer " + i, () => out.feishu.length === i + 1, 82_000);
    const last = out.feishu.at(-1);
    const run = (await store.get(id)).runHistory.at(-1);
    assert.ok(run.scheduled && run.success && run.resultMessageId);
    messages.push(run.resultMessageId);
    assert.equal(turns, i);
    assert.equal(last.text, "今日简报\nBuy 2 tomatoes · " + i);
    latencies.push(last.at - Date.parse(run.ranAt));
    const latest = await schedules("result", id, "--bot", bot);
    const exact = await schedules("result", id, "--bot", bot, "--message", run.resultMessageId);
    assert.deepEqual(latest, exact);
    assert.equal(exact.text, "Buy 2 tomatoes · " + i);
    assert.equal(exact.messageId, run.resultMessageId);
    if (i === 1) firstPreview = await todo();
    // A new result must invalidate the approval for "latest".
    if (i === 2) await assert.rejects(todo("--revision", firstPreview.revision, "--yes"), { code: 1 });
    const list = await schedules("list", "--bot", bot);
    const { state } = list.briefs.find(b => b.channel === "feishu");
    assert.equal(state, failSend ? "unconfirmed" : "sent");
    failSend = false;
    await Promise.all(Array.from({ length: 5 }, () => wake(id, run.resultMessageId)));
    say("weixin", "今日简报。");
    await until("private query " + i, () => out.weixin.length === i);
    assert.equal(out.weixin.at(-1), last.text);
    assert.equal(out.feishu.length, i + 1);
    assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM task_plugin_items")).n, 0);
    console.log(JSON.stringify({ phase: "running", tick: i, calls, state, ms: latencies.at(-1) }));
  }
  await scheduler.stop();
  const { recentRuns } = await schedules("list", id, "--bot", bot);
  assert.deepEqual(recentRuns.map(r => r.resultMessageId), messages.slice(-10).reverse());
  const oldest = await schedules("result", id, "--bot", bot, "--message", recentRuns.at(-1).resultMessageId);
  assert.equal(oldest.text, "Buy 2 tomatoes · " + (ticks - recentRuns.length + 1));
  if (ticks > 10) {
    await assert.rejects(schedules("result", id, "--bot", bot, "--message", messages[0]), { code: 1 });
    await wake(id, messages[0]);
  }
  await confirm("feishu", "off");
  await confirm("weixin", "off");
  // Only explicit saves create tasks. Keep two distinct runs of the same
  // plan, including one from history, and replay each confirmation.
  const taskIds = new Set();
  for (const answer of [oldest, await schedules("result", id, "--bot", bot)]) {
    const args = ["--message", answer.messageId];
    const preview = await todo(...args);
    assert.equal(preview.notes, answer.text);
    assert.equal(preview.preview, true);
    args.push("--revision", preview.revision, "--yes");
    const receipt = await todo(...args);
    assert.equal(receipt.created, true);
    assert.deepEqual(await todo(...args), { ...receipt, created: false });
    const row = await hub.store.db.get(
      "SELECT i.external_id,i.state,i.text,d.notes FROM task_plugin_items i JOIN task_plugin_details d ON d.task_id=i.id WHERE i.id=?",
      [receipt.taskId],
    );
    assert.equal(row.external_id, answer.messageId);
    assert.equal(row.text, "Groceries");
    assert.equal(row.notes, answer.text);
    assert.equal(row.state, "queued");
    taskIds.add(receipt.taskId);
  }
  assert.equal(taskIds.size, 2);
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM task_plugin_items")).n, taskIds.size);
  await wait(1500);
  assert.ok((await schedules("brief")).every(s => s.mode === "off"));
  assert.equal(blocked, 0);
  assert.equal(out.feishu.length, ticks + 1);
  assert.equal(chatChecks, ticks + 1);
  assert.equal(out.weixin.length, ticks);
  assert.equal(new Set(out.feishu.map(e => e.id)).size, ticks + 1);
  const chat = await hub.store.snapshot("owner", dm.id);
  assert.equal(chat.messages.filter(m => m.authorType === "bot" && m.status === "complete").length, ticks);
  console.log(JSON.stringify({
    phase: "complete", calls, turns, confirmed: ticks - 1, unconfirmed: 1, queries: out.weixin.length,
    historyReads, chatChecks, duplicateWakes: ticks * 5, extra: 0, retained: recentRuns.length, saved: taskIds.size, latencies,
  }));
} finally {
  await scheduler?.stop();
  await control?.();
  await channel?.disconnect();
  await hub?.close();
  await rm(root, { recursive: true, force: true });
}
