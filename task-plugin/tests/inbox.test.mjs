import { test } from "node:test";
import assert from "node:assert/strict";
import { feishuPage, weixinPage, parsePacket } from "../../src/hub/task-panel/inbox.ts";
test("Feishu: exact chat + sender + explicit marker, no ordinary chat, bot or deletion", () => {
  const msg = {
    message_id: "om_a",
    chat_id: "oc_a",
    msg_type: "text",
    sender: { id: "ou_x", sender_type: "user" },
    body: { content: JSON.stringify({ text: "@_user_1 任务：核对版本" }) },
  };
  const messages = [
    msg,
    { ...msg, chat_id: "oc_b" },
    { ...msg, deleted: true },
    { ...msg, sender: { id: "ou_y", sender_type: "user" } },
    { ...msg, sender: { id: "ou_x", sender_type: "app" } },
    { ...msg, body: { content: '{"text":"普通消息"}' } },
  ];
  assert.deepEqual(feishuPage(messages, "oc_a", ["ou_x"]), [{ id: "om_a", text: "核对版本" }]);
});
test("iLink: exact uint64 ids, scanner DMs only, never group or self messages", () => {
  const msg = parsePacket(
    '{"message_id":17776665554443332221,"message_type":1,"from_user_id":"id1","item_list":[{"type":1,"text_item":{"text":"/task 检查构建"}}]}',
  );
  assert.deepEqual(
    weixinPage(
      [msg, { ...msg, group_id: "g" }, { ...msg, message_type: 2 }, { ...msg, from_user_id: "id2" }],
      "id1",
    ),
    [{ id: "17776665554443332221", text: "检查构建" }],
  );
});
