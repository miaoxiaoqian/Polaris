// A real loopback Gateway and paired HTTP client. Channel inputs and model replies are fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createCoreServiceRuntime } from "../../src/core/runtime.ts";
import { attachGateway } from "../../src/gateway/service.ts";
import { hashSecret } from "../../src/hub/auth.ts";
import { MobileBridge } from "../../src/hub/task-panel/mobile.ts";
import { host } from "./host.mjs";

async function until(read, matches) {
  const end = Date.now() + 18000;
  let value;
  do {
    value = await read();
    if (matches(value)) return value;
    await wait(65);
  } while (Date.now() < end);
  assert.fail("Unexpected final state: " + JSON.stringify(value)?.slice(0, 300));
}

async function pairedGateway(t, onTurn) {
  const { hub, request, session, stateDir, close } = await host();
  const botId = "agent_wire",
    secret = randomBytes(32).toString("base64url");
  let gateway;
  t.after(async () => {
    try {
      await gateway?.disconnect();
    } finally {
      await close();
    }
  });
  const botDir = join(stateDir, "bots", botId);
  await mkdir(botDir, { recursive: true });
  await writeFile(join(botDir, "config.json"), JSON.stringify({ engine: "custom-acp", locale: "zh" }));
  await hub.store.db.serial(() =>
    hub.store.db.run("INSERT INTO bots (id,name,engine,secret_hash,online) VALUES(?,?,'custom-acp',?,0)", [
      botId,
      "Fixture Agent",
      hashSecret(secret),
    ]),
  );
  const received = [];
  const runtime = createCoreServiceRuntime();
  gateway = await attachGateway({
    stateDir: botDir,
    botId,
    secret,
    engine: "custom-acp",
    url: hub.instanceUrl.replace("http", "ws") + "/instance",
    runtime,
    bridge: {
      async handleAuthorizedMessage(turn) {
        received.push(turn.text);
        if (onTurn) return onTurn(turn, runtime);
        return { text: "第" + received.length + "次模拟回复" };
      },
    },
  });
  const board = async (input) => {
    const res = await request(input, { view: "unified" });
    assert.equal(res.status, 200);
    return res.json();
  };
  await until(board, (data) => data.bots.some((b) => b.id === botId && b.online));
  return { hub, botId, botDir, board, session, received };
}

test("paired cancellation stops only the matching message through the Gateway", { timeout: 30000 }, async t => {
  const active = new AbortController(), other = new AbortController();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { hub, botId, botDir, session, received } = await pairedGateway(t, async (turn, runtime) => {
    const key = turn.conversationKey;
    // Hold this transport turn while another run occupies the conversation.
    runtime.activeRuns.set(key, { abortController: other, sourceMessageId: "other-input" });
    runtime.concurrentRuns.set(key, new Set([{ abortController: active, sourceMessageId: turn.taskInputMessageId }]));
    started.resolve(turn.taskInputMessageId);
    try {
      await release.promise;
      return { text: "模拟执行已结束" };
    } finally {
      runtime.activeRuns.delete(key);
      runtime.concurrentRuns.delete(key);
    }
  });
  try {
    await mkdir(join(botDir, "workspace"));
    const engine = hub.superAgentEngine;
    const { task } = await engine.createTask("owner", {
      requestId: "stop-exact", prompt: "整理清单", targetBotId: botId, autoStart: true,
    });
    assert.ok(task.messageId);
    assert.equal(await started.promise, task.messageId);
    await engine.reconcile("owner");
    const current = await engine.getTask("owner", task.id);
    const res = await fetch(hub.url + "/api/superagent/tasks/" + task.id + "/cancel", {
      method: "POST",
      headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: current.version }),
    });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.task.state, "cancelled");
    assert.equal(result.stopConfirmed, true);
    assert.equal(active.signal.aborted, true);
    assert.equal(other.signal.aborted, false);
    assert.equal(received.length, 1);
    release.resolve();
    await until(() => hub.store.pendingForBot(botId), list => !list.length);
    await engine.reconcile("owner");
    assert.equal((await engine.getTask("owner", task.id)).state, "cancelled");
  } finally {
    release.resolve();
  }
});

