import { expect, test, type Page } from "@playwright/test";
import { openSettings } from "./fixtures/settings.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { preparePairing } from "./fixtures/pairing-invite.js";
import { waitForClientOnline } from "./fixtures/mobile.js";

test.use({ viewport: { width: 1360, height: 836 }, locale: "zh-CN" });

async function withPalette(page: Page, run: (hub: HubServer, chats: Record<string, string>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "polaris-jump-"));
  const hub = await HubServer.start({ stateDir: root, clientDir: resolve("dist"), host: "127.0.0.1", port: 0 });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    for (const id of ["north_112233", "south_445566"]) {
      await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES(?,'项目助手','unused','custom-acp',1)", [id]);
    }
    const first = await hub.store.createConversation("owner", ["north_112233"], "秋季计划", "fall");
    const second = await hub.store.createConversation("owner", ["south_445566"], "冬季计划", "winter");
    await page.goto(hub.url);
    await page.getByLabel("主机名称").fill("Polaris");
    await preparePairing(page, hub);
    await page.getByRole("button", { name: "配对此设备", exact: true }).click();
    const code = page.getByLabel("配对码", { exact: true });
    await hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await waitForClientOnline(page);
    await page.getByRole("button", { name: "快捷命令面板", exact: true }).click();
    await expect(page.getByLabel("搜索对话、智能体或命令")).toBeFocused();
    await run(hub, { 秋季计划: first.id, 冬季计划: second.id });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("keep the highlighted conversation when new messages reorder the command palette", async ({ page }) => {
  await withPalette(page, async (hub, chats) => {
    const input = page.getByLabel("搜索对话、智能体或命令");
    const list = page.getByRole("listbox", { name: "快捷结果" });
    await input.fill("计划");
    const options = list.getByRole("option");
    await expect(options).toHaveCount(2);
    const selected = list.getByRole("option", { selected: true });
    await input.press("ArrowDown");
    const chosen = await selected.locator("strong").innerText();
    await hub.store.publishBotMessage(chosen === "秋季计划" ? "north_112233" : "south_445566", {
      conversationId: chats[chosen]!, blocks: [{ type: "text", text: "稍后继续" }],
    });
    await expect(options.first()).toContainText(chosen);
    await expect(selected).toContainText(chosen);
    await input.press("Enter");
    await expect(list).toBeHidden();
    await expect(page.getByRole("heading", { name: chosen, exact: true })).toContainText(chosen);
  });
});

test("never open the replacement row when a highlighted chat is archived", async ({ page }) => {
  await withPalette(page, async (hub, chats) => {
    const input = page.getByLabel("搜索对话、智能体或命令");
    const list = page.getByRole("listbox", { name: "快捷结果" });
    await input.fill("计划");
    const options = list.getByRole("option");
    await expect(options).toHaveCount(2);
    const chosen = await options.first().locator("strong").innerText();
    const archived = await hub.store.updateConversation("owner", chats[chosen]!, { archived: true });
    await hub["broadcastConversation"](archived, client => client.conversationIds.has(archived.id));
    await expect(options).toHaveCount(1);
    await input.press("Enter");
    await expect(list).toBeVisible();
    await expect(list.getByRole("option", { selected: true })).toHaveCount(0);
    await expect(page.getByText("原选项已移出列表，请重新选择。")).toBeVisible();
    await input.press("ArrowUp");
    await expect(list.getByRole("option", { selected: true })).toHaveCount(1);
    await input.press("Enter");
    await expect(list).toBeHidden();
  });
});

