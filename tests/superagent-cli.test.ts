import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { runHostCli } from "../src/host-cli/cli.js";
import { LocalHostClient } from "../src/host-cli/client.js";
import { initializeHost } from "../src/host-cli/setup.js";
import { runSuperAgentCommand, superAgentFlags } from "../src/host-cli/superagent.js";
import { startHubControl } from "../src/hub/service.js";
import { HubServer } from "../src/hub/server.js";
import { localDay } from "../src/task-deadline.js";
import { removeTempRoot } from "./helpers/temp-files.js";

async function withOwnerCli(run: (hub: HubServer, client: LocalHostClient, cli: (...args: string[]) => Promise<any>) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "polaris-todo-cli-"));
  await initializeHost(root, "Polaris CLI fixture");
  const hub = await HubServer.start({ stateDir: root, host: "127.0.0.1", port: 0 });
  let stopControl: (() => Promise<void>) | undefined, client: LocalHostClient | undefined;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    stopControl = await startHubControl(
      root,
      {
        running: true,
        pid: process.pid,
        url: hub.url,
        instanceUrl: hub.instanceUrl,
        publicKey: hub.auth.publicKey,
      },
      () => {},
      {
        enrollController: (value) => hub.enrollLocalController(value),
      },
    );
    client = await LocalHostClient.connect(root, { enroll: true });
    const cli = async (...args: string[]) => {
      log.mockClear();
      await runHostCli(["superagent", ...args, "--state-dir", root, "--json"]);
      return JSON.parse(log.mock.calls.at(-1)![0] as string);
    };
    await run(hub, client, cli);
  } finally {
    log.mockRestore();
    err.mockRestore();
    client?.close();
    await stopControl?.();
    await hub.close();
    await removeTempRoot(root);
  }
}

