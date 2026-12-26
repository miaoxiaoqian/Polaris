import { dayBounds, displayDeadline, messageDeadline } from "../../task-deadline.js";
import type { TaskBoard } from "./board.js";
import { taskFromMessage } from "./inbox.js";
import { concise, digest, MobileChat, type MobileTurn } from "./mobile-chat.js";
import { asksForAssistants, assistantLabel, namedAssistant, numberedAssistant } from "./mobile-assistants.js";

type Source = "feishu" | "weixin" | "web";
export type ActionContext = MobileTurn & {
  source: Source;
  scope: string;
  sentAt: number;
  infer: boolean;
  watch?: (id: string, title: string) => void;
  unwatch?: (id: string) => void;
  talkUrl?: string;
};
type ListEntry = {
  id: string;
  text: string;
  deadline?: string;
  category?: string;
  revision?: number;
  state: string;
  task_state: string | null;
  needs_acceptance?: number;
  child_attention?: number;
};
const status: Record<string, string> = {
  queued: "待办",
  active: "进行中",
  review: "待确认",
  failed: "未完成",
  done: "已完成",
};
function reviewReason(item: ListEntry) {
  if (item.needs_acceptance) return "待验收";
  if (item.child_attention) return "子任务待处理";
  if (item.task_state === "awaiting_approval") return "待审批";
  if (item.task_state === "waiting_input") return "等待补充";
  if (item.task_state === "needs_attention") return "待核实";
  return "核对回执";
}
const labels = (item: ListEntry, now: number) =>
  [
    item.task_state === "cancelled" ? "已取消" : status[item.state],
    item.state === "review" && reviewReason(item),
    item.category && "「" + item.category + "」",
    item.deadline && displayDeadline(item.deadline, now),
  ]
    .filter(Boolean)
    .join(" · ");
const number = (s: string) => Number(s) || "一二三四五六七八".indexOf(s) + 1;
// Require a separator between numbers. A year or a month can start the
// argument, as in “分类 1 2026 预算” and “改期 1，6 月 3 日”.
const multipleNumbers =
  /^(?:进度|查看|完成|重开|改期|分类|把)\s*第?\s*[1-8一二三四五六七八](?:个|条|项)?\s*(?:[、,和与及至到/~–—-]|以及)\s*第?\s*(?:\d{1,2}(?!\d|\s*月)|[一二三四五六七八九十])/u;
// Quoting preserves a literal category called “未分类”, just like the picker.
const categoryName = (name: string) => (name === "未分类" ? "" : (/^「(.+)」$/u.exec(name)?.[1] ?? name));
const taskHelp =
  "发「待办」查清单，「今天」「明天」查当天到期的任务，「逾期」查已过期的未完成任务，「待确认」查等你处理的任务。\n发「记一下 明天下午三点前交周报」或「任务：【工作】明天 15:00 交周报」添加。\n查清单后可发「完成 1」「改期 1 明天」「分类 1 工作」。误勾后可发「重开 1」。";
