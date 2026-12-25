import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { MobileSpeech, speechConfig } from "../../src/hub/task-panel/mobile-speech.ts";

// Inert header markers only. No recording, codec, ASR or speech endpoint is used.
const headers = {
  wav: "RIFF....WAVE",
  ogg: "OggS-header",
  opus: "OggS" + "\0".repeat(24) + "OpusHead",
  mp3: "ID3-header",
  amr: "#!AMR-WB\n",
  silk: "\x02#!SILK_V3",
  webm: "\x1a\x45\xdf\xa3",
  mp4: "....ftypisom",
  m4a: "....ftypM4A ",
  aac: "\xff\xf1",
  flac: "fLaC",
};
const audio = (format) => ({ format, bytes: Buffer.from(headers[format], "latin1") });
const signal = new AbortController().signal;
const config = { url: "https://speech.example.invalid/v1/audio/speech", voice: "example", model: "mock" };
const unexpected = async () => {
  throw Error("unexpected call");
};
const service = (overrides = {}, transport = unexpected) =>
  new MobileSpeech("unused", transport, {
    duration: async () => undefined,
    extract: unexpected,
    transcribe: unexpected,
    ...overrides,
  });
const removed = async (directory) => assert.rejects(stat(directory), { code: "ENOENT" });

test("speech endpoints are explicit, secure and have no embedded credentials or query", () => {
  for (const url of [
    config.url,
    "http://localhost:8999/speech",
    "http://127.0.0.1/v1/audio/speech",
    "http://[::1]/s",
  ])
    assert.equal(speechConfig.safeParse({ ...config, url }).success, true);
  for (const url of [
    "http://speech.example.invalid",
    "http://localhost.example.invalid",
    "http://0.0.0.0/",
    "file:///tmp/speech",
    "https://name:pass@example.invalid",
    "https://@example.invalid",
    config.url + "?token=x",
    config.url + "?",
    config.url + "#",
    config.url + "#mark",
    "https://speech.example.invalid\n/next",
    "https:\\\\example.invalid",
  ])
    assert.equal(speechConfig.safeParse({ ...config, url }).success, false);
  for (const edit of [{ token: "a\nb" }, { model: " " }, { voice: "" }, { extra: true }])
    assert.equal(speechConfig.safeParse({ ...config, ...edit }).success, false);
});

test("short native recordings use the host transcriber directly in a disposable private directory", async () => {
  for (const format of ["opus", "ogg", "mp3", "wav", "amr", "m4a", "aac", "flac"]) {
    const input = audio(format);
    let observed;
    const speech = service({
      async transcribe(file, options) {
        observed = {
          file,
          options,
          bytes: await readFile(file),
          permissions: [(await stat(dirname(file))).mode & 0o777, (await stat(file)).mode & 0o777],
        };
        return "  查看任务  ";
      },
    });
    assert.equal(await speech.transcribe(input, signal), "查看任务");
    assert.equal(basename(observed.file), "voice." + format);
    assert.deepEqual(observed.bytes, input.bytes);
    assert.equal(observed.options.mediaKind, "audio");
    assert.equal(observed.options.messageText, undefined);
    assert.equal(observed.options.reuse, undefined);
    assert.equal(observed.options.stateDir, dirname(observed.file));
    assert.equal(observed.options.abortSignal.aborted, false);
    if (process.platform !== "win32") assert.deepEqual(observed.permissions, [0o700, 0o600]);
    await removed(observed.options.stateDir);
  }
});

