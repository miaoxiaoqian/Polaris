import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { scheduleAnswerSchema, type ScheduleAnswer, type ScheduleRun, type ScheduledTask } from "../../src/client-protocol/schedules.js";
import { ScheduleTodoAction } from "./ScheduleTodoAction.js";
import { writeClipboardText } from "./clipboard-write.js";
import type { HubConnection } from "./connection.js";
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

type Props = { job: ScheduledTask; date: ReturnType<typeof scheduleDates>; reader?: HubConnection; botId: string; openTask?: (id: string) => void };

function RunLabel({ outcome }: { outcome: ScheduleRun["outcome"] }) {
  const warning = ["failed", "missed", "budget_exhausted", "unconfirmed"].includes(outcome);
  return <span className={warning ? "error-text" : undefined}>{runLabel(outcome)}</span>;
}

function AnswerText({ reader, botId, job, run, openTask }: Props & { reader: HubConnection; run: ScheduleRun }) {
  const [result, setResult] = useState<ScheduleAnswer | null>();
  const [copy, setCopy] = useState<"copied" | "failed">();
  const [recheck, setRecheck] = useState<{ draft: string; version: number }>();
  const { id, conversationId } = job;
  const { resultMessageId, ranAt } = run;
  useEffect(() => {
    if (!resultMessageId) return;
    const controller = new AbortController();
    // A paired device can delete the source while the result is open or
    // still loading. A tombstone must also win over a late HTTP response.
    const checkDeletion = () => {
      if (controller.signal.aborted) return;
      void reader.cache.isMessageDeleted(resultMessageId).then(deleted => {
        if (!deleted || controller.signal.aborted) return;
        controller.abort();
        setResult(null);
      }).catch(() => {});
    };
    const unsubscribe = reader.subscribeConversationHistory?.(conversationId, checkDeletion);
    const path = `/api/bots/${botId}/schedules/${id}/result?messageId=${resultMessageId}`;
    void reader.http(path, { signal: controller.signal }).then(raw => {
      if (controller.signal.aborted) return;
      const answer = scheduleAnswerSchema.parse(raw);
      setResult(answer.jobId === id && answer.conversationId === conversationId &&
        answer.messageId === resultMessageId && answer.ranAt === ranAt ? answer : null);
    }).catch(() => { if (!controller.signal.aborted) setResult(null); });
    return () => { controller.abort(); unsubscribe?.(); };
  }, [reader, botId, id, conversationId, ranAt, resultMessageId, recheck]);
  if (result === undefined) return <p role="status">{t("正在读取…")}</p>;
  if (result === null) return <p role="alert" className="error-text">{t("无法查看这次结果，请核对原对话或稍后重试。")}</p>;
  const { text } = result;
  return <div className="schedule-answer">
    <p className="schedule-answer-text" dir="auto">{text}</p>
    <button type="button" aria-label={copy === "copied" ? t("已复制") : t("复制结果")} onClick={async () => {
      try { await writeClipboardText(text); setCopy("copied"); } catch { setCopy("failed"); }
    }}><Copy size={14} aria-hidden="true"/><span aria-live="polite">{copy === "copied" ? t("已复制") : t("复制结果")}</span></button>
    <ScheduleTodoAction answer={result} title={job.title} botId={botId} reader={reader} openTask={openTask}
      initialDraft={recheck && recheck.version === result.todo?.version ? recheck.draft : undefined}
      recheck={(draft, version) => {
        setCopy(undefined);
        setResult(undefined);
        setRecheck({ draft, version });
      }}/>
    {copy === "failed" && <p role="alert">{t("复制失败，请选择文字后复制。")}</p>}
  </div>;
}

function ResultRow({ run, reader, ...props }: Props & { run: ScheduleRun; reader: HubConnection }) {
  const [open, setOpen] = useState(false);
  const when = props.date(run.ranAt, props.job.timezone);
  return <div className="schedule-result-row">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span><RunLabel outcome={run.outcome}/><time dateTime={run.ranAt}>{when}</time></span>
      <strong>{open ? t("收起结果") : t("查看结果")}<ChevronRight size={14} aria-hidden="true"/></strong>
    </button>
    {open && <AnswerText {...props} reader={reader} run={run}/>}
  </div>;
}

export function ScheduleActivity(props: Props) {
  const { job, date, reader } = props;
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
    {reader && latest?.outcome === "completed" && latest.resultMessageId
      ? <div className="schedule-last has-result"><ResultRow key={latest.ranAt + latest.resultMessageId} {...props} reader={reader} run={latest}/></div>
      : time && <div className="schedule-last">
      <span>{t("最近记录")}</span>
      <div>{latest && <RunLabel outcome={latest.outcome}/>}<time dateTime={time}>{date(time, job.timezone)}</time></div>
    </div>}
  </div>;
}

export function ScheduleDetails(props: Props & { children?: ReactNode }) {
  const { job, date, reader } = props;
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
      {props.children}
      {job.recentRuns?.length ? <>
        <h4 className="schedule-history-heading">{t("调度记录")} · {job.timezone}</h4>
        <ol className="schedule-history">{job.recentRuns.map((run, index) =>
          <li key={run.resultMessageId ? run.ranAt + run.resultMessageId : index}>{reader && run.outcome === "completed" && run.resultMessageId
            ? <ResultRow {...props} reader={reader} run={run}/>
            : <><time dateTime={run.ranAt}>{date(run.ranAt, job.timezone)}</time><RunLabel outcome={run.outcome}/></>}</li>)}
        </ol>
        <small>{t("完整对话和附件请在结果对话中查看。")}</small>
      </> : !job.lastRunAt && <p>{t("尚无执行记录")}</p>}
    </div>}
  </details>;
}