test("match a namesake by its displayed suffix and open only that agent's conversation", async ({ page }) => {
  await withPalette(page, async () => {
    const input = page.getByLabel("搜索对话、智能体或命令");
    const list = page.getByRole("listbox", { name: "快捷结果" });
    await input.fill("项目助手 112233");
    const matches = list.getByRole("option");
    await expect(matches).toHaveCount(2);
    await expect(matches.first()).toContainText("秋季计划");
    await expect(matches.last()).toContainText("项目助手 · 112233");
    await expect(matches.last().locator(".qcp-main")).toHaveAttribute("title", "项目助手 · 112233");
    await expect(list).not.toContainText("445566");
    await input.press("ArrowDown");
    await input.press("Enter");
    await expect(list).toBeHidden();
    await expect(page.getByRole("heading", { name: "秋季计划", exact: true })).toBeVisible();
    const label = page.locator(".conversation-main:visible .header-bot-name .bot-name-label");
    await expect(label).toHaveText("项目助手 · 112233");
    await expect.poll(() => label.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  });
});

test("filter commands from chats and keep focus and Enter inside the active control", async ({ page }) => {
  await withPalette(page, async () => {
    const input = page.getByLabel("搜索对话、智能体或命令");
    const list = page.getByRole("listbox", { name: "快捷结果" });
    await input.fill(">");
    await expect(list.getByText("新建定时任务", { exact: true })).toBeVisible();
    await expect(list).not.toContainText("项目助手");
    await input.fill("＞ 待办");
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option")).toContainText("打开任务面板");
    await input.press("Tab");
    const clear = page.getByRole("button", { name: "清除搜索", exact: true });
    await expect(clear).toBeFocused();
    await clear.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.press("Shift+Tab");
    await expect(input).toBeFocused();
    await input.fill(">待办");
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(input).toBeFocused();
    await input.press("Enter");
    await expect(list).toBeHidden();
    await expect(page.getByRole("main", { name: "任务面板" })).toBeVisible();
  });
});

for (const [lang, close, name, keyword, expected] of [
  ["en", "Close settings", "Command palette", "tasks", "Open tasks"],
  ["ja", "設定を閉じる", "コマンドパレット", "タスクを開く", "タスクを開く"],
] as const) test(`jump with translated commands and leave titles untouched (${lang})`, async ({ page }) => {
  await withPalette(page, async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "快捷命令面板", exact: true })).toBeFocused();
    await openSettings(page);
    await page.locator("#language").selectOption(lang);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await page.getByRole("button", { name: close, exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
    const input = page.getByRole("dialog").getByRole("combobox");
    await expect(input).toBeFocused();
    await expect(page.getByRole("listbox")).toContainText("秋季计划");
    await input.fill("> " + keyword);
    const selected = page.getByRole("option", { selected: true });
    await expect(selected).toHaveCount(1);
    await expect(selected).toContainText(expected);
    expect(await input.getAttribute("aria-activedescendant")).toEqual(await selected.getAttribute("id"));
    await input.press("Escape");
    await expect(input).toHaveValue("");
    await input.press("Escape");
    await expect(page.getByRole("button", { name, exact: true })).toBeFocused();
  });
});

test("keyboard open, clear, close and reopen keep the message draft and focus", async ({ page }) => {
  await withPalette(page, async () => {
    await page.keyboard.press("Escape");
    const composer = page.getByRole("textbox", { name: "消息", exact: true });
    const input = page.getByLabel("搜索对话、智能体或命令");
    const dialog = page.getByRole("dialog", { name: "快速跳转与命令面板" });
    await composer.fill("先把计划写好");
    await composer.press("ControlOrMeta+p");
    await expect(input).toBeFocused();
    await input.fill("＞ 定时");
    await expect(dialog.getByRole("option", { selected: true })).toContainText("新建定时任务");
    await input.press("Escape");
    await expect(input).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("先把计划写好");
    await composer.press("ControlOrMeta+p");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.press("ControlOrMeta+p");
    await expect(dialog).toBeHidden();
    await expect(composer).toBeFocused();
  });
});

test("pick a theme and show only the current desktop binding for new conversations", async ({ page }) => {
  await withPalette(page, async () => {
    const input = page.getByLabel("搜索对话、智能体或命令");
    const selected = page.getByRole("option", { selected: true });
    await input.fill(">新建对话");
    await expect(selected.locator("kbd")).toHaveCount(0);
    await input.fill(">深色");
    await input.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // Keep the browser's existing paired transport. Simulate a Windows
    // preference change using the same bridge as keyboard-shortcuts.spec.
    await page.evaluate(() => {
      window.tarobotDesktop = {
        version: 1, engine: "electron", platform: "win32", on: () => () => {},
        invoke: async () => { throw new Error("fixture_ipc_unavailable"); },
        openSocket: async () => { throw new Error("fixture_native_socket_unavailable"); },
      };
    });
    const configure = async (bindings: Record<string, string>) => page.evaluate(values => {
      const key = "tarobot.keyboard-shortcuts.v1";
      localStorage.setItem(key, JSON.stringify(values));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, bindings);
    await configure({ new_conversation: "Mod+Shift+U" });
    await page.getByRole("button", { name: "快捷命令面板", exact: true }).click();
    await input.fill(">新建对话");
    await expect(selected.locator("kbd")).toHaveText("Ctrl + Shift + U");
    await configure({ toggle_side: "Mod+N" });
    await expect(selected.locator("kbd")).toHaveCount(0);
  });
});