it("keeps a paired owner's CLI, todo list and agent workflow on the same record", () =>
  withOwnerCli(async (_hub, client, cli) => {
    const requestId = randomUUID();
    const create = ["todo", "--text", "整理会议纪要", "--criteria", "附行动清单", "--request-id", requestId];
    const id = (await cli(...create)).createdId;
    expect(id).toBeTruthy();
    expect((await cli(...create)).createdId).toBe(id);
    expect(await cli("item", id)).toMatchObject({
      text: "整理会议纪要",
      criteria: "附行动清单",
      revision: 0,
      deadline: "",
      notes: "",
    });
    const memo = "本机备注".repeat(80);
    await cli("edit", id, "--revision", "0", "--notes", memo);
    const today = localDay(new Date());
    await cli("edit", id, "--revision", "1", "--due", today);
    expect(await cli("item", id)).toMatchObject({ notes: memo, revision: 2, deadline: today });
    await expect(cli("edit", id, "--revision", "1", "--notes", "旧页面")).rejects.toThrow(/revision/);
    await expect(cli("assign", id, "--bot", "worker", "--revision", "2")).rejects.toThrow(/--yes/);
    const filtered = await cli(
      "inbox",
      "--state",
      "today",
      "--match",
      "行动清单",
      "--source",
      "manual",
      "--page",
      "1",
    );
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({ id, revision: 2, more_notes: 1 });
    await cli("check", id, "--revision", "2");
    expect((await cli("inbox", "--state", "today")).items).toHaveLength(0);
    const checked = (await cli("item", id)).revision;
    await cli("reopen", id, "--revision", String(checked));
    expect((await cli("inbox", "--state", "todo")).items[0].id).toBe(id);
    expect((await cli("capture", "--mode", "requests")).capture).toBe("requests");
    expect((await cli("capture", "--mode", "marked")).capture).toBe("marked");
    expect((await client.request<{ items: unknown[] }>("/api/task-panel?view=unified")).items).toHaveLength(
      1,
    );
    await expect(cli("todo", "--text", "示例", "--bot", "worker")).rejects.toThrow();
    await expect(cli("inbox", "--state", "unknown")).rejects.toThrow();
    await expect(cli("edit", id, "--revision", "0", "--due", "2030-02-29")).rejects.toThrow(/--due/);
    await expect(cli("revise", id, "--text", "补充链接")).rejects.toThrow(/expected-version/);
    await expect(cli("check", id)).rejects.toThrow(/revision/);
    const rev = String((await cli("item", id)).revision);
    const { dismissed } = await cli("dismiss", id, "--revision", rev, "--yes");
    expect((await cli("inbox")).items).toHaveLength(0);
    await expect(cli("item", id)).rejects.toThrow();
    await cli("restore", id, "--revision", String(dismissed.revision));
    expect(await cli("item", id)).toMatchObject({ notes: memo, deadline: today });
    await expect(cli("restore", id, "--revision", String(dismissed.revision))).rejects.toThrow();

    const category = "设计 & C++";
    const second = await cli("todo", "--text", "核对原型", "--category", ` ${category} `);
    expect((await cli("inbox")).items).toHaveLength(2);
    expect((await cli("inbox", "--category", "")).items).toMatchObject([{ id }]);
    const design = await cli("inbox", "--source", "manual", "--category", category);
    expect(design.categories).toEqual([category]);
    expect(design.items).toMatchObject([{ id: second.createdId, category }]);
    const edit = async (...args: string[]) => {
      const { revision } = await cli("item", id);
      await cli("edit", id, "--revision", String(revision), ...args);
      return cli("item", id);
    };
    expect(await edit("--category", "跟进")).toMatchObject({ category: "跟进", notes: memo, deadline: today });
    expect(await edit("--criteria", "列出日期")).toMatchObject({ category: "跟进" });
    const cleared = await edit("--category", "");
    expect(cleared).not.toHaveProperty("category");
    expect(cleared).toMatchObject({ notes: memo, deadline: today, criteria: "列出日期" });
    expect((await cli("inbox", "--category", "跟进")).items).toEqual([]);
    await expect(cli("list", "--category", category)).rejects.toThrow(/不支持 --category/);
    const note = "周四取货\n- [ ] 水果\n- [x] 燕麦";
    const listId = (await cli("todo", "--text", "购物", "--notes", note)).createdId;
    expect(await cli("checklist", listId)).toEqual({
      id: listId, revision: 1, checked: 1, total: 2,
      items: [{ item: 1, text: "水果", done: false }, { item: 2, text: "燕麦", done: true }],
    });
    const mark = (...flags: string[]) => cli("checklist", "--task", listId, ...flags);
    await expect(mark("--item", "0", "--done", "yes", "--revision", "1")).rejects.toThrow(/--item/);
    await expect(mark("--item", "1", "--done", "no")).rejects.toThrow(/--revision/);
    await expect(mark("--item", "1", "--done", "maybe", "--revision", "1")).rejects.toThrow(/--done/);
    await expect(mark("--revision", "1")).rejects.toThrow(/--item/);
    await expect(mark("--notes", "改整条")).rejects.toThrow(/不支持/);
    expect(await mark("--item", "1", "--done", "yes", "--revision", "1")).toEqual({
      id: listId, revision: 2, item: 1, done: true, checked: 2, total: 2,
    });
    await expect(mark("--item", "1", "--done", "no", "--revision", "1")).rejects.toThrow();
    expect((await cli("item", listId)).notes).toEqual(note.replace("[ ]", "[x]"));
    expect(await mark("--item", "1", "--done", "no", "--revision", "2")).toMatchObject({ checked: 1 });
    expect((await cli("item", listId)).notes).toBe(note);
    const review = await cli("inbox", "--state", "review");
    expect(review).toMatchObject({ reviewFilter: true, items: [] });
    expect(review.counts.review).toBe(0);
  }), 30000);

