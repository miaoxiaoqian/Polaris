import test from "node:test";
import assert from "node:assert/strict";
import { Feishu, Weixin, configSchema } from "../../src/hub/task-panel/channels.ts";
import { ChannelRetry, pollDelay } from "../../src/hub/task-panel/channel-retry.ts";
const signal = new AbortController().signal;
test("offline transport contract: Feishu fixed pagination window, no double-page drift", async () => {
  const queries = [];
  const f = new Feishu(
    { appId: "cli_test", secret: "test", chatId: "oc_test", users: ["ou_1"], since: 1700000000 },
    async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.equal(new URL(url).origin, "https://open.feishu.cn");
      if (init.method === "POST")
        return Response.json({ code: 0, tenant_access_token: "offline", expire: 7200 });
      queries.push(new URL(url).searchParams);
      assert.equal(init.headers.Authorization, "Bearer offline");
      return Response.json({
        code: 0,
        data: { items: [], has_more: queries.length === 1, page_token: "part2" },
      });
    },
  );
  const first = await f.poll(undefined, signal);
  const second = await f.poll(first.pos, signal);
  assert.equal(queries[0].get("end_time"), queries[1].get("end_time"));
  assert.equal(queries[1].get("page_token"), "part2");
  assert.ok(second.pos !== first.pos);
});
test("offline transport contract: iLink expiry does not advance cursor, off-domain token destination refused", async () => {
  const config = { user: "u", bot: "b", token: "offline", base: "https://ilinkai.weixin.qq.com" };
  assert.equal(
    configSchema.safeParse({ weixin: { ...config, base: "https://ilinkai.weixin.qq.com.example.org" } })
      .success,
    false,
  );
  const w = new Weixin(config, async (url, init) => {
    assert.equal(init.redirect, "error");
    assert.equal(JSON.parse(init.body).get_updates_buf, "cursor");
    return Response.json({ ret: -14, get_updates_buf: "untrusted" });
  });
  await assert.rejects(w.poll("cursor", signal), /expired/);
});
test("Feishu Tasks v2: only open summaries from configured tasklist and page", async () => {
  const conf = { appId: "cli_demo", secret: "fixture", listId: "12345678-1234-4000-9800-123456789abc" };
  assert.ok(configSchema.safeParse({ tasklist: conf }).success);
  const c = new Feishu(conf, async (url, init) => {
    if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture" });
    const target = new URL(url);
    assert.equal(target.pathname, `/open-apis/task/v2/tasklists/${conf.listId}/tasks`);
    assert.equal(target.searchParams.get("completed"), "false");
    assert.equal(target.searchParams.get("page_token"), "p2");
    return Response.json({
      code: 0,
      data: {
        has_more: false,
        items: [
          { guid: "one", summary: "第一项", completed_at: "0" },
          { guid: "old", summary: "已结束", completed_at: "500" },
        ],
      },
    });
  });
  const page = await c.poll("p2", signal);
  assert.equal(c.kind, "tasklist");
  assert.deepEqual(page.items, [{ id: "one", text: "第一项" }]);
  assert.equal(page.pos, "");
});

test("an HTTP auth failure refreshes the Feishu token without skipping the failed page", async () => {
  const requests = [];
  let count = 0;
  const list = new Feishu(
    { appId: "cli_demo", secret: "offline", listId: "fixture_list" },
    async (url, init) => {
      if (init.method === "POST")
        return Response.json({ code: 0, tenant_access_token: "fixture-" + ++count });
      requests.push([new URL(url).searchParams.get("page_token"), init.headers.Authorization]);
      if (count === 1) return new Response("no access", { status: 401 });
      return Response.json({
        code: 0,
        data: {
          has_more: false,
          items: [
            {
              guid: "t",
              summary: "整理会议资料",
              description: "准备三份",
              due: { timestamp: "1885550400000", is_all_day: false },
            },
            {
              guid: "d",
              summary: "月底统计",
              due: { timestamp: String(new Date(2029, 2, 31).getTime()), is_all_day: true },
            },
          ],
        },
      });
    },
  );
  await assert.rejects(list.poll("same", signal), /expired/);
  const data = await list.poll("same", signal);
  assert.deepEqual(requests, [
    ["same", "Bearer fixture-1"],
    ["same", "Bearer fixture-2"],
  ]);
  assert.deepEqual(data.items, [
    { id: "t", text: "整理会议资料", notes: "准备三份", deadline: new Date(1885550400000).toISOString() },
    { id: "d", text: "月底统计", deadline: "2029-03-31" },
  ]);
  for (const [status, message] of [
    [401, "expired"],
    [403, "permissions"],
    [429, "rate_limit"],
    [503, "request_failed"],
  ]) {
    const wx = new Weixin(
      { user: "u", bot: "b", token: "offline", base: "https://ilinkai.weixin.qq.com" },
      async () => new Response("offline", { status }),
    );
    await assert.rejects(wx.poll("same", signal), new RegExp(message));
  }
});

