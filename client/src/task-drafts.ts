import { messageDeadline, validDeadline } from "../../src/task-deadline.js";
import { editableFields as fields, editedField, type TaskEdit, type TaskFields } from "./task-edit.js";

export type TaskDraft = TaskFields & { open: boolean; requestId: string; autoDeadlineAt?: number };
const blank = { text: "", category: "", deadline: "", notes: "", criteria: "" };
export const emptyDraft: TaskDraft = { ...blank, open: false, requestId: "" };
const prefix = "polaris.task-draft.v1:";
const byDevice = (device: string) => prefix + JSON.stringify(device) + ":";

// Only quick entry starts automatic date tracking. Editing the date by hand,
// including clearing it, takes precedence over all subsequent title changes.
export function reviseDraft(current: TaskDraft, patch: Partial<TaskFields>, open: boolean, now = Date.now()) {
  const next = { ...current, ...patch, open, requestId: crypto.randomUUID() };
  if (patch.deadline !== undefined) {
    delete next.autoDeadlineAt;
  } else if (patch.text !== undefined && (!open || current.autoDeadlineAt)) {
    // Recheck at the original time first. Editing a description after midnight
    // must not move the previously displayed "tomorrow" to another day.
    const previous = current.autoDeadlineAt;
    if (previous && current.deadline && messageDeadline(next.text, previous, "draft") === current.deadline)
      return next;
    next.deadline = messageDeadline(next.text, now, "draft");
    if (next.deadline) next.autoDeadlineAt = now;
  }
  return next;
}

export function hasEdits(edit?: TaskEdit) {
  return !!edit && fields.some((field) => editedField(edit, field));
}

// Spreadsheet tabs and Unicode line breaks can survive a paste into a text
// input. Keep words separate without splitting emoji or trimming while typing.
export function categoryInput(value: string) {
  return value.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/gu, " ");
}

function valid(fields: TaskFields) {
  return (
    typeof fields?.text === "string" &&
    fields.text.length <= 4000 &&
    typeof fields.category === "string" &&
    fields.category.length <= 32 &&
    fields.category === categoryInput(fields.category) &&
    typeof fields.notes === "string" &&
    fields.notes.length <= 4000 &&
    typeof fields.criteria === "string" &&
    fields.criteria.length <= 2000 &&
    typeof fields.deadline === "string" &&
    validDeadline(fields.deadline)
  );
}

// Only changed fields and their merge bases belong in this tab. In particular
// never duplicate an imported message, Agent prompt or result with a note.
function changes(edit: TaskEdit) {
  const patch: TaskEdit = { ...blank, base: { ...blank }, revision: edit.revision };
  for (const field of fields) {
    if (!editedField(edit, field)) continue;
    if (edit[field] === edit.base[field]) (patch.restored ??= []).push(field);
    patch[field] = edit[field];
    patch.base[field] = edit.base[field];
  }
  return patch;
}

export function fillRecoveredFields(edit: TaskEdit, latest: TaskFields): TaskEdit {
  const full = changes(edit);
  for (const field of fields) {
    if (!editedField(full, field)) full[field] = full.base[field] = latest[field];
  }
  return full;
}

type Snapshot = { draft: TaskDraft; edits: Map<string, TaskEdit>; volatile: boolean };
const empty = (): Snapshot => ({ draft: emptyDraft, edits: new Map(), volatile: false });
const stores = new Map<string, TaskDrafts>();

function keys(start: string) {
  const matches: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key?.startsWith(start)) matches.push(key);
  }
  return matches;
}

/** All panels for one owner in this window share a snapshot. A callback
 * from a panel that has closed can only acknowledge the exact draft it sent. */
class TaskDrafts {
  private state = empty();
  private listeners = new Set<() => void>();
  private retired = false;
  constructor(readonly key: string) {
    if (!key) return;
    try {
      for (const name of keys(key)) {
        try {
          const raw = JSON.parse(sessionStorage.getItem(name) ?? "null");
          // Drafts saved before categories were available have no category delta.
          if (raw && raw.category === undefined) raw.category = "";
          if (raw?.base && raw.base.category === undefined) raw.base.category = "";
          // Repair older pasted input without changing the host's merge base.
          if (typeof raw?.category === "string" && raw.category.length <= 32)
            raw.category = categoryInput(raw.category);
          if (!valid(raw)) continue;
          const id = name.slice(key.length);
          if (!id) {
            if (
              typeof raw.requestId !== "string" ||
              !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(raw.requestId)
            )
              continue;
            const { text, deadline, category, notes, criteria, requestId } = raw;
            this.state.draft = { text, deadline, category, notes, criteria, requestId, open: false };
            if (
              Number.isSafeInteger(raw.autoDeadlineAt) &&
              raw.autoDeadlineAt > 0 &&
              raw.autoDeadlineAt <= 8.64e15
            )
              this.state.draft.autoDeadlineAt = raw.autoDeadlineAt;
          } else if (
            id.length <= 160 &&
            valid(raw.base) &&
            Number.isSafeInteger(raw.revision) &&
            raw.revision >= 0 &&
            hasEdits(raw)
          ) {
            this.state.edits.set(id, { ...changes(raw), recovered: true });
          }
        } catch {
          /* Ignore a single broken entry, preserving other drafts. */
        }
      }
    } catch {
      this.state.volatile = true;
    }
  }

  get = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify() {
    this.listeners.forEach((listener) => listener());
  }
  private remember(id: string, value?: TaskEdit | TaskDraft) {
    const name = this.key + id;
    try {
      if (value) sessionStorage.setItem(name, JSON.stringify(value));
      else sessionStorage.removeItem(name);
    } catch {
      this.state.volatile = true;
      // Do not let a stale copy take the place of a later failed write.
      try {
        sessionStorage.removeItem(name);
      } catch {
        /* In-memory only. */
      }
    }
    this.notify();
  }
  updateDraft = (change: (current: TaskDraft) => TaskDraft) => {
    if (this.retired || !this.key) return;
    const next = change(this.state.draft);
    if (next === this.state.draft) return;
    const hasContent = fields.some((key) => key !== "category" && next[key].trim());
    this.state = { ...this.state, draft: next.open || hasContent ? next : emptyDraft };
    this.remember("", hasContent ? next : undefined);
  };
  setEdit = (id: string, value?: TaskEdit, expected?: TaskEdit) => {
    if (this.retired || !this.key || !id || (expected && this.state.edits.get(id) !== expected)) return;
    const edits = new Map(this.state.edits);
    if (value) edits.set(id, value);
    else edits.delete(id);
    this.state = { ...this.state, edits };
    this.remember(id, value && hasEdits(value) ? changes(value) : undefined);
  };
  retire() {
    this.retired = true;
    this.state = empty();
    this.notify();
  }
}

const unavailable = new TaskDrafts("");
export function taskDrafts(host: string, hub?: string, device?: string, owner?: string) {
  if (!host || !device || !hub || !owner) return unavailable;
  const key = byDevice(device) + JSON.stringify([host, hub, owner]) + ":";
  let store = stores.get(key);
  if (!store) {
    store = new TaskDrafts(key);
    stores.set(key, store);
  }
  return store;
}

export function clearTaskDrafts(device: string) {
  const start = byDevice(device);
  try {
    for (const key of keys(start)) sessionStorage.removeItem(key);
  } catch {
    /* Storage may be unavailable in a private WebView. */
  }
  for (const [key, store] of stores) {
    if (!key.startsWith(start)) continue;
    stores.delete(key);
    store.retire();
  }
}
