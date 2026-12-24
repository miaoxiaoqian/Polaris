import {
  ended,
  status,
  sources,
  type TaskItem as Item,
  type TaskEdit as Edit,
  type TaskFields as Fields,
} from "./task-edit.js";
import { useBackAction } from "./back-navigation.js";
import { messageDeadline, localDay, deadlineParts, dueAt, displayDeadline } from "../../src/task-deadline.js";
import { pollVisible } from "./visible-poll.js";
import { keywordSearch } from "./keyword-search.js";
import { resolveAgentEmblem } from "./agent-emblems.js";
import { memo, useMemo, useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  CalendarDays,
  X,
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
import { TaskDetail, states, type TaskHost, type TaskFocus, type InboxGoal } from "./PolarisTasks.js";
import {
  Deadline,
  DeadlineFields,
  Requirements,
  NoteFields,
  submitTaskShortcut,
  useTaskFields,
} from "./TaskFields.js";
import "./task-panel.css";

export type TaskData = {
  unified?: boolean;
  createdId?: string;
  focusOnly?: string;
  dismissed?: { id: string; revision: number };
  page?: number;
  more?: boolean;
  counts?: Record<string, number>;
  signature?: string;
  unchanged?: boolean;
  capture?: "requests" | "marked";
  synced?: Partial<Record<"feishu" | "weixin" | "tasklist", number>>;
  items: Item[];
  bots: { id: string; online: boolean; name: string }[];
  channels: { feishu: string; tasklist: string; weixin: string };
  receiptError: boolean;
};
type Host = { id: string; name: string; connection?: HubConnection };
type Props = {
  hosts: Host[];
  current: string;
  focus?: TaskFocus;
  openTask: (target: TaskFocus) => void;
  delegate: (goal?: InboxGoal) => void;
  active: boolean;
  close: () => void;
  sidebarToggle?: React.ReactNode;
  open: (host: string, id: string, messageId?: string) => void;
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
    const timer = setInterval(() => {
      if (!document.hidden) tick(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [running, live]);
  if (!item.started_at || (!running && !item.finished_at)) return null;
  const seconds = Math.max(0, Math.floor(((item.finished_at ?? now) - item.started_at) / 1000));
  const digit = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const time = `${hours ? `${hours}:` : ""}${digit(Math.floor(seconds / 60) % 60)}:${digit(seconds % 60)}`;
  return (
    <span className="tt-elapsed">
      {running ? "已用" : "耗时"} {time}
    </span>
  );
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
type Draft = Fields & { open: boolean; requestId: string };
const emptyDraft: Draft = { text: "", deadline: "", notes: "", criteria: "", open: false, requestId: "" };
const tabs = { all: "全部", today: "今天", todo: "待处理", active: "进行中", closed: "已结束" };
function hasEdits(edit?: Edit) {
  return (
    !!edit &&
    (edit.text !== edit.base.text ||
      edit.deadline !== edit.base.deadline ||
      edit.notes !== edit.base.notes ||
      edit.criteria !== edit.base.criteria)
  );
}
function canCheck(item: Item) {
  return !item.task_state && (item.state === "queued" || !!item.checked);
}
function labelFor(item: Item) {
  if (item.needs_acceptance) return "待验收";
  if (item.child_attention) return "子任务待处理";
  if (item.task_state) return states[item.task_state];
  return status[item.state];
}

function Assignee({
  bots,
  disabled,
  send,
}: {
  bots: TaskData["bots"];
  disabled: boolean;
  send: (id: string) => void;
}) {
  // Suggest a sole recipient once when opening this task. Never infer a
  // replacement from a later poll, even if only one other Agent is online.
  const available = bots.filter((bot) => bot.online);
  const [id, choose] = useState(() => (available.length === 1 ? available[0]!.id : ""));
  const agent = bots.find((bot) => bot.id === id);
  return (
    <div className="tt-pick">
      <select
        value={agent?.id ?? ""}
        aria-label="执行智能体"
        onChange={(event) => choose(event.target.value)}
      >
        <option value="" disabled>
          {!available.length ? "暂无在线 Agent" : id && !agent ? "请重新选择执行者" : "选择执行者"}
        </option>
        {bots.map((bot) => (
          <option disabled={!bot.online} key={bot.id} value={bot.id}>
            {bot.name}
            {bot.online ? "" : " · 离线"}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={disabled || !agent?.online}
        onClick={() => agent?.online && send(agent.id)}
      >
        <Send size={14} />
        确认派发
      </button>
    </div>
  );
}

function Channels({
  data,
  working,
  change,
}: {
  data: TaskData;
  working: boolean;
  change: (mode: string) => void;
}) {
  return (
    <div className="tt-setup">
      <h3>消息收件</h3>
      <p>收到的任务先进入待办。只有你确认指派后，Agent 才会收到任务。</p>
      <div className="tt-channels" role="group" aria-label="收件状态">
        {(["feishu", "weixin", "tasklist"] as const).map((s) => (
          <div key={s} data-ok={data.channels[s] === "已连接"}>
            <strong>{sources[s]}</strong>
            <span>{data.channels[s]}</span>
            {data.synced?.[s] && <time>上次同步 {stamp(data.synced[s]!)}</time>}
          </div>
        ))}
      </div>
      {data.capture && (
        <label className="tt-toggle">
          <input
            type="checkbox"
            checked={data.capture === "requests"}
            disabled={working}
            onChange={(e) => change(e.target.checked ? "requests" : "marked")}
          />
          自动识别明确委托
        </label>
      )}
      <p>
        {data.capture === "requests"
          ? "可识别“请帮我整理周报”等明确请求。"
          : "只收带「任务：」「待办：」「TODO:」或「/task 」标记的消息。"}
        飞书清单单独同步未完成事项。
      </p>
      <details>
        <summary>如何接入</summary>
        <p>
          在任务主机的 Polaris
          项目目录运行对应命令，授权后自动生效。使用自定义主机目录时，请将目录路径作为最后一个参数。
        </p>
        <code>node task-plugin/setup.mjs feishu</code>
        <p>只收指定会话和授权发送人的文字消息。</p>
        <code>node task-plugin/setup.mjs weixin</code>
        <p>在终端扫码授权。只收授权账号发给机器人的私聊。</p>
        <code>node task-plugin/setup.mjs tasklist</code>
        <p>选择要导入的飞书任务清单。勾选完成仅更新 Polaris。</p>
      </details>
    </div>
  );
}

export function TaskPanel({
  hosts,
  current,
  active,
  close,
  open,
  sidebarToggle,
  focus,
  openTask,
  delegate,
}: Props) {
  const [id, choose] = useState(focus?.hostId ?? current);
  useEffect(() => {
    if (focus) choose(focus.hostId);
  }, [focus]);
  const host = hosts.find((h) => h.id === id);
  // Keep drafts in this panel only, scoped to the paired host and device.
  const identity = host?.connection?.identity;
  const scope = JSON.stringify([
    id,
    identity?.hubPublicKey,
    identity?.deviceId,
    host?.connection?.state.user?.id,
  ]);
  const target =
    focus?.hostId === id &&
    focus.hub === identity?.hubPublicKey &&
    focus.owner === host?.connection?.state.user?.id
      ? focus
      : undefined;
  const others = hosts.filter(
    (h): h is TaskHost =>
      !!h.connection &&
      h.id !== id &&
      !!h.connection.identity.hubPublicKey &&
      h.connection.identity.hubPublicKey !== identity?.hubPublicKey &&
      h.connection.state.status === "online" &&
      h.connection.state.user?.role === "owner" &&
      !h.connection.isReadOnly,
  );
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const updateDraft = useCallback(
    (change: (current: Draft) => Draft) => {
      setDrafts((previous) => {
        const current = previous.get(scope) ?? emptyDraft;
        const next = change(current);
        if (current === next) return previous;
        const copy = new Map(previous);
        if (next.open || next.text.trim() || next.notes.trim() || next.deadline || next.criteria.trim())
          copy.set(scope, next);
        else copy.delete(scope);
        return copy;
      });
    },
    [scope],
  );
  const [pendingEdits, keepEdits] = useState(() => new Map<string, Map<string, Edit>>());
  const setEdit = useCallback(
    (taskId: string, value?: Edit, expected?: Edit) => {
      keepEdits((previous) => {
        // A delayed save only clears the exact draft it submitted.
        if (expected && previous.get(scope)?.get(taskId) !== expected) return previous;
        const copy = new Map(previous);
        const changes = new Map(previous.get(scope));
        if (value) changes.set(taskId, value);
        else changes.delete(taskId);
        if (changes.size) copy.set(scope, changes);
        else copy.delete(scope);
        return copy;
      });
    },
    [scope],
  );
  const back = useRef<HTMLButtonElement>(null);
  const backToList = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active) return;
    const target = backToList.current?.getClientRects().length ? backToList.current : back.current;
    target?.focus({ preventScroll: true });
  }, [active]);
  const hostPicker = (backToTasks?: () => void) => (
    <>
      <div className="tt-heading">
        {sidebarToggle}
        <button
          ref={back}
          type="button"
          className="tt-exit"
          aria-label="返回聊天"
          title="返回聊天"
          onClick={close}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        {backToTasks && (
          <button
            ref={backToList}
            type="button"
            className="tt-back"
            aria-label="返回任务列表"
            title="返回任务列表"
            onClick={backToTasks}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        )}
        <h1>任务</h1>
      </div>
      <div className="tt-host">
        <Monitor size={15} aria-hidden="true" />
        {host && hosts.length === 1 ? (
          <span title={host.name}>{host.name}</span>
        ) : (
          <select
            aria-label="任务主机"
            title={host?.name}
            value={id}
            onChange={(e) => choose(e.target.value)}
          >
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
        )}
      </div>
    </>
  );
  return (
    <div className="tb-task">
      {host?.connection ? (
        <Board
          key={JSON.stringify([scope, target?.taskId])}
          draft={drafts.get(scope) ?? emptyDraft}
          updateDraft={updateDraft}
          active={active}
          hostPicker={hostPicker}
          host={{ id, name: host.name, connection: host.connection }}
          others={others}
          focus={target}
          openTask={openTask}
          edits={pendingEdits.get(scope)}
          setEdit={setEdit}
          delegate={delegate}
          open={(cid, mid) => open(id, cid, mid)}
        />
      ) : (
        <>
          <div className="tt-bar">{hostPicker()}</div>
          <div className="tt-empty">主机未连接，选择其他主机或稍后重试。</div>
        </>
      )}
    </div>
  );
}
function Board({
  draft,
  updateDraft,
  host,
  others,
  focus,
  openTask,
  delegate,
  edits,
  setEdit,
  open,
  active,
  hostPicker,
}: {
  host: TaskHost;
  others: TaskHost[];
  focus?: TaskFocus;
  delegate: Props["delegate"];
  openTask: Props["openTask"];
  edits?: Map<string, Edit>;
  setEdit: (taskId: string, value?: Edit, expected?: Edit) => void;
  open: (id: string, messageId?: string) => void;
  active: boolean;
  hostPicker: (backToTasks?: () => void) => React.ReactNode;
  draft: Draft;
  updateDraft: (change: (current: Draft) => Draft) => void;
}) {
  const { connection } = host;
  const [data, setData] = useState<TaskData>();
  const lastRead = useRef<TaskData | undefined>(undefined);
  const [matches, setMatches] = useState<{ key: string; data: TaskData }>();
  const [page, setPage] = useState(0);
  const [queryError, setQueryError] = useState(false);
  const [queryRevision, invalidateQuery] = useState(0);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [searchText, setSearchText] = useState("");
  const query = (value: string) => {
    setPage(0);
    setSearchText(value);
    setSearch(value);
  };
  const [filter, setFilter] = useState("all");
  const [source, setSource] = useState("all");
  const change = (value: string) => {
    setPage(0);
    setFilter(value);
  };
  const from = (value: string) => {
    setPage(0);
    setSource(value);
  };
  const [selected, select] = useState(focus?.taskId ?? "");
  const [settings, setSettings] = useState(false);
  const [now, tick] = useState(Date.now);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const quickInput = useRef<HTMLInputElement>(null);
  const [quick, setQuick] = useState(false);
  // Keep the last input stable through blur. A touch can blur the input
  // before its click arrives, and moving the row then would lose the tap.
  const [typingIn, setTypingIn] = useState<"quick" | "search">("search");
  const [message, announce] = useState<{ text: string; taskId?: string }>();
  const [undo, setUndo] = useState<TaskData["dismissed"]>();
  useEffect(() => {
    if (!undo || !active) return;
    const timer = setTimeout(() => setUndo(undefined), 10000);
    return () => clearTimeout(timer);
  }, [undo, active]);
  const hasNotes = !!(draft.notes.trim() || draft.deadline || draft.criteria.trim());
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => announce(undefined), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => {
    if (!active) {
      setSettings(false);
      select("");
      setQuick(false);
    }
  }, [active]);
  const hasDraft = !!draft.text.trim() || hasNotes;
  const suggestedDeadline =
    draft.text && !draft.deadline && data?.unified ? messageDeadline(draft.text, now, "draft") : "";
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const updateClock = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      tick(time);
      // Align to the wall clock so 00:00 changes "today" even when idle.
      timer = setTimeout(updateClock, 30000 - (time % 30000) + 25);
    };
    updateClock();
    document.addEventListener("visibilitychange", updateClock);
    window.addEventListener("pageshow", updateClock);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", updateClock);
      window.removeEventListener("pageshow", updateClock);
    };
  }, [active]);
  const { open: newTask, text, requestId } = draft;
  const create = (open: boolean) => {
    if (open) {
      setSettings(false);
      setQuick(false);
    }
    updateDraft((current) => ({ ...current, open }));
  };
  const pickRow = useCallback(
    (id: string) => {
      select(id);
      setSettings(false);
      setQuick(false);
      updateDraft((current) => (current.open ? { ...current, open: false } : current));
    },
    [updateDraft],
  );
  useEffect(() => {
    if (!focus) return;
    selectedRef.current = focus.taskId;
    pickRow(focus.taskId);
    query("");
    change("all");
    from("all");
  }, [focus, pickRow]);
  const changeDraft = (patch: Partial<Draft>, open = true) => {
    const requestId = crypto.randomUUID();
    updateDraft((current) => ({ ...current, ...patch, open, requestId }));
  };
  const edit = (value: string) => changeDraft({ text: value });
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [copyState, setCopyState] = useState<{ id: string; result: string; ok: boolean } | null>(null);
  const copySequence = useRef(0);
  const [promptCopyState, setPromptCopyState] = useState<{ id: string; text: string; ok: boolean } | null>(
    null,
  );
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
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const target = event.target;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".tt-row")];
    const index = buttons.findIndex((button) => button === target);
    if (index < 0 && !(target === searchInput.current && event.key === "ArrowDown")) return;
    const next =
      event.key === "ArrowDown"
        ? buttons[Math.min(buttons.length - 1, index + 1)]
        : event.key === "ArrowUp"
          ? (buttons[index - 1] ?? searchInput.current)
          : event.key === "Escape"
            ? searchInput.current
            : event.key === "Home"
              ? buttons[0]
              : event.key === "End"
                ? buttons[buttons.length - 1]
                : null;
    if (!next) return;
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
    } catch {
      /* A denied clipboard still allows manual selection. */
    }
    if (seq === copySequence.current) setCopyState({ id, result, ok });
  }
  async function copyPrompt(id: string, promptText: string) {
    const seq = ++promptCopySequence.current;
    let ok = false;
    try {
      await navigator.clipboard.writeText(promptText);
      ok = true;
    } catch {
      /* A denied clipboard still allows manual selection. */
    }
    if (seq === promptCopySequence.current) setPromptCopyState({ id, text: promptText, ok });
  }
  const lock = useRef(false);
  const reading = useRef(0);
  // Skip periodic reads only. Manual retry and reconnect always get a fresh read.
  const retry = useRef({ paused: false, failures: 0, skip: 0 });
  const subscribe = useCallback((notify: () => void) => connection.subscribe(notify), [connection]);
  const online = useSyncExternalStore(subscribe, () => connection.state.status === "online");
  const [stale, setStale] = useState(true);
  const blocked = !online || connection.isReadOnly || stale || !!error;
  useEffect(() => {
    if (!online) setStale(true);
  }, [online]);
  const seq = useRef(0);
  const refresh = useCallback(
    async (input?: Record<string, string>, manual = false, quickAdd = false): Promise<boolean> => {
      if (lock.current || connection.state.status !== "online") return false;
      if (!input && !manual && reading.current && reading.current === seq.current) return false;
      if (input) {
        lock.current = true;
        setBusy(true);
      } else if (manual) {
        setReloading(true);
      }
      const request = ++seq.current;
      if (!input) reading.current = request;
      try {
        const next = await connection.taskPanel(input, {
          focus: selectedRef.current || undefined,
          previous: manual ? undefined : lastRead.current,
        });
        if (request !== seq.current) return false;
        retry.current = { paused: false, failures: 0, skip: 0 };
        lastRead.current = next;
        setData(next);
        if (input || manual) {
          setMatches(undefined);
          invalidateQuery((revision) => revision + 1);
        }
        setSyncedAt(Date.now());
        setStale(false);
        setError("");
        if (input?.op === "create") {
          // A successful response only owns the draft that was sent.
          updateDraft((current) => (current.requestId === input.requestId ? emptyDraft : current));
          query("");
          change("all");
          from("all");
          const created =
            next.createdId ??
            next.items.find((i) => i.source === "manual" && i.text === input.text.trim())?.id;
          select(quickAdd ? "" : (created ?? ""));
          if (quickAdd) {
            announce({ text: "已添加 · " + input.text.trim().slice(0, 68), taskId: next.createdId });
            requestAnimationFrame(() => quickInput.current?.focus({ preventScroll: true }));
          }
        }
        if (input?.op === "dispatch") {
          query("");
          from("all");
          change("all");
          select(input.id);
        }
        if (input?.op === "dismiss") {
          select("");
          setUndo(next.dismissed);
        }
        if (input?.op === "restore") {
          setUndo(undefined);
          announce({ text: "已恢复待办", taskId: input.id });
        }
        if (input?.op === "check" && input.done === "yes" && selectedRef.current === input.id) select("");
        return true;
      } catch (e) {
        if (request === seq.current) {
          setStale(true);
          const code = (e as { status?: number }).status;
          if (input?.op === "restore" && code === 409) setUndo(undefined);
          const paused = code === 401 || code === 403 || (code === 404 && !input);
          const transient = !code || code === 408 || code === 429 || code >= 500;
          const failures = transient ? Math.min(4, retry.current.failures + 1) : 0;
          // 4.5, 9, 18, then at most 36 seconds between attempts.
          retry.current = { paused, failures, skip: Math.max(0, 2 ** (failures - 1) - 1) };
          setError(
            code === 401
              ? "登录状态已失效，请重新连接主机。"
              : code === 404
                ? input
                  ? "任务已移除，请刷新列表。"
                  : "此主机没有启用任务插件，请切换到任务版主机。"
                : code === 403
                  ? "仅主机所有者可访问任务。"
                  : code === 409
                    ? "任务已变化或 Agent 离线，请刷新后核对。"
                    : "无法连接任务主机，正在重试。",
          );
          if (paused) {
            setData(undefined);
            lastRead.current = undefined;
            setMatches(undefined);
          }
        }
        return false;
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
    [connection, updateDraft, focus],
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
  // Filter loaded rows instantly. Search bodies on the host after the IME
  // commits. Large inboxes also filter and page on the host before truncation.
  const day = localDay(new Date(now));
  const remoteQuery = !!(search.trim() || page || (data?.more && (filter !== "all" || source !== "all")));
  const requestKey = JSON.stringify([search, source, filter, page, day]);
  const previousMatches = useRef(matches);
  previousMatches.current = matches;
  const queryEnabled = active && online && !!data?.unified && remoteQuery && !error;
  useEffect(() => {
    setQueryError(false);
    if (!queryEnabled) {
      setMatches(undefined);
      return;
    }
    // Background list refreshes must not keep aborting a slow search. Only a
    // new query, user action, connection change or hidden page invalidates it.
    return pollVisible(
      async (signal) => {
        const previous = previousMatches.current;
        try {
          const next = await connection.taskPanel(
            undefined,
            {
              search,
              source,
              filter,
              page,
              previous: previous?.key === requestKey ? previous.data : undefined,
            },
            signal,
          );
          if (signal.aborted) return;
          setQueryError(false);
          if (page && !next.items.length && next.unified) {
            setPage(0);
            return;
          }
          if (next.unified) setMatches({ key: requestKey, data: next });
        } catch {
          if (!signal.aborted) setQueryError(true);
        }
      },
      4500,
      search.trim() ? 240 : 10,
    );
  }, [connection, queryEnabled, search, filter, source, page, requestKey, queryRevision]);
  const result = queryEnabled && matches?.key === requestKey ? matches.data : undefined;
  const querying = queryEnabled && !result && !queryError;
  const { items, counts, visible } = useMemo(() => {
    const items = data?.items ?? [];
    const counts: Record<string, number> = {};
    const visible: Item[] = [];
    const matchesTask = keywordSearch(search);
    const remote = result?.items;
    const today = localDay(new Date(now));
    const pool = remote ?? (page ? [] : items);
    for (const task of pool) {
      // A deep link can carry an extra item for its detail pane only.
      if (!remote && task.id === data?.focusOnly) continue;
      if (source !== "all" && source !== task.source) continue;
      if (!remote && !matchesTask(task.text, task.result, task.bot_name, task.notes ?? "", task.criteria))
        continue;
      const keys = ["all", ended(task) ? "closed" : task.state === "active" ? "active" : "todo"];
      if (!ended(task) && task.deadline && deadlineParts(task.deadline).day === today) keys.push("today");
      for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
      if (keys.includes(filter)) visible.push(task);
    }
    visible.sort(
      (a, b) =>
        Number(ended(a)) - Number(ended(b)) ||
        (ended(a) ? (b.finished_at ?? 0) - (a.finished_at ?? 0) : dueAt(a.deadline) - dueAt(b.deadline)),
    );
    const totals = result?.counts ?? (!remoteQuery ? data?.counts : undefined);
    return { items, counts: totals ?? counts, visible };
  }, [data, result, source, search, filter, now, remoteQuery, page]);
  const more = result?.more ?? (!remoteQuery && data?.more);
  const switchPage = (next: number) => {
    select("");
    setPage(next);
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const selectedItem =
    !remoteQuery && selected === data?.focusOnly && filter === "all" && source === "all"
      ? items.find((i) => i.id === selected)
      : visible.find((i) => i.id === selected);
  const fields = useTaskFields(connection, selectedItem);
  const { item } = fields;
  // Leaving an untouched editor should never lock the checkbox. Real edits
  // stay scoped to their task and remain discoverable from the list.
  const editingId = active && !settings && !newTask ? item?.id : undefined;
  useEffect(() => {
    edits?.forEach((edit, id) => {
      if (id !== editingId && !hasEdits(edit)) setEdit(id, undefined, edit);
    });
  }, [edits, editingId, setEdit]);
  const copied =
    item && copyState?.id === item.id && copyState.result === item.result ? copyState.ok : undefined;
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
      if (
        [...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')].some(
          (node) => node.getClientRects().length && !node.closest("[hidden],[inert]"),
        )
      )
        return;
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
      } else if (
        (event.key === "n" || event.key === "N") &&
        !newTask &&
        data &&
        !busy &&
        (!blocked || text.trim())
      ) {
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
  const working = busy || blocked;
  const closeDetail = () => {
    const current = listRef.current?.querySelector<HTMLButtonElement>(".tt-current .tt-row");
    if (newTask) closeDraft();
    else if (settings) setSettings(false);
    else {
      select("");
      requestAnimationFrame(() => current?.focus({ preventScroll: true }));
    }
  };
  const viewing = !!(newTask || settings || item);
  useBackAction(detailRef, () => {
    if (!active || !viewing) return false;
    closeDetail();
  });
  const check = useCallback(
    (target: Item) => {
      if (canCheck(target))
        void refresh({
          op: "check",
          id: target.id,
          done: target.checked ? "no" : "yes",
          revision: String(target.revision ?? 0),
        });
    },
    [refresh],
  );
  const notes =
    item && data?.unified ? (
      <NoteFields
        key={item.id}
        item={item}
        now={now}
        edit={edits?.get(item.id)}
        working={working}
        update={(next) => setEdit(item.id, next, next ? undefined : edits?.get(item.id))}
        save={(fields) =>
          refresh({
            op: "update",
            id: item.id,
            notes: fields.notes,
            deadline: fields.deadline,
            revision: String(fields.revision),
            ...(!item.task_state && item.state === "queued" && fields.criteria !== (item.criteria ?? "")
              ? { criteria: fields.criteria }
              : {}),
            ...(item.source === "manual" &&
            item.state === "queued" &&
            !item.task_state &&
            fields.text !== item.text
              ? { text: fields.text }
              : {}),
          })
        }
      />
    ) : null;
  const meta = (current: Item, prompt: string) => (
    <div className="tt-meta">
      <span className="tt-state" data-state={current.state}>
        {labelFor(current)}
      </span>
      {current.origin_conversation_id ? (
        <button
          type="button"
          className="tt-quiet"
          onClick={() => open(current.origin_conversation_id!, current.origin_message_id ?? undefined)}
        >
          查看原消息
          <ArrowUpRight size={13} />
        </button>
      ) : (
        <span>
          {sources[current.source]}
          {current.inferred ? " · 自动识别" : ""}
        </span>
      )}
      <time>{stamp(current.received_at)}</time>
      <span className="tt-run">
        <Elapsed item={current} live={active && !blocked} />
      </span>
      <button type="button" className="tt-copy" onClick={() => void copyPrompt(current.id, prompt)}>
        <Copy size={13} />
        {promptCopyState?.id === current.id && promptCopyState.text === prompt
          ? promptCopyState.ok
            ? "已复制"
            : "重试复制"
          : current.task_state
            ? "复制指令"
            : "复制原文"}
      </button>
    </div>
  );
  const receipt = (id: string, result: string) => (
    <button type="button" className="tt-copy" onClick={() => void copyResult(id, result)}>
      {copyState?.id === id && copyState.result === result ? (copyState.ok ? "已复制" : "重试复制") : "复制"}
    </button>
  );
  return (
    <>
      <div className="tt-bar">
        {hostPicker(viewing ? closeDetail : undefined)}
        <button
          type="button"
          disabled={!data}
          aria-pressed={settings}
          className="tt-settings"
          title="飞书和微信收件"
          onClick={() => {
            create(false);
            setQuick(false);
            setSettings(!settings);
          }}
          aria-label="收件"
        >
          <Inbox size={16} />
          <span>收件</span>
        </button>
        <button
          type="button"
          className="tt-refresh"
          title={syncedAt ? "上次同步 " + stamp(syncedAt) : "刷新 (R)"}
          aria-label="刷新任务"
          disabled={busy || reloading || !online}
          onClick={() => void refresh(undefined, true)}
        >
          <RefreshCw size={15} className={reloading ? "spin" : undefined} />
        </button>
        <button
          ref={draftButton}
          className="tt-main"
          aria-label={hasDraft && !newTask ? "继续草稿" : "新建任务"}
          title="新建任务 (N)"
          disabled={!data || busy || newTask || (blocked && !hasDraft)}
          onClick={() => create(true)}
        >
          <Plus size={16} />
          <span>{hasDraft && !newTask ? "继续草稿" : "新建任务"}</span>
        </button>
      </div>
      {(!online || error || data?.receiptError || (stale && data)) && (
        <div role="alert" className="tt-error">
          {!online
            ? "主机离线，连接恢复后将自动刷新。"
            : error || (stale ? "正在核对任务状态…" : "回执同步异常，稍后自动重试。")}
          {online && error && (
            <button type="button" disabled={busy} onClick={() => void refresh()}>
              重试
            </button>
          )}
        </div>
      )}
      <div className="tt-cols" data-viewing={viewing}>
        <div className="tt-inbox" data-typing={quick ? typingIn : "search"} onKeyDown={navigateResults}>
          <div className="tt-tools">
            <label>
              {querying ? <RefreshCw className="spin" size={15} /> : <Search size={15} />}
              <input
                ref={searchInput}
                onFocus={() => setTypingIn("search")}
                type="search"
                aria-keyshortcuts="ArrowDown"
                aria-label="搜索任务"
                maxLength={160}
                value={searchText}
                placeholder="搜索任务、备注或结果"
                title="搜索任务、备注、Agent 或结果。按 ↓ 浏览任务。"
                onChange={(e) => {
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
          <div className="tt-tabs">
            {Object.entries(tabs).map(([k, v]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => change(k)}>
                {v}
                {!!counts[k] && <small>{counts[k]}</small>}
              </button>
            ))}
          </div>
          <div className="tt-rows" ref={listRef} aria-busy={querying}>
            {visible.map((i) => (
              <TaskRow
                key={i.id}
                item={i}
                now={now}
                selected={item?.id === i.id && !newTask && !settings}
                pick={pickRow}
                change={check}
                unsaved={hasEdits(edits?.get(i.id))}
                disabled={working || !!edits?.has(i.id) || !data?.unified}
              />
            ))}
            {queryError && (
              <p role="alert" className="tt-error">
                暂时无法搜索完整列表，稍后重试。
              </p>
            )}
            {!visible.length && !querying && (
              <div className="tt-empty">
                <ListChecks size={28} />
                <span>
                  {!data
                    ? "正在连接主机…"
                    : !items.length
                      ? "还没有待办"
                      : filter === "today" && !search && source === "all"
                        ? "今天没有到期的任务"
                        : "没有匹配的任务"}
                </span>
                {items.length ? (
                  <button
                    type="button"
                    className="tt-link"
                    onClick={() => {
                      query("");
                      from("all");
                      change("all");
                    }}
                  >
                    清除筛选
                  </button>
                ) : null}
                {data && !items.length && (
                  <button className="tt-link" onClick={() => setSettings(true)}>
                    从飞书或微信收件
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="tt-compose">
            {data && !newTask && !quick && (
              <button
                type="button"
                className="tt-add"
                onClick={() => {
                  if (hasDraft || !data.unified) create(true);
                  else {
                    setSettings(false);
                    select("");
                    setQuick(true);
                  }
                }}
                disabled={working && !hasDraft}
              >
                <Plus size={17} />
                {hasDraft ? "继续编辑草稿" : "添加待办"}
              </button>
            )}
            {data && quick && !newTask && (
              <form
                className="tt-quick"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!blocked && !busy && text.trim()) {
                    const deadline = messageDeadline(text, Date.now(), "draft");
                    void refresh(
                      { op: "create", requestId, text, ...(deadline ? { deadline } : {}) },
                      false,
                      true,
                    );
                  }
                }}
              >
                <Plus size={16} />
                <input
                  ref={quickInput}
                  onFocus={() => setTypingIn("quick")}
                  aria-label="快速添加任务"
                  autoFocus
                  maxLength={4000}
                  value={text}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) {
                      if (e.key === "Enter") e.preventDefault();
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuick(false);
                    }
                    if (e.key === "Enter" && e.shiftKey) {
                      e.preventDefault();
                      if (suggestedDeadline) changeDraft({ deadline: suggestedDeadline });
                      create(true);
                    }
                  }}
                  placeholder="输入任务，按回车添加"
                  onChange={(e) => changeDraft({ text: e.target.value }, false)}
                />
                <button
                  type="button"
                  title={
                    suggestedDeadline
                      ? "识别到截止时间 · " + displayDeadline(suggestedDeadline, now)
                      : "设置日期和备注"
                  }
                  aria-label="设置日期和备注"
                  onClick={() => {
                    const deadline = messageDeadline(text, Date.now(), "draft");
                    if (deadline) changeDraft({ deadline });
                    create(true);
                  }}
                >
                  <CalendarDays size={16} />
                  {suggestedDeadline && (
                    <span className="tt-detected">{displayDeadline(suggestedDeadline, now)}</span>
                  )}
                </button>
                <button type="submit" className="tt-main" disabled={working || !text.trim()}>
                  添加
                </button>
              </form>
            )}
            {message && (
              <div role="status" className="tt-flash">
                <span>{message.text}</span>
                {message.taskId && !viewing && (
                  <button
                    type="button"
                    className="tt-link"
                    disabled={working}
                    onClick={() => {
                      const id = message.taskId!;
                      query("");
                      change("all");
                      from("all");
                      pickRow(id);
                      announce(undefined);
                      // An undated item can be outside the first page.
                      if (!items.some((task) => task.id === id)) {
                        selectedRef.current = id;
                        void refresh(undefined, true);
                      }
                    }}
                  >
                    查看详情
                  </button>
                )}
              </div>
            )}
          </div>
          {undo && (
            <div className="tt-undo" role="status">
              已移除待办
              <button
                type="button"
                disabled={working}
                onClick={() => void refresh({ op: "restore", id: undo.id, revision: String(undo.revision) })}
              >
                <RotateCcw size={13} />
                撤销
              </button>
            </div>
          )}
          {(!!more || page > 0) && (
            <div className="tt-pages">
              <button type="button" disabled={!page} onClick={() => switchPage(page - 1)}>
                上一页
              </button>
              <span>{querying ? "正在读取…" : "第 " + (page + 1) + " 页"}</span>
              <button type="button" disabled={!more} onClick={() => switchPage(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </div>
        {viewing && (
          <div
            className="tt-detail"
            ref={detailRef}
            onKeyDown={(e) => {
              if (
                e.key === "Escape" &&
                !e.defaultPrevented &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229 &&
                !(e.target as HTMLElement).closest("input,textarea,select")
              ) {
                e.preventDefault();
                e.stopPropagation();
                closeDetail();
              }
            }}
            key={newTask ? "create" : settings ? "settings" : item?.id}
          >
            <div className="tt-detail-head">
              <button type="button" className="tt-close" aria-label="关闭详情" onClick={closeDetail}>
                <X size={17} />
              </button>
            </div>
            {newTask ? (
              <form
                onKeyDown={submitTaskShortcut}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!working && text.trim())
                    void refresh({
                      op: "create",
                      requestId,
                      text,
                      ...(draft.notes ? { notes: draft.notes } : {}),
                      ...(draft.deadline ? { deadline: draft.deadline } : {}),
                      ...(draft.criteria ? { criteria: draft.criteria } : {}),
                    });
                }}
              >
                <h3>新建任务</h3>
                <textarea
                  autoFocus
                  aria-label="任务内容"
                  className="tt-title-field"
                  required
                  maxLength={4000}
                  value={text}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === "Escape" && !busy) {
                      e.preventDefault();
                      closeDraft();
                    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                      e.preventDefault();
                      if (!e.repeat && !working && text.trim()) e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  onChange={(e) => edit(e.target.value)}
                  placeholder="要做什么？"
                />
                {data?.unified && (
                  <>
                    <DeadlineFields
                      value={draft.deadline}
                      change={(deadline) => changeDraft({ deadline })}
                      now={now}
                    />
                    {suggestedDeadline && (
                      <button
                        type="button"
                        className="tt-quiet"
                        onClick={() => changeDraft({ deadline: suggestedDeadline })}
                      >
                        使用识别的截止时间 · {displayDeadline(suggestedDeadline, now)}
                      </button>
                    )}
                    <label>
                      备注 <small>不会发给 Agent</small>
                      <textarea
                        className="tt-notes"
                        aria-label="详细备注"
                        maxLength={4000}
                        value={draft.notes}
                        onChange={(e) => changeDraft({ notes: e.target.value })}
                        placeholder="可选，记录背景、链接或检查清单"
                      />
                    </label>
                    <Requirements value={draft.criteria} change={(criteria) => changeDraft({ criteria })} />
                  </>
                )}
                <small role="status">
                  {busy
                    ? "正在保存，可以继续输入。"
                    : blocked
                      ? "草稿暂存于当前面板，恢复后请手动提交。"
                      : "先加入待办，随时可以指派 Agent。"}
                </small>
                <div className="tt-actions">
                  <button type="button" disabled={busy} onClick={closeDraft}>
                    {hasDraft ? "收起草稿" : "取消"}
                  </button>
                  <button
                    className="tt-main"
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    title="添加任务 · Ctrl / ⌘ + Enter"
                    disabled={working || !text.trim()}
                  >
                    添加任务
                  </button>
                </div>
              </form>
            ) : settings && data ? (
              <Channels
                data={data}
                working={working}
                change={(mode) => void refresh({ op: "capture", mode })}
              />
            ) : fields.pending ? (
              fields.failed ? (
                <div role="alert">
                  任务内容暂时不可用。
                  <button
                    type="button"
                    onClick={() => {
                      fields.retry();
                      void refresh(undefined, true);
                    }}
                  >
                    重新读取
                  </button>
                </div>
              ) : (
                <p role="status">正在读取完整任务…</p>
              )
            ) : item?.task_state ? (
              <TaskDetail
                host={host}
                others={others}
                rootId={item.id}
                version={item.version!}
                syncedAt={syncedAt}
                active={active && online}
                blocked={working || !!edits?.has(item.id)}
                open={open}
                openTask={openTask}
                onChanged={() => void refresh(undefined, true)}
                tools={(task) => (task.id === item.id ? meta(item, task.prompt) : null)}
                notes={notes}
                copyResult={(task) => receipt(task.id, task.result!)}
              />
            ) : item ? (
              <>
                {meta(item, item.text)}
                <h3 dir="auto">{item.text}</h3>
                {notes}
                {item.criteria && !edits?.has(item.id) && (
                  <p className="tt-note">验收要求 · {item.criteria}</p>
                )}
                {item.state === "queued" ? (
                  <>
                    <div className="tt-actions tt-actions-start">
                      {data?.unified && (
                        <button
                          className="tt-main"
                          disabled={working || !!edits?.has(item.id)}
                          onClick={() => check(item)}
                        >
                          <Check size={15} />
                          标记完成
                        </button>
                      )}
                      <button
                        type="button"
                        className="tt-quiet"
                        disabled={working || !!edits?.has(item.id)}
                        onClick={() =>
                          void refresh({
                            op: "dismiss",
                            id: item.id,
                            ...(data?.unified ? { revision: String(item.revision ?? 0) } : {}),
                          })
                        }
                      >
                        {item.source === "manual" ? "移除" : "忽略"}
                      </button>
                    </div>
                    <section className="tt-delegate">
                      <h4>指派 Agent</h4>
                      <Assignee
                        key={item.id}
                        bots={data?.bots ?? []}
                        disabled={working || !!edits?.has(item.id)}
                        send={(botId) =>
                          void refresh({
                            op: "dispatch",
                            id: item.id,
                            botId,
                            ...(data?.unified ? { revision: String(item.revision ?? 0) } : {}),
                          })
                        }
                      />
                      {data?.unified && (
                        <button
                          type="button"
                          className="tt-link"
                          disabled={working || !!edits?.has(item.id)}
                          onClick={() =>
                            delegate({
                              hostId: host.id,
                              taskId: item.id,
                              text: item.text,
                              criteria: item.criteria,
                              source: sources[item.source],
                              hub: connection.identity.hubPublicKey!,
                              owner: connection.state.user!.id,
                            })
                          }
                        >
                          交给中枢
                          <ArrowUpRight size={14} />
                        </button>
                      )}
                    </section>
                  </>
                ) : item.checked ? (
                  <div className="tt-actions tt-actions-start">
                    <button disabled={working || !!edits?.has(item.id)} onClick={() => check(item)}>
                      <RotateCcw size={14} />
                      重新打开
                    </button>
                    <span>{item.finished_at && stamp(item.finished_at)} 完成</span>
                  </div>
                ) : (
                  <>
                    <div className="tt-run">
                      {item.bot_name && <TaskAgentBadge name={item.bot_name} />}
                      <strong>{item.bot_name}</strong>
                      <Elapsed item={item} live={active && !blocked} />
                      <span>{item.started_at && stamp(item.started_at)} 开始</span>
                      {item.finished_at && <span>{stamp(item.finished_at)} 回填</span>}
                    </div>
                    <div className="tt-result">
                      <div className="tt-result-head">
                        <strong>
                          {item.state === "done" ? (
                            <CheckCircle2 size={17} />
                          ) : item.state === "failed" || item.state === "review" ? (
                            <AlertCircle size={17} />
                          ) : (
                            <Clock3 size={17} />
                          )}
                          执行结果
                        </strong>
                        {item.result && (
                          <button
                            type="button"
                            className="tt-copy"
                            aria-live="polite"
                            onClick={() => void copyResult(item.id, item.result!)}
                          >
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
                            : item.state === "done"
                              ? "任务已完成，没有返回文字结果。"
                              : item.state === "failed"
                                ? "任务未完成，没有返回失败原因。"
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
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}
const TaskRow = memo(function TaskRow({
  item,
  now,
  selected,
  pick,
  change,
  unsaved,
  disabled,
}: {
  item: Item;
  now: number;
  selected: boolean;
  pick: (id: string) => void;
  change: (item: Item) => void;
  unsaved: boolean;
  disabled: boolean;
}) {
  const checked = item.state === "done";
  const checkable = canCheck(item);
  const description = item.text.split("\n").slice(1).join(" ").trim();
  const title = item.text.split("\n")[0]!;
  return (
    <div className={"tt-line" + (selected ? " tt-current" : "")} data-ended={ended(item)}>
      {checkable ? (
        <label className="tt-check">
          <input
            type="checkbox"
            aria-label={(checked ? "重新打开 " : "标记完成 ") + title}
            checked={checked}
            disabled={disabled}
            onChange={() => change(item)}
          />
        </label>
      ) : (
        <button
          type="button"
          className="tt-indicator"
          title={labelFor(item)}
          aria-label={labelFor(item) + " · " + title}
          onClick={() => pick(item.id)}
        >
          {checked ? (
            <CheckCircle2 size={18} />
          ) : item.state === "active" ? (
            <Clock3 size={17} />
          ) : (
            <AlertCircle size={17} />
          )}
        </button>
      )}
      <button type="button" className="tt-row" aria-pressed={selected} onClick={() => pick(item.id)}>
        <span className="tt-title">
          <strong dir="auto">{title}</strong>
          {unsaved ? (
            <span className="tt-snippet tt-unsaved">有未保存的编辑</span>
          ) : (
            (item.notes || description) && (
              <span className="tt-snippet" dir="auto">
                {item.notes || description}
                {item.more_notes ? "…" : ""}
              </span>
            )
          )}
        </span>
        <span className="tt-info">
          {item.source !== "manual" && <span className="tt-source">{sources[item.source]}</span>}
          {item.bot_name && (
            <span className="tt-owner">
              <TaskAgentBadge name={item.bot_name} />
              <span>{item.bot_name}</span>
            </span>
          )}
          {!checkable && (
            <span className="tt-state" data-state={item.state}>
              {labelFor(item)}
            </span>
          )}
          {item.deadline && <Deadline item={item} now={now} />}
        </span>
      </button>
    </div>
  );
});