test("Feishu reconfiguration discards older windows and ignores pre-authorization messages", async () => {
  const since = 1701000000;
  const config = { appId: "cli_test", secret: "offline", chatId: "oc_test", users: ["ou_1"], since };
  const msg = {
    msg_type: "text",
    chat_id: config.chatId,
    sender: { id: "ou_1", sender_type: "user" },
    body: { content: JSON.stringify({ text: "待办：核对文件" }) },
  };
  const requests = [];
  const transport = async (url, init) => {
    if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture" });
    requests.push(new URL(url).searchParams);
    return Response.json({
      code: 0,
      data: {
        items: [
          { ...msg, message_id: "om_expired", create_time: String(since * 1000 - 1) },
          { ...msg, message_id: "om_unknown" },
          { ...msg, message_id: "om_new", create_time: String(since * 1000) },
        ],
        has_more: false,
      },
    });
  };
  const old = JSON.stringify({ start: since - 86400, end: since + 1, page: "expired" });
  const page = await new Feishu(config, transport).poll(old, signal);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].get("start_time"), String(since));
  assert.equal(requests[0].has("page_token"), false);
  assert.deepEqual(page.items, [{ id: "om_new", text: "核对文件" }]);
  const fresh = Math.floor(Date.now() / 1000) + 60;
  const wait = await new Feishu({ ...config, since: fresh }, transport).poll(old, signal);
  assert.deepEqual(JSON.parse(wait.pos), { start: fresh });
  assert.equal(requests.length, 1);
});

const taskList = { appId: "cli_test", secret: "offline", listId: "fixture_list" };
const emptyPage = () => Response.json({ code: 0, data: { items: [], has_more: false } });

test("backoff respects valid server windows and ignores malformed values", () => {
  const delay = (headers) => pollDelay(5000, new ChannelRetry("rate_limit", new Headers(headers)));
  assert.equal(delay({ "retry-after": "1" }), 5000);
  assert.equal(delay({ "retry-after": "19", "x-ogw-ratelimit-reset": "6" }), 19000);
  assert.equal(delay({ "retry-after": "-5", "x-ogw-ratelimit-reset": "NaN" }), 5000);
  assert.equal(delay({ "retry-after": "9999999999" }), 86400000);
  const dateDelay = delay({ "retry-after": new Date(Date.now() + 120000).toUTCString() });
  assert.ok(dateDelay > 115000 && dateDelay <= 120000);
  assert.equal(pollDelay(20000, Error("offline")), 20000);
});

test("a Weixin outage retains the cursor, observes Retry-After and never replays a message", async () => {
  let calls = 0;
  const wx = new Weixin(
    { user: "u", bot: "b", token: "offline", base: "https://ilinkai.weixin.qq.com" },
    async (url, init) => {
      assert.equal(new URL(url).pathname, "/ilink/bot/getupdates");
      assert.equal(JSON.parse(init.body).get_updates_buf, "saved");
      if (++calls === 1)
        return new Response("private diagnostic", { status: 503, headers: { "retry-after": "31" } });
      return Response.json({ ret: 0, get_updates_buf: "next", msgs: [] });
    },
  );
  await assert.rejects(
    wx.poll("saved", signal),
    (e) => e.message === "request_failed" && pollDelay(5000, e) === 31000,
  );
  assert.equal(calls, 1);
  assert.equal((await wx.poll("saved", signal)).pos, "next");
  assert.equal(calls, 2);
});

