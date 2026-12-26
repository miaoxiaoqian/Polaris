import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dayBounds, validDeadline } from "../task-deadline.js";
import { checklistEntries, checklistProgress } from "../task-checklist.js";
import type { LocalHostClient } from "./client.js";

export type SuperAgentCliOptions = {
  criteria?: string;
  notes?: string;
  due?: string;
  "expected-version"?: string;
  revision?: string;
  item?: string;
  done?: string;
  match?: string;
  page?: string;
  source?: string;
  category?: string;
  mode?: string;
  message?: string;
  conversation?: string;
  "project-id"?: string;
  decompose?: boolean;
  "independent-review"?: boolean;
  bot?: string;
  task?: string;
  text?: string;
  "text-file"?: string;
  title?: string;
  workspace?: string;
  role?: string;
  state?: string;
  scope?: string;
  "request-id"?: string;
  yes?: boolean;
  auto?: boolean;
  "confirm-side-effect"?: boolean;
};

export function superAgentFlags(command?: string): string[] {
  switch (command) {
    case "inbox":
      return ["match", "state", "page", "source", "category"];
    case "todo":
      return ["text", "text-file", "criteria", "due", "notes", "category", "request-id"];
    case "chat":
      return ["conversation", "message"];
    case "item":
      return ["task"];
    case "checklist":
      return ["task", "revision", "item", "done"];
    case "edit":
      return ["task", "revision", "text", "text-file", "due", "notes", "criteria", "category"];
    case "check":
    case "reopen":
    case "restore":
      return ["task", "revision"];
    case "dismiss":
      return ["task", "revision", "yes"];
    case "assign":
      return ["task", "revision", "bot", "yes"];
    case "capture":
      return ["mode"];
    case "accept":
      return ["task", "expected-version"];
    case "revise":
      return ["task", "expected-version", "text", "text-file"];
    default:
      return [
        "project-id",
        "decompose",
        "independent-review",
        "bot",
        "task",
        "text",
        "text-file",
        "title",
        "workspace",
        "role",
        "state",
        "scope",
        "request-id",
        "yes",
        "auto",
        "confirm-side-effect",
        ...(["dispatch", "approve", "pause", "resume", "cancel", "retry"].includes(command ?? "") ? ["expected-version"] : []),
        ...(command === "create" ? ["criteria"] : []),
      ];
  }
}

