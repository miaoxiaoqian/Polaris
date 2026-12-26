import { expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { preparePairing } from "./fixtures/pairing-invite.js";
import { waitForClientOnline } from "./fixtures/mobile.js";

for (const width of [390, 1360]) test(`keep the chosen namesake through a task handoff at ${width}px`, async ({ browser }) => {
  const root = await mkdtemp(join(tmpdir(), "polaris-assign-"));
  const hub = await HubServer.start({ stateDir: root, clientDir: resolve("dist"), host: "127.0.0.1", port: 0 });
  const phone = width < 760;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone,
    colorScheme: phone ? "dark" : "light", locale: "zh-CN", serviceWorkers: "block" });
  const db = hub.store.db;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    const first = "studio_112233", second = "studio_445566";
    const names: [string, string][] = [[first, "项目助手"], [second, "项目助手"], ["reading", "读书助手"],
      ["east_123456", "同事"], ["west_123456", "同事"]];
    const taskId = crypto.randomUUID(), title = "删除临时文件";
    await db.transaction(async () => {
      for (const [id, name] of names) {
        await db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES(?,?,'unused','custom-acp',1)", [id, name]);
      }
      await db.run("INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at) VALUES(?,'owner','manual','demo','plan',?,?)",
        [taskId, title, Date.now()]);
    });
    await page.goto(hub.url);
    await page.getByLabel("主机名称").fill("Polaris");
    await preparePairing(page, hub);
    await page.getByRole("button", { name: "配对此设备", exact: true }).click();
    const code = page.getByLabel("配对码", { exact: true });
    await hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await waitForClientOnline(page);
    const entry = phone ? page.getByRole("navigation", { name: "主导航" }) : page;
    const openTasks = () => entry.getByRole("button", { name: "任务", exact: true }).first().click();
    const task = page.getByRole("main", { name: "任务面板" });
    const row = task.locator(".tt-row").filter({ hasText: title });
    const button = (name: string) => task.getByRole("button", { name, exact: true });
    const picker = task.getByLabel("执行智能体");
    const selectedName = "项目助手 · 445566";
    await openTasks();
    if (phone) {
      await button("语音对话").click();
      const voice = page.getByRole("dialog", { name: "语音对话" });
      const recipient = voice.getByLabel("对话对象");
      await recipient.selectOption({ label: selectedName });
      await expect(recipient).toHaveValue(second);
      await expect(voice.getByText("和" + selectedName + "对话")).toBeVisible();
      await voice.getByRole("button", { name: "挂断" }).click();
    }
    await row.click();
    const option = (id: string) => picker.locator(`option[value="${id}"]`);
    await expect(option(first)).toHaveText("项目助手 · 112233");
    await expect(option(second)).toHaveText(selectedName);
    await expect(option("east_123456")).toHaveText("同事 · east_123456");
    await expect(option("west_123456")).toHaveText("同事 · west_123456");
    await expect(option("reading")).toHaveText("读书助手");
    await expect(picker).toHaveValue("");
    await expect(button("确认派发")).toBeDisabled();
    if (!phone) {
      await button("交给中枢").click();
      const center = page.locator(".sa-shell:visible");
      const target = center.getByLabel("收件执行目标");
      await target.selectOption({ label: selectedName });
      await expect(target).toHaveValue(second);
      await expect(center.locator(".sa-route-preview strong")).toHaveText(selectedName);
      await openTasks();
      if (!(await picker.isVisible())) await row.click();
    }
    await picker.selectOption({ label: selectedName });
    const changeAvailability = async (online: number) => {
      await db.run("UPDATE bots SET online=? WHERE id=?", [online, second]);
      await button("刷新任务").click();
      await expect(option(second)).toHaveText(selectedName + (online ? "" : " · 离线"));
      await expect(picker).toHaveValue(second);
    };
    await changeAvailability(0);
    await expect(button("确认派发")).toBeDisabled();
    await changeAvailability(1);
    await expect(button("确认派发")).toBeEnabled();
    if (process.env.QA_OUT) await page.screenshot({ path: join(process.env.QA_OUT, `assignee-${width}.png`) });
    await button("确认派发").click();
    await expect(button("审批并派发")).toBeVisible();
    await expect(task.locator(".tt-assigned")).toContainText(selectedName);
    await expect(row.locator(".tt-owner")).toHaveText(selectedName);
    const saved = await hub.superAgentEngine!.getTask("owner", taskId);
    expect(saved).toMatchObject({ targetBotId: second, state: "awaiting_approval", prompt: title });
    await button("审批并派发").click();
    for (const id of [first, second]) expect(await hub.store.pendingForBot(id)).toHaveLength(0);
    // Both agents only exist inside this temporary host. Inspect their outboxes.
    await button("已核对，确认操作").click();
    await expect.poll(() => hub.store.pendingForBot(second)).toHaveLength(1);
    expect(await hub.store.pendingForBot(first)).toHaveLength(0);
    expect(await hub.superAgentEngine!.getTask("owner", taskId)).toMatchObject({
      targetBotId: second, botName: "项目助手", prompt: title,
    });
    await expect(task.locator(".tt-assigned")).toContainText(selectedName);
    await expect(row.locator(".tt-owner")).toHaveText(selectedName);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});
