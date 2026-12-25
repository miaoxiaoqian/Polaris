import { decodeBase64 } from "../../src/client-protocol/base64.js";

const maxBytes = 3 * 1024 * 1024;
const sampleRate = 16_000;
const supported = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm", "audio/wav"];

export class TalkIssue extends Error {}

// Decode only the completed microphone clip. Browsers resample at the context
// rate and may detach the input, so keep the original for the host fallback.
async function tryWav(raw: ArrayBuffer, signal: AbortSignal) {
  if (typeof OfflineAudioContext !== "function" || signal.aborted) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void = () => {};
  const fallback = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined);
    timer = setTimeout(cancel, 4000);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    const decoder = new OfflineAudioContext(1, 1, sampleRate);
    const clip = await Promise.race([decoder.decodeAudioData(raw.slice(0)), fallback]);
    if (clip && !signal.aborted) return monoWav(clip);
  } catch (error) {
    if (error instanceof TalkIssue) throw error;
    return;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function monoWav(clip: AudioBuffer) {
  if (clip.sampleRate !== sampleRate || !clip.length || ![1, 2].includes(clip.numberOfChannels)) return;
  // Leave one second for encoder padding on a recording stopped at 60s.
  const size = clip.length * 2;
  if (clip.length > 61 * sampleRate || size + 44 > maxBytes)
    throw new TalkIssue("这句超过 60 秒，请分开说。");
  const left = clip.getChannelData(0);
  const right = clip.numberOfChannels === 2 ? clip.getChannelData(1) : undefined;
  const bytes = new Uint8Array(44 + size);
  const wav = new DataView(bytes.buffer);
  const tags = new TextEncoder();
  bytes.set(tags.encode("RIFF"));
  wav.setUint32(4, 36 + size, true);
  bytes.set(tags.encode("WAVEfmt "), 8);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, 2 * sampleRate, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  bytes.set(tags.encode("data"), 36);
  wav.setUint32(40, size, true);
  for (let i = 0; i < clip.length; i++) {
    const sample = right ? (left[i] + right[i]) / 2 : left[i];
    const clamped = Math.max(-1, Math.min(1, sample));
    wav.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

// Only bursts of speech followed by a pause end a sentence. A quiet room
// never triggers an upload, even when the one-minute recording limit expires.
export async function recordSentence(
  context: AudioContext,
  signal: AbortSignal,
  started: (finish: () => void) => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const tracks = stream.getTracks();
  let source: MediaStreamAudioSourceNode | undefined;
  let recorder: MediaRecorder | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const release = () => {
    clearInterval(timer);
    clearTimeout(limit);
    for (const track of tracks) {
      track.onended = null;
      if (track.readyState !== "ended") track.stop();
    }
    source?.disconnect();
    source = undefined;
  };
  try {
    // Permission prompts can outlive the dialog or its selected recipient.
    if (signal.aborted) throw signal.reason;
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    const mimeType = supported.find((mime) => MediaRecorder.isTypeSupported?.(mime));
    const capture = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
    recorder = capture;
    const clip = await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = [];
      const samples = new Uint8Array(analyser.fftSize);
      let bytes = 0, loud = 0, lastSpeech = 0, finishing = false;
      const fail = () => reject(new TalkIssue("录音中断，请检查麦克风后重试。"));
      const finish = () => {
        if (finishing || signal.aborted) return;
        finishing = true;
        if (capture.state === "inactive") return fail();
        capture.stop();
        release();
        limit = setTimeout(fail, 4000);
      };
      abort = () => {
        release();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      for (const track of tracks) track.onended = fail;
      capture.onerror = fail;
      capture.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes > maxBytes) reject(new TalkIssue("这句超过 3 MB，请分开说。"));
        else if (data.size) chunks.push(data);
      };
      capture.onstop = () => {
        if (!finishing) return fail();
        if (!bytes) return reject(new TalkIssue("没有录到声音，请再试一次。"));
        resolve(new Blob(chunks, { type: capture.mimeType || chunks[0]?.type || mimeType }));
      };
      capture.start(500);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const n of samples) energy += (n - 128) ** 2;
        loud = energy / samples.length >= 4 ? loud + 1 : 0;
        if (loud >= 2) lastSpeech = performance.now();
        if (lastSpeech && performance.now() - lastSpeech >= 1100) finish();
      }, 80);
      limit = setTimeout(() => {
        if (lastSpeech) finish();
        else reject(new TalkIssue("没有检测到说话声，麦克风已关闭。"));
      }, 60_000);
      started(finish);
    });
    clearTimeout(limit);
    if (signal.aborted) throw signal.reason;
    const format = /^audio\/(webm|mp4|ogg|wav)\b/i.exec(clip.type)?.[1]?.toLowerCase();
    if (!format) throw new TalkIssue("当前录音格式不支持，请改用文字。");
    const raw = await clip.arrayBuffer();
    const wav = await tryWav(raw, signal);
    if (signal.aborted) throw signal.reason;
    const bytes = wav ?? new Uint8Array(raw);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return { format: wav ? "wav" : format, audio: btoa(binary) };
  } finally {
    signal.removeEventListener("abort", abort);
    release();
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }
}

// Reuse the audio context unlocked by the user's tap. Only the returned reply
// connects to the speakers. The microphone analyser has no output connection.
export async function playReply(context: AudioContext, audio: string, signal: AbortSignal) {
  const buffer = await context.decodeAudioData(decodeBase64(audio).buffer);
  if (signal.aborted) return;
  if (context.state !== "running") throw new TalkIssue("播放已暂停，请查看文字回复。");
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  let stop: () => void = () => {};
  try {
    await new Promise<void>((resolve) => {
      // Closing the context can suppress the ended event on mobile browsers.
      stop = () => {
        source.stop();
        resolve();
      };
      source.onended = () => resolve();
      source.start();
      signal.addEventListener("abort", stop, { once: true });
    });
  } finally {
    signal.removeEventListener("abort", stop);
    source.disconnect();
  }
}
