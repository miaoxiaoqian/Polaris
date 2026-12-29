// After npm run build: node --expose-gc scripts/benchmark-agent-context.mjs [--soak]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { GatewayChannel } from "../dist/src/gateway/channel.js";
import { Bridge } from "../dist/src/runtime/bridge.js";
import { SessionManager } from "../dist/src/runtime/session-manager.js";
import { SessionStore } from "../dist/src/state/session-store.js";

if (!global.gc) throw new Error("Run with node --expose-gc");
const soak = process.argv.includes("--soak");
const root = await mkdtemp(join(tmpdir(), "agent-context-"));
const store = new SessionStore(join(root, "session.json"));
const scope = { chatId: 84, conversationKey: "fixture", passive: true };
const bind = codexSessionId => store.upsert({
  telegramChatId: scope.chatId, conversationKey: scope.conversationKey,
  codexSessionId, status: "idle", updatedAt: new Date().toISOString(),
});

// No real account, model, workspace or network connection.
const channel = new GatewayChannel({
  options: { stateDir: root }, disconnect: async () => {},
  request: async (method, { conversationId: id }) => {
    assert.equal(method, "conversation");
    const title = createHash("sha256").update(id).digest("hex");
    return { id, type: "direct", title, ownerId: "owner", archived: false, createdAt: 1, workspacePath: "fixture/" + id,
      botIds: Array.from({ length: 12 }, (_, i) => "bot_" + i + "_" + title),
      modelOverrides: Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["bot_" + i, title + i])) };
  },
});
let calls = 0, reads = 0, sequence = 0, mode = "normal";
const adapter = {
  async getContextUsage(sessionId, options) {
    assert.equal(options.passive, true);
    calls++;
    if (mode === "offline") throw new Error("simulated offline");
    if (mode === "rebind") await bind(sessionId === "one" ? "two" : "one");
    return { pressureTokens: 245, contextWindow: 1000 };
  },
};
const manager = new SessionManager(store, adapter);
const bridge = new Bridge({}, {
  getExistingSession: (input, options) => { reads++; return manager.getExistingSession(input, options); },
}, adapter);
async function visit(count) {
  for (let i = 0; i < count; i++) {
    const id = "c_" + sequence++;
    assert.equal(await channel.conversationWorkspace(id), "fixture/" + id);
  }
}
function heap() {
  global.gc();
  global.gc();
  return process.memoryUsage().heapUsed;
}
try {
  await bind("one");
  await visit(1000);
  const baseline = heap();
  const report = () => console.log(JSON.stringify({ additional: sequence - 1000, retained: channel.conversations.size,
    heapDeltaMiB: +((heap() - baseline) / 1048576).toFixed(2) }));
  for (let i = 0; i < 4; i++) { await visit(5000); report(); }
  const read = () => bridge.getContextUsage(scope);
  const start = performance.now();
  const rounds = soak ? 360 : 1;
  for (let round = 1; round <= rounds; round++) {
    if (soak) await visit(500);
    calls = reads = 0;
    const samples = await Promise.all(Array.from({ length: 64 }, read));
    assert.equal(samples.filter(s => s?.pressureTokens === 245).length, 64);
    const batch = { engineCalls: calls, bindingReads: reads };
    mode = "rebind";
    const stale = await read();
    mode = "offline";
    await assert.rejects(read(), /simulated offline/);
    mode = "normal";
    assert.equal((await read()).pressureTokens, 245);
    if (round === 1) console.log(JSON.stringify({ ...batch, staleSample: !!stale }));
    if (soak) {
      assert.deepEqual(batch, { engineCalls: 1, bindingReads: 2 });
      assert.equal(stale, null);
      assert.equal(bridge.passiveContextReads.size, 0);
      assert.ok(channel.conversations.size <= 128);
      await wait(Math.max(0, start + round * 5000 - performance.now()));
      if (round % 60 === 0) report();
    }
  }
  console.log(JSON.stringify({ rounds, elapsedSeconds: Math.round((performance.now() - start) / 1000) }));
} finally {
  await bridge.destroy();
  await channel.disconnect();
  await rm(root, { recursive: true, force: true });
}
assert.equal(channel.conversations.size, 0);
