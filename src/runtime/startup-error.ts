/** Stable, non-sensitive metadata for the native desktop bootstrap. Keep this
 * dependency-free so a failed host-module import can still report its cause. */
const errorCodes = new Set([
  "HOST_DIRECTORY_REDIRECTED", "HOST_DIRECTORY_SHADOW_ONLY", "HOST_DIRECTORY_CONFLICT", "HOST_DIRECTORY_INCOMPLETE", "HOST_DIRECTORY_PROBE_FAILED", "HOST_DIRECTORY_FOREIGN_RUNTIME", "HOST_DIRECTORY_RUNTIME_UPDATE_REQUIRED",
  "ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND", "ERR_DLOPEN_FAILED", "ERR_UNSUPPORTED_ESM_URL_SCHEME",
  "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_PACKAGE_IMPORT_NOT_DEFINED", "ERR_REQUIRE_ESM",
  "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_INVALID_URL", "ERR_STREAM_PREMATURE_CLOSE",
  "EACCES", "EPERM", "ENOENT", "ENOTDIR", "EISDIR", "EINVAL", "EBUSY", "EADDRINUSE", "EIO",
  "SQLITE_CORRUPT", "SQLITE_NOTADB", "SQLITE_CANTOPEN", "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_ERROR",
]);
const errorKinds = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "AggregateError", "ZodError"]);
export type DesktopStartupPhase = "desktop_module" | "desktop_command";

function startupCode(error: unknown): string | undefined {
  let current = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && current && typeof current === "object" && !seen.has(current); depth++) {
    seen.add(current);
    const candidate = "code" in current ? current.code : undefined;
    if (typeof candidate === "string" && errorCodes.has(candidate)) return candidate;
    current = "cause" in current ? current.cause : undefined;
  }
}

// Private, stable child exit statuses. Never relay stderr, paths or log lines to the launcher.
const hubFailures = new Map<number, string>([
  [40, "EADDRINUSE"], [41, "EACCES"], [42, "EPERM"], [43, "SQLITE_BUSY"],
  [44, "SQLITE_LOCKED"], [45, "SQLITE_CANTOPEN"], [46, "SQLITE_CORRUPT"], [47, "SQLITE_NOTADB"],
]);

export function hubStartupExitCode(error: unknown): number {
  const code = startupCode(error);
  for (const [status, name] of hubFailures) if (name === code) return status;
  return 1;
}

export class HubStartupExitError extends Error {
  readonly code?: string;
  constructor(exitCode: number | null, signal: NodeJS.Signals | null) {
    const code = exitCode === null ? undefined : hubFailures.get(exitCode);
    super(`Hub exited before readiness (${code ?? signal ?? exitCode}). Inspect hub service logs.`);
    this.code = code;
  }
}

export function desktopStartupError(error: unknown, phase: DesktopStartupPhase): string {
  const code = startupCode(error);
  const name = error instanceof Error ? error.name : undefined;
  return `TAROBOT_STARTUP_V1|phase=${phase}${code ? `|error=${code}` : ""}${name && errorKinds.has(name) ? `|kind=${name}` : ""}`;
}
