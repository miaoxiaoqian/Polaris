import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Check, ChevronRight, Clock3, Info, MessageSquare, Pause, Pencil, Play, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import type { Conversation } from "../../src/client-protocol/index.js";
import { scheduleResultSchema, scheduleSettingsSchema, type ScheduledTask, type ScheduleMutation } from "../../src/client-protocol/schedules.js";
import { briefSettingsSchema, hostSchedulesSchema, type BriefChange, type BriefSetting } from "../../src/client-protocol/schedule-briefs.js";
import type { Bot, HubConnection } from "./connection.js";
import { CreationDialog } from "./CreationDialog.js";
import { Avatar } from "./Avatar.js";
import { useBotLabels } from "./BotReferences.js";
import { ScheduleActivity, ScheduleDetails, scheduleDates } from "./ScheduleActivity.js";
import { BriefControls, BriefSummary } from "./ScheduleBriefs.js";
import { useScheduleRefresh } from "./use-schedule-refresh.js";
import { ScheduleForm } from "./ScheduleForm.js";
import { continueDraft, editDraft, fresh, groupNotice, previewSchedule, scheduleDestinations, settings, type Draft } from "./schedule-draft.js";
import { scheduleCadence } from "./schedule-cadence.js";
import { HubHttpError, transientUploadError } from "./http-error.js";
import { hostRequestLocale, t, useLocale } from "./i18n.js";
import "./scheduled-tasks.css";

