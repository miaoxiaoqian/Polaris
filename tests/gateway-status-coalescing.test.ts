import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { GatewayTransport } from "../src/gateway/transport.js";

const { readConfig } = vi.hoisted(() => ({ readConfig: vi.fn() }));
vi.mock("node:fs/promises", async original => {
  const fs = await original<typeof import("node:fs/promises")>();
  readConfig.mockImplementation(fs.readFile);
  return { ...fs, readFile: readConfig };
});

async function fixture() {
  const stateDir = await mkdtemp(path.join(tmpdir(), "gateway-status-"));
  const setModel = (model: string) => writeFile(path.join(stateDir, "config.json"), JSON.stringify({ engine: "codex", model }));
  await setModel("first");
  const onWarning = vi.fn(), send = vi.fn();
  const transport = new GatewayTransport({
    stateDir, url: "ws://127.0.0.1:1/instance", botId: "fixture", secret: "fixture", engine: "codex", onWarning,
  });
  transport["ready"] = true;
  transport["send"] = send;
  readConfig.mockClear();
  const burst = () => Promise.all(Array.from({ length: 256 }, () => transport.refreshStatus()));
  const cleanup = async () => {
    await transport.disconnect();
    await rm(stateDir, { force: true, recursive: true });
  };
  return { transport, burst, setModel, onWarning, send, cleanup };
}

it("coalesces bursts without reusing a previous config snapshot", async () => {
  const { burst, setModel, send, cleanup } = await fixture();
  try {
    await burst();
    expect(readConfig).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ status: expect.objectContaining({ model: "first" }) }));
    await setModel("second");
    await burst();
    expect(readConfig).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ status: expect.objectContaining({ model: "second" }) }));
  } finally { await cleanup(); }
});

it("ignores metadata overtaken by a complete settings commit and reads again for queued calls", async () => {
  const { transport, burst, setModel, send, cleanup } = await fixture();
  let release!: () => void;
  readConfig.mockReturnValueOnce(new Promise<string>(resolve => {
    release = () => resolve(JSON.stringify({ engine: "codex", model: "stale" }));
  }));
  try {
    const old = transport.refreshStatus();
    await vi.waitFor(() => expect(readConfig).toHaveBeenCalledTimes(1));
    const done = transport["beginSettingsCommit"]();
    await setModel("new");
    done();
    const queued = burst();
    release();
    await Promise.all([old, queued]);
    expect(readConfig).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ status: expect.objectContaining({ model: "new" }) }));
  } finally { release(); await cleanup(); }
});

it("detaches timed-out waiters and never publishes while another commit remains open", async () => {
  const { transport, burst, send, onWarning, cleanup } = await fixture();
  vi.useFakeTimers();
  const first = transport["beginSettingsCommit"](), second = transport["beginSettingsCommit"]();
  try {
    first();
    first();
    for (let i = 0; i < 12; i++) {
      const waiting = burst();
      await vi.advanceTimersByTimeAsync(2100);
      await waiting;
      expect(transport["settingsEvents"].listenerCount("idle")).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
    expect(readConfig).not.toHaveBeenCalled();
    expect(onWarning).toHaveBeenCalledTimes(12);
    vi.useRealTimers();
    const pending = burst();
    await vi.waitFor(() => expect(transport["settingsEvents"].listenerCount("idle")).toBe(1));
    second();
    await pending;
    expect(send).toHaveBeenCalledTimes(1);
    expect(readConfig).toHaveBeenCalledTimes(1);
  } finally { second(); vi.useRealTimers(); await cleanup(); }
});
