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
  return { hub, session, act, create, read, run, asks, watched };
}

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

test("numbered actions follow the displayed task ID, preserve private details, and reject stale revisions", async (t) => {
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
  const sentAt = new Date(2031, 4, 1, 23, 50).getTime();
  assert.match(await run("改期 1 明天 15:00", { sentAt }), /已改到/);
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
