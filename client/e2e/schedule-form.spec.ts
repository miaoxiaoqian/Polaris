import { expect, test, type Page } from "@playwright/test";
import type { ScheduleMutation, ScheduledTask, ScheduleTodo } from "../../src/client-protocol/schedules.js";
import type { BriefChange } from "../../src/client-protocol/schedule-briefs.js";
import { createServer } from "./fixtures/vite.js";

// Exercise the real dialog with an in-memory transport. No worker or timer runs.
type Fixture = {
  requests: string[];
  briefChanges: BriefChange[];
  todoSaves: ScheduleTodo[];
  receipt(state: "checking" | "sent"): void;
  posts: ScheduleMutation[]; created: string[]; fail(status: number, code: string): void;
  archive(id: string): void; revise(): void; hold(): void; release(response?: unknown): void;
  replaceJob(patch: Partial<ScheduledTask>): void;
};
declare global { interface Window { scheduleFixture: Fixture } }

let server: Awaited<ReturnType<typeof createServer>>;
test.beforeAll(async () => {
  server = await createServer({ server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
});
test.afterAll(async () => { await server.close(); });

test("result reads stay bound to the selected run when records change or access is lost", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  const { dialog, button } = await open(page, "?group");
  const old = { outcome: "completed" as const, ranAt: "2028-03-15T07:30:00.000Z", resultMessageId: "msg_old" };
  const fresh = { ...old, ranAt: "2028-03-16T07:30:00.000Z", resultMessageId: "msg_new" };
  const loadJob = async (recentRuns: ScheduledTask["recentRuns"]) => {
    await page.evaluate(recentRuns => window.scheduleFixture.replaceJob({ conversationId: "result", recentRuns }), recentRuns);
    await button("刷新").click();
  };
  await loadJob([old]);
  const view = dialog.locator(".schedule-times").getByRole("button", { name: /查看结果/ });
  await page.evaluate(() => window.scheduleFixture.hold());
  await view.click({ timeout: 2500 });
  await expect(dialog.getByRole("status").filter({ hasText: "正在读取" })).toBeVisible();
  await loadJob([fresh, old]);
  await expect(view).toBeVisible();
  await page.evaluate(run => window.scheduleFixture.release({
    jobId: "abcdef01", messageId: run.resultMessageId, conversationId: "result", ranAt: run.ranAt, text: "旧简报",
  }), old);
  await expect(dialog.getByText("旧简报")).toHaveCount(0);
  await page.evaluate(() => window.scheduleFixture.fail(404, "message_not_found"));
  await view.click();
  await expect(dialog.getByRole("alert")).toContainText("无法查看这次结果");
  const close = dialog.getByRole("button", { name: /收起结果/ });
  await close.click();
  await page.evaluate(() => window.scheduleFixture.hold());
  await view.click();
  await expect(dialog.getByRole("status").filter({ hasText: "正在读取" })).toBeVisible();
  await page.evaluate(run => window.scheduleFixture.release({
    jobId: "abcdef01", messageId: run.resultMessageId, conversationId: "result", ranAt: run.ranAt, text: "今日简报",
  }), fresh);
  await expect(dialog.locator(".schedule-answer-text")).toHaveText("今日简报");
  await expect(button("加入待办")).toHaveCount(0); // Older Hub without the action.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { document.body.dataset.copied = value; } },
    });
  });
  await button("复制结果").click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "今日简报");
  await expect(button("已复制")).toBeVisible();
  await page.evaluate(() => window.scheduleFixture.archive("result"));
  await expect(dialog.locator(".schedule-answer-text")).toHaveCount(0);
  await expect(view).toHaveCount(0);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("a lost task receipt rechecks only the exact reply without replaying the save", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { dialog, button, field } = await open(page, "?group");
  const run = { outcome: "completed" as const, ranAt: "2030-06-25T07:00:00.000Z", resultMessageId: "msg_todo" };
  const answer = { jobId: "abcdef01", messageId: run.resultMessageId, conversationId: "result",
    ranAt: run.ranAt, text: "燕麦一袋", todo: { version: 7 } };
  await page.evaluate(run => window.scheduleFixture.replaceJob({ conversationId: "result", recentRuns: [run] }), run);
  await button("刷新").click();
  const view = dialog.locator(".schedule-times").getByRole("button", { name: /查看结果/ });
  const check = async (trigger: typeof view, response: unknown) => {
    await page.evaluate(() => window.scheduleFixture.hold());
    await trigger.click({ timeout: 3000 });
    await expect(dialog.getByRole("status").filter({ hasText: "正在读取" })).toBeVisible();
    await page.evaluate(value => window.scheduleFixture.release(value), response);
  };
  await check(view, answer);
  await button("加入待办").click();
  await field("待办标题").fill("  买燕麦  ");
  await page.evaluate(() => window.scheduleFixture.fail(408, "schedule_request_timeout"));
  await button("保存待办").click();
  await expect(dialog.getByRole("alert")).toContainText("未能确认保存结果");
  await check(button("重新核对"), answer);
  await expect(field("待办标题")).toHaveValue("  买燕麦  ");
  const first = { action: "todo", messageId: run.resultMessageId, version: 7, title: "买燕麦" };
  expect(await page.evaluate(() => window.scheduleFixture.todoSaves)).toEqual([first]);
  await page.evaluate(() => window.scheduleFixture.hold());
  await button("保存待办").click();
  await expect(button("正在保存…")).toBeDisabled();
  const taskId = "9645e1b8-2fc8-4b44-894c-033aa5139412";
  await page.evaluate(receipt => window.scheduleFixture.release(receipt), {
    jobId: answer.jobId, messageId: "unrelated", taskId, created: true,
  });
  await expect(dialog.getByRole("alert")).toContainText("未能确认保存结果");
  await check(button("重新核对"), { ...answer, todo: { ...answer.todo, taskId } });
  await expect(dialog.getByRole("status").filter({ hasText: "已加入待办" })).toBeVisible();
  await dialog.getByRole("button", { name: /收起结果/ }).click();
  await check(view, { ...answer, text: "长".repeat(4001), todo: undefined });
  await expect(dialog.getByText(/结果超过 4000 字/)).toBeVisible();
  await expect(button("加入待办")).toHaveCount(0);
  await expect(button("复制结果")).toBeVisible();
  expect(await page.evaluate(() => window.scheduleFixture.todoSaves)).toEqual([first, first]);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("mobile briefs stay opt-in, warn before switching plans and never post a schedule mutation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  const { dialog, button } = await open(page, "?group&brief");
  const details = dialog.locator(".schedule-details summary");
  const changes = () => page.evaluate(() => window.scheduleFixture.briefChanges);
  const fs = dialog.getByRole("group", { name: "飞书简报" });
  const wx = dialog.getByRole("group", { name: "微信简报" });
  await expect(fs).not.toBeVisible();
  await details.click();
  await expect(wx.getByText("已选其他计划")).toBeVisible();
  await expect(wx.getByText("完成后发送")).toHaveCount(0);
  await wx.getByText("仅查询").click();
  await expect(wx.getByText(/原先选择的计划会被替换/)).toBeVisible();
  await wx.getByText("取消").click();
  await fs.getByText("完成后发送").click();
  await expect(fs.getByText(/每天训练和买菜/)).toBeVisible();
  await expect(fs.getByText(/首次请在飞书/)).toBeVisible();
  expect(await changes()).toEqual([]);
  expect(await dialog.evaluate(d => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1);
  await fs.getByText("确认授权").click();
  await expect(dialog.locator(".schedule-brief-summary")).toContainText("请在飞书单聊发送");
  expect(await changes()).toEqual([{ channel: "feishu", mode: "push", version: "a".repeat(64), jobId: "abcdef01",
    conversationId: "result", botId: "alpha", expectedUpdatedAt: "2030-01-01T00:00:00.000Z" }]);
  await fs.getByText("关闭简报").click();
  await fs.getByText("确认关闭").click();
  await expect(dialog.locator(".schedule-brief-summary")).toHaveCount(0);
  expect((await changes())[1]).toEqual({ channel: "feishu", mode: "off", version: "1".padStart(64, "0") });
  await wx.getByText("仅查询").click();
  await page.evaluate(() => window.scheduleFixture.fail(409, "brief_conflict"));
  await button("确认授权").click();
  await expect(dialog.getByRole("alert")).toContainText("未确认");
  await expect(wx.getByText("已选其他计划")).toBeVisible();
  await fs.getByText("完成后发送").click();
  await page.evaluate(() => window.scheduleFixture.revise());
  await button("刷新").click();
  await expect(dialog.getByText("另一设备的标题")).toBeVisible();
  await expect(button("确认授权")).toHaveCount(0);
  await expect(dialog.locator(".schedule-brief")).toHaveCount(0);
  expect(await changes()).toHaveLength(3);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

async function open(page: Page, query = "") {
  await page.goto(server.resolvedUrls!.local[0] + "e2e/fixtures/schedule-picker.html" + query);
  const dialog = page.getByRole("dialog");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  await expect(dialog).toBeVisible();
  if (!query.includes("group")) await button("新建定时任务").click();
  return { dialog, button, field, create: button("创建定时任务"), target: field("结果发送到"), text: field("任务内容") };
}

test("the daily example fills only a draft and validates the time before any write", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.setFixedTime(new Date("2035-01-05T23:31:00Z"));
  const { dialog, button, field, target, text, create } = await open(page);
  await field("任务名称").fill("我的计划");
  await field("任务时区").fill("Asia/Shanghai");
  await field("执行时间").fill("07:30");
  await target.selectOption("result");
  await button("填入训练和采购示例").click();
  await expect(field("任务名称")).toHaveValue("我的计划");
  await expect(text).toHaveValue(/Asia\/Shanghai.*每日计划\.md/);
  await expect(text).toHaveValue(/库存.*差额/);
  await expect(text).toHaveValue(/- \[ \] .*名称和数量.*普通文字/);
  await expect(button("填入训练和采购示例")).toHaveCount(0);
  await expect(target).toHaveValue("result");
  await expect(dialog.locator(".schedule-preview time")).toHaveAttribute("datetime", "2035-01-06T23:30:00.000Z");
  await text.press("ControlOrMeta+End");
  await text.pressSequentially("Plan A");
  await field("任务时区").fill("America/New_York");
  await expect(text).toHaveValue(/America\/New_York/);
  await expect(text).toHaveValue(/Plan A$/);
  await text.fill("我改过的内容");
  await field("任务时区").fill("Nowhere/Here");
  await expect(text).toHaveValue("我改过的内容");
  await expect(create).toBeDisabled();
  await expect(dialog.locator(".schedule-preview")).toContainText("请选择有效时区");
  await field("任务时区").fill("America/New_York");
  await field("执行频率").selectOption("once");
  for (const when of ["2022-12-02T11:11", "2035-03-11T02:30"]) {
    await field("执行日期与时间").fill(when);
    await expect(create).toBeDisabled();
  }
  await field("执行日期与时间").fill("2035-03-11T03:30");
  await expect(create).toBeEnabled();
  await field("执行频率").selectOption("custom");
  await field("Cron 表达式").fill("0 12 30 2 *");
  await expect(create).toBeDisabled();
  await target.selectOption("");
  await dialog.locator("form").evaluate(form => (form as HTMLFormElement).requestSubmit());
  expect(await page.evaluate(() => [window.scheduleFixture.posts, window.scheduleFixture.created])).toEqual([[], []]);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("invalid-time.png") });
});

