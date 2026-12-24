// A real loopback Gateway and paired HTTP client. Only the model response is a fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createCoreServiceRuntime } from "../../src/core/runtime.ts";
import { attachGateway } from "../../src/gateway/service.ts";
import { hashSecret } from "../../src/hub/auth.ts";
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

test(
  "paired task approval, delivery, revision and acceptance use one real Gateway conversation",
  { timeout: 40000 },
  async (t) => {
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
    gateway = await attachGateway({
      stateDir: botDir,
      botId,
      secret,
      engine: "custom-acp",
      url: hub.instanceUrl.replace("http", "ws") + "/instance",
      runtime: createCoreServiceRuntime(),
      bridge: {
        async handleAuthorizedMessage(turn) {
          received.push(turn.text);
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
    const fields = { notes: "私人核对表", deadline: "2028-05-09", criteria: "列出每个变更的原因" };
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
    assert.equal(accepted.deadline, fields.deadline);
    assert.equal(received.length, 2);
  },
);
