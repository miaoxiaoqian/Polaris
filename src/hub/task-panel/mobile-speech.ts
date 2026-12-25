import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { createDefaultTranscribeVoice } from "../../core/voice.js";
import { parseIntegrationEnvironment } from "../../runtime/integration-environment.js";
import { isLoopback } from "../network.js";
import type { MobileAudio } from "./mobile-types.js";

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+$/u);
export const speechConfig = z
  .object({
    url: z
      .string()
      .max(2048)
      .refine((value) => {
        if (!/^https?:\/\/[^\s\\/?#@]+(?:\/[^\s\\?#]*)?$/iu.test(value) || !URL.canParse(value)) return false;
        const url = new URL(value);
        return (
          !url.username &&
          !url.password &&
          !/[\p{Cc}\p{Cs}]/u.test(value) &&
          (url.protocol === "https:" ||
            url.hostname === "localhost" ||
            url.hostname === "[::1]" ||
            isLoopback(url.hostname))
        );
      }),
    model: identifier,
    voice: identifier,
    token: z
      .string()
      .regex(/^[!-~]{1,8192}$/)
      .optional(),
  })
  .strict();
export type SpeechConfig = z.infer<typeof speechConfig>;

const maxBytes = 8 * 1024 * 1024;
const maxSeconds = 300;
const smallNote = 128 * 1024;
const maxPcmBytes = maxSeconds * 16_000 * 2 + 44;
const run = promisify(execFile);

// The paired browser can transcode its own recording to a canonical WAV.
// Its exact length follows from the header and data size, so no external
// probe or decoder is needed even for a full minute on a minimal host.
function browserDuration(bytes: Uint8Array) {
  if (bytes.length < 46 || bytes.length % 2 || bytes.length > 61 * 32_000 + 44) return;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, 44);
  if (
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.readUInt32LE(4) !== bytes.length - 8 ||
    b.toString("latin1", 8, 16) !== "WAVEfmt " ||
    b.readUInt32LE(16) !== 16 ||
    b.readUInt16LE(20) !== 1 ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 16_000 ||
    b.readUInt32LE(28) !== 32_000 ||
    b.readUInt16LE(32) !== 2 ||
    b.readUInt16LE(34) !== 16 ||
    b.toString("latin1", 36, 40) !== "data" ||
    b.readUInt32LE(40) !== bytes.length - 44
  )
    return;
  return (bytes.length - 44) / 32_000;
}

function matches({ bytes, format }: MobileAudio) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > maxBytes) return false;
  const header = Buffer.from(bytes.subarray(0, 64)).toString("latin1");
  switch (format) {
    case "opus":
      return header.startsWith("OggS") && header.includes("OpusHead");
    case "ogg":
      return header.startsWith("OggS");
    case "mp3":
      return header.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2);
    case "amr":
      return header.startsWith("#!AMR\n") || header.startsWith("#!AMR-WB\n");
    case "silk":
      return header.startsWith("#!SILK_V3") || header.startsWith("\x02#!SILK_V3");
    case "flac":
      return header.startsWith("fLaC");
    case "aac":
      return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
    case "wav":
      return header.startsWith("RIFF") && header.startsWith("WAVE", 8);
    case "webm":
      return header.startsWith("\x1a\x45\xdf\xa3");
    case "m4a":
    case "mp4":
      return header.startsWith("ftyp", 4);
    default:
      return false;
  }
}

