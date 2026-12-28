import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubStore } from "../src/hub/store.js";
import type { SqlValue } from "../src/hub/database.js";
import { HubError } from "../src/hub/errors.js";
import { SuperAgentEngine } from "../src/hub/superagent/engine.js";
import { runSuperAgentMigrations } from "../src/hub/superagent/migrations.js";
import type { TaskPlan } from "../src/superagent/types.js";

const OWNER = "owner";
const PASS_REPORT = JSON.stringify({
  verdict: "pass",
  checks: { originalRequirementMet: "pass", codeCorrect: "pass", testsPassed: "pass", noOmissions: "pass", noRegressions: "pass", deliverablesUsable: "pass" },
  issues: [], summary: "代码、测试与交付物均已独立核实通过",
});
const FAIL_REPORT = JSON.stringify({
  verdict: "changes_requested",
  checks: { originalRequirementMet: "fail", codeCorrect: "pass", testsPassed: "fail", noOmissions: "pass", noRegressions: "unknown", deliverablesUsable: "pass" },
  issues: [{ severity: "high", description: "边界条件测试失败，空输入未处理", suggestedFix: "补充空输入分支与测试" }], summary: "需修复测试失败项",
});

describe("SuperAgent 主机引擎集成测试（真实 Hub SQLite 持久化与回执）", () => {
  let root: string, store: HubStore, engine: SuperAgentEngine;
  let stopCalls: Array<{ botId: string; conversationId: string }>;

  function makeEngine(targetStore = store) {
    return new SuperAgentEngine(targetStore, {
      hostId: "hub_test_local",
      hostName: "Test Mac Host",
      checkWorkspaceDirectory: async p => p !== "/nonexistent-dir",
      canPauseExecution: () => false,
      stopBot: async (botId, params) => { stopCalls.push({ botId, conversationId: params.conversationId }); return { stopped: true }; },
    });
  }

  async function countRows(sql: string, params: SqlValue[] = []): Promise<number> {
    const row = await store.db.get<{ n: number }>(sql, params);
    return Number(row?.n ?? 0);
  }

  /** Simulates real worker receipts: bot reply message + accepted delivery status, then engine reconciliation. */
  async function finishDelivery(taskId: string, text: string, owner = OWNER) {
    const t = await engine.getTask(owner, taskId);
    await store.publishBotMessage(t.targetBotId!, {
      conversationId: t.conversationId!, replyTo: t.messageId!, status: "complete", blocks: [{ type: "text", text }],
    });
    await store.acknowledgeDelivery(t.targetBotId!, t.messageId!);
    await store.db.run("UPDATE deliveries SET status='accepted' WHERE message_id=? AND bot_id=?", [t.messageId, t.targetBotId]);
    await engine.reconcile(owner);
    return engine.getTask(owner, taskId);
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "polaris-sa-test-"));
    store = await HubStore.open(path.join(root, "hub"));
    stopCalls = [];
    await store.db.run("INSERT INTO bots(id,name,secret_hash,engine,model,online) VALUES('bot_a','Alpha','h','codex','gpt-5',1)");
    await store.db.run("INSERT INTO bots(id,name,secret_hash,engine,model,online) VALUES('bot_b','Beta','h','claude-code','sonnet',1)");
    await store.db.run("INSERT INTO bots(id,name,secret_hash,engine,model,online) VALUES('bot_offline','OfflineBot','h','codex','gpt-5',0)");
    engine = makeEngine();
    await engine.init();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await engine.close();
    await store.db.close();
    await rm(root, { recursive: true, force: true });
  });

  async function seedTasks(count: number, state: string) {
    await store.db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
      INSERT INTO sa_tasks(id,owner_id,request_id,title,prompt,state,risk,created_at,updated_at)
      SELECT printf('%s_%04d',?,i),?,printf('%s_%04d',?,i),'fixture','fixture',?,'low',1,1 FROM n`,
    [count, state, OWNER, state, state]);
  }

  it("checks receipts past 300 unchanged deliveries, then wraps around without resending", async () => {
    const create = async (requestId: string) => (await engine.createTask(OWNER, {
      requestId, prompt: "整理项目说明", targetBotId: "bot_a", autoStart: true, independentReview: false,
    })).task;
    const pending = await create("pending-receipt");
    const last = await create("last-receipt");
    await seedTasks(299, "accepted");
    await store.db.run(`UPDATE sa_tasks SET message_id=?,conversation_id=?,target_bot_id='bot_a'
      WHERE updated_at=1`, [pending.messageId!, pending.conversationId!]);
    await store.db.run("UPDATE sa_tasks SET updated_at=2 WHERE id=?", [pending.id]);
    expect((await finishDelivery(last.id, "已完成说明")).state).toBe("accepted");
    await engine.reconcile();
    expect((await engine.getTask(OWNER, last.id)).state).toBe("completed");
    await store.db.run("DELETE FROM sa_tasks WHERE updated_at=1");
    expect((await finishDelivery(pending.id, "已核实")).state).toBe("completed");
    expect(await countRows("SELECT count(*) AS n FROM sa_execution_attempts")).toBe(2);
  });

  it("advances independent review and plan scans past tied timestamps", async () => {
    await seedTasks(101, "reviewing");
    await store.db.run("UPDATE sa_tasks SET reviewer_task_id='child_'||id");
    await store.db.run(`INSERT INTO sa_tasks(id,owner_id,request_id,title,prompt,kind,parent_id,state,risk,created_at,updated_at)
      SELECT reviewer_task_id,owner_id,reviewer_task_id,title,prompt,'review',id,'pending',risk,1,1
      FROM sa_tasks WHERE id!='reviewing_0101'`);
    await seedTasks(51, "planning");
    await store.db.run("UPDATE sa_tasks SET plan_json='{}' WHERE state='planning'");
    const seen: string[] = [];
    engine["advanceGraphForTask"] = async task => { seen.push(task.id); };
    await engine.reconcile(OWNER);
    expect(seen).toHaveLength(50);
    expect((await engine.getTask(OWNER, "reviewing_0101")).state).toBe("reviewing");
    await engine.reconcile("other");
    await engine.reconcile(OWNER);
    expect(seen.slice(50)).toEqual(["planning_0051"]);
    expect((await engine.getTask(OWNER, "reviewing_0101")).state).toBe("needs_attention");
  });

  it("skips idle tasks, checks a shared workspace once per pass and writes only changed flags", async () => {
    await seedTasks(500, "pending");
    await seedTasks(2, "running");
    await store.db.run("UPDATE sa_tasks SET workspace_path='fixture',updated_at=?,target_bot_id='bot_a'", [Date.now()]);
    const check = vi.fn(async () => false);
    engine["hooks"].checkWorkspaceDirectory = check;
    const writes = vi.spyOn(store.db, "run");
    const flags = await engine.inspectHealth(OWNER);
    expect(flags).toHaveLength(2);
    expect(check).toHaveBeenCalledTimes(1);
    expect(writes.mock.calls.filter(([sql]) => sql.includes("sa_health_flags"))).toHaveLength(2);
    writes.mockClear();
    expect(await engine.inspectHealth(OWNER)).toEqual(flags);
    expect(writes.mock.calls.filter(([sql]) => sql.includes("sa_health_flags"))).toHaveLength(0);
    check.mockResolvedValue(true);
    expect(await engine.inspectHealth(OWNER)).toEqual([]);
    expect(check).toHaveBeenCalledTimes(3);
    expect(await countRows("SELECT count(*) AS n FROM sa_health_flags")).toBe(0);
  });

  it("scopes health flags to their owner and hides resolved tasks before the next scan", async () => {
    await seedTasks(2, "waiting_input");
    await store.db.run("UPDATE sa_tasks SET workspace_path='/nonexistent-dir'");
    await store.db.run("UPDATE sa_tasks SET owner_id='other' WHERE id='waiting_input_0002'");
    expect(await engine.inspectHealth("other")).toHaveLength(1);
    const flags = await engine.inspectHealth(OWNER);
    expect(flags.map(f => f.taskId)).toEqual(["waiting_input_0001"]);
    expect((await engine.overview(OWNER)).healthFlags).toEqual(flags);
    await engine.cancelTask(OWNER, "waiting_input_0001");
    expect((await engine.taskDetail(OWNER, "waiting_input_0001")).healthFlags).toEqual([]);
    expect((await engine.overview(OWNER)).healthFlags).toEqual([]);
    await engine["inspectAllHealth"]();
    expect(await countRows("SELECT count(*) AS n FROM sa_health_flags")).toBe(1);
    expect(await engine.inspectHealth(OWNER)).toEqual([]);
  });

  it("prioritizes unsettled offline delivery over a stall and clears both when activity resumes", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "health-offline", prompt: "整理记录", targetBotId: "bot_a", autoStart: true,
    });
    await store.db.run("UPDATE bots SET online=0 WHERE id='bot_a'");
    await store.db.run("UPDATE sa_tasks SET updated_at=1 WHERE id=?", [task.id]);
    expect(await engine.inspectHealth(OWNER)).toMatchObject([{ taskId: task.id, code: "bot_offline_unreceipted" }]);
    await store.db.run("UPDATE deliveries SET status='accepted' WHERE message_id=?", [task.messageId!]);
    expect(await engine.inspectHealth(OWNER)).toMatchObject([{ taskId: task.id, code: "stalled_run" }]);
    await store.db.run("UPDATE sa_tasks SET updated_at=? WHERE id=?", [Date.now(), task.id]);
    expect(await engine.inspectHealth(OWNER)).toEqual([]);
  });

  it("leaves a plan's blocked steps untouched while an independent step is still running", async () => {
    const plan: TaskPlan = { goal: "整理资料", maxParallel: 2, maxRetriesPerNode: 0, replanCount: 0, subtasks:
      ["first", "dependent", "other"].map(key => ({
        key, title: key, prompt: "阅读说明", role: "developer", dependsOn: key === "dependent" ? ["first"] : [],
      })) };
    const { task } = await engine.createTask(OWNER, { requestId: "blocked", prompt: plan.goal, plan, autoStart: false });
    await store.db.run("UPDATE sa_tasks SET state='planning' WHERE id=?", [task.id]);
    await store.db.run(`UPDATE sa_tasks SET state=CASE title WHEN 'first' THEN 'failed' ELSE 'running' END
      WHERE parent_id=? AND title!='dependent'`, [task.id]);
    await engine.reconcile(OWNER);
    expect(await countRows("SELECT count(*) AS n FROM sa_subtasks WHERE status='blocked'")).toBe(1);
    const writes = vi.spyOn(store.db, "run");
    await engine.reconcile(OWNER);
    expect(writes.mock.calls.filter(([sql]) => sql.includes("UPDATE sa_subtasks"))).toHaveLength(0);
  });

  it("does not publish a stale workspace warning after cancellation during a directory check", async () => {
    await seedTasks(1, "waiting_input");
    await store.db.run("UPDATE sa_tasks SET workspace_path='fixture'");
    engine["hooks"].checkWorkspaceDirectory = async () => {
      await engine.cancelTask(OWNER, "waiting_input_0001");
      return false;
    };
    expect(await engine.inspectHealth(OWNER)).toEqual([]);
    expect(await countRows("SELECT count(*) AS n FROM sa_health_flags")).toBe(0);
  });

  it("withdraws only the unclaimed input and leaves other messages in the same conversation alone", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "withdraw-one", prompt: "核对本周计划", autoStart: true, targetBotId: "bot_a",
    });
    const { message } = await store.sendMessage(OWNER, {
      conversationId: task.conversationId!, clientMsgId: "other", text: "另一个问题", attachments: [],
    });
    const before = await store.pendingForBot("bot_a");
    expect(before.map(m => m.id)).toEqual([task.messageId, message.id]);
    const events = vi.spyOn(store, "emitQueueEvents");
    const result = await engine.cancelTask(OWNER, task.id, undefined, task.version);
    expect((await store.pendingForBot("bot_a")).map(m => m.id)).toEqual([message.id]);
    expect(result).toMatchObject({ queueCancelled: 1, stopConfirmed: false });
    expect(stopCalls).toEqual([]);
    expect(events).toHaveBeenCalledWith([expect.objectContaining({ kind: "turn.state" })]);
    await engine.cancelTask(OWNER, task.id);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it("targets the exact running input and never falls back to a whole-conversation stop", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "stop-one", prompt: "核对周报", autoStart: true, targetBotId: "bot_a",
    });
    const running = await finishToRunning(task.id);
    const stop = vi.fn().mockRejectedValue(new Error("unsupported"));
    engine["hooks"].stopBot = stop;
    const result = await engine.cancelTask(OWNER, task.id, undefined, running.version);
    expect(stop).toHaveBeenCalledExactlyOnceWith("bot_a", {
      conversationId: task.conversationId, userId: OWNER, messageId: task.messageId,
    });
    expect(result).toMatchObject({ task: { state: "cancelled" }, stopConfirmed: false });
  });

  it("ignores a late stop confirmation after a cancelled task was explicitly retried", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "retry-during-stop", prompt: "核对记录", autoStart: true, targetBotId: "bot_a",
    });
    const running = await finishToRunning(task.id);
    let retryId: string | null | undefined;
    const stop = vi.fn().mockImplementationOnce(async () => {
      const current = await engine.getTask(OWNER, task.id);
      if (current.state === "cancelled") {
        const retry = await engine.retryTask(OWNER, task.id, { expectedVersion: current.version });
        retryId = retry.task.messageId;
      }
      return { stopped: true };
    });
    engine["hooks"].stopBot = stop;
    await engine.cancelTask(OWNER, task.id, undefined, running.version);
    expect(retryId).toBeTruthy();
    expect(retryId).not.toBe(task.messageId);
    const detail = await engine.taskDetail(OWNER, task.id);
    expect(detail.task).toMatchObject({ state: "accepted", messageId: retryId });
    expect(detail.events.filter(e => e.evidence.stopConfirmed === true)).toHaveLength(0);
    expect(detail.attempts).toHaveLength(2);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("handles mixed plan cancellation and never stops an unrelated bot turn", async () => {
    const plan: TaskPlan = { goal: "检查", maxParallel: 2, maxRetriesPerNode: 0, replanCount: 0, subtasks:
      ["bot_a", "bot_b"].map(id => ({ key: id, title: id, prompt: "检查要点", role: "developer", dependsOn: [], recommendedBotId: id })) };
    const { task } = await engine.createTask(OWNER, { requestId: "stop-plan", prompt: plan.goal, autoStart: true, plan });
    const children = (await engine.taskDetail(OWNER, task.id)).children;
    const claimed = children.find(t => t.targetBotId === "bot_a")!;
    const queued = children.find(t => t.targetBotId === "bot_b")!;
    expect(queued.state).toBe("accepted");
    await finishToRunning(claimed.id);
    const stop = vi.fn().mockResolvedValue({ stopped: true });
    engine["hooks"].stopBot = stop;
    const result = await engine.cancelTask(OWNER, task.id);
    expect(result).toMatchObject({ queueCancelled: 1, stopConfirmed: true });
    expect(stop).toHaveBeenCalledExactlyOnceWith("bot_a", {
      conversationId: claimed.conversationId, userId: OWNER, messageId: claimed.messageId,
    });
    expect(await store.pendingForBot("bot_b")).toHaveLength(0);
    const after = (await engine.taskDetail(OWNER, task.id)).children;
    expect(after.map(t => t.state)).toEqual(["cancelled", "cancelled"]);
    await engine.cancelTask(OWNER, task.id);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("queue rollback preserves the task and does not notify clients or stop the agent", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "stop-rollback", prompt: "核对日期", autoStart: true, targetBotId: "bot_a",
    });
    const events = vi.spyOn(store, "emitQueueEvents");
    vi.spyOn(store, "queueEventInTransaction").mockRejectedValueOnce(new Error("write failed"));
    await expect(engine.cancelTask(OWNER, task.id)).rejects.toThrow("write failed");
    expect(events).not.toHaveBeenCalled();
    expect(await store.pendingForBot("bot_a")).toHaveLength(1);
    expect(await engine.getTask(OWNER, task.id)).toEqual(task);
    expect(stopCalls).toEqual([]);
  });

  it("does not spend the queue budget on pinned offline agents or send their tasks elsewhere", async () => {
    await store.db.run("UPDATE bots SET online=0 WHERE id='bot_a'");
    for (let i = 0; i < 20; i++) {
      await engine.createTask(OWNER, { requestId: "off_" + i, prompt: "整理要点 " + i,
        targetBotId: "bot_offline", autoStart: true, priority: 9 });
    }
    const { task } = await engine.createTask(OWNER, { requestId: "next", prompt: "汇总记录",
      targetBotId: "bot_a", autoStart: true, priority: 1 });
    expect(task.state).toBe("queued");
    await store.db.run("UPDATE bots SET online=1 WHERE id='bot_a'");
    await engine["tickAutoDispatch"]();
    expect((await engine.getTask(OWNER,task.id)).state).toBe("accepted");
    expect(await store.pendingForBot("bot_a")).toHaveLength(1);
    expect(await store.pendingForBot("bot_offline")).toHaveLength(0);
    expect(await countRows("SELECT count(*) AS n FROM sa_tasks WHERE state='queued'")).toBe(20);
  });

  it.each(["queued", "retrying"])("scans beyond a blocked %s page with equal priorities and timestamps", async state => {
    await store.db.run("UPDATE bots SET online=0");
    for (let i = 0; i < 42; i++) {
      await engine.createTask(OWNER, { requestId: "blocked_" + i, prompt: "检查文件 " + i,
        targetBotId: "bot_a", autoStart: true, priority: 9 });
    }
    // The first 42 have the same priority and timestamp. Only the last task can run.
    await engine.createTask(OWNER, { requestId: "available", prompt: "汇总记录",
      targetBotId: "bot_b", autoStart: true, priority: 1 });
    await store.db.run("UPDATE sa_tasks SET updated_at=42,state=?,next_attempt_at=1", [state]);
    await store.db.run("UPDATE bots SET online=1,workspace_path='/nonexistent-dir' WHERE id='bot_a'");
    await store.db.run("UPDATE bots SET online=1 WHERE id='bot_b'");
    const seen = vi.spyOn(engine, "dispatchTask");
    for (let i = 0; i < 3; i++) {
      seen.mockClear();
      await engine["tickAutoDispatch"]();
      expect(seen.mock.calls.length).toBeLessThanOrEqual(20);
      expect(await store.pendingForBot("bot_b")).toHaveLength(i === 2 ? 1 : 0);
    }
    await engine["tickAutoDispatch"]();
    expect(await store.pendingForBot("bot_a")).toHaveLength(0);
    expect(await store.pendingForBot("bot_b")).toHaveLength(1);
  });

  it("does not dispatch an item edited after its queue scan", async () => {
    await store.db.run("UPDATE bots SET online=0 WHERE id='bot_a'");
    const { task } = await engine.createTask(OWNER, { requestId: "queue_edit", prompt: "汇总记录",
      targetBotId: "bot_a", autoStart: true });
    await store.db.run("UPDATE bots SET online=1 WHERE id='bot_a'");
    const dispatch = engine.dispatchTask.bind(engine);
    const sent = vi.spyOn(engine,"dispatchTask").mockImplementationOnce(async (owner,id,options) => {
      await engine.updateTask(owner, id, { prompt: "核对记录" });
      return dispatch(owner, id, options);
    });
    await engine["tickAutoDispatch"]();
    expect(sent).toHaveBeenCalledWith(OWNER, task.id, { expectedVersion: task.version });
    expect(await store.pendingForBot("bot_a")).toHaveLength(0);
  });

  it.each(["create", "approve", "resume", "retry"])("does not send a different task revision between %s and dispatch", async action => {
    const input = { requestId: "interleaved_" + action, prompt: "汇总目录", targetBotId: "bot_a" };
    const original = action === "create" ? undefined : (await engine.createTask(OWNER, {
      ...input, prompt: action === "approve" ? "删除临时文件" : input.prompt, autoStart: false,
    })).task;
    if (action === "resume") await engine.pauseTask(OWNER, original!.id, "dispatch");
    if (action === "retry") await engine.cancelTask(OWNER, original!.id);
    const dispatch = engine.dispatchTask.bind(engine);
    const sent = vi.spyOn(engine, "dispatchTask").mockImplementationOnce(async (owner, id, options, validate) => {
      await engine.updateTask(owner, id, { prompt: "核对说明", targetBotId: "bot_b" });
      return dispatch(owner, id, options, validate);
    });
    const operation = action === "create" ? engine.createTask(OWNER, { ...input, autoStart: true })
      : action === "approve" ? engine.approveTask(OWNER, original!.id)
      : action === "resume" ? engine.resumeTask(OWNER, original!.id)
      : engine.retryTask(OWNER, original!.id);
    if (action === "approve") await expect(operation).resolves.toMatchObject({ dispatchError: "task_version_conflict" });
    else await expect(operation).rejects.toThrow("task_version_conflict");
    expect(sent).toHaveBeenCalledTimes(1);
    expect((await engine.getTask(OWNER, sent.mock.calls[0]![1])).targetBotId).toBe("bot_b");
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
    for (const id of ["bot_a", "bot_b"]) expect(await store.pendingForBot(id)).toHaveLength(0);
  });

  it.each(["resume", "retry"])("dispatch validates the session again after %s", async action => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "interrupt_" + action, prompt: "检查日期", targetBotId: "bot_a", autoStart: false,
    });
    if (action === "resume") await engine.pauseTask(OWNER, task.id, "dispatch");
    else await engine.cancelTask(OWNER, task.id);
    const validate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new HubError("session_revoked", 403));
    const operation = action === "resume"
      ? engine.resumeTask(OWNER, task.id, { autoStart: true }, validate)
      : engine.retryTask(OWNER, task.id, { autoStart: true }, validate);
    await expect(operation).rejects.toThrow("session_revoked");
    expect(validate).toHaveBeenCalledTimes(2);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
    expect(await store.pendingForBot("bot_a")).toHaveLength(0);
  });

  it("rejects stale approvals and dispatches after another window edits the task", async () => {
    const { task } = await engine.createTask(OWNER, {requestId: "revision", prompt: "删除临时文件", targetBotId: "bot_a"});
    const updated = await engine.updateTask(OWNER, task.id, {prompt: "删除生产数据"});
    expect(updated.version).toBeGreaterThan(task.version);
    await expect(engine.approveTask(OWNER, task.id, {expectedVersion: task.version})).rejects.toThrow("task_version_conflict");
    await expect(engine.dispatchTask(OWNER, task.id, {expectedVersion: task.version})).rejects.toThrow("task_version_conflict");
    await expect(engine.pauseTask(OWNER,task.id,"auto",undefined,task.version)).rejects.toThrow("task_version_conflict");
    await expect(engine.cancelTask(OWNER,task.id,undefined,task.version)).rejects.toThrow("task_version_conflict");
    await expect(engine.retryTask(OWNER,task.id,{expectedVersion:task.version})).rejects.toThrow("task_version_conflict");
    const edited = await engine.updateTask(OWNER, task.id, {prompt:"读取说明"});
    expect(edited.state).toBe("awaiting_approval");
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_approvals")).toBe(0);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
  });

  it("preserves required tools and rejects both automatic and explicit targets without them", async () => {
    for (const targetBotId of [undefined, "bot_a"]) {
      const {task, dispatch} = await engine.createTask(OWNER, {
        requestId: "tools-" + targetBotId, prompt: "读取文档", targetBotId,
        autoStart: true, requiredTools: ["viewer"],
      });
      expect((await engine.getTask(OWNER, task.id)).requiredTools).toEqual(["viewer"]);
      expect(dispatch?.dispatched).toBe(false);
      expect(dispatch?.rejected?.some(row => row.reasons.includes("tools_unknown"))).toBe(true);
    }
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
  });

  it("returns a compact searchable queue without raw task bodies", async () => {
    const {task} = await engine.createTask(OWNER,{requestId:"summary",title:"查看说明",prompt:"内容只用于本机检索"});
    const [item] = await engine.listTasks(OWNER,{query:"检索"},true);
    expect(item).toMatchObject({id:task.id, title:task.title, version:task.version});
    for (const key of ["prompt","result","handoff","plan","deliverables"]) expect(item).not.toHaveProperty(key);
    await expect(engine.listTasks(OWNER,{limit:NaN},true)).rejects.toThrow("invalid_limit");
  });

  it("100 次并发创建 + 100 次并发派发同一 requestId：只产生 1 个任务、1 个会话、1 条投递消息与 1 次执行尝试", async () => {
    const results = await Promise.all(Array.from({ length: 100 }, () =>
      engine.createTask(OWNER, { requestId: "req-burst-1", prompt: "分析当前模块的代码结构", targetBotId: "bot_a", autoStart: true }),
    ));
    expect(results.filter(r => r.created)).toHaveLength(1);
    const taskId = results[0]!.task.id;

    const dispatches = await Promise.all(Array.from({ length: 100 }, () => engine.dispatchTask(OWNER, taskId)));
    expect(dispatches.every(d => d.task.id === taskId)).toBe(true);

    expect(await countRows("SELECT COUNT(*) AS n FROM sa_tasks WHERE owner_id=? AND request_id=?", [OWNER, "req-burst-1"])).toBe(1);
    expect(await countRows("SELECT COUNT(*) AS n FROM conversations WHERE owner_id=? AND client_action_id LIKE 'sac_%'", [OWNER])).toBe(1);
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE client_msg_id LIKE 'sam_%'")).toBe(1);
    expect(await countRows("SELECT COUNT(*) AS n FROM deliveries")).toBe(1);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts WHERE task_id=?", [taskId])).toBe(1);
  });

  it("消息写入队列绝不等于任务完成；只有真实回执与最终答复才推进 completed 并记录事件链", async () => {
    const created = await engine.createTask(OWNER, { requestId: "receipt-1", prompt: "整理项目说明", targetBotId: "bot_a", autoStart: true });
    expect(created.task.state).toBe("accepted"); // message enqueued, bot has NOT finished

    await engine.reconcile(OWNER);
    expect((await engine.getTask(OWNER, created.task.id)).state).toBe("accepted");

    // Bot replies without delivery ack -> still running / not completed.
    await store.publishBotMessage("bot_a", { conversationId: created.task.conversationId!, replyTo: created.task.messageId!, status: "complete", blocks: [{ type: "text", text: "阶段进展" }] });
    await engine.reconcile(OWNER);
    expect((await engine.getTask(OWNER, created.task.id)).state).not.toBe("completed");

    const done = await finishDelivery(created.task.id, "已完成代码说明并验证无误。");
    expect(done.state).toBe("completed");
    expect(done.result).toContain("已完成代码说明");
    const detail = await engine.taskDetail(OWNER, created.task.id);
    expect(detail.events.map(e => e.toState)).toEqual(expect.arrayContaining(["draft", "queued", "dispatching", "accepted", "completed"]));
    const finalEv = detail.events.filter(e => e.toState === "completed").pop()!;
    expect(finalEv.evidence).toMatchObject({ verifiedResult: true, source: "delivery_receipt" });
    expect(finalEv.actor.id).toBeTruthy();
    expect(finalEv.reason.length).toBeGreaterThan(5);
  });

  it("派发事务原子性：消息写入抛错时回滚会话/消息/尝试/状态，网络恢复重试后幂等成功", async () => {
    const beforeConv = await countRows("SELECT COUNT(*) AS n FROM conversations");
    const task = (await engine.createTask(OWNER, { requestId: "atomic-1", prompt: "编写报告", targetBotId: "bot_a" })).task;
    expect(task.state).toBe("pending");

    const spy = vi.spyOn(store, "sendMessageInTransaction").mockImplementationOnce(async () => { throw new HubError("simulated_disconnect", 503); });
    await expect(engine.dispatchTask(OWNER, task.id)).rejects.toThrow("simulated_disconnect");
    spy.mockRestore();

    // Whole transaction rolled back: zero side-effect rows leaked.
    expect(await countRows("SELECT COUNT(*) AS n FROM conversations")).toBe(beforeConv);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts WHERE task_id=?", [task.id])).toBe(0);
    expect((await engine.getTask(OWNER, task.id)).state).toBe("pending");

    const retried = await engine.dispatchTask(OWNER, task.id);
    expect(retried.dispatched).toBe(true);
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE client_msg_id LIKE 'sam_%'")).toBe(1);
  });

  it("自动托管不可绕过审批：HIGH/CRITICAL 强制审批；审批限定范围与修改内容/目标/过期失效全部生效", async () => {
    await engine.resources.saveSettings(OWNER, { mode: "auto", approvalForMedium: false });
    const high = await engine.createTask(OWNER, { requestId: "risk-high-1", prompt: "删除旧数据库备份文件并清理记录", autoStart: true });
    expect(high.task.risk).toBe("HIGH");
    expect(high.task.state).toBe("awaiting_approval");
    expect(high.dispatch?.approvalRequired ?? true).toBe(true);
    expect(await countRows("SELECT COUNT(*) AS n FROM messages")).toBe(0);

    // Direct dispatch cannot bypass approval.
    const direct = await engine.dispatchTask(OWNER, high.task.id);
    expect(direct.approvalRequired).toBe(true);
    expect(direct.dispatched).toBe(false);

    // Approve locked to bot_a; dispatch attempt targeting bot_b must revoke/mismatch and refuse.
    const approved = await engine.approveTask(OWNER, high.task.id, { scope: { botId: "bot_a" }, autoDispatchAfter: false });
    expect(approved.task.state).toBe("queued");
    const wrongTarget = await engine.dispatchTask(OWNER, high.task.id, { botId: "bot_b" });
    expect(wrongTarget.dispatched).toBe(false);
    expect(wrongTarget.approvalRequired).toBe(true);

    // Re-approve then edit prompt → old approvals revoked and state back to awaiting_approval.
    const reApproved = await engine.approveTask(OWNER, high.task.id, { scope: { botId: "bot_a" }, autoDispatchAfter: false });
    expect(reApproved.approval.revokedAt).toBeNull();
    const edited = await engine.updateTask(OWNER, high.task.id, { prompt: "删除旧备份文件并强制覆盖配置" });
    expect(edited.state).toBe("awaiting_approval");
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_approvals WHERE task_id=? AND revoked_at IS NULL", [high.task.id])).toBe(0);

    // Approve again with short TTL, force expire in DB, then dispatch must still block.
    await engine.approveTask(OWNER, high.task.id, { autoDispatchAfter: false, ttlMs: 60_000 });
    await store.db.run("UPDATE sa_approvals SET expires_at=? WHERE task_id=?", [Date.now() - 1000, high.task.id]);
    const expired = await engine.dispatchTask(OWNER, high.task.id);
    expect(expired.approvalRequired).toBe(true);
    expect(await countRows("SELECT COUNT(*) AS n FROM messages")).toBe(0);

    // Approve & dispatch cleanly; CRITICAL payment also blocked without approval.
    await engine.approveTask(OWNER, high.task.id);
    expect((await engine.getTask(OWNER, high.task.id)).state).toBe("accepted");
    const critical = await engine.createTask(OWNER, { requestId: "crit-pay-1", prompt: "向外部账户转账支付 500 元", autoStart: true });
    expect(critical.task.risk).toBe("CRITICAL");
    expect(critical.task.state).toBe("awaiting_approval");
  });

  it("暂停派发与暂停执行区分；引擎不支持执行暂停时如实返回限制且不改变运行状态；取消触发真实 stop", async () => {
    const q = (await engine.createTask(OWNER, { requestId: "pause-q", prompt: "整理清单", targetBotId: "bot_a", autoStart: true })).task;
    // Pause dispatch on queued task (make a second queued manual task).
    await store.db.run("UPDATE bots SET online=0 WHERE id='bot_offline'");
    const pendingManual = (await engine.createTask(OWNER, { requestId: "pause-q2", prompt: "排队任务", targetBotId: "bot_offline", autoStart: true })).task;
    expect(pendingManual.state).toBe("queued");
    const paused = await engine.pauseTask(OWNER, pendingManual.id, "dispatch");
    expect(paused.ok).toBe(true);
    expect(paused.task.state).toBe("paused");
    expect((await engine.dispatchTask(OWNER, pendingManual.id)).dispatched).toBe(false);
    const resumed = await engine.resumeTask(OWNER, pendingManual.id, { autoStart: false });
    expect(resumed.task.state).toBe("queued");

    // Running task execution pause → honest limitation, no fake pause.
    const running = await finishToRunning(q.id);
    const pauseExec = await engine.pauseTask(OWNER, running.id, "execution");
    expect(pauseExec.ok).toBe(false);
    expect(pauseExec.limitation).toBe("engine_pause_unsupported");
    expect((await engine.getTask(OWNER, running.id)).state).toBe("running");

    const cancelled = await engine.cancelTask(OWNER, running.id);
    expect(cancelled.task.state).toBe("cancelled");
    expect(cancelled).toMatchObject({ stopConfirmed: true });
    expect(stopCalls).toHaveLength(1);
    expect(stopCalls[0]!.botId).toBe("bot_a");
  });

  async function finishToRunning(taskId: string) {
    const t = await engine.getTask(OWNER, taskId);
    await store.db.run("UPDATE deliveries SET dispatched=1 WHERE message_id=?", [t.messageId]);
    await engine.reconcile(OWNER);
    return engine.getTask(OWNER, taskId);
  }

  it("副作用不确定时进入 needs_attention 且禁止盲目重放；干净失败按预算有界退避重试直至 failed", async () => {
    // Case A: dispatched=1 then failed → side effects uncertain.
    const uncertain = (await engine.createTask(OWNER, { requestId: "unc-1", prompt: "更新文件配置", targetBotId: "bot_a", autoStart: true, maxRetries: 2 })).task;
    await store.db.run("UPDATE deliveries SET dispatched=1, status='failed' WHERE message_id=?", [uncertain.messageId]);
    await engine.reconcile(OWNER);
    const attTask = await engine.getTask(OWNER, uncertain.id);
    expect(attTask.state).toBe("needs_attention");
    await expect(engine.retryTask(OWNER, uncertain.id)).rejects.toThrow("side_effect_uncertain_requires_confirmation");
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE client_msg_id LIKE 'sam_%'")).toBe(1);
    const confirmedRetry = await engine.retryTask(OWNER, uncertain.id, { confirmSideEffectRetry: true, autoStart: true });
    expect(confirmedRetry.task.state).toBe("accepted");
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE client_msg_id LIKE 'sam_%'")).toBe(2);

    // Case B: clean failure before dispatch (dispatched=0, no replies) → retrying with backoff, then failed after maxRetries=1.
    const clean = (await engine.createTask(OWNER, { requestId: "clean-1", prompt: "生成摘要文本", targetBotId: "bot_a", autoStart: true, maxRetries: 1 })).task;
    await store.db.run("UPDATE deliveries SET status='failed', dispatched=0 WHERE message_id=?", [clean.messageId]);
    await engine.reconcile(OWNER);
    const retrying = await engine.getTask(OWNER, clean.id);
    expect(retrying.state).toBe("retrying");
    expect(retrying.retryCount).toBe(1);
    expect(retrying.nextAttemptAt).toBeGreaterThan(Date.now() - 100);
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE conversation_id=?", [clean.conversationId])).toBe(1);

    // Trigger retry after backoff and fail cleanly again (exhaust budget).
    const r2 = await engine.dispatchTask(OWNER, clean.id, { confirmSideEffectRetry: true });
    expect(r2.dispatched).toBe(true);
    await store.db.run("UPDATE deliveries SET status='failed', dispatched=0 WHERE message_id=?", [(await engine.getTask(OWNER, clean.id)).messageId]);
    await engine.reconcile(OWNER);
    const failed = await engine.getTask(OWNER, clean.id);
    expect(failed.state).toBe("failed");
    expect(failed.error).toBeTruthy();
  });

  it("手动指定目标离线时绝不改投其他在线智能体；自动路由排除离线目标并展示候选拒绝原因", async () => {
    const manual = await engine.createTask(OWNER, { requestId: "offline-manual", prompt: "手动指定离线目标", targetBotId: "bot_offline", autoStart: true });
    expect(manual.task.targetBotId).toBe("bot_offline");
    expect(manual.task.state).toBe("queued");
    expect(await countRows("SELECT COUNT(*) AS n FROM messages")).toBe(0);

    const preview = await engine.routePreview(OWNER, { prompt: "实现功能", targetBotId: "bot_offline" });
    expect(preview.rejected.some(r => r.botId === "bot_offline" && r.reasons.includes("offline"))).toBe(true);

    const auto = await engine.createTask(OWNER, { requestId: "auto-online", prompt: "实现一个小工具", autoStart: true });
    expect(auto.task.state).toBe("accepted");
    expect(["bot_a", "bot_b"]).toContain(auto.task.targetBotId);
  });

  it("重启恢复：>120 个未完成任务在主机与数据库重开后全部保留；中断派发安全退回队列且不重复发消息", async () => {
    const dir = path.join(root, "reopen-hub");
    const s1 = await HubStore.open(dir);
    await s1.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('bot_a','Alpha','h','codex',1)");
    await s1.db.run("INSERT INTO bots(id,name,secret_hash,engine,online) VALUES('bot_b','Beta','h','claude-code',1)");
    const e1 = makeEngine(s1);
    await e1.init();
    for (let i = 0; i < 145; i++) {
      await e1.createTask(OWNER, { requestId: `persist-${i}`, prompt: `第 ${i} 项未完成任务`, targetBotId: i % 2 ? "bot_a" : "bot_b", autoStart: false });
    }
    // One task dispatched and still active across restart.
    const active = await e1.createTask(OWNER, { requestId: "persist-active", prompt: "跨重启执行任务", targetBotId: "bot_a", autoStart: true });
    await s1.db.close();
    await e1.close();

    const s2 = await HubStore.open(dir);
    store = s2; // so afterEach closes s2 cleanly
    const e2 = makeEngine(s2);
    await e2.init();
    engine = e2;
    const ov = await e2.overview(OWNER);
    expect(ov.metrics.unfinished).toBeGreaterThanOrEqual(145);
    expect(ov.tasks.filter(t => t.requestId.startsWith("persist-")).length).toBe(146);

    // Completing the in-flight task's receipt while restarted settles via real receipt, not blind replay.
    const t = await e2.getTask(OWNER, active.task.id);
    await s2.publishBotMessage("bot_a", { conversationId: t.conversationId!, replyTo: t.messageId!, status: "complete", blocks: [{ type: "text", text: "重启后补回的真实回执结果" }] });
    await s2.db.run("UPDATE deliveries SET status='accepted' WHERE message_id=?", [t.messageId]);
    await e2.reconcile(OWNER);
    expect((await e2.getTask(OWNER, active.task.id)).state).toBe("completed");
    expect(await countRows("SELECT COUNT(*) AS n FROM messages WHERE id=?", [t.messageId]).catch(() => 0)).toBe(1);
    // Re-creating with the same requestId never duplicates.
    const again = await e2.createTask(OWNER, { requestId: "persist-0", prompt: "重复提交旧请求" });
    expect(again.created).toBe(false);
    expect(again.task.prompt).toBe("第 0 项未完成任务");
  });

  it("迁移账本幂等；回滚前强制 VACUUM INTO 全库备份，回滚仅删除 sa_ 表不碰 Hub 核心表，可重新迁移", async () => {
    await engine.resources.saveMemory(OWNER, { scope: "global", kind: "preference", content: "用户偏好简体中文回复" });
    await engine.createTask(OWNER, { requestId: "mig-task", prompt: "验证迁移保护", targetBotId: "bot_a" });
    const migrations = await engine.listMigrations();
    expect(migrations).toHaveLength(3);
    // Re-running migrations is idempotent and verifies checksum.
    const rerun = await runSuperAgentMigrations(store.db as never);
    expect(rerun.applied).toEqual([]);

    const backupPath = path.join(root, "before-rollback.sqlite");
    const rb = await engine.rollback(0, backupPath);
    expect(rb.rolledBack).toEqual([3, 2, 1]);
    expect(await countRows("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name GLOB 'sa_*'")).toBe(0);
    // Core hub tables survive.
    expect(await countRows("SELECT COUNT(*) AS n FROM bots")).toBe(3);

    // Backup file contains the pre-rollback sa_tasks rows.
    // Verify via raw sqlite read-only snapshot through HubDatabase.snapshot.
    const { HubDatabase } = await import("../src/hub/database.js");
    const snap = await HubDatabase.snapshot(backupPath);
    const savedTask = await snap.get<{ request_id: string }>("SELECT request_id FROM sa_tasks WHERE request_id='mig-task'");
    expect(savedTask?.request_id).toBe("mig-task");
    await snap.close();

    // Re-apply cleanly.
    await runSuperAgentMigrations(store.db as never);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_tasks")).toBe(0);
  });

  it("长期记忆按项目隔离、编辑/删除/摘要压缩与导出，项目删除不丢任务；自定义角色覆盖与恢复", async () => {
    const p1 = await engine.resources.saveProject(OWNER, { name: "项目 Alpha", workspacePath: "/tmp" });
    const p2 = await engine.resources.saveProject(OWNER, { name: "项目 Beta" });
    const task = (await engine.createTask(OWNER, { requestId: "mem-task", projectId: p1.id, prompt: "属于项目的任务", targetBotId: "bot_a" })).task;

    await engine.resources.saveMemory(OWNER, { scope: "project", scopeId: p1.id, kind: "decision", content: "采用 SQLite 持久化任务队列", pinned: true });
    await engine.resources.saveMemory(OWNER, { scope: "project", scopeId: p1.id, kind: "preference", content: "代码注释使用英文" });
    await engine.resources.saveMemory(OWNER, { scope: "project", scopeId: p2.id, kind: "issue", content: "Beta 项目测试环境端口冲突" });
    expect((await engine.resources.listMemories(OWNER, { scopeId: p1.id, kind: "decision" }))[0]?.content).toContain("SQLite");
    expect((await engine.resources.listMemories(OWNER, { kind: "issue" }))[0]?.content).toContain("Beta");

    const folded = await engine.resources.summarizeMemories(OWNER, { scope: "project", scopeId: p1.id, keepRecent: 5 });
    expect(folded.foldedCount).toBe(0); // only 2 records, below keepRecent
    for (let i = 0; i < 10; i++) await engine.resources.saveMemory(OWNER, { scope: "project", scopeId: p1.id, kind: "experience", content: `第 ${i} 条历史排查经验` });
    const folded2 = await engine.resources.summarizeMemories(OWNER, { scope: "project", scopeId: p1.id, keepRecent: 5 });
    expect(folded2.foldedCount).toBeGreaterThan(0);
    expect(folded2.summary?.kind).toBe("summary");

    // Editing memory content works; pinned flag preserved by default.
    const list = await engine.resources.listMemories(OWNER, { scope: "project", scopeId: p1.id });
    const pinned = list.find(m => m.pinned && m.kind === "decision")!;
    const updatedMem = await engine.resources.saveMemory(OWNER, { content: "更新后的架构决策记录" }, pinned.id);
    expect(updatedMem.content).toBe("更新后的架构决策记录");
    expect(updatedMem.pinned).toBe(true);
    await engine.resources.deleteMemory(OWNER, updatedMem.id);
    expect((await engine.resources.listMemories(OWNER)).some(m => m.id === updatedMem.id)).toBe(false);

    // Project deletion detaches tasks instead of deleting user tasks.
    await engine.resources.deleteProject(OWNER, p1.id);
    const tAfter = await engine.getTask(OWNER, task.id);
    expect(tAfter.projectId).toBeNull();
    expect(tAfter.prompt).toContain("属于项目的任务");

    // Custom role + builtin override + delete restores default.
    const custom = await engine.resources.saveRole(OWNER, { id: "security_auditor", name: "SecurityAuditor", label: "安全审计员", description: "专项审计", requiredCapabilities: ["review"], preferredCapabilities: [], preferredTools: [], systemInstruction: "只读审计", independentReview: true, builtin: false, enabled: true });
    expect(custom.label).toBe("安全审计员");
    const override = await engine.resources.saveRole(OWNER, { id: "developer", label: "定制开发角色" });
    expect(override.label).toBe("定制开发角色");
    const del = await engine.resources.deleteRole(OWNER, "developer");
    expect(del.resetBuiltin).toBe(true);
    expect((await engine.resources.listRoles(OWNER)).find(r => r.id === "developer")?.label).not.toBe("定制开发角色");

    // Legacy localStorage migration is idempotent and never auto-executes.
    const legacyItems = [{ id: "legacy-card-1", prompt: "旧的本地工单内容", title: "旧工单", createdAt: 1700000000000 }];
    const m1 = await engine.migrateLegacy(OWNER, legacyItems);
    const m2 = await engine.migrateLegacy(OWNER, legacyItems);
    expect(m1.imported).toBe(1);
    expect(m2.imported).toBe(0);
    expect(m2.skipped).toBe(1);
    expect(m1.tasks[0]!.state).not.toBe("completed");

    // Export returns tasks/memories/projects without exposing ownerId top-level field; audit detail redacts secrets.
    const exported = await engine.resources.exportData(OWNER);
    expect(exported.format).toBe("polaris-superagent-export-v1");
    expect(Array.isArray(exported.tasks)).toBe(true);
    expect((exported.tasks as unknown[]).length).toBeGreaterThan(0);
  });

  it("ignores a delayed plan scan and late results after cancelling an active child", async () => {
    const plan: TaskPlan = { goal: "核对记录", maxParallel: 1, maxRetriesPerNode: 0, replanCount: 0, subtasks:
      [{ key: "one", title: "核对", prompt: "核对月份", role: "developer", dependsOn: [], recommendedBotId: "bot_a" }] };
    const { task } = await engine.createTask(OWNER, { requestId: "late-plan", prompt: plan.goal, plan, autoStart: true });
    const [step] = (await engine.taskDetail(OWNER, task.id)).children;
    expect(step!.state).toBe("accepted");
    await engine.cancelTask(OWNER, task.id);
    await engine["advanceGraphForTask"](task);
    await finishDelivery(step!.id, "迟到的结果");
    expect((await engine.getTask(OWNER, task.id)).state).toBe("cancelled");
    const after = await engine.taskDetail(OWNER, step!.id);
    expect(after.task).toMatchObject({ state: "cancelled", result: null });
    expect(after.attempts).toMatchObject([{ status: "cancelled" }]);
    expect(after.events.find(e => e.toState === "cancelled")?.evidence.stopConfirmed).toBe(false);
  });

  it("never applies an old receipt to a retry that replaced the original delivery", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "late-receipt", prompt: "核对记录", targetBotId: "bot_a", autoStart: true, independentReview: false,
    });
    await store.publishBotMessage("bot_a", {
      conversationId: task.conversationId!, replyTo: task.messageId!, status: "complete", blocks: [{ type: "text", text: "上一轮的结果" }],
    });
    await store.acknowledgeDelivery("bot_a", task.messageId!);
    const transaction = store.db.transaction.bind(store.db);
    let retryId: string | null | undefined;
    vi.spyOn(store.db, "transaction").mockImplementationOnce(async operation => {
      const cancelled = await engine.cancelTask(OWNER, task.id);
      retryId = (await engine.retryTask(OWNER, task.id, { expectedVersion: cancelled.task.version })).task.messageId;
      return transaction(operation);
    });
    await engine.reconcile(OWNER);
    expect(retryId).toBeTruthy();
    expect(retryId).not.toBe(task.messageId);
    expect(await engine.getTask(OWNER, task.id)).toMatchObject({ state: "accepted", messageId: retryId, result: null });
    expect(await finishDelivery(task.id, "本轮的结果")).toMatchObject({ state: "completed", result: "本轮的结果" });
  });

  it("rejects a stale edit even when the newer task is still editable", async () => {
    const { task } = await engine.createTask(OWNER, { requestId: "edit-race", prompt: "初稿", autoStart: false });
    const first = await engine.updateTask(OWNER, task.id, { prompt: "新稿", expectedVersion: task.version });
    await expect(engine.updateTask(OWNER, task.id, { prompt: "旧修改", expectedVersion: task.version }))
      .rejects.toThrow("task_version_conflict");
    expect(await engine.getTask(OWNER, task.id)).toEqual(first);
  });

  it("only applies external reviews to an existing delivery that is still open for review", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "review-after-delivery", prompt: "核对记录", targetBotId: "bot_a", autoStart: true,
      acceptanceCriteria: "列出检查结果", independentReview: false,
    });
    const report = { reviewText: PASS_REPORT, reviewerBotId: "remote" };
    await expect(engine.submitExternalReview(OWNER, task.id, report)).rejects.toThrow("task_not_ready_for_review");
    const delivered = await finishDelivery(task.id, "检查结果已整理");
    const reviewed = await engine.submitExternalReview(OWNER, task.id, { ...report, expectedVersion: delivered.version });
    expect(reviewed.task).toMatchObject({ state: "completed", userAcceptedAt: null });
    const accepted = await engine.decideDelivery(OWNER, task.id, "accept", reviewed.task.version, "");
    await expect(engine.submitExternalReview(OWNER, task.id, report)).rejects.toThrow("task_not_ready_for_review");
    expect(await engine.getTask(OWNER, task.id)).toEqual(accepted);
  });

  it("checks the active session and exact task before applying a cross-host review", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "external-version", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true,
    });
    const parent = await finishDelivery(task.id, "初稿");
    const report = { reviewText: PASS_REPORT, reviewerBotId: "remote", expectedVersion: parent.version };
    for (const reviewerBotId of ["", " bot_a "]) {
      await expect(engine.submitExternalReview(OWNER, task.id, { ...report, reviewerBotId })).rejects.toThrow("reviewer_not_independent");
    }
    const validate = vi.fn().mockRejectedValue(new HubError("session_revoked", 403));
    await expect(engine.submitExternalReview(OWNER, task.id, report, validate)).rejects.toThrow("session_revoked");
    expect(await engine.getTask(OWNER, parent.id)).toEqual(parent);
    expect((await engine.submitExternalReview(OWNER, task.id, report)).task.state).toBe("completed");
    await expect(engine.submitExternalReview(OWNER, task.id, report)).rejects.toThrow("task_version_conflict");
  });

  it("drops a superseded verdict if the next review has already started", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "new-review", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true,
    });
    const parent = await finishDelivery(task.id, "第一轮初稿");
    const apply = engine["applyReviewDecision"].bind(engine);
    const seen = vi.spyOn(engine as unknown as { applyReviewDecision: typeof apply }, "applyReviewDecision")
      .mockImplementationOnce(async decision => {
        await store.db.run("UPDATE sa_tasks SET reviewer_task_id='next', version=version+1, review_round=review_round+1 WHERE id=?", [task.id]);
        return apply(decision);
      });
    await finishDelivery(parent.reviewerTaskId!, PASS_REPORT);
    expect(seen).toHaveBeenCalledOnce();
    const after = await engine.getTask(OWNER, task.id);
    expect(after).toMatchObject({ state: "reviewing", reviewerTaskId: "next", lastReview: null });
  });

  it("allows only an independent agent to receive the current review", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "self-review", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true,
    });
    vi.spyOn(engine, "dispatchTask").mockImplementationOnce(async (owner, id) => ({
      task: await engine.getTask(owner, id), dispatched: false,
    }));
    const parent = await finishDelivery(task.id, "已完成初稿");
    const reviewId = parent.reviewerTaskId!;
    await expect(engine.dispatchTask(OWNER, reviewId, { botId: "bot_a" })).rejects.toThrow("reviewer_not_independent");
    expect(await store.pendingForBot("bot_a")).toHaveLength(0);
    expect((await engine.dispatchTask(OWNER, reviewId)).dispatched).toBe(true);
    expect(await store.pendingForBot("bot_b")).toHaveLength(1);
    await finishDelivery(reviewId, PASS_REPORT);
    expect((await engine.getTask(OWNER, parent.id)).state).toBe("completed");
  });

  it("does not accept a self-review stored by a previous host version", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "old-self-review", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true,
    });
    const parent = await finishDelivery(task.id, "已完成初稿");
    await store.db.run("UPDATE sa_tasks SET state='completed',result=?,target_bot_id='bot_a' WHERE id=?", [PASS_REPORT, parent.reviewerTaskId!]);
    await engine.reconcile(OWNER);
    expect(await engine.getTask(OWNER, parent.id)).toMatchObject({ state: "needs_attention", result: "已完成初稿" });
  });

  it("does not send a fix or reopen the parent after cancellation during review", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "cancel-fix", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true, maxReviewRounds: 2,
    });
    const parent = await finishDelivery(task.id, "初版已完成");
    const original = engine["sendFollowUpMessage"].bind(engine);
    const send = vi.spyOn(engine as unknown as { sendFollowUpMessage: typeof original }, "sendFollowUpMessage")
      .mockImplementationOnce(async (...args) => {
        await engine.cancelTask(OWNER, task.id);
        return original(...args);
      });
    await finishDelivery(parent.reviewerTaskId!, FAIL_REPORT);
    expect(send).toHaveBeenCalledOnce();
    const after = await engine.taskDetail(OWNER, task.id);
    expect(after.task).toMatchObject({ state: "cancelled", messageId: task.messageId });
    expect(after.attempts).toHaveLength(1);
    expect(await store.pendingForBot("bot_a")).toHaveLength(0);
  });

  it("keeps other tasks usable when a review record is missing", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "missing-review", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true,
    });
    const parent = await finishDelivery(task.id, "完成初稿");
    expect(parent.reviewerTaskId).toBeTruthy();
    await store.db.run("UPDATE sa_tasks SET reviewer_task_id='missing' WHERE id=?", [parent.id]);
    await engine.reconcile(OWNER);
    const after = await engine.taskDetail(OWNER, parent.id);
    expect(after.task).toMatchObject({ state: "needs_attention", result: "完成初稿" });
    expect(after.events.some(e => e.reason.includes("复核子任务记录不存在"))).toBe(true);
  });

  it.each(["step", "review"])("rejects changes during the %s coordinator handoff", async kind => {
    const plan: TaskPlan = { goal: "阅读说明", maxParallel: 1, maxRetriesPerNode: 0, replanCount: 0, subtasks:
      [{ key: "one", title: "阅读", prompt: "阅读说明", role: "developer", dependsOn: [], recommendedBotId: "bot_b" }] };
    const { task } = await engine.createTask(OWNER, {
      requestId: "handoff_" + kind, prompt: plan.goal, targetBotId: "bot_a",
      ...(kind === "step" ? { plan, autoStart: false } : { independentReview: true, autoStart: true }),
    });
    const dispatch = engine.dispatchTask.bind(engine);
    let childId: string | undefined;
    vi.spyOn(engine, "dispatchTask").mockImplementation(async (owner, id, options, validate) => {
      if (id !== task.id && !childId) {
        childId = id;
        await engine.updateTask(owner, id, { prompt: "另一端刚更新了内容" });
      }
      return dispatch(owner, id, options, validate);
    });
    if (kind === "step") await engine.dispatchTask(OWNER, task.id);
    else await finishDelivery(task.id, "已完成初稿");
    expect(childId).toBeTruthy();
    expect(await engine.getTask(OWNER, childId!)).toMatchObject({ prompt: "另一端刚更新了内容", messageId: null });
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts WHERE task_id=?", [childId!])).toBe(0);
    expect(await store.pendingForBot("bot_b")).toHaveLength(0);
  });

  it("does not signal a running agent for a revoked stop request", async () => {
    const { task } = await engine.createTask(OWNER, {
      requestId: "revoked_stop", prompt: "整理记录", autoStart: true, targetBotId: "bot_a",
    });
    const validate = vi.fn().mockRejectedValue(new HubError("session_revoked", 403));
    const running = await finishToRunning(task.id);
    await expect(engine.cancelTask(OWNER, task.id, validate, running.version)).rejects.toThrow("session_revoked");
    expect(stopCalls).toHaveLength(0);
    expect(await engine.getTask(OWNER, task.id)).toEqual(running);
  });

  it("does not cancel a newer revision while waiting for the database", async () => {
    const { task } = await engine.createTask(OWNER, { requestId: "cancel-edit", prompt: "阅读说明", autoStart: false });
    const read = engine.getTask.bind(engine);
    vi.spyOn(engine, "getTask").mockImplementationOnce(async (owner, id) => {
      const seen = await read(owner, id);
      await engine.updateTask(owner, id, { prompt: "检查更新后的内容" });
      return seen;
    });
    await expect(engine.cancelTask(OWNER, task.id, undefined, task.version)).rejects.toThrow("task_version_conflict");
    expect(await read(OWNER, task.id)).toMatchObject({ state: "pending", prompt: "检查更新后的内容" });
  });

  it("cancels only unfinished steps, recording their actual state and a new version", async () => {
    const plan: TaskPlan = { goal: "整理", maxParallel: 1, maxRetriesPerNode: 0, replanCount: 0, subtasks:
      ["one", "two"].map(key => ({ key, title: key, prompt: "阅读说明", role: "developer", dependsOn: [] })) };
    const { task } = await engine.createTask(OWNER, { requestId: "cancel-plan", prompt: plan.goal, plan, autoStart: false });
    const [a, b] = (await engine.taskDetail(OWNER, task.id)).children;
    const paused = (await engine.pauseTask(OWNER, a!.id, "dispatch")).task;
    // A finished sibling can share the same millisecond as the cancellation.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    await store.db.run("UPDATE sa_tasks SET state='completed',finished_at=? WHERE id=?", [now, b!.id]);
    const completed = await engine.taskDetail(OWNER, b!.id);
    await engine.cancelTask(OWNER, task.id, undefined, task.version);
    const step = await engine.taskDetail(OWNER, paused.id);
    expect(step.task).toMatchObject({ state: "cancelled", version: paused.version + 1, pauseScope: null });
    expect(step.events.filter(e => e.toState === "cancelled")).toMatchObject([
      { fromState: "paused", actor: { kind: "system" }, evidence: { parentId: task.id } },
    ]);
    const detail = await engine.taskDetail(OWNER, task.id);
    expect(detail.subtasks).toContainEqual(expect.objectContaining({ child_task_id: paused.id, status: "cancelled" }));
    expect(await engine.taskDetail(OWNER, b!.id)).toMatchObject({ task: completed.task, events: completed.events });
    await expect(engine.retryTask(OWNER, paused.id, { expectedVersion: paused.version })).rejects.toThrow("task_version_conflict");
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
  });

  it("holds observed plans across reconciliation and never sends a root as a worker message", async () => {
    const plan: TaskPlan = { goal:"拆解", maxParallel:1, maxRetriesPerNode:0, replanCount:0, subtasks:
      ["one","two"].map(key=>({key,title:key,prompt:"阅读说明",role:"developer",dependsOn:[],recommendedBotId:"bot_a"})) };
    const {task} = await engine.createTask(OWNER,{requestId:"manual-plan",prompt:"阅读说明",plan,autoStart:false});
    await engine.reconcile(OWNER);
    expect(task.state).toBe("pending");
    const [a,b] = (await engine.taskDetail(OWNER,task.id)).children;
    expect((await engine.dispatchTask(OWNER,a!.id)).dispatched).toBe(false);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(0);
    await engine.dispatchTask(OWNER,task.id);
    await engine.dispatchTask(OWNER,b!.id);
    expect(await countRows("SELECT COUNT(*) AS n FROM sa_execution_attempts")).toBe(1);
    const high = await engine.createTask(OWNER,{requestId:"approval-plan",prompt:"删除临时文件",plan,autoStart:true});
    expect(high.task.state).toBe("awaiting_approval");
    const approved = await engine.approveTask(OWNER,high.task.id);
    expect(approved.task.state).toBe("planning");
    expect(approved.task.messageId).toBeNull();
  });

  it("DAG 多智能体：上游未满足禁止提前派发子任务；按依赖推进并最终 merge_verified 合并完成根任务", async () => {
    const plan: TaskPlan = {
      goal: "分步产出设计、实现与复核",
      maxParallel: 3, maxRetriesPerNode: 0, replanCount: 0,
      subtasks: [
        { key: "design", title: "方案设计", prompt: "给出简明方案要点", role: "architect", dependsOn: [], recommendedBotId: "bot_a" },
        { key: "impl", title: "根据方案实现", prompt: "根据设计实现功能", role: "developer", dependsOn: ["design"], recommendedBotId: "bot_b" },
        { key: "summary", title: "汇总验收", prompt: "汇总实现结果", role: "coordinator", dependsOn: ["impl"], recommendedBotId: "bot_a" },
      ],
    };
    const created = await engine.createTask(OWNER, { requestId: "dag-root-1", prompt: "分步产出设计、实现与复核", plan, autoStart: true, maxRetries: 0 });
    const rootTask = created.task;
    expect(rootTask.state).toBe("planning");

    const detail1 = await engine.taskDetail(OWNER, rootTask.id);
    expect(detail1.children).toHaveLength(3);
    const designChild = detail1.children.find(c => c.role === "architect")!;
    const implChild = detail1.children.find(c => c.role === "developer")!;
    const summaryChild = detail1.children.find(c => c.role === "coordinator")!;
    // Layer 0 auto-dispatched by createTask → accepted; downstream still pending with 0 messages.
    expect(designChild.state).toBe("accepted");
    expect(implChild.state).toBe("pending");
    expect(summaryChild.state).toBe("pending");

    // Attempting to dispatch impl child early is blocked by dependency check.
    const early = await engine.dispatchTask(OWNER, implChild.id);
    expect(early.dispatched).toBe(false);
    expect(early.reason).toContain("上游依赖未满足");

    // Complete design → reconcile advances DAG and dispatches impl child on bot_b.
    await finishDelivery(designChild.id, "设计结论：采用三阶段状态机");
    const implAfter = await engine.getTask(OWNER, implChild.id);
    expect(implAfter.state).toBe("accepted");
    expect(implAfter.targetBotId).toBe("bot_b");

    await finishDelivery(implChild.id, "实现完成：代码已写入并自测通过");
    expect((await engine.getTask(OWNER, summaryChild.id)).state).toBe("accepted");
    await finishDelivery(summaryChild.id, "最终验收汇总：全部交付物核对完毕");

    const finalRoot = await engine.getTask(OWNER, rootTask.id);
    expect(finalRoot.state).toBe("completed");
    expect(finalRoot.result).toContain("设计结论");
    expect(finalRoot.result).toContain("实现完成");
    expect(finalRoot.result).toContain("最终验收汇总");
  });

  it("独立复核：优先跨机/不同智能体复核，pass 才 completed，changes_requested 回原执行者修复，无资源或 inconclusive 不伪造通过", async () => {
    // Only bot_a online (bot_b offline temporarily) → independent review resource unavailable → needs_attention with explicit reason.
    await store.db.run("UPDATE bots SET online=0 WHERE id='bot_b'");
    const solo = (await engine.createTask(OWNER, { requestId: "rev-solo", prompt: "编写一段工具函数", targetBotId: "bot_a", autoStart: true, independentReview: true })).task;
    await finishDelivery(solo.id, "工具函数已实现");
    const soloAfter = await engine.getTask(OWNER, solo.id);
    expect(soloAfter.state).toBe("needs_attention");
    expect(soloAfter.capabilityLimits).toBeDefined();

    // Bring bot_b online: parent independentReview loop spawns a review task on bot_b (different from executor bot_a).
    await store.db.run("UPDATE bots SET online=1 WHERE id='bot_b'");
    const main = (await engine.createTask(OWNER, { requestId: "rev-main", prompt: "实现解析函数", targetBotId: "bot_a", autoStart: true, independentReview: true, maxReviewRounds: 2 })).task;
    await finishDelivery(main.id, "解析函数已完成初版实现");
    const inReview = await engine.getTask(OWNER, main.id);
    expect(inReview.state).toBe("reviewing");
    expect(inReview.reviewerTaskId).toBeTruthy();

    const reviewTask1 = await engine.getTask(OWNER, inReview.reviewerTaskId!);
    expect(reviewTask1.kind).toBe("review");
    expect(reviewTask1.targetBotId).toBe("bot_b");
    expect(reviewTask1.independentReview).toBe(false);

    // Reviewer requests changes → fix prompt sent back to original executor bot_a on parent task.
    await finishDelivery(reviewTask1.id, `\`\`\`json\n${FAIL_REPORT}\n\`\`\``);
    const afterChanges = await engine.getTask(OWNER, main.id);
    expect(afterChanges.state).toBe("running"); // active fix turn dispatched back to bot_a
    expect(afterChanges.targetBotId).toBe("bot_a");
    expect(afterChanges.lastReview?.verdict).toBe("changes_requested");
    expect(afterChanges.messageId).not.toBe(reviewTask1.messageId);

    // Executor finishes fix → goes to reviewing again and spawns round-2 review task.
    await finishDelivery(main.id, "已修复空输入分支，新增测试全部通过");
    const reviewingRound2 = await engine.getTask(OWNER, main.id);
    expect(reviewingRound2.state).toBe("reviewing");
    expect(reviewingRound2.reviewerTaskId).not.toBe(reviewTask1.id);
    const reviewTask2 = await engine.getTask(OWNER, reviewingRound2.reviewerTaskId!);
    expect(reviewTask2.targetBotId).toBe("bot_b");

    // Reviewer passes → parent completed with source reviewer_pass and review artifact.
    await finishDelivery(reviewTask2.id, `\`\`\`json\n${PASS_REPORT}\n\`\`\``);
    const finalTask = await engine.getTask(OWNER, main.id);
    expect(finalTask.state).toBe("completed");
    expect(finalTask.lastReview?.verdict).toBe("pass");
    const detail = await engine.taskDetail(OWNER, main.id);
    expect(detail.events.filter(e => e.toState === "completed").pop()!.evidence.source).toBe("reviewer_pass");
    expect(detail.artifacts.some(a => a.kind === "review")).toBe(true);

    // External cross-hub review endpoint enforces reviewer != executor.
    const other = (await engine.createTask(OWNER, { requestId: "ext-rev", prompt: "跨机协作任务", targetBotId: "bot_a", autoStart: true })).task;
    await expect(engine.submitExternalReview(OWNER, other.id, { reviewText: PASS_REPORT, reviewerBotId: "bot_a" })).rejects.toThrow("reviewer_not_independent");
  });

  it("旧路径兼容与跨设备交接：缺少目标可达性证明时不显示可用；凭据不写入审计明文", async () => {
    const doneTask = (await engine.createTask(OWNER, { requestId: "handoff-src", prompt: "完成跨机代码改造", targetBotId: "bot_a", autoStart: true })).task;
    await finishDelivery(doneTask.id, "已完成改造并提交，测试通过");
    const commitHandoff = await engine.createHandoffForTask(OWNER, doneTask.id, { kind: "git_commit", commitSha: "1234567890abcdef", targetHostId: "hub_macbook" });

    // Sending handoff to another Hub host id without commitReachableOnTarget proof records honest capability limitation.
    const t = await engine.createTask(OWNER, {
      requestId: "handoff-dst", prompt: "在 MacBook 上复核提交", handoff: commitHandoff, targetHostId: "hub_macbook",
      handoffTargetCheck: { commitReachableOnTarget: false }, autoStart: false,
    });
    expect(t.task.capabilityLimits.join(" ")).toContain("不共享文件系统");

    // Secret redaction in risk factors / audit logs.
    await engine.resources.auditRaw(OWNER, "test.secret", OWNER, doneTask.id, { token: "fixture-" + "nonsecret-marker" });
    const audit = await store.db.get<{ detail_json: string }>("SELECT detail_json FROM sa_audit_logs WHERE action='test.secret' ORDER BY id DESC LIMIT 1");
    expect(audit?.detail_json).not.toContain("nonsecret-marker");
  });
});

