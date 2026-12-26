// Real HubConnection short request deadlines. Only hubFetch is replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ calls: [] as { route: string; init: RequestInit }[], mode: "stall" as "stall" | "ok" | "ignore-abort" | "stall-body" | "stall-error-body",
  late: [] as ((response: Response) => void)[], body: [] as ((value: unknown) => void)[] }));
vi.mock("../client/src/transport.js", () => ({
  usesPinnedTransport: () => false,
  hubSocket: () => { throw new Error("no sockets in this test"); },
  hubFetch: (_url: string, route: string, _key: string | undefined, init: RequestInit) => {
    network.calls.push({ route, init });
    if (network.mode === "ok") {
      const body = route === "/api/screens/stop" ? { ok: true } : { supported: true, enabled: true, canManage: false, permission: "view", desktop: null, sessions: [], serverTime: Date.now() };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    // Headers arrive, the body never does (and ignores abort).
    if (network.mode === "stall-body" || network.mode === "stall-error-body")
      return Promise.resolve({ ok: network.mode === "stall-body", status: network.mode === "stall-body" ? 200 : 409, json: () => new Promise(resolve => network.body.push(resolve)) } as unknown as Response);
    // A stalled Host: no answer until the request is aborted.
    return new Promise<Response>((resolve, reject) => {
      if (network.mode === "ignore-abort") { network.late.push(resolve); return; }
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  },
}));
vi.mock("../client/src/mobile-screen-viewer-transport.js", () => ({ screenViewerRtcAvailable: async () => true }));
// The module-level client cache opens IndexedDB; screen calls never touch it.
// An inert stand-in: open requests never complete.
class InertRequest extends EventTarget {}
Object.assign(globalThis, { IDBRequest: InertRequest, IDBDatabase: class {}, IDBObjectStore: class {}, IDBIndex: class {}, IDBCursor: class {}, IDBTransaction: class {},
  indexedDB: { open: () => new InertRequest() } });
const { HubConnection, SCREEN_REQUEST_TIMEOUT_MS } = await import("../client/src/connection.js");

const hubPublicKey = `${"A".repeat(59)}=`;
function connection() {
  const value = new HubConnection({ deviceId: "device_1", name: "Viewer", publicKey: hubPublicKey, hubPublicKey, routes: [] } as never);
  const internal = value as unknown as { token: string; state: { route?: { url: string } }; httpMutations: number };
  internal.token = "token"; internal.state = { ...internal.state, route: { url: "https://127.0.0.1:9" } };
  return { value, internal };
}
const open = { desktopId: "desktop_1", displayId: "display", displayRevision: 1, requestId: "request_1", codecs: ["h264" as const], quality: "sharp" as const };

beforeEach(() => { vi.useFakeTimers(); network.calls.length = 0; network.late.length = 0; network.body.length = 0; network.mode = "stall"; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("schedule reads, to-do saves and brief consent have a bounded wait without replay", () => {
  for (const [route, method] of [
    ["/api/bots/alpha/schedules", "GET"],
    ["/api/bots/alpha/schedules/ab123456/result?messageId=msg_1", "GET"],
    ["/api/bots/alpha/schedules/ab123456/result", "POST"],
    ["/api/schedule-briefs", "POST"],
  ]) it(`settles a stalled ${method} ${route} body after 20 seconds`, async () => {
    network.mode = "stall-body";
    const { value, internal } = connection();
    const outcome = value.http(route!, { method }).catch(error => error);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(network.calls).toHaveLength(1);
    expect(network.calls[0]?.init.signal?.aborted).toBe(true);
    expect(await outcome).toMatchObject({ status: 408, code: "schedule_request_timeout" });
    expect(internal.httpMutations).toBe(0);
    network.body[0]?.({ stale: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(network.calls).toHaveLength(1);
  });
});

it("never replays a stalled checklist write or accepts a mismatched or previous owner's receipt", async () => {
  const { value, internal } = connection();
  const input = { id: "todo", item: 3, done: true, revision: 1 };
  const progress = { checked: 2, total: 3 };
  const mark = () => value.taskChecklist(input, progress);
  await expect(mark()).rejects.toThrow();
  expect(network.calls).toHaveLength(0);
  Object.assign(value.state, { status: "online", user: { id: "owner", role: "owner" } });
  network.mode = "stall-body";
  const outcome = mark().catch(error => error);
  await vi.advanceTimersByTimeAsync(12000);
  expect(await outcome).toMatchObject({ status: 408, code: "task_request_timeout" });
  expect(internal.httpMutations).toBe(0);
  const receipt = { ...input, ...progress, revision: 2 };
  network.body.shift()?.(receipt);
  await vi.advanceTimersByTimeAsync(0);
  expect(network.calls).toHaveLength(1);
  expect(network.calls[0]?.route).toBe("/api/task-panel/checklist");
  expect(JSON.parse(String(network.calls[0]?.init.body))).toEqual(input);
  for (const change of [{ id: "other" }, { revision: 1 }, { item: 2 }, { done: false }, { total: 4 }, { checked: 1 }]) {
    const done = mark();
    await vi.advanceTimersByTimeAsync(0);
    network.body.shift()?.({ ...receipt, ...change });
    await expect(done).rejects.toThrow("task_response_mismatch");
  }
  const pending = mark();
  await vi.advanceTimersByTimeAsync(0);
  Object.assign(value.state, { user: { id: "another", role: "owner" } });
  network.body.shift()?.(receipt);
  await expect(pending).rejects.toThrow("主机授权已变化");
});

it("bounds an owner-initiated Feishu inspection, without retries or a late result", async () => {
  const { value, internal } = connection();
  const check = () => value.taskFeishuCheck("binding", new AbortController().signal);
  await expect(check()).rejects.toThrow();
  expect(network.calls).toHaveLength(0);
  Object.assign(value.state, { status: "online", user: { id: "owner", role: "owner" } });
  network.mode = "stall-body";
  const result = check().catch(error => error);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(network.calls[0]?.route).toBe("/api/task-panel/check-feishu");
  expect(network.calls[0]?.init.signal?.aborted).toBe(true);
  expect(await result).toMatchObject({ status: 408, code: "task_request_timeout" });
  expect(internal.httpMutations).toBe(0);
  network.body[0]?.({ stage: "ready" });
  await vi.advanceTimersByTimeAsync(0);
  expect(network.calls).toHaveLength(1);
});

it("rejects an invalid check receipt instead of displaying a successful diagnosis", async () => {
  const { value } = connection();
  Object.assign(value.state, { status: "online", user: { id: "owner", role: "owner" } });
  network.mode = "stall-body";
  const done = value.taskFeishuCheck("binding", new AbortController().signal).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  network.body[0]?.({ stage: "ready", transcript: "private" });
  expect(await done).toMatchObject({ name: "ZodError" });
  expect(network.calls).toHaveLength(1);
});

describe("remote-screen HTTP calls have their own short bound", () => {
  it("is 15 s, far below the general 5-minute HTTP bound", () => { expect(SCREEN_REQUEST_TIMEOUT_MS).toBe(15_000); });

  for (const [name, call, route] of [
    ["screenStatus", (c: InstanceType<typeof HubConnection>) => c.screenStatus(), "/api/screens/status?includeWindows=1&includeLinux=1"],
    ["screenOpen", (c: InstanceType<typeof HubConnection>) => c.screenOpen(open), "/api/screens/sessions?includeWindows=1&includeLinux=1"],
    ["screenStop", (c: InstanceType<typeof HubConnection>) => c.screenStop("screen_1"), "/api/screens/stop"],
  ] as const) {
    it(`${name}: a stalled Host fails with screen_request_timeout after 15 s, once, and a later call works`, async () => {
      const { value, internal } = connection();
      const pending = call(value); const outcome = pending.then(() => "resolved", (error: unknown) => error);
      await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS - 1);
      expect(network.calls).toHaveLength(1); expect(network.calls[0]!.route).toBe(route);
      expect(await Promise.race([outcome, Promise.resolve("still pending")])).toBe("still pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toMatchObject({ name: "HubHttpError", status: 408, code: "screen_request_timeout" });
      // Never retried by the connection (an uncertain open is not replayed).
      await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS * 3);
      expect(network.calls).toHaveLength(1);
      expect(internal.httpMutations).toBe(0);
      // The connection is not left blocked: the next operation goes out and succeeds.
      network.mode = "ok";
      if (name !== "screenOpen") await expect(call(value)).resolves.toBeTruthy();
      else await expect(value.screenStatus()).resolves.toMatchObject({ supported: true });
      expect(network.calls).toHaveLength(2);
    });
  }

  it("a transport that never settles on abort still releases the caller at the bound", async () => {
    network.mode = "ignore-abort";
    const { value, internal } = connection();
    const outcome = value.screenStop("screen_1").then(() => "resolved", (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS);
    expect(await outcome).toMatchObject({ code: "screen_request_timeout" });
    expect(internal.httpMutations).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect((network.calls[0]!.init.signal as AbortSignal).aborted).toBe(true);
    network.mode = "ok";
    await expect(value.screenStatus()).resolves.toMatchObject({ supported: true });
  });

  it("a late answer after the bound is dropped: no second decrement, no follow-up call, no late state", async () => {
    network.mode = "ignore-abort";
    const { value, internal } = connection();
    const outcome = value.screenOpen(open).then(() => "resolved", (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS);
    expect(await outcome).toMatchObject({ code: "screen_request_timeout" });
    expect(internal.httpMutations).toBe(0);
    // The stalled transport finally answers with a valid join.
    const join = { session: { id: "screen_late", desktopId: "desktop_1", deviceId: "device_1", deviceName: "Viewer", generation: "generation_late",
      display: { id: "display", nativeId: "1", name: "D", revision: 1, x: 0, y: 0, width: 100, height: 100, scale: 1, rotation: 0 }, controlAllowed: false, state: "connecting", createdAt: 1 },
      controlTicket: "C".repeat(43), mediaTicket: "M".repeat(43), expiresAt: 2, serverTime: 1, quality: "sharp" };
    network.late.splice(0).forEach(resolve => resolve(new Response(JSON.stringify(join), { status: 201, headers: { "Content-Type": "application/json" } })));
    await vi.advanceTimersByTimeAsync(1000);
    expect(internal.httpMutations).toBe(0);
    expect(network.calls).toHaveLength(1);              // no screenStop or retry was triggered by the late join
    expect(vi.getTimerCount()).toBe(0);
  });

  for (const mode of ["stall-body", "stall-error-body"] as const) {
    it(`a ${mode === "stall-body" ? "success" : "refusal"} whose body never arrives still ends at the bound and cleans up once`, async () => {
      network.mode = mode;
      const { value, internal } = connection();
      const outcome = value.screenStop("screen_1").then(() => "resolved", (error: unknown) => error);
      await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS - 1);
      expect(internal.httpMutations).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toMatchObject({ code: "screen_request_timeout" });
      expect(internal.httpMutations).toBe(0); expect(vi.getTimerCount()).toBe(0);
      network.body.splice(0).forEach(resolve => resolve({ ok: true, error: "late" }));
      await vi.advanceTimersByTimeAsync(10);
      expect(internal.httpMutations).toBe(0);
    });
  }

  it("a route change ends a screen call at once even if the transport ignores abort (not reported as a timeout)", async () => {
    network.mode = "ignore-abort";
    const { value, internal } = connection();
    const outcome = value.screenStop("screen_1").then(() => "resolved", (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    (internal as unknown as { httpEpoch: AbortController }).httpEpoch.abort();
    const error = await outcome;
    expect(error).toBeInstanceOf(DOMException); expect((error as DOMException).name).toBe("AbortError");
    expect(internal.httpMutations).toBe(0); expect(vi.getTimerCount()).toBe(0);
  });

  it("other HTTP calls keep the general bound (no global change)", async () => {
    const { value } = connection();
    const pending = (value as unknown as { httpRequest: (route: string) => Promise<unknown> }).httpRequest("/api/other").then(() => "resolved", (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS * 2);
    expect(await Promise.race([pending, Promise.resolve("still pending")])).toBe("still pending");
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await pending).toBeInstanceOf(DOMException);
  });
});

it("opens the HTTP session without waiting for a stalled HD decoding probe", async () => {
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("HTMLVideoElement", class { requestVideoFrameCallback() {} });
  vi.stubGlobal("RTCRtpReceiver", function () {});
  Object.assign(globalThis.RTCRtpReceiver, { getCapabilities: () => ({ codecs: [{ mimeType: "video/VP8" }] }) });
  const decodingInfo = vi.fn(() => new Promise<MediaCapabilitiesDecodingInfo>(() => {}));
  vi.stubGlobal("navigator", { mediaCapabilities: { decodingInfo } });
  const { value } = connection();
  const result = value.screenOpen(open, true).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  const call = network.calls.at(0)!;
  const url = new URL(call.route, "https://example.invalid");
  expect(url.searchParams.get("includeWindows")).toBe("1");
  expect(url.searchParams.get("includeLinux")).toBe("1");
  expect(url.searchParams.get("screenCursor")).toBe("1");
  expect(url.searchParams.get("screenRtc")).toBe("1");
  expect(url.searchParams.get("screenRtcHd")).toBe("1");
  expect(JSON.parse(call.init.body as string)).toEqual(open);
  expect(decodingInfo).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(SCREEN_REQUEST_TIMEOUT_MS);
  expect(await result).toMatchObject({ code: "screen_request_timeout" });
});
