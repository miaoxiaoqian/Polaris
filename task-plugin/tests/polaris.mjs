// Use a disposable Hub and the real browser pairing flow. Never send a billable prompt.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { HubServer } from "../../dist/src/hub/server.js";

import {
  prepareReadmePairing,
  pairReadmeDevice,

} from "../../scripts/readme-pairing.mjs";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "../../client/node_modules/playwright");
const out = process.env.QA_OUT || tmpdir();
const dir = await mkdtemp(join(tmpdir(), "tb-ui-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  port: 0,
  host: "127.0.0.1",
});
let browser, page;
try {
  await hub.profile.update({name:"Polaris Lab", revision:(await hub.profile.read()).revision});
  await hub.store.db.serial(() =>
    hub.store.db.run(
      "INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('agent_qa','Codex CLI','unused','custom-acp',1)",
    ),
  );
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
  page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1330, height: 850 } });
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(hub.url);
  await page.getByLabel("主机名称").fill("任务测试主机");
  await prepareReadmePairing(page, hub);
  await pairReadmeDevice(page, hub);
  await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
  await page.locator('[title^="SuperAgent 中枢"]:visible').first().click();
  const main = page.locator(".sa-shell:visible");
  const button = name => main.getByRole("button", { name, exact: true });
  await main.locator("textarea").fill("删除临时文件");
  await main.locator(".sa-route-preview").waitFor();
  await main.getByRole("radio", { name:"自动托管" }).click();
  await button("自动派发执行").click();
  await button("审批并派发").waitFor();
  const counts = () => hub.store.db.serial(() => hub.store.db.get("SELECT COUNT(*) n FROM sa_execution_attempts"));
  assert.equal((await counts()).n, 0);
  await button("看板").click();
  await button("审批并派发").click();
  await button("返回").click();
  assert.equal((await counts()).n, 0);
  await button("审批并派发").click();
  await button("已核对，确认操作").click();
  await button("打开会话").waitFor();
  assert.equal((await counts()).n, 1);
  await main.getByRole("radio", { name:"观察模式" }).click();
  await main.locator("textarea").fill("整理会议纪要");
  await button("提交待审").click();
  await button("派发").waitFor();
  await button("暂停派发").click();
  await button("已核对，确认操作").click();
  await button("恢复").waitFor();
  await button("列表").click();
  if (process.env.QA_OUT) await page.screenshot({path: join(out,"polaris-desktop.png")});
  await page.setViewportSize({width:850,height:760});
  await button("恢复").waitFor();
  if (process.env.QA_OUT) await page.screenshot({path: join(out,"polaris-narrow.png")});
  await button("取消任务").click();
  await button("已核对，确认操作").click();
  await main.locator(".pol-detail small").first().filter({hasText:"已取消"}).waitFor();
  assert.equal((await counts()).n, 1);
  assert.deepEqual(errors, []);
  console.log("PASS: paired browser, high-risk approval, board, pause and cancel");
} catch (error) {
  if (page && process.env.QA_OUT) await page.screenshot({ path: join(out,"polaris-error.png") });
  console.error((await page?.locator(".sa-shell:visible").innerText({timeout:500}).catch(()=>""))?.slice(0,500));
  throw error;
} finally {
  await browser?.close();
  await hub.close();
  await rm(dir, {recursive:true,force:true});
}
