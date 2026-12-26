import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { taskHostDirectory } from "./host-directory.mjs";
import { setTimeout as wait } from "node:timers/promises";
import qr from "qrcode-terminal";
import { weixinHeaders, configSchema, Feishu } from "../dist/src/hub/task-panel/channels.js";
import { readChannelConfig } from "../dist/src/hub/task-panel/channel-config.js";
import { resolveDesktopHostDirectory } from "../dist/src/host-cli/paths.js";
import { feishuCheckText } from "../dist/src/client-protocol/feishu-check.js";
import { saveConfig, loadConfig, origin } from "./config.mjs";

async function prompt(label, hidden = false) {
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

// Only these local, static messages may be shown on failure. Never print
// response bodies, Zod diagnostics, tokens or request URLs.
class SetupError extends Error {}

async function wx({ ask, print, transport, showQr, pause }) {
  let base = "https://ilinkai.weixin.qq.com";
  async function request(path, post = false) {
    const response = await transport(origin(base) + "/ilink/bot/" + path, {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(38000),
      headers: weixinHeaders(post),
      ...(post ? { method: "POST", body: JSON.stringify({ local_token_list: [] }) } : {}),
    });
    if (!response.ok || response.redirected || !response.body) throw Error("HTTP");
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 65536) throw Error("QR");
      chunks.push(chunk);
    }
    const reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (reply.ret || reply.errcode) throw Error("QR");
    return reply;
  }
  const login = await request("get_bot_qrcode?bot_type=3", true);
  if (
    !login.qrcode ||
    typeof login.qrcode !== "string" ||
    !login.qrcode_img_content ||
    typeof login.qrcode_img_content !== "string"
  )
    throw Error("QR");
  print("请用本人微信扫码并在手机确认。不要转发或截图。不读取微信聊天数据库。");
  showQr(login.qrcode_img_content);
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
    if (reply.status === "scaned_but_redirect") {
      base = origin("https://" + reply.redirect_host);
      code = "";
    } else if (typeof reply.status === "string" && reply.status.includes("need_verifycode")) {
      code = await ask("仅在本机输入手机显示的数字（不回显） ", true);
      if (!/^\d{1,12}$/.test(code)) throw new SetupError("请输入手机显示的数字验证码。");
    } else if (reply.status === "scaned") code = "";
    else if (reply.status === "binded_redirect")
      throw new SetupError("机器人已绑定，未收到新凭据，已保留原配置。");
    else if (reply.status !== "wait") throw new SetupError("二维码或验证码已失效，请重新运行微信配置。");
    await pause(1100);
  }
  throw new SetupError("扫码超时，请重新运行微信配置。");
}

const modes = [
  "feishu",
  "tasklist",
  "weixin",
  "mobile-feishu",
  "mobile-weixin",
  "speech",
  "status",
  "check-feishu",
  "off-feishu",
  "off-tasklist",
  "off-weixin",
  "off-speech",
];
const names = { tasks: "只管待办", hub: "中枢", agent: "固定 Agent" };
function status(channel, speech) {
  if (!channel) return "未配置";
  const m = channel.mobile;
  if (!m) return "已配置，手机回信关闭";
  const voice = m.voice ? (speech ? "开启" : "已选，未配置语音服务") : "关闭";
  return (
    names[m.mode] +
    "，语音回复" +
    voice +
    "，进度回信" +
    (m.notify ? "开启" : "关闭") +
    "，通话链接" +
    (m.talkUrl ? "已配置" : "关闭")
  );
}

async function yes(ask, label) {
  const value = await ask(label + " [y/N] ");
  if (/^(?:y|yes|是)$/i.test(value)) return true;
  if (!value || /^(?:n|no|否)$/i.test(value)) return false;
  throw new SetupError("请输入 y 或 n。未修改配置。");
}

