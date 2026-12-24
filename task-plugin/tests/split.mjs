// Exercise the built client on disposable, loopback-only hosts. No real agent is started.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { HubServer } from '../../dist/src/hub/server.js';
import { prepareReadmePairing, pairReadmeDevice, connectAnotherReadmeHost } from '../../scripts/readme-pairing.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'split-check-'));
const out = process.env.QA_OUT || dir;
const hub = await HubServer.start({ stateDir: dir, clientDir: process.env.CLIENT_DIST || join(process.cwd(),'client/dist'), port: 0, host: '127.0.0.1' });
let browser, second;
async function seed(server, name, titles) {
  await server.store.db.serial(() => server.store.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('agent_qa',?,'unused','custom-acp',1)",[name]));
  for (const title of titles) {
    await server.store.createConversation('owner',['agent_qa'],title,randomUUID());
    await new Promise(resolve => setTimeout(resolve, 8));
  }
}
try {
  await hub.profile.update({ name: 'MacBook', revision: (await hub.profile.read()).revision });
  await seed(hub, '代码复核', ['检查导出格式', '整理本周反馈', '核对发布清单']);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 820 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(8500);
  await page.goto(hub.url);
  await page.getByLabel('主机名称').fill('MacBook');
  await prepareReadmePairing(page, hub);
  await pairReadmeDevice(page, hub);
  await page.locator('.host-workspace:not([hidden]) .app-shell').waitFor();
  if (process.env.QA_TWO) {
    second = await HubServer.start({ stateDir: join(dir, 'secondary'), origins: [hub.url], port: 0, host: '127.0.0.1' });
    await second.profile.update({ name: 'Mac mini', revision: (await second.profile.read()).revision });
    await seed(second, '自动调度', ['自动调度 · 双 Mac']);
    await connectAnotherReadmeHost(page);
    await page.getByLabel('主机名称').fill('Mac mini');
    await page.getByLabel('Hub 地址').fill(second.url);
    await prepareReadmePairing(page, second);
    await pairReadmeDevice(page, second);
    await page.locator('.host-workspace:not([hidden]) .app-shell').waitFor();
  }
  const nav = page.locator('.desktop-rail-item:visible').filter({hasText:/^(ADHD|分屏)$/});
  await nav.waitFor();
  assert.equal((await nav.innerText()).trim(), '分屏', 'desktop mode name');
  await nav.click();
  const board = page.getByRole('main', {name:'多对话分屏'});
  await board.getByRole('heading', { name: '分屏', exact:true }).waitFor();
  assert.equal(await page.locator('[aria-label*="ADHD"]:visible,[title*="ADHD"]:visible').count(),0);
  console.log('PASS: desktop entry and accessible title');
  const entries = board.locator('.split-recent-item');
  const two = board.getByRole('button',{ name:'并排打开最近两个对话' });
  const cards = board.locator('.adhd-card:visible');
  await board.locator('.adhd-empty').waitFor();
  const titles = ['核对发布清单','整理本周反馈','检查导出格式'];
  const verifyRows = async expected => {
    await page.waitForFunction(n => document.querySelectorAll('.split-recent-item').length === n, expected.length);
    assert.deepEqual(await entries.locator('strong').allTextContents(), expected);
    assert.equal(await two.count(), expected.length >= 2 ? 1 : 0);
  };
  if (second) {
    const filter = page.locator('.adhd-shell select[aria-label="筛选运行主机"]');
    await filter.selectOption({label:'Mac mini'});
    await verifyRows(['自动调度 · 双 Mac']);
    await filter.selectOption({label:'MacBook'});
    await verifyRows(titles);
    await filter.selectOption({label:'全部主机'});
    titles.unshift('自动调度 · 双 Mac');
    console.log('PASS: separate host filters and combined list');
  }
  await verifyRows(titles);
  const input = page.getByLabel('筛选面板对话');
  await input.fill('检查导出');
  await verifyRows(['检查导出格式']);
  await input.fill('没有这个结果');
  await verifyRows([]);
  await board.getByText('没有匹配的对话', {exact:true}).waitFor();
  await input.clear();
  await verifyRows(titles);
  await page.setViewportSize({width:850, height:590});
  await two.click({trial:true});
  assert.ok(await board.locator('.adhd-grid').evaluate(el=> el.scrollWidth<=el.clientWidth+1));
  await page.setViewportSize({width:1200, height:820});
  console.log('PASS: recent order, filtering, zero/one result and narrow layout');
  await page.screenshot({ path: join(out, 'split-start.png') });
  await two.click();
  await cards.nth(1).waitFor();
  const panes = await cards.evaluateAll(xs => xs.map(el => ({label:el.ariaLabel, x:el.getBoundingClientRect().x, y:el.getBoundingClientRect().y})));
  assert.equal(panes.length, 2);
  assert.ok(panes[0].label.includes(titles[0]));
  assert.ok(panes[1].label.includes(titles[1]));
  assert.ok(panes[1].x > panes[0].x && panes[0].y === panes[1].y);
  await cards.nth(1).locator('.composer-wrap').waitFor();
  await page.screenshot({path:join(out, 'split-two.png')});
  assert.equal((await hub.store.pendingForBot('agent_qa')).length, 0);
  console.log('PASS: newest two open side-by-side in one click without dispatch');
  await board.locator('.adhd-exit').click();
  await board.waitFor({state:'hidden'});
  await nav.click();
  await cards.nth(1).waitFor();
  assert.equal(await cards.count(), 2);
  for (const n of [1, 0]) await cards.nth(n).getByRole('button',{name:'移除此面板'}).click();
  await verifyRows(titles);
  await entries.last().click();
  await cards.first().locator('.composer-wrap').waitFor();
  assert.equal(await cards.count(), 1);
  assert.ok((await cards.first().getAttribute('aria-label')).includes(titles.at(-1)));
  for (const server of [hub, second].filter(Boolean)) assert.equal((await server.store.pendingForBot('agent_qa')).length, 0);
  console.log('PASS: restores both panes, remove to return to list, single open, no sends');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await second?.close();
  await hub.close();
  await rm(dir, {recursive:true, force:true});
}
