import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export async function readInput(file: string, maximum: number): Promise<string> {
  if (!file.trim() || file.includes("\0")) throw new Error("输入文件路径无效。");
  const checked = await lstat(file);
  if (!checked.isFile() || checked.size === 0 || checked.size > maximum) throw new Error("输入须为大小受限、非空的普通文件，不能使用符号链接或设备文件。");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.dev !== checked.dev || before.ino !== checked.ino || before.size !== checked.size || before.mtimeMs !== checked.mtimeMs || before.ctimeMs !== checked.ctimeMs) throw new Error("读取前输入文件发生变化，请重新检查。");
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const after = await handle.stat();
    if (length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error("读取期间输入文件发生变化，请重新检查。");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)); }
    catch { throw new Error("输入文件不是有效的 UTF-8，请另存为 UTF-8 后重试。"); }
  } finally { await handle.close(); }
}