test("closing a clean form is immediate, while back, Escape and close protect the current edits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  const clean = await open(page);
  await clean.button("关闭定时任务").click();
  await expect(clean.dialog).toHaveCount(0);
  const { dialog, button, text, field } = await open(page);
  await field("执行频率").selectOption("weekly");
  await button("周五").click();
  await text.fill("保留这份草稿");
  await text.evaluate(el => el.scrollIntoView({ block: "center" }));
  const scroll = await dialog.evaluate(el => el.scrollTop);
  await page.keyboard.press("Escape");
  await expect(button("继续编辑")).toBeFocused();
  await expect(button("执行 Bot")).toBeDisabled();
  await button("继续编辑").click();
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("保留这份草稿");
  expect(Math.abs(await dialog.evaluate(el => el.scrollTop) - scroll)).toBeLessThan(2);
  await page.evaluate(() => window.dispatchEvent(new Event("tarocub-native-back", { cancelable: true })));
  await expect(button("确认放弃草稿")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("周五")).toHaveAttribute("aria-pressed", "true");
  await button("关闭定时任务").click();
  await button("确认放弃草稿").click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => [window.scheduleFixture.posts, window.scheduleFixture.created])).toEqual([[], []]);
});

test("reverting the title of an existing schedule clears the unsaved change warning", async ({ page }) => {
  const { button, field, dialog } = await open(page, "?group");
  await button("编辑").click();
  const title = field("任务名称");
  const original = await title.inputValue();
  await title.fill("新名称");
  await button("关闭定时任务").click();
  await button("继续编辑").click();
  await expect(title).toHaveValue("新名称");
  await title.fill(original);
  await button("关闭定时任务").click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("a weekly plan selects multiple days on a small phone and changing the selection clears group consent", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.setFixedTime(new Date("2035-01-05T23:31:00Z"));
  const { dialog, button, field, target, create } = await open(page);
  await field("执行频率").selectOption("weekly");
  await field("任务时区").fill("Asia/Shanghai");
  await field("执行时间").fill("07:30");
  await button("填入训练和采购示例").click();
  await expect(field("任务名称")).toHaveValue("训练和采购");
  const days = dialog.getByRole("group", { name: "星期", exact: true });
  await expect(days.getByRole("button", { pressed: true })).toHaveAccessibleName("周一");
  await button("周一").press("Space");
  await expect(create).toBeDisabled();
  await expect(dialog.locator(".schedule-preview")).toHaveText("请至少选择一天。");
  await dialog.locator("form").evaluate(el => (el as HTMLFormElement).requestSubmit());
  expect(await page.evaluate(() => [window.scheduleFixture.posts, window.scheduleFixture.created])).toEqual([[], []]);
  await button("周三").click();
  await button("周五").click();
  await expect(dialog.locator(".schedule-preview time")).toHaveAttribute("datetime", "2035-01-09T23:30:00.000Z");
  await target.selectOption("team");
  await field("确认发到这个群聊").check();
  await button("周一").click();
  await expect(create).toBeDisabled();
  await expect(field("确认发到这个群聊")).not.toBeChecked();
  await expect(dialog.locator(".schedule-preview time")).toHaveAttribute("datetime", "2035-01-07T23:30:00.000Z");
  expect(await days.locator("button").evaluateAll(elements => elements.every(el =>
    el.clientWidth >= 42 && el.getBoundingClientRect().height >= 44 && el.scrollWidth <= el.clientWidth))).toBe(true);
  await days.evaluate(el => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: info.outputPath("weekly-phone.png"), animations: "disabled" });
  await field("确认发到这个群聊").check();
  await create.click();
  await expect(dialog.getByText("定时任务已保存。")).toBeVisible();
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toMatchObject([
    { action: "create", conversationId: "team", settings: { timing: { kind: "cron", expression: "30 7 * * 1,3,5" } } },
  ]);
});

