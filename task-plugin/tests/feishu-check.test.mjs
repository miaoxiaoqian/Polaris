// No real channel credentials or requests. The only POST allowed by these
// fixtures is the tenant grant. Never trigger an upload, reply or agent.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { desktopHostDirectory } from "../../dist/src/host-cli/paths.js";
import { Feishu } from "../../dist/src/hub/task-panel/channels.js";
import { saveConfig } from "../config.mjs";
import { runSetup } from "../setup.mjs";
import { host } from "./host.mjs";

const cfg = {
  appId: "cli_check", secret: "synthetic-credential", chatId: "oc_only", users: ["ou_own"],
  since: 1710000000,
  mobile: { mode: "tasks", agents: [], voice: false, notify: false, sinceMs: 1710000000000 },
};
const api = "/open-apis/";
const grant = api + "auth/v3/tenant_access_token/internal";
const history = api + "im/v1/messages";
const chat = api + "im/v1/chats/" + cfg.chatId;
const ok = (data) => Response.json({ code: 0, data });
const deny = () => Response.json({ code: 99991672, msg: "sensitive-details" }, { status: 400 });
const hidden = /cli_check|synthetic-credential|oc_only|ou_own|sensitive-details|sentinel|offline-bearer|https?:/;
const snapshot = async (file) => {
  const { ino, size, mtimeMs, ctimeMs } = await stat(file);
  return { ino, size, mtimeMs, ctimeMs };
};
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "polaris-channel-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function provider(overrides = {}) {
  const requests = [];
  const transport = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    requests.push([init.method, pathname, init.redirect, searchParams]);
    if (overrides[pathname]) return overrides[pathname]();
    if (pathname === grant)
      return Response.json({ code: 0, tenant_access_token: "offline-bearer", expire: 7200 });
    if (pathname === history)
      return ok({ has_more: true, page_token: "sentinel", items: [{ body: { content: "sentinel" } }] });
    if (pathname === chat) return ok({ chat_mode: "p2p", chat_id: cfg.chatId });
    throw Error("unexpected");
  };
  return { requests, transport };
}

test("check-feishu diagnoses the selected host without importing, enabling or sending", async (t) => {
  const dir = await temp(t);
  const out = [];
  const { requests, transport } = provider();
  const run = () => runSetup("check-feishu", dir, { transport, print: (s) => out.push(s), interactive: false });
  await assert.rejects(run(), /未配置/);
  assert.equal(requests.length, 0);
  assert.deepEqual(await readdir(dir), []);
  for (const [mobile, pattern] of [[undefined, /手机回信关闭/], [cfg.mobile, /只管待办/]]) {
    await saveConfig(dir, { feishu: { ...cfg, mobile } });
    const file = join(dir, "task-channels.json");
    const before = await snapshot(file);
    out.length = requests.length = 0;
    await run();
    assert.deepEqual(requests.map((row) => row.slice(0, 3)), [
      ["POST", grant, "error"], ["GET", history, "error"], ["GET", chat, "error"],
    ]);
    const params = requests[1][3];
    assert.equal(params.get("container_id"), cfg.chatId);
    assert.equal(params.get("page_size"), "1");
    const span = Number(params.get("end_time")) - Number(params.get("start_time"));
    assert.ok(span > 0 && span <= 10);
    assert.equal(params.has("page_token"), false);
    assert.match(out.join(" "), /鉴权.*收件.*单聊/);
    assert.match(out.join(" "), /未发送/);
    assert.match(out.join(" "), pattern);
    assert.doesNotMatch(out.join(" "), hidden);
    assert.deepEqual(await snapshot(file), before);
    assert.deepEqual(await readdir(dir), ["task-channels.json"]);
  }
});

test("CLI stops at a replaced binding even when the original settings are restored", async (t) => {
  const dir = await temp(t);
  const paths = [grant, history, chat];
  for (const after of paths) for (const change of ["remove", "replace", "restore"]) {
    const { requests, transport } = provider();
    const output = [];
    await saveConfig(dir, { feishu: cfg });
    await assert.rejects(runSetup("check-feishu", dir, {
      print: (s) => output.push(s),
      transport: async (url, init) => {
        const response = await transport(url, init);
        if (new URL(url).pathname === after) {
          await saveConfig(dir, change === "remove" ? {} : { feishu: { ...cfg, chatId: "oc_other" } });
          if (change === "restore") await saveConfig(dir, { feishu: cfg });
        }
        return response;
      },
    }), /配置已更改/);
    assert.deepEqual(requests.map(([, path]) => path), paths.slice(0, paths.indexOf(after) + 1));
    assert.doesNotMatch(output.join(" "), hidden);
    assert.doesNotMatch(output.join(" "), /均通过/);
  }
});

