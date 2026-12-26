import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { preparePairing } from "./fixtures/pairing-invite.js";
import { waitForClientOnline } from "./fixtures/mobile.js";

for (const width of [390, 1360]) test(`task cancellation distinguishes queue and execution at ${width}px`, async ({ browser }) => {
  const root = await mkdtemp(join(tmpdir(), "polaris-cancel-"));
  const hub = await HubServer.start({ stateDir: root, clientDir: resolve("dist"), host: "127.0.0.1", port: 0 });
  const phone = width < 760;
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width, height: 844 },
    locale: "zh-CN", hasTouch: phone });
  try {
    const engine = hub.superAgentEngine!;
    const { db } = hub.store;
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    await db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('writer','整理助手','unused','custom-acp',1)");
    const stops: string[] = [];
    engine["hooks"].stopBot = async (_bot, params) => {
      stops.push(params.messageId);
      return { stopped: stops.length === 1 };
    };
    const cases = [
      ["待领取的计划", "已取消任务，未领取的消息已从队列移除。"],
      ["已领取的周报", "已取消任务，执行端已确认停止。"],
      ["需核对的记录", "已取消任务，执行端尚未确认停止。请检查原会话。"],
    ] as const;
    const messages: string[] = [];
    for (const [i, [prompt]] of cases.entries()) {
      const { task } = await engine.createTask("owner", { requestId: "cancel-" + i, prompt, targetBotId: "writer", autoStart: true });
      expect(task.messageId).toBeTruthy();
      messages.push(task.messageId!);
      if (i) await db.run("UPDATE deliveries SET dispatched=1 WHERE message_id=?", [task.messageId]);
    }
    await engine.reconcile("owner");
    await page.goto(hub.url);
    await page.getByLabel("主机名称").fill("Polaris");
    await preparePairing(page, hub);
    await page.getByRole("button", { name: "配对此设备", exact: true }).click();
    const code = page.getByLabel("配对码", { exact: true });
    await hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await waitForClientOnline(page);
    const entry = phone ? page.getByRole("navigation", { name: "主导航" }) : page;
    await entry.getByRole("button", { name: "任务", exact: true }).first().click();
    const task = page.getByRole("main", { name: "任务面板" });
    const button = (name: string) => task.getByRole("button", { name, exact: true });
    for (const [i, [prompt, expected]] of cases.entries()) {
      await task.locator(".tt-row").filter({ hasText: prompt }).click();
      await button("取消任务").click();
      await button("已核对，确认操作").click();
      await expect(task.getByRole("status").filter({ hasText: expected })).toBeVisible();
      await expect(button("取消任务")).toHaveCount(0);
      expect(stops).toEqual(messages.slice(1, i + 1));
      expect((await hub.store.pendingForBot("writer")).map(m => m.id)).not.toContain(messages[0]);
      await button(phone ? "返回任务列表" : "关闭详情").click();
    }
  } finally {
    await page.close();
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});