test("only an exact paired WAV header can replace the host duration probe", async () => {
  // The smallest admissible header fixture, with a two-byte sentinel.
  const bytes = Buffer.from(
    "524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000003f3f",
    "hex",
  );
  let probes = 0;
  const durations = [];
  const speech = service({
    async duration() {
      probes++;
      return 1;
    },
    async transcribe(_, options) {
      durations.push(options.verifiedDurationSeconds);
      return "测试";
    },
  });
  await speech.transcribe({ format: "wav", bytes }, signal);
  assert.deepEqual(durations, [2 / 32000]);
  assert.equal(probes, 0);
  for (const offset of [4, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const changed = Buffer.from(bytes);
    changed[offset] ^= 128;
    await speech.transcribe({ format: "wav", bytes: changed }, signal);
    assert.equal(durations.at(-1), undefined);
  }
  assert.equal(probes, 11);
});

test("browser containers and optional native SILK decoding pass only the extracted audio to ASR", async () => {
  for (const format of ["webm", "mp4", "silk"]) {
    let source, destination, received;
    const speech = service({
      async extract(input, output) {
        source = input;
        destination = output;
        await writeFile(output, headers.wav + "placeholder".repeat(4), { mode: 0o600 });
      },
      async transcribe(file) {
        received = file;
        return "文字";
      },
    });
    assert.equal(await speech.transcribe(audio(format), signal), "文字");
    assert.notEqual(source, received);
    assert.equal(destination, received);
    assert.ok(received.endsWith(".wav"));
    await removed(dirname(received));
  }
});

test("rejected files, excessive duration and unsupported decoders stop before transcription", async () => {
  let transcripts = 0;
  const directories = [];
  const speech = service({
    async duration(file) {
      directories.push(dirname(file));
      return file.endsWith(".mp3") ? 301 : undefined;
    },
    async transcribe() {
      transcripts++;
      return "unexpected";
    },
    async extract() {
      throw Error("private codec error");
    },
  });
  for (const item of [
    { ...audio("wav"), format: "../wav" },
    { ...audio("mp3"), format: "opus" },
    { format: "wav", bytes: new Uint8Array(8 * 1024 * 1024 + 1) },
    { format: "ogg", bytes: Buffer.alloc(0) },
  ])
    await assert.rejects(speech.transcribe(item, signal), /invalid_audio/);
  assert.equal(directories.length, 0);
  await assert.rejects(speech.transcribe(audio("mp3"), signal), /audio_too_long/);
  await assert.rejects(speech.transcribe(audio("silk"), signal), { message: "silk_unsupported" });
  await assert.rejects(speech.transcribe(audio("webm"), signal), { message: "audio_decoder_unavailable" });
  const large = { format: "ogg", bytes: Buffer.concat([audio("ogg").bytes, Buffer.alloc(128 * 1024)]) };
  await assert.rejects(speech.transcribe(large, signal), /audio_decoder_unavailable/);
  assert.equal(transcripts, 0);
  for (const directory of directories) await removed(directory);
});

test("cancelled, empty, failed or excessive transcripts never leak input or leave temporary files", async () => {
  for (const action of ["cancel", "empty", "error", "long"]) {
    const stop = new AbortController();
    let directory;
    const speech = service({
      async transcribe(file) {
        directory = dirname(file);
        if (action === "error") throw Error("sensitive endpoint " + file);
        if (action === "cancel") stop.abort(Error("sensitive cancellation"));
        return action === "long" ? "文".repeat(4001) : " ";
      },
    });
    await assert.rejects(speech.transcribe(audio("wav"), stop.signal), {
      message: action === "cancel" ? "transcription_cancelled" : "transcription_failed",
    });
    await removed(directory);
  }
});

test("speech replies use only the configured endpoint, credential and channel format", async () => {
  for (const [formats, token] of [
    [["opus", "mp3"], "fixture"],
    [["mp3", "opus"], undefined],
  ]) {
    const format = formats[0];
    let call;
    const speech = service({}, async (url, init) => {
      call = { url, ...init };
      return new Response(audio(format).bytes, {
        headers: { "Content-Type": format === "opus" ? "audio/ogg" : "audio/mpeg" },
      });
    });
    assert.deepEqual(await speech.synthesize({ ...config, token }, "待办", formats, signal), audio(format));
    assert.equal(call.url, config.url);
    assert.equal(call.method, "POST");
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    assert.equal(call.headers.Authorization, token ? "Bearer fixture" : undefined);
    assert.deepEqual(JSON.parse(call.body), {
      model: config.model,
      voice: config.voice,
      input: "待办",
      response_format: format,
    });
  }
});

test("invalid settings, unsupported formats and excessive or empty text never invoke transport", async () => {
  let posts = 0;
  const speech = service({}, async () => {
    posts++;
    return new Response();
  });
  await assert.rejects(
    speech.synthesize({ ...config, url: "http://invalid.test" }, "内容", ["mp3"], signal),
    /invalid_speech_config/,
  );
  await assert.rejects(speech.synthesize(config, "内容", ["wav"], signal), /unsupported_speech_format/);
  for (const text of ["  ", "字".repeat(1501)])
    await assert.rejects(speech.synthesize(config, text, ["mp3"], signal), /invalid_speech_text/);
  await assert.rejects(speech.synthesize(config, "内容", ["mp3"], AbortSignal.abort()), /speech_cancelled/);
  assert.equal(posts, 0);
});

test("speech responses reject redirected, mislabeled, truncated, oversized or stalled data without retry", async () => {
  const block = new Uint8Array(1024 * 1024);
  const bytes = audio("opus").bytes;
  let cancelled = false;
  const redirected = new Response(bytes);
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const transport of [
    () => redirected,
    () => Response.redirect("https://example.invalid"),
    () => new Response("private", { status: 500 }),
    () => new Response(bytes, { headers: { "content-type": "text/html" } }),
    () => new Response(audio("mp3").bytes),
    () => new Response(bytes.subarray(0, 6)),
    () => new Response(bytes, { headers: { "content-length": String(8 * 1024 * 1024 + 1) } }),
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(block);
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
    () => {
      throw Error("sensitive endpoint and token");
    },
  ]) {
    let posts = 0;
    const speech = service({}, async () => {
      posts++;
      return transport();
    });
    await assert.rejects(speech.synthesize(config, "文字", ["opus"], signal), { message: "speech_failed" });
    assert.equal(posts, 1);
  }
  assert.equal(cancelled, true);
  const stop = new AbortController();
  const waiting = service({}, async () => new Response(new ReadableStream()));
  const pending = waiting.synthesize(config, "文字", ["mp3"], stop.signal);
  await new Promise((resolve) => setImmediate(resolve));
  stop.abort(Error("private"));
  await assert.rejects(pending, { message: "speech_cancelled" });
});
