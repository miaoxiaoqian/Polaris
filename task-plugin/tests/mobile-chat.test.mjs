import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { host } from "./host.mjs";
import { MobileBridge } from "../../src/hub/task-panel/mobile.ts";

async function fixture(t) {
  const h = await host();
  const { hub, url, session, close } = h;
  const { store } = hub;
  t.after(close);
  await store.db.serial(async () => {
    for (const [id, name] of [
      ["book", "读书助手"],
      ["team", "项目助理"],
      ["excluded", "未授权助手"],
    ])
      await store.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES(?,?,?,'custom-acp',1)", [
        id,
        name,
        "unused",
      ]);
  });
  const fail = () => assert.fail("unexpected audio/network request");
  const mobile = new MobileBridge(hub.taskPanel.board, { transcribe: fail, synthesize: fail });
  const config = {
    mode: "hub",
    agents: ["book", "team"],
    voice: false,
    notify: false,
    sinceMs: Date.now() - 1,
  };
  const controller = new AbortController();
  t.after(() => controller.abort());
  const replies = [];
  const deliver = (
    text,
    {
      source = "feishu",
      scope = "test",
      id = randomUUID(),
      settings = {},
      channel = {},
      signal = controller.signal,
      bridge = mobile,
    } = {},
  ) =>
    bridge.deliver(
      source,
      scope,
      { ...config, ...settings },
      {
        id,
        text,
        sentAt: Date.now(),
        reply: async (value) => {
          replies.push(value);
        },
        ...channel,
      },
      false,
      signal,
    );
  async function answer(expected, output = "合成回复") {
    for (let i = 0; i < 150; i++) {
      for (const id of ["book", "team", "excluded"]) {
        const messages = await store.pendingForBot(id);
        if (!messages.length) continue;
        assert.equal(messages.length, 1);
        const [item] = messages;
        assert.ok(expected.includes(id), "unexpected bot " + id);
        await store.publishBotMessage(id, {
          conversationId: item.conversationId,
          replyTo: item.id,
          status: "complete",
          blocks: [{ type: "text", text: output }],
        });
        await store.acknowledgeDelivery(id, item.id, { outcome: "completed" });
        return { bot: id, conversation: item.conversationId, text: item.blocks[0].text };
      }
      await wait(20);
    }
    assert.fail("missing local bot turn");
  }
  const count = () =>
    store.db.serial(async () => (await store.db.get("SELECT COUNT(*) n FROM deliveries")).n);
  const call = randomUUID();
  const post = (body, auth = session.token) =>
    fetch(url + "/talk", {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: "Bearer " + auth } : {}) },
      body: JSON.stringify({ id: randomUUID(), session: call, ...body }),
    });
  return { ...h, mobile, deliver, config, answer, count, replies, post, fail };
}

test("verified phone conversations recover mistaken checks without reusing lost or unrelated numbers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2030, 11, 31, 12).getTime() });
  const { hub, deliver, replies, count, fail } = await fixture(t);
  const bridge = new MobileBridge(hub.taskPanel.board, {
    transcribe: async () => "帮我重开第一条。",
    synthesize: fail,
  });
  const day = "2031-01-01";
  const board = hub.taskPanel.board;
  const id = await board.act("owner", {
    op: "create", text: "取训练用品", deadline: day, notes: "只保存在主机", requestId: randomUUID(),
  }, async () => {});
  const state = async () => (await board.read("owner", {})).items.find(item => item.id === id);
  const original = await state();
  const send = async (source, text, options = {}) => {
    await deliver(text, { bridge, source, ...options });
    return replies.at(-1);
  };
  for (const source of ["feishu", "weixin"]) {
    assert.match(await send(source, "明天"), /明天到期.*1\. 取训练用品/su);
    assert.match(await send(source, "完成 1"), /重开 1/);
    await send(source, "已完成", { channel: { reply: async () => { throw Error("offline"); } } });
    assert.match(await send(source, "重开 1"), /编号已失效/);
    assert.equal((await state()).state, "done");
    assert.match(await send(source, "已完成"), /1\. 取训练用品/);
    const voice = { id: randomUUID(), channel: { voice: true, loadAudio: async () => ({ format: "ogg", bytes: new Uint8Array(8) }) } };
    assert.match(await send(source, "", voice), /已恢复.*取训练用品/);
    const before = replies.length;
    await send(source, "", voice);
    assert.equal(replies.length, before);
    assert.equal((await state()).state, "queued");
  }
  assert.equal((await state()).revision, original.revision + 4);
  assert.doesNotMatch(replies.join("\n"), /只保存在主机/);
  assert.equal(await count(), 0);
});

