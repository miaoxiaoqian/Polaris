// Node 24 after npm run build. Real session file and mutex, synthetic engine.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Bridge } from "../dist/src/runtime/bridge.js";
import { SessionManager } from "../dist/src/runtime/session-manager.js";
import { SessionStore } from "../dist/src/state/session-store.js";

if (!global.gc) throw new Error("Run with node --expose-gc");
const soak = process.argv.includes("--soak");
const seconds = Number(process.env.SOAK_SECONDS ?? 1800);
if (soak && (!Number.isSafeInteger(seconds) || seconds < 5 || seconds > 86400)) {
  throw new Error("SOAK_SECONDS must be 5–86400");
}
const history = 5000, width = 64;
const root = await mkdtemp(join(tmpdir(), "polaris-context-batch-"));
let reads = 0, calls = 0, stagger = false;
class MeasuredStore extends SessionStore {
  load(signal) { reads++; return super.load(signal); }
}
const store = new MeasuredStore(join(root, "session.json"));
const adapter = {
  async getContextUsage(id, options) {
    assert.equal(options.passive, true);
    calls++;
    const index = Number(id.slice(1));
    if (stagger) await wait(index % 16);
    return { pressureTokens: index + 1, contextWindow: 20000 };
  },
};
const bridge = new Bridge({}, new SessionManager(store, adapter), adapter);
const scopes = Array.from({ length: width }, (_, i) => ({
  chatId: history - i, conversationKey: "c" + (history - i), passive: true,
}));
async function batch() {
  calls = reads = 0;
  const start = performance.now();
  const results = await Promise.all(scopes.map(scope => bridge.getContextUsage(scope)));
  const elapsed = performance.now() - start;
  assert.equal(calls, width);
  results.forEach((result, i) => assert.equal(result?.pressureTokens, scopes[i].chatId));
  assert.equal(bridge.passiveContextReads.size, 0);
  return elapsed;
}
function memory() {
  global.gc();
  global.gc();
  const { heapUsed, rss } = process.memoryUsage();
  return { heapMiB: +(heapUsed / 1048576).toFixed(2), rssMiB: +(rss / 1048576).toFixed(2) };
}
try {
  await writeFile(store.filePath, JSON.stringify({ chats: Array.from({ length: history }, (_, i) => ({
    telegramChatId: i + 1, conversationKey: "c" + (i + 1), codexSessionId: "s" + i,
    status: "idle", updatedAt: "2026-01-01T00:00:00.000Z",
  })) }));
  await batch(); // warm up schema validation
  const rounds = soak ? Math.ceil(seconds / 5) : 9;
  const elapsed = [];
  const start = performance.now();
  let minReads = Infinity, maxReads = 0;
  for (let round = 1; round <= rounds; round++) {
    stagger = soak && round % 2 === 0;
    if (!soak) memory();
    const ms = await batch();
    if (!stagger) elapsed.push(ms);
    if (soak) {
      if (!stagger) assert.equal(reads, 2);
      assert.ok(reads >= 2 && reads <= width + 1);
      await wait(Math.max(0, start + round * 5000 - performance.now()));
    }
    minReads = Math.min(minReads, reads);
    maxReads = Math.max(maxReads, reads);
    if (round % 60 === 0 || round === rounds) {
      const sorted = elapsed.slice().sort((a, b) => a - b);
      console.log(JSON.stringify({ round, history, width, minReads, maxReads,
        alignedMedianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(2),
        checked: round * width, elapsedSeconds: +((performance.now() - start) / 1000).toFixed(2), ...memory() }));
    }
  }
} finally {
  try { await bridge.destroy(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
