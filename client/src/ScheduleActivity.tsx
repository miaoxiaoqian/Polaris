import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ScheduleRun, ScheduledTask } from "../../src/client-protocol/schedules.js";
import { localeIntlTag, t, type Locale } from "./i18n.js";

// Share formatters across tasks, and format history only on disclosure.
export function scheduleDates(locale: Locale) {
  const formats = new Map<string, Intl.DateTimeFormat>();
  return (value: string, timezone: string) => {
    try {
      let fmt = formats.get(timezone);
      if (!fmt) {
        fmt = new Intl.DateTimeFormat(localeIntlTag(locale), { timeZone: timezone, dateStyle: "medium", timeStyle: "short" });
        formats.set(timezone, fmt);
      }
      return fmt.format(new Date(value));
    } catch { return t("需要修复"); }
  };
}

function runLabel(outcome: ScheduleRun["outcome"]) {
  switch (outcome) {
    case "started": return t("已启动");
    case "submitted": return t("已发到群聊");
    case "completed": return t("调度完成");
    case "failed": return t("未完成");
    case "missed": return t("已错过");
    case "budget_exhausted": return t("预算不足，未执行");
    case "unconfirmed": return t("结果待确认");
    case "muted": return t("静默，未发送");
  }
}

type Props = { job: ScheduledTask; date: ReturnType<typeof scheduleDates> };

function RunLabel({ outcome }: { outcome: ScheduleRun["outcome"] }) {
  const warning = ["failed", "missed", "budget_exhausted", "unconfirmed"].includes(outcome);
  return <span className={warning ? "error-text" : undefined}>{runLabel(outcome)}</span>;
}

export function ScheduleActivity({ job, date }: Props) {
  const latest = job.recentRuns?.[0];
  const time = latest?.ranAt ?? job.lastRunAt;
  const started = latest?.outcome === "started";
  return <div className="schedule-times">
    {!started && <div className="schedule-next">
      <span>{t("下次计划")}</span>
      <strong>{job.validationError ? t("需要修复") : job.resumeRequiresNewTime ? t("请先编辑时间再启用")
        : !job.enabled ? t("已停用") : job.nextRunAt
          ? <time dateTime={job.nextRunAt}>{date(job.nextRunAt, job.timezone)}</time> : t("等待下次计划")}</strong>
    </div>}
    {time && <div className="schedule-last">
      <span>{t("最近记录")}</span>
      <div>{latest && <RunLabel outcome={latest.outcome}/>}<time dateTime={time}>{date(time, job.timezone)}</time></div>
    </div>}
  </div>;
}

export function ScheduleDetails({ job, date }: Props) {
  const [open, setOpen] = useState(false);
  return <details className="schedule-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-disclosure-icon><ChevronRight size={14} aria-hidden="true"/>{t("任务详情")}</summary>
    {open && <div className="schedule-detail-body">
      <h4>{t("任务内容")}</h4>
      <p className="schedule-prompt">{job.prompt}</p>
      {job.deliveryMode === "notify" && <p>{t("此任务直接发送提醒，不调用模型。")}</p>}
      <dl>
        <div><dt>{t("计划表达式：")}</dt><dd>{job.timing.kind === "cron" ? <code>{job.timing.expression}</code>
          : job.timing.at ? date(job.timing.at, job.timezone) : t("需要修复")}</dd></div>
      </dl>
      {job.lastError && <p className="error-text">{job.lastError}</p>}
      {job.recentRuns?.length ? <>
        <h4 className="schedule-history-heading">{t("调度记录")} · {job.timezone}</h4>
        <ol className="schedule-history">{job.recentRuns.map((run, index) =>
          <li key={index}><time dateTime={run.ranAt}>{date(run.ranAt, job.timezone)}</time><RunLabel outcome={run.outcome}/></li>)}
        </ol>
        <small>{t("这里只记录调度状态。请到结果对话查看回复。")}</small>
      </> : !job.lastRunAt && <p>{t("尚无执行记录")}</p>}
    </div>}
  </details>;
}
