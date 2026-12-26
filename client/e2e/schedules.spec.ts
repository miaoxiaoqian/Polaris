import { preparePairing } from "./fixtures/pairing-invite.js";
import { expectOneDisclosure } from "./fixtures/disclosure-assertions.js";
import { test, expect, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { hashSecret } from "../../src/hub/auth.js";
import { attachGateway } from "../../src/gateway/service.js";
import { createCoreServiceRuntime } from "../../src/core/runtime.js";
import { CronStore } from "../../src/state/cron-store.js";
import { CronScheduler } from "../../src/runtime/cron-scheduler.js";
import { clickAppAction } from "./fixtures/desktop-actions.js";
import { openWorkspacePage, waitForClientOnline } from "./fixtures/mobile.js";
async function pair(page:Page,hub:HubServer) {
  await page.goto(hub.url);await preparePairing(page, hub); await page.getByRole("button",{name:"配对此设备",exact:true}).click();
  await hub.auth.approve(await page.getByLabel("配对码",{exact:true}).innerText(),"local-owner");
  await page.getByLabel("配对码",{exact:true}).waitFor({state:"hidden"});await waitForClientOnline(page);
}
async function scheduleHost(handleAuthorizedMessage = async () => ({ text: "scheduled fixture reply" }), origin?: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "schedules-ui-"));
  const stateDir = path.join(root, "bot");
  await mkdir(stateDir);
  await writeFile(path.join(stateDir, "config.json"), JSON.stringify({ engine: "codex", locale: "zh", timezone: "Asia/Shanghai" }));
  const hub = await HubServer.start({ stateDir: path.join(root, "hub"), clientDir: path.resolve("dist"), origins: origin ? [origin] : undefined });
  const secret = randomBytes(32).toString("base64url");
  await hub.store.db.run("INSERT INTO bots(id,name,secret_hash) VALUES('alpha','研究助手',?)", [hashSecret(secret)]);
  const runtime = createCoreServiceRuntime();
  const gateway = await attachGateway({
    stateDir, botId: "alpha", secret, url: hub.url.replace("http", "ws") + "/instance", runtime,
    bridge: { handleAuthorizedMessage },
  });
  const store = new CronStore(stateDir);
  const scheduler = new CronScheduler({ store, stateDir, executor: (job, signal) => gateway.runCron!(job, signal) });
  await scheduler.start();
  runtime.cronRuntime = { store, scheduler };
  const close = async () => {
    await scheduler.stop();
    await gateway.disconnect();
    await hub.close();
    await rm(root, { recursive: true, force: true });
  };
  return { hub, store, gateway, scheduler, close };
}