test("only a chat scope failure points to im:chat:read and provider errors stay private", async (t) => {
  const dir = await temp(t);
  await saveConfig(dir, { feishu: cfg });
  for (const [endpoint, response, stage, issue, guidance, calls] of [
    [grant, deny, "auth", "permissions", /鉴权/, 1],
    [grant, () => Response.json({ code: 0, tenant_access_token: {} }), "auth", "expired", /鉴权/, 1],
    [history, deny, "inbox", "permissions", /收件/, 2],
    [history, () => new Response("private", { status: 429 }), "inbox", "rate_limit", /限流/, 2],
    [history, () => ok({ items: "sentinel" }), "inbox", "request_failed", /收件/, 2],
    [history, () => ok({ items: [{}, {}] }), "inbox", "request_failed", /收件/, 2],
    [chat, deny, "chat", "chat_scope", /im:chat:read/, 3],
    [chat, () => ok({ chat_mode: "group", chat_type: "private" }), "chat", "not_private", /单聊/, 3],
    [chat, () => ok({ chat_mode: "p2p", chat_id: "oc_other" }), "chat", "not_private", /单聊/, 3],
    [chat, () => new Response(null, { status: 401 }), "chat", "expired", /凭据|过期/, 3],
    [chat, () => { throw Error("https://offline.invalid/sensitive-details"); }, "chat", "request_failed", /单聊/, 3],
  ]) {
    const { transport, requests } = provider({ [endpoint]: response });
    const check = await new Feishu(cfg, transport).check(AbortSignal.timeout(3000));
    assert.deepEqual(check, { stage, issue });
    assert.equal(requests.length, calls);
    const out = [];
    await assert.rejects(runSetup("check-feishu", dir, { transport, print: (s) => out.push(s) }), (error) => {
      assert.match(error.message, guidance);
      const text = [...out, error.message].join(" ");
      assert.doesNotMatch(text, hidden);
      if (issue !== "chat_scope") assert.doesNotMatch(text, /im:chat:read/);
      return true;
    });
    assert.equal(requests.length, 2 * calls);
  }
  const { transport, requests } = provider();
  const multiple = new Feishu({ ...cfg, users: [...cfg.users, "ou_other"], mobile: undefined }, transport);
  assert.deepEqual(await multiple.check(AbortSignal.timeout(3000)), { stage: "binding" });
  assert.equal(requests.length, 2);
  await assert.rejects(multiple.check(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(requests.length, 2);
  const future = new Feishu({ ...cfg, since: Math.floor(Date.now() / 1000) + 100 }, transport);
  assert.deepEqual(await future.check(AbortSignal.timeout(3000)), { stage: "pending" });
  assert.deepEqual(requests.slice(2).map((r) => r[1]), [grant]);
});

test("paired checks only use the advertised host binding and never advance intake or deliver", async (t) => {
  const { hub, url, session, request, stateDir, close } = await host();
  t.after(close);
  const post = (input, token = session.token) => fetch(url + "/check-feishu", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const board = async () => (await request(undefined, { view: "unified" })).json();
  assert.equal((await board()).feishuCheck, undefined);
  assert.equal((await post({}, "unknown")).status, 401);
  const chatGate = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let chatResponse = deny;
  const fixture = provider({ [chat]: () => chatResponse() });
  hub.taskPanel.transport = async (url, init) => {
    const path = new URL(url);
    if (path.pathname === history && path.searchParams.get("page_size") === "50") return ok({ items: [] });
    return fixture.transport(url, init);
  };
  const bind = async (feishu) => {
    await saveConfig(stateDir, { feishu });
    await hub.taskPanel.reloadChannels();
  };
  await bind(cfg);
  const revision = (await board()).feishuCheck;
  assert.ok(revision);
  assert.doesNotMatch(revision, hidden);
  await hub.store.db.run("UPDATE users SET role='member' WHERE id='owner'");
  try {
    assert.equal((await post({ revision })).status, 403);
    assert.equal(fixture.requests.filter(([, path]) => path === chat).length, 0);
  } finally {
    await hub.store.db.run("UPDATE users SET role='owner' WHERE id='owner'");
  }
  assert.equal((await post({ revision, chatId: "oc_wrong" })).status, 400);
  assert.equal((await post({ revision: crypto.randomUUID() })).status, 409);
  const denied = await post({ revision });
  assert.equal(denied.status, 200);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.deepEqual(await denied.json(), { stage: "chat", issue: "chat_scope" });
  chatResponse = () => ok({ chat_mode: "p2p" });
  assert.deepEqual(await (await post({ revision })).json(), { stage: "ready" });
  assert.equal((await board()).items.length, 0);
  assert.equal(fixture.requests.filter(([verb, path]) => verb !== "GET" && path !== grant).length, 0);
  assert.equal(fixture.requests.filter(([, path]) => path === chat).length, 2);
  assert.equal((await hub.store.db.all("SELECT 1 FROM task_plugin_mobile_seen")).length, 0);
  // No second probe while the first is outstanding. Changing accounts
  // invalidates both the in-flight result and the previous device button.
  chatResponse = () => {
    pending.resolve();
    return chatGate.promise;
  };
  const outstanding = post({ revision });
  try {
    await Promise.race([pending.promise, outstanding.then(() => assert.fail("check did not reach chat"))]);
    assert.equal((await post({ revision })).status, 409);
    await bind({ ...cfg, appId: "cli_changed" });
  } finally {
    chatGate.resolve(ok({ chat_mode: "p2p" }));
  }
  assert.equal((await outstanding).status, 409);
  assert.notEqual((await board()).feishuCheck, revision);
  assert.equal((await post({ revision })).status, 409);
  await bind(undefined);
  assert.equal((await board()).feishuCheck, undefined);
});

test("a revoked owner cannot continue a probe from history to chat verification", async (t) => {
  const { hub, url, session, request, stateDir, close } = await host();
  t.after(close);
  const fixture = provider({
    [history]: async () => {
      await hub.store.db.run("UPDATE users SET role='member' WHERE id='owner'");
      return ok({ items: [] });
    },
  });
  hub.taskPanel.transport = async (url, init) => {
    const path = new URL(url);
    if (path.pathname === history && path.searchParams.get("page_size") === "50") return ok({ items: [] });
    return fixture.transport(url, init);
  };
  await saveConfig(stateDir, { feishu: cfg });
  await hub.taskPanel.reloadChannels();
  const { feishuCheck: revision } = await (await request()).json();
  const result = await fetch(url + "/check-feishu", {
    method: "POST", headers: { authorization: "Bearer " + session.token, "content-type": "application/json" },
    body: JSON.stringify({ revision }),
  });
  assert.equal(result.status, 403);
  assert.equal(fixture.requests.filter(([, path]) => path === history).length, 1);
  assert.equal(fixture.requests.filter(([, path]) => path === chat).length, 0);
  assert.doesNotMatch(await result.text(), hidden);
});

test("desktop inspection is explicit and never acts as a writable path or fallback", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = await temp(t);
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, "data"), TAROBOT_HOST_DIR: home };
  const dir = desktopHostDirectory(process.platform, home, env);
  const cli = (...args) => spawnSync(process.execPath, [resolve("task-plugin/setup.mjs"), ...args],
    { cwd: home, env, encoding: "utf8", timeout: 5000 });
  await saveConfig(dir, { feishu: cfg });
  const desktop = cli("status", "--desktop");
  assert.equal(desktop.status, 0);
  assert.match(desktop.stdout, /桌面主机/);
  assert.match(desktop.stdout, /只管待办/);
  assert.doesNotMatch(desktop.stdout, hidden);
  assert.match(cli("status").stdout, /飞书消息  未配置/);
  assert.match(cli("status").stdout, /--desktop/);
  for (const args of [["off-feishu", "--desktop"], ["mobile-feishu", "--desktop"], ["status", "--desktpo"],
    ["check-feishu", dir, "--desktop"], ["off-feishu", home, "--desktop"]]) {
    const result = cli(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /参数|只读/);
    assert.doesNotMatch(result.stderr, hidden);
  }
  assert.equal((await readdir(home)).includes("--desktop"), false);
  const legacy = dir.replace("com.tarobot.client", "com.tarocub.client");
  await saveConfig(legacy, { feishu: { ...cfg, mobile: undefined } });
  assert.equal(cli("status", "--desktop").status, 1);
  await rm(dir, { recursive: true });
  assert.match(cli("status", "--desktop").stdout, /手机回信关闭/);
  await symlink(legacy, dir, "dir");
  assert.equal(cli("status", "--desktop").status, 1);
});
