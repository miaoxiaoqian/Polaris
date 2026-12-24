import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const load = createRequire(resolve('client/package.json'));
const { chromium } = load('playwright');
const { createServer } = await import(load.resolve('vite'));
const server = await createServer({root: resolve('client'),server:{host:'127.0.0.1',port:0,open:false,hmr:false},logLevel:'error'});
await server.listen();
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME});
  const page = await browser.newPage({viewport:{width:420,height:760}});
  page.on('pageerror', e => console.error(e.message));
  await page.route('**/receipt.html', r => r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
  await page.goto(server.resolvedUrls.local[0]+'receipt.html');
  await page.evaluate(async () => {
    const {MessageContent} = await import('/src/Content.tsx');
    await import('/src/styles.css');
    await import('/src/brand-theme.css');
    await import('/src/expressive-themes.css');
    const {createElement:h} = (await import('/node_modules/.vite/deps/react.js')).default;
    const {createRoot} = (await import('/node_modules/.vite/deps/react-dom_client.js')).default;
    const root = createRoot(document.querySelector('#root'));
    const {CodeBlock} = await import('/src/CodeBlock.tsx');
    window.showOutput = text => root.render(h(CodeBlock,{text}));
    const input = '**请求审批**\nShell\n\n````json\n'+JSON.stringify({command:'echo ```   /'+'a'.repeat(180)+'/文件.txt',args:[1,2,3,4,5,6]},null,2)+'\n````';
    const md = text => ({type:'markdown',text});
    const card = (decision,body=input) => ({type:'card',summary:decision+' — Shell',elements:[md(body),md('持续授权范围提示'),md(decision)]});
    const pending = card('请求审批');
    pending.elements[2]={type:'columns',children:[{type:'button',text:'拒绝',actionId:'deny'}]};
    const blocks=[card('✅ 已允许'),card('⛔ 已拒绝'),pending,card('✅ 已允许',input.replace('请求审批','其他记录')),card('✅ 已允许','**请求审批**\nShell\n\n```json\n{}\n```')];
    root.render(h(MessageContent,{connection:{},message:{id:'test',authorType:'bot',status:'complete',blocks}}));
  });
  const cards = page.locator('.rich-card');
  await cards.nth(4).waitFor({timeout:5000});
  page.setDefaultTimeout(3000);
  await cards.nth(2).locator('pre').waitFor();
  for (const i of [0,1]) {
    const item = cards.nth(i);
    assert.match(await item.innerText(),i ? /已拒绝/ : /已允许/);
    assert.match(await item.innerText(),/Shell[\s\S]*持续授权范围提示/);
    assert.equal(await item.locator('pre').isVisible(),false,'resolved parameters should start folded');
    const before = (await item.boundingBox()).height;
    await item.locator('summary').click();
    assert.equal(await item.locator('pre').isVisible(),true);
    assert.match(await item.locator('pre').innerText(),/echo ```/);
    assert.equal(await item.locator('pre').evaluate(el => el.scrollWidth - el.clientWidth),0,'expanded approval fits pane');
    console.log('height px folded / open',before,(await item.boundingBox()).height);
    await item.locator('summary').press('Enter');
    assert.equal(await item.locator('pre').isVisible(),false);
  }
  for (const i of [2,3,4]) assert.equal(await cards.nth(i).locator('pre').isVisible(),true);
  assert.equal(await cards.nth(2).getByText('拒绝',{exact:true}).isVisible(),true);
  const pendingCode = cards.nth(2).locator('pre');
  for (const width of [320, 420, 900]) {
    await page.setViewportSize({width,height:760});
    assert.equal(await pendingCode.evaluate(el => el.scrollWidth - el.clientWidth),0,'pending approval fits pane');
    assert.ok(await cards.nth(3).locator('pre').evaluate(el => el.scrollWidth > el.clientWidth),'ordinary code keeps columns');
  }
  await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text => {window.copiedInput=text;}}}));
  await cards.nth(2).locator('.code-copy').click();
  const copied = await page.evaluate(() => window.copiedInput);
  assert.equal(copied,await pendingCode.locator('code').textContent());
  assert.equal(JSON.parse(copied).command,'echo ```   /'+'a'.repeat(180)+'/文件.txt');
  console.log('approval receipts, long command wrapping and exact copy passed');

  // Delay clipboard completions without reading or changing the system clipboard.
  await page.evaluate(() => {
    window.writes = [];
    Object.defineProperty(navigator, 'clipboard', {value:{writeText:text =>
      new Promise((resolve,reject) => window.writes.push({text,resolve,reject}))}});
    window.showOutput('partial');
  });
  const copy = page.locator('.code-copy');
  const settle = (index, result) => page.evaluate(async ([i, action]) => {
    window.writes[i][action]();
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, [index, result]);
  await page.getByText('partial',{exact:true}).waitFor();
  await copy.click();
  await page.evaluate(() => window.showOutput('complete'));
  await page.getByText('complete',{exact:true}).waitFor();
  await settle(0,'resolve');
  assert.equal(await page.locator('.code-copy-status').textContent(),'', 'partial copy must not mark the completed output copied');
  await copy.click();
  await copy.click();
  await settle(2,'resolve');
  await settle(1,'reject');
  assert.ok(await page.locator('.code-copy-status').textContent());
  assert.equal(await page.locator('.code-copy-error').count(),0);
  await copy.click();
  await settle(3,'reject');
  assert.equal(await page.locator('.code-copy-error').isVisible(),true);
  await copy.click();
  await settle(4,'resolve');
  assert.equal(await page.locator('.code-copy-error').count(),0);
  assert.deepEqual(await page.evaluate(() => window.writes.map(w => w.text)),['partial','complete','complete','complete','complete']);
  console.log('streaming copy, out-of-order feedback and retry passed');
} finally { await browser?.close(); await server.close(); }
