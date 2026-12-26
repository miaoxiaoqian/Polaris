import { expect, it } from "vitest";
import { checklistPreview, continueChecklist, formatChecklist, noteOffset } from "../src/task-note.js";

it("maps a textarea selection back to its imported note without changing surrounding CRLF", () => {
  const note = "🍽️\r\n一\r\n二\r\n三\r\n四";
  const input = note.replace(/\r\n/g, "\n");
  for (const label of ["一", "二", "三", "四"]) {
    const start = input.indexOf(label);
    const next = formatChecklist(note, noteOffset(note, start), noteOffset(note, start + 1));
    expect(next.value).toBe(note.replace(label, "- [ ] " + label));
    expect(checklistPreview(next.value)).toBe("🍽️ · 一 · 二 · 三 · 四");
  }
});

it("formats a pasted list or a selection, preserving prose, existing marks, bullets, blanks and code", () => {
  const raw = "周四 🥗\n白菜\n  * 吐司  \n\n1. 苹果\n- [x] 牛奶\n[X] 燕麦\n~~~\n示例\n~~~\n尾注";
  const result = formatChecklist(raw, raw.indexOf("菜"), raw.indexOf("尾注"));
  expect(result.value).toBe("周四 🥗\n- [ ] 白菜\n  * [ ] 吐司  \n\n1. [ ] 苹果\n- [x] 牛奶\n- [X] 燕麦\n~~~\n示例\n~~~\n尾注");
  expect(result.caret).toBe(result.value.indexOf("\n~~~"));
  expect(formatChecklist("第一行\n第二行", 0, 4).value).toBe("- [ ] 第一行\n第二行");
  expect(formatChecklist("", 0, 0)).toEqual({ value: "- [ ] ", caret: 6 });
  expect(formatChecklist("牛奶\n鸡蛋", 1, 1).value).toBe("- [ ] 牛奶\n- [ ] 鸡蛋");
  const existing = "- [x] 青菜\n- [ ] \n- [ ] 次日";
  expect(formatChecklist(existing, 0, 0).value).toBe(existing);
  expect(formatChecklist("a".repeat(4000), 0, 0).value).toHaveLength(4006);
});

it("only continues a complete item outside code and exits on an empty item", () => {
  const line = "  * [X] 鸡蛋";
  expect(continueChecklist(line, line.length - 1)).toBeUndefined();
  const next = continueChecklist(line + "\n尾注", line.length)!;
  expect(next.value).toBe(line + "\n  - [ ] \n尾注");
  expect(continueChecklist(next.value, next.caret)).toEqual({ value: line + "\n\n尾注", caret: line.length + 1 });
  for (const note of ["plain", "- [x] ", "~~~\n- [ ] plain", ""]) {
    expect(continueChecklist(note, note.length)).toBeUndefined();
  }
});