test("failed text invalidates both lists while an unconfirmed voice attachment preserves delivered numbers", async (t) => {
  const { deliver, replies, mobile, hub } = await fixture(t);
  await deliver("任务：【工作】核对图纸");
  await deliver("任务：【生活】购买食材");
  await deliver("待办 工作");
  assert.match(replies.at(-1), /核对图纸/);
  const failure = async () => {
    throw Error("offline");
  };
  await deliver("待办 生活", { channel: { reply: failure } });
  assert.match(mobile.summary().issues.feishu, /回信未确认/);
  await deliver("完成 1");
  assert.match(replies.at(-1), /编号已失效/);
  const state = async () => (await hub.taskPanel.board.read("owner", {})).items;
  assert.deepEqual(
    (await state()).map((r) => r.state),
    ["queued", "queued"],
  );
  const voice = new MobileBridge(hub.taskPanel.board, { synthesize: failure });
  voice.configure({ voice: "test" });
  await deliver("待办 生活", {
    bridge: voice,
    settings: { voice: true },
    channel: { replyAudio: failure, audioFormats: ["mp3"] },
  });
  assert.match(voice.summary().issues.feishu, /语音回复未确认/);
  await deliver("完成 1", { bridge: voice });
  assert.match(replies.at(-1), /购买食材/);
  assert.equal((await state()).find((r) => r.text === "核对图纸").state, "queued");
});

test("late queries cannot restore numbering after a failed private text reply", async (t) => {
  const { deliver, replies, hub } = await fixture(t);
  const now = Date.now();
  const send = (text, offset, reply) =>
    deliver(text, {
      source: "weixin",
      settings: { sinceMs: now - 30_000 },
      channel: { sentAt: now + offset, ...(reply && { reply }) },
    });
  const failure = async () => {
    throw Error("offline");
  };
  await send("任务：整理资料", -9000);
  for (const [message, offset] of [
    ["待办", -5000],
    ["帮助", -1000],
  ]) {
    await send("待办", offset - 2000);
    assert.match(replies.at(-1), /1\. 整理资料/);
    await send(message, offset, failure);
    await send("待办", offset - 1000);
    await send("完成 1", offset);
    assert.match(replies.at(-1), /编号已失效/);
  }
  const { items } = await hub.taskPanel.board.read("owner", {});
  assert.equal(items[0].state, "queued");
  await send("待办", 0);
  await send("完成 1", 0);
  assert.match(replies.at(-1), /已完成「整理资料」/);
});

test("unconfirmed replies distinguish a dropped connection from a permission denial and never resend", async (t) => {
  const { deliver, mobile, request } = await fixture(t);
  for (const [source, reason, status] of [
    ["weixin", "connection lost", "回信未确认，请先核对任务或会话"],
    ["feishu", "permissions", "回信未确认，请检查发信权限"],
    ["feishu", "rate_limit", "回信受限，请先核对任务或会话"],
  ]) {
    const id = randomUUID();
    let attempts = 0;
    const channel = {
      reply: async () => {
        attempts++;
        throw Error(reason);
      },
    };
    await deliver("任务：检查清单", { source, id, channel });
    await deliver("任务：检查清单", { source, id, channel });
    assert.equal(attempts, 1);
    assert.equal(mobile.summary().issues[source], status);
    await deliver("待办", { source });
    assert.equal(mobile.summary().issues[source], undefined);
  }
  const data = await (await request(null, { view: "unified" })).json();
  assert.equal(data.items.length, 3);
});

