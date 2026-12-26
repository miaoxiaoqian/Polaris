import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ScheduledTasks } from "../../src/ScheduledTasks.js";
import type { Bot, HubConnection } from "../../src/connection.js";
import type { Conversation } from "../../../src/client-protocol/index.js";
import type { ScheduleMutation, ScheduledTask, ScheduleTodo } from "../../../src/client-protocol/schedules.js";
import type { BriefChange, BriefSetting } from "../../../src/client-protocol/schedule-briefs.js";
import { HubHttpError } from "../../src/http-error.js";
import "../../src/styles.css";
import "../../src/brand-theme.css";
import "../../src/palette-tokens.css";
import "../../src/expressive-themes.css";

document.documentElement.dataset.palette = "white-violet";
document.documentElement.dataset.theme = "light";

const base = { engine: "codex", model: "gpt-6.1-sol", effort: "high", online: 1 };
const initial: Bot[] = [
  { ...base, id: "alpha", name: "研究助手" }, { ...base, id: "beta", name: "日历与邮件助手" },
  { ...base, id: "offline", name: "离线的写作助手", online: 0 },
  { ...base, id: "long", name: "负责跨地区项目的资料整理与每周进展汇总的长名称助手" },
  ...Array.from({ length: 60 }, (_, i) => ({ ...base, id: `bot_${i}`, name: `工作助手 ${String(i).padStart(2, "0")}` })),
];
const requests: string[] = [];
const params = new URLSearchParams(location.search);
const posts: ScheduleMutation[] = [], created: string[] = [];
const groupJob: ScheduledTask = {
  title: "群内简报", prompt: "列出会议议程", id: "abcdef01", conversationId: "team",
  timezone: "Asia/Shanghai", timing: { kind: "cron", expression: "30 7 * * *" }, sessionMode: "new_per_run",
  enabled: false, updatedAt: "2030-01-01T00:00:00.000Z", lastRunAt: null, lastError: null, nextRunAt: null, deliveryMode: "agent",
};
const jobs = params.has("group") ? [groupJob] : [];
const briefChanges: BriefChange[] = [];
const todoSaves: ScheduleTodo[] = [];
let briefs: BriefSetting[] | undefined;
if (params.has("brief")) {
  jobs[0] = { ...groupJob, title: "每天训练和买菜", enabled: true, conversationId: "result" };
  briefs = [{ channel: "feishu", mode: "off", version: "a".repeat(64) },
    { channel: "weixin", mode: "query", version: "b".repeat(64), state: "ready", botId: "beta", jobId: "fff10000" }];
}
let resolveHeld: ((value: unknown) => void) | undefined, hold = params.has("hold");
const list = () => ({ jobs, schedulerAvailable: true, briefs,
  briefRevisions: briefs && { [groupJob.id]: groupJob.updatedAt } });
let failure: HubHttpError | undefined;
const connection = {
  state: { status: "online", user: { id: "owner", role: "owner" } },
  createConversation: async ({ clientActionId }: { clientActionId: string }) => {
    created.push(clientActionId);
    return { id: "result" };
  },
  http: async (path: string, options?: RequestInit) => {
    requests.push(path);
    const brief = path === "/api/schedule-briefs" && options?.method === "POST" ? JSON.parse(String(options.body)) as BriefChange : undefined;
    if (brief) briefChanges.push(brief);
    else if (path.endsWith("/result") && options?.method === "POST") todoSaves.push(JSON.parse(String(options.body)));
    else if (options?.method === "POST") posts.push(JSON.parse(String(options.body)).mutation);
    if (failure) { const error = failure; failure = undefined; throw error; }
    if (hold) { hold = false; return new Promise(resolve => { resolveHeld = resolve; }); }
    if (brief) {
      const version = briefChanges.length.toString(16).padStart(64, "0");
      briefs = briefs?.map(s => s.channel !== brief.channel ? s : brief.mode === "off"
        ? { channel: s.channel, mode: "off", version }
        : { channel: s.channel, mode: brief.mode, botId: brief.botId, jobId: brief.jobId, version, state: brief.mode === "push" ? "waiting" : "ready" });
      return briefs;
    }
    return options?.method === "POST" ? { ok: true } : list();
  },
} as unknown as HubConnection;
const chats = [
  { id: "result", type: "direct", title: "研究结果", botIds: ["alpha"], archived: false },
  { id: "team", type: "group", title: "研究结果", botIds: ["alpha"], archived: false },
] as Conversation[];
function Fixture() {
  const [bots, setBots] = useState(initial), [open, setOpen] = useState(true);
  const [conversations, setConversations] = useState(chats);
  Object.assign(window, { scheduleFixture: {
    requests, posts, created, briefChanges, todoSaves,
    receipt: (state: "checking" | "sent") => {
      briefs = briefs?.map(s => s.mode === "push" ? { ...s, state } : s);
    },
    archive: (id: string) => setConversations(old => old.map(c => c.id === id ? { ...c, archived: true } : c)),
    fail: (status: number, code: string) => { failure = new HubHttpError(status, code); },
    revise: () => { jobs[0] = { ...groupJob, title: "另一设备的标题", updatedAt: "2030-01-02T00:00:00.000Z" }; },
    replaceJob: (patch: Partial<ScheduledTask>) => { jobs[0] = { ...groupJob, ...patch }; },
    removeBot: (id: string) => setBots(old => old.filter(bot => bot.id !== id)),
    keepFirst: (count: number) => setBots(old => old.slice(0, count)),
    hold: () => { hold = true; },
    release: (response?: unknown) => resolveHeld?.(response ?? list()),
  } });
  return <><h1>工作台</h1>{open && <ScheduledTasks connection={connection} bots={bots} conversations={conversations} initialBot="alpha" close={() => setOpen(false)} openConversation={() => {}} newBot={() => {}}/>}</>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
