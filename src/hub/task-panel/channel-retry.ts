// Only polling reads use a server's retry window. Commands and replies must
// never be replayed automatically after an uncertain write.
export class ChannelRetry extends Error {
  readonly retryAfterMs: number;
  constructor(reason: "rate_limit" | "request_failed", headers: Headers) {
    super(reason);
    let delay = 0;
    for (const name of ["x-ogw-ratelimit-reset", "retry-after"]) {
      const value = headers.get(name)?.trim();
      if (!value) continue;
      const ms = /^\d{1,10}$/.test(value)
        ? Number(value) * 1000
        : name === "retry-after" && value.endsWith(" GMT")
          ? Date.parse(value) - Date.now()
          : 0;
      if (Number.isFinite(ms)) delay = Math.max(delay, Math.min(ms, 86_400_000));
    }
    this.retryAfterMs = delay;
  }
}

export const pollDelay = (backoff: number, error: unknown) =>
  error instanceof ChannelRetry ? Math.max(backoff, error.retryAfterMs) : backoff;

// Older Feishu APIs can use HTTP 400 for both throttling and invalid tokens.
// https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control
export function feishuFailure(code: unknown, headers: Headers) {
  if (code === 99991400) return new ChannelRetry("rate_limit", headers);
  if (code === 105001) return Error("request_failed");
  if (code === 99991663 || code === 99991665) return Error("expired");
  if (code === 99991672 || code === 99991673) return Error("permissions");
}
