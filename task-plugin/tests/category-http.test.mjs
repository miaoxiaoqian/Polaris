import test from "node:test";
import assert from "node:assert/strict";
import { host } from "./host.mjs";

test("unified category names are literal, optional, private and independent of the returned rows", async (t) => {
  const { request, close } = await host();
  t.after(close);
  async function query(data, params = {}) {
    const response = await request(data, { view: "unified", ...params });
    assert.equal(response.status, 200);
    return response.json();
  }
  const read = (params) => query(undefined, params);
  const create = (category) => ({ op: "create", text: "准备周报", requestId: crypto.randomUUID(), category });
  assert.deepEqual((await read()).categories, []);
  const plain = await query(create());
  const blank = await query({ ...create("   "), notes: "仅备注" });
  const original = create("  all  ");
  const { createdId: id } = await query(original);
  const named = await query(create("__proto__"));
  assert.deepEqual(named.categories, ["__proto__", "all"]);
  assert.equal(named.items.length, 4);
  const uncategorized = await read({ category: "" });
  assert.deepEqual(uncategorized.items.map((row) => row.id), [blank.createdId, plain.createdId]);
  assert.ok(uncategorized.items.every((row) => !Object.hasOwn(row, "category")));
  assert.deepEqual((await read({ category: "all" })).items.map((row) => row.id), [id]);
  assert.deepEqual((await read({ category: "__proto__" })).items.map((row) => row.id), [named.createdId]);
  assert.deepEqual((await read({ category: "ALL" })).items, []);
  assert.equal((await read({ item: id })).category, "all");
  const legacy = await (await request()).json();
  assert.ok(!Object.hasOwn(legacy, "categories") && legacy.items.every((row) => !Object.hasOwn(row, "category")));

  const category = "归档 & 计划 / +?=#";
  const moved = await query({ op: "update", id, deadline: "", category, revision: "1" }, { category: "all" });
  assert.deepEqual(moved.items, []);
  assert.deepEqual(moved.categories, ["__proto__", category]);
  assert.equal((await query(original)).createdId, id);
  assert.equal((await read({ item: id })).revision, 2);
  assert.equal((await read({ category })).items[0].id, id);
  const refreshed = await read({ category: "", known: uncategorized.signature });
  assert.deepEqual(refreshed.items, uncategorized.items);
  assert.deepEqual(refreshed.categories, moved.categories);
  const { dismissed, categories } = await query({ op: "dismiss", id, revision: "2" });
  assert.deepEqual(categories, ["__proto__"]);
  const restored = await query({ op: "restore", id, revision: String(dismissed.revision) }, { category });
  assert.deepEqual(restored.categories, moved.categories);
  assert.equal(restored.items[0].id, id);
});

test("category validation checks the trimmed UTF-16 length without swallowing control characters", async (t) => {
  const { request, close } = await host();
  t.after(close);
  const limit = "🌟".repeat(16);
  const create = { op: "create", text: "准备周报", requestId: crypto.randomUUID() };
  for (const category of [limit + "a", null, 1, "x\n", "\ty", "a\u0000b", "\u0085", "a\u2028b", "\u2029", "\ud800"])
    assert.equal((await request({ ...create, category })).status, 400, JSON.stringify(category));
  const response = await request({ ...create, category: " " + limit + " " }, { view: "unified" });
  const { items: [row] } = await response.json();
  assert.equal(row.category, limit);
  const edit = { op: "update", id: row.id, category: "合法" };
  assert.equal((await request({ ...edit, revision: "1" })).status, 400);
  assert.equal((await request({ ...edit, deadline: "" })).status, 400);
  assert.equal((await request({ ...edit, deadline: "", revision: "1", category: "a\rb" })).status, 400);
  assert.equal((await (await request(undefined, { item: row.id })).json()).category, limit);
});
