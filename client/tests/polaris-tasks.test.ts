import { afterEach, expect, it, vi } from "vitest";
import type { AgentCapabilityProfile } from "../../src/superagent/types.js";
import {
  analyzeSuperAgentTask,
  createSuperAgentTicket,
  submitTicket,
  type SuperAgentHostSource,
} from "../src/superagent-store.js";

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
  const hosts = [{ id: "h", bots: [{ id: "A", online: 1 }], connection }] as unknown as SuperAgentHostSource[];
  await expect(submitTicket(ticket, hosts, false)).rejects.toThrow("timeout");
  connection.identity.hubPublicKey = "other";
  await expect(submitTicket(ticket, hosts, true)).rejects.toThrow("账号");
  connection.identity.hubPublicKey = "first";
  await submitTicket(ticket, hosts, true, { hostId: "different", botId: "B" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
  expect(request.mock.calls[1]![1]).toMatchObject({ autoStart: false, targetBotId: "A", requestId: ticket.id });
});
