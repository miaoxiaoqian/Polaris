import { afterEach, expect, it, vi } from "vitest";
import { taskBotLabel } from "../src/bot-references.js";
import type { AgentCapabilityProfile } from "../../src/superagent/types.js";
import {
  analyzeSuperAgentTask,
  createSuperAgentTicket,
  submitTicket,
  ownerSnapshot,
  type SuperAgentSnapshot,
  type SuperAgentHostSource,
} from "../src/superagent-store.js";

it("keeps recorded names on handoffs and only disambiguates within one host", () => {
  const one = { id: "local_101010", name: "编辑" };
  const two = { id: "local_202020", name: "编辑" };
  const label = taskBotLabel([one, two, { id: "renamed", name: "计划助手" }]);
  expect(label(one.id)).toBe("编辑 · 101010");
  expect(label(two.id, two.name)).toBe("编辑 · 202020");
  expect(label(undefined, "编辑")).toBe("编辑");
  expect(label("renamed", "旧名字")).toBe("旧名字");
  expect(label("renamed", "编辑")).toBe("编辑 · renamed");
  expect(label("missing")).toBe("");
  expect(taskBotLabel([one])(one.id)).toBe("编辑");
});

const profile = (botId: string, options: Partial<AgentCapabilityProfile> = {}) =>
  ({
    name: botId,
    botId,
    hostId: "h",
    hostName: "Lab",
    online: true,
    hostOnline: true,
    hasPermission: true,
    capabilityTags: ["coding"],
    tools: null,
    currentLoad: 0,
    maxConcurrency: 1,
    successRate: null,
    avgResponseMs: null,
    costScore: null,
    quotaRemaining: null,
    successSampleCount: 0,
    contextCapacityTokens: null,
    unknownFields: [],
    ...options,
  }) as AgentCapabilityProfile;

afterEach(() => vi.unstubAllGlobals());

it("filters unavailable candidates before ranking and does not reroute ambiguous explicit targets", () => {
  const rows = [
    profile("Codex CLI", { online: false }),
    profile("Read", { readOnly: true }),
    profile("Full", { currentLoad: 1 }),
    profile("Ready"),
  ];
  expect(analyzeSuperAgentTask("修复按钮", rows)?.targetBotId).toBe("Ready");
  expect(analyzeSuperAgentTask("@codex 修复按钮", rows)).toBeUndefined();
  expect(analyzeSuperAgentTask("@codex 修复按钮", [profile("Codex A"), profile("Codex B")])).toBeUndefined();
  expect(analyzeSuperAgentTask("执行", rows, { hostId: "h", botId: "Read" })).toBeUndefined();
  expect(analyzeSuperAgentTask("a".repeat(2000) + "删除临时文件", rows)?.risk).toBe("high");
});

it("does not evict 121 open drafts and fails closed on a persistence error", () => {
  let value = "";
  const storage = {
    getItem: () => value,
    setItem: (_: string, v: string) => {
      value = v;
    },
  };
  vi.stubGlobal("localStorage", storage);
  const decision = analyzeSuperAgentTask("分析", [profile("A")])!;
  for (let i = 0; i < 121; i++) createSuperAgentTicket(String(i), decision, "observing", "off");
  expect(JSON.parse(value).tickets).toHaveLength(121);
  storage.setItem = () => {
    throw Error("quota");
  };
  expect(() => createSuperAgentTicket("无法持久化", decision, "observing", "auto")).toThrow("存储");
});

