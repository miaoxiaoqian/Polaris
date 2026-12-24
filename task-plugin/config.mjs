import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { configSchema } from "../dist/src/hub/task-panel/channels.js";
export function origin(value) {
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*weixin\.qq\.com\/?$/.test(value)) throw Error("untrusted");
  return new URL(value).origin;
}
export async function loadConfig(dir) {
  const file = join(dir, "task-channels.json");
  try {
    const s = await lstat(file);
    if (!s.isFile() || s.mode & 0o077 || s.uid !== process.getuid() || s.size > 32768) throw Error("unsafe");
    return configSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw e;
  }
}
export async function saveConfig(dir, data) {
  const json = JSON.stringify(configSchema.parse(data), null, 2) + "\n";
  if (Buffer.byteLength(json) > 32768) throw Error("size");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o022) throw Error("unsafe");
  const file = join(dir, "task-channels.json"),
    temp = file + "." + randomUUID();
  try {
    await writeFile(temp, json, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
  await loadConfig(dir);
}
