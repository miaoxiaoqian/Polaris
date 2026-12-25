// Transient, private reply capability. Never serialize a message, token or
// its contents to a polling cursor, task field or diagnostic.
export type MobileAudio = { bytes: Uint8Array; format: string };
export type MobileMessage = {
  id: string;
  sentAt: number;
  text?: string;
  voice?: true;
  loadAudio?: (signal: AbortSignal) => Promise<MobileAudio>;
  reply: (text: string, signal: AbortSignal, notice?: string) => Promise<void>;
  audioFormats?: readonly string[];
  replyAudio?: (audio: MobileAudio, signal: AbortSignal) => Promise<void>;
};

export type MobilePoll = {
  sinceMs: number;
  transport: typeof fetch;
  signal: AbortSignal;
  token: string;
};

export function recentMessage(id: unknown, sentAt: number, sinceMs: number, now = Date.now()): id is string {
  return (
    typeof id === "string" &&
    !!id &&
    id.length <= 256 &&
    Number.isSafeInteger(sentAt) &&
    sentAt >= Math.max(sinceMs, now - 10 * 60_000) &&
    sentAt <= now + 60_000
  );
}
