import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TaskBoard } from "../../src/hub/task-panel/board.ts";
import { MobileActions } from "../../src/hub/task-panel/mobile-actions.ts";
import { MobileChat } from "../../src/hub/task-panel/mobile-chat.ts";
import { host } from "./host.mjs";

async function setup(t) {
  const { hub, session, close, request } = await host();
  t.after(close);
  const board = new TaskBoard(hub.store, hub.superAgentEngine);
  const chat = new MobileChat(board);
  const asks = [],
    watched = [];
  // The device and Hub are real, isolated fixtures. No bot or provider receives a request.
  chat.ask = async (turn, text) => {
    asks.push({ target: turn.target, session: turn.session, text });
    return "模拟答复";
  };
  const actions = new MobileActions(board, chat);
  const validate = () => hub.auth.validateSessionInTransaction(session);
  const run = (raw, extra = {}) =>
    actions.run(
      {
        owner: session.userId,
        session: "fixture-conversation",
        id: randomUUID(),
        label: "合成设备",
        signal: new AbortController().signal,
        validate,
        source: "feishu",
        scope: "fixture",
        sentAt: Date.now(),
        infer: false,
        watch: (id, title) => watched.push({ id, title }),
        ...extra,
      },
      raw,
    );
  const act = (input) => board.act(session.userId, input, validate);
  const create = (text, fields = {}) => act({ op: "create", requestId: randomUUID(), text, ...fields });
  const read = async (params = {}) => {
    const response = await request(undefined, { view: "unified", ...params });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { hub, session, act, create, read, run, asks, watched, actions, chat };
}

test("tomorrow uses the sender's calendar day and respects both timed boundaries", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2028, 2, 1, 0, 2).getTime() });
  const { create, run, asks, act } = await setup(t);
  const sentAt = new Date(2028, 1, 29, 23, 58).getTime();
  const first = new Date(2028, 2, 1).getTime(), end = new Date(2028, 2, 2).getTime();
  for (const [title, stamp] of [["上周记录", first - 1], ["开门取件", first], ["睡前读书", end - 1], ["下一天", end]]) {
    await create(title, { deadline: new Date(stamp).toISOString() });
  }
  await create("采购食材", { deadline: "2028-03-01", notes: "不回传备注" });
  const done = await create("已经办完", { deadline: "2028-03-01" });
  await act({ op: "check", id: done, done: "yes" });
  for (const query of ["明天", "明日任务", "帮我查明天的待办。", "我明天有哪些任务？", "明天到期的任务有哪些？",
    "看看明天要做什么", "明天我有什么任务？", "帮我看一下明天需要做什么。", "我明天该做什么？"]) {
    const list = await run(query, { sentAt });
    assert.match(list, /^明天到期/);
    for (const expected of ["开门取件", "睡前读书", "采购食材"]) assert.ok(list.includes(expected));
    assert.doesNotMatch(list, /上周记录|下一天|已经办完|不回传备注|今天/);
  }
  assert.match(await run("今天", { sentAt }), /上周记录/);
  assert.match(await run("今天要做什么？", { sentAt }), /上周记录/);
  assert.equal(asks.length, 0);
  assert.equal(await run("明天要做什么菜？", { sentAt }), "模拟答复");
  assert.deepEqual(asks.map(a => a.text), ["明天要做什么菜？"]);
});

test("tomorrow paging keeps the day filter and refreshes when midnight passes", async t => {
  const { create, run, asks } = await setup(t);
  for (let i = 0; i < 10; i++) await create("旧年清单" + i, { deadline: "2030-12-31" });
  await create("新年清单", { deadline: "2031-01-01" });
  const before = { sentAt: new Date(2030, 11, 30, 23, 59).getTime() };
  const after = { sentAt: new Date(2030, 11, 31, 0, 1).getTime() };
  const page = await run("明天", before);
  assert.equal(page.match(/旧年清单/gu)?.length, 8);
  assert.doesNotMatch(page, /新年/);
  const next = await run("下一页", before);
  assert.equal(next.match(/旧年清单/gu)?.length, 2);
  assert.doesNotMatch(next, /新年/);
  const fresh = await run("上一页", after);
  assert.match(fresh, /已刷新第一页.*明天到期.*新年清单/su);
  assert.doesNotMatch(fresh, /旧年/);
  assert.match(await run("查看 1", after), /新年清单/);
  assert.deepEqual(asks, []);
});

test("reopen hints skip old agent receipts and cannot retry them", async t => {
  const { create, act, run, read, hub, asks } = await setup(t);
  const personal = await create("写下周计划");
  await act({ op: "check", id: personal, done: "yes" });
  const legacy = randomUUID();
  await hub.store.db.serial(() => hub.store.db.run(
    `INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,state,received_at,finished_at,result)
     VALUES(?,'owner','weixin','qa','old-result','整理月报','done',?,?,'不要发送原文')`,
    [legacy, Date.now(), Date.now() + 1000],
  ));
  const list = await run("已完成");
  assert.match(list, /1\. 整理月报.*2\. 写下周计划.*重开 2/su);
  assert.doesNotMatch(list, /不要发送原文|重开 1/);
  assert.match(await run("重开 1"), /只能重开已勾选的个人待办/);
  assert.match(await run("重开第二条"), /已恢复.*写下周计划/);
  assert.equal((await read()).items.find(row => row.id === legacy).state, "done");
  assert.deepEqual(asks, []);
});

