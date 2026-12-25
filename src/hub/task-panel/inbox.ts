import { messageDeadline } from "../../task-deadline.js";
export type Incoming = { id: string; text: string; inferred?: true; deadline?: string; notes?: string };
type Packet = Record<string, any>;
export function parsePacket(body: string): Packet {
  return JSON.parse(body, ((key: string, value: unknown, ctx?: { source?: string }) =>
    key === "message_id" && typeof value === "number"
      ? (ctx?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined))
      : value) as any);
}
// Deliberately narrow, local-only rules. Keep the complete request for the
// owner's review. Never send unselected conversation text to a model.
const greeting = /^(?:你好|您好|早上好|辛苦了)[，,！!\s]*/u;
const request =
  /^(?:请(?:你|您)?(?:帮我|帮忙|协助)?|麻烦(?:你|您)?(?:帮我|帮忙)?|帮我|帮忙|辛苦(?:你|您)?|(?:能不能|能否|可以|可不可以)(?:请你)?(?:帮我|帮忙)|记得|需要你)(?:在|于)?/u;
const calendarRequest =
  /^(?:在|于)?(?:[今明][天日早晚]|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|20\d{2}\s*[-年/]\s*\d{1,2}\s*[-月/]|(?:\d{1,2})\s*月)[^。！？\n]{0,28}?前(?!往|台|端|面|天|后|进|的)/u;
const action =
  /整理|汇总|核对|核查|检查|排查|跟进|处理|准备|交付|撰写|起草|写一|写个|修复|修改|更新|完成|提交|安排|确认|制作|生成|设计|开发|实现|测试|验证|复核|审查|审核|评审|上线|部署|发布|发送|发给|发我|发一下|发一份|传给|转发|收集|统计|分析|调研|导出|翻译|对接|同步|反馈|补充|联系|预约|记录|提醒|清理|删除|打印|上传|下载|看一下|看下|查一下|查下/u;
// A reply to a previous task and a cancellation are not new work. A later
// sentence withdrawing the same message also takes precedence over inference.
const withdrawal =
  /(?:^|[.。！？!?；;，,\n])\s*(?:算了|不必了|先不用了|不用了|取消(?:这|了)|这条作废|撤回这条|(?:刚刚|刚才)?发错了|never mind\b|disregard (?:this|that)\b)/iu;
const negative =
  /暂时不|暂不|先不|不必|请(?:你|您)?别|麻烦(?:你|您)?别|别再|无需|先别|请勿|不要|不用|暂缓|取消/u;
const followUp =
  /^请问|了吗|了没|了嘛|没有[？?]?$|收到了|收到啦|收到没|发过了|处理过了|完成了|已完成|已经|做完了|怎么样了|进展如何|什么时候(?:可以|能)|什么时候.*完成/u;
const englishRequest =
  /^(?:(?:can|could|would) you (?:please )?|please )(?:prepare|review|check|send|fix|update|write|draft|test|schedule|summarize|summarise|follow up|create|investigate|export|verify|organize|translate|finish)\s+\S/i;

export function taskFromMessage(id: unknown, raw: unknown, infer = true, sentAt = Date.now()): Incoming[] {
  if (typeof id !== "string" || !id || id.length > 256 || typeof raw !== "string") return [];
  const message = raw.trim();
  if (!message || message.length > 4100) return [];
  const marked = /^(?:(?:任务|待办|todo)\s*[:：]|\/task\s+)([\s\S]+)$/iu.exec(message)?.[1]?.trim();
  const deadline = messageDeadline(marked || message, sentAt);
  const due = deadline ? { deadline } : {};
  if (marked) return marked.length <= 4000 ? [{ id, text: marked, ...due }] : [];
  if (!infer || message.length < 5 || message.length > 4000 || withdrawal.test(message)) return [];
  const first = message
    .replace(greeting, "")
    .split(/[\n。！!]/, 1)[0]!
    .slice(0, 160)
    .normalize("NFKC");
  if (negative.test(first) || followUp.test(first)) return [];
  const lead = request.exec(first) ?? (deadline ? calendarRequest.exec(first) : null);
  const rest = lead && first.slice(lead[0].length).trim();
  const match =
    rest && rest.length >= 3 && action.test(rest) && !/^(?:怎么|如何|是否|为什么|什么时候|能否)/u.test(rest);
  return match || englishRequest.test(first) ? [{ id, text: message, inferred: true, ...due }] : [];
}

export function feishuPage(
  items: Packet[],
  chat: string,
  users: string[],
  infer = true,
  sinceMs = 0,
): Incoming[] {
  return items.flatMap((m) => {
    const created = Number(m?.create_time);
    if (
      (sinceMs > 0 && (!Number.isSafeInteger(created) || created < sinceMs)) ||
      m?.deleted ||
      m?.msg_type !== "text" ||
      m.chat_id !== chat ||
      m.sender?.sender_type !== "user" ||
      (m.sender.id_type !== undefined && m.sender.id_type !== "open_id") ||
      !users.includes(m.sender.id)
    )
      return [];
    try {
      return taskFromMessage(
        m.message_id,
        JSON.parse(m.body.content)
          .text.trim()
          .replace(/^(?:@_user_\d+\s*)+/u, ""),
        infer,
        Number.isSafeInteger(created) ? created : Date.now(),
      );
    } catch {
      return [];
    }
  });
}
// Older inbound-only packets omitted the recipient. If a recipient is
// present it must match, and a live reply always requires an exact match.
export function directWeixin(m: Record<string, unknown>, user: string, bot?: string) {
  return (
    m?.message_type === 1 &&
    m.from_user_id === user &&
    (bot === undefined || m.to_user_id === undefined || m.to_user_id === bot) &&
    (m.message_state === undefined || m.message_state === 2) &&
    (m.delete_time_ms === undefined || m.delete_time_ms === 0) &&
    !m.is_group &&
    (m.chat_type === undefined || m.chat_type === "p2p" || m.chat_type === "private") &&
    [m.group_id, m.room_id, m.chatroom_id, m.chat_room_id].every((v) => v === undefined || v === "")
  );
}
export function weixinPage(items: Packet[], user: string, infer = true, bot?: string): Incoming[] {
  return items.flatMap((m) => {
    if (
      !directWeixin(m, user, bot) ||
      !Array.isArray(m.item_list) ||
      m.item_list.some((i: Packet) => i?.is_completed !== undefined && i.is_completed !== true)
    )
      return [];
    const parts = m.item_list.filter((i: Packet) => i?.type === 1 && typeof i.text_item?.text === "string");
    return taskFromMessage(
      m.message_id,
      parts.map((i: Packet) => i.text_item.text).join("\n"),
      infer,
      Number(m.create_time_ms ?? Date.now()),
    );
  });
}
