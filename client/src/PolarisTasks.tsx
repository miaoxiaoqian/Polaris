import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AgentCapabilityProfile,
  SuperAgentTask as Task,
  TaskState,
  TaskTransitionRecord,
} from "../../src/superagent/types.js";
import { pollVisible } from "./visible-poll.js";
import { t } from "./i18n.js";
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
  | "id"
  | "title"
  | "state"
  | "risk"
  | "role"
  | "updatedAt"
  | "botName"
  | "targetBotId"
  | "projectId"
  | "version"
>;
type Detail = { task: Task; events: TaskTransitionRecord[]; children: Task[] };
type Action = "approve" | "dispatch" | "cancel" | "pause" | "resume" | "retry" | "accept" | "revise";
type Reply = {
  stopConfirmed?: boolean;
  stopRequested?: boolean;
  queueCancelled?: number;
  task?: Task;
  reason?: string;
  message?: string;
  dispatchError?: string;
  dispatch?: { reason?: string };
};
export type TaskHost = Pick<Host, "id" | "name" | "connection">;
export type TaskFocus = { hostId: string; taskId: string; hub: string; owner: string };
export type InboxGoal = TaskFocus & { text: string; criteria?: string; source: string };
const riskNames = { LOW: "低风险", MEDIUM: "中风险", HIGH: "高风险", CRITICAL: "极高风险" };
const explain = (err: unknown) => (err instanceof Error ? err.message : "请求失败，请检查主机连接");
const updatedTask = () => t("任务已更新，请核对后重新操作。");
function cancellationNotice(task: Task, result: Reply) {
  if (result.stopConfirmed) return t("已取消任务，执行端已确认停止。");
  if (result.stopRequested ?? !!task.conversationId)
    return t("已取消任务，执行端尚未确认停止。请检查原会话。");
  if (result.queueCancelled) return t("已取消任务，未领取的消息已从队列移除。");
  return t("已取消任务。");
}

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
        h.name,
        h.connection.identity.hubPublicKey,
        h.connection.state.user?.id,
        h.bots.map((b) => [b.id, b.online, b.deletedAt]),
      ]),
  );
  const [cache, setCache] = useState<{
    key: string;
    profiles: AgentCapabilityProfile[];
    unavailable: string[];
  }>();
  useEffect(() => {
    if (!active) return;
    return pollVisible(async (signal) => {
      const unavailable: string[] = [];
      const rows = await Promise.all(
        current.current.filter(writableHost).map(async (host) => {
          try {
            const data = await host.connection.superAgentRequest<{ capabilities: AgentCapabilityProfile[] }>(
              "capabilities",
              undefined,
              "GET",
              signal,
            );
            return data.capabilities.map((p) => ({ ...p, hostId: host.id, hostName: host.name }));
          } catch {
            unavailable.push(host.name);
            return [];
          }
        }),
      );
      if (!signal.aborted) setCache({ key, profiles: rows.flat(), unavailable });
    }, 20000);
  }, [active, key]);
  return cache?.key === key ? cache : undefined;
}

