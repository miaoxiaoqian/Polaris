import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig } from "../config.mjs";
import { runSetup } from "../setup.mjs";

const base = "https://ilinkai.weixin.qq.com";
const weixin = { base, bot: "test@im.bot", user: "user@im.wechat", token: "fixture-token" };
const feishu = {
  appId: "cli_fixture",
  chatId: "oc_direct",
  users: ["ou_me"],
  secret: "fixture-secret",
  since: 1700000000,
};
const agent = {
  mode: "agent",
  agents: ["approved-worker"],
  voice: true,
  notify: false,
  sinceMs: 1700000000000,
};
const speech = {
  url: "https://offline.invalid/v1/audio/speech",
  model: "test-model",
  voice: "test-voice",
  token: "fixture-speech-token",
};

async function fixture(t, config = { capture: "marked", weixin, feishu }) {
  const dir = await mkdtemp(join(tmpdir(), "polaris-mobile-setup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await saveConfig(dir, config);
  const run = async (mode, answers = [], options = {}) => {
    const printed = [],
      hidden = [];
    let index = 0;
    await runSetup(mode, dir, {
      interactive: true,
      ask: async (label, secret = false) => {
        assert.ok(index < answers.length, "unexpected prompt");
        printed.push(label);
        if (secret) hidden.push(index);
        return answers[index++];
      },
      print: (value) => printed.push(value),
      transport: async () => assert.fail("unexpected network request"),
      showQr: () => assert.fail("unexpected QR code"),
      pause: async () => {},
      ...options,
    });
    assert.equal(index, answers.length);
    return { hidden, output: printed.join("\n") };
  };
  return { dir, run, load: () => loadConfig(dir) };
}

test("task replies are separate from intake and require an explicit opt-in for each channel", async (t) => {
  const { dir, run, load } = await fixture(t);
  const before = await load();
  await run("mobile-weixin", [""]);
  await run("mobile-weixin", ["1", "", "", "", ""]);
  await run("mobile-feishu", ["1", "n"]);
  assert.deepEqual(await load(), before);
  const started = Date.now();
  const { output } = await run("mobile-weixin", ["1", "n", "y", "", "开启"]);
  const current = await load();
  assert.ok(current.weixin.mobile.sinceMs >= started);
  assert.deepEqual(current.weixin.mobile, {
    sinceMs: current.weixin.mobile.sinceMs,
    mode: "tasks",
    agents: [],
    voice: false,
    notify: true,
  });
  assert.match(output, /同一入口|该入口/);
  assert.match(output, /各来源.*能改期.*改分类.*勾选个人待办/);
  assert.match(output, /私人备注/);
  assert.match(output, /会话过期/);
  assert.deepEqual(current.feishu, before.feishu);
  assert.equal((await stat(join(dir, "task-channels.json"))).mode & 0o777, 0o600);
  await run("mobile-weixin", ["0"]);
  assert.deepEqual(await load(), before);
});

test("only the explicitly confirmed Agent list is saved and only a fixed assistant defaults to its first ID", async (t) => {
  const { run, load } = await fixture(t);
  const before = await load();
  const choices = ["2", "y", "main，review, main", "y", "n", ""];
  await run("mobile-feishu", [...choices, "y"]);
  assert.deepEqual(await load(), before);
  for (const ids of [
    "",
    "a,b/c",
    "a,,b",
    "a".repeat(129),
    Array.from({ length: 21 }, (_, i) => "agent" + i).join(","),
  ])
    await assert.rejects(run("mobile-weixin", ["3", ids]), /Agent ID/);
  assert.deepEqual(await load(), before);
  const { output } = await run("mobile-feishu", [...choices, "授权"]);
  const { feishu: f } = await load();
  assert.equal(f.mobile.mode, "hub");
  assert.deepEqual(f.mobile.agents, ["main", "review"]);
  assert.equal(f.mobile.voice, true);
  assert.equal(f.mobile.notify, false);
  assert.match(output, /读取或修改/);
  assert.match(output, /本人.*单聊/);
  assert.match(output, /中枢会从可用助手中选择/);
  assert.doesNotMatch(output, /默认 Agent/);
  assert.match(output, /Ogg Opus/);
  const fixed = await run("mobile-weixin", ["3", "fixed", "n", "n", "", "授权"]);
  assert.match(fixed.output, /默认 Agent 为 fixed/);
  assert.match(fixed.output, /MP3 附件/);
  const next = await load();
  assert.equal(next.weixin.mobile.mode, "agent");
  assert.deepEqual(next.weixin.mobile.agents, ["fixed"]);
  assert.deepEqual(next.feishu, f);
});

test("a call link is opt-in, scoped to one binding and accepts only a bare HTTPS origin", async (t) => {
  const { run, load } = await fixture(t);
  const root = "https://calls.invalid:9443";
  const choose = ["1", "n", "n"];
  for (const bad of [
    "http://calls.invalid",
    "https://user:pass@calls.invalid",
    root + "/path",
    root + "/..",
    root + "/%2e",
    root + "?token=secret",
    root + "#secret",
    root + "/#",
    "file:///tmp",
    root + "\\path",
  ]) {
    await assert.rejects(run("mobile-weixin", [...choose, bad]), /HTTPS 根地址/);
    assert.equal((await load()).weixin.mobile, undefined);
  }
  const { output } = await run("mobile-feishu", ["1", "y", "n", "n", root + "/", "开启"]);
  assert.match(output, /通话页链接.*绑定私聊/);
  const config = await load();
  assert.equal(config.feishu.mobile.talkUrl, root);
  assert.equal(config.weixin.mobile, undefined);
  const status = (await run("status")).output;
  assert.match(status, /通话链接已配置/);
  assert.ok(!status.includes(root));
  await run("mobile-feishu", ["1", "y", "n", "n", "", "开启"]);
  assert.equal((await load()).feishu.mobile.talkUrl, undefined);
});

test("missing bindings and multiple Feishu users cannot enable mobile replies", async (t) => {
  const data = { feishu: { ...feishu, users: ["ou_first", "ou_second"] } };
  const { run, load } = await fixture(t, data);
  await assert.rejects(run("mobile-feishu", ["1"]), /一个用户/);
  await assert.rejects(run("mobile-weixin"), /先用 weixin/);
  assert.deepEqual(await load(), data);
});

test("speech needs a trusted endpoint, a hidden token prompt and independent confirmation", async (t) => {
  const { run, load } = await fixture(t, { weixin: { ...weixin, mobile: agent }, feishu });
  const args = [speech.url, speech.model, speech.voice, speech.token];
  const declined = await run("speech", [...args, "y"]);
  assert.deepEqual(declined.hidden, [3]);
  assert.match(declined.output, /语音回复.*配对.*文字/);
  assert.equal((await load()).speech, undefined);
  for (const bad of [
    "http://remote.invalid/speech",
    "https://name:secret@remote.invalid/v1/audio/speech",
    speech.url + "?key=credential",
    speech.url + "#tag",
    "file:///tmp/mock",
  ])
    await assert.rejects(run("speech", [bad, ...args.slice(1)]), /语音接口地址/);
  await run("speech", [...args, "启用"]);
  assert.deepEqual((await load()).speech, speech);
  const { output } = await run("status", [], { interactive: false });
  assert.match(output, /固定 Agent.*语音回复开启.*进度回信关闭/);
  assert.match(output, /语音服务.*已启用/);
  for (const value of [
    ...args,
    weixin.token,
    weixin.bot,
    weixin.user,
    feishu.secret,
    feishu.chatId,
    agent.agents[0],
  ])
    assert.ok(!output.includes(value));
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    const url = "http://" + host + ":9000/v1/audio/speech";
    await run("speech", [url, speech.model, speech.voice, "", "启用"]);
    assert.deepEqual((await load()).speech, { url, model: speech.model, voice: speech.voice });
  }
  await run("off-speech");
  assert.equal((await load()).speech, undefined);
  assert.deepEqual((await load()).weixin.mobile, agent);
});

test("rebinding a Feishu inbox revokes its old mobile authorizations and keeps the other channel unchanged", async (t) => {
  const { run, load } = await fixture(t, {
    capture: "marked",
    feishu: { ...feishu, mobile: agent },
    weixin: { ...weixin, mobile: agent },
  });
  const calls = [];
  const { hidden } = await run("feishu", ["cli_new", "oc_new", "ou_new", "hidden-fixture"], {
    transport: async (url, init) => {
      calls.push({ url, init });
      return Response.json(
        calls.length === 1 ? { code: 0, tenant_access_token: "offline" } : { code: 0, data: { items: [] } },
      );
    },
  });
  assert.deepEqual(hidden, [3]);
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      (call) => call.init.redirect === "error" && new URL(call.url).origin === "https://open.feishu.cn",
    ),
  );
  const data = await load();
  assert.equal(data.feishu.mobile, undefined);
  assert.deepEqual(data.feishu.users, ["ou_new"]);
  assert.deepEqual(data.weixin.mobile, agent);
  assert.equal(data.capture, "marked");
});

