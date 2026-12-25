import { afterEach, expect, it, vi } from "vitest";
import { playReply, recordSentence } from "../src/mobile-talk-media.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Only synthetic level readings and zero bytes. No real media devices or codecs.
function fixture(size = 1, stopped = true) {
  vi.useFakeTimers();
  const track = { readyState: "live", stop: vi.fn(() => { track.readyState = "ended"; }) };
  const stream = { getTracks: () => [track] };
  const permission = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: permission } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported(mime: string) { return mime === "audio/mp4"; }
    mimeType = "audio/mp4;codecs=mp4a.40.2";
    state = "inactive";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) });
      if (stopped) this.onstop?.();
    }
  });
  const level = { value: 128 };
  const context = {
    createAnalyser: () => ({ getByteTimeDomainData: (samples: Uint8Array) => samples.fill(level.value) }),
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
  } as unknown as AudioContext;
  const control = new AbortController();
  const started = vi.fn<(finish: () => void) => void>();
  const record = () => recordSentence(context, control.signal, started);
  const manual = async () => {
    const result = record();
    await Promise.resolve();
    started.mock.calls[0]![0]();
    return result;
  };
  return { track, control, level, started, record, manual };
}

function decoder(decode: (raw: ArrayBuffer) => Promise<unknown>) {
  const init = vi.fn();
  vi.stubGlobal("OfflineAudioContext", class {
    constructor(...args: number[]) { init(...args); }
    decodeAudioData = decode;
  });
  return init;
}

it("waits for speech before a pause, releases the microphone and sends only raw base64", async () => {
  const f = fixture();
  const result = f.record();
  await vi.advanceTimersByTimeAsync(1600);
  expect(f.track.stop).not.toHaveBeenCalled();
  f.level.value = 132;
  await vi.advanceTimersByTimeAsync(320);
  f.level.value = 128;
  await vi.advanceTimersByTimeAsync(1200);
  expect(await result).toEqual({ audio: "AA==", format: "mp4" });
  expect(f.track.stop).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops a late permission grant and an active recording without forwarding either", async () => {
  for (const late of [true, false]) {
    const f = fixture();
    const result = f.record();
    if (!late) await Promise.resolve();
    f.control.abort();
    await expect(result).rejects.toBe(f.control.signal.reason);
    expect(f.started).toHaveBeenCalledTimes(late ? 0 : 1);
    expect(f.track.stop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("stops continuous speech at 60 seconds and never uploads a silent minute", async () => {
  const f = fixture();
  f.level.value = 133;
  const result = f.record();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(f.track.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect((await result).audio).toBe("AA==");
  const silent = fixture();
  const failure = expect(silent.record()).rejects.toThrow("没有检测到说话声");
  await vi.advanceTimersByTimeAsync(60_000);
  await failure;
  expect(silent.track.stop).toHaveBeenCalledTimes(1);
});

it("rejects an oversized final chunk even when the user finishes manually", async () => {
  const f = fixture(3 * 1024 * 1024 + 1);
  const init = decoder(async () => undefined);
  await expect(f.manual()).rejects.toThrow("3 MB");
  expect(init).not.toHaveBeenCalled();
  expect(f.track.stop).toHaveBeenCalledTimes(1);
});

it.each([1, 2])("writes the host's exact PCM header for %i input channel(s)", async (numberOfChannels) => {
  const f = fixture();
  const getChannelData = vi.fn(() => new Float32Array(1));
  const init = decoder(async () => ({ sampleRate: 16000, length: 1, numberOfChannels, getChannelData }));
  // Intercept before encoding. Keep only the header, never a playable file.
  let header = "";
  vi.stubGlobal("btoa", (binary: string) => {
    header = Buffer.from(binary.slice(0, 44), "latin1").toString("hex");
    return "intercepted";
  });
  expect(await f.manual()).toEqual({ format: "wav", audio: "intercepted" });
  expect(init).toHaveBeenCalledWith(1, 1, 16000);
  expect(getChannelData).toHaveBeenCalledTimes(numberOfChannels);
  expect(header).toBe("524946462600000057415645666d74201000000001000100803e0000007d0000020010006461746102000000");
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the original bytes when a decoder detaches its input and fails", async () => {
  const f = fixture();
  decoder(async (input) => {
    structuredClone(input, { transfer: [input] });
    throw new Error("unsupported codec");
  });
  expect(await f.manual()).toEqual({ format: "mp4", audio: "AA==" });
});

it("rejects excessive decoded samples before reading or allocating any PCM", async () => {
  const f = fixture();
  const getChannelData = vi.fn();
  decoder(async () => ({ sampleRate: 16000, length: 61 * 16000 + 1, numberOfChannels: 1, getChannelData }));
  await expect(f.manual()).rejects.toThrow("60 秒");
  expect(getChannelData).not.toHaveBeenCalled();
});

it("bounds both a stalled final recorder event and a stalled browser decode", async () => {
  const failure = expect(fixture(1, false).manual()).rejects.toThrow("录音中断");
  await vi.advanceTimersByTimeAsync(4100);
  await failure;
  const f = fixture();
  decoder(() => new Promise(() => {}));
  const result = f.manual();
  await vi.advanceTimersByTimeAsync(4100);
  expect(await result).toEqual({ format: "mp4", audio: "AA==" });
  expect(vi.getTimerCount()).toBe(0);
});

it("never forwards a late decode after hangup, including the original fallback", async () => {
  const f = fixture();
  let finish!: (clip: unknown) => void;
  decoder(() => new Promise((resolve) => (finish = resolve)));
  const result = f.manual();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.track.stop).toHaveBeenCalledOnce();
  f.control.abort();
  await expect(result).rejects.toBe(f.control.signal.reason);
  const getChannelData = vi.fn();
  finish({ sampleRate: 16000, length: 1, numberOfChannels: 1, getChannelData });
  await Promise.resolve();
  expect(getChannelData).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("interrupts a reply even if closing the context suppresses the ended event", async () => {
  const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    state: "running",
    decodeAudioData: async () => ({}),
    createBufferSource: () => source,
  } as unknown as AudioContext;
  const control = new AbortController();
  const playback = playReply(context, "AA==", control.signal);
  await Promise.resolve();
  control.abort();
  await playback;
  expect(source.stop).toHaveBeenCalledOnce();
  expect(source.disconnect).toHaveBeenCalledOnce();
});
