import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../src/hub/server.js";
import { preparePairing } from "./fixtures/pairing-invite.js";
import { waitForClientOnline } from "./fixtures/mobile.js";

for (const width of [390, 1360]) test(`find pending decisions among tasks at ${width}px without dispatching`, async ({ browser }) => {
  const root = await mkdtemp(join(tmpdir(), "polaris-review-"));
  const hub = await HubServer.start({ stateDir: root, clientDir: resolve("dist"), host: "127.0.0.1", port: 0 });
  const phone = width < 760;
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width, height: 844 },
    locale: "zh-CN", hasTouch: phone });
  const errors: string[] = [], writes: string[] = [];
  page.on("pageerror", err => errors.push(err.message));
  const capture = async (name: string) => {
    if (process.env.QA_OUT) await page.screenshot({ path: join(process.env.QA_OUT, `review-${name}-${width}.png`) });
  };
  try {
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    const engine = hub.superAgentEngine!;
    const db = hub.store.db;
    const create = async (title: string, state: string, category: string) => {
      const { task } = await engine.createTask("owner", {
        requestId: crypto.randomUUID(), prompt: title, autoStart: false, acceptanceCriteria: "逐项核对",
      });
      await db.transaction(async () => {
        await db.run("UPDATE sa_tasks SET state=?,result=? WHERE id=?", [state,
          state === "completed" ? "三项议题均已整理，待你核对。" : null, task.id]);
        await db.run("INSERT INTO task_plugin_details(owner_id,task_id,deadline,notes,category,revision) VALUES('owner',?,'',?,?,1)",
          [task.id, state === "completed" ? "核对关键结论。".repeat(22) + "最后一条备注" : "", category]);
      });
      return task.id;
    };
    const ready = await create("核对周会纪要", "completed", "工作");
    const approval = await create("提交本周报告", "awaiting_approval", "工作");
    const input = await create("补充训练时间", "waiting_input", "健身");
    await create("校对访谈笔记", "running", "工作");
    const ordinary = "补充冰箱里的食材";
    await db.run("INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at) VALUES('todo','owner','manual','qa','one',?,?)",
      [ordinary, Date.now()]);
    // Force a server-side filtered read in one layout. The other uses the local list.
    if (!phone) await db.transaction(async () => {
      await db.run(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<301)
        INSERT INTO task_plugin_items(id,owner_id,source,scope,external_id,text,received_at)
        SELECT 'todo_'||i,'owner','manual','archive',i,'日常记录',i FROM seq`);
      await db.run(`INSERT INTO task_plugin_details(owner_id,task_id,notes,deadline,revision)
        SELECT owner_id,id,'','2028-05-01',1 FROM task_plugin_items WHERE scope='archive'`);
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
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && /^\/api\/(task-panel|superagent)/.test(path)) writes.push(path);
    });
    await entry.getByRole("button", { name: "任务", exact: true }).first().click();
    const task = page.getByRole("main", { name: "任务面板" });
    const tabs = task.getByRole("group", { name: "任务状态" });
    const view = (label: string) => tabs.locator("button").filter({ hasText: label });
    const review = view("待确认");
    const rows = task.locator(".tt-row");
    const row = (text: string) => rows.filter({ hasText: text });
    const button = (name: string) => task.getByRole("button", { name, exact: true });
    const category = task.getByLabel("按分类筛选"), source = task.getByLabel("按来源筛选");
    await expect(review.locator("small")).toHaveText("3");
    await capture("all");
    await review.click();
    await expect(rows).toHaveCount(3);
    await expect(row("核对周会纪要")).toContainText("待验收");
    await expect(row("提交本周报告")).toContainText("待审批");
    await expect(row("补充训练时间")).toContainText("等待输入");
    await expect(row(ordinary)).toHaveCount(0);
    await expect(task.locator(".tt-line input[type=checkbox]")).toHaveCount(0);
    await capture("only");
    for (const testWidth of (phone ? [320, 350, 375, 460, 390] : [598, 728, 812, 844, 956, 990, 1024, 1100, 1360])) {
      await page.setViewportSize({ width: testWidth, height: 844 });
      const layout = await tabs.evaluate(el => {
        const probe = el.cloneNode(true) as HTMLElement;
        const buttons = [...probe.querySelectorAll("button")];
        for (const button of buttons) {
          const number = button.querySelector("small") ?? button.appendChild(document.createElement("small"));
          number.textContent = "999+";
        }
        el.replaceWith(probe);
        try {
          return {
            fits: probe.clientWidth > 0 && probe.scrollWidth <= probe.clientWidth + 1 &&
              buttons.every(b => b.scrollWidth <= b.clientWidth + 1),
            labels: buttons.filter(b => b.getBoundingClientRect().height > 0).length,
            clickable: buttons.every(b => b.getBoundingClientRect().width >= 32),
          };
        } finally {
          probe.replaceWith(el);
        }
      });
      expect(layout, String(testWidth)).toEqual({ fits: true, labels: 7, clickable: true });
      // Native selects can ellipsize four full-width characters without
      // making their scrollWidth exceed their clientWidth.
      const slots = await task.locator(".tt-tools select").evaluateAll(filters => filters.map(filter => {
        const style = getComputedStyle(filter);
        const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        return (filter.clientWidth - padding) / parseFloat(style.fontSize);
      }));
      expect(slots, String(testWidth)).toHaveLength(2);
      expect(Math.min(...slots), String(testWidth)).toBeGreaterThanOrEqual(4);
    }
    await category.selectOption({ label: "工作" });
    await expect(rows).toHaveCount(2);
    await expect(review.locator("small")).toHaveText("2");
    await source.selectOption({ label: "手动" });
    await expect(rows).toHaveCount(0);
    await expect(review).toHaveAttribute("aria-pressed", "true");
    await source.selectOption({ label: "全部来源" });
    await expect(rows).toHaveCount(2);
    const search = task.getByLabel("搜索任务", { exact: true });
    await search.fill("最后一条备注");
    await expect(rows).toHaveCount(1);
    await row("核对周会纪要").click();
    const accept = button("验收通过");
    await expect(accept).toBeEnabled();
    expect(writes).toEqual([]);
    await accept.click();
    await expect.poll(async () => (await engine.getTask("owner", ready)).userAcceptedAt).toBeTruthy();
    await expect(rows).toHaveCount(0);
    await expect(button("清除筛选")).toBeVisible();
    await button("清除筛选").click();
    await expect(review.locator("small")).toHaveText("2");
    await review.click();
    await expect(rows).toHaveCount(2);
    await row("提交本周报告").click();
    await button("审批并派发").click();
    await expect(button("已核对，确认操作")).toBeVisible();
    await expect.poll(async () => (await engine.getTask("owner", approval)).state).toBe("awaiting_approval");
    // A pending confirmation must remain bound to its original task version.
    await db.run("UPDATE sa_tasks SET version=version+1 WHERE id=?", [approval]);
    await button("刷新任务").click();
    await expect(task.getByText("任务已更新，请核对后重新操作。")).toBeVisible();
    await expect(button("已核对，确认操作")).toHaveCount(0);
    // Another device saves after the click but before the host receives this approval.
    await page.route("**/api/superagent/tasks/" + approval + "/approve", async route => {
      await engine.updateTask("owner", approval, { prompt: "补充最新数据后提交报告" });
      await route.continue();
    }, { times: 1 });
    await button("审批并派发").click();
    await button("已核对，确认操作").click();
    await expect(task.getByRole("status").filter({ hasText: "任务已更新，请核对后重新操作。" })).toBeVisible();
    await expect(task.getByText("补充最新数据后提交报告", { exact: false }).first()).toBeVisible();
    await expect(button("已核对，确认操作")).toHaveCount(0);
    expect((await db.get<{ n: number }>("SELECT COUNT(*) n FROM sa_approvals"))?.n).toBe(0);
    await button(phone ? "返回任务列表" : "关闭详情").click();
    await db.run("UPDATE sa_tasks SET state='running',version=version+1 WHERE id IN (?,?)", [input, approval]);
    await button("刷新任务").click();
    await expect(task.getByText("没有待确认的任务", { exact: true })).toBeVisible();
    await expect(review).toHaveAttribute("aria-pressed", "true");
    await view("全部").click();
    await expect(review).toHaveCount(0);
    await db.run("UPDATE sa_tasks SET state='waiting_input',version=version+1 WHERE id=?", [input]);
    await button("刷新任务").click();
    await expect(review.locator("small")).toHaveText("1");
    await review.click();
    await expect(rows).toHaveCount(1);
    // A host downgrade must not present an unfiltered page as decisions.
    await page.route("**/api/task-panel?**", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      delete json.reviewFilter;
      await route.fulfill({ response, json });
    });
    await button("刷新任务").click();
    await expect(review).toHaveCount(0);
    await expect(view("全部")).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveCount(phone ? 5 : 300);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toContain("/accept");
    expect(writes[1]).toContain("/approve");
    expect((await db.get<{ n: number }>("SELECT COUNT(*) n FROM sa_execution_attempts"))?.n).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await hub.close();
    await rm(root, { recursive: true, force: true });
  }
});