it("checks the version seen in the CLI before controlling or approving a task", () =>
  withOwnerCli(async (hub, client, cli) => {
    await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('studio_445566','项目助手','unused','custom-acp',1)");
    const plan = (await cli("todo", "--text", "删除临时文件", "--category", "存档")).createdId;
    const before = await cli("item", plan);
    await cli("assign", plan, "--bot", "studio_445566", "--revision", String(before.revision), "--yes");
    const pending = await cli("inbox", "--state", "review", "--category", "存档", "--source", "manual");
    expect(pending.counts.review).toBe(1);
    expect(pending.items).toMatchObject([{ id: plan, task_state: "awaiting_approval", bot_id: "studio_445566" }]);
    expect(await hub.store.pendingForBot("studio_445566")).toHaveLength(0);
    const seen = String(pending.items[0].version);
    const path = "/api/superagent/tasks/" + plan;
    const { task: updated } = await client.request<{ task: { version: number } }>(path, "PATCH", {
      prompt: "删除指定的临时日志", expectedVersion: Number(seen),
    });
    expect(updated.version).toBeGreaterThan(Number(seen));
    await expect(client.request(path, "PUT", { prompt: "旧内容", expectedVersion: Number(seen) }))
      .rejects.toThrow("task_version_conflict");
    await expect(client.request(path, "PATCH", { prompt: "其他内容", expectedVersion: 0 }))
      .rejects.toThrow("invalid_task_version");
    await expect(client.request(path + "/review-report", "POST", {
      reviewText: "需要人工核对", reviewerBotId: "remote", expectedVersion: Number(seen),
    })).rejects.toThrow("task_version_conflict");
    await expect(client.request(path + "/review-report", "POST", {
      reviewText: "需要人工核对", reviewerBotId: "remote", expectedVersion: updated.version,
    })).rejects.toThrow("task_not_ready_for_review");
    for (const command of ["approve", "dispatch", "pause", "resume", "cancel", "retry"]) {
      await expect(cli(command, plan, "--expected-version", seen, ...(command === "retry" ? ["--yes"] : [])))
        .rejects.toThrow("task_version_conflict");
    }
    expect((await cli("detail", plan)).task).toMatchObject({ version: updated.version, state: "awaiting_approval" });
    expect(await hub.store.pendingForBot("studio_445566")).toHaveLength(0);
    const approve = () => cli("approve", plan, "--expected-version", String(updated.version), "--auto");
    expect((await approve()).dispatch.dispatched).toBe(true);
    await expect(approve()).rejects.toThrow("task_version_conflict");
    expect(await hub.store.pendingForBot("studio_445566")).toHaveLength(1);
  }), 30000);

it("applies one external review through the paired host without accepting it for the owner", () =>
  withOwnerCli(async (hub, client) => {
    await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('writer','撰稿助手','unused','custom-acp',1)");
    const engine = hub.superAgentEngine!;
    const { task } = await engine.createTask("owner", {
      requestId: "paired-review", prompt: "核对记录", targetBotId: "writer", autoStart: true,
      acceptanceCriteria: "列出检查结果", independentReview: false,
    });
    await hub.store.publishBotMessage("writer", {
      conversationId: task.conversationId!, replyTo: task.messageId!, status: "complete", blocks: [{ type: "text", text: "检查结果已整理" }],
    });
    await hub.store.acknowledgeDelivery("writer", task.messageId!);
    await engine.reconcile("owner");
    const current = await engine.getTask("owner", task.id);
    expect(current.state).toBe("completed");
    const path = "/api/superagent/tasks/" + task.id + "/review-report";
    const report = {
      reviewerBotId: "remote", expectedVersion: current.version,
      reviewText: JSON.stringify({ verdict: "pass", issues: [], summary: "已逐项核实",
        checks: { originalRequirementMet: "pass", codeCorrect: "pass", testsPassed: "pass", noOmissions: "pass", noRegressions: "pass", deliverablesUsable: "pass" } }),
    };
    await expect(client.request(path, "POST", report)).resolves.toMatchObject({
      task: { state: "completed", userAcceptedAt: null, lastReview: { verdict: "pass" } },
    });
    await expect(client.request(path, "POST", report)).rejects.toThrow("task_version_conflict");
    expect((await engine.taskDetail("owner", task.id)).attempts).toHaveLength(1);
  }), 30000);

function mockHost(response: unknown = {}) {
  const request = vi.fn<LocalHostClient["request"]>().mockResolvedValue(response);
  // Vitest erases the per-call response type of the generic request method.
  return { request, client: { request: request as LocalHostClient["request"] } };
}

it("binds task control to the reviewed version without changing previous dispatch options", async () => {
  const { request, client } = mockHost();
  for (const command of ["approve", "dispatch", "pause", "resume", "cancel", "retry"]) {
    const route = "/api/superagent/tasks/one/" + command;
    const options = { yes: true, auto: true, scope: "dispatch", "request-id": "same", "confirm-side-effect": true };
    expect(superAgentFlags(command)).toContain("expected-version");
    await runSuperAgentCommand(client, command, "one", options);
    const previous = request.mock.calls.at(-1)![2];
    expect(previous).not.toHaveProperty("expectedVersion");
    await runSuperAgentCommand(client, command, "one", { ...options, "expected-version": "13" });
    expect(request).toHaveBeenLastCalledWith(route, "POST", { ...(previous as object), expectedVersion: 13 });
  }
  for (const command of ["create", "detail", "inbox", "assign"]) expect(superAgentFlags(command)).not.toContain("expected-version");
  request.mockClear();
  for (const value of ["", "-1", "0", "1.2", "1e2", "N", "9007199254740992"])
    await expect(runSuperAgentCommand(client, "approve", "one", { "expected-version": value })).rejects.toThrow("--expected-version");
  await expect(runSuperAgentCommand(client, "retry", "one", { "expected-version": "3" })).rejects.toThrow("--yes");
  expect(request).not.toHaveBeenCalled();
});