test("lost paired responses invalidate unseen task numbers and confirmed responses enable consecutive edits", async (t) => {
  const { post } = await fixture(t);
  const say = async (text, id = randomUUID(), previous) => {
    const r = await post({ text, id, previous });
    assert.equal(r.status, 200);
    return (await r.json()).text;
  };
  await say("任务：【工作】核对图纸");
  await say("任务：【生活】购买食材");
  const seen = randomUUID(),
    lost = randomUUID(),
    back = randomUUID(),
    edit = randomUUID();
  assert.match(await say("待办 工作", seen), /核对图纸/);
  assert.match(await say("待办 生活", lost, seen), /购买食材/);
  assert.match(await say("完成 1", randomUUID(), seen), /编号已失效/);
  assert.match(await say("待办 生活", back), /购买食材/);
  assert.match(await say("改期 1 明天", edit, back), /已改到/);
  assert.match(await say("完成 1", randomUUID(), edit), /购买食材/);
});

test("progress notices follow child attention, avoid duplicates and report resumption once", async (t) => {
  const { deliver, hub, mobile, replies } = await fixture(t);
  const notices = [];
  await deliver("任务：整理文档", {
    settings: { notify: true },
    channel: {
      reply: async (text, signal, key) => {
        if (key) notices.push({ text, key });
      },
    },
  });
  const [{ id }] = (await hub.taskPanel.board.read("owner", {})).items;
  const engine = hub.superAgentEngine;
  await engine.createTask("owner", {
    inboxId: id,
    requestId: randomUUID(),
    prompt: "整理文档",
    decompose: true,
    autoStart: false,
  });
  const child = (await engine.taskDetail("owner", id)).children[0].id;
  const change = async (task, state) => {
    const db = hub.store.db;
    await db.serial(() => db.run("UPDATE sa_tasks SET state=? WHERE id=?", [state, task]));
    for (let i = 0; i < 2; i++) await mobile.notify(new AbortController().signal);
  };
  await change(id, "planning");
  await change(id, "running");
  await change(child, "waiting_input");
  await deliver("待办", { settings: { notify: true } });
  assert.match(replies.at(-1), /待确认/);
  replies.length = 0;
  await change(child, "running");
  assert.deepEqual(
    notices.map((n) => n.text),
    ["「整理文档」进行中。", "「整理文档」待确认。"],
  );
  assert.deepEqual(replies, ["「整理文档」进行中。"]);
  assert.equal(new Set(notices.map((n) => n.key)).size, 2);
});

test("mobile chat uses the router, authorized targets and separate sessions without producing tasks", async (t) => {
  const { deliver, answer, count, replies, request } = await fixture(t);
  await deliver("有哪些助手");
  assert.match(replies[0], /项目助理/);
  assert.doesNotMatch(replies[0], /未授权/);
  await deliver("@未授权助手 你好");
  assert.match(replies.at(-1), /没有找到/);
  assert.equal(await count(), 0);
  const [, first] = await Promise.all([deliver("给我一份阅读计划"), answer(["book", "team"])]);
  assert.match(replies.at(-1), /合成回复/);
  const [, named] = await Promise.all([deliver("找 项目助理 讨论验收标准"), answer(["team"])]);
  assert.equal(named.text, "讨论验收标准");
  const [, follow] = await Promise.all([
    deliver("再详细一些", { settings: { mode: "agent", agents: ["team"] } }),
    answer(["team"]),
  ]);
  assert.equal(named.conversation, follow.conversation);
  if (first.bot !== "team") assert.notEqual(first.conversation, named.conversation);
  const [, other] = await Promise.all([
    deliver("@项目助理 同一用户另一端", { source: "weixin" }),
    answer(["team"]),
  ]);
  assert.notEqual(other.conversation, named.conversation);
  await deliver("新对话");
  const [, fresh] = await Promise.all([deliver("@项目助理 重新讨论"), answer(["team"])]);
  assert.notEqual(fresh.conversation, named.conversation);
  assert.deepEqual((await (await request(null, { view: "unified" })).json()).items, []);
  assert.equal(await count(), 5);
});