test("reopening a personal item uses the same number even when the list has moved", async (t) => {
  const { create, run, read, asks } = await setup(t);
  const id = await create("买牛奶", { deadline: "2030-02-03", category: "生活", notes: "- [x] 菠菜" });
  const other = await create("买牛奶", { deadline: "2030-02-04" });
  const state = async key => (await read()).items.find(r => r.id === key).state;
  await run("待办");
  assert.match(await run("完成 1"), /重开 1/);
  await create("插队", { deadline: "2030-02-02" });
  assert.match(await run("重开第１条？"), /已完成/);
  assert.match(await run("撤销完成 1、2"), /逐条/);
  assert.match(await run("重开 1 和 2"), /逐条/);
  assert.match(await run("重开 10"), /编号/);
  assert.match(await run("重开 1 完成第二条"), /个人待办|逐条/);
  assert.equal(await state(id), "done");
  const reopened = await run("请帮我重开第一条。");
  assert.match(reopened, /已恢复.*买牛奶/);
  assert.doesNotMatch(reopened, /菠菜/);
  assert.match(await run("重开 1"), /个人待办/);
  const item = await read({ item: id });
  assert.equal(await state(id), "queued");
  assert.equal(item.deadline, "2030-02-03");
  assert.equal(item.category, "生活");
  assert.equal(item.notes, "- [x] 菠菜");
  assert.equal(await state(other), "queued");
  assert.match(await run("完成第二条"), /买牛奶/);
  assert.match(await run("已完成"), /重开 1/);
  assert.match(await run("撤销完成 1"), /已恢复/);
  assert.equal(await state(other), "queued");
  assert.deepEqual(asks, []);
});

test("reopening rejects another account, lost lists, old revisions and expired numbers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { create, act, actions, run, read, asks } = await setup(t);
  const id = await create("买菜");
  await run("待办");
  await run("完成 1");
  for (const other of [{ source: "weixin" }, { scope: "different" }, { session: "different" }]) {
    assert.match(await run("重开 1", other), /已完成.*编号/);
  }
  await run("已完成");
  await act({ op: "update", id, deadline: "", revision: String((await read({ item: id })).revision), notes: "电脑上的新备注" });
  assert.match(await run("重开 1"), /已有变化/);
  assert.match(await run("重开 1"), /编号已失效/);
  await run("已完成");
  t.mock.timers.tick(600001);
  assert.match(await run("重开第一条"), /编号已失效/);
  await run("已完成");
  actions.clearNumbers();
  assert.match(await run("重开 1"), /编号已失效/);
  assert.equal((await read()).items[0].state, "done");
  assert.equal((await read({ item: id })).notes, "电脑上的新备注");
  assert.deepEqual(asks, []);
});

test("a delayed day list cannot replace a newer list or restore numbers after reset", async (t) => {
  const { create, run, asks, actions } = await setup(t);
  const when = { sentAt: new Date(2030, 0, 1, 10).getTime() };
  await create("今日送货", { deadline: "2030-01-01" });
  await create("明日取件", { deadline: "2030-01-02" });
  const read = actions.board.read.bind(actions.board);
  for (const reset of [false, true]) {
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    actions.board.read = async (...args) => {
      actions.board.read = read;
      const result = await read(...args);
      started.resolve();
      await resume.promise;
      return result;
    };
    const old = run("明天", when);
    await started.promise;
    if (reset) actions.clearNumbers();
    else assert.match(await run("今天", when), /今日送货/);
    resume.resolve();
    assert.doesNotMatch(await old, /明日取件/);
    assert.match(await run("查看 1", when), reset ? /编号已失效/ : /今日送货/);
  }
  assert.deepEqual(asks, []);
});

test("numbered assistants use the displayed recipient, not a task number or the default", async (t) => {
  const { hub, run, create, asks, watched } = await setup(t);
  const first = "studio_123456", second = "studio_789012";
  await hub.store.db.run(`INSERT INTO bots(id,name,secret_hash,online,role) VALUES
    ('studio_123456','项目助理','unused',1,''),('studio_789012','项目助理','unused',1,''),
    ('hidden','私有助手','unused',1,''),('work','内部协作','unused',1,'worker'),
    ('long','项目 助手','unused',1,''),('short','项目','unused',1,''),('off','日历','unused',0,'')`);
  await create("买鸡蛋", { notes: "个人备注", category: "食材" });
  const options = { authorized: [first, second, "long", "short", "work", "off"], target: first, infer: true };
  const ask = (text, extra) => run(text, { ...options, ...extra });
  assert.match(await ask("找2号助手 看看周报"), /有哪些助手/);
  assert.match(await ask("待办"), /1\. 买鸡蛋/);
  const roster = await ask("有哪些助手？");
  assert.doesNotMatch(roster, /studio_|私有助手|内部协作|买鸡蛋|个人备注|食材/);
  assert.match(roster, /10 分钟/);
  const slot = (word) => {
    const line = roster.split("\n").find(row => row.includes(word));
    assert.ok(line, "missing " + word);
    return Number(/^(\d+)\./u.exec(line)[1]);
  };
  const n = slot("789012");
  assert.notEqual(n, slot("123456"));
  assert.match(await ask("找" + slot("日历") + "号助手 安排"), /离线/);
  assert.match(await ask("找第" + n + "个助手"), /内容/);
  assert.match(await ask("找第" + n + "位助手，"), /内容/);
  assert.match(await ask("找" + n + "号助手和1号助手 对照"), /一位/);
  assert.match(await ask("找" + n + "号助手，1号助手 对照"), /一位/);
  assert.match(await ask("找" + n + "号助手、1号助手 对照"), /一位/);
  for (const prefix of ["找一个助手", "请帮我找一位助手", "找两个助手", "帮我找1和2号助手", "找第1位和第2位助手"])
    assert.match(await ask(prefix + " 讨论分工"), /一位|编号|有哪些助手/u, prefix);
  assert.match(await ask("找99号助手 你好"), /有哪些助手/);
  assert.match(await ask("找 项目 助手 我想讨论"), /唯一|不明确/);
  assert.match(await ask("找 项目 助手"), /唯一|内容/);
  assert.match(await ask("找「项目 助手」"), /唯一|内容/);
  assert.match(await ask("@项目"), /唯一|内容/);
  assert.equal(asks.length, 0);
  assert.equal(watched.length, 0);
  assert.equal(await ask("请帮我找第" + "０１２３４５"[n] + "个助手，核对预算"), "模拟答复");
  assert.equal(await ask("麻烦你，帮我找 " + n + " 号助手：再看看"), "模拟答复");
  assert.equal(await ask("找" + n + "号助手 继续"), "模拟答复");
  assert.equal(await ask("找「项目 助手」 讨论交付"), "模拟答复");
  assert.equal(await ask("找「项目」 助手 我想讨论"), "模拟答复");
  assert.equal(await ask("找『项目 助手』再讨论"), "模拟答复");
  assert.equal(await ask("找“项目”，检查 Ａ 版？"), "模拟答复");
  assert.equal(await ask('@"项目 助手" 整理'), "模拟答复");
  assert.deepEqual(asks.map(({ target, text }) => [target, text]), [
    [second, "核对预算"], [second, "再看看"], [second, "继续"], ["long", "讨论交付"], ["short", "助手 我想讨论"],
    ["long", "再讨论"], ["short", "检查 Ａ 版？"], ["long", "整理"],
  ]);
  assert.doesNotMatch(JSON.stringify(asks), /个人备注|食材|买鸡蛋/);
  assert.match(await ask("进度 1"), /买鸡蛋/);
  assert.match(await ask("完成 1"), /已完成/);
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM task_plugin_items")).n, 1);
  const only = { authorized: [] };
  assert.match(await ask("找" + n + "号助手 更新周报", only), /只管理任务/);
  assert.equal(asks.length, 8);
});

