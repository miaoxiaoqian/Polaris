import { describe, expect, it, vi } from "vitest";
import { contextUsageSchema } from "../src/client-protocol/context-usage.js";
import { gatewayContextUsage } from "../src/gateway/context-usage.js";
import type { GatewayTransport } from "../src/gateway/transport.js";

describe("context usage of one conversation", () => {
  const chat = { id: "chat", type: "direct", title: "Example", ownerId: "owner", botIds: ["bot"], archived: false, createdAt: 1 };
  function fixture(usage: unknown = { pressureTokens: 1200, contextWindow: 200_000 }) {
    const bridge = { handleAuthorizedMessage: vi.fn(), getContextUsage: vi.fn(async () => usage as never) };
    const transport = { requestLive: vi.fn<GatewayTransport["requestLive"]>(async () => ({ ...chat })) };
    return { bridge, transport, run: gatewayContextUsage(bridge, transport, "unused") };
  }
  it("reports what the engine says for the bound session and starts nothing", async () => {
    const f = fixture({ pressureTokens: 1200.4, contextWindow: 200_000, autoCompactTokens: 167_000 });
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true, usedTokens: 1200, windowTokens: 200_000, autoCompactTokens: 167_000 });
    expect(f.bridge.getContextUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ conversationKey: "lark:chat", passive: true }));
    expect(f.bridge.handleAuthorizedMessage).not.toHaveBeenCalled();
  });
  it("prefers the engine's projection over its last sample, as /context does", async () => {
    expect(await fixture({ pressureTokens: 100, projectedTokens: 900, contextWindow: 1000 }).run({ conversationId: "chat" })).toEqual({ supported: true, usedTokens: 900, windowTokens: 1000 });
  });
  it("has no numbers before the engine has a sample", async () => {
    for (const usage of [null, {}, { pressureTokens: 5 }, { contextWindow: 1000 }, { pressureTokens: 5, contextWindow: 0 }, { pressureTokens: Number.NaN, contextWindow: 1000 }, { pressureTokens: -1, contextWindow: 1000 }])
      expect(await fixture(usage).run({ conversationId: "chat" })).toEqual({ supported: true });
  });
  it("leaves out a compaction point that is not below the window", async () => {
    expect(await fixture({ pressureTokens: 5, contextWindow: 1000, autoCompactTokens: 1000 }).run({ conversationId: "chat" })).toEqual({ supported: true, usedTokens: 5, windowTokens: 1000 });
  });
  it("does not ask the engine for a conversation whose session binding is not applied", async () => {
    const f = fixture(); f.transport.requestLive.mockResolvedValue({ ...chat, sessionId: "unapplied" });
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true });
    expect(f.bridge.getContextUsage).not.toHaveBeenCalled();
  });
  it("discards a reading if the binding changes while the engine answers", async () => {
    const f = fixture(); f.transport.requestLive.mockResolvedValueOnce(chat).mockResolvedValue({ ...chat, sessionId: "unapplied" });
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true });
  });
  it.each<Record<string, string>>([{ id: "other" }, { bindingId: "new" }, { workspacePath: "changed" }])("never reuses a sample across a changed scope %o", async change => {
    const f = fixture(); f.transport.requestLive.mockResolvedValueOnce(chat).mockResolvedValue({ ...chat, ...change });
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true });
  });
  it("fails closed if a live check fails or returns a different conversation", async () => {
    const f = fixture();
    f.transport.requestLive.mockRejectedValueOnce(new Error("gateway_disconnected")).mockResolvedValueOnce({ ...chat, id: "other" });
    for (let i = 0; i < 2; i++) expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true });
    expect(f.bridge.getContextUsage).not.toHaveBeenCalled();
    f.transport.requestLive.mockResolvedValueOnce(chat).mockRejectedValueOnce(new Error("gateway_disconnected"));
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: true });
  });
  it("never starts another check on a replacement connection", async () => {
    const f = fixture(), controller = new AbortController();
    f.bridge.getContextUsage.mockImplementationOnce(async () => {
      controller.abort();
      return { pressureTokens: 5, contextWindow: 1000 } as never;
    });
    expect(await f.run({ conversationId: "chat" }, controller.signal)).toEqual({ supported: true });
    expect(f.transport.requestLive).toHaveBeenCalledTimes(1);
    expect(await f.run({ conversationId: "chat" }, controller.signal)).toEqual({ supported: true });
    expect(f.transport.requestLive).toHaveBeenCalledTimes(1);
  });
  it("is unsupported for a runtime without a source, not an error", async () => {
    expect(await gatewayContextUsage({ handleAuthorizedMessage: vi.fn() }, { requestLive: vi.fn() }, "unused")({ conversationId: "chat" })).toEqual({ supported: false });
    const f = fixture(); f.bridge.getContextUsage.mockRejectedValue(new Error("Context usage is not available for this runtime"));
    expect(await f.run({ conversationId: "chat" })).toEqual({ supported: false });
  });
  it("accepts only a conversation id and returns only the public fields", async () => {
    const f = fixture();
    await expect(f.run({ conversationId: "chat", sessionId: "other" })).rejects.toThrow();
    await expect(f.run({ conversationId: "../chat" })).rejects.toThrow();
    expect(contextUsageSchema.safeParse({ supported: true, usedTokens: 1, windowTokens: 2, model: "x" }).success).toBe(false);
    expect(contextUsageSchema.safeParse({ supported: true, usedTokens: 1, windowTokens: 0 }).success).toBe(false);
  });
});
