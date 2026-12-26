import { useState } from "react";
import { Smartphone } from "lucide-react";
import type { BriefChange, BriefSetting } from "../../src/client-protocol/schedule-briefs.js";
import type { ScheduledTask } from "../../src/client-protocol/schedules.js";
import { t } from "./i18n.js";

type Target = { botId: string; job: ScheduledTask; settings: BriefSetting[] };
const label = (channel: BriefSetting["channel"]) => channel === "feishu" ? t("飞书") : t("微信");
function selected(s: BriefSetting, target: Target) {
  return s.mode !== "off" && s.botId === target.botId && s.jobId === target.job.id;
}

function status(s: BriefSetting) {
  if (s.mode === "off") return t("未开启");
  if (s.state === "review") return t("计划已变更，请重新选择");
  if (s.state === "waiting") return t("请在飞书单聊发送「简报」确认");
  if (s.state === "checking") return t("正在确认发送状态…");
  if (s.mode === "query") return t("发「简报」可查询");
  if (s.state === "unconfirmed") return t("上次发送未确认，可发「简报」查询");
  if (s.state === "sent") return t("上次发送成功");
  return t("完成后发送");
}

function modeLabel(s: BriefSetting) {
  if (s.mode === "off") return t("未开启");
  if (s.state === "waiting") return t("待确认");
  if (s.state === "review") return t("已停用");
  return s.mode === "query" ? t("仅查询") : t("完成后发送");
}

export function BriefSummary(props: Target) {
  const active = props.settings.filter(s => selected(s, props));
  if (!active.length) return null;
  return <div className="schedule-brief-summary">
    <Smartphone aria-hidden="true" size={14}/>
    {active.map(s => <span key={s.channel} className={s.mode !== "off" && ["unconfirmed", "review"].includes(s.state) ? "error-text" : undefined}>
      {label(s.channel)} · {status(s)}
    </span>)}
  </div>;
}

export function BriefControls(props: Target & {
  eligible: boolean; busy: boolean; save: (change: BriefChange) => Promise<void>;
}) {
  const { job, botId, settings, eligible, busy, save } = props;
  const [pending, setPending] = useState<BriefChange>();
  const [failed, setFailed] = useState(false);
  const rows = settings.filter(s => eligible || selected(s, props));
  if (!eligible && !rows.length) return null;
  if (!rows.length) return <p className="schedule-brief-guide">{t("想在微信或飞书查简报？请先在任务页的「收件」中查看单聊回信设置。")}</p>;
  const choose = (s: BriefSetting, mode: BriefChange["mode"]) => {
    const { channel, version } = s;
    const target = { botId, jobId: job.id, conversationId: job.conversationId, expectedUpdatedAt: job.updatedAt, version };
    setFailed(false);
    if (mode === "off") setPending({ channel, version, mode });
    else if (mode === "query") setPending({ channel, ...target, mode });
    else if (channel === "feishu") setPending({ channel, ...target, mode });
  };
  return <section className="schedule-brief">
    <h4>{t("手机简报")}</h4>
    {rows.map(s => {
      const own = selected(s, props);
      const active = own && s.mode !== "off" && s.state !== "review" ? s.mode : undefined;
      const confirming = pending?.channel === s.channel && (pending.mode === "off" || eligible);
      return <div key={s.channel} className="schedule-brief-channel" role="group" aria-label={t("{0}简报", label(s.channel))}>
        <div className="schedule-brief-row">
          <div><strong>{label(s.channel)}</strong><small>{own || s.mode === "off" ? modeLabel(s) : t("已选其他计划")}</small></div>
          {!confirming && <div className="schedule-actions">
            {eligible && active !== "query" && <button type="button" disabled={busy} onClick={() => choose(s, "query")}>{t("仅查询")}</button>}
            {eligible && s.channel === "feishu" && active !== "push" && <button type="button" disabled={busy} onClick={() => choose(s, "push")}>{t("完成后发送")}</button>}
            {own && <button type="button" disabled={busy} onClick={() => choose(s, "off")}>{t("关闭简报")}</button>}
          </div>}
        </div>
        {confirming && <div className="schedule-brief-confirm">
          <p>{pending.mode === "off" ? t("关闭{0}简报？定时任务仍会照常执行。", label(s.channel))
            : pending.mode === "push" ? t("将「{0}」的定时回复发到你的飞书单聊？", job.title)
            : t("允许在{0}单聊发「简报」，查看「{1}」当天的回复？", label(s.channel), job.title)}</p>
          {pending.mode !== "off" && <>
            {s.mode !== "off" && !own && <p>{t("此渠道原先选择的计划会被替换。")}</p>}
            <p>{t("请确认绑定的是本人单聊。只分享之后的回复正文，修改或暂停计划后需重新开启。")}</p>
            {pending.mode === "push" && <p>{t("首次请在飞书发「简报」确认。")}</p>}
          </>}
          <div className="schedule-actions">
            <button type="button" disabled={busy} onClick={() => setPending(undefined)}>{t("取消")}</button>
            <button type="button" className="primary" disabled={busy} onClick={async () => {
              setPending(undefined);
              try { await save(pending); } catch { setFailed(true); }
            }}>{pending.mode === "off" ? t("确认关闭") : t("确认授权")}</button>
          </div>
        </div>}
      </div>;
    })}
    {failed && <p role="alert" className="error-text">{t("手机简报设置未确认，请刷新后核对。")}</p>}
  </section>;
}
