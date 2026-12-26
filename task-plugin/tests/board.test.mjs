import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubStore } from "../../src/hub/store.ts";
import { SuperAgentEngine } from "../../src/hub/superagent/engine.ts";
import { TaskBoard } from "../../src/hub/task-panel/board.ts";
async function env(t, beforeBoardInit) {
  const dir = await mkdtemp(join(tmpdir(), "tb-board-"));
  const store = await HubStore.open(dir);
  t.after(async () => {
    await store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await store.db.serial(() =>
    store.db.run(
      "INSERT INTO bots(id,name,secret_hash,online) VALUES('agent_test','自动调度','unused',1),('offline_bot','离线','unused',0)",
    ),
  );
  const engine = new SuperAgentEngine(store, { hostId: "lab" });
  await engine.init();
  await beforeBoardInit?.(store.db, engine);
  const board = new TaskBoard(store, engine);
  await board.init();
  const read = () => board.read("owner");
  const act = (input) => board.act("owner", input, async () => {});
  return { board, engine, store, read, act, dir };
}
test("a phone number reads only the selected task without paging or loading the agent directory", async t => {
  const { board, store, act, engine } = await env(t);
  const id = await act({ op: "create", requestId: crypto.randomUUID(), text: "指定待办", notes: "私人备注" });
  const { task } = await engine.createTask("owner", {
    requestId: "review-phone", prompt: "删除临时文件", targetBotId: "agent_test", autoStart: false,
  });
  for (let n = 0; n < 10; n++) await act({
    op: "create", requestId: crypto.randomUUID(), text: "置顶 " + n, deadline: "2030-01-02",
  });
  const directory = t.mock.method(store, "bots");
  const phone = focus => board.read("owner", { mobile: true, focus, timeZone: "Asia/Shanghai" });
  assert.equal((await phone()).items.length, 8);
  const personal = await phone(id);
  assert.deepEqual(personal.items.map(row => row.id), [id]);
  assert.equal(personal.items[0].notes, undefined);
  assert.equal(personal.more, false);
  assert.deepEqual(personal.bots, []);
  const review = await phone(task.id);
  assert.deepEqual(review.items.map(row => row.id), [task.id]);
  assert.equal(review.items[0].state, "review");
  assert.equal(review.items[0].task_state, "awaiting_approval");
  assert.deepEqual((await phone("absent")).items, []);
  await act({ op: "dismiss", id, revision: "1" });
  assert.deepEqual((await phone(id)).items, []);
  assert.equal(directory.mock.callCount(), 0);
  const desktop = await board.read("owner", { focus: task.id });
  assert.ok(desktop.items.length > 8);
  assert.ok(desktop.bots.some(bot => bot.id === "agent_test"));
});

test("calendar deadlines use their own UTC offsets on both sides of a clock change before paging", async (t) => {
  const { board, store, act } = await env(t);
  const create = (text, deadline) =>
    act({ op: "create", requestId: crypto.randomUUID(), text, deadline });
  const spring = await create("换夏令时前一天", "2027-03-13");
  const springLate = await create("换夏令时前一天深夜", "2027-03-14T07:30:00.000Z");
  const fall = await create("换冬令时前一天", "2027-11-06");
  const fallEarly = await create("换冬令时当天凌晨", "2027-11-07T07:30:00.000Z");
  // Place the first timed task at the 300-row boundary.
  await store.db.transaction(async () => {
    await store.db.run(`WITH RECURSIVE days(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM days WHERE i<299)
      INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
      SELECT 'old_'||i,'owner','manual','qa',i,'旧记录',i FROM days`);
    await store.db.run(`INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision)
      SELECT owner_id,id,'','2027-02-28',1 FROM task_plugin_items WHERE scope='qa'`);
  });
  const page = (day, start, page) => board.read("owner", {
    day, start, page, timeZone: "America/Los_Angeles", asOf: start, filter: "overdue",
  });
  const march = (p) => page("2027-03-15", "2027-03-15T07:00:00.000Z", p);
  assert.equal((await march(0)).items.at(-1).id, springLate);
  assert.deepEqual((await march(1)).items.map((item) => item.id), [spring]);
  const november = await page("2027-11-08", "2027-11-08T08:00:00.000Z", 1);
  assert.deepEqual(november.items.map((item) => item.id), [spring, fall, fallEarly]);
});
test("the repeated final hour still sorts before an all-day deadline", async (t) => {
  const { board, act } = await env(t);
  const create = (text, deadline) => act({ op: "create", requestId: crypto.randomUUID(), text, deadline });
  const allDay = await create("全天", "2024-04-06");
  const laterHour = await create("第二次 23:30", "2024-04-07T03:30:00.000Z");
  const page = await board.read("owner", {
    day: "2024-04-07", start: "2024-04-07T04:00:00.000Z", asOf: "2024-04-07T05:00:00.000Z",
    timeZone: "America/Santiago", filter: "overdue",
  });
  assert.deepEqual(page.items.map((item) => item.id), [laterHour, allDay]);
});
test("inbox replay, owner, atomic cursor, rollback and double dispatch", async (t) => {
  const { board, store, read, act } = await env(t);
  const batch = [{ id: "1", text: "检查构建" }];
  await board.importPage("weixin", "account", batch, "pos");
  await board.importPage("weixin", "account", batch, "pos2");
  assert.equal(await board.cursor("weixin", "account"), "pos2");
  assert.equal((await read()).items.length, 1);
  await assert.rejects(board.read("guest"));
  const id = (await read()).items[0].id;
  await assert.rejects(act({ op: "dispatch", id, botId: "offline_bot" }));
  const dispatch = { op: "dispatch", id, botId: "agent_test" };
  await assert.rejects(
    board.act("owner", dispatch, async () => {
      throw Error("expired");
    }),
  );
  assert.equal((await read()).items[0].state, "queued");
  const states = await Promise.allSettled([act(dispatch), act(dispatch)]);
  assert.equal(states.filter((x) => x.status === "fulfilled").length, 1, JSON.stringify(states));
  const messages = await store.pendingForBot("agent_test");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].blocks[0].text, "检查构建");
  assert.equal((await read()).items[0].state, "active");
});
// Construct a pre-unification delivery to exercise recovery of existing user history.
// Only this fixture creates a standalone message. New work goes through the engine.
async function legacyDelivery(store, id) {
  await store.db.transaction(async () => {
    const c = await store.createConversationInTransaction(
      "owner",
      ["agent_test"],
      "旧任务",
      crypto.randomUUID(),
      { type: "direct" },
    );
    const { message } = await store.sendMessageInTransaction("owner", {
      conversationId: c.id,
      clientMsgId: crypto.randomUUID(),
      text: "测试任务",
      attachments: [],
    });
    await store.db.run(
      "UPDATE task_plugin_items SET state='active',bot_id='agent_test',bot_name='自动调度',conversation_id=?,message_id=?,started_at=? WHERE id=?",
      [c.id, message.id, Date.now(), id],
    );
  });
}