async function configureMobile(kind, data, { ask, print }) {
  const channel = data[kind];
  if (!channel) throw new SetupError("请先用 " + kind + " 绑定本人的收件账号。");
  print("手机回信仅用于本人和机器人的单聊。关闭回信仍可收件，重新绑定后默认关闭回信。");
  const choice = await ask("0 关闭  ·  1 只管待办  ·  2 中枢  ·  3 固定 Agent  ·  回车取消\n> ");
  if (!choice) return false;
  if (choice === "0") {
    delete channel.mobile;
    return true;
  }
  const mode = { 1: "tasks", 2: "hub", 3: "agent" }[choice];
  if (!/^[123]$/.test(choice)) throw new SetupError("请选择 0、1、2 或 3。未修改配置。");
  if (kind === "feishu") {
    if (channel.users.length !== 1)
      throw new SetupError("飞书回信仅允许一个用户。请用 feishu 重新绑定本人的机器人单聊和唯一 open_id。");
    print("飞书机器人需有单聊消息读取、会话核验和发送权限。可先用 check-feishu 只读检查。");
    if (!(await yes(ask, "确认会话和唯一 open_id 属于你本人与机器人的单聊吗？"))) return false;
  }
  print(
    "本次单聊可查看本机各来源的任务标题、分类、期限和状态，能改期、改分类和勾选个人待办。请只绑定本人账号。",
  );
  let agents = [];
  if (mode === "tasks") print("只管待办不会授权本机 Agent。");
  else {
    print(
      "授权后，来自该单聊的新请求可使用本机 Agent、模型和工具，可能读取或修改工作区文件。回复可能包含工作内容。",
    );
    agents = [
      ...new Set(
        (
          await ask(
            "允许使用的 Agent ID（逗号分隔，" + (mode === "agent" ? "首个为默认，" : "") + "最多 20 个） ",
          )
        )
          .split(/[,，]/)
          .map((v) => v.trim()),
      ),
    ];
    if (agents.length > 20 || agents.some((id) => !/^[a-zA-Z0-9_.-]{1,128}$/.test(id)))
      throw new SetupError("请填写 1 至 20 个有效的 Agent ID，仅支持字母、数字、点、下划线和连字符。");
    print(
      (mode === "agent" ? "默认 Agent 为 " + agents[0] + "，" : "中枢会从可用助手中选择，") +
        "授权名单为 " +
        agents.join("、") +
        "。",
    );
  }
  print(
    "语音回复会把待合成的文字交给你选择的语音服务。" +
      (kind === "weixin" ? "微信接收 MP3 附件。" : "飞书语音需要 Ogg Opus。"),
  );
  const voice = await yes(ask, "开启语音回复吗？");
  if (voice && !data.speech) print("当前仅回文字。请另用 speech 启用语音服务。");
  print(
    "进度回信只通知从该入口新建任务的进度变化和完成状态。不会附上私人备注、验收要求或结果正文。会话过期后不主动发送。",
  );
  const notify = await yes(ask, "开启进度回信吗？");
  print("可选。发送「通话」时，已配对主机的通话页链接会发回绑定私聊。留空不发送网址。");
  const root = await ask("主机 HTTPS 根地址（不要粘贴配对链接、令牌或路径，回车跳过） ");
  if (
    root &&
    (root.length > 2048 || !/^https:\/\/[^\s\\/%?#@\p{Cc}\p{Cs}]+\/?$/iu.test(root) || !URL.canParse(root))
  )
    throw new SetupError("请只填写主机 HTTPS 根地址，不含用户信息、路径、查询参数或锚点。");
  const talkUrl = root ? new URL(root).origin : undefined;
  const word = mode === "tasks" ? "开启" : "授权";
  if (
    (await ask(
      "输入「" +
        word +
        "」确认启用" +
        names[mode] +
        (agents.length ? "并允许使用以上本机 Agent" : "") +
        "，回车取消\n> ",
    )) !== word
  )
    return false;
  channel.mobile = { sinceMs: Date.now(), mode, agents, voice, notify, ...(talkUrl && { talkUrl }) };
  return true;
}

async function configureSpeech(data, { ask, print }) {
  print(
    "只有已选择语音回复的入口或已配对的通话需要合成语音时，Polaris 才会向该服务发送待合成的回复文字。内容可能涉及工作信息。",
  );
  print("配置会替换现有语音服务，适用于已开启的入口。请仅使用可信服务。此步骤不会发送测试内容。");
  const url = await ask("完整语音接口地址（通常以 /v1/audio/speech 结尾，不含凭据、参数或锚点） ");
  const model = await ask("语音模型 model ");
  const voice = await ask("音色 voice ");
  const token = await ask("访问令牌 token（不回显，无需令牌可留空） ", true);
  const speech = { url, model, voice, ...(token && { token }) };
  if (!configSchema.safeParse({ speech }).success)
    throw new SetupError(
      "请检查完整的 HTTPS 语音接口地址、模型、音色和令牌。仅本机回环地址可用 HTTP，请勿在地址中包含凭据、参数或锚点。",
    );
  if ((await ask("输入「启用」确认允许向该服务发送待合成的文字，回车取消\n> ")) !== "启用") return false;
  data.speech = speech;
  return true;
}

export async function runSetup(mode, dir, overrides = {}) {
  const io = {
    ask: prompt,
    print: console.log,
    transport: fetch,
    pause: wait,
    showQr: (value) => qr.generate(value, { small: true }),
    interactive: process.stdin.isTTY && process.stdout.isTTY,
    ...overrides,
  };
  const { ask, print, transport } = io;
  if (!modes.includes(mode)) {
    print("用法  node task-plugin/setup.mjs " + modes.join("|") + " [任务版主机目录]");
    print("只读查看桌面主机  node task-plugin/setup.mjs status|check-feishu --desktop");
    return;
  }
  if (mode === "check-feishu") {
    const { revision, config } = await readChannelConfig(dir);
    if (!config.feishu) throw new SetupError("所选主机未配置飞书消息。请核对主机和收件设置。");
    print("飞书消息  " + status(config.feishu, config.speech));
    print("仅检查读取和单聊类型，未发送消息，未测试发信权限。");
    // A switch away and back can leave identical settings in a new file.
    // Check its revision before each read and before reporting success.
    const verify = async () => {
      if (await readChannelConfig(dir, revision)) throw new SetupError("配置已更改，请重新检查。");
    };
    const inspect = async (url, init) => {
      await verify();
      init.signal.throwIfAborted();
      return transport(url, init);
    };
    const result = await new Feishu(config.feishu, inspect).check(AbortSignal.timeout(32000));
    await verify();
    if (result.stage !== "ready") throw new SetupError(feishuCheckText(result));
    print(feishuCheckText(result));
    return;
  }
  const data = await loadConfig(dir);
  if (mode === "status") {
    print("飞书消息  " + status(data.feishu, data.speech));
    print("飞书清单  " + (data.tasklist ? "已配置" : "未配置"));
    print("微信  " + status(data.weixin, data.speech));
    print("语音服务  " + (data.speech ? "已启用" : "未配置"));
    return;
  }
  if (!io.interactive) throw new SetupError("请在本机交互式终端中修改配置。");
  print("只写入所选 Polaris 主机 " + dir);
  const original = JSON.stringify(data);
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
    await new Feishu({ ...data.feishu, since: data.feishu.since - 10 }, transport).poll(
      undefined,
      AbortSignal.timeout(32000),
    );
  } else if (mode === "tasklist") {
    const appId = await ask("飞书自建应用 App ID："),
      listId = await ask("指定清单的 tasklist_guid（导入未完成事项的标题和可用的期限、说明）：");
    const secret = await ask("App Secret（不回显）：", true);
    data.tasklist = { appId, listId, secret };
    configSchema.parse(data);
    await new Feishu(data.tasklist, transport).poll(undefined, AbortSignal.timeout(32000));
  } else if (mode === "weixin") data.weixin = await wx(io);
  else if (mode.startsWith("mobile-")) {
    if (!(await configureMobile(mode.slice(7), data, io))) return print("已取消，保留原配置。");
  } else if (mode === "speech") {
    if (!(await configureSpeech(data, io))) return print("已取消，保留原配置。");
  } else delete data[mode.slice(4)];
  if ((mode === "feishu" || mode === "weixin") && !data.capture) {
    const modeChoice = await ask(
      "自动识别授权消息中的明确委托？此步骤仅设置收件，手机回信默认关闭。回车开启，输入 n 仅识别任务标记：",
    );
    data.capture = /^n(o)?$/i.test(modeChoice) ? "marked" : "requests";
  }
  // A long QR flow or prompt must not resurrect a binding another terminal revoked.
  if (JSON.stringify(await loadConfig(dir)) !== original)
    throw new SetupError("配置已被其他操作更新，请重新核对后再保存。");
  await saveConfig(dir, data);
  if (mode === "feishu" || mode === "weixin")
    print("该来源仅收件，手机回信已关闭。如需启用请单独运行 mobile-" + mode + "。");
  print("已保存。运行中的 Polaris 主机会自动读取配置。");
}

async function main([mode, which, ...rest]) {
  const inspect = mode === "status" || mode === "check-feishu";
  const desktop = which === "--desktop";
  if (rest.length || which?.startsWith("-") && !(desktop && inspect) || which !== undefined && !which.trim())
    throw new SetupError("请核对参数。--desktop 仅适用于 status 和 check-feishu 两项只读操作，不能同时指定目录。");
  let dir;
  if (desktop) {
    try {
      dir = await resolveDesktopHostDirectory();
    } catch {
      throw new SetupError("无法确定唯一的桌面主机目录，请核对后明确指定主机目录。");
    }
  } else dir = resolve(which || taskHostDirectory());
  if (inspect) {
    console.log(desktop ? "桌面主机" : which ? "指定主机" : "独立任务主机 · 查看桌面主机请加 --desktop");
  }
  await runSetup(mode, dir);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  main(process.argv.slice(2)).catch((e) => {
    console.error(
      e instanceof SetupError
        ? e.message
        : e.name === "ZodError"
          ? "配置字段不完整，请检查 App ID、会话和发件人，或重新扫码。"
          : "配置失败。请检查终端、文件权限、账号授权和网络。未输出凭据。",
    );
    process.exitCode = 1;
  });
}
