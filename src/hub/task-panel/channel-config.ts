import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { configSchema } from "./channels.js";

function stamp(info: Stats) {
  if (
    !info.isFile() ||
    info.size > 32768 ||
    info.mode & 0o077 ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw Error("unsafe");
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join("/");
}

// setup replaces the file atomically. Check the opened descriptor too, so a
// rename between lstat and open cannot make the host trust different content.
export async function readChannelConfig(directory: string, previous?: string) {
  const file = join(directory, "task-channels.json");
  try {
    const revision = stamp(await lstat(file));
    if (revision === previous) return;
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      if (stamp(await handle.stat()) !== revision) throw Error("changed");
      const data = await handle.readFile("utf8");
      if (Buffer.byteLength(data) > 32768 || stamp(await handle.stat()) !== revision) throw Error("changed");
      return { revision, config: configSchema.parse(JSON.parse(data)) };
    } finally {
      await handle.close();
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    if (previous !== "absent") return { revision: "absent", config: configSchema.parse({}) };
  }
}