const reviewHelp = "请在 Polaris 的「任务 → 待确认」核对详情并操作。";
const listLifetime = 10 * 60_000;
const listKey = (ctx: ActionContext) => digest(ctx.owner, ctx.source, ctx.scope, ctx.session);
const refreshAssistants = "请发「有哪些助手」查看最新编号，再指定一位助手。";
const sameAssistant = "名称或编号有重叠，请在 Polaris 核对完整 ID 后使用「找 ID 对话内容」。";
const decision = /^(?:批准|同意|通过|确认|审批(?:并派发|通过)?|派发|验收(?:通过)?|要求修改|重试|拒绝|取消(?:任务)?)/u;
const decisionTarget = /^(?:第|#)?\s*[0-9一二三四五六七八九十]+(?:\s*[个条项])?(?:\s*(?:任务|待办))?\s*(?:[吧吗]?$|[，,、和与及至到/~–—-])/u;
function isDecision(command: string, reviewing: boolean) {
  const text = command.normalize("NFKC").replace(/^(?:请你?|麻烦你?)?(?:帮我)?[,\s]*/u, "");
  const reverse = /^(?:把)?(?:第|#)?\s*[0-9一二三四五六七八九十]+(?:\s*[个条项])?(?:\s*(?:任务|待办))?[,\s]*/u.exec(text);
  if (reverse) return decision.test(text.slice(reverse[0].length));
  const verb = decision.exec(reviewing ? text.replace(/^(?:全部|都)\s*/u, "") : text);
  if (!verb) return false;
  const target = verb.input.slice(verb[0].length).replace(/^[,:\s]+/u, "");
  return (reviewing && /^(?:全部|所有|都)?(?:任务|待办)?[吧吗]?$/u.test(target)) || decisionTarget.test(target);
}
const chatHelp = "直接说话，或发「有哪些助手」「找 项目助理 讨论周报」「新对话」。";

// Keep numbers local to a single verified conversation. Never resolve a
// number against a different list after another device has edited the board.
export class MobileActions {
  private list:
    | {
        key: string;
        filter: string;
        page: number;
        more: boolean;
        category?: string;
        at: number;
        items: ListEntry[];
      }
    | undefined;
  private numberedAt = 0;
  private listVersion = 0;
  private reset = "";
  private assistants?: { at: number; key: string };
  private directoryVersion = 0;
  constructor(
    private board: TaskBoard,
    private chat: MobileChat,
  ) {}

  // Retain the ordering boundary even when a reset or a lost reply clears
  // the list. Some channels report the same timestamp for successive turns.
  private acceptNumberTime(sentAt: number) {
    if (sentAt < this.numberedAt) return false;
    this.numberedAt = sentAt;
    return true;
  }

  clearNumbers(sentAt = this.numberedAt) {
    this.numberedAt = Math.max(this.numberedAt, sentAt);
    this.listVersion++;
    this.list = undefined;
    this.assistants = undefined;
    this.directoryVersion++;
  }

  private async directory(ctx: ActionContext) {
    const allowed = await this.chat.agents(ctx);
    // Check the ordered roster again on every numbered request. A changed
    // binding, name, position or permission must not select a replacement.
    const key = digest(ctx.owner, ctx.source, ctx.scope, ctx.session, this.reset,
      JSON.stringify([ctx.authorized, allowed.map(({ id, name }) => [id, name])]));
    const shown = allowed.slice(0, 20).map(({ id, name, online }) => ({
      id, name: concise(name.replace(/\s+/gu, " "), 38), online,
    }));
    const labels = shown.map(bot => assistantLabel(bot, shown));
    const reserved = new Set<number>();
    for (const bot of allowed) {
      const address = numberedAssistant("找" + bot.name.trim());
      if (address && !address.body && shown[address.number - 1]?.id !== bot.id) reserved.add(address.number);
    }
    const entries = shown.map((bot, i) => ({
      ...bot,
      label: labels[i],
      ambiguous: reserved.has(i + 1) || labels.indexOf(labels[i]!) !== labels.lastIndexOf(labels[i]!),
    }));
    return { entries, key, more: allowed.length > shown.length };
  }

  private async showAssistants(ctx: ActionContext) {
    if (!this.acceptNumberTime(ctx.sentAt)) return "已忽略较早的助手列表请求。";
    const version = ++this.directoryVersion;
    this.assistants = undefined;
    const { entries, key, more } = await this.directory(ctx);
    if (version !== this.directoryVersion) return refreshAssistants;
    this.assistants = entries.length ? { at: Date.now(), key } : undefined;
    if (!entries.length) return "没有可用的助手。";
    const lines = entries.map((bot, i) => (i + 1) + ". " + bot.label + (bot.online ? "" : "（离线）"));
    if (more) lines.push("这里只列出前 20 位。可以在 Polaris 查看全部助手。");
    if (entries.some(bot => bot.ambiguous)) lines.push(sameAssistant);
    const example = entries.findIndex(bot => bot.online && !bot.ambiguous) + 1;
    if (example) lines.push("发「找" + example + "号助手 讨论周报」。助手编号 10 分钟内有效。");
    return lines.join("\n");
  }

  private async show(
    ctx: ActionContext,
    filter: string,
    category?: string,
    page = 0,
    paging = false,
  ): Promise<string> {
    if (!this.acceptNumberTime(ctx.sentAt)) return "已忽略较早的清单请求。";
    const shown = paging && this.list;
    const version = ++this.listVersion;
    this.list = undefined;
    // The next local midnight can be 23 or 25 hours away.
    const today = dayBounds(new Date(ctx.sentAt));
    const tomorrow = filter === "tomorrow";
    const result = await this.board.read(ctx.owner, {
      ...(tomorrow ? dayBounds(new Date(today.end)) : today),
      filter: tomorrow ? "today" : filter,
      category,
      page,
      mobile: true,
      previousPage: shown ? { page: shown.page, ids: shown.items.map(({ id }) => id) } : undefined,
    });
    if (version !== this.listVersion) return "已忽略较早的清单请求。";
    const items = result.items;
    if (paging && (result.refresh || !items.length)) {
      this.clearNumbers();
      return "清单有变化，已刷新第一页。\n" + (await this.show(ctx, filter, category));
    }
    this.list = {
      key: listKey(ctx),
      at: Date.now(),
      filter,
      category,
      page,
      more: !!result.more,
      items: items.map(({ id, text, category, deadline, state, revision, task_state }) => ({
        id,
        text,
        category,
        deadline,
        state,
        revision,
        task_state,
      })),
    };
    const headings: Record<string, string> = {
      today: "今天到期",
      tomorrow: "明天到期",
      overdue: "已逾期",
      review: "待确认",
      active: "进行中",
      closed: "已结束",
    };
    const heading = headings[filter] ?? "待办";
    if (!items.length) {
      if (filter === "review") return "没有待确认的任务。";
      return filter === "overdue" ? "没有逾期任务。" : "没有符合条件的任务。";
    }
    const lines = items.map(
      (item, i) => i + 1 + ". " + concise(item.text.replace(/\s+/g, " "), 64) + "\n   " + labels(item, ctx.sentAt),
    );
    const suffix = page ? "（第 " + (page + 1) + " 页）" : result.more ? "（前 8 条）" : "";
    const checked = items.findIndex(item => item.checked === 1);
    const hints = [
      result.more && "下一页",
      page > 0 && "上一页",
      "进度 1",
      filter === "todo" && "完成 1",
      filter === "closed" && checked >= 0 && "重开 " + (checked + 1),
      filter === "overdue" && "改期 1 明天",
    ].filter(Boolean);
    const help = filter === "review" ? "\n" + reviewHelp : "";
    return heading + suffix + "\n" + lines.join("\n") + "\n可发「" + hints.join("」「") + "」。" + help;
  }

  private fresh(ctx: ActionContext) {
    const list = this.list;
    return list && list.key === listKey(ctx) && this.acceptNumberTime(ctx.sentAt) && Date.now() - list.at <= listLifetime
      ? list : undefined;
  }

  private async change(ctx: ActionContext, action: string, index: number, arg: string) {
    const list = this.fresh(ctx);
    const entry = list?.items[index - 1];
    if (!entry) return action === "重开" ? "编号已失效。先发「已完成」查看最新编号。" : "编号已失效。先发「待办」查看最新编号。";
    const current = (
      await this.board.read(ctx.owner, { focus: entry.id, ...dayBounds(), mobile: true })
    ).items.find((item) => item.id === entry.id);
    if (list !== this.fresh(ctx)) return "清单已变化，请重新查看编号。";
    if (!current) return "该任务已移除，请重新查看待办。";
    const title = concise(current.text, 80);
    if (action === "进度" || action === "查看") return title + "\n" + labels(current, ctx.sentAt);
    if (
      current.revision !== entry.revision ||
      current.state !== entry.state ||
      current.task_state !== entry.task_state ||
      current.text !== entry.text
    ) {
      this.clearNumbers();
      return action === "重开" ? "该任务已有变化。请发「已完成」核对后再操作。" : "该任务已有变化。请重新查看待办，再操作。";
    }
    const meta = { id: entry.id, revision: String(entry.revision ?? 0) };
    // Only advance by our one checked write, never copy a later desktop
    // revision. A racing edit must still invalidate this phone's snapshot.
    const saved = (patch: Partial<ListEntry>) => {
      Object.assign(entry, patch, { revision: Number(meta.revision) + 1 });
    };
    if (action === "完成") {
      if (arg || current.state !== "queued" || current.task_state)
        return "只能勾选个人待办。Agent 的交付请在 Polaris 核对。";
      await this.board.act(ctx.owner, { op: "check", done: "yes", ...meta }, ctx.validate);
      saved({ state: "done" });
      ctx.unwatch?.(entry.id);
      return "已完成「" + title + "」。误勾可发「重开 " + index + "」。";
    }
    if (action === "重开") {
      if (arg || current.state !== "done" || current.checked !== 1 || current.task_state)
        return "只能重开已勾选的个人待办。";
      await this.board.act(ctx.owner, { op: "check", done: "no", ...meta }, ctx.validate);
      saved({ state: "queued" });
      return "已恢复到待办「" + title + "」。";
    }
    if (action === "改期") {
      const deadline = arg === "清除" ? "" : messageDeadline(arg, ctx.sentAt, "reschedule");
      if (!deadline && arg !== "清除") return "请只说一个明确的日期，例如「改期 1 明天 15:00」。";
      await this.board.act(ctx.owner, { op: "update", ...meta, deadline }, ctx.validate);
      saved({ deadline });
      return (
        "「" +
        title +
        "」" +
        (deadline ? "已改到" + displayDeadline(deadline, Date.now()) : "已清除截止时间") +
        "。"
      );
    }
    const category = categoryName(arg).trim();
    if (!arg || category.length > 32 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(category))
      return "请提供不超过 32 个字符的分类。";
    await this.board.act(
      ctx.owner,
      { op: "update", ...meta, deadline: entry.deadline ?? "", category },
      ctx.validate,
    );
    saved({ category });
    return "「" + title + "」已移至" + (category === "未分类" ? "「未分类」" : category || "未分类") + "。";
  }

  async run(ctx: ActionContext, raw: string): Promise<string> {
    const text = raw.trim();
    if (!text || text.length > 4000) return "请发送 1 到 4000 个字符的消息。";
    const spokenCommand = text
      .replace(/[。！？!?]+$/u, "")
      .trim()
      .replace(
        /^(?:请(?:你)?|麻烦(?:你)?)?(?:帮我)?[，,\s]*(?=把|完成|重开|撤销完成|改期|分类|查|看看|看一下|列出|今天|明天|明日|逾期|进度|待办|待确认)/u,
        "",
      )
      .replace(/^我(?=今天|明天|明日)/u, "")
      .replace(/^撤销完成/u, "重开")
      .replace(/^看一下(?=待办|任务|今天|明天|明日|逾期|待确认|我的)/u, "查看")
      // Normalize the task number only. A full-width digit in a category
      // is user data, while a malformed number must never reach an Agent.
      .replace(
        /^(?:进度|查看|完成|重开|改期|分类|把)[，,：:\s]*第?\s*[0-9０-９一二三四五六七八九十]+/u,
        (prefix) => prefix.normalize("NFKC"),
      )
      .replace(/^把第?([1-8一二三四五六七八])(?:个|条|项)标记为完成$/u, "完成 $1")
      .replace(/^把第?([1-8一二三四五六七八])(?:个|条|项)改到(.+)$/u, "改期 $1 $2")
      .replace(/^把第?([1-8一二三四五六七八])(?:个|条|项)(?:移到|分到|分类为)(.+)$/u, "分类 $1 $2")
      .replace(/^(完成|重开|改期|分类|查看|进度)[，,：:\s]+/u, "$1 ");
    if (multipleNumbers.test(spokenCommand.normalize("NFKC"))) return "请按当前清单中的编号逐条操作。";
    const command = spokenCommand.replace(
      /^(改期|分类)\s*(第?\s*[1-8一二三四五六七八](?:个|条|项))[，,\s]*(?:到|为)/u,
      "$1 $2 ",
    );
    const tasksOnly = ctx.authorized?.length === 0;
    const help = tasksOnly ? taskHelp : taskHelp + "\n" + chatHelp;
    if (/^(通话|语音通话|开始通话|打电话|连续语音|\/call)$/iu.test(command)) {
      const link = ctx.talkUrl ? new URL("/#polaris-talk", ctx.talkUrl).href + "\n" : "";
      return (
        link + "请在已配对手机上打开 Polaris 的任务页，点「语音对话」再开始说话。也可以直接在这里发语音消息。"
      );
    }
    if (/^(帮助|怎么用|\/help)$/iu.test(command)) return ctx.source === "web" ? help
      : help + "\n在 Polaris 的定时任务中开启手机简报后，发「简报」查看当天结果，发「关闭简报」停用。";
    if (/^(新对话|重新开始|\/new)$/iu.test(command)) {
      if (!this.acceptNumberTime(ctx.sentAt)) return "已忽略较早的新对话请求。";
      this.clearNumbers();
      this.reset = ctx.id;
      return "已开启新对话。";
    }
    if (/^(?:上|下)一?页$/u.test(command)) {
      const list = this.fresh(ctx);
      if (!list) return "先发「待办」查看清单。";
      const next = command.startsWith("下");
      if (next && !list.more) return "已经到最后一页。";
      if (!next && !list.page) return "已经是第一页。";
      return this.show(ctx, list.filter, list.category, list.page + (next ? 1 : -1), true);
    }
    const exact =
      /^(?:(?:查(?:看|一下)?|列出|看看)?(?:我的)?(?:待办(?:列表|清单|事项)?|任务(?:列表|清单)?|有哪些待办|还有什么任务|有哪些任务)|\/list)$/iu;
    if (exact.test(command)) return this.show(ctx, "todo");
    const day = /^(?:查(?:看|一下)?|看看|列出)?(?:我的?)?(今天|明天|明日)(?:到期)?的?(?:我?(?:(?:有什么|有哪些)?(?:待办|任务)(?:有哪些)?|有什么要做的|(?:要|需要|该)做什么))?$/u.exec(command);
    if (day) return this.show(ctx, day[1] === "今天" ? "today" : "tomorrow");
    if (
      /^(?:查(?:看|一下)?|列出|看看)?(?:我的|我?有哪些)?(?:已)?逾期(?:的)?(?:待办|任务)?(?:有哪些)?$/u.test(
        command,
      ) ||
      /^(?:我?有)?哪些(?:待办|任务)(?:已经|已)?逾期了?$/u.test(command)
    )
      return this.show(ctx, "overdue");
    if (/^(进行中|任务进度|进度|执行中)$/u.test(command)) return this.show(ctx, "active");
    if (/^(已完成|已结束|已完成的任务)$/u.test(command)) return this.show(ctx, "closed");
    if (
      /^(?:查(?:看|一下)?|列出|看看)?(?:我的|我?有哪些)?待确认(?:的)?(?:待办|任务)?(?:有哪些)?$/u.test(command) ||
      /^(?:我?有)?哪些(?:待办|任务)(?:需要|等)我确认$/u.test(command)
    ) return this.show(ctx, "review");
    // A list number is only a temporary reference. Never let a numbered
    // decision fall through to task capture or an assistant conversation.
    const reviewing = this.list?.filter === "review" && Date.now() - this.list.at <= listLifetime;
    if (isDecision(command, reviewing)) return reviewHelp;
    const byCategory = /^(查看分类|查分类|分类待办|待办|待确认)\s+(.+)$/u.exec(command);
    if (byCategory) {
      const category = categoryName(byCategory[2]).trim();
      if (category.length > 32) return "请提供不超过 32 个字符的分类。";
      return this.show(ctx, byCategory[1] === "待确认" ? "review" : "todo", category);
    }
    const change =
      /^(进度|查看|完成|重开|改期|分类)\s*第?\s*([1-8一二三四五六七八])(?![0-9一二三四五六七八九十])(?:个|条|项)?\s*[，,]?\s*(.*)$/u.exec(
        command,
      );
    if (change) {
      // A question such as “完成 1？” must not become a write just because
      // the recognizer put a question mark at the end.
      const action = /[?？]/u.test(text) || /[吗么嘛]$/u.test(command) ? "查看" : change[1];
      const arg = action === "改期" ? change[3].replace(/^到/u, "") : change[3];
      return this.change(ctx, action, number(change[2]), arg.trim());
    }
    // Unknown task numbers must never fall through to an autonomous bot.
    if (/^(?:进度|查看|完成|重开|改期|分类|把)\s*第?\s*[0-9一二三四五六七八九十]/u.test(command))
      return "请按当前清单中的编号操作。";
    if (asksForAssistants(command))
      return tasksOnly ? "当前只管理任务。\n" + taskHelp : this.showAssistants(ctx);
    const numbered = numberedAssistant(text);
    if (numbered) {
      if (tasksOnly) return "当前只管理任务。\n" + taskHelp;
      if (numbered.multiple) return "每次请指定一位助手。";
      if (!numbered.number) return refreshAssistants;
      if (!numbered.body) return "请在助手编号后写上对话内容。";
      const saved = this.assistants;
      if (!saved || !this.acceptNumberTime(ctx.sentAt) || Date.now() - saved.at > listLifetime)
        return refreshAssistants;
      const { entries, key } = await this.directory(ctx);
      const bot = entries[numbered.number - 1];
      if (saved !== this.assistants) return refreshAssistants;
      if (saved.key !== key || Date.now() - saved.at > listLifetime) {
        this.assistants = undefined;
        return refreshAssistants;
      }
      if (!bot) return refreshAssistants;
      if (bot.ambiguous) return sameAssistant;
      if (!bot.online) return "指定的助手已离线，请发「有哪些助手」重新选择。";
      return this.chat.ask({ ...ctx, target: bot.id, session: digest(ctx.session, this.reset) }, numbered.body);
    }
    const spoken =
      /^(?:请(?:你)?)?(?:帮我)?(?:记一下|记(?:一)?(?:条|个)(?:待办|任务)?|加(?:一)?个待办|添加待办|新增待办|新建任务|创建任务|添加任务|记任务|记待办|提醒我)[，,：:\s]*(.+)$/su.exec(
        text,
      );
    const input = spoken ? "任务：" + spoken[1] : text;
    const item = taskFromMessage(ctx.id, input, ctx.infer, ctx.sentAt)[0];
    if (item) {
      const group = /^(?:【([^】\n]+)】|\[([^\]\n]+)\])\s*(.+)$/su.exec(item.text);
      const category = (group?.[1] ?? group?.[2] ?? "").trim();
      if (category.length > 32 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(category))
        return "分类名称过长或包含无效字符。";
      if (group) item.text = group[3].trim();
      const reminder = /^(?:请(?:你)?)?(?:帮我)?提醒我/u.test(text);
      const deadline = messageDeadline(
        (reminder ? "截止" : "") + item.text,
        ctx.sentAt,
        item.inferred ? "message" : "draft",
      );
      if (deadline) item.deadline = deadline;
      else delete item.deadline;
      let id: string | undefined;
      if (ctx.source === "web") {
        const saved = await this.board.act(
          ctx.owner,
          { op: "create", requestId: ctx.id, text: item.text, deadline, category },
          ctx.validate,
        );
        if (typeof saved === "string") id = saved;
      } else id = await this.board.mobileTask(ctx.source, ctx.scope, item, category, ctx.validate);
      if (!id) return "未能保存任务，请查看待办后重试。";
      ctx.watch?.(id, item.text);
      return (
        "已记入待办「" +
        concise(item.text, 100) +
        "」" +
        (category ? " · " + category : "") +
        (deadline ? " · " + displayDeadline(deadline, Date.now()) : "") +
        (reminder ? "。到期不会自动推送。" : "。")
      );
    }
    if (tasksOnly) return "当前只管理任务。\n" + help;
    const named = /^(?:@|找|\/agent\s)/u.test(text) ? namedAssistant(text, await this.chat.agents(ctx)) : undefined;
    if (named === null) return "没有找到唯一的已授权助手。发「有哪些助手」核对名称或编号。";
    const hub = /^(?:中枢|\/hub)[\s，,：:]+(.+)$/su.exec(text);
    const target = hub ? undefined : named?.target ?? ctx.target;
    return this.chat.ask(
      { ...ctx, target, session: digest(ctx.session, this.reset) },
      named?.body ?? hub?.[1] ?? text,
    );
  }
}
