import { expect, it } from "vitest";
import type { Conversation } from "../src/client-protocol/index.js";
import type { ScheduledTask } from "../src/client-protocol/schedules.js";
import { buildCronInput } from "../src/tools/cron-add-tool.js";
import { continueDraft, editDraft, fresh, previewSchedule, scheduleDestinations, settings } from "../client/src/schedule-draft.js";

const now = new Date("2035-01-05T23:31:00Z"); // Saturday morning in Shanghai.
const draft = { ...fresh(), title: "Brief", prompt: "Read the plan", time: "07:30", timezone: "Asia/Shanghai" };
const context = { stateDir: ".", channel: "lark", chatId: 1, userId: 1, locale: "en" } as const;

it("previews the next occurrence in the target timezone with strict preset cadence", () => {
  expect(previewSchedule(settings(draft), now).at).toBe("2035-01-06T23:30:00.000Z");
  expect(previewSchedule(settings({ ...draft, frequency: "weekdays" }), now).at).toBe("2035-01-07T23:30:00.000Z");
  expect(previewSchedule(settings({ ...draft, frequency: "weekly", days: [0] }), now).at).toBe("2035-01-06T23:30:00.000Z");
  expect(previewSchedule(settings({ ...draft, frequency: "custom", expression: "*/15 * * * *" }), now).at).toBe("2035-01-05T23:45:00.000Z");
  for (const expression of ["", "0 9 * *", "30 7 31 2 *", "0 0 9 * * *"]) {
    expect(previewSchedule(settings({ ...draft, frequency: "custom", expression }), now).error).toBeTruthy();
  }
  expect(previewSchedule(settings({ ...draft, timezone: "Not/AZone" }), now).error).toBeTruthy();
  expect(previewSchedule(settings({ ...draft, time: "" }), now).error).toBeTruthy();
});

it("round trips all 127 nonempty weekly choices and selects the next matching local morning", () => {
  const weekly = { ...draft, frequency: "weekly" as const };
  expect(previewSchedule(settings({ ...weekly, days: [] }), now).error).toBeTruthy();
  for (let mask = 1; mask < 128; mask++) {
    const days = [1, 2, 3, 4, 5, 6, 0].filter(day => mask & (1 << day));
    const plan = settings({ ...weekly, days });
    const job: ScheduledTask = {
      ...plan, id: "aa11bb22", conversationId: "room", deliveryMode: "agent", enabled: true,
      updatedAt: now.toISOString(), lastRunAt: null, lastError: null, nextRunAt: null,
    };
    expect(editDraft(job)).toMatchObject({ frequency: "weekly", days, time: "07:30" });
    expect(settings(editDraft(job), job)).toEqual(plan);
    // At 07:31 on Saturday, the earliest candidate is Sunday 07:30 Shanghai.
    const nextDay = Math.min(...days);
    expect(previewSchedule(plan, now).at).toBe(new Date(Date.UTC(2035, 0, 6 + nextDay, 23, 30)).toISOString());
  }
});

it("preserves exact saved expressions, remote changes and local multi-day edits", () => {
  const job: ScheduledTask = {
    ...settings(draft), id: "aa11bb22", conversationId: "room", timing: { kind: "cron", expression: "30 07 * * 0,2,1" },
    deliveryMode: "agent", enabled: true, updatedAt: now.toISOString(), lastRunAt: null, lastError: null, nextRunAt: null,
  };
  const prior = editDraft(job);
  expect(settings({ ...prior, prompt: "New plan" }, job).timing).toEqual(job.timing);
  const latest = { ...job, title: "Other device", timing: { kind: "cron", expression: "0 9 * * 2,4" } } as const;
  expect(continueDraft({ ...prior, prompt: "New" }, job, latest)).toMatchObject({ days: [2, 4], time: "09:00", prompt: "New" });
  expect(continueDraft({ ...prior, days: [1, 3, 5] }, job, latest)).toMatchObject({ days: [1, 3, 5], time: "07:30", title: "Other device" });
  for (const expression of ["30 7 * * 1,5-6", "30 7 * * MON,WED", "30 7 1 * 1,3,5", "*/10 7 * * 1,3,5"]) {
    const custom = { ...job, timing: { kind: "cron", expression } } as const;
    expect(editDraft(custom).frequency).toBe("custom");
    expect(settings(editDraft(custom), custom).timing).toEqual(custom.timing);
  }
});

it("rejects nonexistent dates and DST gaps before creating a conversation and on the host", async () => {
  const zone = "America/New_York";
  for (const at of ["2035-02-29T11:00", "2035-03-11T02:30", "2035-03-11T04:59:60"]) {
    const input = { ...draft, frequency: "once" as const, timezone: zone, at };
    expect(previewSchedule(settings(input), now).error).toBeTruthy();
    await expect(buildCronInput({ timezone: zone, prompt: draft.prompt, at }, context)).rejects.toThrow("invalid at timestamp");
  }
  const at = "2035-03-11T03:30";
  const preview = previewSchedule(settings({ ...draft, frequency: "once", timezone: zone, at }), now);
  expect(preview.at).toBe("2035-03-11T07:30:00.000Z");
  expect((await buildCronInput({ timezone: zone, prompt: draft.prompt, at }, context)).targetAt).toBe(preview.at);
  expect(previewSchedule(settings({ ...draft, frequency: "once", at: "2035-01-06T07:31" }), now).error).toBeTruthy();
});

it("preserves the exact instant on an unrelated edit during a repeated local hour", () => {
  const job: ScheduledTask = {
    ...settings(draft), id: "aa11bb22", conversationId: "room", timezone: "America/New_York",
    timing: { kind: "once", at: "2035-11-04T06:30:27.123Z" }, deliveryMode: "agent", enabled: false,
    updatedAt: now.toISOString(), lastRunAt: null, lastError: null, nextRunAt: null,
  };
  const original = editDraft(job);
  expect(original.at).toBe("2035-11-04T01:30");
  expect(settings({ ...original, title: "Updated" }, job).timing).toEqual(job.timing);
  expect(settings({ ...original, timezone: "UTC" }, job).timing).toEqual({ kind: "once", at: original.at });
  expect(settings({ ...original, at: "2035-11-04T03:30" }, job).timing).toEqual({ kind: "once", at: "2035-11-04T03:30" });
  expect(editDraft({ ...job, timezone: "legacy/broken" }).at).toBe("");
});

it("identifies direct, group and topic destinations and excludes inaccessible parents", () => {
  const direct: Conversation = { id: "direct", type: "direct", botIds: ["bot"], ownerId: "owner", title: "Brief", createdAt: 0, archived: false };
  const group = { ...direct, id: "group", type: "group" } as const;
  const chats = scheduleDestinations([direct, group, { ...direct, id: "alternate" },
    { ...group, id: "archived", archived: true }, { ...group, id: "child", parentId: "archived" },
    { ...group, id: "missing", parentId: "unknown" }, { ...direct, id: "other", botIds: ["other"] },
    { ...direct, id: "revoked", parentId: "other" }, { ...direct, id: "topic", parentId: "group" }], "bot");
  expect(chats.get("revoked")?.available).toBe(false);
  expect(chats.get("topic")).toMatchObject({ group: true, available: true });
  expect(chats.get("direct")?.label).not.toBe(chats.get("alternate")?.label);
  expect(chats.get("direct")?.group).toBe(false);
  expect(chats.get("group")).toMatchObject({ available: true, group: true });
  expect(chats.has("other")).toBe(false);
  for (const id of ["archived", "child", "missing"]) expect(chats.get(id)?.available).toBe(false);
});
