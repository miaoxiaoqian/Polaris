// Local TaroBird distribution. Delegate identity, enrollment, pairing and authorization to upstream CLI.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline/promises";
import { once } from "node:events";
import { mkdtemp, rm, access } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
process.umask(0o077);
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const smoke = process.argv[2] === "--smoke";
if (!smoke && (!process.stdin.isTTY || !process.stdout.isTTY)) throw Error("请在本机终端中打开。");
const dir = smoke
  ? await mkdtemp(join(tmpdir(), "tasks-launch-"))
  : join(homedir(), "Library/Application Support/TaroBird-Tasks/host");
const node = process.execPath,
  cli = "bin/tarobot.mjs";
const call = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(node, [cli, ...args, "--state-dir", dir, "--json"], { timeout: 30000 }))
      .stdout,
  );
async function ask(question) {
  const r = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  try {
    return (await r.question(question)).trim();
  } finally {
    r.close();
  }
}
async function menu() {
  console.log("TaroBird · 任务版\n仅使用独立的本机数据目录，不更改已安装的应用或原主机。");
  for (;;) {
    const mode = await ask(
      "\n回车 启动  ·  1 飞书消息  ·  2 飞书清单  ·  3 微信  ·  4 查看配置  ·  q 退出\n> ",
    );
    if (mode === "q") return false;
    if (!mode) return true;
    const channel = ["", "feishu", "tasklist", "weixin", "status"][Number(mode)];
    if (channel)
      await once(spawn(node, ["task-plugin/setup.mjs", channel, dir], { stdio: "inherit" }), "exit");
  }
}
let host;
async function main() {
  if (!smoke && !(await menu())) return;
  const exists = await access(join(dir, "hub.sqlite")).then(
    () => true,
    () => false,
  );
  if (!exists) await call("init", "--name", "TaroBird 任务版");
  if ((await call("status")).service?.running) throw Error("already");
  host = spawn(node, [cli, "run", "--state-dir", dir], { stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(host, "exit");
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("timeout")), 30000);
    const end = (ok) => {
      clearTimeout(timeout);
      ok ? resolve() : reject(Error("startup"));
    };
    let output = "";
    host.stdout.on("data", (b) => {
      output = (output + b).slice(-500);
      if (output.includes("Hub listening at")) end(true);
    });
    host.once("exit", () => end(false));
  });
  const { service } = await call("status");
  if (!service.running || service.pid !== host.pid || new URL(service.url).hostname !== "127.0.0.1")
    throw Error("isolation");
  await call("enroll");
  if (smoke) {
    const p = await call("pair", "--browser");
    const page = await fetch(service.url);
    const board = await fetch(service.url + "/api/task-panel");
    if (!page.ok || board.status !== 401 || !p.loopback || !p.link || !p.inviteId) throw Error("smoke");
    console.log(
      "OK: isolated TaroBird Host, CLI enrollment, browser invitation, HTTP 200 + protected board 401",
    );
    return;
  }
  console.log("任务主机已启动：" + service.url + "\n请保持本窗口打开，按 Ctrl+C 结束。");
  if (!exists || (await ask("是否要配对新浏览器？[y/N] ")) === "y") {
    const { link, loopback } = await call("pair", "--browser");
    if (!loopback || new URL(link).origin !== service.url) throw Error("origin");
    console.log("在这台 Mac 的浏览器打开下方一次性链接，选择「配对此设备」。请勿转发链接。\n" + link);
    const code = await ask("仅确认你本人浏览器上显示的 8 位配对码（回车跳过）：");
    if (/^\d{8}$/.test(code)) {
      try {
        await call("devices", "approve", code);
        console.log("已提交设备批准。请在浏览器点左侧「任务」展开右侧插件。");
      } catch {
        console.log("未批准。请核对配对码并重启后重新配对。");
      }
    }
  } else await promisify(execFile)("/usr/bin/open", [service.url]);
  await closed;
}
try {
  await main();
} catch (e) {
  console.error(
    e.message === "already"
      ? "任务版已经运行，请使用已有窗口。"
      : "未能启动或配对。请核对构建、目录权限与本机网络。",
  );
  process.exitCode = 1;
} finally {
  if (host && host.exitCode === null && host.signalCode === null) {
    const ended = once(host, "exit");
    host.kill("SIGTERM");
    await Promise.race([ended, wait(8000, undefined, { ref: false })]);
  }
  if (smoke && (!host || host.exitCode !== null || host.signalCode))
    await rm(dir, { recursive: true, force: true });
}
