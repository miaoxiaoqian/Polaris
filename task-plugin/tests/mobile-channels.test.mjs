// End-to-end through the plugin's real poll loops and local SQLite store. No
// sockets, model processes, media codecs, provider accounts or playable audio.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HubStore } from "../../dist/src/hub/store.js";
import { SuperAgentEngine } from "../../dist/src/hub/superagent/engine.js";
import { TaskBoard } from "../../dist/src/hub/task-panel/board.js";
import { TaskPanelPlugin } from "../../dist/src/hub/task-panel/plugin.js";
import { Weixin } from "../../dist/src/hub/task-panel/channels.js";
import { localDay } from "../../dist/src/task-deadline.js";
import { saveConfig } from "../config.mjs";

const wx = {
  base: "https://ilinkai.weixin.qq.com",
  user: "bound@im.wechat",
  bot: "test@im.bot",
  token: "offline-weixin",
};
const fs = { appId: "cli_test", chatId: "oc_mobile", users: ["ou_owner"], secret: "offline-feishu" };
const speech = { url: "https://offline.invalid/v1/audio/speech", model: "fixture", voice: "fixture" };
const opus = Buffer.from("OggS" + "\0".repeat(24) + "OpusHead");
const mp3 = Buffer.from("ID3" + "\0".repeat(13));
function config() {
  const sinceMs = Date.now() - 60_000;
  const mobile = { mode: "tasks", agents: [], voice: true, notify: true, sinceMs };
  return {
    capture: "marked",
    speech,
    feishu: { ...fs, since: Math.floor(sinceMs / 1000), mobile: { ...mobile } },
    weixin: { ...wx, mobile: { ...mobile } },
  };
}
function feishu(id, text) {
  return {
    message_id: id,
    chat_id: fs.chatId,
    create_time: String(Date.now() - 5000),
    sender: { sender_type: "user", id_type: "open_id", id: fs.users[0] },
    msg_type: text ? "text" : "audio",
    body: { content: JSON.stringify(text ? { text } : { file_key: "audio_in" }) },
  };
}
function weixin(id, text, voice = false, binding = wx) {
  return {
    message_id: id,
    message_type: 1,
    message_state: 2,
    create_time_ms: Date.now() - 5000,
    from_user_id: binding.user,
    to_user_id: binding.bot,
    context_token: "private-context-" + id,
    item_list: [voice ? { type: 3, voice_item: { text } } : { type: 1, text_item: { text } }],
  };
}

async function until(check) {
  const end = Date.now() + 3000;
  do {
    if (await check()) return;
    await delay(5);
  } while (Date.now() < end);
  assert.fail("offline channel did not finish");
}

