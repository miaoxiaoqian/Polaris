// Repeat the private-channel and paired-page workflow against one fresh test
// database. Inbound envelopes are synthetic. No accounts or media are used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { host } from "./host.mjs";
import { MobileBridge } from "../../src/hub/task-panel/mobile.ts";
const { hub, request, url, session, renew, close } = await host();
const board = hub.taskPanel.board,
  signal = new AbortController().signal;
const never = () => assert.fail("unplanned provider/agent request");
const bridge = new MobileBridge(board, { transcribe: never, synthesize: never });
const mobile = { sinceMs: Date.now() - 1000, agents: [], mode: "tasks", notify: true, voice: false };
const stats = {
  requests: 0,
  replays: 0,
  created: 0,
  completed: 0,
  lostChannelReplies: 0,
  lostWebReplies: 0,
  checkedConflicts: 0,
  rejectedStale: 0,
  webDuplicates: 0,
  renewals: 0,
};
const hist = [];
// Simulate the authorized private message handoff, with no third-party network.
async function channel(source, i) {
  const scope = "qa-" + source,
    c = "c" + source + i,
    d = "d" + source + i,
    title = source + " task " + i;
  const out = [];
  const deliver = async (text, fault = false, again = false) => {
    const msg = {
      id: randomUUID(),
      text,
      sentAt: Date.now(),
      reply: async (value, signal, notice) => {
        assert(!notice);
        if (fault) {
          stats.lostChannelReplies++;
          throw Error("offline");
        }
        out.push(value);
      },
    };
    const before = out.length;
    const run = () => bridge.deliver(source, scope, mobile, msg, false, signal);
    const start = performance.now();
    if (again) {
      await Promise.all([run(), run(), run()]);
      stats.replays += 2;
    } else await run();
    hist.push(performance.now() - start);
    stats.requests++;
    assert.equal(out.length, before + (fault ? 0 : 1));
    return out.at(-1);
  };
  assert.match(await deliver("任务：【" + c + "】" + title, false, true), /已记入/);
  stats.created++;
  assert.ok((await deliver("待办 " + c)).includes(title));
  assert.match(await deliver("分类 1 " + d), /已移至/);
  assert.match(await deliver("改期 1 后天 15:00"), /已改到/);
  if (i % 5 === 0) {
    await deliver("待办", true, true);
    assert.match(await deliver("完成 1"), /编号已失效/);
    stats.rejectedStale++;
    assert.ok((await deliver("待办 " + d)).includes(title));
  }
  if (i % 7 === 0) {
    const one = (await board.read("owner", { category: d })).items;
    assert.equal(one.length, 1);
    const [r] = one;
    await board.act(
      "owner",
      { op: "update", id: r.id, revision: String(r.revision), deadline: r.deadline, notes: "仅限桌面内容" },
      async () => {},
    );
    assert.match(await deliver("完成 1"), /已有变化/);
    stats.checkedConflicts++;
    const response = await deliver("待办 " + d);
    assert.ok(response.includes(title) && !response.includes("仅限桌面内容"));
  }
  assert.ok((await deliver("完成 1", false, true)).includes("已完成「" + title + "」"));
  stats.completed++;
}
// The third client uses the real loopback HTTP API, including session rotation.
const webSession = randomUUID();
let previous;
async function browser(i) {
  const category = "page" + i,
    title = "browser task " + i;
  const send = async (text, lost = false, duplicate = false) => {
    const id = randomUUID();
    const post = () =>
      fetch(url + "/talk", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        body: JSON.stringify({ session: webSession, id, previous, text }),
      });
    const t = performance.now();
    const res = await post();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const result = await res.json();
    stats.requests++;
    hist.push(performance.now() - t);
    if (duplicate) {
      const repeated = await post();
      assert.equal(repeated.status, 409);
      await repeated.arrayBuffer();
      stats.webDuplicates++;
    }
    if (lost) stats.lostWebReplies++;
    else previous = id;
    return result.text;
  };
  assert.match(await send("任务：【" + category + "】" + title, false, true), /已记入/);
  stats.created++;
  assert.ok((await send("待办 " + category)).includes(title));
  if (i % 4 === 0) {
    await send("待办", true);
    assert.match(await send("完成 1"), /编号已失效/);
    stats.rejectedStale++;
    assert.ok((await send("待办 " + category)).includes(title));
  }
  assert.match(await send("改期第一条到明天上午十点"), /已改到/);
  assert.ok((await send("完成 1?", false, true)).includes(title));
  assert.ok((await send("完成 1")).includes("已完成「" + title + "」"));
  stats.completed++;
}
try {
  for (let i = 1; i <= 120; i++) {
    await Promise.all([channel("feishu", i), channel("weixin", i), browser(i)]);
    await bridge.notify(signal);
    if (i % 30 === 0) {
      const db = hub.store.db;
      const [items, attempts, seen] = await db.serial(() =>
        Promise.all([
          db.get("SELECT count(*) AS n FROM task_plugin_items WHERE state='checked'"),
          db.get("SELECT count(*) AS n FROM deliveries"),
          db.get("SELECT count(*) AS n FROM task_plugin_mobile_seen"),
        ]),
      );
      assert.equal(items.n, i * 3);
      assert.equal(attempts.n, 0);
      assert.equal(seen.n, stats.requests);
      await renew();
      stats.renewals++;
      console.log(JSON.stringify({ round: i, completed: items.n, uniqueRequests: seen.n }));
    }
  }
  // Check the second page beyond the 300-item desktop cutoff.
  const res = await request(null, { view: "unified", filter: "closed", page: "1" });
  assert.equal(res.status, 200);
  const last = await res.json();
  assert.equal(last.items.length, 60);
  assert.equal(stats.created, 360);
  assert.equal(stats.created, stats.completed);
  assert.equal(stats.lostChannelReplies + stats.lostWebReplies, stats.rejectedStale);
  assert.equal(stats.checkedConflicts, 34);
  hist.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      ...stats,
      medianMs: Math.round(hist[Math.floor(hist.length / 2)]),
      p95Ms: Math.round(hist[Math.floor(0.95 * hist.length)]),
    }),
  );
} finally {
  await close();
}
