import { checklistLines } from "../../src/task-checklist.js";

// Textareas normalize CRLF to LF. Keep the original note's line endings
// outside the selection when formatting text imported from another system.
export function noteOffset(notes: string, position: number) {
  if (!notes.includes("\r\n")) return position;
  let offset = position;
  for (const match of notes.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset++;
  }
  return offset;
}

const prefix = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)?/u;
const blank = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+\[ \][ \t]*$/u;
const marker = "- [ ] ";

// The list shows a short preview only. Never edit or count from this text.
export function checklistPreview(notes: string) {
  return notes.replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]+/gmu, "")
    .trim().replace(/[\r\n]+/gu, " · ");
}

export function formatChecklist(notes: string, start: number, end: number) {
  if (!notes.trim()) return { value: marker, caret: marker.length };
  let value = "", cursor = 0;
  for (const line of checklistLines(notes)) {
    if (start !== end && (end <= line.start || start >= line.end)) continue;
    if (line.entry || blank.test(line.raw)) continue;
    const [, indent, bullet] = prefix.exec(line.raw)!;
    const text = line.raw.slice(indent!.length + (bullet?.length ?? 0));
    if (!text.trim()) continue;
    const box = /^\[[ xX]\][ \t]+/u.test(text) ? "" : "[ ] ";
    value += notes.slice(cursor, line.start) + indent + (bullet ?? "- ") + box + text;
    cursor = line.end;
  }
  return { value: value + notes.slice(cursor), caret: cursor ? value.length : end };
}

// Only continue an item at its end. A second Enter on an empty marker
// leaves the list. Editing in the middle and Shift+Enter stay native.
export function continueChecklist(notes: string, caret: number) {
  if (caret !== notes.length && notes[caret] !== "\n" && notes[caret] !== "\r") return;
  const line = checklistLines(notes).find((row) => row.end === caret);
  if (!line) return;
  let before: string;
  if (line.entry) {
    before = notes.slice(0, caret) + "\n" + line.raw.match(/^[ \t]*/u)![0] + marker;
  } else if (blank.test(line.raw)) {
    before = notes.slice(0, line.start);
  } else return;
  return { value: before + notes.slice(caret), caret: before.length };
}