for (const [answer, outcome, state] of [
  ["【审阅 · mini】\n检查通过", "completed", "done"],
  ["【审阅 · mini】已提交，尚未拿到最终答复", "completed", "review"],
  ["【开发 · mini】\n第一步成功\n审阅 · MacBook 已提交，但回执未取回。", "completed", "review"],
  ["只接受 TaroBird 单聊，不接收其他 Bot 的转派。", "completed", "failed"],
  ["出错", "failed", "failed"],
  ["【审阅 · mini】未完成（异常）", "completed", "failed"],
]) {
  test("real Hub receipt " + answer + " → " + state, async (t) => {
    const { store, act, read, board, engine } = await env(t);
    const input = { op: "create", requestId: crypto.randomUUID(), text: "测试任务" };
    await act(input);
    await act(input);
    const { items } = await read();
    assert.equal(items.length, 1);
    await legacyDelivery(store, items[0].id);
    const [m] = await store.pendingForBot("agent_test");
    const fields = { conversationId: m.conversationId, replyTo: m.id };
    await store.publishBotMessage("agent_test", {
      conversationId: m.conversationId,
      status: "complete",
      blocks: [{ type: "text", text: "无关消息" }],
    });
    const partial = await store.publishBotMessage("agent_test", {
      ...fields,
      status: "streaming",
      blocks: [{ type: "text", text: "中途" }],
    });
    await board.reconcile();
    assert.equal((await read()).items[0].state, "active");
    await store.publishBotMessage("agent_test", {
      ...fields,
      id: partial.id,
      status: "complete",
      blocks: [{ type: "text", text: answer }],
    });
    await board.reconcile();
    assert.equal((await read()).items[0].state, "active");
    await store.acknowledgeDelivery("agent_test", m.id, { outcome });
    const reopened = new TaskBoard(store, engine);
    await reopened.init();
    await reopened.reconcile();
    const r = (await read()).items[0];
    assert.equal(r.result, answer);
    assert.equal(r.state, state);
    assert.ok(r.finished_at);
    assert.equal(r.bot_name, "自动调度");
  });
}
test("delayed submission over 24 hours still receives its matching final result", async (t) => {
  const { store, act, read, board, engine } = await env(t);
  await act({ op: "create", requestId: crypto.randomUUID(), text: "检查较长的任务" });
  await legacyDelivery(store, (await read()).items[0].id);
  const [m] = await store.pendingForBot("agent_test");
  await store.db.serial(() => store.db.run("UPDATE task_plugin_items SET started_at=1"));
  await board.reconcile();
  assert.equal((await read()).items[0].state, "review");
  await store.publishBotMessage("agent_test", {
    conversationId: m.conversationId,
    replyTo: m.id,
    status: "complete",
    blocks: [{ type: "text", text: "延迟回执" }],
  });
  await store.acknowledgeDelivery("agent_test", m.id, { outcome: "completed" });
  await board.reconcile();
  const row = (await read()).items[0];
  assert.equal(row.state, "done");
  assert.equal(row.result, "延迟回执");
});

test("one inbox identity, one approval, one execution and a searchable receipt across both entry points", async (t) => {
  const { board, engine, store, act, read } = await env(t);
  const incoming = { id: "sample", text: "删除临时文件" };
  await board.importPage("feishu", "lab", [incoming], "one");
  const [{ id }] = (await read()).items;
  await act({ op: "dispatch", id, botId: "agent_test" });
  await board.importPage("feishu", "lab", [incoming], "two");
  const list = (opts = {}) => board.read("owner", opts).then((r) => r.items);
  const [row] = await list();
  assert.equal((await list()).length, 1);
  assert.equal(row.id, id);
  assert.equal(row.source, "feishu");
  assert.equal(row.state, "review");
  assert.equal(row.bot_id, "agent_test");
  assert.equal(Object.hasOwn((await list({ mobile: true }))[0], "bot_id"), false);
  assert.equal(row.task_state, "awaiting_approval");
  assert.deepEqual((await list({ filter: "review" })).map((r) => r.id), [id]);
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  await assert.rejects(act({ op: "dispatch", id, botId: "agent_test" }), /task_not_queued/);
  await engine.approveTask("owner", id, { expectedVersion: row.version });
  assert.deepEqual(await list({ filter: "review" }), []);
  const pending = await store.pendingForBot("agent_test");
  assert.equal(pending.length, 1);
  const [m] = pending;
  await store.publishBotMessage("agent_test", {
    conversationId: m.conversationId,
    replyTo: m.id,
    status: "complete",
    blocks: [{ type: "text", text: "这是模拟回执 ABC" }],
  });
  await store.acknowledgeDelivery("agent_test", m.id, { outcome: "completed" });
  await engine.reconcile("owner");
  const completed = await list({ search: "abc 临时文件" });
  assert.equal(completed.length, 1);
  assert.equal(completed[0].state, "review");
  assert.equal(completed[0].needs_acceptance, 1);
  assert.deepEqual((await list({ filter: "review", source: "feishu", search: "abc" })).map((r) => r.id), [id]);
  await assert.rejects(engine.decideDelivery("owner", id, "accept", row.version), /version_conflict/);
  const accepted = await engine.decideDelivery("owner", id, "accept", completed[0].version);
  assert.ok(accepted.userAcceptedAt);
  assert.deepEqual(await list({ filter: "review" }), []);
  assert.equal((await list())[0].state, "done");
  await assert.rejects(engine.decideDelivery("owner", id, "accept", accepted.version), /not_awaiting/);
  await assert.rejects(engine.retryTask("owner", id), /use_delivery_decision/);
  assert.equal(completed[0].result, undefined);
  assert.equal((await engine.taskDetail("owner", id)).task.result, "这是模拟回执 ABC");
  assert.equal((await read()).items[0].result, "这是模拟回执 ABC");
  assert.equal((await list({ search: "%" })).length, 0);
});

