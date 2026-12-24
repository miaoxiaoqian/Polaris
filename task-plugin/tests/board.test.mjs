import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubStore } from "../../src/hub/store.ts";
import { TaskBoard } from "../../src/hub/task-panel/board.ts";
async function env(t) {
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
  const board = new TaskBoard(
    store,
    async () => undefined,
    async () => {},
  );
  await board.init();
  const read = () => board.read("owner");
  const act = (input) => board.act("owner", input, async () => {});
  return { board, store, read, act };
}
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
for (const [answer, outcome, state] of [
  ["【审阅 · mini】\n检查通过", "completed", "done"],
  ["【审阅 · mini】已提交，尚未拿到最终答复", "completed", "review"],
  ["【开发 · mini】\n第一步成功\n审阅 · MacBook 已提交，但回执未取回。", "completed", "review"],
  ["只接受 TaroBird 单聊，不接收其他 Bot 的转派。", "completed", "failed"],
  ["出错", "failed", "failed"],
  ["【审阅 · mini】未完成（异常）", "completed", "failed"],
]) {
  test("real Hub receipt " + answer + " → " + state, async (t) => {
    const { store, act, read, board } = await env(t);
    const input = { op: "create", requestId: crypto.randomUUID(), text: "测试任务" };
    await act(input);
    await act(input);
    const { items } = await read();
    assert.equal(items.length, 1);
    await act({ op: "dispatch", id: items[0].id, botId: "agent_test" });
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
    const reopened = new TaskBoard(
      store,
      async () => undefined,
      async () => {},
    );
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
  const { store, act, read, board } = await env(t);
  await act({ op: "create", requestId: crypto.randomUUID(), text: "检查较长的任务" });
  await act({ op: "dispatch", id: (await read()).items[0].id, botId: "agent_test" });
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