test("spoken roster questions and joined addresses do not reach a default assistant", async (t) => {
  const { run, asks, watched, chat } = await setup(t);
  const all = Array.from({ length: 20 }, (_, i) => ({ id: "guide_" + i, name: "项目 " + i, online: true }));
  chat.agents = async () => all;
  const send = text => run(text, { infer: true, target: "guide_3" });
  for (const question of ["请问有哪些助手？", "麻烦你，帮我看一下助手列表。", "请列出可用助手", "我有哪些助手呢？"])
    assert.match(await send(question), /^1\. 项目 0\n/u, question);
  for (const words of ["找1号助手、找2号助手", "找一号助手；再找二号助手", "找第一位助手，和第二位助手",
    "找一号助手 ／ 第２个助手", "请问，找1号助手 / 2号助手", "请帮我找第一个助手以及第二个助手", "找1号助手，然后找第二位助手"])
    assert.match(await send(words + " 核对周报"), /一位助手/u, words);
  assert.deepEqual(asks, []);
  assert.deepEqual(watched, []);
  await send("请问，找二号助手，核对第 2 份周报。");
  assert.deepEqual(asks.map(({ target, text }) => [target, text]), [["guide_1", "核对第 2 份周报。"]]);
  // The first twenty must not mask an authorized bot whose name looks like a number.
  all.push({ id: "another", name: "1号助手", online: true });
  assert.match(await send("有哪些助手"), /完整 ID/);
  assert.match(await send("找1号助手 讨论周报"), /完整 ID/);
  assert.equal(asks.length, 1);
  await send("找「1号助手」 讨论周报");
  assert.equal(asks.at(-1).target, "another");
});

test("assistant numbers cannot be revived by a late roster load or guessed from a bot name", async (t) => {
  const { hub, run, asks, chat } = await setup(t);
  await hub.store.db.run(`INSERT INTO bots(id,name,secret_hash,online) VALUES
    ('one','普通助手','unused',1),('two','1号助手','unused',1)`);
  const read = chat.agents.bind(chat);
  const entries = await read({ owner: "owner" });
  const [first] = entries;
  const label = first.id === "one" ? "1号助手" : "2号助手";
  await hub.store.db.run("UPDATE bots SET name=? WHERE id='two'", [label]);
  const delayed = Promise.withResolvers();
  chat.agents = () => delayed.promise;
  const before = Date.now();
  const outdated = run("有哪些助手", { sentAt: before });
  await run("新对话", { sentAt: before + 1 });
  delayed.resolve(await read({ owner: "owner" }));
  assert.match(await outdated, /最新编号|失效/);
  chat.agents = read;
  await run("有哪些助手", { sentAt: before + 2 });
  assert.match(await run("找" + label + " 你好", { sentAt: before + 3 }), /完整 ID|重叠/);
  assert.equal(asks.length, 0);
  await run("找「" + label + "」 你好");
  assert.equal(asks[0].target, "two");
});

test("assistant numbers expire on roster, authorization, channel, session and reply changes", async (t) => {
  const { hub, run, asks, actions } = await setup(t);
  await hub.store.db.run(`INSERT INTO bots(id,name,secret_hash,online) VALUES
    ('primary','甲','unused',1),('other','乙','unused',1)`);
  const ask = (text, extra) => run(text, { authorized: ["primary", "other"], target: "other", ...extra });
  const route = "找一号助手 继续";
  const now = Date.now();
  const show = async () => assert.match(await ask("助手列表"), /^1\./mu);
  await show();
  assert.match(await ask(route, { sentAt: now - 1 }), /有哪些助手/);
  for (const extra of [{ source: "weixin" }, { session: "other" }, { scope: "another" }, { authorized: ["other"] }]) {
    await show();
    assert.match(await ask(route, extra), /有哪些助手/);
  }
  await show();
  await hub.store.db.run("UPDATE bots SET name='已改名' WHERE id='primary'");
  assert.match(await ask(route), /有哪些助手/);
  await show();
  actions.clearNumbers();
  assert.match(await ask(route), /有哪些助手/);
  await show();
  await ask("新对话");
  assert.match(await ask(route), /有哪些助手/);
  await show();
  const original = Date.now;
  try {
    Date.now = () => original() + 610_000;
    assert.match(await ask(route), /有哪些助手/);
  } finally {
    Date.now = original;
  }
  assert.equal(asks.length, 0);
});