function categoryName(value?: string) {
  if (value === undefined) return undefined;
  const name = value.trim();
  if (name.length > 32 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    throw new Error("--category 最多 32 个 UTF-16 码元，不能包含换行或控制字符。");
  return name;
}

/** Host CLI entry for Polaris SuperAgent. Reuses the authenticated HTTP API so risk/approval/idempotency rules are identical. */
export async function runSuperAgentCommand(
  client: Pick<LocalHostClient, "request">,
  command: string | undefined,
  argument: string | undefined,
  options: SuperAgentCliOptions,
  receipt?: (id: string) => void,
): Promise<unknown> {
  const taskId = argument ?? options.task;
  const category = categoryName(options.category);
  const requiredId = () => {
    if (!taskId || !/^[A-Za-z0-9_-]{1,200}$/.test(taskId))
      throw new Error(
        "该操作需要 --task ID（或位置参数 TASK_ID），且 ID 只能包含字母、数字、下划线和连字符。",
      );
    return taskId;
  };
  const taskRoute = (suffix = "") => "/api/superagent/tasks/" + encodeURIComponent(requiredId()) + suffix;
  // Only a version read by the caller identifies the revision they reviewed.
  // Fetching a fresh version here would silently approve intervening edits.
  const version = options["expected-version"];
  if (version !== undefined || command === "accept" || command === "revise") {
    if (!version || !/^\d+$/u.test(version) || !Number.isSafeInteger(Number(version)) || Number(version) < 1)
      throw new Error("请根据 superagent detail 返回的 version 填写 --expected-version。");
  }
  const taskAction = (body: Record<string, unknown> = {}) =>
    client.request(taskRoute("/" + command), "POST", {
      ...body,
      ...(version === undefined ? {} : { expectedVersion: Number(version) }),
    });
  const readText = async () => {
    if (options.text !== undefined && options["text-file"] !== undefined)
      throw new Error("请只使用 --text 或 --text-file 中的一项。");
    const text =
      options.text ?? (options["text-file"] ? await readFile(options["text-file"], "utf8") : undefined);
    if (!text?.trim()) throw new Error("需要 --text 文本或 --text-file 路径。");
    return text;
  };
  const issueId = () => {
    const requestId = options["request-id"] ?? randomUUID();
    receipt?.(requestId);
    return requestId;
  };
  const change = (body: Record<string, unknown>) =>
    client.request("/api/task-panel?view=unified", "POST", body);
  const details = () =>
    client.request<{ notes: string; deadline: string; revision: number }>(
      "/api/task-panel?item=" + encodeURIComponent(requiredId()),
    );
  const revision = () => {
    if (!options.revision || !/^\d{1,15}$/.test(options.revision))
      throw new Error("先运行 superagent item ID，按查询结果填写 --revision。");
    return options.revision;
  };
  const due = () => {
    if (options.due && !validDeadline(options.due))
      throw new Error("--due 请填写有效日期 YYYY-MM-DD 或 UTC 时间 YYYY-MM-DDTHH:mm:ss.sssZ。");
    return options.due;
  };
  switch (command) {
    case undefined:
    case "overview":
      return client.request("/api/superagent/overview");
    case "capabilities":
      return client.request("/api/superagent/capabilities");
    case "projects":
      return client.request("/api/superagent/projects");
    case "memories":
      if (!options["project-id"]) throw new Error("请指定 --project-id");
      return client.request(
        "/api/superagent/memories?scope=project&scopeId=" + encodeURIComponent(options["project-id"]),
      );
    case "list": {
      const q = options.state ? `?state=${encodeURIComponent(options.state)}` : "";
      return client.request(`/api/superagent/tasks${q}`);
    }
    case "detail":
      return client.request(taskRoute());
    case "inbox": {
      const q = new URLSearchParams({ view: "unified", ...dayBounds() });
      if (options.match) q.set("q", options.match);
      if (options.state) {
        if (!["all", "today", "overdue", "review", "todo", "active", "closed"].includes(options.state))
          throw new Error("--state 仅支持 all、today、overdue、review、todo、active 或 closed。");
        q.set("filter", options.state);
      }
      if (options.source) {
        if (
          !["all", "manual", "chat", "feishu", "tasklist", "weixin", "superagent", "handoff"].includes(
            options.source,
          )
        )
          throw new Error("--source 指定的来源无效。");
        q.set("source", options.source);
      }
      if (category !== undefined) q.set("category", category);
      if (options.page !== undefined) {
        if (!/^[1-9]\d{0,5}$/.test(options.page)) throw new Error("--page 从 1 开始。");
        q.set("page", String(Number(options.page) - 1));
      }
      const result = await client.request<{ categories?: unknown; overdueFilter?: boolean; reviewFilter?: boolean }>(
        "/api/task-panel?" + q,
      );
      // Older hosts ignore unknown query parameters and return the unfiltered page.
      if (options.state === "overdue" && !result.overdueFilter)
        throw new Error("当前主机不支持逾期筛选，请升级主机后重试。");
      if (options.state === "review" && result.reviewFilter !== true)
        throw new Error("当前主机不支持待确认筛选，请升级主机后重试。");
      if (
        category !== undefined &&
        (!Array.isArray(result?.categories) || !result.categories.every((name) => typeof name === "string"))
      )
        throw new Error("当前主机不支持 --category 分类筛选，请升级主机后重试。");
      return result;
    }
    case "item":
      return details();
    case "checklist": {
      const id = requiredId();
      if (options.item === undefined && options.done === undefined && options.revision === undefined) {
        const saved = await details();
        const entries = checklistEntries(saved.notes);
        const items = entries.map(({ text, done }, i) => ({ item: i + 1, text, done }));
        return { id, revision: saved.revision, ...checklistProgress(entries), items };
      }
      if (!/^[1-9]\d{0,14}$/.test(options.item ?? "") || (options.done !== "yes" && options.done !== "no"))
        throw new Error("请按清单序号填写 --item N、--done yes|no 和 --revision N。");
      return client.request("/api/task-panel/checklist", "POST", {
        id, revision: Number(revision()), item: Number(options.item), done: options.done === "yes",
      });
    }
    case "todo": {
      const text = await readText();
      const deadline = due();
      return change({
        op: "create",
        text,
        requestId: issueId(),
        criteria: options.criteria,
        notes: options.notes,
        ...(category === undefined ? {} : { category }),
        deadline,
      });
    }
    case "chat":
      if (!options.message || !options.conversation) throw new Error("请指定 --message 和 --conversation。");
      return change({ op: "chat", messageId: options.message, conversationId: options.conversation });
    case "edit": {
      const id = requiredId(),
        rev = revision(),
        deadline = due();
      const text =
        options.text !== undefined || options["text-file"] !== undefined ? await readText() : undefined;
      if (
        text === undefined &&
        options.notes === undefined &&
        deadline === undefined &&
        category === undefined &&
        options.criteria === undefined
      )
        throw new Error("请指定 --text、--notes、--due、--criteria 或 --category。");
      const saved = await details();
      if (String(saved.revision) !== rev) throw new Error("任务已更新，请重新读取 --revision 并核对内容。");
      return change({
        op: "update",
        id,
        revision: rev,
        text,
        criteria: options.criteria,
        notes: options.notes ?? saved.notes,
        ...(category === undefined ? {} : { category }),
        deadline: deadline ?? saved.deadline,
      });
    }
    case "check":
    case "reopen":
      return change({
        op: "check",
        id: requiredId(),
        revision: revision(),
        done: command === "check" ? "yes" : "no",
      });
    case "restore":
      return change({ op: "restore", id: requiredId(), revision: revision() });
    case "dismiss":
      if (!options.yes) throw new Error("请使用 --yes 确认移除待办。");
      return change({ op: "dismiss", id: requiredId(), revision: revision() });
    case "assign":
      if (!options.bot || !options.yes) throw new Error("请指定 --bot 和 --yes 确认派发。");
      return change({ op: "dispatch", id: requiredId(), revision: revision(), botId: options.bot });
    case "capture":
      if (!["requests", "marked"].includes(options.mode ?? ""))
        throw new Error("--mode 仅支持 requests 或 marked。");
      return change({ op: "capture", mode: options.mode });
    case "accept":
      return taskAction();
    case "revise":
      return taskAction({ feedback: await readText() });
    case "create": {
      const text = await readText();
      const requestId = issueId();
      return client.request("/api/superagent/tasks", "POST", {
        requestId,
        prompt: text,
        ...(options.criteria !== undefined ? { acceptanceCriteria: options.criteria } : {}),
        ...(options.title ? { title: options.title } : {}),
        ...(options.bot ? { targetBotId: options.bot } : {}),
        ...(options.workspace ? { workspacePath: options.workspace } : {}),
        ...(options.role ? { role: options.role } : {}),
        ...(options["project-id"] ? { projectId: options["project-id"] } : {}),
        ...(options.decompose ? { decompose: true } : {}),
        ...(options["independent-review"] ? { independentReview: true } : {}),
        autoStart: Boolean(options.auto && options.yes),
      });
    }
    case "dispatch":
      return taskAction({
        ...(options["request-id"] ? { dispatchRequestId: options["request-id"] } : {}),
        ...(options["confirm-side-effect"] && options.yes ? { confirmSideEffectRetry: true } : {}),
      });
    case "approve":
      return taskAction(options.auto ? {} : { autoDispatchAfter: false });
    case "pause": {
      const scope = options.scope ?? "auto";
      if (!["auto", "dispatch", "execution"].includes(scope))
        throw new Error("--scope 仅支持 auto、dispatch 或 execution。");
      return taskAction({ scope });
    }
    case "resume":
      return taskAction({
        autoStart: Boolean(options.auto && options.yes),
      });
    case "cancel":
      return taskAction();
    case "retry":
      if (!options.yes)
        throw new Error(
          "superagent retry 需要 --yes 确认重新执行；若上次外部副作用不确定还需 --confirm-side-effect --yes。",
        );
      return taskAction({
        confirmSideEffectRetry: Boolean(options["confirm-side-effect"]),
        autoStart: Boolean(options.auto),
      });
    case "reconcile":
      return client.request("/api/superagent/reconcile", "POST", {});
    case "export":
      return client.request("/api/superagent/export");
    default:
      throw new Error(
        "请使用 superagent inbox|todo|item|checklist|edit|chat|check|reopen|dismiss|restore|assign|capture|overview|capabilities|projects|memories|list|detail|create|dispatch|approve|pause|resume|cancel|retry|accept|revise|reconcile|export。",
      );
  }
}
