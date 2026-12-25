import assert from "node:assert/strict";
import { HubError } from "../../dist/src/hub/errors.js";
import { join } from "node:path";
import { feishuPage, weixinPage } from "../../dist/src/hub/task-panel/inbox.js";
import { prepareReadmePairing, pairReadmeDevice } from "../../scripts/readme-pairing.mjs";
import { localDay } from "../../dist/src/task-deadline.js";

// Paired test hosts only. Imported messages and receipts are local fixtures.
export async function testTodos({ hub, page, tasks, button, out }) {
  const capture = async (name) => {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    if (process.env.QA_OUT)
      await page.screenshot({ path: join(out, "polaris-" + name + ".png"), animations: "disabled" });
  };
  const line = (text) => tasks.locator(".tt-line").filter({ hasText: text });
  const row = (text) => line(text).locator(".tt-row");
  const check = (text) => tasks.getByRole("checkbox", { name: new RegExp(text) });
  const action = (input) => hub.taskPanel.board.act("owner", input, async () => {});
  const today = new Date();
  const date = (offset) =>
    localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset));
  const attempts = async () =>
    hub.store.db.serial(
      async () => (await hub.store.db.get("SELECT COUNT(*) n FROM sa_execution_attempts")).n,
    );
  const before = await attempts();
  await button("验收通过").click();
  await tasks.locator(".pol-detail .tt-state").filter({ hasText: "已完成" }).waitFor();
  await button("关闭详情").click();
  await button("收件").click();
  const enabled = tasks.getByLabel("自动识别明确委托");
  assert.equal(await enabled.isChecked(), false);
  await enabled.click();
  await tasks.getByText(/可识别/).waitFor();
  assert.equal((await hub.taskPanel.read("owner")).capture, "requests");
  await button("关闭详情").click();
  const fs = feishuPage(
    [
      {
        message_id: "qa_fs",
        msg_type: "text",
        chat_id: "oc_demo",
        sender: { id: "ou_demo", sender_type: "user" },
        body: { content: JSON.stringify({ text: "请帮我明天下午三点前整理产品评审纪要" }) },
      },
    ],
    "oc_demo",
    ["ou_demo"],
    true,
  );
  const wx = weixinPage(
    [
      {
        message_type: 1,
        message_id: "qa_wx",
        from_user_id: "demo",
        item_list: [{ type: 1, text_item: { text: "麻烦核对一下下周的发布清单" } }],
      },
    ],
    "demo",
    true,
  );
  assert.equal(fs.length, 1);
  assert.equal(wx.length, 1);
  await hub.taskPanel.board.importPage("feishu", "test", fs, "1");
  await hub.taskPanel.board.importPage("weixin", "test", wx, "1");
  await hub.taskPanel.board.importPage("weixin", "test", wx, "2");
  await action({
    op: "create",
    requestId: crypto.randomUUID(),
    text: "确认首页交互细节",
    notes: "检查移动端的空状态和返回路径",
    deadline: date(-1),
  });
  await action({
    op: "create",
    requestId: crypto.randomUUID(),
    text: "准备本周工作小结",
    notes: "汇总已交付的功能、反馈和遗留问题",
    deadline: date(0),
  });
  await button("刷新任务").click();
  await row("产品评审纪要").waitFor();
  assert.match(await line("产品评审纪要").innerText(), /明天 15:00/);
  assert.equal(await row("发布清单").count(), 1);
  await button("新建任务").click();
  const title = tasks.getByLabel("任务内容");
  await title.fill("整理用户访谈记录");
  await tasks.getByLabel("截止日期").fill(date(0));
  await tasks.getByLabel("截止时刻").fill("18:30");
  const draftNotes = tasks.getByLabel("详细备注");
  await draftNotes.fill("重点记录首次使用的阻碍");
  await draftNotes.press("Enter");
  await draftNotes.pressSequentially("3");
  assert.equal(await draftNotes.inputValue(), "重点记录首次使用的阻碍\n3");
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    await draftNotes.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, ...flags });
  }
  assert.equal(await row("整理用户访谈记录").count(), 0);
  await draftNotes.fill("重点记录首次使用的阻碍，附三条原始反馈。");
  await draftNotes.press("Control+Enter");
  await button("标记完成").waitFor();
  assert.match(await line("整理用户访谈记录").innerText(), /18:30/);
  await button("编辑").click();
  const memo = "按使用场景分类，附三条原始反馈。";
  await draftNotes.fill(memo);
  await button("关闭详情").click();
  await row("整理用户访谈记录").getByText("有未保存的编辑").waitFor();
  assert.ok(await check("标记完成 整理用户访谈记录").isDisabled());
  await row("整理用户访谈记录").click();
  assert.equal(await draftNotes.inputValue(), memo);
  await draftNotes.press("Meta+Enter");
  await button("标记完成").waitFor();
  await tasks.locator(".tt-note").filter({ hasText: memo }).waitFor();
  await capture("detail");
  await button("编辑").click();
  await button("关闭详情").click();
  await row("整理用户访谈记录").getByText("有未保存的编辑").waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => !document.querySelector('.tt-line input[aria-label*="整理用户访谈记录"]')?.disabled,
  );
  console.log("PASS: multiline notes, single shortcut save, unsaved edit recovery and untouched checkbox");
  await check("标记完成 整理用户访谈记录").click();
  await check("重新打开 整理用户访谈记录").waitFor();
  await check("重新打开 整理用户访谈记录").click();
  await check("标记完成 整理用户访谈记录").waitFor();
  if (process.env.QA_SHARED) {
    const undo = tasks.locator(".tt-undo");
    await undo.getByText(/已重新打开.*整理用户访谈记录/).waitFor();
    await button("撤销").click();
    await undo.waitFor({ state: "detached" });
    await check("重新打开 整理用户访谈记录").click();
    await undo.getByText(/已重新打开.*整理用户访谈记录/).waitFor();
    const current = async () =>
      (await hub.taskPanel.board.read("owner", {})).items.find((r) => r.text === "整理用户访谈记录");
    const reopened = await current();
    const updated = memo + " 已补充。";
    await action({
      op: "update",
      id: reopened.id,
      revision: String(reopened.revision),
      deadline: reopened.deadline,
      notes: updated,
    });
    await button("撤销").click();
    await tasks.getByText(/任务已更新，未撤销/).waitFor();
    assert.equal(await undo.count(), 0);
    const protectedItem = await current();
    assert.equal(protectedItem.state, "queued");
    assert.equal(protectedItem.notes, updated);
    assert.equal(protectedItem.revision, reopened.revision + 1);
    await button("刷新任务").click();
    await row("整理用户访谈记录").getByText(updated).waitFor();
    console.log("PASS: undo reopens or completes only the acknowledged version, preserving a later edit");
  }
  assert.equal(await attempts(), before);
  await tasks.locator(".tt-tabs button").filter({ hasText: "今天" }).click();
  assert.equal(await tasks.locator(".tt-row").count(), 2);
  await tasks.locator(".tt-tabs button").first().click();
  await capture("todo");
  for (const width of [850, 760, 430, 375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(250);
    await row("整理用户访谈记录").waitFor();
    if (width === 375) await capture("mobile");
    await row("整理用户访谈记录").click();
    await button("标记完成").waitFor();
    if (width === 375) await capture("mobile-detail");
    const overflow = await tasks.evaluate((el) =>
      [el, ...el.querySelectorAll(".tt-bar,.tt-tools,.tt-detail,.tt-inbox,.tt-row")]
        .filter((e) => e.scrollWidth > e.clientWidth + 2)
        .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
    );
    assert.deepEqual(overflow, [], String(width) + JSON.stringify(overflow));
    const goBack = tasks.getByRole("button", { name: /^(?:返回任务列表|关闭详情)$/ });
    assert.equal(await goBack.count(), 1);
    await goBack.click();
  }
  await page.setViewportSize({ width: 1330, height: 850 });
  const category = tasks.getByLabel("按分类筛选");
  const origin = tasks.getByLabel("按来源筛选");
  const changeCategory = async (name, from, to) => {
    await row(name).click();
    await button("修改分类 · " + (from || "未分类")).click();
    if (to) await tasks.getByLabel("任务分类", { exact: true }).fill("  " + to + "  ");
    else await button("清除分类").click();
    await button("保存").click();
    await button("修改分类 · " + (to || "未分类")).waitFor();
    await button("关闭详情").click();
  };
  await changeCategory("产品评审纪要", "", "会议");
  await category.selectOption(":会议");
  await button("添加待办").click();
  const quick = tasks.getByLabel("快速添加任务");
  await quick.fill("明天 15:00 提交周报");
  assert.equal(await tasks.locator(".tt-detected").innerText(), "明天 15:00");
  await quick.fill("明天 15:00 的会议材料");
  assert.equal(await tasks.locator(".tt-detected").count(), 0);
  await quick.fill("明天中午十一点半前发我清单");
  assert.equal(await tasks.locator(".tt-detected").innerText(), "明天 11:30");
  await quick.fill("汇总截至今天的合同");
  assert.equal(await tasks.locator(".tt-detected").count(), 0);
  await quick.fill("周三前提交初稿，周五前交终稿");
  assert.equal(await tasks.locator(".tt-detected").count(), 0);
  await quick.fill("明天 15:00 准备周会");
  await quick.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(await row("准备周会").count(), 0);
  await quick.press("Enter");
  await row("准备周会").waitFor();
  assert.equal(await line("准备周会").locator(".tt-due").innerText(), "明天 15:00");
  assert.equal(await category.inputValue(), ":会议");
  assert.equal(await tasks.locator(".tt-row").count(), 2);
  await origin.selectOption("manual");
  await row("产品评审纪要").waitFor({ state: "hidden" });
  assert.equal(await tasks.locator(".tt-row").count(), 1);
  assert.equal(await row("准备周会").count(), 1);
  await quick.fill("核对报销凭证");
  await origin.selectOption("weixin");
  await button("清除筛选").click();
  assert.equal(await category.inputValue(), "all");
  assert.equal(await quick.inputValue(), "核对报销凭证");
  await quick.press("Enter");
  await row("核对报销凭证").waitFor();
  assert.equal(await line("核对报销凭证").locator(".tt-category").count(), 0);
  await changeCategory("准备周会", "会议", "");
  await changeCategory("产品评审纪要", "会议", "");
  console.log("PASS: category edits, quick-entry inheritance, combined source filter and clearing");
  await button("添加待办").click();
  await quick.fill("日常安排");
  await quick.press("Enter");
  await row("日常安排").waitFor();
  await button("查看详情").click();
  await tasks.locator(".tt-detail h3").filter({ hasText: "日常安排" }).waitFor();
  await button("移除").click();
  await button("撤销").waitFor();
  assert.equal(await row("日常安排").count(), 0);
  await button("撤销").click();
  await row("日常安排").waitFor();
  // A collapsed quick entry must keep the exact date the owner saw.
  await button("添加待办").click();
  const plan = "明天 15:00 核对日程";
  const planNote = "保留完整的个人记录。".repeat(250);
  await quick.fill(plan);
  await quick.press("Escape");
  await button("继续草稿").click();
  assert.equal(await tasks.getByLabel("截止日期").inputValue(), date(1));
  assert.equal(await tasks.getByLabel("截止时刻").inputValue(), "15:00");
  await draftNotes.fill(planNote);
  await button("添加任务").click();
  await tasks.locator(".tt-note-block .tt-note").filter({ hasText: planNote }).waitFor();
  await button("关闭详情").click();
  const schedule = line(plan).locator(".tt-date-action");
  const dialog = tasks.getByRole("dialog", { name: "截止时间" });
  const adjust = (name) => dialog.getByRole("button", { name, exact: true }).click();
  const planId = (await hub.taskPanel.board.read("owner", { search: "核对日程" })).items[0].id;
  const details = () => hub.taskPanel.board.details("owner", planId);
  const beforeMove = await details();
  // Search and the list are hidden behind details in a narrow desktop window.
  for (const width of [1330, 768]) {
    await page.setViewportSize({ width, height: 740 });
    await row(plan).press("Enter");
    await tasks.locator(".tt-detail:focus").waitFor();
    await page.keyboard.press("Escape");
    await line(plan).locator(".tt-row:focus").waitFor();
  }
  await row(plan).press("Enter");
  await tasks.locator(".tt-detail:focus").waitFor();
  await page.keyboard.press("/");
  await tasks.locator('input[type="search"]:focus').waitFor();
  assert.equal(await tasks.locator(".tt-detail").count(), 0);
  await page.setViewportSize({ width: 1330, height: 850 });
  await schedule.click();
  await adjust("今天");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await details(), beforeMove);
  assert.equal(await tasks.locator(".tt-detail").count(), 0);
  const requests = [];
  const observe = (request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/task-panel") return;
    if (url.searchParams.has("item")) requests.push("item");
    if (request.method() === "POST") requests.push(Object.keys(request.postDataJSON()).sort());
  };
  page.on("request", observe);
  try {
    await schedule.press("Enter");
    await adjust("下周一");
    assert.equal(await dialog.getByLabel("截止时刻").inputValue(), "15:00");
    const monday = date(8 - (today.getDay() || 7));
    assert.equal(await dialog.getByLabel("截止日期").inputValue(), monday);
    await dialog.getByRole("button", { name: "保存日期" }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await line(plan).locator(".tt-date-action:focus").waitFor();
    assert.equal((await details()).deadline, new Date(monday + "T15:00").toISOString());
    assert.equal((await details()).notes, planNote);
    assert.deepEqual(requests, [["deadline", "id", "op", "revision"]]);
  } finally {
    page.off("request", observe);
  }
  console.log(
    "PASS: keyboard opens details, returns to the row or search and retains focus after rescheduling",
  );
  await schedule.click();
  await adjust("清除截止时间");
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await details()).deadline, "");
  assert.equal((await details()).notes, planNote);
  assert.equal(await attempts(), before);
  console.log("PASS: resume quick date, cancel, reschedule and clear without fetching or writing notes");
  if (process.env.QA_SHARED) {
    // The owner may close details and keep typing before a slow save arrives.
    // The receipt only owns the submitted draft, never its successor.
    await row("日常安排").click();
    await button("编辑").click();
    await draftNotes.fill("第一版备注");
    const slowReceipt = async (op, submit, during) => {
      const { promise: gate, resolve: release } = Promise.withResolvers();
      const { promise: stored, resolve: signal } = Promise.withResolvers();
      const board = hub.taskPanel.board;
      const write = board.act;
      let committed = 0;
      board.act = async function (owner, input, validate) {
        const receipt = await write.call(this, owner, input, validate);
        if (input.op === op) {
          committed++;
          signal();
          await gate;
        }
        return receipt;
      };
      try {
        await submit();
        await Promise.race([
          stored,
          page.waitForTimeout(5000).then(() => assert.fail(`${op} did not reach the Host`)),
        ]);
        await during();
      } finally {
        board.act = write;
        release();
      }
      await page.waitForFunction(() => document.querySelector(".tt-refresh")?.disabled === false);
      assert.equal(committed, 1);
    };
    await slowReceipt(
      "update",
      () => button("保存").click(),
      async () => {
        await button("关闭详情").click();
        await row("日常安排").click();
        await draftNotes.fill("保存期间补写的内容");
      },
    );
    await button("保留我的修改").waitFor();
    assert.equal(await draftNotes.inputValue(), "保存期间补写的内容");
    await button("保留我的修改").click();
    await button("保存").click();
    await tasks.locator(".tt-note").filter({ hasText: "保存期间补写的内容" }).waitFor();
    await button("关闭详情").click();
    console.log("PASS: a delayed save cannot erase a new edit of the same task");
    await changeCategory("核对报销凭证", "", "财务");
    await category.selectOption(":财务");
    await button("添加待办").click();
    await quick.fill("核对税单");
    await slowReceipt(
      "create",
      () => quick.press("Enter"),
      () => category.selectOption("all"),
    );
    assert.equal(await quick.inputValue(), "");
    assert.equal(await line("核对税单").locator(".tt-category").innerText(), "财务");
    assert.equal(await category.inputValue(), "all");
    await quick.fill("汇总项目更新");
    await slowReceipt(
      "create",
      () => quick.press("Enter"),
      async () => {
        await quick.fill("继续核对明细");
        await category.selectOption(":财务");
      },
    );
    assert.equal(await quick.inputValue(), "继续核对明细");
    await quick.press("Enter");
    await row("继续核对明细").waitFor();
    assert.equal(await line("继续核对明细").locator(".tt-category").innerText(), "财务");
    await category.selectOption("all");
    console.log("PASS: changing the category mid-save preserves only the next quick entry");
    await quick.fill("等待回执时查找清单");
    const search = tasks.getByLabel("搜索任务");
    await slowReceipt(
      "create",
      () => quick.press("Enter"),
      async () => {
        await search.fill("核对日程");
        await row("核对日程").waitFor();
      },
    );
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    assert.equal(await search.inputValue(), "核对日程");
    assert.equal(await search.evaluate((el) => el === document.activeElement), true);
    await search.clear();
    await row("等待回执时").click();
    await slowReceipt(
      "dismiss",
      () => button("移除").click(),
      async () => {
        await row("核对日程").click();
        await tasks.locator(".tt-detail h3").filter({ hasText: plan }).waitFor();
      },
    );
    assert.equal(await tasks.locator(".tt-detail h3").textContent(), plan);
    await button("关闭详情").click();
    console.log("PASS: delayed receipts preserve search, focus and the next open task");
    const other = await page
      .context()
      .browser()
      .newPage({ locale: "zh-CN", viewport: { width: 1240, height: 800 } });
    other.setDefaultTimeout(10000);
    try {
      await other.goto(hub.url);
      await other.getByLabel("主机名称").fill("Polaris Lab");
      await prepareReadmePairing(other, hub);
      await pairReadmeDevice(other, hub);
      await other.getByRole("button", { name: "任务", exact: true }).first().click();
      const otherTasks = other.getByRole("main", { name: "任务面板" });
      const press = (name) => otherTasks.getByRole("button", { name, exact: true }).click();
      await schedule.click();
      await adjust("今天");
      await otherTasks.locator(".tt-line").filter({ hasText: plan }).locator(".tt-date-action").click();
      await press("明天");
      await press("保存日期");
      await dialog.getByText(/最新截止时间为明天/).waitFor();
      assert.equal(await dialog.getByLabel("截止日期").isDisabled(), true);
      assert.equal(await dialog.getByRole("button", { name: "保存日期" }).count(), 0);
      const updated = await details();
      await adjust("载入最新日期");
      assert.equal(await dialog.getByLabel("截止日期").inputValue(), date(1));
      assert.equal(await dialog.getByRole("button", { name: "保存日期" }).isDisabled(), true);
      await adjust("关闭日期选择");
      assert.equal((await details()).revision, updated.revision);
      assert.equal(updated.notes, planNote);
      console.log("PASS: a stale date editor can load the latest date without writing another revision");
      await otherTasks.locator(".tt-row").filter({ hasText: "日常安排" }).click();
      await other.setViewportSize({ width: 375, height: 810 });
      await press("编辑");
      await row("日常安排").click();
      await button("编辑").click();
      const local = tasks.getByLabel("详细备注");
      const remote = otherTasks.getByLabel("详细备注");
      await local.fill("电脑上记录的补充材料");
      const hostPicker = tasks.getByLabel("任务主机");
      const original = await hostPicker.inputValue();
      const option = await hostPicker
        .locator("option")
        .evaluateAll((items, own) => items.find((o) => o.value !== own)?.value, original);
      assert.ok(option);
      await hostPicker.selectOption(option);
      await row("仅审阅交接摘要").waitFor();
      assert.equal(await tasks.getByText("电脑上记录的补充材料").count(), 0);
      await hostPicker.selectOption(original);
      await row("日常安排").click();
      assert.equal(await local.inputValue(), "电脑上记录的补充材料");
      await otherTasks.getByLabel("截止日期").fill(date(2));
      await press("保存");
      await otherTasks.locator(".tt-note-block time").waitFor();
      await button("刷新任务").click();
      await tasks.getByText(/已合并另一端/).waitFor();
      assert.equal(await tasks.getByLabel("截止日期").inputValue(), date(2));
      assert.equal(await local.inputValue(), "电脑上记录的补充材料");
      await button("保存").click();
      await tasks.locator(".tt-note").filter({ hasText: "电脑上记录" }).waitFor();
      await otherTasks.locator(".tt-note").filter({ hasText: "电脑上记录" }).waitFor();
      await press("编辑");
      await button("编辑").click();
      await local.fill("桌面端新内容");
      const long = "移动端新内容".repeat(60);
      await remote.fill(long);
      await press("保存");
      await otherTasks.locator(".tt-note").filter({ hasText: long }).waitFor();
      await button("刷新任务").click();
      await tasks.locator(".tt-conflict").filter({ hasText: long }).waitFor();
      await local.fill("继续补充桌面端正文");
      assert.ok(await button("保存").isDisabled());
      await button("保留我的修改").click();
      await button("保存").click();
      await otherTasks.locator(".tt-note").filter({ hasText: "继续补充桌面端正文" }).waitFor();
      assert.equal(await otherTasks.locator(".tt-note-block time").getAttribute("datetime"), date(2));
      await button("关闭详情").click();
      console.log(
        "PASS: two paired clients merge non-overlapping changes, resolve long-note conflicts and undo removal",
      );
    } finally {
      await other.close();
    }
  }
  assert.equal(await attempts(), before);
  if (process.env.QA_CONTENT) {
    const text = ("核对长资料\n" + "项目材料".repeat(1000)).slice(0, 4000);
    const notes = "私有补充说明。".repeat(650).slice(0, 4000);
    const criteria = "附上来源。".repeat(400);
    const id = await action({ op: "create", requestId: crypto.randomUUID(), text, notes, criteria });
    // WebKit can fulfill the request without invoking a browser route handler.
    // Fail only this task's full-content read at the disposable host instead.
    const board = hub.taskPanel.board;
    const original = board.details;
    let failures = 0;
    try {
      board.details = async function (owner, item) {
        if (item === id) {
          failures++;
          throw new HubError("temporary_read_failure", 503);
        }
        return original.call(this, owner, item);
      };
      await button("刷新任务").click();
      await row("核对长资料").click();
      await button("重新读取").waitFor();
      assert.ok(failures > 0);
      assert.equal(await button("编辑").count(), 0);
      assert.equal(await button("交给中枢").count(), 0);
    } finally {
      board.details = original;
    }
    await button("重新读取").click();
    assert.equal(await tasks.locator(".tt-detail h3").textContent(), text);
    assert.equal(await tasks.locator(".tt-note-block .tt-note").textContent(), notes);
    await button("编辑").click();
    await tasks.locator(".tt-more summary").click();
    assert.equal(await tasks.getByLabel("任务名称").inputValue(), text);
    assert.equal(await tasks.getByLabel("验收要求").inputValue(), criteria);
    assert.equal(await tasks.getByLabel("详细备注").inputValue(), notes);
    await tasks.getByLabel("详细备注").fill("已核对，保留原文");
    await button("保存").click();
    await tasks.locator(".tt-note-block .tt-note").filter({ hasText: "已核对，保留原文" }).waitFor();
    const saved = await hub.taskPanel.board.details("owner", id);
    assert.equal(saved.text, text);
    assert.equal(saved.criteria, criteria);
    assert.equal(saved.notes, "已核对，保留原文");
    await button("移除").click();
    await row("核对长资料").waitFor({ state: "detached" });
    console.log("PASS: retry full content before editing, multiline titles and long criteria preserved");
  }
  await row("发布清单").click();
  await button("编辑").click();
  assert.equal(await tasks.getByLabel("任务名称").count(), 0);
  await tasks.getByLabel("详细备注").fill("私人提醒，仅供本人核对");
  await tasks.locator(".tt-more summary").click();
  await tasks.getByLabel("验收要求").fill("标注每一项的核对结果");
  await button("保存").click();
  await tasks.getByText(/验收要求 · 标注/).waitFor();
  await button("交给中枢").click();
  if (process.env.QA_SHARED) {
    await button("确认分配").waitFor();
    // The dark theme uses a light primary surface. Check the rendered
    // foreground and background on the real assignment control in both modes.
    const contrast = await button("确认分配").evaluate((button) => {
      const root = document.documentElement;
      const original = root.dataset.theme;
      const context = document.createElement("canvas").getContext("2d");
      function luminance(color) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
          const v = value / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      try {
        return ["light", "dark"].map((mode) => {
          root.dataset.theme = mode;
          const style = getComputedStyle(button);
          const a = luminance(style.color),
            b = luminance(style.backgroundColor);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      } finally {
        if (original) root.dataset.theme = original;
        else delete root.dataset.theme;
      }
    });
    assert.ok(
      contrast.every((value) => value >= 4.5),
      "assignment button contrast: " + contrast.join(", "),
    );
    const original = (await hub.taskPanel.board.read("owner", {})).items.find((r) => r.source === "weixin");
    const update = {
      op: "update",
      id: original.id,
      deadline: "",
      notes: original.notes,
      revision: String(original.revision),
      criteria: "标注每一项的核对结果，补充版本号",
    };
    await action(update);
    await button("确认分配").click();
    await page.getByText(/原待办已变化/).waitFor();
    assert.equal(await attempts(), before);
    assert.equal(
      (await hub.taskPanel.board.read("owner", {})).items.find((r) => r.id === original.id).state,
      "queued",
    );
    await button("关闭本地草稿").click();
    await button("返回原任务").click();
    await tasks.getByText(/验收要求 · .*补充版本号/).waitFor();
    await button("交给中枢").click();
    console.log("PASS: stale assignment cannot accept new requirements from a different device");
  }
  await button("确认分配").click();
  await button("派发").waitFor();
  assert.equal(await row("发布清单").count(), 1);
  assert.equal(await attempts(), before);
  await button("派发").click();
  await button("打开执行会话").waitFor();
  assert.equal(await attempts(), before + 1);
  const [m] = await hub.store.pendingForBot("agent_qa");
  assert.match(m.blocks[0].text, /标注每一项的核对结果/);
  if (process.env.QA_SHARED) assert.match(m.blocks[0].text, /补充版本号/);
  assert.doesNotMatch(JSON.stringify(m.blocks), /私人提醒/);
  const deliver = async (message, text) => {
    await hub.store.publishBotMessage("agent_qa", {
      conversationId: message.conversationId,
      replyTo: message.id,
      status: "complete",
      blocks: [{ type: "text", text }],
    });
    await hub.store.acknowledgeDelivery("agent_qa", message.id, { outcome: "completed" });
    await hub.superAgentEngine.reconcile("owner");
    await button("刷新任务").click();
  };
  let delivery = m;
  if (process.env.QA_SHARED) {
    await deliver(m, "已整理首轮结果。");
    await button("要求修改").click();
    await tasks.getByLabel("修改意见").fill("仅针对第一版");
    const item = (await hub.taskPanel.board.read("owner", {})).items.find((r) => r.source === "weixin");
    // A personal note refresh must not reset the independent delivery editor.
    const longNote = "私人提醒，等待核对。".repeat(24) + "末尾核对标志";
    await action({
      op: "update",
      id: item.id,
      revision: String(item.revision),
      notes: longNote,
      deadline: item.deadline || "",
    });
    await button("刷新任务").click();
    await tasks.locator(".tt-note").filter({ hasText: longNote }).waitFor();
    assert.equal(await tasks.getByLabel("修改意见").inputValue(), "仅针对第一版");
    console.log("PASS: feedback survives a full note reload on the same delivery");
    // Only the host can match a term beyond the local note preview.
    await button("关闭详情").click();
    const search = tasks.getByLabel("搜索任务");
    await search.fill("末尾核对标志");
    await row("发布清单").click();
    await button("要求修改").click();
    const feedback = tasks.getByLabel("修改意见");
    await feedback.fill("仅针对第一版");
    await button("刷新任务").click();
    await page.waitForFunction(() => document.querySelector(".tt-refresh")?.disabled === false);
    await row("发布清单").waitFor();
    assert.equal(await feedback.count(), 1, "a full-text query refresh closed the review editor");
    assert.equal(await feedback.inputValue(), "仅针对第一版");
    await search.clear();
    console.log("PASS: a manual refresh keeps the review open on a host-only search match");
    // Another device asks for a new delivery while this one is still editing.
    const engine = hub.superAgentEngine;
    const { task } = await engine.taskDetail("owner", item.id);
    await engine.decideDelivery("owner", item.id, "revise", task.version, "补充测试记录");
    await engine.dispatchTask("owner", item.id);
    [delivery] = await hub.store.pendingForBot("agent_qa");
    assert.equal(delivery.conversationId, m.conversationId);
    assert.doesNotMatch(JSON.stringify(delivery.blocks), /仅针对第一版|私人提醒/);
  }
  const expectedAttempts = before + (process.env.QA_SHARED ? 2 : 1);
  await deliver(delivery, "已核对，需补上回滚验证。");
  if (process.env.QA_SHARED) {
    await button("验收通过").waitFor();
    assert.equal(await button("保存修改意见").count(), 0);
    await tasks.getByText(/查看旧版修改意见草稿/).click();
    await button("沿用并编辑").click();
    assert.equal(await tasks.getByLabel("修改意见").inputValue(), "仅针对第一版");
    await button("取消").click();
    console.log(
      "PASS: a previous delivery's feedback cannot be submitted against a new result without review",
    );
  }
  await button("要求修改").click();
  assert.equal(await tasks.getByLabel("修改意见").inputValue(), "");
  await tasks.getByLabel("修改意见").fill("请附上验证明细");
  if (process.env.QA_SHARED) {
    // Hold both post-write reads. The old delivery must not be actionable
    // during the gap between a confirmed revision and its refreshed details.
    const engine = hub.superAgentEngine;
    const { promise: gate, resolve: release } = Promise.withResolvers();
    const detail = engine.taskDetail;
    const board = hub.taskPanel.read;
    engine.taskDetail = async function (...args) {
      await gate;
      return detail.apply(this, args);
    };
    hub.taskPanel.read = async function (...args) {
      await gate;
      return board.apply(this, args);
    };
    try {
      await button("保存修改意见").click();
      await tasks.getByText("已保存修改意见，请核对后派发。").waitFor();
      for (const name of ["验收通过", "要求修改", "派发", "审批并派发"]) {
        const target = button(name);
        if (await target.count()) assert.equal(await target.isEnabled(), false, name);
      }
    } finally {
      hub.taskPanel.read = board;
      engine.taskDetail = detail;
      release();
    }
    console.log("PASS: a delayed read cannot re-enable actions on a superseded delivery");
  } else await button("保存修改意见").click();
  await button("派发").or(button("审批并派发")).waitFor();
  assert.equal(await attempts(), expectedAttempts);
  assert.equal(await row("发布清单").count(), 1);
  await button("打开执行会话").click();
  const source = page
    .locator(".conversation-main:visible article[data-message-id]")
    .filter({ hasText: "已核对，需补上回滚验证。" })
    .first();
  await source.waitFor();
  const messageId = await source.getAttribute("data-message-id");
  for (let i = 0; i < 2; i++) {
    if (i && process.env.QA_TOUCH) {
      const touch = await page.context().newCDPSession(page);
      try {
        await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
        const target = source.getByText("已核对，需补上回滚验证。", { exact: true }).first();
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        assert.ok(box);
        const x = box.x + Math.min(box.width / 2, 32),
          y = box.y + Math.min(box.height / 2, 12);
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        const add = page.locator(".message-sheet-list").getByRole("button", { name: "加入待办" });
        try {
          await add.waitFor({ timeout: 3000 });
        } finally {
          await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
        await add.click();
        console.log("PASS: touch-and-hold opens the phone action sheet and adds a todo");
      } finally {
        await touch.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await touch.detach();
      }
    } else {
      await source.click({ button: "right" });
      await page.getByRole("menuitem", { name: "加入待办" }).click();
    }
    await button("查看原消息").waitFor();
    assert.equal(await row("已核对，需补上回滚验证。").count(), 1);
    if (!i) {
      if (process.env.QA_TOUCH) await page.setViewportSize({ width: 390, height: 860 });
      await button("查看原消息").click();
      await source.waitFor();
    }
  }
  assert.equal(await attempts(), expectedAttempts);
  if (process.env.QA_TOUCH) await page.setViewportSize({ width: 1330, height: 850 });
  if (process.env.QA_ARCHIVE) {
    assert.ok(messageId);
    const hostId = await tasks.getByLabel("任务主机").inputValue();
    const taskTitle = "已核对，需补上回滚验证。";
    const openTasks = async () => {
      await page.getByRole("button", { name: "任务", exact: true }).first().click();
      await tasks.waitFor();
      const host = tasks.getByLabel("任务主机");
      if ((await host.inputValue()) !== hostId) await host.selectOption(hostId);
      await row(taskTitle).click();
    };
    // Simulate the same conversation being archived from a different device.
    await hub.store.updateConversation("owner", m.conversationId, { archived: true });
    await page.reload();
    await openTasks();
    await button("查看原消息").click();
    await source.waitFor();
    assert.equal(await source.getAttribute("data-message-id"), messageId);
    await page.locator(".conversation-main:visible .archived-notice").waitFor();
    assert.equal(await page.locator(".conversation-main:visible .composer-wrap:visible").count(), 0);
    assert.equal(await attempts(), expectedAttempts);
    await openTasks();
    assert.equal(await row(taskTitle).count(), 1);
    console.log(
      "PASS: an archived source opens at the original message without restoring that chat or sending",
    );
  }
  console.log("PASS: repeated chat capture, jump to source and no implicit execution");
  console.log(
    "PASS: todo dates, notes, personal completion, reopening, channel capture, handoff, acceptance, revision and mobile layouts",
  );
}
