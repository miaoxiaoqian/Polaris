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

import { taskFromMessage } from "../../src/hub/task-panel/inbox.ts";
import {
  validDeadline,
  deadlineParts,
  localDay,
  dueAt,
  toDeadline,
  messageDeadline,
} from "../../src/task-deadline.ts";

test("local rules keep explicit tasks and ignore chatter, replies and withdrawals", () => {
  for (const text of [
    "请帮我整理周报",
    "麻烦明天前发我文档",
    "明天下午三点前完成版本核对",
    "Could you please review the draft?",
    "请你检查一下表格",
  ]) {
    assert.equal(taskFromMessage("x", text, true)[0]?.inferred, true, text);
    assert.deepEqual(taskFromMessage("x", text, false), []);
  }
  for (const text of [
    "好的",
    "谢谢你帮我整理周报",
    "请问怎么修改登录名",
    "不要帮我整理周报",
    "麻烦先别发送文件",
    "帮我看看完成了吗",
    "请问你是否已经发给大家",
    "请帮我取消预约",
    "周报已经完成了",
    "Please do not send it",
    "帮我想想",
    "明天一起吃饭",
  ]) {
    assert.deepEqual(taskFromMessage("x", text), [], text);
  }
  for (const prefix of ["任务：", "待办:", "TODO:", "/task "])
    assert.deepEqual(taskFromMessage("m", prefix + "开会", false), [{ id: "m", text: "开会" }]);
});

test("deadlines honor send time and distinguish calendar days from instants", () => {
  const base = new Date(2028, 1, 28, 23, 59).getTime();
  const result = taskFromMessage("m", "请明天下午三点半前整理周报", true, base)[0];
  assert.deepEqual(deadlineParts(result.deadline), { day: "2028-02-29", time: "15:30" });
  assert.equal(messageDeadline("明天前准备", base), "2028-02-29");
  assert.equal(messageDeadline("后天前完成", base), "2028-03-01");
  assert.equal(messageDeadline("截至 2028年3月10日", base), "2028-03-10");
  assert.equal(messageDeadline("请准备明天的材料", base), "");
  assert.equal(messageDeadline("2028-02-31前完成", base), "");
  assert.equal(messageDeadline("明天25点前完成", base), "");
  assert.equal(dueAt("2028-02-28"), new Date(2028, 1, 28, 23, 59, 59, 999).getTime());
  assert.equal(localDay(new Date(dueAt("2028-02-28") + 1)), "2028-02-29");
  assert.equal(validDeadline("2027-02-29"), false);
  assert.equal(validDeadline("2028-02-29"), true);
  assert.equal(validDeadline(toDeadline("2028-02-29", "17:00")), true);
});

test("automatic capture still requires an authorized sender and an allowed conversation", () => {
  const dm = {
    message_type: 1,
    message_id: "m",
    from_user_id: "qa",
    item_list: [{ type: 1, text_item: { text: "请帮我检查清单" } }],
  };
  assert.equal(weixinPage([dm, { ...dm, room_id: "f" }, { ...dm, from_user_id: "q" }], "qa", true).length, 1);
  assert.equal(weixinPage([dm], "qa", false).length, 0);
  const fs = {
    message_id: "b",
    msg_type: "text",
    chat_id: "c",
    sender: { id: "s", sender_type: "user" },
    body: { content: JSON.stringify({ text: "@_user_1 请整理会议纪要" }) },
  };
  assert.equal(feishuPage([fs, { ...fs, chat_id: "x" }], "c", ["s"], true).length, 1);
  assert.equal(feishuPage([fs], "c", ["x"], true).length, 0);
  assert.equal(feishuPage([fs], "c", ["s"], false).length, 0);
});

test("weekday deadlines use the sender timestamp and skip unrelated or ambiguous references", () => {
  const monday = new Date(2028, 1, 28, 21, 0).getTime();
  const friday = new Date(2028, 2, 3, 9, 0).getTime();
  assert.equal(new Date(monday).getDay(), 1);
  for (const [text, result] of [
    ["请帮我在周五前整理纪要", "2028-03-03"],
    ["今天开会，最晚在下周一之前交付", "2028-03-06"],
    ["请准备明天的演讲，截止时间为星期日", "2028-03-05"],
    ["请核对清单".repeat(50) + "。截止日期：本周五", "2028-03-03"],
    ["due 2028-03-09", "2028-03-09"],
    ["整理这周五的会议材料", ""],
    ["明天前往北京", ""],
    ["请帮我检查周五前端功能", ""],
    ["请帮我整理上周五前的清单", ""],
    ["大后天前完成", ""],
    ["每周五前写简报", ""],
    ["下下周一前完成", ""],
    ["截止时间为2028-02-31", ""],
    ["截止明天 16:90", ""],
    ["明天上午13点前提交", ""],
    ["请在周五下午前整理纪要", ""],
  ])
    assert.equal(messageDeadline(text, monday), result, text);
  assert.equal(messageDeadline("本周一前确认", friday), "2028-02-28");
  assert.equal(messageDeadline("周一前确认", friday), "2028-03-06");
  assert.equal(messageDeadline("周五前完成", friday), "2028-03-03");
  assert.equal(messageDeadline("明天前完成", Number.MAX_VALUE), "");
  assert.deepEqual(deadlineParts(messageDeadline("下周一下午三点前核对", monday)), {
    day: "2028-03-06",
    time: "15:00",
  });
  assert.deepEqual(deadlineParts(messageDeadline("最晚周五 09:30 提交材料", monday)), {
    day: "2028-03-03",
    time: "09:30",
  });
  assert.deepEqual(deadlineParts(messageDeadline("周六凌晨一点半前修复问题", monday)), {
    day: "2028-03-04",
    time: "01:30",
  });
  assert.equal(taskFromMessage("m", "下周一前汇总本周反馈", true, friday)[0].deadline, "2028-03-06");
  assert.equal(taskFromMessage("m", "下周一前端需要更新", true, friday).length, 0);
});

test("month/day dates and early/late shorthand respect the sender's date and explicit cues", () => {
  const sent = new Date(2027, 11, 31, 16, 0).getTime();
  for (const [text, day, time] of [
    ["请在明早九点前交付", "2028-01-01", "09:00"],
    ["最晚明晚８：３０完成", "2028-01-01", "20:30"],
    ["今晚 20:00 前核对清单", "2027-12-31", "20:00"],
    ["今晚八点半前完成整理", "2027-12-31", "20:30"],
    ["1 月 2 日前整理资料", "2028-01-02", ""],
    ["12月31号下午五点前发送", "2027-12-31", "17:00"],
    ["截止时间：2028 年 3 月 1 日", "2028-03-01", ""],
    ["最晚２月２９号前发我文档", "2028-02-29", ""],
    ["请整理12月10日的访谈，1月5日之前交付", "2028-01-05", ""],
  ]) {
    assert.deepEqual(deadlineParts(messageDeadline(text, sent)), { day, time }, text);
  }
  for (const text of [
    "请准备明早的讲稿",
    "请在今晚之前核对",
    "今晚一点前整理",
    "明早 14:30 前核对",
    "请整理去年12月31日前的资料",
    "明年 2 月 1 日前提交",
    "每年1月1日前上传",
    "最晚13月30号",
    "2月30日前完成",
    "1月4日的报告",
    "2027年2月29日前修复",
    "12月30号前端发布",
  ])
    assert.equal(messageDeadline(text, sent), "", text);
  assert.equal(
    taskFromMessage("m", "明早九点前检查清单", true, sent)[0]?.deadline,
    new Date(2028, 0, 1, 9, 0).toISOString(),
  );
});
