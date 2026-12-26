// Personal checklists live in the existing note, including on older hosts.
// Offsets are UTF-16 positions in that exact revision, never in a preview.
export type ChecklistEntry = { start: number; end: number; mark: number; text: string; done: boolean };
export type ChecklistProgress = { checked: number; total: number };
export type ChecklistRequest = { id: string; revision: number; item: number; done: boolean };
export type ChecklistReceipt = ChecklistRequest & ChecklistProgress;

const box = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])\][ \t]+(\S[^\r\n]*)$/u;

// Code examples and ordinary lines are not tasks. Retaining their ranges
// lets the editor format a selection without normalizing the rest of the note.
export function checklistLines(notes: string) {
  const lines: { start: number; end: number; raw: string; entry?: ChecklistEntry }[] = [];
  let fence = "";
  for (const match of notes.matchAll(/[^\r\n]+/gu)) {
    const raw = match[0];
    const ticks = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(raw);
    if (fence) {
      if (ticks?.[1]?.startsWith(fence) && !ticks[2]!.trim()) fence = "";
      continue;
    }
    if (ticks) {
      fence = ticks[1]!;
      continue;
    }
    if (!raw.trim()) continue;
    const start = match.index, end = start + raw.length;
    const m = box.exec(raw);
    const entry = m ? {
      start, end, mark: start + m[1]!.length, text: m[3]!.trimEnd(), done: m[2] !== " ",
    } : undefined;
    lines.push({ start, end, raw, entry });
  }
  return lines;
}

export function checklistEntries(notes: string) {
  if (!notes.includes("[")) return [];
  return checklistLines(notes).flatMap((line) => line.entry ? [line.entry] : []);
}

export function checklistProgress(entries: ChecklistEntry[]): ChecklistProgress {
  return { checked: entries.reduce((n, entry) => n + Number(entry.done), 0), total: entries.length };
}

// One-based ordinal from the displayed note. Duplicate labels are allowed.
// Set a desired state, never flip a bit as a side effect of retrying.
export function setChecklistEntry(notes: string, entries: ChecklistEntry[], item: number, done: boolean) {
  const entry = entries[item - 1];
  if (!entry) return;
  if (entry.done === done) return notes;
  return notes.slice(0, entry.mark) + (done ? "x" : " ") + notes.slice(entry.mark + 1);
}