test("shows scheduling outcomes separately from the next date, preserving old host responses", async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { dialog, button } = await open(page, "?group");
  const latest = dialog.locator(".schedule-last");
  await expect(latest).toHaveCount(0);
  const ranAt = "2035-01-07T23:30:00.000Z";
  await page.evaluate(ranAt => window.scheduleFixture.replaceJob({
    timing: { kind: "cron", expression: "30 7 * * 1,3,5" }, enabled: true, lastRunAt: ranAt,
    nextRunAt: "2035-01-09T23:30:00.000Z",
    recentRuns: [{ ranAt, outcome: "submitted" }, { ranAt: "2035-01-04T23:30:00.000Z", outcome: "budget_exhausted" },
      { ranAt: "2035-01-02T23:30:00.000Z", outcome: "failed" }],
  }), ranAt);
  await button("刷新").click();
  await expect(latest).toContainText("已发到群聊");
  await expect(latest.locator("time")).toContainText("07:30");
  await expect(dialog.locator(".schedule-next time")).toHaveAttribute("datetime", "2035-01-09T23:30:00.000Z");
  await expect(dialog.locator(".schedule-history")).toHaveCount(0);
  await expect(dialog.getByText("列出会议议程", { exact: true })).toHaveCount(0);
  expect(await dialog.locator(".schedule-item").evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(330);
  await dialog.locator(".schedule-details summary").click();
  await expect(dialog.getByText("列出会议议程", { exact: true })).toBeVisible();
  await expect(dialog.locator(".schedule-history li span")).toHaveText(["已发到群聊", "预算不足，未执行", "未完成"]);
  await dialog.locator(".schedule-history").evaluate(el => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: info.outputPath("activity-phone.png") });
  await page.evaluate(ranAt => window.scheduleFixture.replaceJob({
    timing: { kind: "once", at: ranAt }, resumeRequiresNewTime: true, recentRuns: [{ ranAt, outcome: "started" }],
  }), ranAt);
  await button("刷新").click();
  await expect(dialog.locator(".schedule-state")).toHaveText("等待结果");
  await expect(latest).toContainText("已启动");
  await expect(button("启用任务")).toBeDisabled();
  await page.evaluate(ranAt => window.scheduleFixture.replaceJob({
    timing: { kind: "once", at: ranAt }, resumeRequiresNewTime: true, recentRuns: [{ ranAt, outcome: "missed" }],
  }), ranAt);
  await button("刷新").click();
  await expect(latest).toContainText("已错过");
  await expect(dialog.locator(".schedule-next")).toContainText("请先编辑时间再启用");
  await expect(button("启用任务")).toBeDisabled();
  await expect(button("编辑")).toBeEnabled();
  await page.evaluate(ranAt => window.scheduleFixture.replaceJob({ lastRunAt: ranAt }), ranAt);
  await button("刷新").click();
  await expect(latest).toContainText("07:30");
  await expect(latest).not.toContainText("调度完成");
  await expect(latest).not.toContainText("已错过");
  await expect(button("启用任务")).toBeEnabled();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("a pending private confirmation and delivery receipt refresh briefly without replaying consent", async ({ page }) => {
  const start = Date.parse("2035-01-07T23:29:00Z");
  await page.clock.install({ time: start - 10_000 });
  await page.clock.pauseAt(start);
  const { dialog, button } = await open(page, "?group&brief");
  const summary = dialog.locator(".schedule-brief-summary");
  await dialog.locator(".schedule-details summary").click();
  await button("完成后发送").click();
  await button("确认授权").click();
  await expect(summary).toContainText("请在飞书单聊发送");
  const count = () => page.evaluate(() => window.scheduleFixture.requests.length);
  const reads = await count();
  await page.evaluate(() => window.scheduleFixture.receipt("checking"));
  await page.clock.fastForward(2_000);
  await expect(summary).toContainText("正在确认发送状态");
  await page.evaluate(() => window.scheduleFixture.receipt("sent"));
  await page.clock.fastForward(2_000);
  await expect(summary).toContainText("上次发送成功");
  await page.clock.fastForward(3_600_000);
  expect(await count()).toBe(reads + 2);
  expect(await page.evaluate(() => window.scheduleFixture.briefChanges)).toHaveLength(1);
});

test("rereads around a due time until a result arrives, with no polling between runs", async ({ page }) => {
  const start = Date.parse("2035-01-07T23:29:00Z");
  await page.clock.install({ time: start - 10_000 });
  await page.clock.pauseAt(start);
  const { dialog, button } = await open(page, "?group");
  const due = "2035-01-07T23:30:00.000Z", tomorrow = "2035-01-08T23:30:00.000Z";
  const count = () => page.evaluate(() => window.scheduleFixture.requests.length);
  const replace = (patch: Partial<ScheduledTask>) => page.evaluate(value => window.scheduleFixture.replaceJob(value), patch);
  await replace({ enabled: true, nextRunAt: due });
  await button("刷新").click();
  await expect(dialog.locator(".schedule-next time")).toHaveAttribute("datetime", due);
  const reads = await count();
  await replace({ enabled: true, nextRunAt: tomorrow });
  await page.clock.fastForward(59_000);
  expect(await count()).toBe(reads);
  await page.clock.fastForward(3_000);
  await expect(dialog.locator(".schedule-next time")).toHaveAttribute("datetime", tomorrow);
  await replace({ enabled: true, updatedAt: due, lastRunAt: due, nextRunAt: tomorrow, recentRuns: [{ ranAt: due, outcome: "submitted" }] });
  await page.clock.fastForward(11_000);
  await expect(dialog.locator(".schedule-last")).toContainText("已发到群聊");
  await page.clock.fastForward(3_600_000);
  expect(await count()).toBe(reads + 2);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

for (const [status, code] of [
  [503, "unavailable"], [401, "token_expired_or_invalid"], [403, "bot_forbidden"], [429, "rate_limited"],
] as const) {
  const recover = status === 503;
  test(recover ? "a phone recovers the result after two transient reads without replaying the task"
    : `a schedule read returning ${status} stops automatic checks`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const start = Date.parse("2035-01-07T23:29:00Z");
    await page.clock.install({ time: start - 10_000 });
    await page.clock.pauseAt(start);
    const { dialog, button } = await open(page, "?group");
    const due = "2035-01-07T23:30:00.000Z";
    const count = () => page.evaluate(() => window.scheduleFixture.requests.length);
    await page.evaluate(nextRunAt => window.scheduleFixture.replaceJob({ enabled: true, nextRunAt }), due);
    await button("刷新").click();
    await expect(dialog.locator(".schedule-next time")).toHaveAttribute("datetime", due);
    const reads = await count();
    await page.evaluate(error => window.scheduleFixture.fail(error.status, error.code), { status, code });
    await page.clock.fastForward(62_000);
    const alert = dialog.getByRole("alert");
    await expect(alert).toBeVisible();
    if (status === 401 || status === 403) {
      await expect(alert).toContainText(status === 401 ? "重新连接主机" : "没有权限查看");
      await expect(dialog.locator(".schedule-item")).toHaveCount(0);
    } else {
      await expect(dialog.locator(".schedule-next time")).toHaveAttribute("datetime", due);
      await expect(alert).toContainText(recover ? "仍显示上次的记录" : "请求过于频繁");
    }
    expect(await count()).toBe(reads + 1);
    if (recover) {
      await page.evaluate(() => window.scheduleFixture.fail(408, "timeout"));
      await page.clock.fastForward(11_000);
      expect(await count()).toBe(reads + 2);
      await page.evaluate(ranAt => window.scheduleFixture.replaceJob({
        enabled: false, updatedAt: ranAt, lastRunAt: ranAt, recentRuns: [{ ranAt, outcome: "submitted" }],
      }), due);
      await page.clock.fastForward(31_000);
      await expect(dialog.locator(".schedule-last")).toContainText("已发到群聊");
      await expect(dialog.getByRole("alert")).toHaveCount(0);
    } else {
      await page.clock.fastForward(11_000);
      await page.clock.fastForward(31_000);
    }
    await page.clock.fastForward(3_600_000);
    expect(await count()).toBe(reads + (recover ? 3 : 1));
    if (!recover) {
      await page.evaluate(() => window.scheduleFixture.replaceJob({ enabled: false, nextRunAt: null }));
      await button("刷新").click();
      await expect(alert).toHaveCount(0);
      await expect(dialog.locator(".schedule-item")).toHaveCount(1);
      expect(await count()).toBe(reads + 2);
    }
    expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
  });
}

test("a stalled schedule does not poll forever or dismiss an in-progress confirmation", async ({ page }) => {
  const start = Date.parse("2035-01-07T23:29:00Z");
  await page.clock.install({ time: start - 10_000 });
  await page.clock.pauseAt(start);
  const { button } = await open(page, "?group");
  const count = () => page.evaluate(() => window.scheduleFixture.requests.length);
  await page.evaluate(() => window.scheduleFixture.replaceJob({ enabled: true, nextRunAt: "2035-01-07T23:30:00.000Z" }));
  await button("刷新").click();
  await expect(button("暂停任务")).toBeVisible();
  await button("删除").click();
  const reads = await count();
  await page.clock.fastForward(180_000);
  expect(await count()).toBe(reads);
  await button("取消").click();
  await expect.poll(count).toBe(reads + 1);
  for (const attempt of [2, 3]) {
    await expect(button("刷新")).toBeEnabled();
    await page.clock.fastForward(31_000);
    await expect.poll(count).toBe(reads + attempt);
  }
  await page.clock.fastForward(3_600_000);
  expect(await count()).toBe(reads + 3);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("on a phone the close button stays reachable, and the keyboard leaves room for input", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const { dialog, field, button, create, text } = await open(page);
  await button("填入训练和采购示例").click();
  const content = await text.inputValue();
  const close = dialog.locator(":scope > header button").last();
  await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect(create).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => { document.documentElement.dataset.keyboardOpen = "true"; });
  await expect(dialog.locator(".schedule-form-actions")).toHaveCSS("position", "static");
  await page.setViewportSize({ width: 640, height: 196 });
  for (const control of [field("任务名称"), text, field("任务时区"), create]) {
    await control.evaluate(element => element.scrollIntoView({ block: "center" }));
    await expect(control).toBeInViewport({ ratio: 0.95 });
  }
  await page.evaluate(() => { delete document.documentElement.dataset.keyboardOpen; });
  await page.setViewportSize({ width: 360, height: 720 });
  await expect(text).toHaveValue(content);
  await expect(close).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
});

test("private and group chats are distinct, and losing the chosen chat never selects a fallback", async ({ page }) => {
  const { dialog, button, target, field, create, text } = await open(page);
  await button("填入训练和采购示例").click();
  await expect(field("任务名称")).toHaveValue("每日训练和采购");
  await expect(target.locator("option")).toHaveText(["新建专用对话", "私聊 · 研究结果", "群聊 · 研究结果"]);
  await target.selectOption("team");
  await expect(create).toBeDisabled();
  await expect(dialog.getByText(/任务原文可能以你的名义/)).toBeVisible();
  await expect(field("执行上下文")).toHaveCount(0);
  await field("确认发到这个群聊").check();
  await expect(create).toBeEnabled();
  await target.selectOption("result");
  await target.selectOption("team");
  await expect(field("确认发到这个群聊")).not.toBeChecked();
  await field("确认发到这个群聊").check();
  await page.evaluate(() => window.scheduleFixture.archive("team"));
  await expect(target.locator("option:checked")).toHaveText("原对话不可用");
  await expect(create).toBeDisabled();
  await dialog.locator("form").evaluate(form => (form as HTMLFormElement).requestSubmit());
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
  await target.selectOption("result");
  await page.evaluate(() => window.scheduleFixture.fail(403, "conversation_forbidden"));
  await create.click();
  await expect(dialog.getByRole("alert")).toContainText("没有权限");
  await expect(target.locator("option:checked")).toHaveText("原对话不可用");
  await expect(text).toBeEditable();
  await expect(create).toBeDisabled();
  await target.selectOption("");
  await expect(create).toBeEnabled();
  expect(await page.evaluate(() => window.scheduleFixture.posts.map(p => p.conversationId))).toEqual(["result"]);
});

test("a quick submit after pasting a new plan cannot reuse the previous group confirmation", async ({ page }) => {
  const { button, target, field, create, text } = await open(page);
  await button("填入训练和采购示例").click();
  await target.selectOption("team");
  const consent = field("确认发到这个群聊");
  await consent.check();
  await expect(create).toBeEnabled();
  // Submit as soon as React has accepted the paste, before passive effects.
  await text.evaluate(async element => {
    const input = element as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(input, input.value + "\n新计划");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
    await Promise.resolve();
    input.form!.requestSubmit();
  });
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
  await expect(consent).not.toBeChecked();
  await expect(create).toBeDisabled();
  await consent.check();
  await create.click();
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toEqual([
    expect.objectContaining({ conversationId: "team", settings: expect.objectContaining({ prompt: expect.stringContaining("新计划") }) }),
  ]);
});

test("a failed list check keeps the unconfirmed request even after the scheduled time", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2035-01-05T13:00:00Z"));
  const { dialog, button, field, create, text } = await open(page);
  await field("任务名称").fill("一条简报");
  await text.fill("整理今天的训练");
  await field("执行频率").selectOption("once");
  await field("任务时区").fill("UTC");
  await field("执行日期与时间").fill("2035-01-05T13:30");
  await page.evaluate(() => window.scheduleFixture.fail(409, "operation_uncertain"));
  await create.click();
  await expect(button("重试保存")).toBeVisible();
  await page.evaluate(() => window.scheduleFixture.fail(503, "read_failed"));
  await button("查看任务列表").click();
  await expect(dialog.getByRole("alert")).toContainText("暂时无法读取");
  await expect(button("新建定时任务")).toHaveCount(0);
  await expect(button("执行 Bot")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(button("确认放弃草稿")).toBeVisible();
  await button("继续核对").click();
  await button("返回草稿").click();
  await expect(text).toHaveValue("整理今天的训练");
  await page.clock.setFixedTime(new Date("2035-01-05T14:00:00Z"));
  await page.evaluate(() => window.scheduleFixture.fail(403, "conversation_forbidden"));
  await button("重试保存").click();
  await expect(text).toBeDisabled();
  await button("重试保存").click();
  await expect(dialog.getByText("定时任务已保存。")).toBeVisible();
  const { posts, created } = await page.evaluate(() => ({ posts: window.scheduleFixture.posts, created: window.scheduleFixture.created }));
  expect(posts).toHaveLength(3);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[2]).toEqual(posts[0]);
  expect(created).toEqual([posts[0]!.requestId]);
});

test("a late read cannot clear validation errors or switch the pending result chat", async ({ page }) => {
  const { dialog, button, target, create, text } = await open(page, "?hold");
  await button("填入训练和采购示例").click();
  await page.evaluate(() => window.scheduleFixture.fail(409, "invalid_schedule"));
  await create.click();
  await expect(dialog.getByRole("alert")).toContainText("执行时间或时区无效");
  await page.evaluate(() => window.scheduleFixture.release());
  await expect(target).toHaveValue("result");
  await expect(dialog.getByRole("alert")).toContainText("执行时间或时区无效");
  await expect(text).toBeEditable();
  await create.click();
  await expect(dialog.getByText("定时任务已保存。")).toBeVisible();
  expect(await page.evaluate(() => window.scheduleFixture.created)).toHaveLength(1);
});

test("refresh cannot transfer a pending deletion to a different version of the same task", async ({ page }) => {
  const { button, dialog } = await open(page, "?group");
  await button("删除").click();
  await expect(button("确认删除任务")).toBeVisible();
  await page.evaluate(() => window.scheduleFixture.revise());
  await button("刷新").click();
  await expect(dialog.getByText("另一设备的标题")).toBeVisible();
  await expect(button("确认删除任务")).toHaveCount(0);
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
  await button("删除").click();
  await button("确认删除任务").click();
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toEqual([
    expect.objectContaining({ action: "remove", expectedUpdatedAt: "2030-01-02T00:00:00.000Z" }),
  ]);
});

test("editing or re-enabling a group job requires consent, including after a cross-device conflict", async ({ page }) => {
  const { dialog, button, field, text } = await open(page, "?group");
  await button("启用任务").click();
  await expect(button("确认在群聊启用")).toBeVisible();
  expect(await page.evaluate(() => window.scheduleFixture.posts)).toHaveLength(0);
  await button("取消").click();
  await button("编辑").click();
  await text.fill("保留电脑上写的备注");
  await expect(button("保存修改")).toBeDisabled();
  await field("确认发到这个群聊").check();
  await page.evaluate(() => window.scheduleFixture.fail(409, "schedule_conflict"));
  await button("保存修改").click();
  await expect(dialog.getByRole("alert")).toContainText("其他设备");
  await expect(button("保存修改")).toBeDisabled();
  await page.evaluate(() => window.scheduleFixture.revise());
  await button("查看任务列表").click();
  await expect(dialog.locator(".schedule-item")).toContainText("另一设备的标题");
  await button("核对后继续编辑").click();
  await expect(field("任务名称")).toHaveValue("另一设备的标题");
  await expect(text).toHaveValue("保留电脑上写的备注");
  await expect(field("确认发到这个群聊")).not.toBeChecked();
  await field("确认发到这个群聊").check();
  await button("保存修改").click();
  await expect(dialog.getByText("定时任务已保存。")).toBeVisible();
  const posts = await page.evaluate(() => window.scheduleFixture.posts);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({ action: "update", expectedUpdatedAt: "2030-01-02T00:00:00.000Z",
    settings: { title: "另一设备的标题", prompt: "保留电脑上写的备注" } });
  expect(posts[0]!.requestId).not.toBe(posts[1]!.requestId);
});
