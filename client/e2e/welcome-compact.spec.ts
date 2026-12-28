import { test, expect } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { createServer } from "./fixtures/vite.js";

let server: ViteDevServer;
test.beforeAll(async () => { server = await createServer({ server: { host: "127.0.0.1", port: 0 } }); await server.listen(); });
test.afterAll(async () => { await server?.close(); });

test("compact desktop setup keeps primary choices in view and marks test builds", async ({page}) => {
  await page.setViewportSize({width:1200,height:820});
  await page.goto(server.resolvedUrls!.local[0]+"e2e/fixtures/pairing-design.html?platform=macos");
  const box=page.locator('.desktop-welcome');
  await expect(box).toBeVisible();
  const shot=async (name:string) => { if (process.env.WELCOME_QA) await box.screenshot({path:`${process.env.WELCOME_QA}/${name}.png`,animations:'disabled'}); };
  await shot('welcome');
  await expect(box).toBeInViewport({ratio:0.999,timeout:1200});
  await expect(box.getByText('仅连接远程主机',{exact:true})).toBeVisible({timeout:1800});
  await expect(box.getByText('隔离测试版')).toBeHidden();
  await page.evaluate(()=>document.documentElement.dataset.tbQa='true');
  await expect(box.getByText('隔离测试版')).toBeVisible();
  await box.locator('.host-role-primary').click();
  await expect(box.getByRole('alert')).toContainText('缺少主机组件');
  await expect(box.getByRole('button',{name:'重试',exact:true})).toHaveCount(0);
  await expect(box).toBeInViewport({ratio:0.999});
  await shot('missing');
  await page.setViewportSize({width:360,height:700});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('main')!.scrollWidth<=innerWidth)).toBe(true);
  await shot('compact');
});

test('remote-only never starts a local host',async ({page})=>{
  await page.goto(server.resolvedUrls!.local[0]+"e2e/fixtures/native-transport.html");
  await page.waitForFunction(()=>!!(window as any).nativeTransportFixture);
  await page.evaluate(()=>{
    const f=(window as any).nativeTransportFixture;
    (window as any).starts=0;
    f.mockIPC((cmd:string,args:any)=>{if(cmd==='desktop_host'&&args.action==='start') (window as any).starts++;return {};});
    f.renderPairing();
  });
  await page.getByRole('button',{name:'仅连接远程主机',exact:true}).click({timeout:2500});
  await expect(page.getByRole('heading',{name:'连接你的 Polaris'})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).starts)).toBe(0);
});

test('retry preserves join intent, name and limits diagnostics to safe reasons', async ({page})=>{
  await page.goto(server.resolvedUrls!.local[0]+"e2e/fixtures/native-transport.html");
  await page.waitForFunction(()=>!!(window as any).nativeTransportFixture);
  await page.evaluate(()=>{
    const f=(window as any).nativeTransportFixture;
    const calls:string[]=[]; (window as any).calls=calls;
    f.mockIPC((cmd:string,args:any)=>{
      if(cmd==='desktop_host'&&args.action==='status')return {hostName:'MacBook'};
      if(cmd==='desktop_host'&&args.action==='start'){
        calls.push(args.device.hostName);
        if(calls.length===1) throw new Error('desktop_host_operation_failed|reason=database_busy|extra=private-test');
        if(calls.length===2) throw new Error('desktop_host_operation_failed|reason=resource_busy|error=EADDRINUSE|extra=private-test');
        return {running:true,url:'http://127.0.0.1:8789',publicKey:'fixture-host'};
      }
      if(cmd==='device_create')return {deviceId:'device_local',keyRef:'device_local',publicKey:'device-key'};
      if(cmd==='desktop_host'&&args.action==='pair')return {};
      throw new Error('unexpected_native_request');
    });
    f.renderPairing();
  });
  await page.getByLabel('主机名称',{exact:true}).fill('本机测试');
  await page.locator('.host-role').last().click();
  await expect(page.getByRole('alert')).toContainText('数据库正忙',{timeout:1800});
  await expect(page.locator('body')).not.toContainText('private-test');
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('端口冲突');
  await expect(page.locator('body')).not.toContainText('private-test');
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.getByRole('heading',{name:'连接你的 Polaris'})).toBeVisible();
  await expect(page.locator('.pairing-journey')).toBeVisible();
  expect(await page.evaluate(()=>(window as any).calls)).toEqual(['本机测试','本机测试','本机测试']);
});