test("the directory has bounded entries, preserves number and name boundaries, and refuses indistinguishable twins", async (t) => {
  const { hub, run, asks } = await setup(t);
  const ids = Array.from({ length: 20 }, (_, i) => "guide_" + String(i + 1).padStart(6, "0"));
  const long = "每月工作计划".repeat(9);
  await hub.store.db.transaction(async () => {
    for (const id of ids) {
      await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,online) VALUES(?,?,?,1)", [id, long, "unused"]);
    }
  });
  const ask = (text) => run(text, { authorized: ids });
  const list = await ask("可用助手");
  assert.ok(list.length < 1500);
  assert.equal(list.match(/^\d+\./gmu).length, 20);
  assert.doesNotMatch(list, /guide_/);
  for (const i of [1, 10, 11, 20]) {
    const word = { 1: "一", 10: "十", 11: "十一", 20: "二十" }[i];
    const line = list.split("\n").find(entry => entry.startsWith(i + ". "));
    const suffix = /· (\d{6})$/u.exec(line)?.[1];
    assert.ok(suffix, "long names must keep their identifying suffix");
    assert.equal(await ask("请找第" + word + "位助手，检查第" + i + "项？"), "模拟答复");
    assert.equal(asks.at(-1).target, "guide_" + suffix);
    assert.equal(asks.at(-1).text, "检查第" + i + "项？");
  }
  await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,online) VALUES('alt_000001',?,'unused',1)", [long]);
  const collision = { authorized: [ids[0], "alt_000001"] };
  assert.match(await run("助手列表", collision), /完整 ID/);
  assert.match(await run("找1号助手 看看", collision), /完整 ID/);
  assert.equal(asks.length, 4);
  assert.equal(await run("找 alt_000001 看看", collision), "模拟答复");
  assert.equal(asks.at(-1).target, "alt_000001");
});

test("review lists show the reason without leaking note text or accepting numbered decisions in chat", async (t) => {
  const { hub, run, create, act, asks, watched } = await setup(t);
  const engine = hub.superAgentEngine;
  await create("普通待办");
  const seed = async (prompt, state, category = "工作", decompose = false) => {
    const { task } = await engine.createTask("owner", {
      requestId: randomUUID(), prompt, autoStart: false, decompose, acceptanceCriteria: "仅用于验收",
    });
    await hub.store.db.run("UPDATE sa_tasks SET state=?,result='内部交付正文' WHERE id=?", [state, task.id]);
    await act({ op: "update", id: task.id, revision: "0", category, deadline: "", notes: "- [ ] 私人备忘" });
    return task.id;
  };
  await seed("准备提案", "waiting_input");
  await seed("整理月报", "completed");
  await seed("核对文档", "needs_attention");
  await seed("提交申请", "awaiting_approval");
  const parent = await seed("准备会议", "running", "工作", true);
  await hub.store.db.run("UPDATE sa_tasks SET state='waiting_input' WHERE parent_id=?", [parent]);
  await seed("训练计划", "waiting_input", "生活");
  await seed("正在执行", "running");
  for (const [i, query] of ["待确认", "我有哪些待确认的任务？", "帮我看一下待确认任务", "哪些任务需要我确认？"].entries()) {
    const reply = await run(query, { source: i % 2 ? "weixin" : "feishu", infer: true });
    assert.match(reply, /^待确认/u);
    for (const name of ["等待补充", "待验收", "待核实", "待审批", "子任务待处理", "训练计划", "Polaris"])
      assert.ok(reply.includes(name), query + " missing " + name);
    assert.doesNotMatch(reply, /内部交付正文|私人备忘|仅用于验收|普通待办|正在执行|完成 1/);
    assert.equal(reply.match(/^\d+\./gm).length, 6);
  }
  assert.match(await run("待确认 生活", { authorized: [] }), /1\. 训练计划.*等待补充/su);
  assert.match(await run("进度 1"), /训练计划.*等待补充/su);
  for (const command of ["完成 1", "批准 1", "通过第一个", "验收通过 １", "审批并派发 1", "同意", "验收 1", "重试 1",
    "派发 1", "请帮我批准第 1 条", "验收 1、2", "取消任务 1", "审批通过 1", "同意第一个任务",
    "同意 #1", "通过第1条吧", "第一个验收通过", "把第 1 项任务取消", "全部通过", "帮我都批准",
    "确认 1 和 2", "验收1/2", "拒绝第1个，信息不足", "同意第 1 个，继续吧"])
    assert.match(await run(command, { infer: true }), /Polaris/u, command);
  assert.match(await run("待确认 「工作」"), /准备会议/u);
  assert.doesNotMatch(await run("待确认 工作"), /训练计划/u);
  assert.match(await run("待确认 未分类"), /没有待确认的任务/u);
  assert.match(await run("待确认 " + "长".repeat(33)), /32/);
  assert.equal(asks.length, 0);
  assert.equal(watched.length, 0);
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM sa_execution_attempts")).n, 0);
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM sa_tasks WHERE user_accepted_at IS NOT NULL")).n, 0);
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM task_plugin_items")).n, 1);
  await run("记一下 待确认材料");
  assert.equal(watched.length, 1);
  assert.equal(await run("解释待确认和已确认的区别"), "模拟答复");
  assert.equal(await run("确认 1 月的安排了吗？"), "模拟答复");
  assert.equal(await run("通过 1 个例子解释收支的区别"), "模拟答复");
  assert.equal(asks.length, 3);
});

