import { expect, test, type Page } from "@playwright/test";
import type { ScheduleMutation } from "../../src/client-protocol/schedules.js";
import { createServer } from "./fixtures/vite.js";

// Exercise the real dialog with an in-memory transport. No worker or timer runs.
type Fixture = {
  posts: ScheduleMutation[]; created: string[]; fail(status: number, code: string): void;
  archive(id: string): void; revise(): void; release(): void;
};
declare global { interface Window { scheduleFixture: Fixture } }

let server: Awaited<ReturnType<typeof createServer>>;
test.beforeAll(async () => {
  server = await createServer({ server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
});
test.afterAll(async () => { await server.close(); });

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
