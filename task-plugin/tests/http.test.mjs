import test from "node:test";
import assert from "node:assert/strict";
import { host } from "./host.mjs";
test("paired HTTP owner, no unauthenticated access or implicit execution", async (t) => {
  const { request, url, close } = await host();
  t.after(close);
  assert.equal((await fetch(url)).status, 401);
  const r = await request();
  assert.equal(r.status, 200);
  const first = await r.json();
  assert.deepEqual(first.items, []);
  assert.equal(first.channels.feishu, "未配置");
  const create = { op: "create", text: "核对编译日志", requestId: crypto.randomUUID() };
  assert.equal((await request({ ...create, botId: "unknown" })).status, 400);
  const result = await request(create);
  assert.equal(result.status, 200);
  const i = (await (await request()).json()).items[0];
  assert.equal(i.state, "queued");
  assert.equal(i.text, create.text);
  assert.equal((await request({ op: "dismiss", id: i.id })).status, 200);
  assert.equal((await (await request()).json()).items.length, 0);
});

test("unchanged paired boards send a small response and invalidate on owner edits", async (t) => {
  const { request, close } = await host();
  t.after(close);
  const unified = { view: "unified" };
  const before = await (await request(undefined, unified)).json();
  assert.ok(before.signature);
  const cached = { ...unified, known: before.signature };
  const same = await (await request(undefined, cached)).json();
  assert.equal(same.unchanged, true);
  assert.equal(same.items, undefined);
  const create = { op: "create", text: "同名任务", requestId: crypto.randomUUID(), notes: "a".repeat(900) };
  const created = await (await request(create, cached)).json();
  const second = await (await request({ ...create, requestId: crypto.randomUUID() }, cached)).json();
  assert.notEqual(created.createdId, second.createdId);
  const updated = await (await request(undefined, cached)).json();
  assert.equal(updated.items.length, 2);
  assert.notEqual(updated.signature, before.signature);
  assert.equal(updated.items[0].notes.length, 120);
  const full = await (await request(undefined, { item: created.createdId })).json();
  assert.equal(full.notes, create.notes);
  assert.equal(
    (await request({ op: "update", id: created.createdId, deadline: "", notes: "编写周报", revision: "0" }))
      .status,
    409,
  );
  assert.equal(
    (await request({ op: "update", id: created.createdId, deadline: "", notes: "编写周报", revision: "1" }))
      .status,
    200,
  );
  const search = await (await request(undefined, { ...cached, q: "周报" })).json();
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].id, created.createdId);
});