test(
  "paired task approval, delivery, revision and acceptance use one real Gateway conversation",
  { timeout: 40000 },
  async (t) => {
    const { hub, botId, botDir, board, session, received } = await pairedGateway(t);
    const fields = {
      notes: "私人核对表",
      category: "个人分类",
      deadline: "2028-05-09",
      criteria: "列出每个变更的原因",
    };
    const { createdId: id } = await board({
      op: "create",
      requestId: crypto.randomUUID(),
      text: "删除临时文件",
      ...fields,
    });
    const item = async () => {
      const { items } = await board();
      assert.equal(items.length, 1);
      assert.equal(items[0].id, id);
      return items[0];
    };
    const decide = async (action, expectedVersion, feedback) => {
      const res = await fetch(hub.url + "/api/superagent/tasks/" + id + "/" + action, {
        method: "POST",
        headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion, feedback }),
      });
      const data = await res.json();
      assert.equal(res.status, 200, action + " " + (data.error || ""));
      return data;
    };
    await board({ op: "dispatch", id, botId, revision: "1" });
    const gate = await item();
    assert.equal(gate.task_state, "awaiting_approval");
    assert.equal(received.length, 0);
    assert.equal((await hub.store.pendingForBot(botId)).length, 0);
    // A paired Agent can be online while its workspace is unavailable.
    // Repair the fixture and wait for the real queue to deliver the approved task.
    const pending = await decide("approve", gate.version);
    assert.equal(pending.task.state, "queued");
    assert.match(pending.dispatch.reason, /工作目录不可用/);
    assert.deepEqual(pending.dispatch.rejected[0].reasons, ["workspace_unavailable"]);
    assert.equal(received.length, 0);
    await mkdir(join(botDir, "workspace"));
    const first = await until(item, (i) => i.needs_acceptance);
    const detail = await hub.superAgentEngine.taskDetail("owner", id);
    assert.equal(detail.task.result, "第1次模拟回复");
    assert.equal(received.length, 1);
    assert.match(received[0], /删除临时文件/);
    assert.ok(received[0].includes(fields.criteria));
    assert.ok(!received[0].includes(fields.notes));
    const { task: revision } = await decide("revise", first.version, "再列出测试结果");
    assert.equal(revision.state, "awaiting_approval");
    assert.equal(received.length, 1);
    await decide("approve", revision.version);
    const second = await until(item, (i) => i.needs_acceptance);
    assert.equal(received.length, 2);
    assert.ok(received[1].includes("再列出测试结果"));
    assert.ok(!received[1].includes(fields.notes));
    assert.ok(received.every((input) => !input.includes(fields.category)));
    const latest = await hub.superAgentEngine.taskDetail("owner", id);
    assert.equal(latest.task.result, "第2次模拟回复");
    assert.deepEqual(
      latest.attempts.map((a) => a.status),
      ["succeeded", "succeeded"],
    );
    assert.ok(latest.task.deliverables.some((d) => d.text === "第1次模拟回复"));
    assert.ok(detail.task.conversationId);
    assert.equal(latest.task.conversationId, detail.task.conversationId);
    await decide("accept", second.version);
    const accepted = await item();
    assert.equal(accepted.state, "done");
    assert.equal(accepted.notes, fields.notes);
    assert.equal(accepted.category, fields.category);
    assert.equal(accepted.deadline, fields.deadline);
    assert.equal(received.length, 2);
  },
);

test(
  "paired follow-ups and two private channels receive only their own real gateway replies",
  { timeout: 30000 },
  async (t) => {
    const { hub, botDir, botId, session, received, board } = await pairedGateway(t);
    await mkdir(join(botDir, "workspace"));
    const call = crypto.randomUUID();
    let previous;
    const talk = async (text, agent) => {
      const id = crypto.randomUUID();
      const res = await fetch(hub.url + "/api/task-panel/talk", {
        method: "POST",
        headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
        body: JSON.stringify({ id, session: call, previous, text, agent }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(res.status, 200);
      const result = await res.json();
      assert.equal(result.transcript, text);
      previous = id;
      return result.text;
    };
    assert.match(await talk("解释月相", botId), /第1次模拟回复/);
    assert.match(await talk("展开说说新月", botId), /第2次模拟回复/);
    assert.match(await talk("解释太阳的颜色"), /第3次模拟回复/);

    const sinceMs = Date.now();
    const unexpected = () => assert.fail("unexpected voice service");
    const bridge = new MobileBridge(hub.taskPanel.board, { transcribe: unexpected, synthesize: unexpected });
    const replies = [];
    for (const [source, mode, text] of [
      ["weixin", "hub", "介绍湖泊"],
      ["feishu", "agent", "介绍海洋"],
    ]) {
      await bridge.deliver(
        source,
        "gateway-test",
        { mode, agents: [botId], notify: false, voice: false, sinceMs },
        {
          text,
          id: crypto.randomUUID(),
          sentAt: Date.now(),
          reply: async (answer) => {
            replies.push(answer);
          },
        },
        false,
        new AbortController().signal,
      );
    }
    assert.equal(replies.length, 2);
    assert.match(replies[0], /第4次模拟回复/);
    assert.match(replies[1], /第5次模拟回复/);
    assert.equal(received.length, 5);
    assert.deepEqual((await board()).items, []);
    const chats = await hub.store.db.serial(() =>
      hub.store.db.all(
        "SELECT conversation_id,COUNT(*) AS n FROM messages WHERE author_type='user' GROUP BY conversation_id",
      ),
    );
    assert.deepEqual(chats.map((c) => c.n).sort(), [1, 1, 3]);
  },
);
