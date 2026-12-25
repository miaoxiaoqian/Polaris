// A disposable paired host and browser. Both ends of the media path use only
// inert zero-byte markers. Never open a device, codec, speech service or bot.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubServer } from "../../dist/src/hub/server.js";
import { deadlineParts } from "../../dist/src/task-deadline.js";
import { prepareReadmePairing, pairReadmeDevice } from "../../scripts/readme-pairing.mjs";
import { launchTaskBrowser } from "./browser.mjs";

function mediaDoubles() {
  const state = (window.talkFixture = { requests: 0, live: 0, loud: 0, played: 0, interrupted: 0 });
  Object.defineProperty(navigator, "mediaDevices", {
    value: {
      async getUserMedia() {
        state.requests++;
        if (state.delay) await new Promise((resolve) => (state.grant = resolve));
        state.live++;
        const track = {
          readyState: "live",
          stop() {
            if (this.readyState === "live") state.live--;
            this.readyState = "ended";
          },
        };
        return { getTracks: () => [track] };
      },
    },
  });
  window.MediaRecorder = class {
    static isTypeSupported(type) { return type === "audio/webm;codecs=opus"; }
    mimeType = "audio/webm;codecs=opus";
    state = "inactive";
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob([new Uint8Array(1)]) });
        this.onstop();
      });
    }
  };
  window.AudioContext = class {
    state = "running";
    async resume() {}
    async close() { this.state = "closed"; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() {
      return {
        getByteTimeDomainData(samples) {
          samples.fill(state.loud > 0 ? 132 : 128);
          if (state.loud > 0) state.loud--;
        },
      };
    }
    async decodeAudioData() { return {}; }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() {
          if (state.live) throw Error("microphone open during playback");
          state.played++;
          state.finish = () => this.onended();
        },
        stop() { state.interrupted++; },
      };
    }
  };
}

