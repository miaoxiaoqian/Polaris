// A fresh browser on a phone, without an existing conversation or online agent.
import { strict as assert } from "node:assert";
import { launchTaskBrowser } from "./browser.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubServer } from "../../dist/src/hub/server.js";
import { prepareReadmePairing, pairReadmeDevice } from "../../scripts/readme-pairing.mjs";

// Simulate the visual viewport above a soft keyboard. The layout viewport
// remains the size of the device, unlike a small desktop browser window.
async function keyboard(page, height) {
  await page.evaluate((height) => {
    const viewport = window.visualViewport;
    if (height) Object.defineProperty(viewport, "height", { configurable: true, value: height });
    else delete viewport.height;
    viewport.dispatchEvent(new Event("resize"));
  }, height);
  await page.waitForFunction((height) => {
    const root = document.documentElement;
    return (
      root.dataset.keyboardOpen === String(!!height) &&
      (!height || root.style.getPropertyValue("--app-height") === height + "px")
    );
  }, height);
}

async function aboveKeyboard(control) {
  await control.waitFor();
  const target = await control.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return (
      rect.top >= 0 &&
      rect.bottom <= window.visualViewport.height + 0.5 &&
      el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    );
  });
  assert.ok(target, String(control) + " must be reachable above the keyboard");
}