test("review pages invalidate old numbers after a decision on another device", async (t) => {
  const { hub, run, create, asks } = await setup(t);
  const ids = [];
  for (let i = 1; i <= 10; i++) {
    const { task } = await hub.superAgentEngine.createTask("owner", {
      requestId: randomUUID(), prompt: "核对资料 " + i, autoStart: false,
    });
    ids.push(task.id);
    await hub.store.db.run("UPDATE sa_tasks SET state='waiting_input', updated_at=? WHERE id=?", [i, task.id]);
  }
  await create("个人待办");
  const first = await run("待确认");
  assert.match(first, /待确认（前 8 条）.*核对资料 10.*核对资料 3.*下一页/su);
  const second = await run("下一页");
  assert.match(second, /待确认（第 2 页）.*核对资料 2.*核对资料 1.*上一页/su);
  await hub.store.db.run("UPDATE sa_tasks SET state='running' WHERE id=?", [ids[9]]);
  const refreshed = await run("上一页");
  assert.match(refreshed, /已刷新第一页.*待确认.*核对资料 9/su);
  assert.doesNotMatch(refreshed, /个人待办|核对资料 10/u);
  assert.equal(asks.length, 0);
});

test("overdue messages filter by the sending day and instant before numbering, without reaching an agent", async (t) => {
  const { create, run, asks } = await setup(t);
  const sentAt = new Date(2028, 1, 29, 10, 0).getTime();
  await create("早前的账单", { deadline: "2028-02-28" });
  await create("定时的提案", { deadline: new Date(sentAt - 60000).toISOString() });
  await create("还未到期", { deadline: "2028-02-29" });
  await create("没有日期");
  for (const query of [
    "查看逾期任务",
    "我有哪些逾期的待办？",
    "帮我看一下逾期任务。",
    "哪些任务已经逾期了？",
    "我的逾期任务有哪些？",
  ]) {
    const list = await run(query, { sentAt, infer: true });
    assert.match(list, /^已逾期.*1\. 早前的账单.*2\. 定时的提案/su, query);
    assert.doesNotMatch(list, /还未到期|没有日期/);
    assert.match(list, /改期 1 明天/);
  }
  assert.match(await run("改期 2 明天", { sentAt }), /已改到/);
  assert.match(await run("完成 1", { sentAt }), /已完成/);
  assert.match(await run("逾期", { sentAt }), /没有逾期/);
  assert.match(await run("完成 1", { sentAt }), /编号已失效/);
  assert.equal(asks.length, 0);
});

test("mobile task capture uses the original sending day across midnight and deduplicates each channel", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2028, 2, 1, 0, 2).getTime() });
  const { run, read, asks, watched } = await setup(t);
  const sentAt = new Date(2028, 1, 29, 23, 58).getTime();
  const id = randomUUID();
  const options = { id, sentAt };
  const spoken = "帮我记一下，明天下午三点前交周报";
  assert.match(await run(spoken, options), /已记入待办/);
  await run(spoken, options);
  const external = { ...options, source: "weixin" };
  await run("任务：【工作】明天 15:00 准备会议", external);
  await run("任务：【工作】明天 15:00 准备会议", external);
  await run("记任务 [生活] 买水果", { ...options, source: "web" });
  const rows = (await read()).items;
  assert.equal(rows.length, 3);
  const due = new Date(2028, 2, 1, 15).toISOString();
  const feishu = rows.find((r) => r.source === "feishu");
  const weixin = rows.find((r) => r.source === "weixin");
  assert.equal(feishu.deadline, due);
  assert.equal(weixin.deadline, due);
  assert.equal(weixin.text, "明天 15:00 准备会议");
  assert.equal(weixin.category, "工作");
  assert.equal(rows.find((r) => r.source === "manual").category, "生活");
  assert.deepEqual(new Set(watched.map((m) => m.id)), new Set(rows.map((r) => r.id)));
  assert.match(await run("待办 未分类", { sentAt }), /交周报/);
  assert.match(await run("改期 1 明天", { sentAt: sentAt + 1000 }), /已改到/);
  assert.equal((await read({ item: feishu.id })).deadline, "2028-03-01");
  const today = await run("今天有什么要做的？");
  assert.match(today, /今天到期/);
  assert.match(today, /交周报/);
  assert.match(today, /准备会议/);
  assert.doesNotMatch(today, /买水果/);
  const work = await run("查分类 工作");
  assert.match(work, /准备会议/);
  assert.doesNotMatch(work, /交周报|买水果/);
  assert.match(await run("查看第一个"), /「工作」/);
  assert.match(await run("进度 1"), /15:00/);
  assert.deepEqual(asks, []);
});

test("a delayed list uses its sending day and an older action cannot target a newer list", async (t) => {
  const now = new Date(2028, 2, 1, 0, 2).getTime();
  const earlier = new Date(2028, 1, 29, 23, 59).getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  const { create, read, run, asks } = await setup(t);
  await create("二月结算", { deadline: "2028-02-29" });
  const march = await create("三月报告", { deadline: "2028-03-01" });
  const februaryList = await run("今天", { sentAt: earlier });
  assert.match(februaryList, /1\. 二月结算/);
  assert.doesNotMatch(februaryList, /三月报告/);
  const marchList = await run("今天", { sentAt: now });
  assert.match(marchList, /1\. 三月报告/);
  assert.doesNotMatch(marchList, /二月结算/);
  await run("完成 1", { sentAt: earlier + 1000 });
  assert.ok((await read()).items.every((row) => row.state === "queued"));
  // Some messaging channels only report timestamps with second precision.
  await run("今天", { sentAt: now });
  assert.match(await run("完成 1", { sentAt: now }), /三月报告/);
  assert.equal((await read()).items.find((row) => row.id === march).state, "done");
  assert.deepEqual(asks, []);
});