test("a phone can address the displayed assistant by voice without changing default or bypassing approval", async (t) => {
  const { hub, deliver, replies, answer, count, fail } = await fixture(t);
  let transcript = "";
  const bridge = new MobileBridge(hub.taskPanel.board, { transcribe: async () => transcript, synthesize: fail });
  const settings = { mode: "agent", agents: ["book", "team"] };
  const send = (text, more) => deliver(text, { bridge, settings, ...more });
  await send("有哪些助手");
  const roster = replies.at(-1);
  const index = /^(\d+)\. 项目助理/mu.exec(roster)[1];
  const route = "找" + index + "号助手 ";
  assert.doesNotMatch(roster, /未授权助手|book|team/);
  await send(route + "删除临时文件");
  assert.match(replies.at(-1), /核对权限/);
  assert.equal(await count(), 0);
  transcript = "找第" + (index === "1" ? "一" : "二") + "位助手，讨论 Ａ 版";
  const id = randomUUID();
  const channel = { voice: true, loadAudio: async () => ({ format: "ogg", bytes: new Uint8Array(12) }) };
  const [, named] = await Promise.all([send("", { id, channel }), answer(["team"])]);
  assert.equal(named.text, "讨论 Ａ 版");
  assert.match(replies.at(-1), /项目助理 · 合成回复/);
  await send("", { id, channel });
  assert.equal(await count(), 1);
  const [, fixed] = await Promise.all([send("继续"), answer(["book"])]);
  assert.equal(fixed.text, "继续");
  assert.notEqual(named.conversation, fixed.conversation);
  assert.equal(await count(), 2);
  await send(route + "继续", { source: "weixin" });
  assert.match(replies.at(-1), /有哪些助手/);
  await send("助手列表", { channel: { reply: async () => { throw Error("offline"); } } });
  await send(route + "继续");
  assert.match(replies.at(-1), /有哪些助手/);
  await send("有哪些助手");
  await send(route + "继续", { scope: "updated" });
  assert.match(replies.at(-1), /有哪些助手/);
  assert.equal(await count(), 2);
});

test("a paired talk client must echo the visible directory before numbered addressing", async (t) => {
  const { post, answer, count } = await fixture(t);
  const first = randomUUID();
  const list = await (await post({ text: "有哪些助手", id: first })).json();
  const index = /^(\d+)\. 项目助理/mu.exec(list.text)[1];
  const text = "找" + index + "号助手 核对流程";
  const wrong = randomUUID();
  const lost = await (await post({ text, id: wrong })).json();
  assert.match(lost.text, /有哪些助手/);
  assert.equal(await count(), 0);
  const confirmed = randomUUID();
  await post({ id: confirmed, previous: wrong, text: "有哪些助手" });
  const [response, handled] = await Promise.all([
    post({ text, previous: confirmed, agent: "book" }), answer(["team"]),
  ]);
  assert.equal(handled.text, "核对流程");
  assert.equal((await response.json()).text, "项目助理 · 合成回复");
  assert.equal(await count(), 1);
});

test("hub, named and paired chat follow the owner's approval policy including changes before sending", async (t) => {
  const { hub, deliver, replies, post, count, fail } = await fixture(t);
  const engine = hub.superAgentEngine;
  const prompt = "修改代码并运行测试";
  const policy = (approvalForMedium) => engine.resources.saveSettings("owner", { approvalForMedium });
  await policy(true);
  assert.equal((await engine.routePreview("owner", { prompt })).risk.requiresApproval, true);
  await deliver(prompt);
  await deliver("@项目助理 " + prompt);
  assert.equal(replies.length, 2);
  assert.ok(replies.every((r) => r.includes("核对权限")));
  assert.match((await (await post({ text: prompt, agent: "team" })).json()).text, /核对权限/);
  await policy(false);
  assert.equal((await engine.routePreview("owner", { prompt })).risk.requiresApproval, false);
  const bridge = new MobileBridge(hub.taskPanel.board, { transcribe: fail, synthesize: fail }, async () => {
    await policy(true);
  });
  await deliver("@项目助理 " + prompt, { bridge });
  assert.match(replies.at(-1), /审批设置已变化/);
  assert.equal(await count(), 0);
});

