// Standalone sweep. Changes TZ only in this process. All data is synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MobileActions } from "../../src/hub/task-panel/mobile-actions.ts";
import { host } from "./host.mjs";

const originalZone = process.env.TZ;
const zones = Intl.supportedValuesOf("timeZone");
const { hub, close } = await host();
const { board } = hub.taskPanel;
const { db } = hub.store;
const hours = {};
let cases = 0;
const stamp = (ms) => new Date(ms).toISOString();
const titles = (reply) => Array.from(reply.matchAll(/^\d+\. (.+)$/gmu), m => m[1]).sort();
try {
  const ids = [];
  for (const text of ["before", "start", "last", "later", "all-day", "checked"]) {
    ids.push(await board.act("owner", { op: "create", text, deadline: "2028-01-01", requestId: randomUUID() }, async () => {}));
  }
  await board.act("owner", { op: "check", id: ids[5], done: "yes" }, async () => {});

  for (const zone of zones) {
    process.env.TZ = zone;
    const actions = new MobileActions(board, { ask: () => assert.fail("unexpected agent message") });
    // Both year boundaries, leap day and all local clock changes in 2028.
    for (let n = 1; n <= 367; n++) {
      const start = new Date(2028, 0, n);
      const end = new Date(2028, 0, n + 1);
      const length = (end - start) / 3_600_000;
      if (![1, 60, 61, 366, 367].includes(n) && length === 24 && !start.getHours() && !new Date(2028, 0, n - 1).getHours()) continue;
      const day = new Date(Date.UTC(2028, 0, n)).toISOString().slice(0, 10);
      const dates = [stamp(+start - 1), stamp(start), stamp(+end - 1), stamp(end), day, day];
      await db.transaction(async () => {
        for (const [i, deadline] of dates.entries()) {
          await db.run("UPDATE task_plugin_details SET deadline=? WHERE task_id=?", [deadline, ids[i]]);
        }
      });
      const ctx = {
        owner: "owner", source: "feishu", scope: "calendar", session: "calendar",
        infer: false, sentAt: +start - 60_000, validate: async () => {}, signal: new AbortController().signal,
      };
      const tomorrow = await actions.run({ ...ctx, id: randomUUID() }, "明天到期的任务有哪些？");
      const today = await actions.run({ ...ctx, id: randomUUID() }, "今天");
      const label = zone + " " + day;
      assert.deepEqual(titles(tomorrow), ["all-day", "last", "start"], label);
      assert.deepEqual(titles(today), ["before"], label);
      assert.match(tomorrow, /^明天到期/u, label);
      assert.doesNotMatch(tomorrow, /今天/u, label);
      assert.match(today, /^今天到期/u, label);
      hours[length] = (hours[length] ?? 0) + 1;
      cases++;
    }
  }
  console.log(JSON.stringify({ zones: zones.length, cases, queries: cases * 2, hours }));
} finally {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
  await close();
}
