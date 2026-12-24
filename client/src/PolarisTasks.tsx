import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentCapabilityProfile,
  SuperAgentTask as Task,
  TaskState,
  TaskTransitionRecord,
} from "../../src/superagent/types.js";
import { Handoff } from "./PolarisContext.js";
import { writableHost, type SuperAgentHostSource as Host } from "./superagent-store.js";

export const states: Record<TaskState, string> = {
  draft: "草稿",
  pending: "待派发",
  analyzing: "分析中",
  planning: "规划中",
  awaiting_approval: "待审批",
  queued: "排队中",
  dispatching: "派发中",
  accepted: "主机已受理",
  running: "执行中",
  waiting_input: "等待输入",
  reviewing: "复核中",
  retrying: "重试中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  paused: "已暂停",
  needs_attention: "待核实",
};

type Summary = Pick<
  Task,
  "id" | "title" | "state" | "risk" | "role" | "updatedAt" | "botName" | "targetBotId" | "projectId" | "version"
>;
type Detail = { task: Task; events: TaskTransitionRecord[]; children: Task[] };
type Action = "approve" | "dispatch" | "cancel" | "pause" | "resume" | "retry";
type Reply = {
  stopConfirmed?: boolean;
  task?: Task;
  reason?: string;
  message?: string;
  dispatchError?: string;
  dispatch?: { reason?: string };
};
type Focus = { hostId: string; taskId: string };
const priority = (s: TaskState) =>
  ["awaiting_approval", "needs_attention", "waiting_input", "failed", "pending"].includes(s)
    ? 0
    : ["completed", "cancelled"].includes(s)
      ? 2
      : 1;
const columns = ["待处理", "进行中", "已结束"];
const explain = (err: unknown) => (err instanceof Error ? err.message : "请求失败，请检查主机连接");

// Host IDs are client-local. A profile returned by a remote API must be mapped
// to the connection that provided it, never to a similarly named host.
export function useProfiles(hosts: Host[], active: boolean) {
  const current = useRef(hosts);
  current.current = hosts;
  const key = JSON.stringify(
    hosts
      .filter(writableHost)
      .map((h) => [
        h.id,
        h.connection.identity.hubPublicKey,
        h.connection.state.user?.id,
        h.bots.map((b) => [b.id, b.online, b.deletedAt]),
      ]),
  );
  const [cache, setCache] = useState<{ key: string; profiles: AgentCapabilityProfile[]; unavailable: string[] }>();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (document.hidden) {
        timer = setTimeout(refresh, 20000);
        return;
      }
      const unavailable: string[] = [];
      const rows = await Promise.all(
        current.current.filter(writableHost).map(async (host) => {
          try {
            const data = await host.connection.superAgentRequest<{ capabilities: AgentCapabilityProfile[] }>(
              "capabilities",
              undefined,
              "GET",
              controller.signal,
            );
            return data.capabilities.map((p) => ({ ...p, hostId: host.id, hostName: host.name }));
          } catch {
            unavailable.push(host.name);
            return [];
          }
        }),
      );
      if (!controller.signal.aborted) {
        setCache({ key, profiles: rows.flat(), unavailable });
        timer = setTimeout(refresh, 20000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, key]);
  return cache?.key === key ? cache : undefined;
}

