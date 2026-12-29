import { describe, expect, it } from "vitest";
import { appendProcessTail } from "../src/codex/process-text.js";
import { StdoutLineBuffer } from "../src/codex/stdout-line-buffer.js";

describe("retained subprocess output", () => {
  it.each(["", "\n"])("matches the original UTF-16 tail with separator %j", separator => {
    const chunks = ["开头", "🧭", "x".repeat(128 * 1024), "中文\0", "\ud83d", "\ude80", "end"];
    for (const limit of [1, 2, 5, 4_000, 20_000]) {
      let tail = "", full = "";
      for (const chunk of chunks) {
        full = full ? full + separator + chunk : chunk;
        tail = appendProcessTail(tail, chunk, limit, separator);
        expect(tail).toBe(full.slice(-limit));
      }
      expect(appendProcessTail(tail, "", limit, separator)).toBe(tail);
    }
  });

  it("joins a partial protocol frame after a large line without changing split characters", () => {
    const lines = new StdoutLineBuffer(line => line.startsWith('{"method"'));
    const large = "文".repeat(128 * 1024);
    const partial = '{"method":"example","text":"\ud83d';
    expect(lines.push(large + "\n" + partial)).toEqual([large]);
    expect(lines.pendingLength).toBe(partial.length);
    expect(lines.hasStructuredPrefix()).toBe(true);
    expect(lines.push('\ude80"}\nnext\n')).toEqual(['{"method":"example","text":"🚀"}', "next"]);
    expect(lines.pendingLength).toBe(0);
    expect(lines.hasStructuredPrefix()).toBe(false);
  });
});