const dir = await mkdtemp(join(tmpdir(), "polaris-phone-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  host: "127.0.0.1",
  port: 0,
});
let browser;
try {
  await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
  browser = await launchTaskBrowser(dir);
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(hub.url);
  await page.getByLabel("主机名称").fill("Polaris Lab");
  await prepareReadmePairing(page, hub);
  await pairReadmeDevice(page, hub);
  await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const capture = async (name) => {
    if (process.env.QA_OUT)
      await page.screenshot({
        path: join(process.env.QA_OUT, "polaris-" + name + ".png"),
        animations: "disabled",
      });
  };
  const tasks = page.getByRole("main", { name: "任务面板" });
  const home = page.locator(".mobile-home").filter({ visible: true });
  const nav = home.getByRole("navigation", { name: "主导航" });
  const entry = nav.getByRole("button", { name: "任务", exact: true });
  const row = tasks.locator(".tt-row").filter({ hasText: "整理访谈记录" });
  const memo = "按主题分组，列出优先级最高的三个问题。";
  await entry.waitFor();
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const rect = await entry.boundingBox();
    assert.ok(
      rect && rect.width >= 43.9 && rect.height >= 43.9 && rect.x >= 0 && rect.x + rect.width <= width,
    );
    assert.equal(
      await home.locator(".mh-titlebar").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true,
    );
  }
  await capture("phone-entry");
  // Back returns to the tab that opened Tasks, even before the first chat.
  await nav.getByRole("button", { name: "我的", exact: true }).tap();
  await entry.tap();
  await button("返回聊天").tap();
  await home.locator('[aria-current="page"]').filter({ hasText: "我的" }).waitFor();
  await nav.getByRole("button", { name: /^消息/ }).tap();
  await entry.tap();
  await tasks.waitFor();
  await home.waitFor({ state: "hidden" });
  const scheduleEntry = tasks.getByRole("button", { name: "定时任务", exact: true });
  await page.setViewportSize({ width: 320, height: 568 });
  await aboveKeyboard(scheduleEntry);
  await aboveKeyboard(button("添加待办"));
  assert.ok(await tasks.locator(".tt-compose").evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await button("添加待办").tap();
  await tasks.getByLabel("快速添加任务").fill("明早九点前整理访谈记录");
  assert.match(await tasks.locator(".tt-detected").innerText(), /明天 09:00/);
  for (const [width, height, visible] of [
    [320, 568, 260],
    [667, 375, 196],
  ]) {
    await page.setViewportSize({ width, height });
    await keyboard(page, visible);
    await aboveKeyboard(tasks.getByLabel("快速添加任务"));
    await aboveKeyboard(button("设置日期和备注"));
    await aboveKeyboard(button("添加"));
    await aboveKeyboard(scheduleEntry);
  }
  await button("添加").tap();
  await row.waitFor();
  assert.match(await tasks.locator(".tt-line").filter({ hasText: "整理访谈记录" }).innerText(), /明天 09:00/);
  await aboveKeyboard(button("查看详情"));
  await button("查看详情").tap();
  await tasks.locator(".tt-detail h3").waitFor();
  await keyboard(page, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("编辑").tap();
  await tasks.getByLabel("详细备注").fill(memo);
  await button("返回任务列表").tap();
  await row.getByText("有未保存的编辑").waitFor();
  await row.tap();
  assert.equal(await tasks.getByLabel("详细备注").inputValue(), memo);
  await button("保存").tap();
  await tasks.locator(".tt-note").filter({ hasText: memo }).waitFor();
  await capture("phone-detail");
  const back = () =>
    page.evaluate(() => !window.dispatchEvent(new Event("tarocub-native-back", { cancelable: true })));
  await tasks.locator(".tt-note-date").tap();
  const calendar = tasks.getByRole("dialog", { name: "截止时间" });
  await calendar.getByRole("button", { name: "今天", exact: true }).tap();
  assert.ok(await back(), "native back closes only the date picker");
  await calendar.waitFor({ state: "hidden" });
  assert.match(await tasks.locator(".tt-note-date").innerText(), /明天 09:00/);
  const center = page.getByRole("main", { name: "SuperAgent 中枢" });
  await button("交给中枢").tap();
  await center.waitFor();
  await center.getByText("分配这条待办").waitFor();
  await home.waitFor({ state: "hidden" });
  assert.equal(await center.getByLabel("委托目标").inputValue(), "明早九点前整理访谈记录");
  assert.ok(!(await center.innerText()).includes(memo));
  await center.getByText(/原主机暂无在线 Agent/).waitFor();
  assert.ok(await button("确认分配").isDisabled());
  await center.getByLabel("委托目标").press("Control+Enter");
  assert.equal(await center.getByRole("alert").count(), 0);
  await capture("phone-center");
  assert.ok(await back(), "native back from assignment should return to the same task");
  await tasks.locator(".tt-note").filter({ hasText: memo }).waitFor();
  assert.ok(await back(), "native back from details should return to the list");
  await row.waitFor();
  assert.ok(await back(), "native back from list should return to the starting page");
  await entry.waitFor();
  await entry.tap();
  await row.tap();
  assert.equal(await button("返回聊天").count(), 0);
  assert.equal(await button("关闭详情").count(), 0);
  await button("返回任务列表").tap();
  await button("返回聊天").tap();
  await entry.waitFor();
  await page.reload();
  await entry.tap();
  await row.waitFor();
  assert.ok((await row.innerText()).includes(memo));
  assert.equal(await tasks.getByLabel("任务主机").count(), 0);
  assert.equal(await tasks.locator(".tt-host").innerText(), "Polaris Lab");
  await capture("phone-tasks");
  const touchTarget = tasks.locator(".tt-check");
  // Test the actual hit area. A visually large label may be clipped by the
  // scroll container or covered by the adjacent detail button.
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const tabs = tasks.locator(".tt-tabs");
    assert.equal(await tabs.getByRole("button").count(), 6);
    assert.ok(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const controls = await tasks
      .locator(".tt-tabs button, .tt-tools input, .tt-tools select")
      .evaluateAll((filters) => filters.map((filter) => [filter.offsetWidth, filter.offsetHeight]));
    assert.equal(controls.length, 9);
    assert.ok(
      controls.every(([w, h]) => w >= 44 && h >= 44),
      JSON.stringify({ width, controls }),
    );
    const area = await touchTarget.evaluate((label) => {
      const rect = label.getBoundingClientRect();
      const inside = [1, rect.width - 1].every((x) =>
        [1, rect.height - 1].every((y) =>
          label.contains(document.elementFromPoint(rect.left + x, rect.top + y)),
        ),
      );
      return { width: rect.width, height: rect.height, inside };
    });
    assert.ok(area.width >= 44 && area.height >= 44 && area.inside, JSON.stringify({ width, area }));
  }
  await touchTarget.tap({ position: { x: 5, y: 5 } });
  const completed = tasks.getByRole("checkbox", { name: /重新打开 .*整理访谈记录/ });
  // A second tick from the global theme would push the visible one out of the circle.
  assert.equal(await completed.evaluate((input) => getComputedStyle(input, "::before").content), "none");
  await completed.tap();
  await tasks.getByRole("checkbox", { name: /标记完成 .*整理访谈记录/ }).waitFor();
  // A completed row disappears from a filtered list. Reverse the actual
  // write while staying in this view, without hunting for it in history.
  const pendingTab = tasks.getByRole("button", { name: /^待处理/ });
  await pendingTab.tap();
  await touchTarget.tap();
  await row.waitFor({ state: "hidden" });
  const undo = tasks.locator(".tt-undo");
  await undo.getByText(/已完成.*整理访谈记录/).waitFor({ timeout: 2500 });
  await capture("phone-undo");
  await aboveKeyboard(undo.getByRole("button", { name: "撤销" }));
  await undo.getByRole("button", { name: "撤销" }).tap();
  await row.waitFor();
  assert.equal(await pendingTab.getAttribute("aria-pressed"), "true");
  assert.ok((await row.innerText()).includes(memo));
  await undo.waitFor({ state: "detached" });
  await tasks.getByRole("button", { name: /^全部(\s*\d+)?$/ }).tap();
  console.log("PASS: undo a completed task on the phone without leaving the active list");
  // Searching immediately after a reopen must still leave one result
  // tappable above a landscape keyboard, even while undo is available.
  await touchTarget.tap();
  await completed.tap();
  await undo.getByText(/已重新打开/).waitFor();
  // A tap on a search result blurs the search input before the click.
  // Keep the target stable and preserve the unfinished quick entry.
  await button("添加待办").tap();
  await tasks.getByLabel("快速添加任务").fill("未提交的草稿");
  const search = tasks.getByLabel("搜索任务");
  await search.fill("整理访谈记录");
  await page.setViewportSize({ width: 320, height: 568 });
  await scheduleEntry.tap();
  const schedules = page.locator("dialog.scheduled-tasks[open]");
  await schedules.getByRole("button", { name: "新建 Bot", exact: true }).waitFor();
  assert.ok(await back(), "native back closes only scheduled tasks");
  await schedules.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "整理访谈记录");
  assert.equal(await tasks.getByLabel("快速添加任务").inputValue(), "未提交的草稿");
  assert.ok(await scheduleEntry.evaluate((node) => node === document.activeElement));
  console.log("PASS: schedules preserve a phone search and an unsubmitted quick entry");
  await search.focus();
  await page.setViewportSize({ width: 667, height: 375 });
  await keyboard(page, 196);
  await tasks.locator('.tt-rows[aria-busy="false"]').waitFor();
  await aboveKeyboard(search);
  await aboveKeyboard(row.getByText("明早九点前整理访谈记录", { exact: true }));
  await keyboard(page, 0);
  await aboveKeyboard(undo.getByRole("button", { name: "撤销" }));
  await keyboard(page, 196);
  await row.tap();
  await tasks.locator(".tt-note").filter({ hasText: memo }).waitFor();
  await keyboard(page, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("返回任务列表").tap();
  await tasks.locator(".tt-tabs").waitFor();
  await search.clear();
  await button("继续编辑草稿").tap();
  assert.equal(await tasks.getByLabel("任务内容").inputValue(), "未提交的草稿");
  const pending = "第一段备注\n留待核对";
  await tasks.getByLabel("详细备注").fill(pending);
  await button("返回任务列表").tap();
  await row.tap();
  await button("编辑").tap();
  await tasks.getByLabel("详细备注").fill("手机上尚未保存的修改");
  await page.reload();
  const board = hub.taskPanel.board;
  const [original] = (await board.read("owner", {})).items;
  assert.equal(original.notes, memo);
  await board.act(
    "owner",
    {
      op: "update",
      id: original.id,
      revision: String(original.revision),
      notes: "电脑刚刚保存的记录",
      deadline: original.deadline,
    },
    async () => {},
  );
  await entry.tap();
  await row.getByText("有未保存的编辑").waitFor();
  await row.tap();
  assert.equal(await tasks.getByLabel("详细备注").inputValue(), "手机上尚未保存的修改");
  assert.ok(await button("保存").isDisabled());
  await button("采用另一端修改").tap();
  assert.equal(await tasks.getByLabel("详细备注").inputValue(), "电脑刚刚保存的记录");
  await button("取消").tap();
  await button("返回任务列表").tap();
  await button("继续编辑草稿").tap();
  assert.equal(await tasks.getByLabel("任务内容").inputValue(), "未提交的草稿");
  assert.equal(await tasks.getByLabel("详细备注").inputValue(), pending);
  page.once("dialog", (d) => d.dismiss());
  await button("丢弃草稿").tap();
  assert.equal(await tasks.getByLabel("详细备注").inputValue(), pending);
  page.once("dialog", (d) => d.accept());
  await button("丢弃草稿").tap();
  await button("添加待办").waitFor();
  await page.reload();
  await entry.tap();
  await button("添加待办").waitFor();
  assert.equal(await button("继续草稿").count(), 0);
  assert.equal(await row.getByText("有未保存的编辑").count(), 0);
  assert.equal((await board.read("owner", {})).items.length, 1);
  assert.equal((await board.details("owner", original.id)).notes, "电脑刚刚保存的记录");
  console.log(
    "PASS: refresh preserves two unsaved drafts, detects a conflict, and respects explicit discard",
  );
  await button("返回聊天").tap();
  await entry.waitFor();
  console.log(
    "Fresh phone session, portrait and landscape keyboards, 320/375/390 px, create, edit, reload, done and reopen passed without bots.",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