test("a late list cannot replace the newer numbers the sender used, even after an edit", async (t) => {
  const { create, run, read, asks } = await setup(t);
  const work = await create("提交周报", { category: "工作" });
  const home = await create("买水果", { category: "生活" });
  const now = Date.now();
  assert.match(await run("待办 工作", { sentAt: now - 4000 }), /1\. 提交周报/);
  // The user sent the following completion after seeing work, before the
  // older home query arrived at the host.
  const late = await run("待办 生活", { sentAt: now - 5000 });
  assert.match(await run("完成 1", { sentAt: now - 3000 }), /已完成「提交周报」/);
  assert.doesNotMatch(late, /买水果/);
  assert.equal((await read()).items.find((r) => r.id === work).state, "done");
  assert.equal((await read()).items.find((r) => r.id === home).state, "queued");

  assert.match(await run("待办 生活", { sentAt: now - 2000 }), /买水果/);
  assert.match(await run("分类 1 采购", { sentAt: now }), /移至采购/);
  assert.doesNotMatch(await run("已完成", { sentAt: now - 1000 }), /提交周报/);
  assert.match(await run("改期 1 明天", { sentAt: now }), /买水果/);
  assert.equal((await read({ item: work })).deadline, "");
  assert.deepEqual(asks, []);
});

test("late lists cannot revive numbers cleared by a reset or a concurrent desktop edit", async (t) => {
  const { create, run, act, read, asks } = await setup(t);
  const id = await create("核对计划");
  const now = Date.now();
  await run("待办", { sentAt: now - 6000 });
  await run("新对话", { sentAt: now - 4000 });
  await run("待办", { sentAt: now - 5000 });
  assert.match(await run("完成 1", { sentAt: now - 4000 }), /编号已失效/);

  assert.match(await run("待办", { sentAt: now - 4000 }), /核对计划/);
  await act({ op: "update", id, revision: "0", deadline: "", notes: "电脑修改" });
  assert.match(await run("分类 1 工作", { sentAt: now - 2000 }), /已有变化/);
  await run("待办", { sentAt: now - 3000 });
  assert.match(await run("完成 1", { sentAt: now - 1000 }), /编号已失效/);
  assert.equal((await read()).items[0].state, "queued");

  // Same-second messages are normal for channels with coarse timestamps.
  assert.match(await run("待办", { sentAt: now }), /核对计划/);
  assert.match(await run("完成 1", { sentAt: now }), /已完成「核对计划」/);
  assert.deepEqual(asks, []);
});

test("spoken reminders and numbered actions tolerate natural prefixes and speech punctuation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2028, 1, 29, 8).getTime() });
  const { run, read, asks } = await setup(t);
  const say = (text) => run(text, { source: "weixin", infer: true });
  assert.match(await say("提醒我今天下午三点开会"), /到期不会自动推送/);
  await say("提醒我明天去买菜");
  await say("帮我记个任务，整理书架");
  await say("记一个待办，寄包裹");
  const original = (await read()).items;
  assert.equal(original.length, 4);
  const meeting = original.find((row) => row.text === "今天下午三点开会");
  assert.equal(meeting.deadline, new Date(2028, 1, 29, 15).toISOString());
  assert.equal(original.find((r) => r.text === "明天去买菜").deadline, "2028-03-01");
  assert.match(await say("帮我看看今天的待办"), /开会/);
  assert.match(await say("分类，第一个，工作。"), /移至工作/);
  assert.match(await say("我今天有哪些待办？"), /开会/);
  assert.match(await say("改期，第一个，到明天下午三点。"), /已改到/);
  assert.match(await say("查分类 工作"), /开会/);
  assert.match(await say("帮我完成第一个"), /已完成/);
  const final = (await read()).items;
  assert.equal(final.length, original.length);
  const saved = final.find((r) => r.id === meeting.id);
  assert.equal(saved.deadline, new Date(2028, 2, 1, 15).toISOString());
  assert.equal(saved.category, "工作");
  assert.equal(saved.state, "done");
  assert.deepEqual(asks, []);
});

test("spoken questions read status without changing tasks, explicit commands keep the same number", async (t) => {
  const { create, run, read, asks } = await setup(t);
  const id = await create("核对周报", { category: "未分类" });
  assert.match(await run("待办 未分类"), /没有符合/);
  assert.match(await run("待办 「未分类」"), /核对周报/);
  for (const text of ["完成 1？", "改期第一条到明天吗", "分类 1 工作?", "帮我把第一条标记为完成？"])
    assert.match(await run(text), /核对周报.*\n待办/);
  const original = await read({ item: id });
  assert.equal(original.category, "未分类");
  assert.ok(!original.deadline);
  assert.equal(original.revision, 1);
  assert.match(await run("帮我把第九条标记为完成"), /编号/);
  assert.match(await run("帮我把第一条移到工作"), /移至工作/);
  assert.match(await run("分类 1 到货提醒"), /移至到货提醒/);
  assert.match(await run("请帮我把第一条改到后天上午十点。"), /已改到/);
  assert.match(await run("把第一条分类为「未分类」"), /移至「未分类」/);
  assert.match(await run("把第一条标记为完成"), /已完成/);
  assert.deepEqual(asks, []);
});

test("full-width mobile numbers stay on the task path without normalizing category names", async (t) => {
  const { create, run, read, asks } = await setup(t);
  const id = await create("核对表格");
  await run("待办");
  for (const text of ["完成第９条", "分类 1２ 工作", "改期 ０ 明天", "分类 １、２ 工作"]) {
    assert.match(await run(text), /编号/, text);
  }
  assert.match(await run("完成 １？"), /核对表格/);
  assert.equal((await read({ item: id })).revision, 0);
  assert.match(await run("分类，第１条，项目０２"), /已移至项目０２/);
  assert.equal((await read({ item: id })).category, "项目０２");
  assert.match(await run("把第１条改到明天"), /已改到/);
  assert.match(await run("把第１条标记为完成"), /已完成/);
  assert.deepEqual(asks, []);
});