function scan(steps) {
  const calls = [];
  return {
    calls,
    options: {
      showQr: (q) => assert.equal(q, "offline-image"),
      transport: async (url, init) => {
        calls.push({ url: new URL(url), init });
        if (calls.length === 1)
          return Response.json({ qrcode: "offline-code", qrcode_img_content: "offline-image" });
        assert.ok(steps.length, "unexpected QR poll");
        return Response.json(steps.shift());
      },
    },
  };
}

test("iLink self-bind supports repeated PIN challenges, clears accepted digits and keeps GET headers minimal", async (t) => {
  const { run, load } = await fixture(t, { capture: "marked", weixin: { ...weixin, mobile: agent } });
  const { calls, options } = scan([
    { status: "need_verifycode" },
    { status: "confirmed_but_need_verifycode" },
    { status: "scaned" },
    { status: "scaned_but_redirect", redirect_host: "ilinkai2.weixin.qq.com" },
    {
      status: "confirmed",
      ilink_bot_id: "other@im.bot",
      ilink_user_id: "scanner@im.wechat",
      bot_token: "new-token",
    },
  ]);
  const { output, hidden } = await run("weixin", ["0012", "0312"], options);
  assert.deepEqual(hidden, [0, 1]);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].url.href, base + "/ilink/bot/get_bot_qrcode?bot_type=3");
  assert.deepEqual(JSON.parse(calls[0].init.body), { local_token_list: [] });
  assert.equal(calls[0].init.headers.AuthorizationType, "ilink_bot_token");
  assert.ok(calls.every(({ init }) => init.redirect === "error" && !init.headers.Authorization));
  assert.ok(
    calls.slice(1).every(({ init }) => !init.headers.AuthorizationType && !init.headers["X-WECHAT-UIN"]),
  );
  assert.deepEqual(
    calls.slice(1).map(({ url }) => url.searchParams.get("verify_code")),
    [null, "0012", "0312", null, null],
  );
  assert.equal(calls.at(-1).url.origin, "https://ilinkai2.weixin.qq.com");
  assert.deepEqual((await load()).weixin, {
    base: "https://ilinkai2.weixin.qq.com",
    bot: "other@im.bot",
    user: "scanner@im.wechat",
    token: "new-token",
  });
  for (const item of ["0012", "0312", "offline-code", "offline-image", "new-token"])
    assert.ok(!output.includes(item));
});

