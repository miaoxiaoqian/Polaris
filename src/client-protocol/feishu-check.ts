import { z } from "zod";

// Public diagnostics are a closed set. No provider text, URLs, identifiers,
// request handles or raw channel configuration cross the device boundary.
export const feishuCheckSchema = z.union([
  z.object({ stage: z.enum(["ready", "binding", "pending"]) }).strict(),
  z.object({
    stage: z.enum(["auth", "inbox", "chat"]),
    issue: z.enum(["expired", "permissions", "chat_scope", "not_private", "rate_limit", "request_failed"]),
  }).strict().refine(({ stage, issue }) =>
    stage === "chat" || (issue !== "chat_scope" && issue !== "not_private")),
]);
export type FeishuCheck = z.infer<typeof feishuCheckSchema>;

export function feishuCheckText(check: FeishuCheck) {
  if (check.stage === "ready") return "鉴权、收件和单聊核验均通过。";
  if (check.stage === "binding") return "鉴权和收件读取通过。回信只支持一个授权用户。";
  if (check.stage === "pending") return "收件起始时间尚未到达，请稍后再试或核对主机时间。";
  if (!("issue" in check)) return "检查未完成，请稍后重试。";
  const stage = check.stage === "auth" ? "应用鉴权" : check.stage === "inbox" ? "收件读取" : "单聊核验";
  if (check.issue === "rate_limit") return stage + "遇到限流，请稍后再试。";
  if (check.issue === "expired") return stage + "失败，请检查应用凭据是否有效。";
  if (check.stage === "auth") return "应用鉴权失败，请检查应用凭据和网络。";
  if (check.stage === "inbox")
    return check.issue === "permissions"
      ? "鉴权通过。收件读取失败，请检查历史消息权限和会话访问范围。"
      : "鉴权通过。收件读取失败，请检查会话配置和网络。";
  if (check.issue === "chat_scope") return "收件读取通过。单聊核验缺少权限，请检查 im:chat:read。";
  if (check.issue === "not_private") return "收件读取通过。未确认是所选单聊，请核对会话。";
  return "收件读取通过。单聊核验失败，请检查会话访问权限和网络。";
}
