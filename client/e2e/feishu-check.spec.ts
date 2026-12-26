// Paired, real task host. All requests to Feishu are handled by the fixture.
import { expect, test } from "@playwright/test";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { preparePairing } from "./fixtures/pairing-invite.js";
import { waitForClientOnline } from "./fixtures/mobile.js";

for (const width of [390, 1360]) test(`Feishu inbox check at ${width}px is explicit, private and reflects only the current binding`, async ({ browser }) => {
  test.setTimeout(45_000);
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 760, locale: "zh-CN" });
  const root = await mkdtemp(join(tmpdir(), "polaris-inbox-"));
  const hub = await HubServer.start({ stateDir: root, clientDir: resolve("dist"), host: "127.0.0.1", port: 0 });
  const checks = { history: 0, chat: 0, writes: 0 };
  const hidden = /oc_example|ou_example|cli_example|synthetic-key|private-details|offline-bearer/;
  const stopped = Promise.withResolvers<void>();
  let mode: "denied" | "ready" | "pending" = "denied";
  const transport: typeof fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith("/tenant_access_token/internal"))
      return Response.json({ code: 0, tenant_access_token: "offline-bearer", expire: 7200 });
    if (init?.method === "GET" && pathname.endsWith("/messages")) {
      if (searchParams.get("page_size") === "1") checks.history++;
      return Response.json({ code: 0, data: { items: [] } });
    }
    if (init?.method === "GET" && pathname.endsWith("/chats/oc_example")) {
      checks.chat++;
      if (mode === "denied") return Response.json({ code: 99991672, msg: "private-details" }, { status: 400 });
      if (mode === "pending") await stopped.promise;
      return Response.json({ code: 0, data: { chat_mode: "p2p" } });
    }
    checks.writes++;
    throw Error("unexpected provider call");
  };
  const plugin = (hub as unknown as { taskPanel: { transport: typeof fetch; reloadChannels(): Promise<void> } }).taskPanel;
  plugin.transport = transport;
  const bind = async (name: string) => {
    const feishu = { appId: "cli_example_" + name, secret: "synthetic-key", chatId: "oc_example",
      users: ["ou_example"], since: Math.floor(Date.now() / 1000) - 60 };
    const temp = join(root, "next.json");
    await writeFile(temp, JSON.stringify({ feishu }), { mode: 0o600 });
    await rename(temp, join(root, "task-channels.json"));
    await plugin.reloadChannels();
  };
  try {
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    await page.goto(hub.url);
    await page.getByLabel("主机名称").fill("Polaris");
    await preparePairing(page, hub);
    await page.getByRole("button", { name: "配对此设备", exact: true }).click();
    const code = page.getByLabel("配对码", { exact: true });
    await hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await waitForClientOnline(page);
    const entry = width < 760 ? page.getByRole("navigation", { name: "主导航" }) : page;
    await entry.getByRole("button", { name: "任务", exact: true }).first().click();
    const task = page.getByRole("main", { name: "任务面板" });
    await task.getByRole("button", { name: "收件", exact: true }).click();
    const rows = task.getByRole("group", { name: "收件状态" });
    await expect(rows).toBeVisible();
    await expect(rows.getByText("仅收件", { exact: true })).toHaveCount(0);
    const verify = rows.getByRole("button", { name: "检查飞书", exact: true });
    await expect(verify).toHaveCount(0);
    await bind("one");
    await expect(verify).toBeEnabled({ timeout: 10_000 });
    await expect(rows).toContainText("仅收件");
    expect(checks).toEqual({ history: 0, chat: 0, writes: 0 });
    expect((await verify.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (width < 760) await verify.tap();
    else await verify.click();
    const status = rows.getByRole("status");
    await expect(status).toContainText("im:chat:read");
    await expect(rows).toContainText("仅收件无需此权限");
    await expect(rows).not.toContainText(hidden);
    if (process.env.QA_OUT) await rows.screenshot({ path: join(process.env.QA_OUT, `inbox-denied-${width}.png`) });
    mode = "ready";
    const retry = rows.getByRole("button", { name: "重新检查", exact: true });
    await retry.click();
    await expect(status).toContainText("单聊核验均通过");
    await expect(rows).toContainText("仅收件");
    await expect(rows).not.toContainText(hidden);
    expect(await rows.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (process.env.QA_OUT) await task.screenshot({ path: join(process.env.QA_OUT, `inbox-ready-${width}.png`) });
    mode = "pending";
    await retry.click();
    await expect.poll(() => checks.chat).toBe(3);
    await expect(rows.getByRole("button", { name: "检查中…" })).toBeDisabled();
    await bind("two");
    await expect(verify).toBeEnabled({ timeout: 10_000 });
    stopped.resolve();
    await expect(status).toBeEmpty();
    expect(checks).toEqual({ history: 3, chat: 3, writes: 0 });
  } finally {
    stopped.resolve();
    await page.close();
    await hub.close();
    await rm(root, { force: true, recursive: true });
  }
});