test("rescheduling accepts one complete date and never picks a date from alternatives or a retraction", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2031, 4, 1, 10).getTime() });
  const { create, run, read, asks } = await setup(t);
  const id = await create("准备材料", { deadline: "2031-05-05", category: "工作" });
  await run("待办");
  const original = await read({ item: id });
  for (const text of [
    "改期 1 明天还是后天",
    "改期 1 明天，算了，改到后天",
    "改期 1 明天 10:00，后天 11:00",
    "改期 1 明天上午十点或下午三点",
    "改期 1 明天先不用改了",
    "改期 1 明天 25:00",
    "改期 1 2031-02-29",
  ]) {
    assert.match(await run(text), /日期/, text);
    assert.deepEqual(await read({ item: id }), original);
  }
  for (const [text, deadline] of [
    ["改期 1 明天下午三点", new Date(2031, 4, 2, 15).toISOString()],
    ["改期 1 明天 3:30 PM", new Date(2031, 4, 2, 15, 30).toISOString()],
    ["改期 1，6 月 3 日下午两点前", new Date(2031, 5, 3, 14).toISOString()],
    ["改期 1 2031-05-09", "2031-05-09"],
    ["改期 1 清除", ""],
  ]) {
    assert.match(await run(text), /已改到|已清除/);
    assert.equal((await read({ item: id })).deadline, deadline);
  }
  assert.deepEqual(asks, []);
});

test("multiple task numbers never turn into a category or a partial write", async (t) => {
  const { create, run, read, asks } = await setup(t);
  const id = await create("核对预算", { deadline: "2031-05-01" });
  await create("起草计划");
  await run("待办");
  const original = (await read()).items;
  for (const text of [
    "分类1、2 工作",
    "分类 1 和 2 工作",
    "分类 1, 2 工作",
    "分类 1 到 2 工作",
    "分类第一条到第二条工作",
    "分类 1、２ 工作",
    "改期第一条和第二条明天",
    "完成 1、2",
  ]) {
    assert.match(await run(text), /逐条|一次.*一条/, text);
    assert.deepEqual((await read()).items, original);
  }
  for (const category of ["2026 预算", "项目 2", "2 期", "一季度", "到货提醒"]) {
    await run("分类 1 " + category);
    assert.equal((await read({ item: id })).category, category);
  }
  assert.match(await run("分类，第一个，2026 预算。"), /移至2026 预算/);
  assert.deepEqual(asks, []);
});

test("numbered actions follow the displayed task ID, preserve private details, and reject stale revisions", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2031, 4, 1, 23, 50).getTime() });
  const { create, act, run, read, asks } = await setup(t);
  const notes = "个人备注只留在主机",
    criteria = "内部验收要求";
  const first = await create("校对报告", { deadline: "2031-05-02", notes, criteria });
  const second = await create("核查资料", { deadline: "2031-05-03" });
  const initial = await run("我的待办清单。");
  assert.match(initial, /1\. 校对报告/);
  assert.match(initial, /2\. 核查资料/);
  assert.doesNotMatch(initial, /个人备注|内部验收/);
  const urgent = await create("临时插队", { deadline: "2031-05-01" });
  assert.match(await run("查看第一条"), /校对报告/);
  assert.match(await run("分类第一项为工作"), /移至工作/);
  const detail = () => read({ item: first });
  assert.equal((await detail()).category, "工作");
  assert.equal((await read({ item: urgent })).category, undefined);
  assert.match(await run("完成第二个。"), /核查资料/);
  assert.equal((await read()).items.find((r) => r.id === second).state, "done");
  assert.match(await run("已完成"), /核查资料/);
  await run("查看分类 工作");
  assert.match(await run("改期 1 明天 15:00"), /已改到/);
  const edited = await detail();
  assert.equal(edited.deadline, new Date(2031, 4, 2, 15).toISOString());
  assert.equal(edited.notes, notes);
  assert.equal(edited.criteria, criteria);
  assert.equal(edited.category, "工作");
  await run("分类待办 工作");
  assert.match(await run("改期 1 清除"), /清除截止时间/);
  assert.equal((await detail()).deadline, "");
  await run("待办 工作");
  await act({
    op: "update",
    id: first,
    deadline: "",
    revision: String((await detail()).revision),
    text: "电脑修改后的报告",
  });
  assert.match(await run("完成 1"), /已有变化/);
  assert.match(await run("完成 1"), /编号已失效/);
  await run("待办 工作");
  assert.match(await run("分类 1 未分类"), /未分类/);
  assert.equal((await detail()).category, undefined);
  assert.equal((await detail()).notes, notes);
  assert.equal((await read()).items.find((r) => r.id === first).state, "queued");
  assert.deepEqual(asks, []);
});

test("numbers are capped, expire in ten minutes and do not fall through to an agent", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { run, create, act, read, asks } = await setup(t);
  assert.match(await run("完成 1"), /编号已失效/);
  for (let i = 1; i <= 9; i++) await create("资料 " + i);
  const list = await run("/list");
  assert.match(list, /前 8 条/);
  assert.equal(list.match(/^\d+\. /gm).length, 8);
  const [first] = (await read()).items;
  assert.match(list, /下一页/);
  const second = await run("下一页");
  assert.match(second, /第 2 页/);
  assert.match(second, /资料 1\b/);
  assert.match(await run("查看 1"), /资料 1\b/);
  assert.match(await run("下一页"), /最后一页/);
  assert.equal(await run("上一页"), list);
  assert.match(await run("上一页"), /第一页/);
  for (const command of ["分类 11 工作", "查看 10", "改期 0 明天", "完成第九个", "进度 9"])
    assert.match(await run(command), /编号/);
  assert.equal((await read({ item: first.id })).revision, 0);
  await act({ op: "dismiss", id: first.id, revision: "0" });
  assert.match(await run("完成 1"), /已移除/);
  await run("待办");
  assert.match(await run("新对话"), /已开启/);
  assert.match(await run("完成 1"), /编号已失效/);
  await run("待办");
  t.mock.timers.tick(601_000);
  assert.match(await run("分类 1 计划"), /编号已失效/);
  assert.deepEqual(asks, []);
});

