import test from "node:test";
import assert from "node:assert/strict";
import { Feishu, Weixin, configSchema } from "../../src/hub/task-panel/channels.ts";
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
