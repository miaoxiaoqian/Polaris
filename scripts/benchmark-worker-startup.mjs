// Node 24, after npm run build. One fresh process per engine, no model calls.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const engine = process.argv[2] ?? "codex";
if (!global.gc || !["codex", "claude", "pi", "kimi"].includes(engine)) {
  throw new Error("Use node --expose-gc scripts/benchmark-worker-startup.mjs [codex|claude|pi|kimi]");
}
const root = await mkdtemp(join(tmpdir(), "polaris-startup-"));
let bridge;
try {
  await writeFile(join(root, "config.json"), JSON.stringify({
    engine, timezone: "UTC", ...(engine === "codex" ? { codexRuntime: "app-server" } : {}),
  }));
  const adapters = [];
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith("-adapter.js")) adapters.push(url.split("/").pop());
      return next(url, context);
    },
  });
  const start = performance.now();
  try {
    const { createGatewayBridge } = await import("../dist/src/gateway/worker.js");
    ({ bridge } = await createGatewayBridge({ HOME: root, TAROCUB_INSTANCE: "sample", CODEX_TELEGRAM_STATE_DIR: root }));
  } finally {
    hooks.deregister();
  }
  const elapsedMs = Math.round(performance.now() - start);
  global.gc();
  await wait(100);
  global.gc();
  const { heapUsed, rss } = process.memoryUsage();
  const mib = bytes => Number((bytes / 1048576).toFixed(2));
  console.log(JSON.stringify({ engine, adapters, elapsedMs, heapMiB: mib(heapUsed), rssMiB: mib(rss) }));
} finally {
  try { await bridge?.destroy(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