test("explicit targets preserve the router's read-only rejection and never fall back to another agent", async (t) => {
  const { hub, deliver, replies, count } = await fixture(t);
  const db = hub.store.db;
  await db.serial(() =>
    db.run("INSERT INTO sa_capabilities(bot_id,host_id,tags_json,updated_by,updated_at) VALUES(?,?,?,?,?)", [
      "team",
      hub.superAgentEngine.localHostId,
      JSON.stringify(["read_only"]),
      "owner",
      Date.now(),
    ]),
  );
  await deliver("@项目助理 请整理下周计划");
  await deliver("请整理下周计划", { settings: { mode: "agent", agents: ["team", "book"] } });
  assert.equal(replies.length, 2);
  assert.ok(replies.every((r) => r.includes("暂不可用")));
  assert.equal(await count(), 0);
});

test("duplicate chat messages cannot dispatch twice across overlap or restart, unsafe work requires review", async (t) => {
  const { deliver, answer, count, replies, hub, fail } = await fixture(t);
  const id = randomUUID();
  const request = "@项目助理 给我一句摘要";
  const secret = ["test", "dummy"].join("-");
  await Promise.all([
    deliver(request, { id }),
    deliver(request, { id }),
    answer(["team"], "结果\\naccess_token=" + secret),
  ]);
  const again = new MobileBridge(hub.taskPanel.board, { transcribe: fail, synthesize: fail });
  await deliver(request, { id, bridge: again });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /结果/);
  assert.ok(!replies[0].includes(secret));
  await deliver("帮我删除服务器所有数据库");
  assert.match(replies.at(-1), /核对权限/);
  await deliver("给我一句摘要", { settings: { mode: "tasks", agents: [] } });
  assert.match(replies.at(-1), /只管理任务/);
  assert.equal(await count(), 1);
  const stored = await hub.store.db.all("SELECT * FROM task_plugin_mobile_seen");
  assert.ok(
    stored.every((row) => Object.keys(row).sort().join() === "digest,seen_at" && row.digest.length === 64),
  );
});

test("paired talk rejects unauthorized or ambiguous payloads, shares one task list, and blocks concurrent turns", async (t) => {
  const { post, request, answer, count } = await fixture(t);
  assert.equal((await post({ text: "待办" }, "")).status, 401);
  for (const invalid of [
    {},
    { text: "" },
    { text: "x", format: "mp4" },
    { audio: "!!", format: "webm" },
    { text: "x", audio: "AAAA", format: "webm" },
    { text: "x", recipient: "other" },
    { text: "x", agent: "../agent" },
    { text: "x", id: "bad" },
  ]) {
    assert.equal((await post(invalid)).status, 400);
  }
  const id = randomUUID();
  const draft = { id, text: "任务：【工作】明天 15:00 核对清单" };
  const r = await post(draft);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.match((await r.json()).text, /已记入/);
  assert.equal((await post(draft)).status, 409);
  const saved = (await (await request(null, { view: "unified", category: "工作" })).json()).items;
  assert.equal(saved.length, 1);
  assert.ok(saved[0].deadline);
  assert.match((await (await post({ text: "待办" })).json()).text, /核对清单/);
  const pending = post({ agent: "book", text: "读什么书" });
  const delivery = await answer(["book"], "先读这本");
  assert.equal(delivery.text, "读什么书");
  assert.equal((await post({ text: "完成 1" })).status, 429);
  assert.match((await (await pending).json()).text, /先读这本/);
  assert.equal(await count(), 1);
});