test("quick schedule discards the first draft and saves only on the chosen host", async ({ page }) => {
  const a = await scheduleHost();
  const b = await scheduleHost(undefined, a.hub.url);
  const open = async () => {
    await page.keyboard.press("ControlOrMeta+p");
    const input = page.getByLabel("搜索对话、智能体或命令");
    await expect(input).toBeFocused();
    await input.fill("＞定时");
    await expect(page.getByRole("option", { selected: true })).toContainText("新建定时任务");
    await input.press("Enter");
  };
  try {
    await a.hub.profile.update({ name: "北区主机", revision: 0 });
    await b.hub.profile.update({ name: "南区主机", revision: 0 });
    await pair(page, a.hub);
    const dialog = page.locator(".scheduled-tasks:visible");
    await open();
    await expect(dialog.locator(".runtime-host-label")).toHaveText("运行于 北区主机");
    await dialog.getByRole("button", { name: "关闭定时任务" }).click();
    await expect(dialog).toBeHidden();

    await clickAppAction(page, "连接另一台主机");
    await page.getByLabel("Hub 地址", { exact: true }).fill(b.hub.url);
    await preparePairing(page, b.hub);
    await page.getByRole("button", { name: "配对此设备", exact: true }).click();
    const code = page.getByLabel("配对码", { exact: true });
    await b.hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await waitForClientOnline(page);
    await open();
    const chooser = page.getByRole("dialog", { name: "选择运行主机" });
    await expect(chooser).toContainText("选择运行定时任务的主机。执行时，这台主机和 Bot 都需要在线。");
    await expect(chooser.getByRole("button", { name: "取消新建定时任务" })).toBeVisible();
    await expect(chooser.getByRole("button", { name: /南区主机/ })).toBeEnabled();
    await chooser.getByRole("button", { name: /北区主机/ }).click();
    await expect(dialog.locator(".runtime-host-label")).toHaveText("运行于 北区主机");
    const name = dialog.getByLabel("任务名称", { exact: true });
    await name.fill("每天核对食材");
    await dialog.getByRole("button", { name: "关闭定时任务" }).click();
    await dialog.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(name).toHaveValue("每天核对食材");
    await dialog.getByRole("button", { name: "关闭定时任务" }).click();
    await dialog.getByRole("button", { name: "确认放弃草稿" }).click();
    await expect(dialog).toBeHidden();
    expect(await a.store.list()).toEqual([]);
    expect(await b.store.list()).toEqual([]);
    expect(await a.hub.store.conversations("owner")).toHaveLength(0);
    expect(await b.hub.store.conversations("owner")).toHaveLength(0);

    await open();
    await chooser.getByRole("button", { name: /南区主机/ }).click();
    await expect(dialog.locator(".runtime-host-label")).toHaveText("运行于 南区主机");
    await expect(name).not.toHaveValue("每天核对食材");
    await name.fill("南区核对清单");
    await dialog.getByLabel("任务内容", { exact: true }).fill("核对一次出行清单");
    await dialog.getByLabel("任务时区", { exact: true }).fill("Asia/Shanghai");
    await dialog.getByLabel("执行频率", { exact: true }).selectOption("once");
    await dialog.getByLabel("执行日期与时间", { exact: true }).fill("2035-01-02T09:00");
    await dialog.getByRole("button", { name: "创建定时任务", exact: true }).click();
    await expect(dialog.locator(".schedule-item")).toHaveCount(1);
    expect(await b.store.list()).toMatchObject([{ description: "南区核对清单", targetAt: "2035-01-02T01:00:00.000Z" }]);
    expect(await b.hub.store.conversations("owner")).toHaveLength(1);
    expect(await a.store.list()).toEqual([]);
    expect(await a.hub.store.conversations("owner")).toHaveLength(0);
  } finally {
    await page.close();
    await Promise.all([a.close(), b.close()]);
  }
});