it("rejects category filters ignored by older hosts while keeping unfiltered requests usable", async () => {
  const legacy = { items: [{ id: "all" }] };
  const { request, client } = mockHost(legacy);
  const inbox = (category?: string) => runSuperAgentCommand(client, "inbox", undefined, { category });
  await expect(inbox()).resolves.toEqual(legacy);
  expect(request.mock.calls[0][0]).not.toContain("category=");
  await expect(inbox("设计")).rejects.toThrow(/升级主机/);
  await expect(inbox("")).rejects.toThrow(/升级主机/);
  expect(request.mock.calls.at(-1)![0]).toContain("category=");
  request.mockResolvedValueOnce({ ...legacy, categories: [null] });
  await expect(inbox("设计")).rejects.toThrow(/升级主机/);
});

it("requires an explicit review capability so an old host cannot return all tasks as decisions", async () => {
  const { request, client } = mockHost({ items: [{ state: "queued" }] });
  const inbox = () => runSuperAgentCommand(client, "inbox", undefined, { state: "review", category: "工作", page: "2" });
  await expect(inbox()).rejects.toThrow(/升级主机/);
  request.mockResolvedValueOnce({ items: [], categories: ["工作"], reviewFilter: true });
  await expect(inbox()).resolves.toMatchObject({ items: [] });
  const query = new URL(request.mock.calls[1][0], "http://localhost").searchParams;
  expect(query.get("filter")).toBe("review");
  expect(query.get("category")).toBe("工作");
  expect(query.get("page")).toBe("1");
});

it("asks for overdue tasks in the caller's timezone and rejects hosts that ignored the filter", async () => {
  const { request, client } = mockHost({ items: [] });
  const inbox = () => runSuperAgentCommand(client, "inbox", undefined, { state: "overdue" });
  await expect(inbox()).rejects.toThrow(/升级主机/);
  request.mockResolvedValueOnce({ items: [], overdueFilter: true });
  await expect(inbox()).resolves.toMatchObject({ items: [] });
  const query = new URL(request.mock.calls[1][0], "http://localhost").searchParams;
  expect(query.get("filter")).toBe("overdue");
  expect(query.get("day")).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(query.get("timeZone")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(Date.parse(query.get("asOf")!)).not.toBeNaN();
});

it("checks category length and control characters before contacting the host", async () => {
  const { request, client } = mockHost();
  const create = (category: string) =>
    runSuperAgentCommand(client, "todo", undefined, { text: "核对", category });
  const limit = "🌌".repeat(16);
  for (const value of [limit + "a", "分类\n", "内\t部", "\u007f", "\u2028", "\u2029", "\ud800"])
    await expect(create(value)).rejects.toThrow(/--category/);
  expect(request).not.toHaveBeenCalled();
  await create(` ${limit} `);
  expect(request.mock.calls[0][2]).toMatchObject({ category: limit });
});

it("binds acceptance to the result version and does not auto-run a revision", async () => {
  const { request, client } = mockHost();
  await runSuperAgentCommand(client, "accept", "a", { "expected-version": "7" });
  expect(request).toHaveBeenLastCalledWith("/api/superagent/tasks/a/accept", "POST", { expectedVersion: 7 });
  await runSuperAgentCommand(client, "revise", "a", { text: "补充出处", "expected-version": "8" });
  expect(request).toHaveBeenLastCalledWith("/api/superagent/tasks/a/revise", "POST", {
    expectedVersion: 8,
    feedback: "补充出处",
  });
  await runSuperAgentCommand(client, "chat", undefined, { conversation: "c", message: "m" });
  expect(request).toHaveBeenLastCalledWith("/api/task-panel?view=unified", "POST", {
    op: "chat",
    messageId: "m",
    conversationId: "c",
  });
});