async function lab(t) {
  const dir = await mkdtemp(join(tmpdir(), "polaris-mobile-channels-"));
  let plugin, store;
  const pending = [];
  const faults = [];
  t.after(async () => {
    for (const p of pending) p.resolve();
    try {
      await plugin?.close();
    } finally {
      await store?.db.close();
      await rm(dir, { recursive: true, force: true });
    }
    if (faults.length) throw faults[0];
  });
  store = await HubStore.open(dir);
  const engine = new SuperAgentEngine(store, { hostId: "mobile-fixture" });
  await engine.init();
  const board = new TaskBoard(store, engine);
  const messages = { feishu: [], weixin: [] };
  const out = { feishu: [], weixin: [] };
  const chat = { checks: 0, response: () => ok({ chat_mode: "p2p", chat_id: fs.chatId }) };
  const operations = [];
  let cursor = 0;
  const ok = (data) => Response.json({ code: 0, data });
  async function transport(url, init) {
    try {
      assert.equal(init.redirect, "error");
      const { origin, pathname } = new URL(url);
      if (origin === "https://open.feishu.cn") {
        if (pathname === "/open-apis/auth/v3/tenant_access_token/internal")
          return Response.json({ code: 0, tenant_access_token: "offline-tenant", expire: 7200 });
        assert.equal(init.headers.Authorization, "Bearer offline-tenant");
        const api = "/open-apis/im/v1/";
        if (pathname === api + "messages" && init.method === "GET") return ok({ items: messages.feishu });
        if (pathname === api + "chats/" + fs.chatId) {
          chat.checks++;
          return chat.response();
        }
        if (pathname.endsWith("/resources/audio_in"))
          return new Response(opus, { headers: { "Content-Type": "audio/ogg" } });
        if (pathname === api + "files") {
          assert.equal(init.body.get("file_type"), "opus");
          return ok({ file_key: "audio_out" });
        }
        if (pathname === api + "messages" && init.method === "POST") {
          const data = JSON.parse(init.body);
          assert.equal(data.receive_id, fs.users[0]);
          const content = JSON.parse(data.content);
          if (data.msg_type === "audio") assert.equal(content.file_key, "audio_out");
          out.feishu.push({ type: data.msg_type, text: content.text, uuid: data.uuid });
          return ok({ message_id: "om_reply" });
        }
      }
      if (origin === wx.base) {
        const data = JSON.parse(init.body);
        if (pathname === "/ilink/bot/getupdates") {
          const msgs =
            typeof messages.weixin === "function" ? await messages.weixin(init.signal) : messages.weixin;
          return Response.json({ ret: 0, get_updates_buf: "page-" + ++cursor, msgs });
        }
        if (pathname === "/ilink/bot/getuploadurl") {
          assert.equal(data.media_type, 3);
          assert.equal(data.to_user_id, wx.user);
          return Response.json({ upload_param: "fixture" });
        }
        if (pathname === "/ilink/bot/sendmessage") {
          const { msg } = data;
          const item = msg.item_list[0];
          if (item.type === 4) assert.equal(item.file_item.file_name, "Polaris.mp3");
          out.weixin.push({
            type: item.type === 1 ? "text" : "file",
            text: item.text_item?.text,
            user: msg.to_user_id,
            context: msg.context_token,
          });
          return Response.json({ ret: 0 });
        }
      }
      if (origin === "https://novac2c.cdn.weixin.qq.com" && pathname === "/c2c/upload") {
        assert.equal(init.headers.Authorization, undefined);
        return new Response(null, { headers: { "x-encrypted-param": "fixture-media" } });
      }
      assert.fail("unexpected transport path");
    } catch (error) {
      faults.push(error);
      throw error;
    }
  }
  const speechStub = {
    async transcribe(audio) {
      operations.push(["transcribe", audio.format]);
      return "任务：【飞书收件】核对设计";
    },
    async synthesize(_settings, answer, formats) {
      operations.push(["synthesize", formats[0], answer]);
      return { format: formats[0], bytes: formats[0] === "mp3" ? mp3 : opus };
    },
  };
  plugin = new TaskPanelPlugin(board, dir, transport, undefined, speechStub);
  const read = () => plugin.read("owner", {});
  const act = (input) => board.act("owner", input, async () => {});
  async function check(id) {
    const { revision } = await board.details("owner", id);
    await act({ op: "check", id, revision: String(revision), done: "yes" });
  }
  let started = false;
  async function apply(next, sync = true) {
    await saveConfig(dir, next);
    if (started) await plugin.reloadChannels();
    else {
      started = true;
      await plugin.start();
    }
    if (sync)
      await until(async () => {
        if (faults.length) throw faults[0];
        const state = await read();
        return ["feishu", "weixin"].every((k) => !next[k] || state.synced[k]);
      });
  }
  const notify = async () => {
    await plugin.bridge.notify(new AbortController().signal);
    if (faults.length) throw faults[0];
  };
  function gate() {
    const p = Promise.withResolvers();
    pending.push(p);
    return p;
  }
  return {
    store,
    board,
    plugin,
    speechStub,
    chat,
    out,
    messages,
    operations,
    read,
    act,
    check,
    apply,
    notify,
    gate,
  };
}