test("create from the plus menu, retry a lost receipt, edit and pause across desktop and phone",async({browser},info)=>{
  test.setTimeout(90_000);
  const { hub, store, gateway, close } = await scheduleHost();
  const desktopContext=await browser.newContext({serviceWorkers:"block",viewport:{width:1360,height:900}}),phoneContext=await browser.newContext({serviceWorkers:"block",viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const desktop=await desktopContext.newPage(),phone=await phoneContext.newPage();
  const errors:string[]=[];for(const p of [desktop,phone])p.on("pageerror",e=>errors.push(e.message));
  try {
    await pair(desktop,hub);await clickAppAction(desktop,"新建定时任务");
    const dialog=desktop.locator(".scheduled-tasks");
    await dialog.getByLabel("任务名称",{exact:true}).fill("每天整理项目进展");
    await dialog.getByLabel("任务内容",{exact:true}).fill("检查项目进展，生成一份简短日报。");
    await dialog.getByLabel("任务时区",{exact:true}).fill("Asia/Shanghai");
    await dialog.getByLabel("执行频率",{exact:true}).selectOption("weekdays");
    await dialog.getByLabel("执行时间",{exact:true}).fill("09:30");
    await desktop.screenshot({path:info.outputPath("schedule-create-desktop.png"),animations:"disabled"});
    let allowReply=false;
    await desktop.route("**/api/bots/alpha/schedules",async route=>{
      if(route.request().method()==="POST"&&!allowReply){await route.fetch();await route.abort();}else await route.continue();
    });
    await dialog.getByRole("button",{name:"创建定时任务",exact:true}).click();await expect(dialog.getByRole("button",{name:"重试保存",exact:true})).toBeVisible();
    await expect(dialog.getByRole("button", { name: "执行 Bot", exact: true })).toBeDisabled();
    await expect(dialog.locator(".schedule-bot-restriction")).toHaveText("保存尚未确认，暂不能更换 Bot");
    allowReply=true;await dialog.getByRole("button",{name:"重试保存",exact:true}).click();await expect(dialog.getByText("定时任务已保存。",{exact:true})).toBeVisible();
    expect(await store.list()).toHaveLength(1);expect(await hub.store.conversations("owner")).toHaveLength(1);
    await expectOneDisclosure(dialog.locator(".schedule-details > summary"));
    expect((await store.list())[0]).toMatchObject({cronExpr:"30 9 * * 1-5",timezone:"Asia/Shanghai",sessionMode:"new_per_run",deliveryMode:"agent"});
    await pair(phone,hub);await openWorkspacePage(phone,"定时任务");
    const mobile=phone.locator(".scheduled-tasks");await expect(mobile.locator(".schedule-item")).toHaveCount(1);
    await mobile.getByRole("button",{name:"暂停任务",exact:true}).click();await expect(mobile.getByRole("button",{name:"启用任务",exact:true})).toBeVisible();
    await dialog.getByRole("button",{name:"刷新",exact:true}).click();await expect(dialog.getByRole("button",{name:"启用任务",exact:true})).toBeVisible();
    // A lost toggle response may already have applied. Each click is a new
    // request, so the dialog reads the actual task instead of replaying it.
    let toggles=0,reject=false;
    await desktop.route("**/api/bots/alpha/schedules",async route=>{
      if(route.request().method()!=="POST"){await route.continue();return;}
      toggles++;
      if(reject)await route.fulfill({status:403,contentType:"application/json",body:JSON.stringify({error:"conversation_forbidden"})});
      else{await route.fetch();await route.abort();}
    });
    await dialog.getByRole("button",{name:"启用任务",exact:true}).click();
    await expect(dialog.getByRole("alert")).toHaveText("未能确认操作结果，请核对最新状态后再试。");
    await expect(dialog.getByRole("button",{name:"暂停任务",exact:true})).toBeVisible();
    expect(toggles).toBe(1);expect((await store.list())[0]?.enabled).toBe(true);
    // A rejection did not apply and is not reported as unknown.
    reject=true;await dialog.getByRole("button",{name:"暂停任务",exact:true}).click();
    await expect(dialog.getByRole("alert")).toHaveText("操作未完成，请重试。");
    await expect(dialog.getByRole("button",{name:"暂停任务",exact:true})).toBeVisible();
    expect(toggles).toBe(2);expect((await store.list())[0]?.enabled).toBe(true);
    await desktop.unroute("**/api/bots/alpha/schedules");
    await dialog.getByRole("button",{name:"暂停任务",exact:true}).click();await expect(dialog.getByRole("button",{name:"启用任务",exact:true})).toBeVisible();
    await expect(dialog.getByRole("alert")).toHaveCount(0);expect((await store.list())[0]?.enabled).toBe(false);
    await dialog.getByRole("button",{name:"编辑",exact:true}).click();await dialog.getByLabel("任务名称",{exact:true}).fill("修改后的日报");
    await expect(dialog.getByRole("button", { name: "执行 Bot", exact: true })).toBeDisabled();
    await expect(dialog.locator(".schedule-bot-restriction")).toHaveText("编辑时不能更换执行 Bot");
    await dialog.getByLabel("执行时间",{exact:true}).fill("10:15");await dialog.getByRole("button",{name:"保存修改",exact:true}).click();
    await expect(dialog.locator(".schedule-item")).toContainText("修改后的日报");
    // Converting a loaded daily/workday task to weekly must offer a real
    // weekday and save that selection even when the user does not touch it.
    for (const frequency of ["daily", "weekdays"]) {
      await dialog.getByRole("button",{name:"编辑",exact:true}).click();
      await dialog.getByLabel("执行频率",{exact:true}).selectOption(frequency);
      await dialog.getByRole("button",{name:"保存修改",exact:true}).click();
      await expect(dialog.locator(".schedule-item")).toHaveCount(1);
      await dialog.getByRole("button",{name:"编辑",exact:true}).click();
      await dialog.getByLabel("执行频率",{exact:true}).selectOption("weekly");
      const week = dialog.getByRole("group", { name: "星期", exact: true });
      await expect(week.getByRole("button", { pressed: true }), `${frequency} converts to a valid default weekday`).toHaveAccessibleName("周一");
      await dialog.getByRole("button",{name:"保存修改",exact:true}).click();
      await expect(dialog.locator(".schedule-item")).toHaveCount(1);
      expect.soft((await store.list())[0]?.cronExpr, `${frequency} converts to a weekly schedule`).toBe("15 10 * * 1");
    }
    await mobile.getByRole("button",{name:"刷新",exact:true}).click();await expect(mobile.locator(".schedule-item")).toContainText("修改后的日报");
    const originalId = (await store.list())[0]!.id;
    await mobile.getByRole("button", { name: "编辑", exact: true }).click();
    for (const name of ["周五", "周三"]) await mobile.getByRole("button", { name, exact: true }).click();
    await mobile.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect(mobile.locator(".schedule-cadence")).toContainText("每周一、周三、周五 10:15");
    expect(await store.list()).toMatchObject([{ id: originalId, enabled: false, cronExpr: "15 10 * * 1,3,5" }]);
    await dialog.getByRole("button", { name: "刷新", exact: true }).click();
    await expect(dialog.locator(".schedule-cadence")).toContainText("每周一、周三、周五 10:15");
    await dialog.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(dialog.locator(".schedule-week button[aria-pressed=true]")).toHaveText(["周一", "周三", "周五"]);
    await dialog.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect(dialog.locator(".schedule-item")).toHaveCount(1);
    expect((await store.get(originalId))?.cronExpr).toBe("15 10 * * 1,3,5");
    await phone.screenshot({path:info.outputPath("schedule-list-mobile.png"),animations:"disabled"});
    await mobile.getByRole("button",{name:"新建定时任务",exact:true}).click();
    await mobile.getByLabel("任务名称",{exact:true}).fill("单次任务");await mobile.getByLabel("任务内容",{exact:true}).fill("执行一次检查");
    await mobile.getByLabel("任务时区",{exact:true}).fill("Asia/Shanghai");await mobile.getByLabel("执行频率",{exact:true}).selectOption("once");
    await mobile.getByLabel("执行日期与时间",{exact:true}).fill("2035-01-02T09:00");
    await phone.screenshot({path:info.outputPath("schedule-create-mobile.png"),animations:"disabled"});
    expect(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await mobile.getByRole("button",{name:"创建定时任务",exact:true}).click();await expect(mobile.locator(".schedule-item")).toHaveCount(2);
    const once=(await store.list()).find(j=>j.description==="单次任务");expect(once).toMatchObject({targetAt:"2035-01-02T01:00:00.000Z",runOnce:true,deliveryMode:"agent"});
    await mobile.locator(".schedule-item").filter({hasText:"单次任务"}).getByRole("button",{name:"删除",exact:true}).click();
    await mobile.getByRole("button",{name:"确认删除任务",exact:true}).click();await expect(mobile.locator(".schedule-item")).toHaveCount(1);expect(await hub.store.conversations("owner")).toHaveLength(2);
    // A supported legacy record with no targetAt stays visible alongside healthy
    // jobs and opens an empty time input, without inventing a next execution.
    const healthy = (await store.list())[0]!;
    const legacy = await store.add({ channel:"lark",chatId:healthy.chatId,userId:healthy.userId,larkChatId:healthy.larkChatId,cronExpr:healthy.cronExpr,prompt:"保留旧提醒内容",description:"旧单次任务",runOnce:true,enabled:false,timezone:"Asia/Shanghai" });
    await mobile.getByRole("button",{name:"刷新",exact:true}).click();await expect(mobile.locator(".schedule-item")).toHaveCount(2);
    const missing = mobile.locator(".schedule-item").filter({hasText:"旧单次任务"});
    await expect(missing.getByRole("alert")).toHaveText("执行时间缺失，请编辑或删除此任务。");
    await expect(missing.locator(".schedule-next")).toContainText("需要修复");
    await expect(missing.getByRole("button",{name:"启用任务",exact:true})).toBeDisabled();
    await missing.getByRole("button",{name:"编辑",exact:true}).click();
    await expect(mobile.getByLabel("执行日期与时间",{exact:true})).toHaveValue("");
    await mobile.getByLabel("执行日期与时间",{exact:true}).fill("2036-01-02T09:00");
    await mobile.getByRole("button",{name:"保存修改",exact:true}).click();await expect(missing).toBeVisible();
    await expect(missing.getByRole("alert")).toHaveCount(0);
    expect((await store.get(legacy.id))?.targetAt).toBe("2036-01-02T01:00:00.000Z");
    await missing.getByRole("button",{name:"删除",exact:true}).click();
    await mobile.getByRole("button",{name:"确认删除任务",exact:true}).click();await expect(mobile.locator(".schedule-item")).toHaveCount(1);
    expect(await store.get(healthy.id)).toEqual(healthy);
    await gateway.disconnect();await mobile.getByRole("button",{name:"刷新",exact:true}).click();await expect(mobile.getByRole("alert")).toContainText("调度器尚未连接");await expect(mobile.getByRole("button",{name:"启用任务",exact:true})).toBeDisabled();
    expect(errors).toEqual([]);
  } finally {await Promise.allSettled([desktopContext.close(),phoneContext.close()]);await close();}
});

test("a paired phone watches a real timer start and finish, then opens the single reply", async ({ browser }) => {
  test.setTimeout(60_000);
  let runs = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reply = "示例简报已整理完成";
  const { hub, store, scheduler, close } = await scheduleHost(async () => {
    runs++;
    await held;
    return { text: reply };
  });
  const phone = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const chat = await hub.store.createConversation("owner", ["alpha"], "示例简报", "schedule_results");
    await pair(phone, hub);
    const writes: string[] = [], resultReads: string[] = [];
    phone.on("request", request => {
      if (request.url().includes("/bots/alpha/schedules") && request.method() !== "GET") writes.push(request.method());
      if (request.url().includes("/result?messageId=")) resultReads.push(request.url());
    });
    // Arm the actual timer only after the phone shows the pending schedule.
    const targetAt = new Date(Date.now() + 2_000).toISOString();
    const job = await store.add({
      channel: "lark", chatId: 1, userId: 2, chatType: "private", larkChatId: chat.id, conversationKey: `lark:${chat.id}`,
      cronExpr: "0 7 * * *", runOnce: true, targetAt, timezone: "Asia/Shanghai",
      description: "单次简报", prompt: "整理示例计划", deliveryMode: "agent", sessionMode: "new_per_run",
    });
    await openWorkspacePage(phone, "定时任务");
    const card = phone.locator(".scheduled-tasks .schedule-item");
    await expect(card.locator(".schedule-next time")).toHaveAttribute("datetime", targetAt);
    await scheduler.refresh();
    await expect(card.locator(".schedule-last")).toContainText("已启动", { timeout: 16_000 });
    await expect(card.getByRole("button", { name: "启用任务" })).toBeDisabled();
    release();
    await expect(card.locator(".schedule-last")).toContainText("调度完成", { timeout: 16_000 });
    expect(resultReads).toHaveLength(0);
    await card.getByRole("button", { name: /查看结果/ }).click();
    await expect(card.locator(".schedule-answer-text")).toHaveText(reply);
    const record = (await store.get(job.id))!.runHistory[0]!;
    expect(resultReads).toHaveLength(1);
    expect(resultReads[0]).toContain("/schedules/" + job.id + "/result?messageId=" + record.resultMessageId);
    await card.getByRole("button", { name: /收起结果/ }).click();
    await expect(card.locator(".schedule-answer-text")).toHaveCount(0);
    await card.locator(".schedule-details summary").click();
    await expect(card.locator(".schedule-history li")).toHaveCount(1);
    await card.locator(".schedule-history").getByRole("button", { name: /查看结果/ }).click();
    await expect(card.locator(".schedule-history .schedule-answer-text")).toHaveText(reply);
    expect(resultReads).toHaveLength(2);
    await card.getByRole("button", { name: /^结果对话/ }).click();
    await expect(phone.locator("[data-message-id]").getByText(reply, { exact: true })).toBeVisible();
    await openWorkspacePage(phone, "定时任务");
    await card.getByRole("button", { name: /查看结果/ }).click();
    await expect(card.locator(".schedule-answer-text")).toHaveText(reply);
    await hub.store.deleteMessages("owner", chat.id, { messageIds: [record.resultMessageId!] });
    await expect(card.locator(".schedule-answer-text")).toHaveCount(0);
    await expect(card.getByRole("button", { name: "复制结果" })).toHaveCount(0);
    await expect(card.getByRole("alert")).toContainText("无法查看这次结果");
    expect(resultReads).toHaveLength(3);
    expect((await store.get(job.id))?.runHistory).toEqual([expect.objectContaining({ success: true })]);
    expect(runs).toBe(1);
    expect(writes).toEqual([]);
  } finally {
    release();
    await phone.close();
    await close();
  }
});

for (const checklist of [false, true]) test(`save a private schedule answer once, then find the original from the paired phone's task list (${checklist ? "checklist" : "plain"})`, async ({ browser }) => {
  const reply = "今日采购\n" + (checklist ? "- [ ] " : "") + "番茄 2 个\n待确认：燕麦库存";
  let turns = 0;
  const { hub, store, scheduler, close } = await scheduleHost(async () => {
    turns++;
    return { text: reply };
  });
  const phone = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const chat = await hub.store.createConversation("owner", ["alpha"], "采购测试", "test_schedule_todo");
    await pair(phone, hub);
    const job = await store.add({
      channel: "lark", chatId: 1, userId: 2, chatType: "private", larkChatId: chat.id, conversationKey: "lark:" + chat.id,
      cronExpr: "30 7 * * *", timezone: "Asia/Shanghai", sessionMode: "new_per_run",
      description: "训练和食材", prompt: "整理清单", deliveryMode: "agent",
    });
    await scheduler.runJobNow(job.id);
    const writes: string[] = [];
    phone.on("request", req => {
      if (req.url().endsWith("/result") && req.method() === "POST") writes.push(req.postData()!);
    });
    await openWorkspacePage(phone, "定时任务");
    const card = phone.locator(".scheduled-tasks .schedule-item");
    await card.getByRole("button", { name: /查看结果/ }).click();
    await expect(card.locator(".schedule-answer-text")).toHaveText(reply);
    await card.getByRole("button", { name: "加入待办" }).click();
    const title = card.getByRole("textbox", { name: "待办标题" });
    await expect(title).toHaveValue("训练和食材");
    await title.fill("  ");
    await expect(card.getByRole("button", { name: "保存待办" })).toBeDisabled();
    await card.getByRole("button", { name: "取消", exact: true }).click();
    expect(writes).toHaveLength(0);
    await card.getByRole("button", { name: "加入待办" }).click();
    await title.fill("下班买菜");
    await card.getByRole("button", { name: "保存待办" }).click();
    await expect(card.getByRole("button", { name: "查看待办" })).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toContain("番茄");
    await card.getByRole("button", { name: /收起结果/ }).click();
    await card.locator(".schedule-details summary").click();
    await card.locator(".schedule-history").getByRole("button", { name: /查看结果/ }).click();
    await card.getByRole("button", { name: "查看待办" }).click();
    const detail = phone.getByRole("region", { name: "任务详情" });
    await expect(detail.getByRole("heading", { name: "下班买菜" })).toBeVisible();
    const tomatoes = detail.getByRole("checkbox", { name: "番茄 2 个" });
    if (checklist) {
      await expect(detail).toContainText("待确认：燕麦库存");
      await expect(detail.locator(".tt-memo").getByRole("checkbox")).toHaveCount(1);
      await tomatoes.tap();
      await expect(tomatoes).toBeChecked();
      await expect(detail.locator(".tt-progress")).toHaveText("1/1");
    } else {
      await expect(detail).toContainText(reply);
      await expect(tomatoes).toHaveCount(0);
    }
    await expect(detail.getByRole("button", { name: "设置截止时间" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "修改分类 · 未分类" })).toBeVisible();
    await expect(detail.getByRole("button", { name: "复制标题" })).toBeVisible();
    await detail.getByRole("button", { name: "编辑", exact: true }).click();
    await detail.getByRole("textbox", { name: "任务名称" }).fill("下班去超市");
    await expect(detail.getByRole("textbox", { name: "详细备注" })).toHaveValue(reply.replace("- [ ] ", "- [x] "));
    await detail.getByRole("button", { name: "保存", exact: true }).click();
    await expect(detail.getByRole("heading", { name: "下班去超市" })).toBeVisible();
    if (checklist) await expect(tomatoes).toBeChecked();
    await detail.getByRole("button", { name: "查看原消息" }).click();
    await expect(phone.locator("[data-message-id]").getByText("番茄 2 个", { exact: false }).first()).toBeVisible();
    expect(turns).toBe(1);
    expect(writes).toHaveLength(1);
  } finally {
    await phone.close();
    await close();
  }
});