test("review is a filtered view of the same roots, including blocked children, even beyond page one", async (t) => {
  const { board, engine, store, act } = await env(t);
  const filter = (extra = {}) => board.read("owner", { filter: "review", ...extra });
  const create = async (title, state, decompose = false) => {
    const { task } = await engine.createTask("owner", {
      prompt: title, targetBotId: "agent_test", requestId: crypto.randomUUID(), autoStart: false, decompose,
    });
    await store.db.run("UPDATE sa_tasks SET state=? WHERE id=?", [state, task.id]);
    return task.id;
  };
  const parent = await create("整理季度报告", "running", true);
  const children = (await engine.taskDetail("owner", parent)).children;
  assert.equal(children.length, 2);
  const input = await create("等待补充资料", "waiting_input");
  const uncertain = await create("核对上一次结果", "needs_attention");
  for (const [i, { id }] of children.entries())
    await store.db.run("UPDATE sa_tasks SET state=? WHERE id=?", [i ? "waiting_input" : "awaiting_approval", id]);
  await act({ op: "update", id: parent, revision: "0", category: "工作", deadline: "", notes: "个人记录".repeat(36) + "重点" });
  for (const state of ["pending", "running", "reviewing", "failed", "paused", "cancelled"])
    await create("其他任务 " + state, state);
  await store.db.run(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<300)
    INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
    SELECT 'everyday_'||i,'owner','manual','sample',i,'个人待办',i FROM seq`);
  await store.db.run(`INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision)
    SELECT owner_id,id,'','2028-05-01',1 FROM task_plugin_items WHERE scope='sample'`);
  const first = await board.read("owner", {});
  assert.equal(first.reviewFilter, true);
  assert.equal(first.counts.review, 3);
  assert.equal(first.items.some((row) => row.state === "review"), false);
  const view = await filter();
  assert.deepEqual(view.counts, first.counts);
  assert.deepEqual(view.items.map((r) => r.id).sort(), [parent, input, uncertain].sort());
  assert.equal(view.items.find((r) => r.id === parent).child_attention, 1);
  assert.equal((await filter({ source: "manual" })).items.length, 0);
  const match = await filter({ source: "superagent", search: "重点", category: "工作" });
  assert.deepEqual(match.items.map((row) => row.id), [parent]);
  assert.equal(match.counts.review, 1);
  assert.deepEqual((await filter({ category: "工作", page: 1 })).items, []);
  assert.equal((await filter({ category: "" })).counts.review, 2);
  await store.db.run("UPDATE sa_tasks SET state='running' WHERE parent_id=?", [parent]);
  assert.equal((await filter({ category: "工作" })).counts.review, 0);
  assert.equal((await filter()).items.length, 2);
  assert.deepEqual(await store.pendingForBot("agent_test"), []);
});

test("handoff to the center claims the exact original once and leaves children inside the parent", async (t) => {
  const { board, engine, store, act, read } = await env(t);
  await act({ op: "create", requestId: crypto.randomUUID(), text: "检查文档" });
  const [{ id, text }] = (await read()).items;
  const input = {
    inboxId: id,
    requestId: "from_center",
    prompt: text,
    decompose: true,
    autoStart: false,
    targetBotId: "agent_test",
  };
  await assert.rejects(engine.createTask("owner", { ...input, prompt: "意外编辑" }), /task_not_queued/);
  await assert.rejects(
    engine.createTask("owner", { ...input, acceptanceCriteria: "另一份要求" }),
    /task_not_queued/,
  );
  await assert.rejects(
    engine.createTask("owner", input, async () => {
      throw Error("expired");
    }),
    /expired/,
  );
  assert.equal((await read()).items[0].state, "queued");
  const first = await engine.createTask("owner", input);
  assert.equal(first.task.id, id);
  assert.equal((await engine.createTask("owner", input)).created, false);
  await assert.rejects(act({ op: "dismiss", id }), /task_not_queued/);
  await assert.rejects(engine.createTask("owner", { ...input, requestId: "second" }), /task_not_queued/);
  assert.equal((await engine.taskDetail("owner", id)).children.length, 2);
  assert.equal((await board.read("owner", {})).items.length, 1);
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  await engine.createTask("owner", { requestId: "same_text", prompt: text, autoStart: false });
  const tasks = (await board.read("owner", {})).items;
  assert.deepEqual(tasks.map((t) => t.source).sort(), ["manual", "superagent"]);
  assert.equal((await read()).items.length, 1);
});

test("personal todos keep dates and full private notes across checks, edits, a replay and an agent assignment", async (t) => {
  const { board, store, act, engine } = await env(t);
  const read = async () => (await board.read("owner", {})).items;
  const create = {
    op: "create",
    text: "整理访谈记录",
    deadline: "2028-02-29",
    notes: "保留归档链接".repeat(50),
    requestId: crypto.randomUUID(),
  };
  await assert.rejects(act({ ...create, deadline: "2029-02-29" }), /invalid_task/);
  const id = await act(create);
  assert.equal(await act(create), id);
  assert.equal((await read()).length, 1);
  const [first] = await read();
  assert.equal(first.revision, 1);
  assert.equal(first.more_notes, 1);
  assert.equal(first.notes.length, 120);
  assert.equal((await board.details("owner", id)).notes, create.notes);
  await assert.rejects(board.details("guest", id));
  await act({ op: "check", id, done: "yes", revision: "1" });
  assert.equal((await read())[0].state, "done");
  await assert.rejects(act({ op: "dispatch", id, botId: "agent_test" }), /not_queued/);
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  await act({ op: "check", id, done: "no", revision: "2" });
  const update = {
    op: "update",
    id,
    notes: "个人会议地址",
    deadline: "2028-03-01T09:00:00.000Z",
    text: "整理用户访谈记录",
    revision: "3",
  };
  const changes = await Promise.allSettled([act(update), act(update)]);
  assert.equal(changes.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await board.read("owner", { search: "访谈 会议地址" })).items.length, 1);
  await assert.rejects(act({ op: "check", id, done: "yes", revision: "1" }), /conflict/);
  await assert.rejects(act({ op: "dismiss", id, revision: "1" }), /conflict/);
  await assert.rejects(act({ op: "dispatch", id, botId: "agent_test", revision: "1" }), /conflict/);
  assert.equal(await act(create), id);
  await board.init();
  assert.deepEqual(await board.details("owner", id), {
    notes: update.notes,
    deadline: update.deadline,
    revision: 4,
    text: update.text,
    criteria: "",
  });
  await act({ op: "dispatch", id, botId: "agent_test", revision: "4" });
  assert.equal((await store.pendingForBot("agent_test"))[0].blocks[0].text, update.text);
  await assert.rejects(act({ op: "check", id, done: "yes" }), /not_editable/);
  await assert.rejects(act({ ...update, revision: "4" }), /not_editable/);
  await act({ op: "update", id, notes: "另一条笔记", deadline: "", revision: "4" });
  assert.equal((await engine.taskDetail("owner", id)).task.prompt, update.text);
  assert.equal((await read())[0].notes, "另一条笔记");
  assert.equal((await read())[0].deadline, "");
});

test("checking the last private item after assignment leaves execution and review untouched", async (t) => {
  const { board, store, act, engine } = await env(t);
  const text = "整理访谈";
  const id = await act({ op: "create", requestId: crypto.randomUUID(), text,
    notes: "私人备忘\n- [ ] 保留本地副本\n- [x] 核对样本", category: "项目资料" });
  await act({ op: "dispatch", id, botId: "agent_test", revision: "1" });
  const before = (await engine.taskDetail("owner", id)).task;
  const expected = { id, revision: 1, item: 1, done: true };
  await assert.rejects(board.markChecklist("owner", expected, async () => { throw Error("session revoked"); }));
  const mark = () => board.markChecklist("owner", expected, async () => {});
  const race = await Promise.allSettled([mark(), mark()]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(race.find((r) => r.status === "rejected").reason.message, /conflict/);
  const [row] = (await board.read("owner", {})).items;
  assert.deepEqual(row.checklist, { checked: 2, total: 2 });
  assert.equal(row.id, id);
  assert.equal(row.revision, 2);
  assert.equal(row.state, "active");
  assert.deepEqual((await engine.taskDetail("owner", id)).task, before);
  const pending = await store.pendingForBot("agent_test");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].blocks[0].text, text);
  assert.doesNotMatch(JSON.stringify(pending), /私人备忘|本地副本|项目资料|核对样本/);
});

test("rescheduling changes only the deadline and requires the current owner revision", async (t) => {
  const { board, store, act } = await env(t);
  const text = "整理访谈";
  const criteria = "附一份逐项对照表";
  const notes = "未发送的个人备注".repeat(500);
  const id = await act({ op: "create", requestId: crypto.randomUUID(), text, criteria, notes });
  const list = await board.read("owner", {});
  assert.equal(list.dateOnly, true);
  assert.equal(list.items[0].more_notes, 1);
  const update = { op: "update", id, revision: "1", deadline: "2028-04-01T09:00:00.000Z" };
  await assert.rejects(board.act("guest", update, async () => {}));
  await assert.rejects(act({ ...update, deadline: "2028-02-31" }), /invalid_task/);
  await act(update);
  await assert.rejects(act({ ...update, deadline: "" }), /conflict/);
  assert.deepEqual(await board.details("owner", id), {
    text,
    criteria,
    deadline: update.deadline,
    notes,
    revision: 2,
  });
  await act({ ...update, revision: "2", deadline: "" });
  assert.equal((await board.details("owner", id)).notes, notes);
  await act({ ...update, revision: "3", notes: "" });
  assert.equal((await board.details("owner", id)).notes, "");
  const blank = await act({ op: "create", requestId: crypto.randomUUID(), text: "没有详情" });
  await act({ ...update, id: blank, revision: "0" });
  assert.equal((await board.details("owner", blank)).notes, "");
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
});

test("the category migration keeps old revisions and notes through restarts, date edits and snapshots", async (t) => {
  let id;
  const legacy = { notes: "旧备注", deadline: "2028-03-01", revision: 7, text: "归档", criteria: "" };
  const { board, store, act, dir } = await env(t, async (db, engine) => {
    const { task } = await engine.createTask("owner", { requestId: "old", prompt: legacy.text, autoStart: false });
    id = task.id;
    await db.transaction(async () => {
      await db.run(`CREATE TABLE task_plugin_details(
        owner_id TEXT NOT NULL,task_id TEXT NOT NULL,notes TEXT NOT NULL,deadline TEXT NOT NULL,revision INTEGER NOT NULL,
        PRIMARY KEY(owner_id,task_id))`);
      await db.run("INSERT INTO task_plugin_details VALUES('owner',?,?,?,?)", [
        id, legacy.notes, legacy.deadline, legacy.revision,
      ]);
    });
  });
  const details = () => board.details("owner", id);
  assert.deepEqual(await details(), legacy);
  assert.deepEqual((await board.read("owner", {})).categories, []);
  const edit = { op: "update", id, deadline: legacy.deadline, revision: "7", category: "　归档资料  " };
  await act(edit);
  await board.init();
  await assert.rejects(act(edit), /conflict/);
  await act({ op: "update", id, revision: "8", deadline: "2028-03-02" });
  assert.deepEqual(await details(), { ...legacy, category: "归档资料", deadline: "2028-03-02", revision: 9 });
  await act({ op: "update", id, revision: "9", deadline: "", notes: "新版备注" });
  assert.equal((await details()).category, "归档资料");

  const copy = await mkdtemp(join(dir, "snapshot-"));
  await store.db.serial(() => store.db.run("VACUUM INTO ?", [join(copy, "hub.sqlite")]));
  const restored = await HubStore.open(copy);
  try {
    const recovered = new TaskBoard(restored, new SuperAgentEngine(restored, { hostId: "lab" }));
    await recovered.init();
    assert.deepEqual(await recovered.details("owner", id), await details());
    assert.deepEqual((await recovered.read("owner", {})).categories, ["归档资料"]);
  } finally {
    await restored.db.close();
  }
  await act({ ...edit, revision: "10", category: "" });
  assert.deepEqual(await details(), { ...legacy, notes: "新版备注", revision: 11 });
  assert.deepEqual((await board.read("owner", {})).categories, []);
});

test("categories stay private on imports, completion, replay, dispatch and handoff", async (t) => {
  const { board, store, act, engine } = await env(t);
  const read = (view = {}) => board.read("owner", view);
  const category = "仅本人可见";
  for (const source of ["feishu", "weixin"]) {
    const capture = () => board.importPage(source, "scope", [{ id: "1", text: "核对会议纪要" }], "cursor");
    await capture();
    const [{ id }] = (await read({ source })).items;
    await act({ op: "check", id, done: "yes", revision: "0" });
    await act({ op: "update", id, revision: "1", deadline: "", category });
    await capture();
    assert.deepEqual((await read({ source, filter: "closed", category })).items.map((row) => row.id), [id]);
    await act({ op: "check", id, done: "no", revision: "2" });
    if (source === "feishu") {
      await act({ op: "dispatch", id, revision: "3", botId: "agent_test" });
      const messages = await store.pendingForBot("agent_test");
      assert.equal(messages[0].blocks[0].text, "核对会议纪要");
      assert.ok(!JSON.stringify(messages).includes(category));
    } else {
      await engine.createTask("owner", {
        inboxId: id, requestId: "from_center", prompt: "核对会议纪要", decompose: true, autoStart: false,
      });
      const child = (await engine.taskDetail("owner", id)).children[0];
      await assert.rejects(act({ op: "update", id: child.id, revision: "0", deadline: "", category }), /not_found/);
      await store.db.serial(() => store.db.run(
        "INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,category,revision) VALUES('owner',?,'','','child',1)",
        [child.id],
      ));
    }
    assert.ok(!JSON.stringify(await engine.taskDetail("owner", id)).includes(category));
    assert.equal((await board.details("owner", id)).category, category);
    assert.equal((await read({ category, source, search: "会议" })).items[0].id, id);
  }
  assert.deepEqual((await read()).categories, [category]);
  assert.equal((await read({ category })).items.length, 2);
  assert.equal((await read({ category: "" })).items.length, 0);
  assert.ok(!JSON.stringify(await board.read("owner")).includes(category));
});

test("category, search and source filter before counts and paging, with independent owner options", async (t) => {
  const { board, store, act } = await env(t);
  await store.db.transaction(async () => {
    await store.db.run("INSERT INTO users(id,name,role) VALUES('second','测试','owner')");
    await store.db.run(`WITH RECURSIVE records(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM records WHERE i<610)
      INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at,state)
      SELECT 'task_'||i,'owner','feishu','qa',i,'资料 '||i,i,CASE WHEN i<=4 THEN 'checked' ELSE 'queued' END FROM records`);
    await store.db.run(`INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,category,revision)
      SELECT owner_id,id,CASE WHEN received_at<=608 THEN '计划' ELSE '' END,'2028-04-01',
        CASE WHEN received_at%2=0 THEN 'all' ELSE '__proto__' END,1 FROM task_plugin_items`);
  });
  const create = { op: "create", requestId: crypto.randomUUID(), text: "资料 计划", category: "all" };
  const manual = await act(create);
  const other = await board.act("second", { ...create, category: "独立分类" }, async () => {});
  assert.deepEqual((await board.read("second", {})).categories, ["独立分类"]);
  await assert.rejects(board.details("second", manual), /not_found/);
  await assert.rejects(act({ op: "update", id: other, revision: "1", deadline: "", category: "all" }), /not_found/);
  const read = (view = {}) => board.read("owner", {
    source: "feishu", category: "all", search: "资料 计划", day: "2028-04-01", filter: "todo", ...view,
  });
  const first = await read(), second = await read({ page: 1 });
  assert.deepEqual(first.categories, ["__proto__", "all"]);
  assert.deepEqual(first.counts, { all: 304, todo: 302, review: 0, active: 0, closed: 2, today: 302, overdue: 0 });
  for (const page of [0, 1]) {
    const overdue = await read({ page, filter: "overdue", day: "2028-04-02" });
    assert.equal(overdue.counts.overdue, 302);
    assert.equal(overdue.items.length, page ? 2 : 300);
    assert.ok(overdue.items.every((item) => !item.checked && item.category === "all"));
  }
  assert.deepEqual(first.counts, second.counts);
  assert.equal(first.items.length, 300);
  assert.equal(first.more, true);
  assert.equal(second.more, false);
  assert.deepEqual(second.items.map((r) => r.id), ["task_8", "task_6"]);
  assert.ok(first.items.every((r) => r.category === "all" && r.source === "feishu"));
  const empty = await read({ category: "独立分类" });
  assert.equal(empty.counts.all, 0);
  assert.deepEqual(empty.categories, first.categories);
  assert.deepEqual((await read({ filter: "closed", category: "__proto__" })).items.map((r) => r.id), ["task_3", "task_1"]);
});

test("inbox capture mode changes stop a pending request and leave explicit items intact", async (t) => {
  const { board, store, act } = await env(t);
  const items = [
    { id: "a", text: "请核对文档", inferred: true },
    { id: "b", text: "已标记任务" },
  ];
  await act({ op: "capture", mode: "marked" });
  await board.importPage("weixin", "account", items, "1");
  assert.equal((await board.read("owner", {})).items.length, 1);
  assert.equal(await board.cursor("weixin", "account"), "1");
  await act({ op: "capture", mode: "requests" });
  assert.equal(await board.capture("owner"), "requests");
  await board.importPage("weixin", "account", items, "2");
  const first = (await board.read("owner", {})).items.find((r) => r.inferred);
  assert.ok(first);
  await act({ op: "update", id: first.id, notes: "我的笔记", revision: "0", deadline: "2027-04-01" });
  await board.importPage(
    "weixin",
    "account",
    items.map((i) => ({ ...i, notes: "旧内容" })),
    "3",
  );
  assert.equal((await board.read("owner", {})).items.length, 2);
  assert.equal((await board.details("owner", first.id)).notes, "我的笔记");
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
});

async function deliver(store, engine, text) {
  const messages = await store.pendingForBot("agent_test");
  assert.equal(messages.length, 1);
  const [m] = messages;
  await store.publishBotMessage("agent_test", {
    conversationId: m.conversationId,
    replyTo: m.id,
    status: "complete",
    blocks: [{ type: "text", text }],
  });
  await store.acknowledgeDelivery("agent_test", m.id, { outcome: "completed" });
  await engine.reconcile("owner");
  return m;
}

test("owner corrections stay on one task, keep earlier results and require a new approval for sensitive changes", async (t) => {
  const { board, store, engine, act } = await env(t);
  const id = await act({
    op: "create",
    requestId: crypto.randomUUID(),
    text: "整理文件清单",
    criteria: "按名称排序",
  });
  await act({ op: "dispatch", id, botId: "agent_test" });
  const original = await deliver(store, engine, "首版清单");
  assert.match(original.blocks[0].text, /按名称排序/);
  const found = await board.read("owner", { search: "按名称排序 首版清单" });
  assert.deepEqual(
    found.items.map((r) => r.id),
    [id],
  );
  const version = async () => (await engine.taskDetail("owner", id)).task.version;
  const v = await version();
  await assert.rejects(engine.decideDelivery("owner", id, "revise", v, "  "), /invalid_task_feedback/);
  await assert.rejects(engine.decideDelivery("owner", id, "accept", undefined), /invalid_task_version/);
  await assert.rejects(
    engine.decideDelivery("owner", id, "accept", v, undefined, async () => {
      throw Error("expired");
    }),
    /expired/,
  );
  await assert.rejects(engine.decideDelivery("guest", id, "accept", v));
  const next = await engine.decideDelivery("owner", id, "revise", v, "删除临时文件");
  assert.equal(next.state, "awaiting_approval");
  assert.equal(next.id, id);
  assert.equal(next.result, null);
  assert.equal(next.messageId, null);
  assert.equal(next.startedAt, null);
  assert.equal(next.finishedAt, null);
  assert.ok(next.deliverables.some((a) => a.text === "首版清单"));
  await assert.rejects(engine.decideDelivery("owner", id, "accept", v), /conflict/);
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  await engine.approveTask("owner", id, { expectedVersion: next.version });
  const correction = await deliver(store, engine, "修订版清单");
  assert.notEqual(original.id, correction.id);
  assert.match(correction.blocks[0].text, /删除临时文件/);
  const version2 = await version();
  const accepted = await Promise.allSettled([
    engine.decideDelivery("owner", id, "accept", version2),
    engine.decideDelivery("owner", id, "revise", version2, "补充说明"),
  ]);
  assert.equal(accepted.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await board.read("owner", {})).items.length, 1);
  assert.equal((await board.read("owner", {})).items[0].state, "done");
  const detail = await engine.taskDetail("owner", id);
  assert.equal(detail.task.result, "修订版清单");
  assert.ok(detail.task.userAcceptedAt);
  assert.equal(detail.events.filter((e) => e.reason === "用户验收通过").length, 1);
});

test("criteria are assessed with the goal, while older clients do not gain an unexpected acceptance gate", async (t) => {
  const { board, store, engine, act } = await env(t);
  const id = await act({
    op: "create",
    requestId: crypto.randomUUID(),
    text: "检查文件",
    criteria: "删除临时文件",
  });
  await act({ op: "dispatch", id, botId: "agent_test" });
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  assert.equal((await engine.taskDetail("owner", id)).task.state, "awaiting_approval");
  const { task } = await engine.createTask("owner", {
    requestId: "older-client",
    prompt: "总结访谈",
    targetBotId: "agent_test",
    autoStart: true,
  });
  await deliver(store, engine, "旧版回执");
  const old = (await board.read("owner", {})).items.find((i) => i.id === task.id);
  assert.equal(old.state, "done");
  assert.equal(old.needs_acceptance, 0);
  await assert.rejects(engine.decideDelivery("owner", old.id, "accept", old.version), /not_awaiting/);
});

test("sort deadlines before paging and count every personal and delegated task in the viewer's local day", async (t) => {
  const { board, store, act, engine } = await env(t);
  const clock = { day: "2028-02-29", start: "2028-02-28T16:00:00.000Z", end: "2028-02-29T16:00:00.000Z" };
  const read = (options) => board.read("owner", { ...clock, ...options });
  await store.db.transaction(async () => {
    await store.db.run(`WITH RECURSIVE records(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM records WHERE i<605)
      INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
      SELECT 'fixture_'||i,'owner','feishu','qa', i, '样例任务 '||i,i FROM records`);
  });
  const a = await act({
    op: "create",
    text: "今天结束",
    requestId: crypto.randomUUID(),
    deadline: clock.start,
  });
  const b = await act({
    op: "create",
    text: "明天结束",
    requestId: crypto.randomUUID(),
    deadline: clock.end,
  });
  const c = await act({
    op: "create",
    text: "全天安排",
    requestId: crypto.randomUUID(),
    deadline: clock.day,
  });
  const { task } = await engine.createTask("owner", {
    requestId: "old",
    prompt: "查阅旧资料",
    autoStart: false,
  });
  await act({ op: "update", id: task.id, notes: "较早", deadline: "2028-02-28", revision: "0" });
  const first = await read(),
    second = await read({ page: 1 }),
    third = await read({ page: 2 });
  assert.equal(first.counts.all, 609);
  assert.equal(first.items.length, 300);
  assert.equal(first.more, true);
  assert.equal(third.more, false);
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map((row) => row.id)).size, 609);
  assert.equal(first.items[0].id, task.id);
  assert.deepEqual(
    first.items.slice(1, 4).map((r) => r.id),
    [a, c, b],
  );
  const today = await read({ filter: "today" });
  assert.equal(today.counts.today, 2);
  const expired = (asOf) => read({ filter: "overdue", asOf });
  const atDeadline = await expired(clock.start);
  assert.equal(atDeadline.overdueFilter, true);
  assert.deepEqual(atDeadline.items.map((r) => r.id), [task.id]);
  const justAfter = await expired("2028-02-28T16:00:00.001Z");
  assert.equal(justAfter.counts.overdue, 2);
  assert.equal(justAfter.counts.today, 2);
  assert.deepEqual(justAfter.items.map((r) => r.id), [task.id, a]);
  assert.deepEqual(
    today.items.map((r) => r.id),
    [a, c],
  );
  const manual = await read({ source: "manual", filter: "todo" });
  assert.equal(manual.counts.all, 3);
  assert.deepEqual(
    manual.items.map((r) => r.id),
    [a, c, b],
  );
  const last = third.items.at(-1);
  const pinned = await read({ focus: last.id });
  assert.equal(pinned.items.at(-1).id, last.id);
  assert.equal(pinned.focusOnly, last.id);
  assert.equal(pinned.items.length, 301);
  assert.deepEqual(pinned.counts, first.counts);
  assert.equal((await read({ focus: first.items[0].id })).focusOnly, undefined);
  assert.equal(pinned.items[0].id, task.id);
  const byName = await read({ search: "样例任务 2" });
  assert.ok(byName.items.some((i) => i.id === "fixture_2"));
  const query = { search: "样例任务", source: "feishu" };
  const matches = await read(query);
  assert.equal(matches.counts.all, 605);
  const finalPage = await read({ ...query, page: 2 });
  assert.equal(finalPage.items.length, 5);
  assert.equal(finalPage.more, false);
  assert.deepEqual(finalPage.counts, matches.counts);
  const noClosed = await read({ ...query, filter: "closed" });
  assert.equal(noClosed.items.length, 0);
  assert.equal(noClosed.counts.closed, 0);
  assert.deepEqual(noClosed.counts, matches.counts);
  assert.deepEqual((await read({ ...query, page: 3 })).counts, matches.counts);
});

test("chat capture uses live membership and exact message ids, never a client supplied body or a title", async (t) => {
  const { board, store, act, engine } = await env(t);
  const { task } = await engine.createTask("owner", {
    requestId: "origin",
    prompt: "整理发布记录",
    targetBotId: "agent_test",
    autoStart: true,
  });
  const links = await engine.conversationLinks("owner", task.id);
  assert.equal(links.current.id, task.id);
  assert.deepEqual(links.links, [{ conversationId: task.conversationId, rootId: task.id }]);
  assert.equal(links.current.prompt, undefined);
  await assert.rejects(engine.conversationLinks("guest"));
  const capture = { op: "chat", conversationId: task.conversationId, messageId: task.messageId };
  await assert.rejects(act({ ...capture, conversationId: "elsewhere" }), /not_available/);
  await assert.rejects(act({ ...capture, text: "not the actual message" }), /invalid_task/);
  const id = await act(capture);
  assert.equal(await act(capture), id);
  const [origin] = (await board.read("owner", { source: "chat" })).items;
  assert.equal(origin.text, task.prompt);
  assert.equal(origin.origin_conversation_id, task.conversationId);
  assert.equal(origin.origin_message_id, task.messageId);
  assert.equal(origin.id, id);
  assert.equal(origin.state, "queued");
  assert.equal(origin.personal_title, undefined);
  await assert.rejects(
    act({ op: "update", id, revision: String(origin.revision), deadline: "", text: "替换原文" }),
    /not_editable/,
  );
  assert.equal((await store.pendingForBot("agent_test")).length, 1);
  await store.db.serial(() =>
    store.db.run("UPDATE messages SET status='deleted' WHERE id=?", [task.messageId]),
  );
  await assert.rejects(act(capture), /not_available/);
});

test("a saved schedule has a personal title, a chat origin and separate private notes", async (t) => {
  const { store, board, act } = await env(t);
  const save = () => store.db.transaction(() => board.scheduleTodoInTransaction("owner", "private", "answer_1", {
    title: "买菜", notes: "仅存为备注的采购清单",
  }));
  const { taskId: id } = await save();
  const [item] = (await board.read("owner", { source: "chat" })).items;
  assert.equal(item.id, id);
  assert.equal(item.personal_title, 1);
  assert.equal(item.origin_message_id, "answer_1");
  const edit = { op: "update", id, revision: "1", deadline: "2030-02-11", category: "家里", text: "下班去买菜" };
  await act(edit);
  await assert.rejects(act(edit), /edit_conflict/);
  assert.deepEqual(await save(), { taskId: id, created: false });
  const [updated] = (await board.read("owner", { source: "chat" })).items;
  assert.equal(updated.text, edit.text);
  assert.equal(updated.notes, item.notes);
  assert.equal(updated.deadline, edit.deadline);
  assert.equal(updated.category, edit.category);
  const [mobile] = (await board.read("owner", { mobile: true })).items;
  assert.equal(mobile.notes, undefined);
  assert.equal(mobile.origin_message_id, undefined);
  assert.equal(mobile.personal_title, undefined);
  await act({ op: "check", id, done: "yes", revision: "2" });
  await assert.rejects(act({ ...edit, revision: "3" }), /not_editable/);
});

test("a check receipt reverses only the change that was confirmed, even outside the current page", async (t) => {
  const { board, act } = await env(t);
  const id = await act({
    op: "create", requestId: crypto.randomUUID(), text: "整理资料", category: "工作",
    notes: "保留备注", deadline: "2030-07-01",
  });
  const complete = { op: "check", id, done: "yes", revision: "1" };
  const receipt = await act(complete);
  assert.deepEqual(receipt, { checkChange: { id, revision: 2, done: true } });
  assert.deepEqual((await board.read("owner", { filter: "todo" })).items, []);
  assert.equal(await act({ ...complete, revision: "2" }), undefined);
  const undo = { op: "check", id, done: "no", revision: String(receipt.checkChange.revision) };
  assert.deepEqual(await act(undo), { checkChange: { id, revision: 3, done: false } });
  await assert.rejects(act(undo), /conflict/);
  await act({ ...complete, revision: "3" });
  await act({ op: "update", id, revision: "4", deadline: "2030-07-02" });
  await assert.rejects(act({ ...undo, revision: "4" }), /conflict/);
  const [row] = (await board.read("owner", { filter: "closed" })).items;
  assert.deepEqual([row.id, row.revision, row.deadline, row.category, row.notes],
    [id, 5, "2030-07-02", "工作", "保留备注"]);
});

test("removal is reversible once and old devices cannot replay writes against a restored task", async (t) => {
  const { board, act } = await env(t);
  const id = await act({ op: "create", text: "稍后阅读", requestId: crypto.randomUUID(), notes: "保持原样" });
  const old = { id, revision: "1" };
  const remove = await act({ op: "dismiss", ...old });
  assert.deepEqual(remove, { dismissed: { id, revision: 2 } });
  assert.equal((await board.read("owner", {})).items.length, 0);
  await assert.rejects(board.details("owner", id), /not_found/);
  const undo = { op: "restore", id, revision: "2" };
  await assert.rejects(board.act("guest", undo, async () => {}));
  await act(undo);
  assert.equal((await board.details("owner", id)).notes, "保持原样");
  await assert.rejects(act(undo), /conflict/);
  await assert.rejects(act({ op: "check", ...old, done: "yes" }), /conflict/);
  await assert.rejects(act({ op: "dispatch", ...old, botId: "agent_test" }), /conflict/);
  await act({ op: "check", id, revision: "3", done: "yes" });
  await assert.rejects(act({ op: "check", id, revision: "3", done: "no" }), /conflict/);
  assert.equal((await board.read("owner", {})).items[0].state, "done");
});

test(
  "a running host reloads owner-only channel settings, cancels old polls and preserves prior receipts",
  { timeout: 14000 },
  async (t) => {
    const { dir, board, store } = await env(t);
    const { setTimeout: wait } = await import("node:timers/promises");
    const { chmod } = await import("node:fs/promises");
    const { TaskPanelPlugin } = await import("../../src/hub/task-panel/plugin.ts");
    const { saveConfig } = await import("../config.mjs");
    const { Weixin } = await import("../../src/hub/task-panel/channels.ts");
    const conf = { user: "fixture", bot: "first", token: "offline", base: "https://ilinkai.weixin.qq.com" };
    const first = new Weixin(conf).scope;
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const calls = [];
    const plugin = new TaskPanelPlugin(board, dir, async (_url, init) => {
      const n = calls.push(init.signal);
      if (n === 1) await held;
      return Response.json({
        ret: 0,
        get_updates_buf: "offset-" + n,
        msgs: [
          {
            message_id: "example-" + n,
            message_type: 1,
            from_user_id: "fixture",
            item_list: [{ type: 1, text_item: { text: "请帮我汇总本周数据 " + n } }],
          },
        ],
      });
    });
    const until = async (fn) => {
      for (let i = 0; i < 120; i++) {
        if (await fn()) return;
        await wait(50);
      }
      assert.fail("channel state did not settle");
    };
    const status = () => plugin.read("owner", {});
    try {
      await plugin.start();
      assert.equal((await status()).channels.weixin, "未配置");
      await saveConfig(dir, { weixin: conf, capture: "requests" });
      await until(() => calls.length === 1);
      await plugin.reloadChannels();
      assert.equal(calls.length, 1);
      await saveConfig(dir, { weixin: { ...conf, bot: "second" }, capture: "requests" });
      await plugin.reloadChannels();
      assert.equal(calls[0].aborted, true);
      release();
      await until(async () => (await status()).synced.weixin);
      const connected = await status();
      assert.equal(connected.channels.weixin, "已连接");
      assert.deepEqual(
        connected.items.map((i) => i.text),
        ["请帮我汇总本周数据 2"],
      );
      assert.equal(await board.cursor("weixin", first), undefined);
      assert.equal((await store.pendingForBot("agent_test")).length, 0);
      await chmod(join(dir, "task-channels.json"), 0o644);
      await plugin.reloadChannels();
      assert.equal(calls[1].aborted, true);
      assert.equal((await status()).channels.weixin, "配置或权限有误");
      await saveConfig(dir, {});
      await plugin.reloadChannels();
      assert.equal((await status()).channels.weixin, "未配置");
      assert.equal((await status()).synced.weixin, undefined);
      assert.equal((await status()).items.length, 1);
    } finally {
      release();
      await plugin.close();
    }
  },
);

test("editing an imported todo keeps its body intact and gates new acceptance criteria before dispatch", async (t) => {
  const { board, act, engine, store } = await env(t);
  await board.importPage("feishu", "chat", [{ id: "msg", text: "核对文档" }], "a");
  const [{ id }] = (await board.read("owner", {})).items;
  const edit = {
    op: "update",
    id,
    revision: "0",
    deadline: "2028-06-01",
    notes: "仅本人可见",
    criteria: "删除临时文件",
  };
  await assert.rejects(act({ ...edit, text: "篡改外部原文" }), /not_editable/);
  assert.equal((await board.details("owner", id)).criteria, "");
  await act(edit);
  const external = await board.details("owner", id);
  assert.equal(external.text, "核对文档");
  assert.equal(external.criteria, edit.criteria);
  await assert.rejects(
    engine.createTask("owner", {
      inboxId: id,
      requestId: "inbox_" + id,
      prompt: external.text,
      acceptanceCriteria: "",
      targetBotId: "agent_test",
      autoStart: true,
    }),
    /not_queued/,
  );
  await act({ op: "dispatch", id, botId: "agent_test", revision: "1" });
  const task = await engine.getTask("owner", id);
  assert.equal(task.state, "awaiting_approval");
  assert.match(task.prompt, /删除临时文件/);
  assert.doesNotMatch(task.prompt, /仅本人可见/);
  assert.equal((await store.pendingForBot("agent_test")).length, 0);
  await assert.rejects(act({ ...edit, revision: "1", criteria: "" }), /not_editable/);
});

test("large personal tasks use searchable previews and lossless detail", async (t) => {
  const { board, store, read } = await env(t);
  const goal = "整理会议材料。".repeat(600).slice(0, 4000);
  const criteria = "附上来源。".repeat(400);
  const notes = "仅供本人查阅。".repeat(600).slice(0, 4000);
  await store.db.transaction(async () => {
    await store.db.run(
      `WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<300)
       INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,criteria,received_at)
       SELECT 'test_'||n,'owner','manual','manual',n,?,?,n FROM series`,
      [goal, criteria],
    );
    await store.db.run(
      "INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision) SELECT owner_id,id,?,'',1 FROM task_plugin_items",
      [notes],
    );
  });
  const page = await board.read("owner", {});
  const bytes = Buffer.byteLength(JSON.stringify(page));
  assert.equal(page.items.length, 300);
  assert.ok(bytes < 500000, "unexpected payload size " + bytes);
  t.diagnostic("300 long tasks, unified view bytes " + bytes);
  const [row] = page.items;
  assert.equal(row.more_content, 1);
  assert.equal(row.more_notes, 1);
  assert.equal(row.text, goal.slice(0, 200));
  assert.equal(row.criteria, criteria.slice(0, 80));
  assert.equal(row.notes, notes.slice(0, 120));
  assert.deepEqual(await board.details("owner", row.id), {
    text: goal,
    criteria,
    notes,
    deadline: "",
    revision: 1,
  });
  const result = "交付记录".repeat(100) + "原始回执";
  await store.db.transaction(async () => {
    await store.db.run("UPDATE task_plugin_items SET text=?,criteria=?,result=? WHERE id=?", [
      goal.slice(0, 300) + "文末提纲",
      criteria.slice(0, 100) + "资料出处",
      result,
      row.id,
    ]);
    await store.db.run("UPDATE task_plugin_details SET notes=? WHERE task_id=?", [
      notes.slice(0, 150) + "内部进展",
      row.id,
    ]);
  });
  const { items } = await board.read("owner", { search: "文末提纲 资料出处 内部进展 原始回执" });
  assert.deepEqual(
    items.map((item) => item.id),
    [row.id],
  );
  assert.equal(items[0].result, result.slice(0, 200));
  assert.equal((await board.details("owner", row.id)).result, result);
  const original = (await read()).items.find((item) => item.id === row.id);
  assert.equal(original.text, goal.slice(0, 300) + "文末提纲");
  assert.equal(original.criteria, criteria.slice(0, 100) + "资料出处");
  assert.equal(original.result, result);
});

test("task search handles mixed widths, accents and literal punctuation before and after dispatch", async (t) => {
  const { board, act } = await env(t);
  const text = "核对 Ｆy２６ 文档";
  const notes = "长备注".repeat(80) + "ＣＡＦÉ / Cafe\u0301资料 / ① / ｸﾗﾌﾞ / ＊？［］％＿＾－";
  const id = await act({
    op: "create",
    requestId: crypto.randomUUID(),
    text,
    notes,
    criteria: "附 ＲＣ－３ 截图",
  });
  await act({ op: "create", requestId: crypto.randomUUID(), text: "核对 FY25 文档", notes: "普通内容" });
  const find = async (search) => (await board.read("owner", { search })).items.map((row) => row.id);
  const checks = async () => {
    for (const search of [
      "fy26",
      "ＦＹ２６",
      "核对 rc-3 café",
      "CAFÉ资料",
      "Cafe\u0301资料",
      "①",
      "ｸﾗﾌﾞ",
      "*?[]%_^-",
      ..."*?[]%_^-",
    ]) {
      assert.deepEqual(await find(search), [id], search);
    }
    for (const search of ["FY2?", "文*档", "FY2[56]", "核对%文档", "核对_文档"]) {
      assert.deepEqual(await find(search), [], search);
    }
    assert.equal((await board.details("owner", id)).notes, notes);
  };
  await checks();
  await act({ op: "dispatch", id, botId: "agent_test" });
  await checks();
});

test(
  "Feishu validates again before asking for new access, while a revoked iLink binding needs its owner",
  { timeout: 14000 },
  async (t) => {
    const { dir, board } = await env(t);
    const { setTimeout: wait } = await import("node:timers/promises");
    const { TaskPanelPlugin } = await import("../../src/hub/task-panel/plugin.ts");
    const { saveConfig } = await import("../config.mjs");
    const app = { appId: "cli_demo", secret: "offline" };
    await saveConfig(dir, {
      feishu: { ...app, users: ["ou_demo"], chatId: "oc_demo", since: Math.floor(Date.now() / 1000) - 120 },
      tasklist: { ...app, listId: "fixture_list" },
      weixin: { user: "fixture", bot: "first", token: "offline", base: "https://ilinkai.weixin.qq.com" },
    });
    let lists = 0;
    const plugin = new TaskPanelPlugin(board, dir, async (url) => {
      if (url.includes("/auth/")) return Response.json({ code: 0, tenant_access_token: "offline" });
      if (url.endsWith("/getupdates")) return Response.json({ ret: -14 });
      if (new URL(url).pathname.endsWith("/tasks") && ++lists === 2)
        return Response.json({ code: 0, data: { items: [], has_more: false } });
      return Response.json({ code: 99991663 }, { status: 400 });
    });
    const until = async (check) => {
      for (let n = 0; n < 160; n++) {
        const state = await plugin.read("owner", {});
        if (check(state)) return state;
        await wait(50);
      }
      assert.fail("channel did not reach the expected status");
    };
    try {
      await plugin.start();
      const first = await until((state) => !Object.values(state.channels).includes("连接中"));
      assert.deepEqual(first.channels, {
        feishu: "正在重新验证",
        weixin: "需重新授权",
        tasklist: "正在重新验证",
      });
      // Hold one panel read across both retries. A stale status alongside the
      // new sync timestamp must fail even when the polls finish milliseconds apart.
      const capture = board.capture.bind(board);
      t.mock.method(
        board,
        "capture",
        async (owner) => {
          await until((state) => state.synced.tasklist && state.channels.feishu === "需重新授权");
          return capture(owner);
        },
        { times: 1 },
      );
      const next = await plugin.read("owner", {});
      assert.ok(next.synced.tasklist);
      assert.equal(next.channels.tasklist, "已连接");
      assert.equal(next.channels.feishu, "需重新授权");
      assert.equal(next.synced.feishu, undefined);
      assert.deepEqual(next.items, []);
    } finally {
      await plugin.close();
    }
  },
);
