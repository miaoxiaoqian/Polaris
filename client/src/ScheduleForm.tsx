import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import type { ScheduledTask } from "../../src/client-protocol/schedules.js";
import { localeIntlTag, t, useLocale } from "./i18n.js";
import { dailyPlanPrompt, groupNotice, previewSchedule, settings, type Draft, type Frequency, type scheduleDestinations } from "./schedule-draft.js";
import { weekdayLabels, weekOrder } from "./schedule-cadence.js";

// IANA names for the timezone suggestions; older WebViews simply get none.
const timeZones: readonly string[] = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];

type Props = {
  draft: Draft; editing?: ScheduledTask; destinations: ReturnType<typeof scheduleDestinations>;
  change: (patch: Partial<Draft>) => void; save: () => void; review: () => void;
  busy: boolean; retry: boolean; online: boolean; stale: boolean; error: string; unavailable: boolean;
};

export function ScheduleForm({ draft, editing, destinations, change, save, review, busy, retry, online, stale, error, unavailable }: Props) {
  const locale = useLocale();
  const timeZoneListId = useId(), promptId = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null), errorRef = useRef<HTMLParagraphElement>(null);
  const destination = destinations.get(draft.conversationId);
  // Consent belongs to the exact draft. Clearing a flag in a passive effect
  // leaves a frame in which a paste followed by submit can send new text.
  const [confirmedDraft, setConfirmedDraft] = useState<Draft>();
  const approved = !destination?.group || retry || confirmedDraft === draft;
  useLayoutEffect(() => {
    if (unavailable || !destination?.group) setConfirmedDraft(undefined);
  }, [destination?.group, unavailable]);
  useLayoutEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: "nearest" }); }, [error]);

  // A form can stay open past the displayed time. Recompute at that boundary.
  const [revision, setRevision] = useState(0);
  const weekdays = useMemo(weekdayLabels, [locale]);
  const preview = useMemo(() => draft.frequency === "weekly" && !draft.days.length
    ? { error: t("请至少选择一天。") } : previewSchedule(settings(draft, editing)), [
    draft.frequency, draft.days, draft.time, draft.at, draft.expression, draft.timezone, editing, locale, revision,
  ]);
  useEffect(() => {
    if (!preview.at || retry) return;
    const delay = Math.max(0, Date.parse(preview.at) - Date.now()) + 50;
    const handle = setTimeout(() => setRevision(n => n + 1), Math.min(delay, 2_147_483_647));
    return () => clearTimeout(handle);
  }, [preview, retry]);
  const example = dailyPlanPrompt(draft.timezone.trim());
  const hasExample = !editing && draft.prompt.startsWith(example);
  const blocked = busy || !online || stale || unavailable || (!retry && (!!preview.error || !approved));
  return <form onSubmit={event => { event.preventDefault(); if (!blocked) save(); }}>
    <fieldset disabled={busy || retry} className="schedule-form-section">
      <legend>{t("任务信息")}</legend>
      <label>{t("任务名称")}<input required maxLength={200} value={draft.title} placeholder={t("例如：每日工作简报")} onChange={e => change({ title: e.target.value })}/></label>
      <div className="schedule-prompt-label">
        <label htmlFor={promptId}>{t("任务内容")}</label>
        {!editing && !draft.prompt && ["daily", "weekly", "weekdays"].includes(draft.frequency) && <button type="button" disabled={!draft.timezone.trim()} onClick={() => {
          change({ title: draft.title || (draft.frequency === "daily" ? t("每日训练和采购") : t("训练和采购")), prompt: example + "\n\n" });
          promptRef.current?.focus();
        }}>{t("填入训练和采购示例")}</button>}
      </div>
      <textarea ref={promptRef} id={promptId} required rows={hasExample ? 6 : 3} maxLength={4000}
        value={draft.prompt} placeholder={t("告诉 Bot 每次需要完成什么，以及期望的结果。")} onChange={e => change({ prompt: e.target.value })}/>
      {hasExample && <small className="schedule-plan-hint">{t("可直接在末尾粘贴计划，也可以让 Bot 读取工作区的「每日计划.md」。")}</small>}
    </fieldset>
    <fieldset disabled={busy || retry} className="schedule-form-section">
      <legend>{t("执行计划")}</legend>
      <div className="schedule-fields"><label>{t("执行频率")}<select aria-label={t("执行频率")} value={draft.frequency} onChange={e => change({ frequency: e.target.value as Frequency })}><option value="daily">{t("每天")}</option><option value="weekdays">{t("工作日（周一至周五）")}</option><option value="weekly">{t("每周")}</option><option value="once">{t("只执行一次")}</option><option value="custom">{t("自定义 Cron")}</option></select></label>
      {draft.frequency !== "once" && draft.frequency !== "custom" && <label>{t("执行时间")}<input type="time" required value={draft.time} onChange={e => change({ time: e.target.value })}/></label>}</div>
      {draft.frequency === "weekly" && <div className="schedule-week" role="group" aria-label={t("星期")}>
        <span>{t("选择星期，可多选")}</span>
        <div>{weekOrder.map(day =>
          <button type="button" key={day} aria-label={weekdays[day]!.name} aria-pressed={draft.days.includes(day)}
            onClick={() => change({ days: weekOrder.filter(value => draft.days.includes(value) !== (value === day)) })}>
            {weekdays[day]!.short}
          </button>
        )}</div>
      </div>}
      {draft.frequency === "once" && <label>{t("执行日期与时间")}<input type="datetime-local" required value={draft.at} onChange={e => change({ at: e.target.value })}/></label>}
      {draft.frequency === "custom" && <label>{t("Cron 表达式")}<input aria-label={t("Cron 表达式")} required maxLength={120} value={draft.expression} placeholder="0 9 * * 1-5" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" onChange={e => change({ expression: e.target.value })}/><small>{t("五段格式：分钟、小时、日、月、星期。例如 0 9 * * 1-5 表示工作日 09:00。")}</small></label>}
      <label>{t("任务时区")}<input aria-label={t("任务时区")} required maxLength={100} value={draft.timezone}
        placeholder="Asia/Shanghai" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off"
        list={timeZoneListId} onChange={e => {
          const timezone = e.target.value;
          // Only update the unchanged sample prefix, preserving any pasted plan.
          change({ timezone, ...(hasExample ? { prompt: dailyPlanPrompt(timezone.trim()) + draft.prompt.slice(example.length) } : {}) });
        }}/>
        {timeZones.length > 0 && <datalist id={timeZoneListId}>{timeZones.map(zone => <option key={zone} value={zone}/>)}</datalist>}
      </label>
      {!retry && <p role="status" className={`schedule-preview${preview.error ? " error-text" : ""}`}>
        <Clock3 size={14} aria-hidden="true"/>
        {preview.at ? <>
          {editing && !editing.enabled ? t("启用后预计执行") : t("预计下次执行")}
          <time dateTime={preview.at}>{new Intl.DateTimeFormat(localeIntlTag(locale), {
            timeZone: draft.timezone.trim(), dateStyle: draft.frequency === "weekly" ? "full" : "medium", timeStyle: "short",
          }).format(new Date(preview.at))}</time>
        </> : preview.error}
      </p>}
    </fieldset>
    <fieldset disabled={busy || retry} className="schedule-form-section">
      <legend>{t("结果与上下文")}</legend>
      <label>{t("结果发送到")}
        <select aria-label={t("结果发送到")} value={draft.conversationId} disabled={!!editing} aria-invalid={unavailable}
          onChange={e => change({ conversationId: e.target.value })}>
          <option value="">{t("新建专用对话")}</option>
          {unavailable && <option disabled value={draft.conversationId}>{t("原对话不可用")}</option>}
          {Array.from(destinations, ([id, d]) => d.available && (!unavailable || id !== draft.conversationId)
            ? <option key={id} value={id}>{d.label}</option> : null)}
        </select>
      </label>
      {unavailable ? <p className="error-text schedule-destination-note" role="status">{editing || retry
        ? t("请先恢复对话或核对任务列表。") : t("请重新选择结果对话。")}</p>
        : destination?.group ? <div className="schedule-group-note">
          <p>{groupNotice()}</p>
          <label><input type="checkbox" required checked={approved} onChange={e => setConfirmedDraft(e.target.checked ? draft : undefined)}/>{t("确认发到这个群聊")}</label>
        </div>
        : <details><summary>{t("上下文设置")}</summary><label>{t("执行上下文")}<select aria-label={t("执行上下文")} value={draft.sessionMode} onChange={e => change({ sessionMode: e.target.value as Draft["sessionMode"] })}><option value="new_per_run">{t("每次独立上下文（推荐）")}</option><option value="reuse">{t("沿用结果对话的上下文")}</option></select><small>{t("两种方式都使用这个 Bot 的工作区、人设和记忆。")}</small></label></details>}
    </fieldset>
    {error && <p ref={errorRef} role="alert" className="schedule-feedback error-text">{error}</p>}
    <div className="schedule-actions schedule-form-actions">
      <button type="button" disabled={busy} onClick={review}>{t("查看任务列表")}</button>
      <button className="primary" disabled={blocked}>{busy ? t("正在保存…") : retry ? t("重试保存") : editing ? t("保存修改") : t("创建定时任务")}</button>
    </div>
  </form>;
}
