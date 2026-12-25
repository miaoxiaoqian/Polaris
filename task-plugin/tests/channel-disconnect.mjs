// Manual loopback regression. A real HTTP server cuts an inbound body and an
// outbound acknowledgment. All credentials, requests and transcripts are fixtures.
import test from "node:test";
import http from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubStore } from "../../src/hub/store.ts";
import { SuperAgentEngine } from "../../src/hub/superagent/engine.ts";
import { TaskBoard } from "../../src/hub/task-panel/board.ts";
import { TaskPanelPlugin } from "../../src/hub/task-panel/plugin.ts";
import { saveConfig } from "../config.mjs";

test(
  "disconnected polls resume on the original page and an unconfirmed post is not replayed",
  { timeout: 45000 },
  async (t) => {
    const start = Date.now(),
      dir = await mkdtemp(join(tmpdir(), "polaris-offline-wire-"));
    const app = { appId: "cli_demo", secret: "fixture-only" };
    const config = {
      capture: "requests",
      feishu: { ...app, users: ["ou_demo"], chatId: "oc_demo", since: Math.floor(start / 1000) - 300 },
      tasklist: { ...app, listId: "fixture_list" },
      weixin: {
        bot: "fixture_bot@im.bot",
        user: "fixture_user@im.wechat",
        base: "https://ilinkai.weixin.qq.com",
        token: "fixture-only",
        mobile: { agents: [], mode: "tasks", notify: false, voice: false, sinceMs: start - 15000 },
      },
    };
    const trace = [],
      errors = [],
      hits = { auth: 0, weixin: 0, feishu: 0, tasklist: 0, reply: 0 };
    const elapsed = () => Date.now() - start;
    const mark = (event) => trace.push({ event, ms: elapsed() });
    let priorGrant, failedQuery;
    const server = http.createServer(async (req, res) => {
      try {
        assert.equal(req.socket.remoteAddress, "127.0.0.1");
        const url = new URL(req.url, "http://test.invalid");
        let body = "";
        for await (const c of req) body += c;
        const send = (data, status = 200, headers = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(data));
        };
        const ok = (data) => send({ code: 0, data });
        if (url.pathname.includes("/auth/"))
          return send({ code: 0, tenant_access_token: "fixture-" + ++hits.auth, expire: 3600 });
        if (url.pathname.endsWith("/messages")) {
          const n = ++hits.feishu;
          if (n === 1) priorGrant = req.headers.authorization;
          if (n === 2) {
            assert.equal(url.searchParams.get("page_token"), "more");
            failedQuery = url.search;
            mark("feishu_rejected_cached");
            return send({ code: 99991663 }, 400);
          }
          if (n === 3) {
            assert.equal(url.search, failedQuery);
            assert.notEqual(req.headers.authorization, priorGrant);
            mark("feishu_renewed_same_page");
          }
          const id = n === 1 ? "fs_before" : "fs_after";
          const item = {
            message_id: id,
            chat_id: "oc_demo",
            msg_type: "text",
            create_time: String(Number(url.searchParams.get("end_time")) * 1000 - 500),
            sender: { id: "ou_demo", sender_type: "user" },
            body: { content: JSON.stringify({ text: "任务：检查资料 " + id }) },
          };
          return ok({ items: [item, item], has_more: n === 1, page_token: n === 1 ? "more" : undefined });
        }
        if (url.pathname.endsWith("/tasks")) {
          if (++hits.tasklist === 1) {
            mark("throttle");
            return send({ code: 99991400 }, 400, { "x-ogw-ratelimit-reset": "7" });
          }
          mark("tasks_resumed");
          const item = { guid: "same-item", summary: "核对手机布局" };
          return ok({ items: [item, item], has_more: false });
        }
        if (url.pathname.endsWith("/getupdates")) {
          const n = ++hits.weixin;
          const previous = JSON.parse(body).get_updates_buf;
          if (n <= 3) assert.equal(previous, "");
          else assert.equal(previous, "next");
          if (n === 1) {
            mark("cut_read");
            res.writeHead(200, { "content-type": "application/json", "content-length": "441" });
            res.write('{"ret":0,"get_updates_buf":"bad-cursor",');
            await pause(30);
            return res.destroy();
          }
          if (n === 2) {
            mark("service_unavailable");
            return send({}, 503, { "retry-after": "12" });
          }
          if (n === 3) mark("weixin_resumed");
          const item = {
            message_id: "wx_once",
            message_type: 1,
            message_state: 2,
            create_time_ms: start,
            from_user_id: config.weixin.user,
            to_user_id: config.weixin.bot,
            context_token: "fixture-only",
            item_list: [{ type: 3, voice_item: { text: "帮我记一下，明天下午三点前交周报" } }],
          };
          return send({ ret: 0, get_updates_buf: "next", msgs: [item, item] });
        }
        if (url.pathname.endsWith("/sendmessage")) {
          hits.reply++;
          assert.equal(JSON.parse(body).msg.to_user_id, config.weixin.user);
          mark("cut_after_outbound_post");
          return res.destroy();
        }
        throw Error("Unexpected request path");
      } catch (e) {
        errors.push(e);
        res.destroy();
      }
    });
    let store, plugin;
    t.after(async () => {
      try {
        await plugin?.close();
      } finally {
        server.close();
        server.closeAllConnections();
        try {
          await store?.db.close();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const root = "http://127.0.0.1:" + server.address().port;
    store = await HubStore.open(dir);
    const engine = new SuperAgentEngine(store, { hostId: "wire-isolated" });
    const board = new TaskBoard(store, engine);
    // Pin every request to the temporary server, including retries.
    plugin = new TaskPanelPlugin(board, dir, (url, init) => {
      const u = new URL(url);
      assert.ok(["open.feishu.cn", "ilinkai.weixin.qq.com"].includes(u.hostname));
      return fetch(root + u.pathname + u.search, { ...init, redirect: "error" });
    });

    await engine.init();
    await saveConfig(dir, config);
    await plugin.start();
    const until = start + 35000;
    while (Date.now() < until && hits.weixin < 6) {
      if (errors.length) throw errors[0];
      await pause(100);
    }
    await pause(200);
    const data = await plugin.read("owner", {});
    assert.deepEqual(errors, []);
    assert.ok(hits.weixin >= 6);
    assert.equal(hits.reply, 1);
    assert.equal(hits.auth, 3);
    assert.equal(data.items.length, 4);
    assert.equal(new Set(data.items.map((r) => r.id)).size, 4);
    assert.deepEqual(data.items.map((r) => r.source).sort(), ["feishu", "feishu", "tasklist", "weixin"]);
    assert.ok(data.items.find((i) => i.source === "weixin").deadline);
    assert.ok(Object.values(data.channels).every((s) => s === "已连接"));
    assert.equal(data.mobile.issues.weixin, "回信未确认，请先核对任务或会话");
    const time = (name) => trace.find((t) => t.event === name).ms;
    assert.ok(time("tasks_resumed") - time("throttle") >= 6950);
    assert.ok(time("service_unavailable") - time("cut_read") >= 4950);
    assert.ok(time("weixin_resumed") - time("service_unavailable") >= 11950);
    const posted = (await store.db.serial(() => store.db.get("SELECT COUNT(*) n FROM sa_execution_attempts")))
      .n;
    assert.equal(posted, 0);
    t.diagnostic(JSON.stringify({ hits, trace, unique: data.items.length, posted, replyConfirmed: false }));
  },
);
