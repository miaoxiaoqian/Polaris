import { keywordSearch } from "./keyword-search.js";
import { resolveAgentEmblem } from "./agent-emblems.js";
import { useMemo, useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ListChecks,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Inbox,
  CheckCircle2,
  ArrowUpRight,
  Send,
  Clock3,
  AlertCircle,
  Copy,
  Check,
  RotateCcw,
} from "lucide-react";
import type { HubConnection } from "./connection.js";
import "./task-panel.css";

const status = { queued: "待处理", active: "执行中", done: "已完成", review: "待核对", failed: "未完成" };
const sources = { feishu: "飞书消息", tasklist: "飞书清单", weixin: "微信", manual: "手动" };
type Item = {
  id: string;
  text: string;
  source: keyof typeof sources;
  state: keyof typeof status;
  bot_name?: string;
  conversation_id?: string;
  received_at: number;
  started_at?: number;
  finished_at?: number;
  result?: string;
};
export type TaskData = {
  items: Item[];
  bots: { id: string; online: boolean; name: string }[];
  channels: { feishu: string; tasklist: string; weixin: string };
  receiptError: boolean;
};
type Host = { id: string; name: string; connection?: HubConnection };
type Props = {
  hosts: Host[];
  current: string;
  active: boolean;
  close: () => void;
  sidebarToggle?: React.ReactNode;
  open: (host: string, id: string) => void;
};
function stamp(at: number) {
  return new Date(at).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
// Update only the selected task, not the entire task list, every second.
function Elapsed({ item, live }: { item: Item; live: boolean }) {
  const [now, tick] = useState(Date.now);
  const running = item.state === "active" && !item.finished_at;
  useEffect(() => {
    if (!running || !live) return;
    tick(Date.now());
    const timer = setInterval(() => { if (!document.hidden) tick(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [running, live]);
  if (!item.started_at || (!running && !item.finished_at)) return null;
  const seconds = Math.max(0, Math.floor(((item.finished_at ?? now) - item.started_at) / 1000));
  const digit = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const time = `${hours ? `${hours}:` : ""}${digit(Math.floor(seconds / 60) % 60)}:${digit(seconds % 60)}`;
  return <span className="tt-elapsed">{running ? "已用" : "耗时"} {time}</span>;
}
function initialHost(hosts: Host[], current: string) {
  const auto = hosts.filter((h) => h.connection?.state.bots.some((b) => b.name === "自动调度"));
  return auto.length === 1 ? auto[0].id : current;
}
function TaskAgentBadge({ name }: { name: string }) {
  const emblem = resolveAgentEmblem(name, name);
  return (
    <span className="tt-agent-badge" aria-hidden="true">
      <span className="bot-portrait bot-glyph" data-emblem={emblem.id} data-emblem-accent={emblem.accent}>
        {emblem.render()}
      </span>
    </span>
  );
}
type Draft = { text: string; open: boolean; requestId: string };
const emptyDraft: Draft = { text: "", open: false, requestId: "" };
export function TaskPanel({ hosts, current, active, close, open, sidebarToggle }: Props) {
  const [id, choose] = useState(() => initialHost(hosts, current));
  const host = hosts.find((h) => h.id === id);
  // Keep drafts in this panel only, scoped to the paired host and device.
  const identity = host?.connection?.identity;
  const scope = JSON.stringify([id, identity?.hubPublicKey, identity?.deviceId]);
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const updateDraft = useCallback((change: (current: Draft) => Draft) => {
    setDrafts(previous => {
      const current = previous.get(scope) ?? emptyDraft;
      const next = change(current);
      if (current === next) return previous;
      const copy = new Map(previous);
      if (next.open || next.text.trim()) copy.set(scope, next);
      else copy.delete(scope);
      return copy;
    });
  }, [scope]);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (active) back.current?.focus({ preventScroll: true }); }, [active]);
  const hostPicker = (
    <>
    <div className="tt-heading">
      {sidebarToggle}
      <button ref={back} type="button" aria-label="返回聊天" title="返回聊天" onClick={close}>
        <ArrowLeft size={18} aria-hidden="true" />
      </button>
      <h1>任务</h1>
    </div>
    <div className="tt-host">
      <Monitor size={15} aria-hidden="true" />
      <select aria-label="任务主机" title={host?.name} value={id} onChange={(e) => choose(e.target.value)}>
        {!host && (
          <option value={id} disabled>
            选择主机
          </option>
        )}
        {hosts.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </div>
    </>
  );
  return (
    <div className="tb-task">
      {host?.connection ? (
        <Board
          key={scope}
          draft={drafts.get(scope) ?? emptyDraft}
          updateDraft={updateDraft}
          active={active}
          hostPicker={hostPicker}
          connection={host.connection}
          open={(cid) => open(id, cid)}
        />
      ) : (
        <>
          <div className="tt-bar">{hostPicker}</div>
          <div className="tt-empty">主机未连接，选择其他主机或稍后重试。</div>
        </>
      )}
    </div>
  );
}
function Board({
  draft,
  updateDraft,
  connection,
  open,
  active,
  hostPicker,
}: {
  connection: HubConnection;
  open: (id: string) => void;
  active: boolean;
  hostPicker: React.ReactNode;
  draft: Draft;
  updateDraft: (change: (current: Draft) => Draft) => void;
}) {
  const [data, setData] = useState<TaskData>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [searchText, setSearchText] = useState("");
  const query = (value: string) => {
    setSearchText(value);
    setSearch(value);
  };
  const [filter, change] = useState("all");
  const [source, from] = useState("all");
  const [selected, select] = useState("");
  const [botId, pick] = useState("");
  const { open: newTask, text, requestId } = draft;
  const create = (open: boolean) => updateDraft(current => ({ ...current, open }));
  const edit = (value: string) => {
    const next = { text: value, open: true, requestId: crypto.randomUUID() };
    updateDraft(() => next);
  };
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [copyState, setCopyState] = useState<{id:string; result:string; ok:boolean} | null>(null);
  const copySequence = useRef(0);
  const [promptCopyState, setPromptCopyState] = useState<{id:string; text:string; ok:boolean} | null>(null);
  const promptCopySequence = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const draftButton = useRef<HTMLButtonElement>(null);
  const returnToDraftButton = useRef(false);
  const closeDraft = () => {
    returnToDraftButton.current = true;
    create(false);
  };
  useEffect(() => {
    if (newTask || !returnToDraftButton.current) return;
    returnToDraftButton.current = false;
    if (active && document.hasFocus()) draftButton.current?.focus({ preventScroll: true });
  }, [active, newTask]);
  const navigateResults = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    let next: Element | null = null;
    if (target === searchInput.current && event.key === "ArrowDown") {
      next = event.currentTarget.querySelector(".tt-row");
    } else if (target instanceof HTMLButtonElement && target.classList.contains("tt-row")) {
      // Focus only: Enter and Space retain their native button behavior.
      switch (event.key) {
        case "ArrowUp": next = target.previousElementSibling ?? searchInput.current; break;
        case "ArrowDown": next = target.nextElementSibling ?? target; break;
        case "Home": next = target.parentElement?.firstElementChild ?? null; break;
        case "End": next = target.parentElement?.lastElementChild ?? null; break;
        case "Escape": next = searchInput.current; break;
      }
    }
    if (!(next instanceof HTMLElement)) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
  };
  useEffect(() => {
    if (!copyState?.ok) return;
    const timer = setTimeout(() => setCopyState(null), 1500);
    return () => clearTimeout(timer);
  }, [copyState]);
  useEffect(() => {
    if (!promptCopyState?.ok) return;
    const timer = setTimeout(() => setPromptCopyState(null), 1500);
    return () => clearTimeout(timer);
  }, [promptCopyState]);
  async function copyResult(id: string, result: string) {
    const seq = ++copySequence.current;
    let ok = false;
    try {
      await navigator.clipboard.writeText(result);
      ok = true;
    } catch { /* A denied clipboard still allows manual selection. */ }
    if (seq === copySequence.current) setCopyState({id, result, ok});
  }
  async function copyPrompt(id: string, promptText: string) {
    const seq = ++promptCopySequence.current;
    let ok = false;
    try {
      await navigator.clipboard.writeText(promptText);
      ok = true;
    } catch { /* A denied clipboard still allows manual selection. */ }
    if (seq === promptCopySequence.current) setPromptCopyState({id, text: promptText, ok});
  }
  const lock = useRef(false);
  const reading = useRef(0);
  // Skip periodic reads only. Manual retry and reconnect always get a fresh read.
  const retry = useRef({ paused: false, failures: 0, skip: 0 });
  const subscribe = useCallback((notify: () => void) => connection.subscribe(notify), [connection]);
  const online = useSyncExternalStore(subscribe, () => connection.state.status === "online");
  const [stale, setStale] = useState(true);
  const blocked = !online || stale || !!error;
  useEffect(() => { if (!online) setStale(true); }, [online]);
  const seq = useRef(0);
  const refresh = useCallback(
    async (input?: Record<string, string>, manual = false) => {
      if (lock.current || connection.state.status !== "online") return;
      if (!input && !manual && reading.current && reading.current === seq.current) return;
      if (input) {
        lock.current = true;
        setBusy(true);
      } else if (manual) {
        setReloading(true);
      }
      const request = ++seq.current;
      if (!input) reading.current = request;
      try {
        const next = await connection.taskPanel(input);
        if (request !== seq.current) return;
        retry.current = { paused: false, failures: 0, skip: 0 };
        setData(next);
        setSyncedAt(Date.now());
        setStale(false);
        setError("");
        if (input?.op === "create") {
          // A successful response only owns the draft that was sent.
          updateDraft(current => current.requestId === input.requestId ? emptyDraft : current);
          query("");
          change("all");
          from("all");
          select(next.items.find((i) => i.source === "manual" && i.text === input.text.trim())?.id ?? "");
        }
        if (input?.op === "dispatch") {
          change("all");
          select(input.id);
        }
        if (input?.op === "dismiss") select("");
      } catch (e) {
        if (request === seq.current) {
          setStale(true);
          const code = (e as { status?: number }).status;
          const paused = code === 401 || code === 403 || code === 404;
          const transient = !code || code === 408 || code === 429 || code >= 500;
          const failures = transient ? Math.min(4, retry.current.failures + 1) : 0;
          // 4.5, 9, 18, then at most 36 seconds between attempts.
          retry.current = { paused, failures, skip: Math.max(0, 2 ** (failures - 1) - 1) };
          setError(
            code === 401 ? "登录状态已失效，请重新连接主机。" : code === 404
              ? "此主机没有启用任务插件，请切换到任务版主机。"
              : code === 403
                ? "仅主机所有者可访问任务。"
                : code === 409
                  ? "状态已变化或智能体离线，请刷新后再试。"
                  : "无法连接任务主机，正在重试。",
          );
          if (paused) setData(undefined);
        }
      } finally {
        if (reading.current === request) reading.current = 0;
        if (input) {
          lock.current = false;
          setBusy(false);
        } else if (manual) {
          setReloading(false);
        }
      }
    },
    [connection, updateDraft],
  );
  useEffect(() => {
    if (!active || !online) return;
    void refresh();
    // The connection owns socket recovery. Resume only a read here; never
    // replay a create, dismiss or dispatch after an interrupted request.
    let wake: ReturnType<typeof setTimeout> | undefined;
    const onWake = () => {
      if (document.hidden || wake !== undefined) return;
      wake = setTimeout(() => {
        wake = undefined;
        if (!document.hidden && !retry.current.paused) void refresh();
      }, 180);
    };
    const timer = setInterval(() => {
      if (document.hidden || wake !== undefined || retry.current.paused) return;
      if (retry.current.skip > 0) {
        retry.current.skip--;
        return;
      }
      void refresh();
    }, 4500);
    window.addEventListener("online", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      if (!lock.current) seq.current++;
      clearTimeout(wake);
      clearInterval(timer);
      window.removeEventListener("online", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("pageshow", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [active, online, refresh]);
  const { items, counts, visible } = useMemo(() => {
    const items = data?.items ?? [];
    const counts: Record<string, number> = { all: 0 };
    const visible: Item[] = [];
    const matchesTask = keywordSearch(search);
    for (const task of items) {
      if (source !== "all" && source !== task.source) continue;
      if (!matchesTask(task.text, task.result, task.bot_name)) continue;
      counts.all++;
      counts[task.state] = (counts[task.state] ?? 0) + 1;
      if (filter === "all" || filter === task.state) visible.push(task);
    }
    return { items, counts, visible };
  }, [data?.items, source, search, filter]);
  const item = visible.find((i) => i.id === selected) ?? visible[0];
  const copied = item && copyState?.id === item.id && copyState.result === item.result ? copyState.ok : undefined;
  const promptCopied = item && promptCopyState?.id === item.id && promptCopyState.text === item.text ? promptCopyState.ok : undefined;
  useEffect(() => {
    copySequence.current++;
    setCopyState(null);
  }, [item?.id, item?.result, newTask]);
  useEffect(() => {
    promptCopySequence.current++;
    setPromptCopyState(null);
  }, [item?.id, item?.text, newTask]);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
      if ([...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')].some(node => node.getClientRects().length && !node.closest("[hidden],[inert]"))) return;
      const target = event.target as HTMLElement | null;
      const editable = !!target?.closest("input, textarea, select, [contenteditable]");
      const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
      const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (primary && !event.altKey && !event.shiftKey && event.code === "KeyK") {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
        return;
      }
      if (primary && !event.altKey && !event.shiftKey && event.code === "KeyN") {
        if (!newTask && data && !busy && (!blocked || text.trim())) {
          event.preventDefault();
          create(true);
        }
        return;
      }
      if (editable || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/" && !newTask) {
        event.preventDefault();
        searchInput.current?.focus();
        searchInput.current?.select();
      } else if ((event.key === "n" || event.key === "N") && !newTask && data && !busy && (!blocked || text.trim())) {
        event.preventDefault();
        create(true);
      } else if ((event.key === "r" || event.key === "R") && !busy && !reloading && online) {
        event.preventDefault();
        void refresh(undefined, true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, newTask, data, busy, blocked, text, reloading, online, refresh]);
  // New arrivals must not replace the task under a user's confirmation button.
  useEffect(() => {
    if (item?.id && item.id !== selected) select(item.id);
  }, [item?.id, selected]);
  const bots = data?.bots ?? [];
  const auto = bots.filter((b) => b.name === "自动调度");
  const agent = bots.find((b) => b.id === botId) ?? (!botId && auto.length === 1 ? auto[0] : undefined);
  return (
    <>
      <div className="tt-bar">
        {hostPicker}
        <button
          className="tt-refresh"
          title="刷新 (R)"
          aria-label="刷新任务"
          disabled={busy || reloading || !online}
          onClick={() => void refresh(undefined, true)}
        >
          <RefreshCw size={15} className={reloading ? "spin" : undefined} />
        </button>
        <button
          ref={draftButton}
          className="tt-main"
          aria-label={!newTask && text.trim() ? "继续草稿" : "新建任务"}
          title={!newTask && text.trim() ? "继续草稿" : "新建任务"}
          disabled={!data || busy || newTask || (blocked && !text.trim())}
          onClick={() => create(true)}
        >
          <Plus size={16} />
          <span>{!newTask && text.trim() ? "继续草稿" : "新建任务"}</span>
        </button>
      </div>
      {(!online || error || data?.receiptError || (stale && data)) && (
        <div role="alert" className="tt-error">
          {!online ? "主机离线，连接恢复后将自动刷新。" : error || (stale ? "正在核对任务状态…" : "回执同步异常，稍后自动重试。")}
          {online && error && <button type="button" disabled={busy} onClick={() => void refresh()}>重试</button>}
        </div>
      )}
      <div className="tt-tabs">
        {["all", ...Object.keys(status)].map((k) => (
          <button key={k} aria-pressed={filter === k} onClick={() => change(k)}>
            {k === "all" ? "全部" : status[k as keyof typeof status]}
            <small>{counts[k] ?? 0}</small>
          </button>
        ))}
      </div>
      <div className="tt-cols" data-create={newTask} data-empty={!visible.length} data-welcome={!!data && !items.length && !newTask}>
        <div className="tt-inbox" onKeyDown={navigateResults}>
          <div className="tt-tools">
            <label>
              <Search size={15} />
              <input
                ref={searchInput}
                type="search"
                aria-keyshortcuts="ArrowDown"
                aria-label="搜索任务"
                value={searchText}
                placeholder="搜索任务、结果或智能体"
                title="用空格分隔多个关键词，例如：自动调度 PPT。按 ↓ 浏览任务，Esc 返回搜索。"
                onChange={(e) => {
                  // Keep the current results and selection while the IME edits its candidate.
                  if ((e.nativeEvent as InputEvent).isComposing) setSearchText(e.currentTarget.value);
                  else query(e.currentTarget.value);
                }}
                onCompositionEnd={(e) => query(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === "Escape" && searchText) {
                    e.preventDefault();
                    e.stopPropagation();
                    query("");
                  }
                }}
              />
            </label>
            <select aria-label="按来源筛选" value={source} onChange={(e) => from(e.target.value)}>
              <option value="all">全部来源</option>
              {Object.entries(sources).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="tt-rows">
            {visible.map((i) => (
              <button
                key={i.id}
                className="tt-row"
                aria-pressed={item?.id === i.id && !newTask}
                onClick={() => {
                  select(i.id);
                  create(false);
                }}
              >
                <span>
                  <b className="tt-state" data-state={i.state}>
                    {status[i.state]}
                  </b>
                  {sources[i.source]}
                  <time>{stamp(i.received_at)}</time>
                </span>
                <strong>{i.text}</strong>
                {i.bot_name && <span className="tt-owner"><TaskAgentBadge name={i.bot_name} /><span>{i.bot_name}</span></span>}
              </button>
            ))}
            {!visible.length && (
              <div className="tt-empty">
                <Inbox size={25} />
                {!data ? "等待主机连接" : items.length ? "没有匹配的任务" : "暂无任务"}
              </div>
            )}
          </div>
        </div>
        <div className="tt-detail" key={newTask ? "create" : (item?.id ?? "empty")}>
          {newTask ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!blocked && text.trim()) void refresh({ op: "create", requestId, text });
              }}
            >
              <h3>新建任务</h3>
              <textarea
                autoFocus
                aria-label="任务内容"
                required
                maxLength={4000}
                value={text}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === "Escape" && !busy) {
                    e.preventDefault();
                    closeDraft();
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    if (!e.repeat && !blocked && !busy && text.trim()) e.currentTarget.form?.requestSubmit();
                  }
                }}
                onChange={(e) => edit(e.target.value)}
                placeholder="输入要做的事和验收要求…（⌘/Ctrl + Enter 加入面板）"
              />
              <p role="status">{busy ? "正在保存，可以继续输入下一条任务。" : blocked ? "草稿仅暂存在当前面板，恢复后请手动提交。" : "加入面板后，由你确认是否派发。"}</p>
              <div className="tt-actions">
                <button type="button" disabled={busy} onClick={closeDraft}>
                  {text.trim() ? "收起草稿" : "取消"}
                </button>
                <button className="tt-main" disabled={busy || blocked || !text.trim()}>
                  加入面板
                </button>
              </div>
            </form>
          ) : item ? (
            <>
              <div className="tt-meta">
                <b className="tt-state" data-state={item.state}>
                  {status[item.state]}
                </b>
                {sources[item.source]} · {stamp(item.received_at)} 入板
                <button type="button" className="tt-copy" aria-live="polite" onClick={() => void copyPrompt(item.id, item.text)}>
                  {promptCopied ? <Check size={13} /> : <Copy size={13} />}
                  {promptCopied ? "已复制" : promptCopied === false ? "重试复制" : "复制原文"}
                </button>
              </div>
              <h3 dir="auto">{item.text}</h3>
              {item.state === "queued" ? (
                <>
                  <p>派发后在独立会话中执行，结果不回发到原渠道。</p>
                  <label className="tt-pick">
                    执行智能体
                    <select
                      value={agent?.id ?? ""}
                      aria-label="执行智能体"
                      onChange={(e) => pick(e.target.value)}
                    >
                      <option value="" disabled>
                        选择在线智能体
                      </option>
                      {bots.map((b) => (
                        <option disabled={!b.online} key={b.id} value={b.id}>
                          {b.name}
                          {!b.online ? " · 离线" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="tt-actions">
                    <button disabled={busy || blocked} onClick={() => void refresh({ op: "dismiss", id: item.id })}>
                      忽略
                    </button>
                    <button
                      className="tt-main"
                      disabled={!agent?.online || busy || blocked}
                      onClick={() => agent && void refresh({ op: "dispatch", id: item.id, botId: agent.id })}
                    >
                      <Send size={15} />
                      确认派发
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="tt-run">
                    {item.bot_name && <TaskAgentBadge name={item.bot_name} />}
                    <strong>{item.bot_name}</strong>
                    <Elapsed item={item} live={active && !blocked}/>
                    <span>{item.started_at && stamp(item.started_at)} 开始</span>
                    {item.finished_at && <span>{stamp(item.finished_at)} 回填</span>}
                  </div>
                  <div className="tt-result">
                    <div className="tt-result-head">
                      <strong>
                        {item.state === "done" ? <CheckCircle2 size={17} /> : item.state === "failed" || item.state === "review" ? <AlertCircle size={17} /> : <Clock3 size={17} />}执行结果
                      </strong>
                      {item.result && (
                        <button type="button" className="tt-copy" aria-live="polite" onClick={() => void copyResult(item.id, item.result!)}>
                          {copied ? <Check size={13} /> : <Copy size={13} />}
                          {copied ? "已复制" : copied === false ? "重试复制" : "复制"}
                        </button>
                      )}
                    </div>
                    {item.result ? (
                      <>
                        {copied === false && <p role="status">复制失败，请选中结果后手动复制。</p>}
                        <pre dir="auto">{item.result}</pre>
                      </>
                    ) : (
                      <p>
                        {item.state === "review"
                          ? "已等待超过 24 小时，请核对原会话。仍在等待最终回执。"
                          : item.state === "done" ? "任务已完成，没有返回文字结果。"
                          : item.state === "failed" ? "任务未完成，没有返回失败原因。"
                          : "等待智能体的最终回执。关掉面板也会继续同步。"}
                      </p>
                    )}
                  </div>
                  <div className="tt-actions tt-actions-start">
                    {item.conversation_id && (
                      <button type="button" className="tt-link" onClick={() => open(item.conversation_id!)}>
                        打开执行会话
                        <ArrowUpRight size={16} />
                      </button>
                    )}
                    {(item.state === "failed" || item.state === "review" || item.state === "done") && (
                      <button
                        type="button"
                        className="tt-retry"
                        title={text.trim() ? "请先处理未提交的草稿" : undefined}
                        disabled={busy || blocked || !!text.trim()}
                        onClick={() => edit(item.text)}
                      >
                        <RotateCcw size={14} />
                        用原文新建
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          ) : items.length ? (
            <div className="tt-guide">
              <button type="button" className="tt-link" onClick={() => {
                query("");
                from("all");
                change("all");
              }}>清除筛选</button>
            </div>
          ) : (
            <div className="tt-guide">
              <ListChecks size={30} />
              <h3>还没有任务</h3>
              <p>点右上角「新建任务」，或接入飞书、微信后发送：</p>
              <code>任务：整理本周的构建报告</code>
              <p>只有确认派发后，智能体才会开始执行。</p>
            </div>
          )}
        </div>
      </div>
      <div className="tt-channels" aria-label="收件状态">
        {(["feishu", "tasklist", "weixin"] as const).map((s) => (
          <span key={s} className="tt-pill" data-ok={data?.channels[s] === "已连接"}>
            <strong>{sources[s]}</strong>
            {data?.channels[s] ?? "—"}
          </span>
        ))}
        {syncedAt && (
          <span className="tt-synced">
            {new Date(syncedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} 已同步
          </span>
        )}
      </div>
    </>
  );
}
