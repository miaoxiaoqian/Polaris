export type Incoming = { id: string; text: string };
type Packet = Record<string, any>;
export function parsePacket(body: string): Packet {
  return JSON.parse(body, ((key: string, value: unknown, ctx?: { source?: string }) =>
    key === "message_id" && typeof value === "number"
      ? (ctx?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined))
      : value) as any);
}
function task(id: unknown, raw: unknown): Incoming[] {
  if (typeof id !== "string" || !id || id.length > 256 || typeof raw !== "string") return [];
  const text = raw
    .trim()
    .match(/^(?:任务\s*[:：]|\/task\s+)([\s\S]+)$/u)?.[1]
    ?.trim();
  return text && text.length <= 4000 ? [{ id, text }] : [];
}
export function feishuPage(items: Packet[], chat: string, users: string[]): Incoming[] {
  return items.flatMap((m) => {
    if (
      m?.deleted ||
      m?.msg_type !== "text" ||
      m.chat_id !== chat ||
      m.sender?.sender_type !== "user" ||
      !users.includes(m.sender.id)
    )
      return [];
    try {
      return task(
        m.message_id,
        JSON.parse(m.body.content)
          .text.trim()
          .replace(/^(?:@_user_\d+\s*)+/u, ""),
      );
    } catch {
      return [];
    }
  });
}
export function weixinPage(items: Packet[], user: string): Incoming[] {
  return items.flatMap((m) => {
    if (
      m?.message_type !== 1 ||
      m.delete_time_ms ||
      m.group_id ||
      m.room_id ||
      m.from_user_id !== user ||
      !Array.isArray(m.item_list)
    )
      return [];
    const parts = m.item_list.filter((i: Packet) => i?.type === 1 && typeof i.text_item?.text === "string");
    return task(m.message_id, parts.map((i: Packet) => i.text_item.text).join("\n"));
  });
}
