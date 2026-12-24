import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { resolve } from "node:path";
import { taskHostDirectory } from "./host-directory.mjs";
import { setTimeout as wait } from "node:timers/promises";
import qr from "qrcode-terminal";
import { weixinHeaders, configSchema, Feishu } from "../dist/src/hub/task-panel/channels.js";
import { saveConfig, loadConfig, origin } from "./config.mjs";
process.umask(0o077);
const [, , mode, which] = process.argv;
const dir = resolve(which || taskHostDirectory());
async function ask(label, hidden = false) {
  const sink = hidden
    ? new Writable({
        write(chunk, encoding, done) {
          done();
        },
      })
    : process.stdout;
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true, historySize: 0 });
  try {
    process.stdout.write(label);
    return (await rl.question("")).trim();
  } finally {
    rl.close();
    if (hidden) process.stdout.write("\n");
  }
}
async function wx() {
  let base = "https://ilinkai.weixin.qq.com";
  async function request(path, post = false) {
    const response = await fetch(origin(base) + "/ilink/bot/" + path, {
      redirect: "error",
      signal: AbortSignal.timeout(38000),
      headers: weixinHeaders(),
      ...(post ? { method: "POST", body: JSON.stringify({ local_token_list: [] }) } : {}),
    });
    if (!response.ok) throw Error("HTTP");
    return response.json();
  }
  const login = await request("get_bot_qrcode?bot_type=3", true);
  if (!login.qrcode || !login.qrcode_img_content) throw Error("QR");
  console.log("请用本人微信扫码并在手机确认。不要转发或截图。不读取微信聊天数据库。");
  qr.generate(login.qrcode_img_content, { small: true });
  const until = Date.now() + 240000;
  let code = "";
  while (Date.now() < until) {
    const query = new URLSearchParams({ qrcode: login.qrcode });
    if (code) query.set("verify_code", code);
    let reply;
    try {
      reply = await request("get_qrcode_status?" + query);
    } catch (e) {
      if (e.name === "TimeoutError") continue;
      throw e;
    }
    if (reply.status === "confirmed")
      return {
        base: origin(reply.baseurl || base),
        bot: reply.ilink_bot_id,
        user: reply.ilink_user_id,
        token: reply.bot_token,
      };
    if (reply.status === "scaned_but_redirect") base = origin("https://" + reply.redirect_host);
    else if (reply.status === "need_verifycode") {
      code = await ask("仅在本机输入手机显示的数字：", true);
      if (!/^\d{1,12}$/.test(code)) throw Error("code");
    } else if (!["wait", "scaned"].includes(reply.status)) throw Error("expired");
    await wait(1100);
  }
  throw Error("expired");
}
async function main() {
  if (
    !["feishu", "tasklist", "weixin", "status", "off-feishu", "off-tasklist", "off-weixin"].includes(mode)
  ) {
    console.log(
      "用法：node task-plugin/setup.mjs feishu|tasklist|weixin|status|off-feishu|off-tasklist|off-weixin [任务版主机目录]",
    );
    return;
  }
  const data = await loadConfig(dir);
  if (mode === "status") {
    console.log(
      "飞书：" +
        (data.feishu ? "已配置" : "未配置") +
        "；飞书清单：" +
        (data.tasklist ? "已配置" : "未配置") +
        "；微信：" +
        (data.weixin ? "已配置" : "未配置"),
    );
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("tty");
  console.log("只写入所选 Polaris 主机：" + dir);
  if (mode === "feishu") {
    const appId = await ask("飞书自建应用 App ID："),
      chatId = await ask("指定会话 chat_id（oc_…）：");
    const users = (await ask("允许派单的 open_id（ou_…，多人用逗号分隔）："))
      .split(/[,，\s]+/)
      .filter(Boolean);
    const secret = await ask("App Secret（不回显）：", true);
    data.feishu = { appId, secret, chatId, users, since: Math.floor(Date.now() / 1000) };
    configSchema.parse(data);
    // Verify read permissions with a bounded request. Never print messages or tokens.
    await new Feishu({ ...data.feishu, since: data.feishu.since - 10 }).poll(
      undefined,
      AbortSignal.timeout(32000),
    );
  } else if (mode === "tasklist") {
    const appId = await ask("飞书自建应用 App ID："),
      listId = await ask("指定清单的 tasklist_guid（导入未完成事项的标题和可用的期限、说明）：");
    const secret = await ask("App Secret（不回显）：", true);
    data.tasklist = { appId, listId, secret };
    configSchema.parse(data);
    await new Feishu(data.tasklist).poll(undefined, AbortSignal.timeout(32000));
  } else if (mode === "weixin") data.weixin = await wx();
  else delete data[mode.slice(4)];
  if ((mode === "feishu" || mode === "weixin") && !data.capture) {
    const modeChoice = await ask(
      "自动识别授权消息中的明确委托？仅收件，须手动派发。回车开启，输入 n 仅识别任务标记：",
    );
    data.capture = /^n(o)?$/i.test(modeChoice) ? "marked" : "requests";
  }
  await saveConfig(dir, data);
  console.log("已保存。运行中的 Polaris 主机会自动读取配置，请在任务页的「收件」中检查连接。");
}
main().catch((e) => {
  console.error(
    e.name === "ZodError"
      ? "配置字段不完整，请检查 App ID、会话和发件人，或重新扫码。"
      : "配置失败。请检查终端、文件权限、账号授权和网络；未输出凭据。",
  );
  process.exitCode = 1;
});
