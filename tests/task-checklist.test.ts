import { expect, it } from "vitest";
import { checklistEntries, checklistProgress, setChecklistEntry } from "../src/task-checklist.js";

it("recognizes complete Markdown checkboxes without mistaking instructions or examples for tasks", () => {
  const notes = [
    "正文 - [ ] 只是示例", " - [ ]  番茄 2 个   ", " * [X]\t燕麦", "+ [x] 鸡蛋 🥚",
    "1. [ ] 复核库存", "2) [ ] 复核库存", "- [ ] ", "- [x]没有分隔", "☐ 标题", "[ ] 标题",
    "~~~md", "- [ ] 样例", "~~~", "````markdown", "- [ ] 代码", "```", "- [x] 仍在代码中", "````",
    "- [ ] <b>保留原文</b>", "```", "- [ ] 代码到末尾",
  ].join("\r\n");
  const entries = checklistEntries(notes);
  expect(entries.map(({ text, done }) => [text, done])).toEqual([
    ["番茄 2 个", false], ["燕麦", true], ["鸡蛋 🥚", true],
    ["复核库存", false], ["复核库存", false], ["<b>保留原文</b>", false],
  ]);
  expect(checklistProgress(entries)).toEqual({ checked: 2, total: 6 });
  expect(setChecklistEntry(notes, entries, 5, true)).toBe(notes.replace("2) [ ]", "2) [x]"));
  expect(setChecklistEntry(notes, entries, 2, true)).toBe(notes);
  expect(setChecklistEntry(notes, entries, 2, false)).toBe(notes.replace("[X]", "[ ]"));
  for (const n of [0, -1, 0.5, NaN, 7]) expect(setChecklistEntry(notes, entries, n, true)).toBeUndefined();
});

it("only changes one character, even for duplicate items around CRLF, emojis and long notes", () => {
  for (const sep of ["\n", "\r\n", "\r"]) {
    const text = "🌟".repeat(68) + sep + Array.from({length: 150}, () => "- [ ] 确认库存").join(sep);
    const entries = checklistEntries(text);
    expect(entries).toHaveLength(150);
    for (const index of [1, 58, 150]) {
      const next = setChecklistEntry(text, entries, index, true)!;
      expect(next).toHaveLength(text.length);
      expect(checklistProgress(checklistEntries(next))).toEqual({ checked: 1, total: 150 });
      expect(setChecklistEntry(next, checklistEntries(next), index, false)).toBe(text);
    }
  }
  expect(checklistEntries("普通备注")).toEqual([]);
});
