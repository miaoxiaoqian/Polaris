import { parseHTML } from "linkedom";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { NoteFields } from "../src/TaskFields.js";
import { startTaskEdit, type TaskEdit } from "../src/task-edit.js";

it.each([
  ["", "保留我的修改", "本地备注"],
  ["", "采用另一端修改", "远端备注"],
  ["生活", "保留我的修改", "本地备注"],
  ["生活", "采用另一端修改", "远端备注"],
])("keeps category '%s' when resolving a note conflict with %s", async (category, choice, notes) => {
  const { document, window } = parseHTML("<html><body><main></main></body></html>");
  // React checks input support at import. Linkedom omits native form validation.
  document.oninput = null;
  const prototype = window.HTMLInputElement.prototype;
  const nativeValidation = "setCustomValidity" in prototype;
  prototype.setCustomValidity ??= () => {};
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.querySelector("main")!);
  const fields = { text: "周报", notes: "初稿", category: "", deadline: "", criteria: "" };
  const local = { ...startTaskEdit(fields, 1), notes: "本地备注", deadline: "2027-01-15" };
  const latest = { ...fields, notes: "远端备注", category: "工作" };
  const update = vi.fn<(edit?: TaskEdit) => void>();
  const render = (edit: TaskEdit) =>
    root.render(
      <NoteFields
        item={{ ...latest, id: "one", state: "queued", source: "manual", received_at: 0, revision: 2 }}
        edit={edit}
        now={0}
        categories={["工作"]}
        working={false}
        update={update}
        save={async () => true}
      />,
    );
  try {
    await act(async () => render(local));
    const input = document.querySelector<HTMLInputElement>('[aria-label="任务分类"]')!;
    expect(input.value).toBe("工作");
    await act(async () => {
      if (!category) return document.querySelector<HTMLButtonElement>('[aria-label="清除分类"]')!.click();
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, category);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => render(update.mock.lastCall![0]!));
    expect(input.value).toBe(category);
    const conflict = document.querySelector(".tt-conflict")!;
    expect(conflict.textContent).not.toContain("另一端的分类");
    const action = [...conflict.querySelectorAll("button")].find((button) => button.textContent === choice);
    await act(async () => action!.click());
    expect(update.mock.lastCall![0]).toMatchObject({
      category,
      notes,
      deadline: local.deadline,
      revision: 2,
    });
  } finally {
    await act(async () => root.unmount());
    if (!nativeValidation) Reflect.deleteProperty(prototype, "setCustomValidity");
    vi.unstubAllGlobals();
  }
});
