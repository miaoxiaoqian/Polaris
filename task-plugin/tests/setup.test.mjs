import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveConfig, loadConfig, origin } from "../config.mjs";
test("channel secrets stay owner-only and invalid QR redirects are rejected", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-config-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "task-channels.json");
  const data = {
    weixin: { bot: "qa", user: "qa", token: "fixture", base: origin("https://ilinkai.weixin.qq.com/") },
  };
  await saveConfig(dir, data);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await loadConfig(dir), data);
  for (const bad of [
    "http://ilinkai.weixin.qq.com",
    "https://weixin.qq.com.bad.test",
    "https://***@weixin.qq.com",
    "https://weixin.qq.com/#x",
  ])
    assert.throws(() => origin(bad));
  await chmod(file, 0o644);
  await assert.rejects(loadConfig(dir));
});
