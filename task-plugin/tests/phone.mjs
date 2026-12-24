// A fresh browser on a phone, without an existing conversation or online agent.
import { strict as assert } from "node:assert";
import { launchTaskBrowser } from "./browser.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubServer } from "../../dist/src/hub/server.js";
import { prepareReadmePairing, pairReadmeDevice } from "../../scripts/readme-pairing.mjs";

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
  await button("添加待办").tap();
  await tasks.getByLabel("快速添加任务").fill("明早九点前整理访谈记录");
  assert.match(await tasks.locator(".tt-detected").innerText(), /明天 09:00/);
  await button("添加").tap();
  await row.waitFor();
  assert.match(await row.innerText(), /明天 09:00/);
  await row.tap();
  await button("编辑").tap();
  await tasks.getByLabel("详细备注").fill(memo);
  await button("保存").tap();
  await tasks.locator(".tt-note").filter({ hasText: memo }).waitFor();
  await capture("phone-detail");
  const back = () =>
    page.evaluate(() => !window.dispatchEvent(new Event("tarocub-native-back", { cancelable: true })));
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
  await button("任务列表").tap();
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
  const bounds = await touchTarget.boundingBox();
  assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44);
  await touchTarget.tap({ position: { x: 5, y: 5 } });
  await tasks.getByRole("checkbox", { name: /重新打开 .*整理访谈记录/ }).tap();
  await tasks.getByRole("checkbox", { name: /标记完成 .*整理访谈记录/ }).waitFor();
  await button("返回聊天").tap();
  await entry.waitFor();
  console.log(
    "Fresh phone session, 320/375/390 px, create, edit, reload, done and reopen passed without bots.",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
