// Local-only soak. Transport is injected into the real channel loops.
// No Hub server is started, credentials are synthetic and no network is used.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { HubStore } from "../../src/hub/store.ts";
import { SuperAgentEngine } from "../../src/hub/superagent/engine.ts";
import { TaskBoard } from "../../src/hub/task-panel/board.ts";
import { TaskPanelPlugin } from "../../src/hub/task-panel/plugin.ts";

const seconds = Number(process.env.SOAK_SECONDS ?? 25);
assert.ok(Number.isSafeInteger(seconds) && seconds >= 12 && seconds <= 86400);
const start = Date.now();
const end = start + seconds * 1000;
const since = Math.floor(start / 1000) - 120;
const dir = await mkdtemp(join(tmpdir(), "polaris-channel-lab-"));
const config = {
  capture: "requests",
  feishu: { appId: "cli_demo", secret: "offline", users: ["ou_demo"], chatId: "oc_demo", since },
  tasklist: { appId: "cli_demo", secret: "offline", listId: "fixture_list" },
  weixin: { bot: "bot", user: "scanner", token: "offline", base: "https://ilinkai.weixin.qq.com" },
};
const calls = { auth: 0, feishu: 0, tasklist: 0, weixin: 0 };
let failures = 0,
  cursor = "";
const errors = [],
  expected = new Map();
function remember(source, id) {
  expected.set(source + "/" + id, Date.now());
  return id;
}
function fail(status) {
  failures++;
  return new Response("simulated", { status });
}
function simulate(url, init) {
  const target = new URL(url);
  init.signal.throwIfAborted();
  if (target.pathname.includes("/auth/")) {
    calls.auth++;
    return Response.json({ code: 0, tenant_access_token: "offline", expire: 450 });
  }
  if (target.pathname.endsWith("/messages")) {
    const n = ++calls.feishu;
    assert.equal(target.searchParams.get("container_id"), config.feishu.chatId);
    assert.ok(Number(target.searchParams.get("start_time")) >= since);
    if (n % 19 === 1) return fail(401);
    const msg = {
      message_id: remember("feishu", "fs" + n),
      chat_id: "oc_demo",
      msg_type: "text",
      create_time: String(Number(target.searchParams.get("end_time")) * 1000 - 500),
      sender: { id: "ou_demo", sender_type: "user" },
      body: { content: JSON.stringify({ text: "请帮我明早九点前整理资料 " + n }) },
    };
    const items = [
      msg,
      msg,
      { ...msg, message_id: "bad-actor", sender: { id: "ou_other", sender_type: "user" } },
      { ...msg, message_id: "old", create_time: String(since * 1000 - 1) },
    ];
    return Response.json({ code: 0, data: { items, has_more: false } });
  }
  if (target.pathname.endsWith("/tasks")) {
    const n = ++calls.tasklist;
    if (n % 13 === 1) return fail(429);
    const item = {
      guid: remember("tasklist", "list" + n),
      summary: "检查材料 " + n,
      description: "仅供本人查阅",
    };
    return Response.json({
      code: 0,
      data: { items: [item, item, { ...item, guid: "closed", completed_at: "1000" }], has_more: false },
    });
  }
  assert.equal(target.pathname, "/ilink/bot/getupdates");
  const n = ++calls.weixin;
  assert.equal(JSON.parse(init.body).get_updates_buf, cursor);
  if (n % 31 === 2) return fail(503);
  cursor = String(n);
  const msg = {
    message_type: 1,
    message_id: remember("weixin", "wx" + n),
    from_user_id: "scanner",
    item_list: [{ type: 1, text_item: { text: "待办：检查本周反馈 " + n } }],
  };
  return Response.json({
    ret: 0,
    get_updates_buf: cursor,
    msgs: [
      msg,
      msg,
      { ...msg, message_id: "group", group_id: "other" },
      { ...msg, message_id: "peer", from_user_id: "someone" },
    ],
  });
}

const store = await HubStore.open(dir);
const engine = new SuperAgentEngine(store, { hostId: "lab" });
const board = new TaskBoard(store, engine);
const plugin = new TaskPanelPlugin(board, dir, async (url, init) => {
  if (url.endsWith("/getupdates")) await wait(1500, undefined, { signal: init.signal });
  // Allow writes already issued at the boundary to settle before closing.
  if (Date.now() >= end - 1000) await wait(2000, undefined, { signal: init.signal });
  try {
    return simulate(url, init);
  } catch (error) {
    if (!init.signal.aborted) errors.push(error);
    throw error;
  }
});
async function inspect(final) {
  if (errors.length) throw errors[0];
  const page = await plugin.read("owner", {});
  assert.equal(page.capture, "requests");
  assert.equal(page.receiptError, false);
  const db = store.db;
  const rows = await db.serial(() =>
    db.all(`SELECT source||'/'||external_id AS name,state,d.notes,d.deadline
            FROM task_plugin_items i LEFT JOIN task_plugin_details d
            ON i.owner_id=d.owner_id AND i.id=d.task_id`),
  );
  const ids = new Set(rows.map((row) => row.name));
  assert.equal(ids.size, rows.length);
  for (const row of rows) {
    assert.equal(row.state, "queued");
    assert.ok(expected.has(row.name), row.name);
    if (row.name.startsWith("tasklist/")) assert.equal(row.notes, "仅供本人查阅");
    if (row.name.startsWith("feishu/")) assert.ok(row.deadline?.endsWith("Z"));
  }
  for (const [name, at] of expected) {
    if (final || at < Date.now() - 10000) assert.ok(ids.has(name), name);
  }
  if (final) {
    for (const source of ["weixin", "feishu", "tasklist"])
      assert.ok(rows.some((row) => row.name.startsWith(source + "/")));
    assert.equal(
      (await db.serial(() => db.get("SELECT count(*) AS total FROM sa_execution_attempts"))).total,
      0,
    );
  }
  global.gc?.();
  console.log(
    JSON.stringify({
      phase: final ? "complete" : "running",
      time: new Date().toISOString(),
      seconds: Math.round((Date.now() - start) / 1000),
      calls,
      failures,
      received: ids.size,
      expected: expected.size,
      heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
    }),
  );
}
try {
  await engine.init();
  await writeFile(join(dir, "task-channels.json"), JSON.stringify(config), { mode: 0o600 });
  await plugin.start();
  let reportIn = 10000;
  while (Date.now() < end) {
    await wait(Math.min(reportIn, end - Date.now()));
    if (Date.now() < end) await inspect(false);
    reportIn = 300000;
  }
  await plugin.close();
  await inspect(true);
} finally {
  await plugin.close();
  await store.db.close();
  await rm(dir, { recursive: true, force: true });
}