test("overlapping Feishu pages skip claimed commands but every fresh page still needs a p2p check", async (t) => {
  const x = await lab(t);
  const { feishu: cfg } = config();
  const apply = (sync) => x.apply({ feishu: cfg }, sync);
  const ok = x.chat.response;
  x.messages.feishu = [feishu("first", "我的待办")];
  await apply();
  assert.equal(x.out.feishu.length, 1);
  // Reloading uses a new subscription with the same durable claim. Even an
  // edited duplicate that now matches intake cannot be imported a second way.
  x.messages.feishu = [feishu("first", "待办：重复消息")];
  x.chat.response = () => Response.json({ code: 99991672, msg: "offline-private" }, { status: 400 });
  await apply(false);
  await until(async () => (await x.read()).channels.feishu !== "连接中");
  assert.equal(x.chat.checks, 1);
  assert.equal((await x.read()).channels.feishu, "已连接");
  assert.equal((await x.read()).items.length, 0);
  x.messages.feishu.push(feishu("next", "待办：新的计划"));
  await apply(false);
  await until(async () => (await x.read()).channels.feishu !== "连接中");
  assert.match((await x.read()).channels.feishu, /im:chat:read/);
  assert.equal(x.chat.checks, 2);
  assert.equal((await x.read()).items.length, 0);
  assert.equal(x.out.feishu.length, 1);
  x.chat.response = () => Response.json({ code: 0, data: { chat_mode: "group" } });
  await apply(false);
  await until(async () => (await x.read()).channels.feishu !== "连接中");
  assert.match((await x.read()).channels.feishu, /单聊/);
  assert.equal(x.out.feishu.length, 1);
  x.chat.response = ok;
  await apply();
  assert.equal(x.chat.checks, 4);
  assert.deepEqual((await x.read()).items.map((row) => row.text), ["新的计划"]);
  assert.equal(x.out.feishu.length, 2);
  await apply();
  assert.equal(x.chat.checks, 4);
  assert.equal(x.out.feishu.length, 2);
  // The same message ids in a different app must not be suppressed.
  await x.apply({ feishu: { ...cfg, appId: "cli_another" } });
  assert.equal(x.chat.checks, 5);
  assert.equal(x.out.feishu.length, 4);
});

test("two task-only channels create, categorize, reschedule, list and receive only their own desktop completion", async (t) => {
  const x = await lab(t);
  const cfg = config();
  // The same IDs must not collide between platforms. The owner's own category
  // edit must allow an immediate reschedule without requesting a second list.
  x.messages.feishu = [
    feishu("create"),
    feishu("list", "待办 飞书收件"),
    feishu("category", "分类 1 产品"),
    feishu("date", "改期 1 明天"),
    feishu("last", "查看分类 产品"),
  ];
  x.messages.weixin = [
    weixin("create", "任务：【微信收件】整理资料"),
    weixin("list", "待办 微信收件"),
    weixin("category", "分类 1 资料"),
    weixin("date", "改期 1 后天", true),
    weixin("last", "查看分类 资料"),
  ];
  await x.apply(cfg);
  const state = await x.read();
  assert.equal(state.items.length, 2);
  assert.deepEqual(state.mobile.issues, {});
  assert.deepEqual(
    x.operations.filter((o) => o[0] === "transcribe"),
    [["transcribe", "opus"]],
  );
  for (const [source, title, category, days, type] of [
    ["feishu", "核对设计", "产品", 1, "audio"],
    ["weixin", "整理资料", "资料", 2, "file"],
  ]) {
    const list = x.out[source];
    assert.deepEqual(
      list.map((m) => m.type),
      Array(5).fill(["text", type]).flat(),
    );
    assert.match(list[0].text, /已记入待办/);
    assert.match(list[4].text, /已移至/);
    assert.match(list[6].text, /已改到/);
    assert.ok(list[8].text.includes(title) && list[8].text.includes(category));
    const entry = state.items.find((i) => i.source === source);
    const original = x.messages[source][3];
    const expected = new Date(Number(original.create_time ?? original.create_time_ms));
    expected.setDate(expected.getDate() + days);
    assert.equal(entry.text, title);
    assert.equal(entry.category, category);
    assert.equal(entry.deadline, localDay(expected));
    await x.act({
      op: "update",
      id: entry.id,
      revision: String(entry.revision),
      deadline: entry.deadline,
      notes: "private-note",
      criteria: "private-review",
    });
    await x.check(entry.id);
  }
  const local = await x.act({ op: "create", text: "desktop-only", requestId: randomUUID() });
  await x.check(local);
  await x.notify();
  await x.notify();
  assert.equal(x.out.feishu.length, 11);
  assert.equal(x.out.weixin.length, 11);
  assert.equal(x.out.feishu.at(-1).text, "「核对设计」已完成。");
  assert.equal(x.out.weixin.at(-1).text, "「整理资料」已完成。");
  assert.equal(x.out.weixin.at(-1).context, "private-context-last");
  assert.ok(x.out.weixin.every((m) => m.user === wx.user));
  assert.equal(new Set(x.out.feishu.map((m) => m.uuid)).size, 11);
  assert.doesNotMatch(JSON.stringify(x.out), /private-note|private-review|desktop-only/);
  assert.doesNotMatch(
    JSON.stringify(await x.read()),
    /private-context|offline-tenant|offline-weixin|audio_out/,
  );
  // A fresh subscription replays both pages. The persistent claim must win
  // even though all in-memory message IDs and list numbers have reset.
  await x.apply(cfg);
  assert.equal((await x.read()).items.length, 3);
  assert.equal(x.out.feishu.length, 11);
  assert.equal(x.out.weixin.length, 11);
  assert.equal(x.operations.length, 11);
});