// TaskPanel owns the only task list. This component follows one root or a
// selected child; switching rows unmounts it and aborts its previous read.
export function TaskDetail({
  botLabel,
  host,
  others,
  rootId,
  version,
  syncedAt,
  active,
  blocked,
  open,
  openTask,
  onChanged,
  tools,
  copyResult,
  notes,
}: {
  botLabel: (id?: string | null, recorded?: string | null) => string;
  host: TaskHost;
  others: TaskHost[];
  rootId: string;
  version: number;
  syncedAt: number | null;
  active: boolean;
  blocked: boolean;
  open: (id: string) => void;
  openTask: (target: TaskFocus) => void;
  onChanged: () => void;
  notes: ReactNode;
  tools: (task: Task) => ReactNode;
  copyResult: (task: Task) => ReactNode;
}) {
  const { connection } = host;
  const [selected, setSelected] = useState(rootId);
  const [detail, setDetail] = useState<Detail & { epoch: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  // A new delivery can arrive while another device is reviewing the previous one.
  const [feedback, setFeedback] = useState<{ version: number; text: string }>();
  const [epoch, reload] = useState(0);
  const [pending, confirm] = useState<{ action: Action; id: string; version: number }>();
  const task = detail?.task.id === selected ? detail.task : undefined;
  const draft = feedback?.version === task?.version ? feedback?.text : undefined;
  const canReview = task?.state === "completed" && task.acceptanceCriteria != null && !task.userAcceptedAt;
  // A child can advance without changing its parent's version.
  const refresh = selected !== rootId || task?.plan || error ? syncedAt : version;
  useEffect(() => {
    if (!active) return;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    void (async () => {
      try {
        const item = await connection.superAgentRequest<Detail>(
          "tasks/" + encodeURIComponent(selected),
          undefined,
          "GET",
          signal,
        );
        if (signal.aborted) return;
        if (item.task.id !== selected) throw Error("任务回执与选择不符");
        setDetail({ ...item, epoch });
        setError("");
      } catch (e) {
        if (!signal.aborted) setError(explain(e));
      }
    })();
    return () => ctrl.abort();
  }, [active, connection, selected, epoch, refresh]);
  const select = (id: string) => {
    confirm(undefined);
    setNotice(undefined);
    setError("");
    setFeedback(undefined);
    setSelected(id);
  };
  // A write may have succeeded even if its response was lost. Only a read
  // started after that attempt can unlock another decision.
  const locked =
    busy ||
    blocked ||
    !!error ||
    detail?.epoch !== epoch ||
    (selected === rootId && !!task && task.version < version);
  async function act(action: Action) {
    if (!task || locked || (action === "revise" && (!canReview || !draft?.trim()))) return;
    setBusy(true);
    setNotice(undefined);
    confirm(undefined);
    try {
      const result = await connection.superAgentRequest<Reply>(
        `tasks/${encodeURIComponent(task.id)}/${action}`,
        {
          expectedVersion: task.version,
          ...(action === "revise" ? { feedback: draft } : {}),
          ...(action === "approve" ? { autoDispatchAfter: true } : {}),
          ...(action === "retry" ? { confirmSideEffectRetry: true } : {}),
        },
      );
      const confirmed = result.task;
      if (confirmed?.id === task.id && (action === "accept" || action === "revise")) {
        setDetail((current) =>
          current?.task.id === confirmed.id && current.task.version <= confirmed.version
            ? { ...current, task: confirmed }
            : current,
        );
      }
      setFeedback(undefined);
      setNotice({
        id: task.id,
        text:
          action === "accept"
            ? "已验收"
            : action === "revise"
              ? "已保存修改意见，请核对后派发。"
              : action === "cancel"
                ? cancellationNotice(task, result)
                : (result.dispatchError === "task_version_conflict" ? updatedTask() : result.dispatchError) ||
                  result.dispatch?.reason ||
                  result.reason ||
                  result.message ||
                  "主机已收到操作",
      });
    } catch (e) {
      const reason = explain(e);
      setNotice({
        id: task.id,
        text: reason === "task_version_conflict" ? updatedTask() : reason + "。请刷新并核对原任务，避免重复操作。",
      });
    } finally {
      setBusy(false);
      reload((n) => n + 1);
      onChanged();
    }
  }
  const card = (row: Summary) => (
    <button type="button" className="pol-card" key={row.id} onClick={() => select(row.id)}>
      <small>
        {states[row.state]} · {botLabel(row.targetBotId, row.botName) || row.targetBotId || row.role}
      </small>
      <strong>{row.title}</strong>
    </button>
  );
  const button = (action: Action, label: string) =>
    task && (
      <button
        type="button"
        className={["dispatch", "approve", "resume", "retry"].includes(action) ? "sa-btn tt-main" : "sa-btn"}
        disabled={locked}
        onClick={() =>
          action === "dispatch" && task.risk !== "HIGH" && task.risk !== "CRITICAL"
            ? void act(action)
            : confirm({ action, id: task.id, version: task.version })
        }
      >
        {label}
      </button>
    );
  return (
    <article className="pol-detail" key={selected}>
      {error && (
        <p role="alert" className="sa-inline-error">
          读取任务失败 · {error}
        </p>
      )}
      {!task && !error && <p role="status">正在读取任务…</p>}
      {selected !== rootId && (
        <button type="button" className="sa-btn" onClick={() => select(rootId)}>
          返回主任务
        </button>
      )}
      {notice && notice.id === selected && <p role="status">{notice.text}</p>}
      {task && detail && (
        <>
          {tools(task)}
          <h3>{task.title}</h3>
          {task.id === rootId && notes}
          {task.title !== task.prompt && (
            <pre>
              {task.prompt.startsWith(task.title + "\n")
                ? task.prompt.slice(task.title.length).trim()
                : task.prompt}
            </pre>
          )}
          <div className="tt-assigned">
            <span>
              {botLabel(task.targetBotId, task.botName) ||
                connection.state.bots.find((b) => b.id === task.targetBotId)?.name ||
                task.targetBotId ||
                "按能力分配"}
            </span>
            {task.id !== rootId && <span>{states[task.state]}</span>}
            {task.risk !== "LOW" && <b>{riskNames[task.risk]}</b>}
          </div>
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
          {task.state === "queued" && (
            <p className="sa-queued">
              尚未发送给 Agent。满足条件后主机可能自动派发，如需暂缓请点「暂停派发」。
            </p>
          )}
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
                打开执行会话
              </button>
            )}
          </div>
          {pending?.id === task.id &&
            (pending.version !== task.version ? (
              <p>{updatedTask()}</p>
            ) : (
              <div className="pol-confirm">
                <p>
                  {
                    {
                      accept: "验收当前结果",
                      revise: "保存修改意见",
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
                  className="sa-btn tt-main"
                  disabled={locked}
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
            <div className="tt-result">
              <div className="tt-result-head">
                <strong>执行结果</strong>
                {copyResult(task)}
              </div>
              <pre>{task.result}</pre>
            </div>
          )}
          {draft === undefined && feedback?.text.trim() && (
            <details>
              <summary>任务已更新，查看旧版修改意见草稿</summary>
              <pre>{feedback.text}</pre>
              {canReview && (
                <button
                  type="button"
                  className="sa-btn"
                  disabled={locked}
                  onClick={() => setFeedback({ version: task.version, text: feedback.text })}
                >
                  沿用并编辑
                </button>
              )}
            </details>
          )}
          {task.state === "completed" &&
            task.acceptanceCriteria != null &&
            (task.userAcceptedAt ? (
              <p>已验收 · {new Date(task.userAcceptedAt).toLocaleString()}</p>
            ) : draft === undefined ? (
              <div className="pol-tools">
                <button className="sa-btn tt-main" disabled={locked} onClick={() => void act("accept")}>
                  验收通过
                </button>
                <button
                  className="sa-btn"
                  disabled={locked}
                  onClick={() => setFeedback({ version: task.version, text: "" })}
                >
                  要求修改
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act("revise");
                }}
              >
                <textarea
                  autoFocus
                  className="tt-notes"
                  aria-label="修改意见"
                  value={draft}
                  readOnly={busy}
                  maxLength={2000}
                  placeholder="说明还需要改什么"
                  onChange={(e) => setFeedback({ version: task.version, text: e.target.value })}
                />
                <p>保存后回到待处理，确认派发前不会执行。</p>
                <div className="pol-tools">
                  <button className="sa-btn tt-main" disabled={locked || !draft.trim()}>
                    保存修改意见
                  </button>
                  <button className="sa-btn" type="button" onClick={() => setFeedback(undefined)}>
                    取消
                  </button>
                </div>
              </form>
            ))}
          {others.length > 0 && task.state === "completed" && (
            <Handoff
              key={task.id + "-" + task.version}
              source={host}
              others={others}
              task={task}
              openTask={openTask}
              blocked={locked}
            />
          )}
          {task.plan && (
            <>
              <h4>
                子任务 · {detail.children.filter((t) => t.state === "completed").length}/
                {detail.children.length}
              </h4>
              <details>
                <summary>依赖关系</summary>
                {task.plan.subtasks.map((node) => (
                  <p key={node.key}>
                    {node.dependsOn.join(" + ") || "起点"} → {node.key} · {node.title}
                  </p>
                ))}
              </details>
            </>
          )}
          {detail.children.map(card)}
          {task.reviewerTaskId && (
            <button type="button" className="sa-btn" onClick={() => select(task.reviewerTaskId!)}>
              查看复核任务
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
  );
}
