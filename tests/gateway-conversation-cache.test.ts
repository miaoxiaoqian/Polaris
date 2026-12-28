import { expect, it, vi } from "vitest";
import { GatewayChannel } from "../src/gateway/channel.js";
import type { GatewayTransport } from "../src/gateway/transport.js";

function conversation(id: string) {
  return { id, type: "direct" as const, title: "private title", ownerId: "owner", botIds: ["worker"],
    archived: false, createdAt: 1, sessionId: "native", workspacePath: "folder/" + id, modelOverrides: { worker: "model" } };
}

function fixture() {
  const request = vi.fn(async (_method: string, { conversationId }: { conversationId: string }): Promise<unknown> => conversation(conversationId));
  const channel = new GatewayChannel({ options: { stateDir: "unused" }, request, connect: async () => {}, disconnect: async () => {} } as unknown as GatewayTransport);
  return { channel, request };
}

it("bounds gateway metadata across many conversations and refetches evicted workspaces", async () => {
  const { channel, request } = fixture();
  for (let i = 0; i < 128; i++) await channel.conversationWorkspace("c" + i);
  expect(await channel.getChatMode("c0")).toBe("p2p");
  await channel.conversationWorkspace("next");
  expect(channel["conversations"].size).toBe(128);
  expect(channel["conversations"].get("c0")).toEqual({ type: "direct", workspace: "folder/c0" });
  expect(await channel.conversationWorkspace("c0")).toBe("folder/c0");
  expect(request).toHaveBeenCalledTimes(129);
  expect(await channel.conversationWorkspace("c1")).toBe("folder/c1");
  expect(request).toHaveBeenCalledTimes(130);
  for (let i = 0; i < 2000; i++) await channel.conversationWorkspace("new" + i);
  expect(channel["conversations"].size).toBe(128);
  await channel.disconnect();
  expect(channel["conversations"].size).toBe(0);
});

it("keeps ticket workspaces, retries missing paths and rejects mismatched metadata", async () => {
  const { channel, request } = fixture();
  request.mockResolvedValueOnce({ ...conversation("c"), type: "group", workspacePath: undefined })
    .mockResolvedValueOnce({ ...conversation("c"), type: "group", ticket: { id: "ticket", dispatcherBotId: "bot", workspace: "pinned" } })
    .mockResolvedValueOnce(conversation("wrong"));
  expect(await channel.conversationWorkspace("c")).toBeUndefined();
  expect(await channel.getChatMode("c")).toBe("group");
  expect(await channel.conversationWorkspace("c")).toBe("pinned");
  expect(await channel.conversationWorkspace("another")).toBeUndefined();
  expect(channel["conversations"].has("wrong")).toBe(false);
});

it("does not overwrite newer metadata with a late response", async () => {
  const { channel, request } = fixture();
  let finish!: (value: unknown) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = channel.conversationWorkspace("c");
  expect(await channel.conversationWorkspace("c")).toBe("folder/c");
  finish({ ...conversation("c"), workspacePath: "stale" });
  expect(await pending).toBe("folder/c");
  expect(await channel.conversationWorkspace("c")).toBe("folder/c");
  await channel.disconnect();
  expect(channel["conversations"].size).toBe(0);
});

it("ignores a previous connection's late workspace after reconnect", async () => {
  const { channel, request } = fixture();
  let finish!: (value: unknown) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const late = channel.conversationWorkspace("c");
  await channel.disconnect();
  await channel.connect();
  finish(conversation("c"));
  expect(await late).toBeUndefined();
  expect(channel["conversations"].size).toBe(0);
});
