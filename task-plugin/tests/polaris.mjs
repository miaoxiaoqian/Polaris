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
  connectAnotherReadmeHost,
} from "../../scripts/readme-pairing.mjs";
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_PACKAGE || "../../client/node_modules/playwright",
);
const out = process.env.QA_OUT || tmpdir();
const dir = await mkdtemp(join(tmpdir(), "tb-ui-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  port: 0,
  host: "127.0.0.1",
});
let browser, page, second;
try {
  await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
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
  if (process.env.QA_TWO) {
    second = await HubServer.start({
      stateDir: join(dir, "other"),
      origins: [hub.url],
      port: 0,
      host: "127.0.0.1",
    });
    await second.profile.update({ name: "Review Lab", revision: (await second.profile.read()).revision });
    await connectAnotherReadmeHost(page);
    await page.getByLabel("主机名称").fill("Review Lab");
    await page.getByLabel("Hub 地址").fill(second.url);
    await prepareReadmePairing(page, second);
    await pairReadmeDevice(page, second);
    await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
  }
  await page.locator('[title^="SuperAgent 中枢"]:visible').first().click();
  const main = page.locator(".sa-shell:visible");
  const button = (name) => main.getByRole("button", { name, exact: true });
  await main.locator("textarea").fill("删除临时文件");
  await main.locator(".sa-route-preview").waitFor();
  await main.getByRole("radio", { name: "自动托管" }).click();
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
  await main.getByRole("radio", { name: "观察模式" }).click();
  await main.locator(".sa-intake-input").fill("整理会议纪要");
  await main.locator(".sa-route-preview").waitFor();
  await main.locator(".pol-options summary").click();
  await main.getByPlaceholder("新项目名称").fill("Polaris QA");
  await button("创建项目").click();
  await main.getByPlaceholder("项目记忆", { exact: false }).fill("使用简体中文");
  await button("保存记忆").click();
  await button("插入草稿").click();
  assert.match(await main.locator(".sa-intake-input").inputValue(), /使用简体中文/);
  await button("提交待审").click();
  await button("派发").waitFor();
  const notes = await hub.superAgentEngine.listTasks("owner", { state: "pending" });
  assert.ok(notes.some((t) => t.projectId && t.prompt.includes("使用简体中文")));
  await button("暂停派发").click();
  await button("已核对，确认操作").click();
  await button("恢复").waitFor();
  await button("列表").click();
  if (process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-desktop.png") });
  await page.setViewportSize({ width: 850, height: 760 });
  await button("恢复").waitFor();
  if (process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-narrow.png") });
  await button("取消任务").click();
  await button("已核对，确认操作").click();
  await main.locator(".pol-detail small").first().filter({ hasText: "已取消" }).waitFor();
  assert.equal((await counts()).n, 1);
  if (second) {
    await page.setViewportSize({ width: 1330, height: 850 });
    const task = (await hub.superAgentEngine.listTasks("owner")).find((t) => t.messageId);
    await hub.store.publishBotMessage(task.targetBotId, {
      conversationId: task.conversationId,
      replyTo: task.messageId,
      status: "complete",
      blocks: [{ type: "text", text: "已完成模拟检查，未修改文件。" }],
    });
    await hub.store.acknowledgeDelivery(task.targetBotId, task.messageId);
    await hub.superAgentEngine.reconcile("owner");
    await button("刷新").click();
    await main.locator(".pol-list .pol-card").filter({ hasText: "删除临时文件" }).click();
    await main.getByText("交给另一台主机复核", { exact: true }).click();
    await main.getByLabel("复核主机").selectOption({ index: 1 });
    await main.getByPlaceholder("填写允许共享的复核摘要").fill("仅复核这一段测试摘要");
    await main.locator(".pol-context button").filter({ hasText: "发送至" }).click();
    await main.getByText(/目标主机已登记/).waitFor();
    const [review] = await second.superAgentEngine.listTasks("owner");
    assert.equal(review.handoff.summary, "仅复核这一段测试摘要");
    assert.deepEqual(review.handoff.fileRefs, []);
    assert.equal(review.messageId, null);
    console.log("PASS: two paired hosts, summary-only review handoff");
  }
  // Optional local metric, deliberately isolated from real user data and remote agents.
  if (process.env.QA_BENCH) {
    await page.setViewportSize({ width: 1330, height: 850 });
    await page.emulateMedia({ colorScheme: "dark" });
    await button("刷新").click();
    const results = [];
    let offset = 0;
    for (const size of [100, 1000, 5000]) {
      await hub.store.db.serial(() =>
        hub.store.db.run(
          `
        WITH RECURSIVE series(n) AS (SELECT ? UNION ALL SELECT n+1 FROM series WHERE n<?)
        INSERT INTO sa_tasks(id,owner_id,request_id,title,prompt,result,state,risk,created_at,updated_at)
        SELECT 'sample_'||n,'owner','request_'||n,'示例任务 '||n,?,?,'completed','LOW',?,?+n FROM series`,
          [offset + 1, size, "a".repeat(1024), "b".repeat(2048), Date.now(), Date.now()],
        ),
      );
      offset = size;
      const bytes = async (compact) =>
        Buffer.byteLength(
          JSON.stringify({ tasks: await hub.superAgentEngine.listTasks("owner", { limit: 300 }, compact) }),
        );
      const full = await bytes(false),
        compact = await bytes(true);
      assert.ok(compact < full);
      await button("刷新").click();
      await main
        .locator(".pol-list")
        .getByText("示例任务 " + size, { exact: true })
        .waitFor();
      const delays = await main.evaluate(async (root) => {
        const readings = [];
        for (let i = 0; i < 30; i++) {
          const card = root.querySelectorAll(".pol-list .pol-card")[i % 2];
          const title = card.querySelector("strong").textContent;
          const start = performance.now();
          card.click();
          do {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (performance.now() - start > 5000) throw Error("task selection timed out");
          } while (root.querySelector(".pol-detail h3")?.textContent !== title);
          readings.push(Math.round(performance.now() - start));
        }
        return readings.sort((a, b) => a - b);
      });
      results.push({ size, full, compact, medianMs: delays[14], p95Ms: delays[28] });
    }
    console.log(JSON.stringify(results));
  }
  assert.deepEqual(errors, []);
  console.log("PASS: paired browser, high-risk approval, board, pause and cancel");
} catch (error) {
  if (page && process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-error.png") });
  console.error(
    (
      await page
        ?.locator(".sa-shell:visible")
        .innerText({ timeout: 500 })
        .catch(() => "")
    )?.slice(0, 500),
  );
  throw error;
} finally {
  await browser?.close();
  await second?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}