// Only "save" keeps its request ID for "重试保存". Each enable/pause/delete click
// is a new request, so an unconfirmed one is checked against the list instead.
function errorText(error: unknown, operation: "load" | "save" | "mutate") {
  const code = error instanceof HubHttpError ? error.code : "";
  if (operation === "load" && error instanceof HubHttpError) {
    if (error.status === 401) return t("设备授权或登录状态已失效，请重新连接主机。");
    if (error.status === 403) return t("没有权限查看这个 Bot 的定时任务。");
    if (error.status === 429) return t("请求过于频繁，请稍后重试。");
  }
  if (code === "bot_offline" || code === "scheduler_unavailable") return t("Bot 的调度器尚未连接，请启动 Bot 后重试。");
  if (code === "invalid_schedule") return t("执行时间或时区无效，请检查；单次任务必须安排在未来。");
  if (code === "schedule_conflict") return t("任务已在其他设备或运行过程中更新，请刷新后重新编辑。");
  if (code === "conversation_archived") return t("结果对话已归档，请先恢复对话。");
  if (operation === "save" && code === "conversation_forbidden") return t("没有权限发送到这个对话，请核对接收位置。");
  if (operation === "save" && code === "bot_forbidden") return t("所选 Bot 已不可用，请重新选择");
  if (code === "schedule_not_found") return t("任务已被移除，请刷新列表。");
  if (operation === "mutate") {
    // A rejection, or a request never sent while offline, did not apply. Only a
    // lost or failed response leaves the result unknown.
    const uncertain = !(error instanceof HubHttpError) || error.status === 408 || error.status >= 500 || code === "operation_uncertain";
    return uncertain ? t("未能确认操作结果，请核对最新状态后再试。") : t("操作未完成，请重试。");
  }
  if (code === "operation_uncertain") return t("执行结果尚未确认，请刷新任务列表核对，避免重复创建。");
  if (operation === "save" && error instanceof HubHttpError && error.status >= 400 && error.status < 500 && error.status !== 408) return t("操作未完成，请重试。");
  return operation === "save" ? t("暂时无法连接主机，请重试。重试会沿用同一次请求。") : t("暂时无法读取定时任务，请检查连接后刷新。");
}
export function ScheduledTasks({ connection, bots, conversations, initialBot, initialConversation, startCreating = false, close, openConversation, openTask, newBot }: {
  connection: HubConnection; bots: Bot[]; conversations: Conversation[]; initialBot?: string; initialConversation?: string; startCreating?: boolean;
  close: () => void; openConversation: (id: string) => void; openTask?: (id: string) => void; newBot: () => void;
}) {
  const locale = useLocale();
  const botLabels = useBotLabels(), botName = (b: Bot) => botLabels.get(b.id) ?? b.name;
  const [botId, setBotId] = useState(initialBot ?? bots[0]?.id ?? "");
  const [draft, setDraft] = useState<Draft | undefined>(() => startCreating ? fresh(initialConversation) : undefined);
  const cleanDraft = useRef(draft);
  const resumeEditor = useRef<{ scroll: number; focus: HTMLElement | null }>(undefined);
  const [editing, setEditing] = useState<ScheduledTask>();
  const [jobs, setJobs] = useState<(ScheduledTask & { canShare: boolean })[]>([]), [busy, setBusy] = useState(false);
  const [briefs, setBriefs] = useState<BriefSetting[]>([]);
  const [loading, setLoading] = useState<false | "visible" | "background">(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const sequence = useRef(0), alive = useRef(true);
  const submission = useRef<{ id: string; botId: string; conversationId?: string; mutation?: ScheduleMutation }>(undefined);
  const [retry, setRetry] = useState(false);
  const [readError, setReadError] = useState<{ message: string; retryable: boolean }>();
  const [reviewing, setReviewing] = useState(false);
  const [stale, setStale] = useState(false), [rejectedId, setRejectedId] = useState("");
  // Bind the second click to the item the owner actually reviewed. A reload
  // replaces the item, even when the job ID is unchanged.
  const [confirmation, setConfirmation] = useState<{ job: ScheduledTask; action: "enable" | "remove" }>();
  const [discard, setDiscard] = useState<"close" | "list">();
  const [choosingBot, setChoosingBot] = useState(false), [botQuery, setBotQuery] = useState(""), [botLimit, setBotLimit] = useState(50);
  const botTrigger = useRef<HTMLButtonElement>(null), restoreBotFocus = useRef(false), taskScroll = useRef(0);
  const botDescription = useId(), botRestriction = useId();
  const botRestrictionText = editing ? t("编辑时不能更换执行 Bot") : retry ? t("保存尚未确认，暂不能更换 Bot") : "";
  const bot = bots.find(b => b.id === botId);
  const matchingBots = bots.filter(b => botName(b).toLocaleLowerCase().includes(botQuery.trim().toLocaleLowerCase()));
  const selectedBot = matchingBots.find(b => b.id === botId);
  const visibleBots = (selectedBot ? [selectedBot, ...matchingBots.filter(b => b.id !== botId)] : matchingBots).slice(0, botLimit);
  const owner = connection.state.user?.role === "owner" && !connection.isReadOnly && !connection.isClosed;
  const online = owner && connection.state.status === "online" && !!bot?.online;
  const destinations = useMemo(() => scheduleDestinations(conversations, botId), [conversations, botId, locale]);
  const privateChats = useMemo(() => new Set(conversations.filter(c => c.type === "direct" && !c.parentId &&
    !c.hidden && !c.ticket && !c.archived && c.botIds.length === 1 && c.botIds[0] === botId).map(c => c.id)), [conversations, botId]);
  const unavailable = !!draft?.conversationId && (rejectedId === draft.conversationId || !destinations.get(draft.conversationId)?.available);
  const change = (patch: Partial<Draft>) => {
    if (busy || retry) return;
    if (patch.conversationId !== undefined) setRejectedId("");
    if (!stale) setError("");
    setDraft(old => old ? { ...old, ...patch } : old);
  };
  const clearDraft = () => {
    submission.current = undefined;
    setDraft(undefined); setEditing(undefined); setRetry(false); setStale(false);
    setReviewing(false); setRejectedId(""); setError(""); setDiscard(undefined);
  };
  const hasChanges = () => !!draft && JSON.stringify(draft) !== JSON.stringify(cleanDraft.current);
  const requestClose = () => {
    if (!retry && !stale && !hasChanges()) { close(); return; }
    const dialog = botTrigger.current?.closest("dialog");
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resumeEditor.current = { scroll: dialog?.scrollTop ?? 0, focus };
    setDiscard("close");
  };
  const formVisible = !!draft && !reviewing;
  const latest = reviewing && stale && editing && !loading && !readError ? jobs.find(job => job.id === editing.id
    && job.conversationId === editing.conversationId && job.deliveryMode === editing.deliveryMode && job.updatedAt !== editing.updatedAt) : undefined;
  useLayoutEffect(() => {
    const dialog = botTrigger.current?.closest("dialog");
    if (!discard && resumeEditor.current) {
      const { scroll, focus } = resumeEditor.current;
      resumeEditor.current = undefined;
      if (focus && dialog?.contains(focus)) focus.focus({ preventScroll: true });
      if (dialog) dialog.scrollTop = scroll;
      return;
    }
    if (dialog) dialog.scrollTop = 0;
    if (discard) dialog?.querySelector<HTMLButtonElement>(".schedule-discard button")?.focus();
  }, [formVisible, discard]);
  const finishChoosingBot = () => { restoreBotFocus.current = true; setChoosingBot(false); };
  useLayoutEffect(() => {
    if (choosingBot) {
      const dialog = botTrigger.current?.closest("dialog");
      dialog?.querySelector<HTMLElement>(":scope > header h2")?.focus({ preventScroll: true });
      if (dialog) dialog.scrollTop = 0;
    } else if (restoreBotFocus.current) {
      restoreBotFocus.current = false;
      botTrigger.current?.focus({ preventScroll: true });
      const dialog = botTrigger.current?.closest("dialog");
      if (dialog) dialog.scrollTop = taskScroll.current;
    }
  }, [choosingBot]);
  const chooseBot = (id: string) => {
    if (busy || retry || editing || reviewing || !owner || !bots.some(b => b.id === id)) return;
    if (id !== botId) {
      // Invalidate the previous Bot's pending read before the next effect runs.
      sequence.current++; setJobs([]); setLoading("visible"); setBotId(id);
      setError(""); setNotice(""); setReadError(undefined); setConfirmation(undefined);
      if (draft) change({ conversationId: "" });
    }
    finishChoosingBot();
  };
  const load = async (quiet = false) => {
    const request = ++sequence.current; setLoading(quiet ? "background" : "visible"); setConfirmation(undefined);
    try {
      const result = hostSchedulesSchema.parse(await connection.http(`/api/bots/${botId}/schedules`));
      if (alive.current && request === sequence.current) {
        setJobs(result.jobs.map(job => ({ ...job, canShare: !!result.briefRevisions?.[job.id] })));
        setBriefs(result.briefs ?? []); setReadError(undefined);
      }
    } catch (e) {
      if (!alive.current || request !== sequence.current) return;
      // Keep last-known records during transport failures, but drop the
      // visible list when the host explicitly rejects access.
      const http = e instanceof HubHttpError ? e : undefined;
      const denied = http?.status === 401 || http?.status === 403;
      if (denied) { setJobs([]); setBriefs([]); setConfirmation(undefined); }
      const retryable = quiet && !denied && http?.status !== 429 && http?.code !== "bot_offline" &&
        http?.code !== "scheduler_unavailable" && transientUploadError(e);
      setReadError({ message: retryable ? t("暂时无法更新，仍显示上次的记录。") : errorText(e, "load"), retryable });
    } finally { if (alive.current && request === sequence.current) setLoading(false); }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; }; }, []);
  // A different Bot, host or role starts a fresh list. A connection blip keeps
  // the last result (a failed read shows its error beside it) and rereads once
  // the host is back online, instead of blanking the list on every transition.
  useEffect(() => { setJobs([]); setBriefs([]); if (botId && owner) void load(); return () => { sequence.current++; }; }, [botId, connection, owner]);
  const hostOnline = connection.state.status === "online", wasOffline = useRef(!hostOnline);
  const saveBrief = async (change: BriefChange) => {
    if (!owner || !hostOnline || busy || loading || reviewing || (change.mode !== "off" && !online)) throw Error();
    const current = ++sequence.current;
    setBusy(true); setConfirmation(undefined);
    try {
      const saved = briefSettingsSchema.parse(await connection.http("/api/schedule-briefs", {
        method: "POST", body: JSON.stringify(change),
      }));
      const row = saved.find(s => s.channel === change.channel);
      if (!row || row.mode !== change.mode || row.version === change.version ||
        change.mode !== "off" && (row.mode === "off" || row.botId !== change.botId || row.jobId !== change.jobId))
        throw Error();
      if (alive.current && sequence.current === current) setBriefs(saved);
    } finally {
      if (alive.current) {
        setBusy(false);
        if (sequence.current === current) void load(true);
      }
    }
  };
  const push = briefs.find(s => s.mode === "push" && s.botId === botId);
  const pendingBrief = push?.mode === "push" && (push.state === "waiting" || push.state === "checking")
    ? push.version + push.state : undefined;
  useScheduleRefresh(jobs, online && !draft && !choosingBot && !busy && !loading && !confirmation && (!readError || readError.retryable),
    () => { void load(true); }, pendingBrief);
  useEffect(() => {
    if (hostOnline && wasOffline.current && botId && owner) void load();
    wasOffline.current = !hostOnline;
  }, [hostOnline]);
  const review = () => {
    // A list read cannot prove whether a lost write applied. Keep its original
    // ID, exact target and settings until an acknowledgement or explicit discard.
    if (draft && (retry || stale || editing || hasChanges())) setReviewing(true);
    else clearDraft();
    void load();
  };
  const request = async (mutation: ScheduleMutation, targetBotId = botId) => {
    // A 1.6.0 Host rejects any locale but "zh"/"en" with 400; see hostRequestLocale.
    const result = scheduleResultSchema.parse(await connection.http(`/api/bots/${targetBotId}/schedules`, {
      method: "POST", body: JSON.stringify({ mutation, locale: hostRequestLocale(locale, connection.state.requestLocalesAvailable) }),
    }));
    if (!result.ok) throw new HubHttpError(409, result.error);
  };
  const save = async () => {
    if (!draft || busy || !online || stale || reviewing || unavailable) return;
    const parsed = scheduleSettingsSchema.safeParse(settings(draft, editing));
    if (!parsed.success) { setError(t("请填写任务名称、内容和有效的计划时间。")); return; }
    // A previously accepted one-shot can now be in the past. Let the host
    // look up the same receipt instead of rejecting a valid retry locally.
    if (!submission.current?.mutation) {
      const preview = previewSchedule(parsed.data);
      if (preview.error) { setError(preview.error); return; }
    }
    setBusy(true); setError(""); setNotice("");
    const receipt = submission.current ??= { id: `schedule_${crypto.randomUUID()}`, botId };
    try {
      if (!receipt.conversationId) {
        receipt.conversationId = editing?.conversationId || draft.conversationId || (await connection.createConversation({ v: 1, type: "conversation.create", conversationType: "direct", botIds: [receipt.botId], title: draft.title.trim(), clientActionId: receipt.id })).id;
      }
      receipt.mutation ??= editing ? { action: "update", id: editing.id, expectedUpdatedAt: editing.updatedAt, requestId: receipt.id, conversationId: receipt.conversationId, settings: parsed.data }
        : { action: "create", requestId: receipt.id, conversationId: receipt.conversationId, settings: parsed.data };
      await request(receipt.mutation, receipt.botId);
      if (!alive.current) return;
      clearDraft(); setNotice(t("定时任务已保存。"));
      await load();
    } catch (e) {
      if (!alive.current) return;
      setError(errorText(e, "save"));
      const code = e instanceof HubHttpError ? e.code : "";
      const definitive = ["invalid_schedule", "schedule_conflict", "schedule_not_found"].includes(code);
      const refused = e instanceof HubHttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && code !== "operation_uncertain";
      // A new 403 after a lost POST may be a pre-receipt permission check;
      // it tells us nothing about the first attempt.
      if (definitive || (refused && (!retry || !receipt.mutation))) {
        setStale(code === "schedule_conflict" || code === "schedule_not_found");
        if (code === "conversation_forbidden" || code === "conversation_archived") setRejectedId(receipt.conversationId ?? "");
        // Keep a newly created result conversation when correcting validation.
        setDraft(old => old ? { ...old, conversationId: receipt.conversationId ?? old.conversationId } : old);
        submission.current = undefined; setRetry(false);
      } else {
        if (retry && refused) setError(t("执行结果尚未确认，请刷新任务列表核对，避免重复创建。"));
        setRetry(true);
      }
    } finally { if (alive.current) setBusy(false); }
  };
  const mutate = async (job: ScheduledTask, action: "enabled" | "remove") => {
    if (busy || !online || reviewing) return;
    const destination = destinations.get(job.conversationId);
    if (action === "remove" && (confirmation?.job !== job || confirmation.action !== "remove")) return;
    if (action === "enabled" && !job.enabled) {
      if (!destination?.available) return;
      if (destination.group && (confirmation?.job !== job || confirmation.action !== "enable")) {
        setConfirmation({ job, action: "enable" }); return;
      }
    }
    setConfirmation(undefined); setBusy(true); setError(""); setNotice("");
    try {
      await request({ action, id: job.id, conversationId: job.conversationId, expectedUpdatedAt: job.updatedAt, requestId: `schedule_${crypto.randomUUID()}`, ...(action === "enabled" ? { enabled: !job.enabled } : {}) } as ScheduleMutation);
      if (alive.current) await load();
    } catch (e) {
      if (!alive.current) return;
      // Never replay: a lost response may already have applied this change, and
      // its expectedUpdatedAt is now stale. Read the actual tasks, then explain.
      await load();
      if (alive.current) setError(errorText(e, "mutate"));
    } finally { if (alive.current) setBusy(false); }
  };
  const date = useMemo(() => scheduleDates(locale), [locale]);
  return <CreationDialog guardEscape={!!draft || choosingBot} title={choosingBot ? t("选择执行 Bot") : formVisible ? editing ? t("编辑定时任务") : t("新建定时任务") : t("定时任务")} close={choosingBot ? finishChoosingBot : discard ? () => setDiscard(undefined) : requestClose} back={choosingBot} busy={busy} closeLabel={choosingBot ? t("返回定时任务") : t("关闭定时任务")} movable className={`scheduled-tasks${choosingBot ? " choosing-bot" : ""}`}>
    {!owner ? <p role="alert">{t("需要管理员权限")}</p> : <>
      {choosingBot && <section className="schedule-bot-picker" aria-label={t("选择执行 Bot")}>
        <label className="schedule-bot-search"><Search size={18} aria-hidden="true"/><input type="search" enterKeyHint="search" autoComplete="off" aria-label={t("搜索 Bot")} placeholder={t("搜索 Bot")} value={botQuery} maxLength={200} onChange={e => { setBotQuery(e.target.value); setBotLimit(50); }}/></label>
        <ul className="schedule-bot-options">{visibleBots.map(b => <li key={b.id}>
          <button type="button" className="schedule-bot-option" aria-current={b.id === botId ? "true" : undefined} onClick={() => chooseBot(b.id)}>
            <span aria-hidden="true"><Avatar kind="bot" id={b.id} name={b.name} size={36}/></span>
            <span className="schedule-bot-copy"><strong>{botName(b)}</strong><small className={b.online ? "is-online" : ""}><i aria-hidden="true"/>{b.online ? t("在线") : t("离线")}</small></span>
            {b.id === botId && <span className="schedule-bot-check" role="img" aria-label={t("已选择")}><Check size={18} aria-hidden="true"/></span>}
          </button>
        </li>)}</ul>
        {!matchingBots.length && <p className="schedule-picker-empty" role="status">{t("没有匹配的 Bot")}</p>}
        {matchingBots.length > botLimit && <button className="schedule-bot-more" type="button" onClick={() => setBotLimit(limit => limit + 50)}>{t("显示更多 Bot")}</button>}
      </section>}
      <div className="schedule-task-page" hidden={choosingBot}>
      <button ref={botTrigger} type="button" className="schedule-bot-panel" aria-label={t("执行 Bot")} aria-describedby={`${botDescription}${botRestrictionText ? ` ${botRestriction}` : ""}`} title={botRestrictionText || undefined} disabled={busy || !!discard || retry || reviewing || !!editing || !bots.length} onClick={event => {
        taskScroll.current = event.currentTarget.closest("dialog")?.scrollTop ?? 0;
        setBotQuery(""); setBotLimit(50); setChoosingBot(true);
      }}>
        {bot && <span aria-hidden="true"><Avatar kind="bot" id={bot.id} name={bot.name} size={36}/></span>}
        <span className="schedule-bot-selected" id={botDescription}><span className="schedule-bot-copy"><small>{t("执行 Bot")}</small><strong>{bot ? botName(bot) : botId ? t("所选 Bot 已不可用，请重新选择") : t("选择 Bot")}</strong></span>
        {bot && <span className={`schedule-bot-presence ${bot.online ? "is-online" : ""}`}><i aria-hidden="true"/>{bot.online ? t("在线") : t("离线")}</span>}</span><ChevronRight size={17} aria-hidden="true"/>
      </button>
      {botRestrictionText && <p id={botRestriction} className="schedule-bot-restriction">{botRestrictionText}</p>}
      <p className="schedule-runtime-note"><Info size={15} aria-hidden="true"/>{t("主机和 Bot 在线时执行，结果会同步到你的设备。")}</p>
      {!bots.length && !retry && !discard && <button onClick={newBot}>{t("新建 Bot")}</button>}
      {!online && bot && !error && <p className="schedule-notice">{t("Bot 的调度器尚未连接，请启动 Bot 后重试。")}</p>}
      {discard && <div className="schedule-remove schedule-discard" role="alert">
        <p>{retry ? t("保存结果尚未确认。放弃草稿会失去重试凭据，已创建的任务仍会执行。") : t("还有未保存的修改。关闭后将丢失这份草稿。")}</p>
        <div className="schedule-actions">
          <button onClick={() => setDiscard(undefined)}>{retry || reviewing ? t("继续核对") : t("继续编辑")}</button>
          <button className="danger" onClick={() => { clearDraft(); if (discard === "close") close(); }}>{t("确认放弃草稿")}</button>
        </div>
      </div>}
      <div inert={!!discard}>
      {notice && <p role="status" className="schedule-feedback schedule-success"><Check size={16} aria-hidden="true"/>{notice}</p>}
      {draft && !reviewing ? <ScheduleForm draft={draft} editing={editing} change={change} destinations={destinations}
        save={() => { if (!discard) void save(); }} review={review} busy={busy} online={online}
        stale={stale} unavailable={unavailable} error={error} retry={retry}/> : <>
        {reviewing && <div className="schedule-review">
          <p>{retry ? t("请核对是否已保存。重试时会沿用原请求。") : latest
            ? t("请核对下方的最新版本。继续编辑会保留你改过的内容，其余字段沿用最新版本。") : t("草稿已保留在此窗口。")}</p>
          <div className="schedule-actions">
            <button onClick={() => { if (retry) setDiscard("list"); else clearDraft(); }} disabled={!!discard}>{t("放弃草稿")}</button>
            <button className="primary" onClick={() => {
              if (latest && draft && editing) {
                cleanDraft.current = editDraft(latest);
                setDraft(continueDraft(draft, editing, latest)); setEditing(latest); setError(""); setStale(false);
              }
              setReviewing(false);
            }} disabled={!!discard}>{latest ? t("核对后继续编辑") : t("返回草稿")}</button>
          </div>
        </div>}
        {error && !reviewing && <p role="alert" className="schedule-feedback error-text">{error}</p>}
        {readError && <p role="alert" className="schedule-feedback error-text">{readError.message}</p>}
        <div className="schedule-list-toolbar">
          <h3>{t("任务列表")}<span className="schedule-count">{jobs.length}</span></h3>
          <div className="schedule-toolbar-actions"><button className="icon-button" aria-label={t("刷新")} title={t("刷新")} disabled={busy || !!loading || !botId} onClick={() => { if (!reviewing) setError(""); void load(); }}><RefreshCw size={16}/></button>{!reviewing && <button className="primary" disabled={busy || !botId} onClick={() => { cleanDraft.current = fresh(); setDraft(cleanDraft.current); setError(""); setNotice(""); setConfirmation(undefined); }}><Plus size={16} aria-hidden="true"/>{t("新建定时任务")}</button>}</div>
        </div>
        {loading === "visible" && <p role="status" className="schedule-notice">{t("正在读取定时任务…")}</p>}
        {!loading && !jobs.length && !readError && (!error || reviewing) && <div className="schedule-empty">
          <span><CalendarClock size={28} aria-hidden="true"/></span><strong>{t("尚未创建定时任务。")}</strong>
          <p>{t("待办到期不会自动执行。在这里安排 Bot 定时发简报或跟进进度。")}</p>
        </div>}
        <div className="schedule-list">{jobs.map(job => {
          const target = destinations.get(job.conversationId);
          const reader = online && !readError && !reviewing && privateChats.has(job.conversationId) && /^[a-f0-9]{8}$/.test(job.id) ? connection : undefined;
          const started = job.recentRuns?.[0]?.outcome === "started";
          const pending = confirmation?.job === job ? confirmation.action : undefined;
          return <article key={`${botId}:${job.conversationId}:${job.id}`} className="schedule-item">
          <header className="schedule-item-heading">
            <div className="schedule-item-title"><span className="schedule-task-icon"><CalendarClock size={19} aria-hidden="true"/></span><h3>{job.title}</h3></div>
            <span className={`schedule-state ${(job.enabled || started) && !job.validationError ? "is-enabled" : "is-paused"}`}>
              {job.validationError ? <><Info size={12} aria-hidden="true"/>{t("需要修复")}</>
                : started ? <><Clock3 size={12} aria-hidden="true"/>{t("等待结果")}</>
                : job.enabled ? <><Check size={12} aria-hidden="true"/>{t("已启用")}</>
                : <><Pause size={12} aria-hidden="true"/>{t("已停用")}</>}
            </span>
          </header>
          {job.validationError && <p role="alert" className="error-text">{t("执行时间缺失，请编辑或删除此任务。")}</p>}
          <p className="schedule-cadence"><Clock3 size={14} aria-hidden="true"/>{scheduleCadence(job.timing)}<span>{job.timezone}</span></p>
          <ScheduleActivity job={job} date={date} reader={reader} botId={botId} openTask={openTask}/>
          {reviewing && <p className="schedule-prompt-preview">{job.prompt}</p>}
          <button className="schedule-conversation" disabled={reviewing || !target?.available} aria-label={t("结果对话：{0}", target?.label ?? t("原对话不可用"))} onClick={() => openConversation(job.conversationId)}><MessageSquare size={16} aria-hidden="true"/><span><small>{t("结果对话")}</small><strong>{target?.label ?? t("原对话不可用")}</strong></span><ChevronRight size={16} aria-hidden="true"/></button>
          {!target?.available && <p className="schedule-destination-note">{t("请先恢复对话或核对任务列表。")}</p>}
          {target?.available && job.lastError && !started && <p className="schedule-destination-note error-text">{t("上次未完成，可展开任务详情查看原因。")}</p>}
          {!reviewing && <BriefSummary job={job} botId={botId} settings={briefs}/>}
          <div className="schedule-item-footer">
          <ScheduleDetails job={job} date={date} reader={reader} botId={botId} openTask={openTask}>
            {!reviewing && <BriefControls key={job.updatedAt + briefs.map(s => s.version).join("-")}
              job={job} botId={botId} settings={briefs} save={saveBrief}
              eligible={!!reader && job.canShare && job.enabled && job.timing.kind === "cron" && job.deliveryMode === "agent"}
              busy={busy || !!loading || !owner || !hostOnline}/>}
          </ScheduleDetails>
          {!reviewing && <div className="schedule-actions schedule-item-actions">
            <button disabled={busy || !online} onClick={() => { cleanDraft.current = editDraft(job); setEditing(job); setDraft(cleanDraft.current); setError(""); setNotice(""); setConfirmation(undefined); }}>
              <Pencil size={14} aria-hidden="true"/>{t("编辑")}
            </button>
            <button disabled={busy || !online || started || (!job.enabled && (!!job.validationError || !!job.resumeRequiresNewTime || !target?.available))}
              aria-expanded={target?.group && !job.enabled ? pending === "enable" : undefined} onClick={() => {
              if (pending === "enable") setConfirmation(undefined); else void mutate(job, "enabled");
            }}>{job.enabled ? <Pause size={14} aria-hidden="true"/> : <Play size={14} aria-hidden="true"/>}{job.enabled ? t("暂停任务") : t("启用任务")}</button>
            <button className="schedule-delete" disabled={busy || !online} aria-label={t("删除")} title={t("删除")} onClick={() => setConfirmation({ job, action: "remove" })}>
              <Trash2 size={15} aria-hidden="true"/><span>{t("删除")}</span>
            </button>
          </div>}
          </div>
          {pending === "enable" && target?.group && !job.enabled && <div className="schedule-remove">
            <p>{groupNotice()}</p>
            <div className="schedule-actions">
              <button onClick={() => setConfirmation(undefined)}>{t("取消")}</button>
              <button className="primary" disabled={busy || !online || !target.available} onClick={() => void mutate(job, "enabled")}>{t("确认在群聊启用")}</button>
            </div>
          </div>}
          {pending === "remove" && <div className="schedule-remove"><p>{t("删除这个定时任务？已有对话和执行结果会保留。")}</p><div className="schedule-actions"><button disabled={busy} onClick={() => setConfirmation(undefined)}>{t("取消")}</button><button className="danger" disabled={busy || !online} onClick={() => void mutate(job, "remove")}>{t("确认删除任务")}</button></div></div>}
        </article>; })}</div>
      </>}
      </div>
    </div></>}
  </CreationDialog>;
}
