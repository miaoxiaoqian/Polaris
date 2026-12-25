// Use a disposable Hub and the real browser pairing flow. Never send a billable prompt.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { HubServer } from "../../dist/src/hub/server.js";
import { CustomAcpAdapter } from "../../dist/src/codex/custom-acp-adapter.js";
import {
  prepareReadmePairing,
  pairReadmeDevice,
  connectAnotherReadmeHost,
} from "../../scripts/readme-pairing.mjs";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const out = process.env.QA_OUT || tmpdir();
const dir = await mkdtemp(join(tmpdir(), "tb-ui-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  port: 0,
  host: "127.0.0.1",
});
let browser, page, adapter, second;
try {
  await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
  await hub.store.db.serial(() =>
    hub.store.db.run(
      "INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('agent_qa','自动调度','unused','custom-acp',1)",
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
      stateDir: join(dir, "secondary"),
      origins: [hub.url],
      port: 0,
      host: "127.0.0.1",
    });
    await second.profile.update({ name: "备用测试主机", revision: (await second.profile.read()).revision });
    await connectAnotherReadmeHost(page);
    await page.getByLabel("主机名称").fill("备用测试主机");
    await page.getByLabel("Hub 地址").fill(second.url);
    await prepareReadmePairing(page, second);
    await pairReadmeDevice(page, second);
    await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("任务").first().click();
  const panel = page.getByRole("main", { name: "任务面板" });
  await page.locator(".tb-task:visible").waitFor();
  const checkPage = async () => {
    assert.equal(await page.locator(".conversation-main:visible").count(), 0, "navigation must replace the chat, not open beside it");
    assert.equal(await page.locator(".task-side-dock:visible, .conversation-side-panel:visible, dialog.tb-task:visible").count(), 0);
    await panel.waitFor();
    const navigation = panel.getByRole("button", { name: /^(?:返回聊天|返回任务列表)$/ });
    await navigation.waitFor();
    assert.equal(await navigation.count(), 1);
    const width = await panel.locator(".tb-task").evaluate(el => el.getBoundingClientRect().width);
    const detailPane = panel.locator(".tt-detail");
    const detail = (await detailPane.isVisible()) ? await detailPane.boundingBox() : null;
    const single = width <= 760 && !!detail;
    assert.equal(await navigation.getAttribute("aria-label"), single ? "返回任务列表" : "返回聊天");
    assert.equal(await panel.locator(".tt-inbox").isVisible(), !single);
    if (single) assert.ok(Math.abs(detail.width - width) < 2, "narrow detail must occupy the entire panel");
    const box = await panel.boundingBox();
    const view = page.viewportSize();
    const sidebar = await page.locator(".app-shell > .sidebar:visible").first().boundingBox({timeout:500}).catch(() => null);
    const left = sidebar ? sidebar.x + sidebar.width : 0;
    assert.ok(box && Math.abs(box.x-left) <= 32 && Math.abs(box.x+box.width-view.width)<=32 && box.height > view.height*0.85 && box.y+box.height<=view.height+1, JSON.stringify({box,left,view}));
    assert.equal(page.context().pages().length,1);
    console.log("main workspace", view.width, "sidebar", left, "tasks",box.width);
  };
  await page.waitForTimeout(320);
  await checkPage();
  await page.screenshot({ path: join(out, "tasks-empty.png") });
  await button("任务").first().click();
  await checkPage();
  if (second) {
    const hosts = panel.getByLabel("任务主机");
    assert.equal(await hosts.locator("option").count(), 2);
    const inspectSchedules = async (hasBot) => {
      const selected = await hosts.inputValue();
      const label = await hosts.locator("option:checked").textContent();
      const entry = panel.getByRole("button", { name: "定时任务", exact: true });
      await entry.click();
      const dialog = page.locator("dialog.scheduled-tasks[open]");
      await dialog.locator(".runtime-host-label").filter({ hasText: label }).waitFor();
      if (hasBot) await dialog.locator(".schedule-bot-selected").getByText("自动调度").waitFor();
      else await dialog.getByRole("button", { name: "新建 Bot", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await hosts.inputValue(), selected);
      assert.ok(await entry.evaluate((node) => document.activeElement === node));
    };
    await panel.getByText("还没有待办", { exact: true }).waitFor();
    await hosts.selectOption({ label: "Polaris Lab" });
    const initial = await hosts.inputValue();
    const other = (await hosts.locator("option").evaluateAll((os) => os.map((o) => o.value))).find(
      (v) => v !== initial,
    );
    await hosts.selectOption(other);
    await panel.getByText("还没有待办", { exact: true }).waitFor();
    await inspectSchedules(false);
    await button("新建任务").click();
    const editor = panel.getByLabel("任务内容");
    await editor.fill("备用主机专用任务");
    await hosts.selectOption(initial);
    await panel.getByText("还没有待办", { exact: true }).waitFor();
    assert.equal(await editor.count(),0);
    await button("新建任务").click();
    assert.equal(await editor.inputValue(), '');
    await editor.fill('本机暂存');
    await editor.press('Escape');
    await inspectSchedules(true);
    console.log("PASS: schedules use the selected task host and return to the same draft");
    await hosts.selectOption(other);
    assert.equal(await editor.count(),1,'switching back restores the open draft');
    assert.equal(await editor.inputValue(),'备用主机专用任务');
    await button("添加任务").waitFor();
    await hosts.selectOption(initial);
    assert.equal(await editor.count(),0,'collapsed draft stays collapsed');
    await button('继续草稿').click();
    assert.equal(await editor.inputValue(),'本机暂存');
    await editor.clear();
    await editor.press('Escape');
    await hosts.selectOption(other);
    assert.equal(await editor.inputValue(),'备用主机专用任务');
    await button("添加任务").click();
    await panel.getByText("备用主机专用任务").first().waitFor();
    assert.equal((await second.taskPanel.read("owner")).items.length, 1);
    await hosts.selectOption(initial);
    await button('新建任务').waitFor();
    await hosts.selectOption(other);
    await panel.locator('.tt-row').first().waitFor();
    assert.equal(await editor.count(),0,'submitted draft does not reappear');
    assert.equal(await button('继续草稿').count(),0);
    console.log('PASS: separate open, collapsed, cleared and submitted drafts per host');
    assert.equal((await hub.taskPanel.read("owner")).items.length, 0);
    await hosts.selectOption(initial);
    await panel.getByText("还没有待办", { exact: true }).waitFor();
    console.log("PASS: 2 independently paired loopback Hosts, isolated queues, default router host");
  }
  await button("新建任务").click();
  const prompt = "预览 生成 PPT";
  await panel.getByLabel("任务内容").fill(prompt);
  await panel.getByRole("button", { name: "返回聊天", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  await page.locator(".conversation-main:visible").first().waitFor();
  await button("任务").first().click();
  await panel.waitFor();
  assert.equal(await panel.getByLabel("任务内容").inputValue(), prompt);
  console.log("PASS: task page, return to chat, draft retained");
  if (process.env.QA_BACKOFF) {
    let reads = 0, writes = 0, mode = 'denied';
    const intercept = async route => {
      if (route.request().method() !== 'GET') { writes++; return route.abort(); }
      reads++;
      if (mode === 'denied') return route.fulfill({status:403,json:{error:'forbidden'}});
      if (mode === 'down') return route.abort('internetdisconnected');
      return route.continue();
    };
    await page.route('**/api/task-panel*', intercept);
    await button('刷新任务').click();
    await panel.getByText('仅主机所有者可访问任务。',{exact:false}).first().waitFor({ timeout:3000 });
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(4900);
    assert.equal(reads,1,'permission errors must pause automatic polling');
    mode = 'down';
    await button('重试').click();
    await panel.getByText(/无法连接任务主机/).first().waitFor({timeout:3000});
    await page.waitForTimeout(9800);
    assert.equal(reads,3,'second transport failure must skip the next poll');
    mode = 'ok';
    await button('重试').click();
    await panel.getByRole('alert').waitFor({state:'hidden',timeout:3000});
    assert.equal(await panel.getByLabel('任务内容').inputValue(),prompt);
    assert.equal(writes,0);
    await page.unroute('**/api/task-panel*',intercept);
    console.log('PASS: permission pause, bounded backoff, manual recovery, draft kept, no writes');
  }
  if (process.env.QA_RECOVER) {
    let writes=0, reads=0, failing=true;
    const intercept=async route=>{
      if(route.request().method()!=='GET') writes++; else reads++;
      if(failing) await route.abort('internetdisconnected'); else await route.continue();
    };
    await page.route('**/api/task-panel*',intercept);
    await button('刷新任务').click();
    await panel.getByRole('alert').waitFor({timeout:4500});
    assert.ok(await button('添加任务').isDisabled(),'no write over a stale connection');
    const offlineDraft = panel.getByLabel('任务内容');
    await offlineDraft.press('Escape');
    assert.ok(await button('继续草稿').isEnabled(),'a transient disconnect must not lock a local draft');
    assert.ok(await button('继续草稿').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await offlineDraft.inputValue(),prompt);
    await offlineDraft.fill(prompt + '（临时编辑）');
    await offlineDraft.press('Meta+Enter');
    assert.equal(await offlineDraft.inputValue(),prompt + '（临时编辑）');
    await button('收起草稿').click();
    assert.ok(await button('继续草稿').evaluate(el => el === document.activeElement));
    await button('继续草稿').click();
    assert.equal(await offlineDraft.inputValue(),prompt + '（临时编辑）');
    assert.ok(await button('添加任务').isDisabled());
    assert.equal(writes,0);
    failing=false;
    await page.evaluate(()=>{for(const name of ['online','focus','pageshow']) window.dispatchEvent(new Event(name));});
    await panel.getByRole('alert').waitFor({state:'hidden',timeout:2800});
    assert.equal(reads,2);assert.equal(writes,0);
    assert.equal(await offlineDraft.inputValue(),prompt + '（临时编辑）');
    assert.ok(await button('添加任务').isEnabled());
    await offlineDraft.fill(prompt);
    await page.unroute('**/api/task-panel*',intercept);
    console.log('PASS: failed read → coalesced wake refresh, draft kept and zero writes');
  }
  if (process.env.QA_DRAFT) {
    const draft = panel.getByLabel('任务内容');
    let release, signal, writes = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { signal = resolve; });
    const hold = async route => {
      if (route.request().method() !== 'GET') { writes++; signal(); await gate; }
      await route.continue();
    };
    await page.route('**/api/task-panel*', hold);
    try {
      for (const flags of [{isComposing:true}, {keyCode:229}, {repeat:true}]) {
        await draft.dispatchEvent('keydown',{key:'Enter',metaKey:true,...flags});
      }
      await page.waitForTimeout(200);
      assert.equal(writes,0,'composition or repeated shortcut submitted the draft');
      await draft.press('Meta+Enter');
      await Promise.race([started, page.waitForTimeout(3500).then(()=>{throw Error('missing create')})]);
      await draft.fill('下一件事：检查发布说明');
      if (second) {
        const hosts = panel.getByLabel('任务主机');
        const origin = await hosts.inputValue();
        await hosts.selectOption({label:'备用测试主机'});
        await panel.locator('.tt-row').first().waitFor({timeout:3500});
        assert.equal(await draft.count(),0);
        await hosts.selectOption(origin);
        assert.equal(await draft.inputValue(),'下一件事：检查发布说明');
      }
    } finally {
      const saved = second && page.waitForResponse(res => res.url().includes('/api/task-panel') && res.request().method() === 'POST', {timeout:4000});
      release();
      if (saved) {
        assert.ok((await saved).ok());
        await button('刷新任务').click();
      }
    }
    await page.waitForFunction(()=>!document.querySelector('.tt-refresh')?.disabled);
    await panel.locator('.tt-row').first().waitFor({state:'attached',timeout:3000});
    assert.equal(await draft.count(),1,'slow save closed the next draft');
    assert.equal(await draft.inputValue(),'下一件事：检查发布说明');
    assert.equal(writes,1);
    await page.unroute('**/api/task-panel*',hold);
    await draft.press('Escape');
    await button('继续草稿').click();
    assert.equal(await draft.inputValue(),'下一件事：检查发布说明');
    await draft.press('Escape');
    console.log('PASS: IME, shortcut repeat, single write, next draft retained');
  } else await button("添加任务").click();
  await panel.locator(".tt-row").filter({hasText:prompt}).click();
  const picker = panel.getByLabel("执行智能体");
  const dispatch = button("确认派发");
  assert.equal(await picker.inputValue(), "agent_qa");
  // The sole online Agent changes while the owner reads a task. A refresh
  // cannot turn the previous choice into consent for a different recipient.
  await hub.store.db.transaction(async () => {
    await hub.store.db.run("UPDATE bots SET online=0 WHERE id='agent_qa'");
    await hub.store.db.run(
      "INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('replacement_qa','备用执行者','unused','custom-acp',1)",
    );
  });
  await button("刷新任务").click();
  await picker.locator('option[value="replacement_qa"]').waitFor({ state: "attached" });
  assert.equal(await picker.inputValue(), "agent_qa", "a refresh must never change the recipient");
  assert.ok(await dispatch.isDisabled());
  await picker.selectOption("replacement_qa");
  assert.ok(await dispatch.isEnabled());
  // Reading a new revision's full notes temporarily replaces the controls
  // with a loading state. Keep the recipient for the same open task.
  const { board } = hub.taskPanel;
  const act = (input) => board.act("owner", input, async () => {});
  const [assigned] = (await board.read("owner", {})).items;
  const notes = "只留在个人备注。".repeat(20);
  await page.setViewportSize({ width: 390, height: 740 });
  await hub.store.db.serial(() =>
    hub.store.db.run("UPDATE bots SET online=(id='agent_qa') WHERE id IN ('agent_qa','replacement_qa')"),
  );
  await act({ op: "update", id: assigned.id, revision: String(assigned.revision), deadline: "", notes });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await panel.locator(".tt-detail .tt-note").filter({ hasText: notes }).waitFor();
  assert.equal(await picker.inputValue(), "replacement_qa", "loading full notes changed the chosen Agent");
  assert.ok(await dispatch.isDisabled());
  const otherTitle = "独立选择执行者";
  const otherId = await act({ op: "create", text: otherTitle, requestId: crypto.randomUUID() });
  await hub.store.db.serial(() => hub.store.db.run("UPDATE bots SET online=1 WHERE id='replacement_qa'"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await picker.locator('option[value="replacement_qa"]:enabled').waitFor({ state: "attached" });
  assert.equal(await picker.inputValue(), "replacement_qa");
  assert.ok(await dispatch.isEnabled());
  await button("返回任务列表").click();
  await panel.locator(".tt-row").filter({ hasText: otherTitle }).click();
  assert.equal(await picker.inputValue(), "", "a different task inherited the previous Agent");
  assert.ok(await dispatch.isDisabled());
  await button("返回任务列表").click();
  await panel.locator(".tt-row").filter({ hasText: prompt }).click();
  await picker.selectOption("replacement_qa");
  await act({ op: "dismiss", id: otherId, revision: "0" });
  await page.setViewportSize({ width: 1330, height: 850 });
  console.log("PASS: long-note refresh, Agent recovery and independent choices on a narrow screen");
  await hub.store.db.transaction(async () => {
    await hub.store.db.run("DELETE FROM bots WHERE id='replacement_qa'");
    await hub.store.db.run("UPDATE bots SET online=1 WHERE id='agent_qa'");
  });
  await button("刷新任务").click();
  await picker.locator('option[value="replacement_qa"]').waitFor({ state: "detached" });
  assert.equal(await picker.inputValue(), "", "a removed Agent requires a new explicit selection");
  assert.ok(await dispatch.isDisabled());
  await picker.selectOption("agent_qa");
  console.log("PASS: offline and removed Agents do not silently retarget the task");
  await dispatch.click();
  await panel.locator(".pol-detail").getByText(/主机已受理|执行中/).first().waitFor();
  const timer = panel.locator('.tt-run .tt-elapsed');
  await timer.waitFor({timeout:3000});
  assert.match(await timer.innerText(),/^已用 \d+:\d\d/);
  const before = await timer.innerText();
  await page.waitForFunction(s=>document.querySelector('.tt-run .tt-elapsed')?.textContent!==s,before,{timeout:4000});
  await panel.locator('.tt-row .tt-owner').getByText('自动调度',{exact:true}).waitFor();
  await page.screenshot({ path: join(out,'running.png'), animations:'disabled' });
  console.log('PASS: assigned agent and live elapsed time');
  const search = panel.getByLabel('搜索任务');
  const ime = await page.context().newCDPSession(page);
  await search.focus();
  const compose = text => ime.send('Input.imeSetComposition', {text, selectionStart:text.length, selectionEnd:text.length});
  await compose('yulan');
  assert.equal(await search.inputValue(),'yulan');
  assert.equal(await panel.locator('.tt-row').count(),1,'uncommitted pinyin must not hide tasks');
  await ime.send('Input.insertText', {text:'预览'});
  assert.equal(await search.inputValue(),'预览');
  await compose('wuguan');
  assert.equal(await panel.locator('.tt-row').count(),1,'retain the last committed search while composing');
  await ime.send('Input.insertText', {text:'无关'});
  assert.equal(await panel.locator('.tt-row').count(),0,'filter on commit');
  await compose('quxiao');
  await compose('');
  assert.equal(await search.inputValue(),'预览无关');
  assert.equal(await panel.locator('.tt-row').count(),0);
  await search.press('Escape');
  assert.equal(await search.inputValue(),'');
  assert.equal(await panel.locator('.tt-row').count(),1);
  await ime.detach();
  console.log('PASS: IME composition, commit, cancellation and Escape reset');
  await search.fill('  ppt  ');
  assert.equal(await panel.locator('.tt-row').count(), 1);
  await search.fill('自动调度  ppt');
  assert.equal(await panel.locator('.tt-row').count(), 1, 'agent and task terms in reverse field order');
  await search.fill('ＰＰＴ　预览   调度');
  assert.equal(await panel.locator('.tt-row').count(), 1, 'mixed width and non-adjacent words');
  await search.fill('自动调度 ppt 不存在的词');
  assert.equal(await panel.locator('.tt-row').count(), 0, 'every term must match');
  await search.fill('   ');
  assert.equal(await panel.locator('.tt-row').count(), 1);
  console.log('PASS: combined terms, full-width input, all terms required, empty query');
  await search.fill('自动调度');
  assert.equal(await panel.locator('.tt-row').count(), 1);
  await panel.getByLabel('按来源筛选').selectOption('weixin');
  await panel.locator('.tt-tabs button').filter({hasText:'已结束'}).click();
  await panel.getByRole('button', {name:'清除筛选'}).click({timeout:2400});
  assert.equal(await search.inputValue(), '');
  assert.equal(await panel.getByLabel('按来源筛选').inputValue(), 'all');
  assert.equal(await panel.locator('.tt-row').count(), 1);
  assert.ok(await panel.locator('.tt-tabs button').first().getAttribute('aria-pressed') === 'true');
  console.log('PASS: search by agent or text, reset three filters, original task retained');
  const pending = await hub.store.pendingForBot("agent_qa");
  assert.equal(pending.length, 1);
  const m = pending[0];
  assert.equal(m.blocks[0].text, prompt);
  if (process.env.ROUTER_ENTRY) {
    adapter = new CustomAcpAdapter(
      { name: "QA", executable: process.execPath, args: [process.env.ROUTER_ENTRY], cwd: dir },
      { workspacePath: dir, childEnv: { HOME: dir, PATH: "/usr/bin:/bin" } },
    );
    const response = await adapter.sendUserMessage("tarobot-qa", {
      text: prompt,
      files: [],
      instructions: "",
      turnInstructions: `Cross-Bot CLI context for THIS turn: append --context-message ${m.id} to messages send. This is a message ID, not a credential. Use it only during this turn; the Hub rejects stale or foreign contexts.`,
    });
    assert.match(response.text, /WorkBuddy/);
    assert.match(response.text, /预览/);
    await hub.store.publishBotMessage("agent_qa", {
      conversationId: m.conversationId,
      replyTo: m.id,
      status: "complete",
      blocks: [{ type: "text", text: response.text }],
    });
    await hub.store.acknowledgeDelivery("agent_qa", m.id, { outcome: "completed" });
    await panel
      .getByText(/WorkBuddy/)
      .first()
      .waitFor({ timeout: 14000 });
    console.log("Real ACP preview -> board:", response.text.slice(0, 130));
    const copy = panel.locator('.tt-copy');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable:true,
      value:{writeText:async()=>{throw new Error('clipboard denied')}} }));
    await copy.click();
    await panel.getByText('复制失败，请选中结果后手动复制。').waitFor({timeout:2000});
    await page.evaluate(() => { navigator.clipboard.writeText=async v=>{window.testCopied=v}; });
    await copy.click();
    await copy.getByText('已复制').waitFor({timeout:2000});
    assert.equal(await page.evaluate(()=>window.testCopied), await panel.locator('.tt-result pre').textContent());
    if (!process.env.QA_DRAFT) {
      await button('用原文新建').click();
      assert.equal(await panel.getByLabel('任务内容').inputValue(),prompt);
      await button('收起草稿').click();
      assert.equal(await panel.locator('.tt-row').count(),1);
    }
    assert.ok(await panel.locator('.tt-retry').isDisabled());
    assert.equal((await hub.store.pendingForBot('agent_qa')).length,0);
    console.log('PASS: clipboard denial, retry, draft protection, no automatic dispatch');
  }
  // Labeled offline fixtures only. These use the actual import parsers and persistent Hub transaction.
  if (process.env.QA_INBOX) {
    const pendingIds = async () => (await hub.store.pendingForBot('agent_qa')).map(message => message.id);
    const beforeImport = await pendingIds();
    const { weixinPage, feishuPage } = await import("../../dist/src/hub/task-panel/inbox.js");
    const fs = feishuPage(
      [
        {
          message_id: "om_qa",
          msg_type: "text",
          chat_id: "oc_qa",
          sender: { sender_type: "user", id: "ou_qa" },
          body: { content: JSON.stringify({ text: "任务：整理本周的构建记录（样例）" }) },
        },
      ],
      "oc_qa",
      ["ou_qa"],
    );
    const wx = weixinPage(
      [
        {
          message_type: 1,
          message_id: "qa-wx",
          from_user_id: "u",
          item_list: [{ type: 1, text_item: { text: "/task 检查发布说明（样例）" } }],
        },
      ],
      "u",
    );
    for (const [source, items] of [
      ["feishu", fs],
      ["weixin", wx],
    ]) {
      assert.equal(items.length, 1);
      await hub.taskPanel.board.importPage(source, "test", items, "offline");
    }
    await button("刷新任务").click();
    await panel
      .getByText(/整理本周的构建记录/)
      .first()
      .waitFor();
    await panel
      .getByText(/检查发布说明/)
      .first()
      .waitFor();
    assert.deepEqual(await pendingIds(), beforeImport);
    const rows = panel.locator('.tt-row');
    const focused = locator => locator.evaluate(el => el === document.activeElement);
    await search.fill('样例');
    await rows.last().click();
    await search.focus();
    assert.equal(await rows.count(),2);
    for (const flags of [{isComposing:true}, {keyCode:229}]) {
      await search.dispatchEvent('keydown',{key:'ArrowDown',...flags});
      assert.ok(await focused(search), 'IME candidate navigation stays in the search field');
    }
    await search.press('Shift+ArrowDown');
    assert.ok(await focused(search));
    await search.press('ArrowDown');
    assert.ok(await focused(rows.first()), 'Down enters filtered task list');
    assert.equal(await rows.first().evaluate(el => getComputedStyle(el).outlineStyle),'solid');
    await page.keyboard.press('ArrowUp');
    assert.ok(await focused(search));
    await search.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.ok(await focused(rows.last()));
    await page.keyboard.press('ArrowDown');
    assert.ok(await focused(rows.last()));
    await page.keyboard.press('Home');
    assert.ok(await focused(rows.first()));
    await page.keyboard.press('End');
    assert.ok(await focused(rows.last()));
    await page.keyboard.press('ArrowUp');
    assert.ok(await focused(rows.first()));
    assert.equal(await rows.last().getAttribute('aria-pressed'),'true','focus does not change the selected task');
    await page.keyboard.press('Enter');
    assert.equal(await rows.first().getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Escape');
    assert.ok(await focused(search));
    assert.equal(await search.inputValue(),'样例');
    await search.clear();
    if (process.env.QA_DRAFT) {
      await button('继续草稿').click();
      assert.equal(await panel.getByLabel('任务内容').inputValue(),'下一件事：检查发布说明');
      await button('收起草稿').click();
    }
    assert.deepEqual(await pendingIds(),beforeImport);
    console.log('PASS: task keyboard navigation, focus return, no dispatch');
    await panel.getByLabel("按来源筛选").selectOption("weixin");
    assert.equal(await panel.locator(".tt-row").count(), 1);
    await panel.getByLabel("按来源筛选").selectOption("all");
    await panel.locator(".tt-row").filter({ hasText: prompt }).click();
    console.log("PASS: labeled Feishu + iLink offline cases in the actual UI, no automatic dispatch");
  }
  if (!second && process.env.ROUTER_ENTRY) {
    await panel.getByRole("button", { name: "打开执行会话" }).click();
    await panel.waitFor({state:"hidden"});
    const editor = page.locator('.conversation-main:visible .composer-wrap :is(textarea,[contenteditable="true"]):visible').first();
    await editor.click();
    await editor.fill("QA 聊天草稿 · 不发送");
    await page.locator(".conversation-main:visible .side-panel-trigger").first().click();
    const tile = page.locator('button.side-panel-app[data-builtin-plugin="task-panel"]:visible');
    await tile.waitFor();
    await tile.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    assert.equal(await tile.innerText(), "任务");
    await page.screenshot({ path: join(out, "tasks-plugin-entry.png") });
    await tile.click();
    await panel.waitFor();
    await page.waitForTimeout(400);
    await checkPage();
    await panel.locator(".tt-result").getByText(/WorkBuddy/).waitFor();
    await button("返回聊天").first().click();
    await editor.waitFor();
    assert.match(await editor.evaluate(e => e.value ?? e.textContent), /QA 聊天草稿/);
    await button("任务").first().click();
    await panel.waitFor();
    await page.locator('.desktop-rail-nav:visible').getByRole('button',{ name:'聊天', exact:true }).click();
    await editor.waitFor();
    await button("任务").first().click();
    await panel.waitFor();
    console.log("PASS: conversation → plugin tile → main page → original chat draft; rail navigation");
  }
  await page.screenshot({ path: join(out, "tasks-ui.png") });
  for (const width of [1024, 960, 900, 830, 829, 828, 768, 761, 760, 759, 550, 375, 1330]) {
    await page.setViewportSize({ width, height: 750 });
    await page.waitForTimeout(250);
    await panel.waitFor();
    await checkPage();
    if (width === 900) await page.screenshot({ path: join(out, "tasks-narrow.png") });
    const bad = await panel.evaluate((e) =>
      [e, ...e.querySelectorAll(".tt-bar,.tt-tabs,.tt-tools,.tt-detail,.tt-channels")]
        .filter((n) => n.clientWidth <= 0 || n.scrollWidth > n.clientWidth + 1)
        .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
    );
    assert.deepEqual(bad, [], JSON.stringify({ width, bad }));
    console.log("PASS: no horizontal overflow", width);
  }
  assert.deepEqual(errors, []);
  console.log("PASS: native navigation, manual entry, one dispatch and panel layout");
} catch (e) {
  if (page) {
    await page.screenshot({ path: join(out, "qa-failure.png") });
    console.error((await page.locator("body").innerText()).slice(0, 250));
  }
  throw e;
} finally {
  await adapter?.destroy();
  await browser?.close();
  await second?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true });
}