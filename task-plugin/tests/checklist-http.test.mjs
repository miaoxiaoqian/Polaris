import test from "node:test";
import assert from "node:assert/strict";
import { host } from "./host.mjs";

async function setup(t, notes, extras = {}) {
  const { hub, request, close, url, session } = await host();
  t.after(close);
  const view = { view: "unified" };
  const read = async (args = {}) => (await request(undefined, { ...view, ...args })).json();
  const task = { op: "create", requestId: crypto.randomUUID(), text: "采购", deadline: "2030-05-01",
    category: "生活", criteria: "数量准确", notes, ...extras };
  const first = await (await request(task, view)).json();
  const id = first.createdId;
  const mark = (patch = {}, token = session.token) => fetch(url + "/checklist", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ id, revision: 1, item: 2, done: true, ...patch }),
  });
  return { read, mark, task, request, hub, session, id, first, url, detail: () => read({ item: id }) };
}

test("a compact checklist write changes one private marker and preserves the task, search and deadline", async (t) => {
  const notes = "🌟".repeat(130) + "\r\n- [ ] 私人内容\r\n- [ ] 私人内容\r\n- [X] 最后一项";
  const { first, mark, task, read, request, id, hub, detail } = await setup(t, notes);
  assert.deepEqual(first.items[0].checklist, { checked: 1, total: 3 });
  assert.equal([...first.items[0].notes].length, 120);
  assert.doesNotMatch(JSON.stringify(first), /私人内容|最后一项/);
  assert.equal(first.items[0].more_notes, 1);
  const before = await read({ q: "私人内容" });
  const resp = await mark();
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get("cache-control"), "no-store");
  const body = await resp.text();
  assert.ok(Buffer.byteLength(body) < 192);
  assert.deepEqual(JSON.parse(body), { id, revision: 2, item: 2, done: true, checked: 2, total: 3 });
  const changed = await read({ known: before.signature, q: "私人内容" });
  assert.notEqual(changed.signature, before.signature);
  assert.equal(changed.items.length, 1);
  assert.deepEqual(changed.items[0].checklist, { checked: 2, total: 3 });
  assert.equal(changed.items[0].state, "queued");
  assert.equal((await detail()).notes, notes.replace("\r\n- [ ] 私人内容\r\n- [X]", "\r\n- [x] 私人内容\r\n- [X]"));
  assert.equal((await mark()).status, 409);
  assert.equal((await (await mark({ revision: 2 })).json()).revision, 2);
  assert.equal((await (await mark({ revision: 2, item: 1 })).json()).checked, 3);
  assert.equal((await read()).items[0].state, "queued");
  assert.equal((await request(task)).status, 200);
  assert.equal((await (await mark({ revision: 3, item: 1, done: false })).json()).revision, 4);
  assert.equal((await (await mark({ revision: 4, done: false })).json()).revision, 5);
  assert.deepEqual(await detail(), {
    id, text: task.text, criteria: task.criteria, category: task.category,
    deadline: task.deadline, notes, revision: 5,
  });
  assert.equal((await hub.store.db.get("SELECT COUNT(*) n FROM sa_tasks")).n, 0);
  const phone = await hub.taskPanel.board.read("owner", { mobile: true });
  assert.equal("notes" in phone.items[0], false);
  assert.equal("checklist" in phone.items[0], false);
  assert.equal("checklist" in (await (await request()).json()).items[0], false);
});

test("full notes never leave a paged result, including when the preview ends inside an example", async (t) => {
  const notes = "开头\n~~~\n- [x] 代码示例\n" + "前文".repeat(100) +
    "\n~~~\n- [ ] 只在末尾\n- [x] 已选";
  const { first, hub, read, id, mark } = await setup(t, notes);
  assert.deepEqual(first.items[0].checklist, { checked: 1, total: 2 });
  await hub.store.db.run(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<300)
    INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
    SELECT 'old_'||i,'owner','manual','test',i,'旧任务',i FROM seq`);
  await hub.store.db.run(`INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision)
    SELECT owner_id,id,'- [ ] 样例','2029-05-01',1 FROM task_plugin_items WHERE scope='test'`);
  const firstPage = await read();
  assert.equal(firstPage.items.length, 300);
  assert.ok(firstPage.items.every(r => r.id !== id && r.checklist.checked === 0 && r.checklist.total === 1));
  for (const query of [{ page: 1 }, { q: "只在末尾" }, { focus: id }]) {
    const page = await read(query);
    assert.deepEqual(page.items.find(r => r.id === id).checklist, { checked: 1, total: 2 });
    assert.doesNotMatch(JSON.stringify(page), /只在末尾|已选|checklist_source/);
  }
  assert.equal((await mark({ item: 1 })).status, 200);
  assert.deepEqual((await read({ page: 1 })).items[0].checklist, { checked: 2, total: 2 });
});

test("a stale checklist cannot mark a different row after reordering, completion or removal", async (t) => {
  const { id, mark, request, detail, read } = await setup(t, "- [ ] 甲\n- [ ] 乙");
  const pair = await Promise.all([mark(), mark({ item: 1 })]);
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
  const replace = async (revision, notes) => {
    const r = await request({ op: "update", id, revision: String(revision), notes, deadline: "" });
    assert.equal(r.status, 200);
  };
  await replace(2, "- [ ] 乙\n- [ ] 甲");
  assert.equal((await mark({ revision: 2 })).status, 409);
  assert.equal((await detail()).notes, "- [ ] 乙\n- [ ] 甲");
  assert.equal((await request({ op: "check", id, done: "yes", revision: "3" })).status, 200);
  assert.equal((await mark({ revision: 3 })).status, 409);
  assert.equal((await read()).items[0].state, "done");
  assert.equal((await request({ op: "check", id, done: "no", revision: "4" })).status, 200);
  await replace(5, "只有正文");
  assert.equal((await mark({ revision: 6 })).status, 409);
  assert.equal("checklist" in (await read()).items[0], false);
  await replace(6, "- [ ] 乙\n- [ ] 甲");
  assert.equal((await request({ op: "dismiss", id, revision: "7" })).status, 200);
  assert.equal((await mark({ revision: 8 })).status, 404);
  assert.equal((await read()).items.length, 0);
});

test("only an owner can mark an existing checklist and the request cannot replace note text", async (t) => {
  const { mark, id, detail, hub, url, session } = await setup(t, "- [ ] A\n- [ ] B");
  assert.equal((await mark({}, "invalid")).status, 401);
  assert.equal((await fetch(url + "/checklist", { headers: { authorization: "Bearer " + session.token } })).status, 405);
  for (const patch of [{ notes: "替换" }, { id: "" }, { revision: undefined }, { revision: -1 }, { revision: "1" },
    { item: 0 }, { item: 1.1 }, { item: "2" }, { done: 1 }, { done: "false" }, { op: "dispatch" }])
    assert.equal((await mark(patch)).status, 400);
  assert.equal((await mark({ id: id + "-gone" })).status, 404);
  assert.equal((await mark({ item: 3 })).status, 409);
  await hub.store.db.run("UPDATE users SET role='member' WHERE id='owner'");
  try { assert.equal((await mark()).status, 403); }
  finally { await hub.store.db.run("UPDATE users SET role='owner' WHERE id='owner'"); }
  assert.equal((await detail()).revision, 1);
});
