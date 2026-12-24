import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { LocalHostClient } from "./client.js";

export type SuperAgentCliOptions = {
  "project-id"?: string; decompose?: boolean; "independent-review"?: boolean;
  bot?: string; task?: string; text?: string; "text-file"?: string; title?: string; workspace?: string;
  role?: string; state?: string; scope?: string; "request-id"?: string; yes?: boolean; auto?: boolean; "confirm-side-effect"?: boolean;
};

/** Host CLI entry for Polaris SuperAgent. Reuses the authenticated HTTP API so risk/approval/idempotency rules are identical. */
export async function runSuperAgentCommand(
  client: Pick<LocalHostClient, "request">,
  command: string | undefined,
  argument: string | undefined,
  options: SuperAgentCliOptions,
  receipt?: (id: string) => void,
): Promise<unknown> {
  const taskId = argument ?? options.task;
  const taskRoute = (suffix = "") => {
    if (!taskId || !/^[A-Za-z0-9_-]{1,200}$/.test(taskId)) throw new Error("该操作需要 --task ID（或位置参数 TASK_ID），且 ID 只能包含字母、数字、下划线和连字符。");
    return `/api/superagent/tasks/${encodeURIComponent(taskId)}${suffix}`;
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
      return client.request("/api/superagent/memories?scope=project&scopeId="+encodeURIComponent(options["project-id"]));
    case "list": {
      const q = options.state ? `?state=${encodeURIComponent(options.state)}` : "";
      return client.request(`/api/superagent/tasks${q}`);
    }
    case "detail":
      return client.request(taskRoute());
    case "create": {
      const text = options.text ?? (options["text-file"] ? await readFile(options["text-file"], "utf8") : undefined);
      if (!text?.trim()) throw new Error("superagent create 需要 --text 文本或 --text-file 路径。");
      const requestId = options["request-id"] ?? randomUUID();
      receipt?.(requestId);
      return client.request("/api/superagent/tasks", "POST", {
        requestId, prompt: text, ...(options.title ? { title: options.title } : {}),
        ...(options.bot ? { targetBotId: options.bot } : {}),
        ...(options.workspace ? { workspacePath: options.workspace } : {}),
        ...(options.role ? { role: options.role } : {}),
        ...(options["project-id"] ? {projectId:options["project-id"]} : {}),
        ...(options.decompose ? {decompose:true} : {}),
        ...(options["independent-review"] ? {independentReview:true} : {}),
        autoStart: Boolean(options.auto && options.yes),
      });
    }
    case "dispatch":
      return client.request(taskRoute("/dispatch"), "POST", {
        ...(options["request-id"] ? { dispatchRequestId: options["request-id"] } : {}),
        ...(options["confirm-side-effect"] && options.yes ? { confirmSideEffectRetry: true } : {}),
      });
    case "approve":
      return client.request(taskRoute("/approve"), "POST", options.auto ? {} : { autoDispatchAfter: false });
    case "pause": {
      const scope = options.scope ?? "auto";
      if (!["auto", "dispatch", "execution"].includes(scope)) throw new Error("--scope 仅支持 auto、dispatch 或 execution。");
      return client.request(taskRoute("/pause"), "POST", { scope });
    }
    case "resume":
      return client.request(taskRoute("/resume"), "POST", { autoStart: Boolean(options.auto && options.yes) });
    case "cancel":
      return client.request(taskRoute("/cancel"), "POST", {});
    case "retry":
      if (!options.yes) throw new Error("superagent retry 需要 --yes 确认重新执行；若上次外部副作用不确定还需 --confirm-side-effect --yes。");
      return client.request(taskRoute("/retry"), "POST", { confirmSideEffectRetry: Boolean(options["confirm-side-effect"]), autoStart: Boolean(options.auto) });
    case "reconcile":
      return client.request("/api/superagent/reconcile", "POST", {});
    case "export":
      return client.request("/api/superagent/export");
    default:
      throw new Error("请使用 superagent overview|capabilities|projects|memories|list|detail|create|dispatch|approve|pause|resume|cancel|retry|reconcile|export。");
  }
}