it("pins the original request, target and mode after an ambiguous network response", async () => {
  const decision = analyzeSuperAgentTask("整理说明", [profile("A")])!;
  const ticket = createSuperAgentTicket("整理说明", decision, "observing", "observe");
  const request = vi
    .fn()
    .mockRejectedValueOnce(Error("timeout"))
    .mockResolvedValue({ task: { id: "task", requestId: ticket.id, ownerId: "owner", state: "pending" } });
  const connection = {
    identity: { hubPublicKey: "first" },
    state: { user: { role: "owner", id: "owner" }, status: "online" },
    superAgentRequest: request,
  };
  const hosts = [
    { id: "h", bots: [{ id: "A", online: 1 }], connection },
  ] as unknown as SuperAgentHostSource[];
  await expect(submitTicket(ticket, hosts, false)).rejects.toThrow("timeout");
  connection.identity.hubPublicKey = "other";
  await expect(submitTicket(ticket, hosts, true)).rejects.toThrow("账号");
  connection.identity.hubPublicKey = "first";
  await submitTicket(ticket, hosts, true, { hostId: "different", botId: "B" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
  expect(request.mock.calls[1]![1]).toMatchObject({
    autoStart: false,
    targetBotId: "A",
    requestId: ticket.id,
  });
});

import { compareTaskEdit, startTaskEdit } from "../src/task-edit.js";

it("merges owner fields without overwriting a simultaneous edit or a clear", () => {
  const original = { text: "整理周会", category: "", notes: "待补充", criteria: "", deadline: "2028-03-01" };
  const draft = { ...startTaskEdit(original, 2), deadline: "", notes: "我的记录" };
  const concurrent = { ...original, text: "整理周会纪要" };
  const merged = compareTaskEdit(draft, concurrent, 3);
  expect(merged.conflicts).toEqual([]);
  expect(merged.mine).toEqual({
    ...concurrent,
    notes: "我的记录",
    deadline: "",
    revision: 3,
    base: concurrent,
  });
  expect(merged.theirs).toEqual(merged.mine);
  const conflict = compareTaskEdit(draft, { ...concurrent, notes: "共同记录" }, 4);
  expect(conflict.conflicts).toEqual(["notes"]);
  expect(conflict.mine).toMatchObject({
    notes: "我的记录",
    deadline: "",
    text: concurrent.text,
    revision: 4,
  });
  expect(conflict.theirs).toMatchObject({
    notes: "共同记录",
    deadline: "",
    text: concurrent.text,
    revision: 4,
  });
  expect(original.notes).toBe("待补充");
  expect(compareTaskEdit(draft, { ...concurrent, notes: "我的记录" }, 4).conflicts).toEqual([]);
});

it.each(["", "附原始条目编号"])(
  "submits exactly the inbox criteria reviewed by the owner (%s)",
  async (acceptanceCriteria) => {
    const decision = analyzeSuperAgentTask("核对任务", [profile("A")])!;
    const inbox = { taskId: crypto.randomUUID(), owner: "owner", hub: "original" };
    const ticket = createSuperAgentTicket("核对任务", decision, "observing", "observe", {
      inbox,
      acceptanceCriteria,
    });
    const request = vi.fn().mockResolvedValue({
      task: { id: inbox.taskId, requestId: ticket.id, ownerId: inbox.owner, state: "pending" },
    });
    const connection = {
      identity: { hubPublicKey: inbox.hub },
      state: { user: { role: "owner", id: inbox.owner }, status: "online" },
      superAgentRequest: request,
    };
    const hosts = [
      { id: "h", bots: [{ id: "A", online: 1 }], connection },
    ] as unknown as SuperAgentHostSource[];
    await submitTicket(ticket, hosts, false);
    expect(request).toHaveBeenCalledWith(
      "tasks",
      expect.objectContaining({
        inboxId: inbox.taskId,
        prompt: "核对任务",
        acceptanceCriteria,
        requestId: ticket.id,
        autoStart: false,
      }),
    );
  },
);

it("shows only the paired owner's inbox drafts, receipts and associated audit titles", () => {
  const decision = analyzeSuperAgentTask("处理请求", [profile("A")])!;
  const inbox = { taskId: "task", hub: "first", owner: "owner" };
  const item = createSuperAgentTicket("私人草稿", decision, "observing", "observe", { inbox });
  const receipt = {
    ...item,
    id: "posted",
    inbox: undefined,
    submission: { hostId: "h", botId: "A", hub: "first", owner: "owner", autoStart: false },
  };
  const snapshot: SuperAgentSnapshot = {
    mode: "observe",
    tickets: [item, receipt],
    audit: [
      { id: "a", at: 1, kind: "observe", ticketId: item.id, summary: item.title },
      { id: "b", at: 2, kind: "approve", ticketId: receipt.id, summary: item.title },
      { id: "c", at: 3, kind: "mode", summary: "手动确认" },
    ],
  };
  const read = (hub: string, id: string, role: string) =>
    ownerSnapshot(snapshot, [
      { id: "h", connection: { identity: { hubPublicKey: hub }, state: { user: { id, role } } } },
    ] as unknown as SuperAgentHostSource[]);
  expect(read("first", "owner", "owner")).toEqual(snapshot);
  for (const blocked of [
    read("repaired", "owner", "owner"),
    read("first", "another", "owner"),
    read("first", "owner", "member"),
    ownerSnapshot(snapshot, []),
  ]) {
    expect(blocked.tickets).toEqual([]);
    expect(blocked.audit.map((a) => a.id)).toEqual(["c"]);
  }
  expect(read("first", "owner", "owner").tickets).toHaveLength(2);
});