test("a completion acknowledged in the originating chat is never announced a second time", async (t) => {
  const x = await lab(t);
  const cfg = config();
  cfg.weixin.mobile.voice = false;
  x.messages.weixin = [weixin("create", "任务：核对原型"), weixin("list", "待办"), weixin("done", "完成 1")];
  await x.apply({ weixin: cfg.weixin });
  assert.equal((await x.read()).items[0].state, "done");
  assert.match(x.out.weixin.at(-1).text, /已完成/);
  await x.notify();
  assert.equal(x.out.weixin.length, 3);
  assert.equal(x.out.weixin.filter((m) => m.text.includes("已完成")).length, 1);
});

test("a concurrent desktop edit still invalidates the phone's number and expired contexts cannot notify", async (t) => {
  const x = await lab(t);
  const cfg = config();
  x.messages.weixin = [
    weixin("add", "任务：核对进度"),
    weixin("show", "待办"),
    weixin("mutate", "分类 1 手机修改"),
  ];
  // Simulate a desktop edit between the text reply and the next phone request.
  x.speechStub.synthesize = async (_config, answer) => {
    if (answer.startsWith("待办\n")) {
      const [item] = (await x.read()).items;
      await x.act({
        op: "update",
        id: item.id,
        revision: String(item.revision),
        deadline: "",
        category: "桌面修改",
        notes: "private-note",
      });
    }
    return { format: "mp3", bytes: mp3 };
  };
  await x.apply({ weixin: cfg.weixin, speech });
  const [item] = (await x.read()).items;
  assert.equal(item.category, "桌面修改");
  assert.match(x.out.weixin.filter((m) => m.type === "text").at(-1).text, /已有变化|重新查看/);
  assert.doesNotMatch(JSON.stringify(x.out), /private-note/);
  await x.check(item.id);
  const count = x.out.weixin.length;
  const later = Date.now() + 601000;
  t.mock.method(Date, "now", () => later);
  await x.notify();
  t.mock.restoreAll();
  await x.notify();
  assert.equal(x.out.weixin.length, count);
});