test("a failed or off-domain self-bind never replaces credentials", async (t) => {
  const original = { weixin: { ...weixin, mobile: agent } };
  const { run, load } = await fixture(t, original);
  for (const step of [
    { status: "binded_redirect" },
    { status: "expired" },
    { status: "verify_code_blocked" },
    { status: "scaned_but_redirect", redirect_host: "ilinkai.weixin.qq.com.invalid" },
    { status: "confirmed", baseurl: "https://external.invalid", bot_token: "fixture" },
  ]) {
    const { calls, options } = scan([step]);
    await assert.rejects(run("weixin", [], options));
    assert.equal(calls.length, 2);
    assert.deepEqual(await load(), original);
  }
});

test("non-interactive writes, unsafe files, and stale setup sessions cannot restore revoked access", async (t) => {
  const { dir, run, load } = await fixture(t);
  await assert.rejects(run("mobile-weixin", [], { interactive: false }), /交互式/);
  const answers = ["1", "", "", "", "开启"];
  await assert.rejects(
    run("mobile-weixin", [], {
      ask: async () => {
        if (answers.length === 1) await saveConfig(dir, { feishu });
        return answers.shift();
      },
    }),
    /其他操作/,
  );
  assert.deepEqual(await load(), { feishu });
  await chmod(join(dir, "task-channels.json"), 0o644);
  await assert.rejects(run("status"), /unsafe/);
});