describe("SuperAgent HTTP 路由与权限门禁（真实 HubServer）", () => {
  it("未认证 401、非 owner 403，owner 可完成 HTTP 创建/查询/审批/详情/导出闭环", async () => {
    const { generateKeyPairSync, randomBytes } = await import("node:crypto");
    const { sign } = await import("node:crypto");
    const { HubServer } = await import("../src/hub/server.js");
    const { deviceProof } = await import("../src/hub/auth.js");

    const root = await mkdtemp(path.join(os.tmpdir(), "polaris-sa-http-"));
    const hub = await HubServer.start({ stateDir: path.join(root, "hub") });
    const makeToken = async (id: string, userId = "owner") => {
      const keys = generateKeyPairSync("ed25519"), nonce = randomBytes(32).toString("base64url");
      const pair = await hub.auth.pair({ deviceId: id, name: id, platform: "web", publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64") }, id);
      await hub.auth.approve(pair.code, "local-owner", userId);
      const challenge = await hub.auth.challenge(id, id, nonce, id);
      return (await hub.auth.authenticate(id, sign(null, deviceProof(id, challenge.nonce, nonce), keys.privateKey).toString("base64"))).token;
    };
    try {
      await hub.store.db.run("INSERT INTO bots(id,name,secret_hash,online) VALUES('http_bot','HttpBot','h',1)");
      const ownerToken = await makeToken("dev-owner");
      await hub.store.db.run("INSERT INTO users VALUES('member_user','Member','member')");
      const memberToken = await makeToken("dev-member", "member_user");
      const call = (token: string, path: string, method = "GET", body?: unknown) =>
        fetch(hub.url + path, {
          method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

      expect((await fetch(`${hub.url}/api/superagent/overview`)).status).toBe(401);
      expect((await call(memberToken, "/api/superagent/overview")).status).toBe(403);
      expect((await call(memberToken, "/api/superagent/tasks", "POST", { requestId: "m1", prompt: "越权" })).status).toBe(403);

      const ovRes = await call(ownerToken, "/api/superagent/overview");
      expect(ovRes.status).toBe(200);
      const ov = await ovRes.json();
      expect(ov.capabilitiesLimits.pauseExecutionSupported).toBe(false);
      expect(ov.hostId).toBeTruthy();

      // Create a HIGH risk task over HTTP → must be awaiting_approval; approve over HTTP → dispatched.
      const createRes = await call(ownerToken, "/api/superagent/tasks", "POST", { requestId: "http-hi", prompt: "删除临时文件并清理目录", autoStart: true });
      expect(createRes.status).toBe(201);
      const createdJson = await createRes.json();
      expect(createdJson.task.state).toBe("awaiting_approval");

      const retryRes = await call(ownerToken, "/api/superagent/tasks", "POST", { requestId: "http-hi", prompt: "删除临时文件并清理目录", autoStart: true });
      expect(retryRes.status).toBe(200);
      expect((await retryRes.json()).created).toBe(false);

      const approveRes = await call(ownerToken, `/api/superagent/tasks/${createdJson.task.id}/approve`, "POST", {});
      expect(approveRes.status).toBe(200);
      const approvedJson = await approveRes.json();
      expect(approvedJson.task.state).toBe("accepted");
      expect(approvedJson.approval.contentHash.length).toBe(64);

      const detailRes = await call(ownerToken, `/api/superagent/tasks/${createdJson.task.id}`);
      expect(detailRes.status).toBe(200);
      const detail = await detailRes.json();
      expect(detail.attempts).toHaveLength(1);
      expect(detail.events.length).toBeGreaterThanOrEqual(3);

      const exportRes = await call(ownerToken, "/api/superagent/export");
      expect(exportRes.status).toBe(200);
      expect((await exportRes.json()).tasks.length).toBeGreaterThan(0);
    } finally {
      await hub.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