test(
  "revoking a channel cancels an incomplete response, oversized errors never trigger credential refresh",
  { timeout: 3000 },
  async () => {
    for (const large of [true, false]) {
      const controller = new AbortController();
      let cancelled = false,
        grants = 0;
      const list = new Feishu(taskList, async (url, init) => {
        if (init.method === "POST")
          return Response.json({ code: 0, tenant_access_token: "fixture-" + ++grants });
        return new Response(
          new ReadableStream({
            start(stream) {
              if (large) stream.enqueue(new Uint8Array(65537));
              else setTimeout(() => controller.abort(new Error("cancelled")), 25);
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 400 },
        );
      });
      await assert.rejects(
        list.poll("same", controller.signal),
        (e) => e.message === (large ? "response_size" : "cancelled"),
      );
      assert.equal(cancelled, true);
      assert.equal(grants, 1);
    }
  },
);

test("a service error inside an HTTP 200 is not an authorization failure", async () => {
  let grants = 0;
  let reads = 0;
  const list = new Feishu(taskList, async (url, init) => {
    if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture-" + ++grants });
    if (++reads === 1) return Response.json({ code: 105001, msg: "private diagnostic" });
    return emptyPage();
  });
  await assert.rejects(list.poll("same", signal), (error) => error.message === "request_failed");
  await list.poll("same", signal);
  assert.equal(grants, 1);
});

test("a cached Feishu token can be renewed once without advancing the cursor or dropping a page", async () => {
  for (const [status, code] of [
    [400, 99991663],
    [400, 99991665],
    [200, 99991663],
    [401, 0],
  ]) {
    let auth = 0;
    const pages = [];
    const list = new Feishu(taskList, async (url, init) => {
      if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture-" + ++auth });
      pages.push([new URL(url).searchParams.get("page_token"), init.headers.Authorization]);
      if (pages.length === 1) return emptyPage();
      if (auth === 1) return Response.json({ code, msg: "private diagnostic" }, { status });
      return Response.json({
        code: 0,
        data: { items: [{ guid: "kept", summary: "检查附件" }], has_more: false },
      });
    });
    await list.poll("before", signal);
    const result = await list.poll("after", signal);
    assert.equal(auth, 2);
    assert.deepEqual(pages, [
      ["before", "Bearer fixture-1"],
      ["after", "Bearer fixture-1"],
      ["after", "Bearer fixture-2"],
    ]);
    assert.deepEqual(result.items, [{ id: "kept", text: "检查附件" }]);
  }
});

test("failed refresh, explicit permission denial and cancellation cannot start unbounded retries", async () => {
  for (const [code, abort, problem, expected] of [
    [99991665, false, "expired", 2],
    [99991672, false, "permissions", 1],
    [99991663, true, "cancelled", 1],
  ]) {
    const controller = new AbortController();
    let auth = 0,
      reads = 0;
    const list = new Feishu(taskList, async (url, init) => {
      if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture-" + ++auth });
      if (++reads === 1) return emptyPage();
      if (abort) controller.abort(new Error("cancelled"));
      return Response.json({ code, msg: "private diagnostic" }, { status: 400 });
    });
    await list.poll("before", controller.signal);
    await assert.rejects(list.poll("after", controller.signal), (error) => error.message === problem);
    assert.equal(auth, expected);
    assert.equal(reads, expected + 1);
  }
});

test("rate limits retain the token, the failed page and the server wait without disclosing errors", async () => {
  for (const status of [429, 400, 200]) {
    let auth = 0,
      reads = 0;
    const list = new Feishu(taskList, async (url, init) => {
      if (init.method === "POST") return Response.json({ code: 0, tenant_access_token: "fixture-" + ++auth });
      assert.equal(new URL(url).searchParams.get("page_token"), "unchanged");
      if (++reads === 2)
        return Response.json(
          { code: 99991400, msg: "private diagnostic" },
          { status, headers: { "x-ogw-ratelimit-reset": "52" } },
        );
      return emptyPage();
    });
    await list.poll("unchanged", signal);
    await assert.rejects(
      list.poll("unchanged", signal),
      (error) => error.message === "rate_limit" && error.retryAfterMs === 52000,
    );
    await list.poll("unchanged", signal);
    assert.equal(auth, 1);
    assert.equal(reads, 3);
  }
});