test("ASR and speech-service failures degrade to text without executing or replying twice", async (t) => {
  const x = await lab(t);
  const cfg = config();
  x.speechStub.transcribe = async () => {
    throw Error("transcription_failed");
  };
  x.speechStub.synthesize = async () => {
    throw Error("private-upstream-error");
  };
  x.messages.feishu = [feishu("audio")];
  x.messages.weixin = [weixin("voice", "记一下【工作】提交报告", true)];
  await x.apply(cfg);
  const state = await x.read();
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].text, "提交报告");
  assert.equal(state.items[0].category, "工作");
  assert.equal(x.out.feishu.length, 1);
  assert.match(x.out.feishu[0].text, /没能识别/);
  assert.equal(x.out.weixin.length, 1);
  assert.match(x.out.weixin[0].text, /已记入待办/);
  assert.equal(state.mobile.issues.weixin, "已发文字，语音回复未确认");
  assert.doesNotMatch(JSON.stringify([state, x.out]), /private-upstream-error/);
  await x.apply(cfg);
  assert.equal(x.out.feishu.length + x.out.weixin.length, 2);
  // Switching to one-way intake drops the old reply capability and watch.
  x.messages.weixin = [weixin("one-way", "任务：仅收件"), weixin("no-list", "待办")];
  await x.apply({ weixin: wx });
  assert.deepEqual((await x.read()).mobile.modes, {});
  assert.equal((await x.read()).items.length, 2);
  await x.check(state.items[0].id);
  await x.notify();
  assert.equal(x.out.weixin.length, 1);
});

test("reloading cancels transcription and old long polls, revokes list indexes and separates replacement accounts", async (t) => {
  const x = await lab(t);
  const cfg = config();
  cfg.weixin.mobile.voice = false;
  x.messages.weixin = [weixin("same", "任务：已保存的旧账号待办"), weixin("list", "待办")];
  await x.apply({ weixin: cfg.weixin });
  const [saved] = (await x.read()).items;
  const oldScope = new Weixin(cfg.weixin).scope;
  const oldCursor = await x.board.cursor("weixin", oldScope);
  assert.equal(x.out.weixin.length, 2);
  const gate = x.gate();
  let recognition, oldPoll;
  x.speechStub.transcribe = async (_audio, signal) => {
    recognition = signal;
    await gate.promise;
    return "任务：过期的飞书请求";
  };
  x.messages.feishu = [feishu("paused")];
  x.messages.weixin = async (signal) => {
    oldPoll = signal;
    await gate.promise;
    return [weixin("cancelled", "任务：已撤销")];
  };
  await x.apply(cfg, false);
  await until(() => recognition && oldPoll);
  const replacement = {
    ...cfg.weixin,
    user: "replacement@im.wechat",
    token: "second-account",
    mobile: { ...cfg.weixin.mobile, voice: false },
  };
  x.messages.weixin = [
    weixin("same", "任务：新账号任务", false, replacement),
    weixin("old", "任务：旧用户"),
    weixin("index", "完成 1", false, replacement),
  ];
  await x.apply({ weixin: replacement });
  assert.equal(recognition.aborted, true);
  assert.equal(oldPoll.aborted, true);
  gate.resolve();
  await x.check(saved.id);
  await x.notify();
  await x.plugin.close();
  const state = await x.read();
  assert.equal(state.channels.feishu, "未配置");
  assert.equal(state.channels.weixin, "已连接");
  assert.equal(state.items.length, 2);
  assert.equal(state.items.find((i) => i.id === saved.id).state, "done");
  assert.equal(state.items.find((i) => i.text === "新账号任务").state, "queued");
  assert.equal(await x.board.cursor("weixin", oldScope), oldCursor);
  assert.ok(await x.board.cursor("weixin", new Weixin(replacement).scope));
  assert.equal(x.out.feishu.length, 0);
  assert.equal(x.out.weixin.length, 4);
  assert.ok(x.out.weixin.slice(2).every((m) => m.user === replacement.user));
  assert.match(x.out.weixin.at(-1).text, /编号已失效/);
  assert.equal((await x.store.db.serial(() => x.store.db.get("SELECT COUNT(*) AS n FROM sa_tasks"))).n, 0);
});
