// Use a disposable Hub and the real browser pairing flow. Never send a billable prompt.
import { testTodos } from "./todo.mjs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { launchTaskBrowser } from "./browser.mjs";
import { HubServer } from "../../dist/src/hub/server.js";

import {
  prepareReadmePairing,
  pairReadmeDevice,
  connectAnotherReadmeHost,
} from "../../scripts/readme-pairing.mjs";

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
  if (process.env.QA_LEAD)
    await hub.store.db.serial(() =>
      hub.store.db.run(
        "INSERT INTO bots(id,name,secret_hash,engine,online,role) VALUES('lead_qa','调度负责人','unused','custom-acp',1,'dispatcher')",
      ),
    );
  browser = await launchTaskBrowser(dir);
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
  const center = page.locator(".sa-shell:visible");
  const tasks = page.getByRole("main", { name: "任务面板" });
  const main = center.or(tasks);
  const openCenter = () => page.locator('[title^="SuperAgent 中枢"]:visible').first().click();
  const button = (name) => main.getByRole("button", { name, exact: true });
  if (process.env.QA_LEAD) {
    for (let n = 0; n < 2; n++) {
      await button("与 调度负责人 讨论").click();
      await page.locator(".conversation-main:visible").waitFor();
      const conversations = await hub.store.conversations("owner", { hidden: true });
      const lead = conversations.filter((c) => c.botIds.includes("lead_qa"));
      assert.equal(lead.length, 1);
      assert.equal((await hub.store.pendingForBot("lead_qa")).length, 0);
      await openCenter();
    }
    console.log("PASS: open and reuse dispatcher discussion without sending a message");
  }
  await center.locator(".sa-intake-row > .sa-intake-input").fill("删除临时文件");
  await main.locator(".sa-route-preview").waitFor();
  await main.getByRole("radio", { name: "自动托管" }).click();
  if (process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-center.png") });
  await button("提交审批").click();
  await tasks.waitFor();
  await button("审批并派发").waitFor();
  const counts = () =>
    hub.store.db.serial(() => hub.store.db.get("SELECT COUNT(*) n FROM sa_execution_attempts"));
  assert.equal((await counts()).n, 0);

  await button("审批并派发").click();
  await button("返回").click();
  assert.equal((await counts()).n, 0);
  await button("审批并派发").click();
  await button("已核对，确认操作").click();
  await button("打开执行会话").waitFor();
  assert.equal(await tasks.locator(".tt-row").count(), 1);
  await openCenter();
  assert.equal(await center.locator(".tt-row, .pol-grid").count(), 0);
  await center
    .locator(".sa-current")
    .filter({ hasText: /主机已受理|执行中/ })
    .waitFor();
  await button("查看任务").click();
  await button("打开执行会话").waitFor();
  await openCenter();
  assert.equal((await counts()).n, 1);
  await main.getByRole("radio", { name: "手动确认" }).click();
  await main.locator(".sa-intake-row > .sa-intake-input").fill("整理会议纪要");
  await main.locator(".sa-route-preview").waitFor();
  await main.locator(".pol-options summary").click();
  await main.getByPlaceholder("新项目名称").fill("Polaris QA");
  await button("创建项目").click();
  await main.getByPlaceholder("项目记忆", { exact: false }).fill("使用简体中文");
  await button("保存记忆").click();
  await button("插入草稿").click();
  assert.match(await main.locator(".sa-intake-row > .sa-intake-input").inputValue(), /使用简体中文/);
  await button("提交到任务").click();
  await button("派发").waitFor();
  const notes = await hub.superAgentEngine.listTasks("owner", { state: "pending" });
  assert.ok(notes.some((t) => t.projectId && t.prompt.includes("使用简体中文")));
  await button("暂停派发").click();
  await button("已核对，确认操作").click();
  await button("恢复").waitFor();

  if (process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-desktop.png") });
  await page.setViewportSize({ width: 850, height: 760 });
  await button("恢复").waitFor();
  if (process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-narrow.png") });
  await button("取消任务").click();
  await button("已核对，确认操作").click();
  await tasks.locator(".pol-detail .tt-state").first().filter({ hasText: "已取消" }).waitFor();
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
    await button("刷新任务").click();
    await tasks.locator(".tt-row").filter({ hasText: "删除临时文件" }).click();
    await main.getByText("交给另一台主机复核", { exact: true }).click();
    await main.getByLabel("复核主机").selectOption({ index: 1 });
    await main.getByPlaceholder("填写允许共享的复核摘要").fill("仅复核这一段测试摘要");
    await main.locator(".pol-context button").filter({ hasText: "发送至" }).click();
    await main.getByText(/目标主机已登记/).waitFor();
    const [review] = await second.superAgentEngine.listTasks("owner");
    assert.equal(review.handoff.summary, "仅复核这一段测试摘要");
    assert.deepEqual(review.handoff.fileRefs, []);
    assert.equal(review.messageId, null);
    const picker = tasks.getByLabel("任务主机");
    const original = await picker.inputValue();
    await button("查看复核任务").click();
    await tasks.locator(".pol-detail pre").filter({ hasText: "仅复核这一段测试摘要" }).waitFor();
    assert.notEqual(await picker.inputValue(), original);
    assert.equal((await second.superAgentEngine.getTask("owner", review.id)).messageId, null);
    await picker.selectOption(original);
    await tasks.locator(".tt-row").filter({ hasText: "删除临时文件" }).click();
    await button("验收通过").waitFor();
    console.log("PASS: two paired hosts, summary-only review handoff and direct link to the target task");
    if (process.env.QA_TODO) await testTodos({ hub, page, tasks, button, out });
  }
  // Optional local metric, deliberately isolated from real user data and remote agents.
  if (process.env.QA_BENCH) {
    await page.setViewportSize({ width: 1330, height: 850 });
    await page.emulateMedia({ colorScheme: "dark" });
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
        compact = await bytes(true),
        unified = Buffer.byteLength(JSON.stringify(await hub.taskPanel.read("owner", {})));
      assert.ok(compact < full);
      await button("刷新任务").click();
      await tasks
        .locator(".tt-rows")
        .getByText("示例任务 " + size, { exact: true })
        .waitFor();
      const requests = { lists: 0, details: 0 };
      const countRequest = (req) => {
        const path = new URL(req.url()).pathname;
        if (path === "/api/task-panel") requests.lists++;
        if (/^\/api\/superagent\/tasks\/sample_/.test(path)) requests.details++;
      };
      page.on("request", countRequest);
      const delays = await tasks.evaluate(async (root) => {
        const readings = [];
        for (let i = 0; i < 30; i++) {
          const card = [...root.querySelectorAll(".tt-row")].filter((row) =>
            row.querySelector("strong")?.textContent.startsWith("示例任务"),
          )[i % 2];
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
      page.off("request", countRequest);
      assert.ok(requests.lists <= 1, "card selection reloaded the whole task queue");
      assert.ok(requests.details >= 29);
      results.push({ size, full, compact, unified, ...requests, medianMs: delays[14], p95Ms: delays[28] });
    }
    console.log(JSON.stringify(results));
    await button("关闭详情").click();
    assert.equal(await tasks.locator(".tt-row").count(), 300, "out-of-page focus leaked into the list");
    const tabs = tasks.locator(".tt-tabs");
    const allCount = tabs.getByRole("button").first().locator("small");
    assert.equal(await allCount.textContent(), "999+");
    assert.ok(Number(await allCount.getAttribute("title")) >= 5000);
    for (const width of [957, 1024, 1080]) {
      await page.setViewportSize({ width, height: 800 });
      // Size the widest possible set of counters without changing React's nodes.
      const fits = await tabs.evaluate((el) => {
        const probe = el.cloneNode(true);
        for (const button of probe.querySelectorAll("button")) {
          const count = button.querySelector("small") ?? button.appendChild(document.createElement("small"));
          count.textContent = "999+";
        }
        el.replaceWith(probe);
        try {
          return probe.clientWidth > 0 && probe.scrollWidth <= probe.clientWidth + 1;
        } finally {
          probe.replaceWith(el);
        }
      });
      assert.ok(fits, "status filters overflow at " + width);
    }
    console.log("PASS: all six filters fit with four-digit totals and retain the real count");
    for (const width of [1330, 375, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 800 });
      await page.waitForTimeout(250);
      const add = button("添加待办");
      const onScreen = (element) =>
        element.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.top >= 0 &&
            r.bottom <= window.innerHeight &&
            r.left >= 0 &&
            r.right <= window.innerWidth &&
            el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
          );
        });
      assert.ok(await onScreen(add), "quick add must be visible on the first screen at " + width);
      const scroll = tasks.locator(".tt-rows");
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      assert.ok(await onScreen(add));
      await add.click();
      const quick = tasks.getByLabel("快速添加任务");
      await quick.fill("明早九点前核对会议清单");
      await tasks.locator(".tt-detected").filter({ hasText: "明天 09:00" }).waitFor();
      assert.ok(await onScreen(quick), "quick entry is clipped at " + width);
      assert.ok(await onScreen(button("添加")));
      if (width === 375 && process.env.QA_OUT)
        await page.screenshot({ path: join(out, "polaris-quick.png"), animations: "disabled" });
      await quick.fill("");
      await quick.press("Escape");
      await scroll.evaluate((el) => {
        el.scrollTop = 0;
      });
    }
    await page.setViewportSize({ width: 1330, height: 850 });
    console.log("PASS: quick entry stays on screen for long lists at 320, 375 and 1330 px");
    await button("下一页").click();
    await tasks.locator(".tt-pages").getByText("第 2 页").waitFor();
    await tasks.locator(".tt-rows").getByText("示例任务 4600", { exact: true }).waitFor();
    await tasks.getByLabel("搜索任务").fill("示例任务 1234");
    await tasks.locator(".tt-rows").getByText("示例任务 1234", { exact: true }).click();
    await tasks.locator(".pol-detail h3").filter({ hasText: "示例任务 1234" }).waitFor();
    await tasks.getByLabel("搜索任务").clear();
    await tasks.locator(".tt-rows").getByText("示例任务 5000", { exact: true }).waitFor();
    console.log("PASS: paging and searching outside the latest 300 tasks");
    await hub.store.db.serial(() =>
      hub.store.db.run(
        "INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision) VALUES('owner','sample_1234',?,'',1)",
        ["备注".repeat(100) + "核对 ＲＣ－３ Café"],
      ),
    );
    await tasks.getByLabel("搜索任务").fill("rc-3 核对 CAFÉ");
    const match = tasks.locator(".tt-rows").getByText("示例任务 1234", { exact: true });
    await match.waitFor();
    assert.equal(await tasks.locator(".tt-row").count(), 1);
    await tasks.getByLabel("搜索任务").clear();
    await tasks.locator(".tt-rows").getByText("示例任务 5000", { exact: true }).waitFor();
    console.log("PASS: search finds a mixed-width word beyond a note preview and outside the first page");
    if (process.env.QA_SLOW_QUERY) {
      const search = tasks.getByLabel("搜索任务");
      const value = "示例任务 3210";
      const match = (url) => url.pathname === "/api/task-panel" && url.searchParams.get("q") === value;
      const { promise, resolve } = Promise.withResolvers();
      let requests = 0;
      const hold = async (route) => {
        requests++;
        await promise;
        await route.continue().catch(() => {});
      };
      await page.route(match, hold);
      try {
        const started = page.waitForRequest((r) => match(new URL(r.url())));
        await search.fill(value);
        await started;
        // A normal list refresh finishes while the independent search is on a slow link.
        await page.waitForResponse((res) => {
          const url = new URL(res.url());
          return (
            url.pathname === "/api/task-panel" && url.searchParams.has("known") && !url.searchParams.has("q")
          );
        });
        await page.waitForTimeout(550);
        resolve();
        await tasks.locator(".tt-rows").getByText(value, { exact: true }).waitFor();
        assert.equal(requests, 1, "a background refresh restarted the unfinished search");
        await search.clear();
        await tasks.locator(".tt-rows").getByText("示例任务 5000", { exact: true }).waitFor();
        console.log("PASS: slow full-text search survives a normal background refresh without restarting");
      } finally {
        resolve();
        await page.unroute(match, hold);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS: paired browser, high-risk approval, pause and cancel");
} catch (error) {
  if (page && process.env.QA_OUT) await page.screenshot({ path: join(out, "polaris-error.png") });
  console.error(
    (
      await page
        ?.locator(".sa-shell:visible,.tb-task:visible")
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
