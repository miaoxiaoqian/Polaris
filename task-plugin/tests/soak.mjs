// Run against one temporary loopback Hub. No channels, real agents or credentials.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { host } from "./host.mjs";
import { taskFromMessage } from "../../src/hub/task-panel/inbox.ts";
import { localDay } from "../../src/task-deadline.ts";

const seconds = Number(process.env.SOAK_SECONDS ?? 20);
const interval = Number(process.env.SOAK_INTERVAL ?? 5);
assert.ok(Number.isFinite(seconds) && seconds >= 1 && seconds <= 86400);
assert.ok(Number.isFinite(interval) && interval >= 1 && interval <= 300);
const started = Date.now();
const deadline = started + seconds * 1000;
const { hub, request, session, url, renew, close } = await host();
let count = 0,
  writes = 0,
  approvals = 0,
  marked = 0,
  staleRejected = 0,
  accepted = 0,
  renewals = 0;
const costs = [];
const board = hub.taskPanel.board;
const engine = hub.superAgentEngine;
async function read(input, params = {}) {
  const before = performance.now();
  const result = await request(input, { view: "unified", ...params });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.receiptError, false);
  assert.equal(new Set(body.items.map((r) => r.id)).size, body.items.length);
  costs.push(performance.now() - before);
  if (input) writes++;
  return body;
}
async function checkNote(id, revision) {
  const before = performance.now();
  const payload = { id, revision, item: 2, done: true };
  const submit = () => fetch(url + "/checklist", {
    method: "POST",
    headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await submit();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ...payload, revision: revision + 1, checked: 1, total: 2 });
  costs.push(performance.now() - before);
  writes++;
  marked++;
  const replay = await submit();
  assert.equal(replay.status, 409);
  await replay.arrayBuffer();
  staleRejected++;
}
async function summary(phase) {
  const stats = await hub.store.db.serial(() =>
    hub.store.db.get(
      "SELECT (SELECT count(*) FROM task_plugin_items) inbox,(SELECT count(*) FROM sa_execution_attempts) sent,(SELECT count(*) FROM sa_tasks WHERE user_accepted_at IS NOT NULL) accepted",
    ),
  );
  assert.equal(stats.inbox, count);
  assert.equal(stats.sent, approvals);
  assert.equal(stats.accepted, accepted);
  assert.equal(marked, count);
  assert.equal(staleRejected, count);
  assert.equal((await hub.store.pendingForBot("twin_soak")).length, 0);
  const samples = costs.slice().sort((a, b) => a - b);
  global.gc?.();
  console.log(
    JSON.stringify({
      phase,
      time: new Date().toISOString(),
      seconds: Math.round((Date.now() - started) / 1000),
      cycles: count,
      requests: samples.length,
      writes,
      marked,
      staleRejected,
      renewals,
      ...stats,
      p95Ms: Math.ceil(samples[Math.floor(samples.length * 0.95)] ?? 0),
      heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
      rssMiB: Math.round(process.memoryUsage().rss / 1048576),
    }),
  );
}
try {
  await hub.store.db.serial(() =>
    hub.store.db.run(
      "INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('agent_soak','Local QA','unused','custom-acp',1),('twin_soak','Local QA','unused','custom-acp',1)",
    ),
  );
  await read({ op: "capture", mode: "requests" });
  await renew();
  renewals++;
  while (Date.now() < deadline) {
    if (session.expiresAt < Date.now() + 60000) {
      await renew();
      renewals++;
    }
    const n = ++count;
    const channel = n % 2 ? "feishu" : "weixin";
    const packet = taskFromMessage(
      "m" + n,
      n % 5 === 1 ? "任务：删除临时文件 " + n : "请帮我整理今日纪要 " + n,
      true,
    );
    assert.equal(packet.length, 1);
    await Promise.all([0, 1].map(() => board.importPage(channel, "demo", packet, String(n))));
    const current = (await read()).items.find((row) => row.text === packet[0].text);
    assert.ok(current);
    assert.equal(current.state, "queued");
    const id = current.id;
    const note = ("笔记" + n + " ").repeat(n % 3 ? 1 : 50) + "\n- [ ] 私人核对\n- [ ] 私人核对";
    const fields = { op: "update", id, revision: "0", notes: note, deadline: localDay(new Date()) };
    const a = await read(fields);
    const edited = a.items.find((r) => r.id === id);
    assert.equal(edited.notes, note.slice(0, 120));
    assert.deepEqual(edited.checklist, { checked: 0, total: 2 });
    assert.equal(a.dateOnly, true);
    const due = n % 2 ? new Date(Date.now() + 3600000).toISOString() : "";
    await read({ op: "update", id, revision: String(edited.revision), deadline: due }, { focus: id });
    await board.importPage(channel, "demo", packet, String(n));
    const details = await board.details("owner", id);
    assert.equal(details.notes, note);
    assert.equal(details.deadline, due);
    assert.equal(details.revision, edited.revision + 1);
    await checkNote(id, details.revision);
    const checked = note.replace(/\[ \] 私人核对$/u, "[x] 私人核对");
    assert.equal((await board.details("owner", id)).notes, checked);
    assert.equal((await hub.store.pendingForBot("agent_soak")).length, 0);
    if (n % 5 === 1) {
      await read({ op: "dispatch", id, botId: "agent_soak", revision: String(details.revision + 1) });
      const gated = (await engine.taskDetail("owner", id)).task;
      assert.equal(gated.state, "awaiting_approval");
      const review = () => read(undefined, { filter: "review" });
      const before = await review();
      assert.equal(before.reviewFilter, true);
      assert.equal(before.counts.review, 1);
      assert.equal(before.items[0].id, id);
      assert.equal(before.items[0].bot_id, "agent_soak");
      assert.deepEqual(before.items[0].checklist, { checked: 1, total: 2 });
      assert.equal((await hub.store.pendingForBot("agent_soak")).length, 0);
      await engine.approveTask("owner", id, { expectedVersion: gated.version });
      approvals++;
      const pending = await hub.store.pendingForBot("agent_soak");
      assert.equal(pending.length, 1);
      const [m] = pending;
      assert.doesNotMatch(JSON.stringify(m.blocks), /私人核对|笔记/u);
      assert.equal((await hub.store.pendingForBot("twin_soak")).length, 0);
      await hub.store.publishBotMessage("agent_soak", {
        conversationId: m.conversationId,
        replyTo: m.id,
        status: "complete",
        blocks: [{ type: "text", text: "本地测试回执 " + n }],
      });
      await hub.store.acknowledgeDelivery("agent_soak", m.id, { outcome: "completed" });
      await engine.reconcile("owner");
      const done = (await read(undefined, { focus: id })).items.find((r) => r.id === id);
      assert.equal(done.needs_acceptance, 1);
      assert.deepEqual((await review()).items.map(item => item.id), [id]);
      await engine.decideDelivery("owner", id, "accept", done.version);
      assert.equal((await review()).counts.review, 0);
      accepted++;
    } else {
      for (const done of ["yes", "no", "yes"]) {
        const result = await read({ op: "check", id, done }, { focus: id });
        assert.equal(result.items.find((r) => r.id === id).state, done === "yes" ? "done" : "queued");
      }
    }
    assert.equal((await board.details("owner", id)).notes, checked);
    if (n === 1 || n % 10 === 0) await summary("running");
    const delay = Math.min(interval * 1000, deadline - Date.now());
    if (delay > 0) await wait(delay);
  }
  await summary("complete");
} finally {
  await close();
}
