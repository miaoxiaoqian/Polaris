import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleAlert } from "lucide-react";
import { feishuCheckText, type FeishuCheck } from "../../src/client-protocol/feishu-check.js";
import type { HubConnection } from "./connection.js";
import type { TaskData } from "./TaskPanel.js";
import { t } from "./i18n.js";
import { sources } from "./task-edit.js";

function mobileMode(mode: NonNullable<TaskData["mobile"]>["modes"]["weixin"]) {
  if (!mode) return t("仅收件");
  return [
    { tasks: t("待办助手"), hub: t("中枢对话"), agent: t("指定 Agent") }[mode.mode],
    mode.voice && t("语音"),
    mode.notify && t("进度"),
  ].filter(Boolean).join(" · ");
}

function CheckFeishu({ connection, revision, replies }: {
  connection: HubConnection;
  revision: string;
  replies: boolean;
}) {
  const current = useRef<AbortController | null>(null);
  const [result, setResult] = useState<FeishuCheck | "checking" | "failed">();
  useEffect(() => () => {
    current.current?.abort();
    current.current = null;
  }, [connection, revision]);
  async function run() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setResult("checking");
    try {
      const answer = await connection.taskFeishuCheck(revision, controller.signal);
      if (!controller.signal.aborted) setResult(answer);
    } catch {
      if (!controller.signal.aborted) setResult("failed");
    } finally {
      if (current.current === controller) current.current = null;
    }
  }
  const busy = result === "checking";
  const ready = typeof result === "object" && result.stage === "ready";
  return (
    <div className="tt-probe">
      <button type="button" disabled={busy} onClick={() => void run()}>
        {busy ? t("检查中…") : result ? t("重新检查") : t("检查飞书")}
      </button>
      <span>{t("只读检查，不发送消息")}</span>
      <div role="status" aria-live="polite" aria-atomic="true" data-ok={ready}>
        {result && result !== "checking" && <>
          {ready ? <CheckCircle2 size={16} aria-hidden /> : <CircleAlert size={16} aria-hidden />}
          <div>
            {result === "failed" ? t("检查未完成，请稍后重试。") : t(feishuCheckText(result))}
            {!replies && typeof result === "object" && result.stage === "chat" && result.issue === "chat_scope" &&
              <>{" "}{t("仅收件无需此权限。")}</>}
            {!replies && ready && <>{" "}{t("回信未开启。")}</>}
          </div>
        </>}
      </div>
    </div>
  );
}

export default function TaskChannels({ data, connection, working, change, stamp }: {
  data: TaskData;
  connection?: HubConnection;
  working: boolean;
  change: (mode: string) => void;
  stamp: (at: number) => string;
}) {
  return (
    <div className="tt-setup">
      <h3>{t("消息收件")}</h3>
      <p>{t("收到的任务先进入待办。分类和个人备注不会随任务发给 Agent。")}</p>
      <div className="tt-channels" role="group" aria-label={t("收件状态")}>
        {(["feishu", "weixin", "tasklist"] as const).map((s) => (
          <div key={s} data-ok={data.channels[s] === "已连接"}>
            <strong>{t(sources[s])}</strong>
            <span>{s === "feishu" && data.channels[s] === "已连接" ? t("收件正常") : t(data.channels[s])}</span>
            {s !== "tasklist" && data.mobile && data.channels[s] !== "未配置" && data.channels[s] !== "配置或权限有误" && (
              <span className="tt-mode">{mobileMode(data.mobile.modes[s])}</span>
            )}
            {data.synced?.[s] && <time>{t("上次同步 {0}", stamp(data.synced[s]!))}</time>}
            {s !== "tasklist" && data.mobile?.issues[s] && <span role="status">{t(data.mobile.issues[s])}</span>}
            {s === "feishu" && data.feishuCheck && connection && (
              <CheckFeishu key={data.feishuCheck} connection={connection} revision={data.feishuCheck}
                replies={!!data.mobile?.modes.feishu} />
            )}
          </div>
        ))}
      </div>
      {data.capture && (
        <label className="tt-toggle">
          <input type="checkbox" checked={data.capture === "requests"} disabled={working}
            onChange={(e) => change(e.target.checked ? "requests" : "marked")} />
          {t("自动识别明确委托")}
        </label>
      )}
      <p>
        {data.capture === "requests"
          ? t("可识别“请帮我整理周报”等明确请求。")
          : t("只收带「任务：」「待办：」「TODO:」或「/task 」标记的消息。")}
        {" "}{t("飞书清单单独同步未完成事项。")}
      </p>
      {data.mobile && (
        <details>
          <summary>{t("在微信或飞书里对话")}</summary>
          <p>{t("仅收件时不会回信。请先绑定本人和机器人的单聊，再选择只管待办、中枢或指定 Agent。")}</p>
          <p>{t("下面的命令默认操作独立任务主机。桌面版或自定义主机请在命令末尾加上对应主机目录。")}</p>
          <code>node task-plugin/setup.mjs mobile-weixin</code>
          <code>node task-plugin/setup.mjs mobile-feishu</code>
          <p>{t("试试「我的待办」或「记一下明天下午三点前交周报」。直接找 Agent 对话需单独授权。")}</p>
          <p>{t("在定时任务中单独开启手机简报后，发「简报」查当天结果。飞书还可在计划完成时自动发送。")}</p>
          <p>{t("语音消息可转写后回复文字。连续对话请点任务页顶部的语音图标，或在已配置链接的私聊里发「通话」。")}</p>
          <p>{data.mobile.speech ? t("主机已配置语音回复。") : t("如需语音回复，请在主机配置语音服务。")}</p>
          <code>node task-plugin/setup.mjs speech</code>
          <p>{t("开启后，回复文字会发给所选语音服务。飞书可发语音，微信回传音频文件。")}</p>
        </details>
      )}
      <details>
        <summary>{t("如何接入")}</summary>
        <p>{t("在 Polaris 项目目录中运行命令。桌面版可先查看本机配置。")}</p>
        <code>node task-plugin/setup.mjs status --desktop</code>
        <p>{t("下面的命令默认操作独立任务主机。桌面版或自定义主机请在命令末尾加上对应主机目录。")}</p>
        <code>node task-plugin/setup.mjs feishu</code>
        <p>{t("只收指定会话和授权发送人的文字消息。")}</p>
        <code>node task-plugin/setup.mjs weixin</code>
        <p>{t("在终端扫码授权。只收授权账号发给机器人的私聊。")}</p>
        <code>node task-plugin/setup.mjs tasklist</code>
        <p>{t("选择要导入的飞书任务清单。勾选完成仅更新 Polaris。")}</p>
      </details>
    </div>
  );
}
