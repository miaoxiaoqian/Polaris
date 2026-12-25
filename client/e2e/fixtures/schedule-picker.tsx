import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ScheduledTasks } from "../../src/ScheduledTasks.js";
import type { Bot, HubConnection } from "../../src/connection.js";
import type { Conversation } from "../../../src/client-protocol/index.js";
import type { ScheduleMutation, ScheduledTask } from "../../../src/client-protocol/schedules.js";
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
let resolveHeld: ((value: unknown) => void) | undefined, hold = params.has("hold");
let failure: HubHttpError | undefined;
const connection = {
  state: { status: "online", user: { id: "owner", role: "owner" } },
  createConversation: async ({ clientActionId }: { clientActionId: string }) => {
    created.push(clientActionId);
    return { id: "result" };
  },
  http: async (path: string, options?: RequestInit) => {
    requests.push(path);
    if (options?.method === "POST") posts.push(JSON.parse(String(options.body)).mutation);
    if (failure) { const error = failure; failure = undefined; throw error; }
    if (hold) { hold = false; return new Promise(resolve => { resolveHeld = resolve; }); }
    return options?.method === "POST" ? { ok: true } : { jobs, schedulerAvailable: true };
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
    requests, posts, created,
    archive: (id: string) => setConversations(old => old.map(c => c.id === id ? { ...c, archived: true } : c)),
    fail: (status: number, code: string) => { failure = new HubHttpError(status, code); },
    revise: () => { jobs[0] = { ...groupJob, title: "另一设备的标题", updatedAt: "2030-01-02T00:00:00.000Z" }; },
    replaceJob: (patch: Partial<ScheduledTask>) => { jobs[0] = { ...groupJob, ...patch }; },
    removeBot: (id: string) => setBots(old => old.filter(bot => bot.id !== id)),
    keepFirst: (count: number) => setBots(old => old.slice(0, count)),
    hold: () => { hold = true; },
    release: () => resolveHeld?.({ jobs, schedulerAvailable: true }),
  } });
  return <><h1>工作台</h1>{open && <ScheduledTasks connection={connection} bots={bots} conversations={conversations} initialBot="alpha" close={() => setOpen(false)} openConversation={() => {}} newBot={() => {}}/>}</>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