test("paging refreshes a changed list instead of skipping an item after a completion or an insertion", async (t) => {
  const { create, run } = await setup(t);
  for (let day = 1; day <= 18; day++)
    await create("文件 " + day, { category: "工作", deadline: "2032-06-" + String(day).padStart(2, "0") });
  await create("另一分类", { category: "生活" });
  assert.match(await run("待办 工作"), /1\. 文件 1\b/);
  assert.match(await run("完成 1"), /已完成/);
  const refreshed = await run("下一页");
  assert.match(refreshed, /刷新第一页/);
  assert.match(refreshed, /8\. 文件 9\b/);
  assert.doesNotMatch(refreshed, /另一分类/);
  assert.match(await run("下一页"), /1\. 文件 10\b/);
  assert.match(await run("下一页"), /1\. 文件 18\b/);
  assert.match(await run("上一页"), /1\. 文件 10\b/);
  await create("插队", { category: "工作", deadline: "2032-05-01" });
  assert.match(await run("上一页"), /刷新第一页[^]*1\. 插队/);
  assert.match(await run("完成 1"), /插队/);
});

test("progress omits notes, results and credentials, and delegated work cannot be checked off by number", async (t) => {
  const { hub, run, act, read, asks } = await setup(t);
  const engine = hub.superAgentEngine;
  const { task } = await engine.createTask("owner", {
    requestId: randomUUID(),
    prompt: "整理目录",
    autoStart: false,
  });
  await act({
    op: "update",
    id: task.id,
    deadline: "",
    notes: "主机内部备注",
    revision: "0",
    category: "报告",
  });
  await run("待办 报告");
  assert.match(await run("完成 1"), /个人待办/);
  assert.equal((await engine.getTask("owner", task.id)).prompt, "整理目录");
  const secret = "fixture-value";
  const id = randomUUID();
  await hub.store.db.serial(() =>
    hub.store.db.run(
      `INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,state,received_at,started_at,result)
      VALUES(?,'owner','weixin','qa','legacy',?,'active',?,?,'内部执行详情')`,
      [id, "校验 token=" + secret, Date.now(), Date.now()],
    ),
  );
  const progress = await run("进度");
  assert.match(progress, /校验/);
  assert.match(progress, /进行中/);
  for (const output of [progress, await run("进度 1"), await run("查看 1")])
    assert.doesNotMatch(output, /fixture-value|主机内部备注|内部执行详情/);
  assert.equal((await read()).items.find((r) => r.id === id).state, "active");
  assert.deepEqual(asks, []);
});

test("voice help and calls stay on the paired origin, with tasks-only mode and device revocation enforced", async (t) => {
  const { run, hub, session, asks, read } = await setup(t);
  const restricted = { authorized: [] };
  assert.match(await run("帮助", restricted), /明天下午三点前交周报/);
  assert.doesNotMatch(await run("怎么用？", restricted), /助手/);
  const response = await run("通话", { talkUrl: "https://phone.example.invalid/path?local=private#old" });
  assert.match(response, /^https:\/\/phone\.example\.invalid\/#polaris-talk\n/);
  assert.doesNotMatch(response, /private|old/);
  const voice = await run("语音通话。", restricted);
  assert.match(voice, /已配对手机/);
  assert.doesNotMatch(voice, /https?:/);
  for (const command of ["@助手 请分析", "中枢，讨论周报", "有哪些助手", "普通问候"])
    assert.match(await run(command, restricted), /只管理任务/);
  const validate = () => hub.auth.validateSessionInTransaction({ ...session, expiresAt: 0 });
  await assert.rejects(run("记任务 不允许录入", { validate }), /session_expired/);
  await assert.rejects(run("记任务 不允许录入", { validate, source: "web" }), /session_expired/);
  assert.equal((await read()).items.length, 0);
  await hub.store.db.serial(() =>
    hub.store.db.run("UPDATE devices SET revoked=1 WHERE id=?", [session.deviceId]),
  );
  await assert.rejects(run("添加待办 不允许录入"), /device_revoked/);
  const count = await hub.store.db.serial(() =>
    hub.store.db.get("SELECT COUNT(*) AS n FROM task_plugin_items"),
  );
  assert.equal(count.n, 0);
  assert.deepEqual(asks, []);
});

test("authorized explicit agents, fixed default and hub routing share no task details and reset on request", async (t) => {
  const { hub, create, run, asks } = await setup(t);
  await create("仅限本地的任务", { notes: "个人备注", category: "内部分类" });
  await hub.store.db.serial(() =>
    hub.store.db.run(`INSERT INTO bots(id,name,secret_hash,online,role) VALUES
    ('fixed','首选','unused',1,''),('writer','写作助手','unused',1,''),('other','隐藏助手','unused',1,''),
    ('staff','内部协作','unused',1,'worker'),('offline','资料助手','unused',0,''),
    ('twin1','重名','unused',1,''),('twin2','重名','unused',1,'')`),
  );
  const options = { authorized: ["fixed", "writer", "staff", "offline", "twin1", "twin2"], target: "fixed" };
  const agents = await run("有哪些助手？", options);
  assert.match(agents, /写作助手/);
  assert.match(agents, /资料助手（离线）/);
  assert.doesNotMatch(agents, /隐藏助手|内部协作/);
  assert.match(await run("@重名 打招呼", options), /唯一/);
  assert.match(await run("找 隐藏助手 讨论工作", options), /唯一/);
  await run("你好", options);
  await run("@写作助手，请检查语法", { ...options, infer: true });
  await run("找 writer 讨论周报", options);
  await run("中枢，讨论计划", options);
  await run("重新开始", options);
  await run("继续", options);
  assert.deepEqual(
    asks.map(({ target, text }) => [target, text]),
    [
      ["fixed", "你好"],
      ["writer", "请检查语法"],
      ["writer", "讨论周报"],
      [undefined, "讨论计划"],
      ["fixed", "继续"],
    ],
  );
  assert.equal(asks[0].session, asks[3].session);
  assert.notEqual(asks[0].session, asks[4].session);
  assert.doesNotMatch(JSON.stringify(asks), /本地的任务|个人备注|内部分类/);
});
