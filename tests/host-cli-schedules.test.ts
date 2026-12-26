import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HOST_CLI_HELP, runHostCli } from "../src/host-cli/cli.js";
import { LocalHostClient } from "../src/host-cli/client.js";
import { previewScheduleFile, runScheduleCommand } from "../src/host-cli/schedules.js";
import { initializeHost } from "../src/host-cli/setup.js";

const plan = {
  title: "Daily brief", prompt: "Private instructions", timezone: "Asia/Shanghai",
  timing: { kind: "cron", expression: "30 7 * * *" }, sessionMode: "new_per_run",
};
const direct = { id: "chat", type: "direct", title: "Plans", archived: false, ownerId: "owner", botIds: ["alpha"], createdAt: 0 };
const group = { ...direct, id: "group", type: "group" };
const updatedAt = "2031-06-10T00:03:00.000Z";
const job = {
  ...plan, updatedAt, enabled: true, id: "ab12cd34", conversationId: direct.id, deliveryMode: "agent",
  nextRunAt: null, lastRunAt: null, lastError: "Private details",
};
const route = "/api/bots/alpha/schedules";
let root: string, file: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "schedule-cli-"));
  file = join(root, "plan.json");
  await writeFile(file, JSON.stringify(plan));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("previews locally in the plan timezone without enrolling, creating state or echoing the prompt", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2035-01-05T23:31:00Z");
  const connect = vi.spyOn(LocalHostClient, "connect").mockRejectedValue(new Error("unexpected connection"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const directory = join(root, "no-host");
  await runHostCli(["schedules", "preview", "--from", file, "--state-dir", directory, "--json"]);
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual({
    timezone: plan.timezone, nextRunAt: "2035-01-06T23:30:00.000Z", localTime: "2035-01-07 07:30:00",
  });
  await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  expect(HOST_CLI_HELP).toContain("schedules preview");
  for (const args of [["preview", "--bot", "alpha"], ["list", "--yes"], ["create", job.id],
    ["pause", job.id, "--from", file], ["remove", job.id, "--confirm-group", "group"], ["unknown"]]) {
    await expect(runHostCli(["schedules", ...args, "--state-dir", directory])).rejects.toThrow();
  }
  expect(connect).not.toHaveBeenCalled();
});

it("rejects invalid input, unexpected settings, bad calendars and nonexistent local times before any write", async () => {
  const request = vi.fn();
  for (const raw of ["invalid", "{}", JSON.stringify({ ...plan, conversationId: "unknown" }),
    JSON.stringify({ ...plan, timezone: "Invalid/Zone" }),
    JSON.stringify({ ...plan, timing: { kind: "cron", expression: "* * * * * *" } }),
    ...["2035-02-29T07:30:00Z", "2035-03-11T02:30", "2000-01-01T00:00"].map(at =>
      JSON.stringify({ ...plan, timezone: "America/New_York", timing: { kind: "once", at } }))]) {
    await writeFile(file, raw);
    await expect(previewScheduleFile(file)).rejects.toThrow();
    await expect(runScheduleCommand({ request }, "create", undefined, { bot: "alpha", conversation: "chat", from: file }, vi.fn())).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
});

it("keeps prompts and error details out of list output and uses the existing authenticated owner endpoint", async () => {
  await initializeHost(root, "Schedule CLI");
  const request = vi.fn().mockResolvedValue({ schedulerAvailable: true, jobs: [job] });
  const close = vi.fn(), log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(LocalHostClient, "connect").mockResolvedValue({ request, close } as unknown as LocalHostClient);
  for (const args of [[], [job.id]]) await runHostCli(["schedules", "list", ...args, "--bot", "alpha", "--state-dir", root]);
  expect(request.mock.calls).toEqual([[route], [route]]);
  expect(log.mock.calls[0]![0]).not.toContain("Private");
  expect(JSON.parse(log.mock.calls[0]![0]).jobs[0]).toMatchObject({ id: job.id, failed: true, updatedAt });
  expect(JSON.parse(log.mock.calls[1]![0])).toEqual(job);
  expect(close).toHaveBeenCalledTimes(2);
});

it("lists just the latest run, reserving prior outcomes for a request by ID", async () => {
  const recentRuns = [{ outcome: "submitted", ranAt: updatedAt }, { outcome: "budget_exhausted", ranAt: "2031-06-09T00:03:00.000Z" }];
  const request = vi.fn().mockResolvedValue({ schedulerAvailable: true, jobs: [{ ...job, recentRuns, lastError: null }] });
  const list = await runScheduleCommand({ request }, "list", undefined, { bot: "alpha" }, vi.fn());
  expect(list).toMatchObject({ jobs: [{ latestRun: recentRuns[0], failed: false }] });
  expect(JSON.stringify(list)).not.toContain("budget_exhausted");
  expect(await runScheduleCommand({ request }, "list", job.id, { bot: "alpha" }, vi.fn())).toMatchObject({ recentRuns });
});

it("reads only a requested result, rejects unrelated responses and keeps reads free of mutations", async () => {
  const answer = { jobId: job.id, conversationId: job.conversationId, messageId: "msg_1", ranAt: updatedAt, text: "Two tomatoes" };
  const request = vi.fn().mockResolvedValue({ ...answer, prompt: "Never return" });
  const announce = vi.fn();
  const read = (id?: string, message?: string) => runScheduleCommand({ request }, "result", id, { bot: "alpha", message }, announce);
  await expect(read()).rejects.toThrow();
  await expect(read("not-an-id")).rejects.toThrow();
  await expect(read(job.id, "bad/path")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  expect(await read(job.id)).toEqual(answer);
  expect(await read(job.id, answer.messageId)).toEqual(answer);
  expect(request.mock.calls).toEqual([[route + "/" + job.id + "/result"], [route + "/" + job.id + "/result?messageId=msg_1"]]);
  await expect(read(job.id, "msg_2")).rejects.toThrow();
  await expect(read("ab123456")).rejects.toThrow();
  expect(announce).not.toHaveBeenCalled();
  expect(HOST_CLI_HELP).toContain("schedules result");
});

it("only saves the exact previewed reply to personal notes, without passing arbitrary notes or dispatching", async () => {
  const taskId = randomUUID();
  const answer = { jobId: job.id, conversationId: job.conversationId, messageId: "msg_1", ranAt: updatedAt,
    text: "Buy 2 tomatoes", todo: { version: 5 } };
  const request = vi.fn(async (_path: string, method?: string, _body?: unknown) => method === "POST"
    ? { jobId: job.id, messageId: answer.messageId, taskId, created: true } : answer);
  const save = (options = {}) => runScheduleCommand({ request }, "todo", job.id, { bot: "alpha", title: "Groceries", ...options }, vi.fn());
  const preview = await save() as { revision: string };
  expect(preview).toMatchObject({ preview: true, title: "Groceries", notes: answer.text });
  const approval = { revision: preview.revision, yes: true };
  await expect(save({ yes: true })).rejects.toThrow();
  await expect(save({ ...approval, title: "Something else" })).rejects.toThrow();
  answer.todo.version++;
  await expect(save(approval)).rejects.toThrow();
  answer.todo.version--;
  expect(await save(approval)).toMatchObject({ taskId, created: true });
  expect(request.mock.calls.filter(c => c[1] === "POST")).toEqual([[
    route + "/" + job.id + "/result", "POST", { action: "todo", title: "Groceries", messageId: answer.messageId, version: 5 },
  ]]);
  expect(HOST_CLI_HELP).toContain("schedules todo");
});

it("previews exactly one bound channel and rejects a stale confirmation without a write", async () => {
  await initializeHost(root, "Schedule CLI");
  const destination = "/api/schedule-briefs";
  const bound = { channel: "feishu", mode: "off", version: "a".repeat(64) };
  const selected = { ...job };
  const request = vi.fn(async (path: string, _method?: string, _body?: unknown) => path === destination
    ? [bound] : { schedulerAvailable: true, jobs: [selected], briefs: [bound], briefRevisions: { [job.id]: updatedAt } });
  vi.spyOn(LocalHostClient, "connect").mockResolvedValue({ request, close: vi.fn() } as unknown as LocalHostClient);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const run = (...args: string[]) => runHostCli(["schedules", "brief", ...args, "--state-dir", root, "--json"]);
  const enable = [job.id, "--bot", "alpha", "--channel", "feishu", "--mode", "push"];
  await run();
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual([bound]);
  await expect(run(job.id, "--bot", "alpha", "--channel", "weixin", "--mode", "push")).rejects.toThrow();
  await expect(run(...enable, "--yes")).rejects.toThrow();
  await run(...enable);
  const preview = JSON.parse(log.mock.calls.at(-1)![0]);
  expect(preview).toMatchObject({ preview: true, title: plan.title, channel: "feishu", mode: "push" });
  expect(JSON.stringify(preview)).not.toContain("Private");
  const confirm = ["--revision", preview.revision, "--yes"];
  selected.updatedAt = "2031-06-10T00:05:00.000Z";
  await expect(run(...enable, ...confirm)).rejects.toThrow("重新预览");
  selected.updatedAt = updatedAt;
  bound.version = "b".repeat(64);
  await expect(run(...enable, ...confirm)).rejects.toThrow("重新预览");
  expect(request.mock.calls.every(call => call.length === 1)).toBe(true);
  bound.version = "a".repeat(64);
  await run(...enable, ...confirm);
  expect(request.mock.calls.at(-1)).toEqual([destination, "POST", { ...bound, mode: "push", botId: "alpha",
    conversationId: direct.id, jobId: job.id, expectedUpdatedAt: updatedAt }]);
  const off = ["--channel", "feishu", "--mode", "off"];
  await run(...off);
  await run(...off, "--revision", JSON.parse(log.mock.calls.at(-1)![0]).revision, "--yes");
  expect(request.mock.calls.at(-1)).toEqual([destination, "POST", bound]);
  expect(HOST_CLI_HELP).toContain("schedules brief");
});

it("prints the request ID before submitting once, with a usable receipt after a lost response", async () => {
  await initializeHost(root, "Schedule CLI");
  const requestId = randomUUID();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "error").mockImplementation(() => {});
  const request = vi.fn().mockResolvedValueOnce([direct]).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([direct]).mockResolvedValueOnce({ ok: true, id: job.id });
  const close = vi.fn();
  vi.spyOn(LocalHostClient, "connect").mockResolvedValue({ request, close } as unknown as LocalHostClient);
  const command = ["schedules", "create", "--bot", "alpha", "--conversation", "chat", "--from", file, "--request-id", requestId, "--state-dir", root];
  await expect(runHostCli(command)).rejects.toThrow("offline");
  expect(request).toHaveBeenCalledTimes(2);
  expect(warn.mock.calls[0]![0]).toContain(requestId);
  expect(warn.mock.invocationCallOrder[0]!).toBeLessThan(request.mock.invocationCallOrder[1]!);
  expect(log).not.toHaveBeenCalled();
  await runHostCli(command);
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual({ ok: true, id: job.id, requestId });
  expect(request.mock.calls[1]).toEqual([route, "POST", {
    mutation: { action: "create", settings: plan, requestId, conversationId: "chat" }, locale: "zh",
  }]);
  expect(request.mock.calls[3]).toEqual(request.mock.calls[1]);
  expect(close).toHaveBeenCalledTimes(2);
});

it("checks the topic's parent and requires the exact destination to confirm a group action", async () => {
  const request = vi.fn();
  const options = { bot: "alpha", conversation: "topic", revision: updatedAt };
  const topic = { ...direct, id: "topic", parentId: "group" };
  const run = (confirm?: string) => runScheduleCommand({ request }, "resume", job.id, { ...options, "confirm-group": confirm }, vi.fn());
  for (const parent of [[], [{ ...group, archived: true }], [{ ...group, botIds: [] }]]) {
    request.mockResolvedValueOnce([topic, ...parent]);
    await expect(run("topic")).rejects.toThrow("不可用");
  }
  for (const confirm of [undefined, group.id]) {
    request.mockResolvedValueOnce([topic, group]);
    await expect(run(confirm)).rejects.toThrow("--confirm-group");
  }
  expect(request.mock.calls.every(call => call[0] === "/api/conversations")).toBe(true);
  request.mockResolvedValueOnce([topic, group]).mockResolvedValueOnce({ ok: true });
  await run("topic");
  expect(request).toHaveBeenLastCalledWith(route, "POST", expect.objectContaining({
    mutation: expect.objectContaining({ action: "enabled", conversationId: "topic", enabled: true, expectedUpdatedAt: updatedAt }),
  }));
});

it("requires an exact revision, preserves settings, and allows a stale destination to be paused or removed explicitly", async () => {
  const request = vi.fn(), announce = vi.fn();
  const options = { bot: "alpha", conversation: direct.id, revision: updatedAt };
  await expect(runScheduleCommand({ request }, "pause", job.id, { ...options, revision: "yesterday" }, announce)).rejects.toThrow("--revision");
  await expect(runScheduleCommand({ request }, "remove", job.id, options, announce)).rejects.toThrow("--yes");
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce([direct]).mockResolvedValueOnce({ ok: false, error: "schedule_conflict" });
  await expect(runScheduleCommand({ request }, "update", job.id, { ...options, from: file }, announce)).rejects.toThrow("schedule_conflict");
  expect(request.mock.calls[1]![2].mutation).toMatchObject({ action: "update", settings: plan, id: job.id, expectedUpdatedAt: updatedAt });
  request.mockResolvedValue({ ok: true });
  await runScheduleCommand({ request }, "pause", job.id, options, announce);
  await runScheduleCommand({ request }, "remove", job.id, { ...options, yes: true }, announce);
  expect(request.mock.calls[2]![2].mutation).toMatchObject({ action: "enabled", enabled: false, expectedUpdatedAt: updatedAt });
  expect(request.mock.calls[3]![2].mutation).toMatchObject({ action: "remove", expectedUpdatedAt: updatedAt });
  expect(request).toHaveBeenCalledTimes(4);
});
