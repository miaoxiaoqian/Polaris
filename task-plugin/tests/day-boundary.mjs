// Compare two actual browser zones on one temporary host. The default clock
// advances in the browser only. QA_LIVE_DAY waits for the real local midnight.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { launchTaskBrowser } from "./browser.mjs";
import assert from "node:assert/strict";
import { HubServer } from "../../dist/src/hub/server.js";
import { prepareReadmePairing, pairReadmeDevice } from "../../scripts/readme-pairing.mjs";

const live = !!process.env.QA_LIVE_DAY;
const end = live
  ? Date.parse(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) + "T00:00:00+08:00") + 86400000
  : Date.parse("2028-02-29T00:00:00+08:00");
const day = new Date(end - 1 + 8 * 3600000).toISOString().slice(0, 10);
const nextDay = new Date(end + 8 * 3600000).toISOString().slice(0, 10);
const dir = await mkdtemp(join(tmpdir(), "polaris-dates-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  host: "127.0.0.1",
  port: 0,
});
const errors = [];
let browser;
try {
  const board = hub.taskPanel.board;
  const create = (text, deadline) =>
    board.act("owner", { op: "create", text, deadline, requestId: crypto.randomUUID() }, async () => {});
  const first = await create("全天甲", day);
  await create("全天乙", nextDay);
  await create("定时丙", new Date(end + 5 * 60000).toISOString());
  await hub.store.db.transaction(() =>
    hub.store.db.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<325)
     INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
     SELECT 'date_'||i,'owner','feishu','dates',i,'无日期任务 '||i,i FROM series`),
  );
  browser = await launchTaskBrowser(dir);
  async function paired(timezoneId) {
    const page = await browser.newPage({
      locale: "zh-CN",
      timezoneId,
      viewport: { width: 1150, height: 800 },
    });
    page.setDefaultTimeout(12000);
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto(hub.url);
    await page.getByLabel("主机名称").fill("Polaris 日期测试");
    await prepareReadmePairing(page, hub);
    await pairReadmeDevice(page, hub);
    await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
    if (!live) await page.clock.setFixedTime(new Date(end - 120000));
    await page.getByRole("button", { name: "任务", exact: true }).first().click();
    const tasks = page.getByRole("main", { name: "任务面板" });
    await tasks.locator(".tt-row").filter({ hasText: "全天甲" }).waitFor();
    await tasks.locator(".tt-tabs button").filter({ hasText: "今天" }).click();
    return { page, tasks };
  }
  const local = await paired("Asia/Shanghai");
  const remote = await paired("America/Los_Angeles");
  const active = async ({ tasks }, names) => {
    const rows = tasks.locator(".tt-line");
    await rows.last().waitFor();
    for (const name of names) await rows.filter({ hasText: name }).waitFor();
    assert.equal(await rows.count(), names.length);
    for (const name of names)
      assert.equal(
        await rows.filter({ hasText: name }).locator("time").getAttribute("data-overdue"),
        "false",
      );
  };
  await active(local, ["全天甲"]);
  await active(remote, ["全天甲", "定时丙"]);
  console.log(
    "PASS: all-day dates stay local and the same timed task follows each browser's zone",
    new Date().toISOString(),
  );
  if (live) {
    await wait(Math.max(0, end - Date.now() + 1000));
  } else {
    for (const view of [local, remote]) {
      await view.page.clock.setFixedTime(new Date(end + 1000));
      await view.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    }
  }
  await active(local, ["全天乙", "定时丙"]);
  await active(remote, ["全天甲", "定时丙"]);
  const tabs = local.tasks.locator(".tt-tabs button");
  await tabs.first().click();
  const past = local.tasks.locator(".tt-line").filter({ hasText: "全天甲" });
  await past.filter({ hasText: "逾期" }).waitFor();
  console.log(
    "PASS: rollover updates >300 tasks, overdue label and both today filters",
    new Date().toISOString(),
  );
  const overdue = async ({ tasks }, names) => {
    await tasks.locator(".tt-tabs button").filter({ hasText: "逾期" }).click();
    await tasks.locator('.tt-rows[aria-busy="false"]').waitFor();
    const rows = tasks.locator(".tt-line");
    assert.equal(await rows.count(), names.length);
    for (const name of names) {
      const due = rows.filter({ hasText: name }).locator("time");
      assert.equal(await due.getAttribute("data-overdue"), "true");
    }
    if (!names.length) await tasks.getByText("没有逾期任务", { exact: true }).waitFor();
  };
  await overdue(local, ["全天甲"]);
  await overdue(remote, []);
  if (!live) {
    // The same timed deadline expires at one instant in both zones. An
    // all-day deadline stays open until each device's own midnight.
    for (const view of [local, remote]) {
      await view.page.clock.setFixedTime(new Date(end + 6 * 60000));
      await view.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await view.tasks.locator(".tt-line").filter({ hasText: "定时丙" }).waitFor();
    }
    await overdue(local, ["全天甲", "定时丙"]);
    await overdue(remote, ["定时丙"]);
  }
  console.log("PASS: overdue view tracks local midnight and elapsed timed deadlines across pages");
  await remote.tasks.locator(".tt-tabs button").filter({ hasText: "今天" }).click();
  await remote.tasks.locator(".tt-line").filter({ hasText: "全天甲" }).locator(".tt-date-action").click();
  const dialog = remote.tasks.getByRole("dialog");
  const clock = dialog.getByLabel("截止时刻");
  const save = dialog.getByRole("button", { name: "保存日期" });
  await dialog.getByLabel("截止日期").fill("2027-03-14");
  await clock.fill("02:30");
  await dialog.getByRole("alert").filter({ hasText: "02:30" }).waitFor();
  await save.click();
  assert.equal(await clock.inputValue(), "02:30");
  assert.equal(await clock.evaluate((el) => el.validity.customError), true);
  assert.equal((await board.details("owner", first)).deadline, day);
  await clock.fill("03:30");
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await board.details("owner", first)).deadline, "2027-03-14T10:30:00.000Z");
  assert.deepEqual(errors, []);
  console.log("PASS: skipped local time remains editable until corrected");
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