export function PolarisTasks({
  hosts,
  focus,
  open,
}: {
  hosts: Host[];
  focus?: Focus;
  open: (host: string, conversation: string) => void;
}) {
  const [pick, setPick] = useState(focus?.hostId ?? "");
  useEffect(() => setPick(focus?.hostId ?? ""), [focus]);
  const ready = hosts.filter(writableHost);
  const host = pick ? ready.find((h) => h.id === pick) : ready[0];
  return (
    <section className="pol-tasks" aria-label="主机任务">
      {(ready.length > 1 || !host) && (
        <div className="pol-tools">
          <strong>查看主机</strong>
          <select aria-label="任务主机" value={host?.id ?? ""} onChange={(e) => setPick(e.target.value)}>
            {!host && <option value="">选择在线主机</option>}
            {ready.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {host ? (
        <TaskBrowser
          key={JSON.stringify([host.id, host.connection.identity.hubPublicKey, host.connection.state.user?.id])}
          others={ready.filter(
            (h) =>
              h.connection.identity.hubPublicKey &&
              h.connection.identity.hubPublicKey !== host.connection.identity.hubPublicKey,
          )}
          host={host}
          focus={focus?.hostId === host.id ? focus : undefined}
          open={(id) => open(host.id, id)}
        />
      ) : (
        <p className="sa-queue-empty">请连接有管理权限的主机。离线期间不会自动改派。</p>
      )}
    </section>
  );
}

function TaskBrowser({
  host,
  others,
  focus,
  open,
}: {
  host: Host;
  others: Host[];
  focus?: Focus;
  open: (id: string) => void;
}) {
  const [rows, setRows] = useState<Summary[]>([]);
  const [selected, setSelected] = useState(focus?.taskId);
  const [detail, setDetail] = useState<Detail>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [board, setBoard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [epoch, reload] = useState(0);
  const [pending, confirm] = useState<{ action: Action; id: string; version: number }>();
  const { connection } = host;
  useEffect(() => {
    if (focus) {
      setNotice("");
      confirm(undefined);
      setSelected(focus.taskId);
      setQuery("");
      setFilter("");
      reload((n) => n + 1);
    }
  }, [focus]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (document.hidden) {
        timer = setTimeout(load, 8000);
        return;
      }
      try {
        const [list, item] = await Promise.all([
          connection.superAgentRequest<{ tasks: Summary[] }>(
            "tasks?compact=1&limit=300" +
              (filter ? "&state=" + filter : "") +
              (query ? "&query=" + encodeURIComponent(query) : ""),
            undefined,
            "GET",
            signal,
          ),
          selected
            ? connection.superAgentRequest<Detail>(
                "tasks/" + encodeURIComponent(selected),
                undefined,
                "GET",
                signal,
              )
            : undefined,
        ]);
        if (signal.aborted) return;
        setRows(list.tasks);
        setDetail(item);
        setError("");
        if (!selected && list.tasks.length) setSelected(list.tasks[0].id);
      } catch (e) {
        if (!signal.aborted) setError(explain(e));
      } finally {
        if (!signal.aborted) timer = setTimeout(load, 8000);
      }
    }
    timer = setTimeout(load, query ? 240 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [connection, selected, epoch, filter, query]);
  const task = detail && detail.task.id === selected ? detail.task : undefined;
  const botNames = useMemo(() => new Map(host.bots.map((b) => [b.id, b.name])), [host.bots]);
  const sorted = useMemo(
    () => [...rows].sort((a, b) => priority(a.state) - priority(b.state) || b.updatedAt - a.updatedAt),
    [rows],
  );
  const select = (id?: string) => {
    confirm(undefined);
    setSelected(id);
    setNotice("");
  };
  async function act(action: Action) {
    if (!task || busy || error) return;
    setBusy(true);
    setNotice("");
    confirm(undefined);
    try {
      const result = await connection.superAgentRequest<Reply>(`tasks/${encodeURIComponent(task.id)}/${action}`, {
        expectedVersion: task.version,
        ...(action === "approve" ? { autoDispatchAfter: true } : {}),
        ...(action === "retry" ? { confirmSideEffectRetry: true } : {}),
      });
      setNotice(
        action === "cancel" && task.conversationId && !result.stopConfirmed
          ? "已取消任务，执行端尚未确认停止。请检查原会话。"
          : result.dispatchError || result.dispatch?.reason || result.reason || result.message || "主机已收到操作",
      );
    } catch (e) {
      setNotice(explain(e) + "。请刷新并核对原任务，避免重复操作。");
    } finally {
      setBusy(false);
      reload((n) => n + 1);
    }
  }
  const card = (row: Summary) => (
    <button
      type="button"
      className="pol-card"
      key={row.id}
      aria-pressed={row.id === selected}
      onClick={() => select(row.id)}
    >
      <small
        className={priority(row.state) === 0 ? "pol-alert" : priority(row.state) === 1 ? "pol-live" : undefined}
      >
        {states[row.state]} · {row.risk}
      </small>
      <strong>{row.title}</strong>
      <small>
        {row.botName || botNames.get(row.targetBotId ?? "") || row.role} ·{" "}
        {new Date(row.updatedAt).toLocaleString()}
      </small>
    </button>
  );
  const button = (action: Action, label: string) =>
    task && (
      <button
        type="button"
        className="sa-btn"
        disabled={busy || !!error}
        onClick={() => confirm({ action, id: task.id, version: task.version })}
      >
        {label}
      </button>
    );
  return (
    <>
      <div className="pol-tools">
        <input
          type="search"
          placeholder="搜索标题或任务原文"
          aria-label="搜索主机任务"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            select();
          }}
        />
        <select
          value={filter}
          aria-label="任务状态"
          onChange={(e) => {
            setFilter(e.target.value);
            select();
          }}
        >
          <option value="">所有状态</option>
          {Object.entries(states).map(([id, name]) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </select>
        <button className="sa-btn" type="button" onClick={() => setBoard(!board)}>
          {board ? "列表" : "看板"}
        </button>
        <button className="sa-btn" type="button" onClick={() => reload((n) => n + 1)}>
          刷新
        </button>
        <small className="pol-count">{rows.length === 300 ? "最近 300 项" : rows.length + " 项"}</small>
      </div>
      {error && (
        <p role="alert" className="sa-inline-error">
          主机同步失败 · {error}
        </p>
      )}
      <div className={"pol-grid" + (board ? " board" : "")}>
        <div className="pol-list">
          {!sorted.length ? (
            <p>暂无匹配任务</p>
          ) : board ? (
            columns.map((name, index) => (
              <section key={name}>
                <h4>{name}</h4>
                {sorted.filter((t) => priority(t.state) === index).map(card)}
              </section>
            ))
          ) : (
            sorted.map(card)
          )}
        </div>
        <article className="pol-detail" key={task?.id}>
          {!task && !error && (
            <div className="pol-empty">
              <strong>{selected ? "正在读取主机回执…" : "从一个目标开始"}</strong>
              {!selected && <p>上方输入任务，核对主机和智能体。提交后可在这里查看审批、执行记录与复核结果。</p>}
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
          {task && detail && (
            <>
              <small>
                {states[task.state]} · {task.risk} · {host.name} /{" "}
                {task.botName ||
                  host.bots.find((b) => b.id === task.targetBotId)?.name ||
                  task.targetBotId ||
                  "按能力分配"}
              </small>
              <h3>{task.title}</h3>
              {task.title !== task.prompt && <pre>{task.prompt}</pre>}
              {task.handoff && (
                <section>
                  <h4>来自 {task.handoff.sourceHostName} 的交接材料 · 仅供核对</h4>
                  <pre>{task.handoff.summary}</pre>
                  {task.handoff.diffText && <pre>{task.handoff.diffText}</pre>}
                </section>
              )}
              {task.workspacePath && <p>工作目录 · {task.workspacePath}</p>}
              {task.riskFactors.map((f, i) => (
                <p key={i}>{f.split(":").slice(2).join(":") || f}</p>
              ))}
              {task.capabilityLimits.map((f, i) => (
                <p key={i}>{f}</p>
              ))}
              {task.error && <p className="sa-inline-error">{task.error}</p>}
              <div className="pol-tools">
                {task.state === "awaiting_approval" && button("approve", "审批并派发")}
                {["pending", "planning", "queued"].includes(task.state) && button("dispatch", "派发")}
                {["pending", "queued", "awaiting_approval"].includes(task.state) && button("pause", "暂停派发")}
                {task.state === "paused" && button("resume", "恢复")}
                {["failed", "needs_attention"].includes(task.state) && button("retry", "核实后重试")}
                {!["cancelled", "completed", "failed"].includes(task.state) && button("cancel", "取消任务")}
                {task.conversationId && (
                  <button className="sa-btn" type="button" onClick={() => open(task.conversationId!)}>
                    打开会话
                  </button>
                )}
              </div>
              {pending?.id === task.id &&
                (pending.version !== task.version ? (
                  <p>任务已更新，请核对后重新操作。</p>
                ) : (
                  <div className="pol-confirm">
                    <p>
                      {
                        {
                          approve: "批准上述任务及目标，允许主机派发。",
                          dispatch: "将按当前任务内容请求派发。",
                          pause: "仅暂停后续派发。",
                          resume: "恢复后任务可能立即执行。",
                          retry: "请先核实此前执行结果。重试可能重复修改文件或产生费用。",
                          cancel: "取消无法撤销已经发生的操作。",
                        }[pending.action]
                      }
                    </p>
                    <button
                      type="button"
                      className="sa-btn primary"
                      disabled={busy || !!error}
                      onClick={() => void act(pending.action)}
                    >
                      已核对，确认操作
                    </button>
                    <button type="button" className="sa-btn" onClick={() => confirm(undefined)}>
                      返回
                    </button>
                  </div>
                ))}
              {task.deliverables.length > 0 && (
                <details>
                  <summary>交付物 · {task.deliverables.length}</summary>
                  {task.deliverables.map((a) => (
                    <p key={a.id}>
                      {a.title} · {a.kind}
                      <br />
                      {a.uri || (a.text !== task.result ? a.text : "")}
                    </p>
                  ))}
                </details>
              )}
              {task.result && (
                <>
                  <h4>执行结果</h4>
                  <pre>{task.result}</pre>
                </>
              )}
              {others.length > 0 && task.state === "completed" && (
                <Handoff source={host} others={others} task={task} />
              )}
              {task.plan && (
                <>
                  <h4>依赖关系</h4>
                  {task.plan.subtasks.map((node) => (
                    <p key={node.key}>
                      {node.dependsOn.join(" + ") || "起点"} → {node.key} · {node.title}
                    </p>
                  ))}
                </>
              )}
              {detail.children.map(card)}
              {task.reviewerTaskId && (
                <button type="button" className="sa-btn" onClick={() => select(task.reviewerTaskId!)}>
                  查看复核任务
                </button>
              )}
              {task.parentId && (
                <button type="button" className="sa-btn" onClick={() => select(task.parentId!)}>
                  返回父任务
                </button>
              )}
              <details>
                <summary>执行时间线 · {detail.events.length}</summary>
                {detail.events.map((ev) => (
                  <p className="pol-log" key={ev.id}>
                    <small>
                      {new Date(ev.at).toLocaleString()} · {states[ev.toState]}
                    </small>
                    <br />
                    {ev.reason}
                  </p>
                ))}
              </details>
            </>
          )}
        </article>
      </div>
    </>
  );
}