// Match HubVoiceSettings' shared integration settings. The host policy is
// resolved by createDefaultTranscribeVoice at the start of each recording.
async function hostEnvironment(dir: string) {
  let file;
  let settings = {};
  try {
    file = await open(
      join(homedir(), ".tarobot", "integrations.env"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    if (!(await file.stat()).isFile()) throw Error();
    const buffer = Buffer.alloc(131073);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead >= buffer.length) throw Error();
    settings = parseIntegrationEnvironment(buffer.subarray(0, bytesRead).toString("utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("voice_settings_unavailable");
  } finally {
    await file?.close();
  }
  return { ...settings, ...process.env, TAROBOT_HOST_DIR: dir };
}

const command = (signal: AbortSignal, timeout: number) => ({
  signal,
  timeout,
  windowsHide: true,
  maxBuffer: 16_384,
  killSignal: "SIGKILL" as const,
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
});
const inputArgs = (file: string) => [
  "-v",
  "error",
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "ogg,mp3,amr,aac,flac,wav,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,silk",
  "-i",
  file,
];

async function duration(file: string, signal: AbortSignal) {
  try {
    const { stdout } = await run(
      "ffprobe",
      [...inputArgs(file), "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"],
      command(signal, 5000),
    );
    const seconds = Number(stdout.trim());
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  } catch {
    signal.throwIfAborted();
  }
}

// Browser containers may lack duration metadata and may include video. Only
// pass decoded mono audio to the host. Decode one extra second so overlong
// recordings are rejected instead of silently becoming partial instructions.
async function extract(file: string, target: string, signal: AbortSignal) {
  await run(
    "ffmpeg",
    [
      "-nostdin",
      "-xerror",
      "-threads",
      "1",
      ...inputArgs(file),
      "-map",
      "0:a:0",
      "-vn",
      "-sn",
      "-dn",
      "-map_metadata",
      "-1",
      "-bitexact",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      "-t",
      String(maxSeconds + 1),
      "-fs",
      String(maxPcmBytes + 65_536),
      target,
    ],
    command(signal, 20_000),
  );
}

type Services = {
  transcribe?: ReturnType<typeof createDefaultTranscribeVoice>;
  duration?: typeof duration;
  extract?: typeof extract;
};

export class MobileSpeech {
  constructor(
    private dir: string,
    private transport: typeof fetch = fetch,
    private services: Services = {},
  ) {}

  async transcribe(audio: MobileAudio, signal: AbortSignal): Promise<string> {
    if (!matches(audio)) throw Error("invalid_audio");
    const { format } = audio;
    const bytes = Uint8Array.from(audio.bytes);
    const active = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    let directory: string | undefined;
    let failure = "transcription_failed";
    try {
      active.throwIfAborted();
      directory = await mkdtemp(join(tmpdir(), "polaris-voice-"));
      let file = join(directory, "voice." + format);
      await writeFile(file, bytes, { flag: "wx", mode: 0o600, signal: active });
      const verifiedDurationSeconds = format === "wav" ? browserDuration(bytes) : undefined;
      const seconds = verifiedDurationSeconds ?? (await (this.services.duration ?? duration)(file, active));
      active.throwIfAborted();
      if (seconds !== undefined && seconds > maxSeconds) {
        failure = "audio_too_long";
        throw Error();
      }
      // Short native recordings retain the host's ordinary direct-ASR path,
      // including its tolerance for unavailable ffprobe on small voice notes.
      if (["webm", "mp4", "silk"].includes(format) || (seconds === undefined && bytes.length > smallNote)) {
        const target = join(directory, "speech.wav");
        failure = format === "silk" ? "silk_unsupported" : "audio_decoder_unavailable";
        await (this.services.extract ?? extract)(file, target, active);
        const { size } = await stat(target);
        if (size <= 44) throw Error();
        if (size > maxPcmBytes) {
          failure = "audio_too_long";
          throw Error();
        }
        file = target;
        failure = "transcription_failed";
      }
      const transcribe =
        this.services.transcribe ??
        createDefaultTranscribeVoice({
          env: await hostEnvironment(this.dir),
          fetchImpl: (url, init) => this.transport(url, { ...init, redirect: "error", credentials: "omit" }),
        });
      active.throwIfAborted();
      const text = (
        await transcribe(file, {
          mediaKind: "audio",
          stateDir: directory,
          abortSignal: active,
          verifiedDurationSeconds,
        })
      ).trim();
      active.throwIfAborted();
      if (!text || text.length > 4000) throw Error();
      return text;
    } catch {
      throw Error(active.aborted ? "transcription_cancelled" : failure);
    } finally {
      if (directory)
        await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          throw Error("voice_cleanup_failed");
        });
    }
  }

  async synthesize(
    config: SpeechConfig,
    text: string,
    formats: readonly string[],
    signal: AbortSignal,
  ): Promise<MobileAudio> {
    const parsed = speechConfig.safeParse(config);
    if (!parsed.success) throw Error("invalid_speech_config");
    const { url, model, voice, token } = parsed.data;
    const format = formats.find((value) => value === "opus" || value === "mp3");
    if (!format) throw Error("unsupported_speech_format");
    if (!text.trim() || text.length > 1500) throw Error("invalid_speech_text");
    const active = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => void reader?.cancel().catch(() => {});
    try {
      active.throwIfAborted();
      const response = await this.transport(url, {
        method: "POST",
        signal: active,
        redirect: "error",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({ model, voice, input: text, response_format: format }),
      });
      reader = response.body?.getReader();
      active.throwIfAborted();
      active.addEventListener("abort", cancel, { once: true });
      const declared = Number(response.headers.get("content-length"));
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (
        response.status !== 200 ||
        response.redirected ||
        !reader ||
        !Number.isSafeInteger(declared) ||
        declared < 0 ||
        declared > maxBytes ||
        (mime && !/^(?:audio\/(?:ogg|opus|mp3|mpeg)|application\/(?:ogg|octet-stream))$/.test(mime))
      )
        throw Error();
      let size = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        active.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw Error();
        if (value.byteLength) chunks.push(value);
      }
      const audio = { bytes: Buffer.concat(chunks, size), format };
      if (!matches(audio)) throw Error();
      return audio;
    } catch {
      cancel();
      throw Error(active.aborted ? "speech_cancelled" : "speech_failed");
    } finally {
      active.removeEventListener("abort", cancel);
      reader?.releaseLock();
    }
  }
}