const dir = await mkdtemp(join(tmpdir(), "polaris-talk-"));
const hub = await HubServer.start({
  stateDir: dir,
  clientDir: join(process.cwd(), "client/dist"),
  host: "127.0.0.1",
  port: 0,
});
let browser;
const release = Promise.withResolvers();
try {
  await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
  await hub.store.db.serial(() =>
    hub.store.db.run(
      "INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('talk_qa','协作助手','unused','custom-acp',1)",
    ),
  );
  const { board, bridge } = hub.taskPanel;
  const title = "明天 15:00 核对周报";
  const phrases = ["任务：【工作】" + title, "待办 工作", "分类 1 协作"];
  const pending = Promise.withResolvers();
  bridge.speech.transcribe = async ({ bytes, format }, signal) => {
    assert.equal(format, "webm");
    assert.deepEqual([...bytes], [0]);
    if (phrases.length) return phrases.shift();
    pending.resolve(signal);
    await release.promise;
    return "记一下迟到的转写";
  };
  bridge.speech.synthesize = async () => ({ format: "mp3", bytes: new Uint8Array(1) });
  bridge.configure({ url: "https://speech.example.invalid/", model: "fixture", voice: "fixture" });
  browser = await launchTaskBrowser(dir);
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 320, height: 700 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: "block",
  });
  const errors = [];
  const turns = [];
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/task-panel/talk") turns.push(request.postDataJSON());
  });
  await page.addInitScript(mediaDoubles);
  await page.goto(hub.url);
  await page.getByLabel("主机名称").fill("Polaris Lab");
  await prepareReadmePairing(page, hub);
  await pairReadmeDevice(page, hub);
  await page.locator(".host-workspace:not([hidden]) .app-shell").waitFor();
  await page.goto("about:blank");
  await page.goto(new URL("/#polaris-talk", hub.url).href);
  const tasks = page.getByRole("main", { name: "任务面板" });
  const dialog = page.getByRole("dialog", { name: "语音对话" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const input = dialog.getByLabel("输入文字");
  const log = dialog.getByRole("log");
  const live = () => page.evaluate(() => window.talkFixture.live);
  const finish = () => page.evaluate(() => window.talkFixture.finish());
  const start = button("开始说话");
  const send = button("说完了");
  const interrupt = button("打断播报");
  await start.waitFor();
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(await page.evaluate(() => window.talkFixture.requests), 0);
  assert.equal(turns.length, 0);
  const backgrounds = new Set();
  for (const [width, theme] of [[320, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 700 });
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
    const layout = await dialog.evaluate((node) => {
      const style = getComputedStyle(node);
      const fits = [...node.querySelectorAll("button, input, select")].every((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
          rect.width >= 44 && rect.height >= 44 &&
          control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        );
      });
      return { fits, overflow: node.scrollWidth - node.clientWidth, background: style.backgroundColor };
    });
    assert.ok(layout.fits && layout.overflow <= 1, JSON.stringify({ width, layout }));
    backgrounds.add(layout.background);
  }
  assert.equal(backgrounds.size, 2);
  // Simulate a phone keyboard that shrinks only the visual viewport.
  await input.focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { value: 342, configurable: true });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true");
  assert.ok(await input.evaluate((node) => node.getBoundingClientRect().bottom <= visualViewport.height + 1));
  await page.evaluate(() => {
    document.activeElement.blur();
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "false");
  console.log("PASS: paired deep link, no automatic capture, compact controls and dark theme");

  await start.tap();
  await send.waitFor();
  await page.evaluate(() => (window.talkFixture.loud = 4));
  await interrupt.waitFor();
  await log.getByText(/已记入待办/).waitFor();
  assert.equal(await live(), 0);
  const [created] = (await board.read("owner", {})).items;
  assert.equal(created.text, title);
  assert.equal(created.category, "工作");
  assert.equal(deadlineParts(created.deadline).time, "15:00");
  await finish();
  await send.tap();
  await interrupt.waitFor();
  await log.getByText(/1\. 明天 15:00 核对周报/).waitFor();
  await interrupt.tap();
  await send.tap();
  await interrupt.waitFor();
  await log.getByText(/已移至协作/).waitFor();
  await button("静音").tap();
  await finish();
  await start.waitFor();
  assert.equal(await live(), 0);
  assert.equal(await page.evaluate(() => window.talkFixture.interrupted), 1);
  const [updated] = (await board.read("owner", {})).items;
  assert.equal(updated.id, created.id);
  assert.equal(updated.category, "协作");
  assert.equal(updated.deadline, created.deadline);
  assert.equal(new Set(turns.map((turn) => turn.session)).size, 1);
  assert.equal(new Set(turns.map((turn) => turn.id)).size, 3);
  assert.deepEqual(turns.map((turn) => turn.previous), [undefined, turns[0].id, turns[1].id]);
  console.log("PASS: automatic and manual send, playback, interruption, list and recategorize the same task");

  // Simulate an outstanding transcription even after the caller disconnects.
  await start.tap();
  await send.tap();
  const signal = await Promise.race([
    pending.promise,
    page.waitForTimeout(5000).then(() => assert.fail("missing transcription")),
  ]);
  await dialog.getByLabel("对话对象").selectOption("talk_qa");
  await start.waitFor();
  if (!signal.aborted) await Promise.race([
    new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
    page.waitForTimeout(4000).then(() => assert.fail("missing request cancellation")),
  ]);
  release.resolve();
  await input.fill("分类 1 错误分类");
  await button("发送文字").tap();
  await log.getByText(/编号已失效/).waitFor();
  await interrupt.waitFor();
  await finish();
  await start.waitFor();
  assert.equal(turns.at(-1).agent, "talk_qa");
  assert.notEqual(turns.at(-1).session, turns[0].session);
  assert.equal(turns.at(-1).previous, undefined);
  assert.doesNotMatch(await log.innerText(), /迟到|核对周报/);
  assert.equal((await board.read("owner", {})).items.length, 1);
  assert.equal(await live(), 0);
  console.log("PASS: switching recipients cancels transcription and isolates numbered commands");

  const recipient = dialog.getByLabel("对话对象");
  const submit = button("发送文字");
  const savedTurn = turns.at(-1);
  const savedHistory = await log.innerText();
  const changeAvailability = async (online) => {
    await hub.store.db.serial(() =>
      hub.store.db.run("UPDATE bots SET online=? WHERE id='talk_qa'", [online ? 1 : 0]),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  assert.equal(turns.length, 5);
  await input.fill("待办 协作");
  await start.tap();
  await send.waitFor();
  await changeAvailability(false);
  await dialog.getByText(/助手已离线/).waitFor();
  assert.equal(await live(), 0);
  assert.equal(await recipient.inputValue(), "talk_qa");
  assert.match(await recipient.locator("option:checked").innerText(), /协作助手.*离线/);
  assert.equal(await input.inputValue(), "待办 协作");
  assert.equal(await log.innerText(), savedHistory);
  assert.ok(await start.isDisabled());
  assert.ok(await submit.isDisabled());
  await input.press("Enter");
  await changeAvailability(true);
  await dialog.getByText("麦克风已关闭", { exact: true }).waitFor();
  assert.equal(await live(), 0);
  assert.equal(turns.length, 5);
  assert.equal(await recipient.inputValue(), "talk_qa");
  assert.equal(await log.innerText(), savedHistory);
  assert.equal(await input.inputValue(), "待办 协作");
  await submit.tap();
  await interrupt.waitFor();
  assert.equal(turns.at(-1).agent, "talk_qa");
  assert.equal(turns.at(-1).session, savedTurn.session);
  assert.equal(turns.at(-1).previous, savedTurn.id);
  await finish();
  await start.waitFor();
  console.log("PASS: offline recipients pause capture and preserve selection, conversation and draft");

  const beforeFailure = await log.innerText();
  const requests = await page.evaluate(() => window.talkFixture.requests);
  bridge.speech.transcribe = async () => {
    throw Error("transcription_failed");
  };
  await start.tap();
  await send.tap();
  await dialog
    .getByRole("status")
    .getByText(/没能识别/)
    .waitFor();
  await start.waitFor();
  assert.equal(await page.evaluate(() => window.talkFixture.requests), requests + 1);
  assert.equal(await live(), 0);
  assert.equal(await log.innerText(), beforeFailure);
  console.log("PASS: an empty transcript shows the diagnostic without reopening the microphone");

  // The host sees a new list but the user never receives it. Only the last
  // reply actually shown should be acknowledged on the next command.
  for (const cancel of [false, true]) {
    const received = turns.at(-1);
    const visible = await log.innerText();
    let dropped;
    await page.route(
      "**/api/task-panel/talk",
      async (route) => {
        dropped = await (await route.fetch()).json();
        if (cancel) await button("取消等待").tap();
        await route.abort("failed");
      },
      { times: 1 },
    );
    await input.fill("待办");
    await submit.tap();
    if (cancel) await start.waitFor();
    else await dialog.getByText(/没有收到回复/).waitFor();
    assert.match(dropped.text, /1\. 明天 15:00 核对周报/);
    assert.equal(turns.at(-1).previous, received.id);
    assert.equal(await log.innerText(), visible);
    assert.equal(await input.inputValue(), "待办");
    await input.fill("完成 1");
    await submit.tap();
    await interrupt.waitFor();
    assert.equal(turns.at(-1).previous, received.id);
    assert.match(await log.locator("p").last().innerText(), /编号已失效/);
    assert.equal((await board.read("owner", {})).items[0].state, "queued");
    await finish();
    await start.waitFor();
  }
  console.log("PASS: lost or canceled list responses cannot redirect numbered commands");

  await page.evaluate(() => (window.talkFixture.delay = true));
  await start.tap();
  await page.waitForFunction(() => !!window.talkFixture.grant);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    window.talkFixture.delay = false;
    window.talkFixture.grant();
  });
  await start.waitFor();
  assert.equal(await live(), 0);
  await start.tap();
  await send.waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  await start.waitFor();
  assert.equal(await live(), 0);
  await start.tap();
  await send.waitFor();
  await button("挂断").tap();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await live(), 0);
  assert.equal(turns.length, 11);
  await tasks.locator(".tt-row").filter({ hasText: title }).filter({ hasText: "协作" }).waitFor();
  bridge.configure();
  await page.setViewportSize({ width: 320, height: 700 });
  const mediaCounts = () => page.evaluate(() => [window.talkFixture.requests, window.talkFixture.played]);
  const beforeText = await mediaCounts();
  await tasks.getByRole("button", { name: "语音对话", exact: true }).tap();
  await start.waitFor();
  assert.equal(await dialog.getByLabel("对话对象").inputValue(), "");
  assert.equal(await log.locator("p").count(), 0);
  await input.fill("待办 协作");
  await input.press("Enter");
  await log.getByText(/1\. 明天 15:00 核对周报/).waitFor();
  assert.deepEqual(await mediaCounts(), beforeText);
  assert.ok(turns.slice(0, -1).every((item) => item.session !== turns.at(-1).session));
  assert.equal(turns.at(-1).previous, undefined);
  await button("挂断").tap();
  assert.deepEqual(errors, []);
  console.log("PASS: delayed permission, background release, hangup, toolbar reopen and text-only reply");
} finally {
  release.resolve();
  await browser?.close();
  await hub.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
