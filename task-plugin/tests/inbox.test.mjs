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
    { ...msg, sender: { id: "ou_x", sender_type: "user", id_type: "union_id" } },
    { ...msg, body: { content: '{"text":"普通消息"}' } },
  ];
  assert.deepEqual(feishuPage(messages, "oc_a", ["ou_x"]), [{ id: "om_a", text: "核对版本" }]);
});
test("iLink: exact uint64 ids, scanner DMs only, never group or self messages", () => {
  const msg = parsePacket(
    '{"message_id":17776665554443332221,"message_type":1,"from_user_id":"id1","item_list":[{"type":1,"text_item":{"text":"/task 检查构建"}}]}',
  );
  for (const flags of [
    { is_group: true },
    { chatroom_id: "g" },
    { chat_room_id: "g" },
    { chat_type: "group" },
    { message_state: 1 },
    { to_user_id: "another" },
    { item_list: [{ ...msg.item_list[0], is_completed: false }] },
  ])
    assert.deepEqual(weixinPage([{ ...msg, ...flags }], "id1", true, "bot"), []);
  assert.equal(weixinPage([{ ...msg, to_user_id: "bot" }], "id1", true, "bot").length, 1);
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
  dayBounds,
  validDeadline,
  deadlineParts,
  localDay,
  dueAt,
  toDeadline,
  messageDeadline,
} from "../../src/task-deadline.ts";

test("today ends at the next local date even when midnight or the last hour changes", () => {
  const original = process.env.TZ;
  try {
    process.env.TZ = "America/Santiago";
    // September 8 started at 01:00. September 9 still starts at 00:00.
    const spring = dayBounds(new Date("2024-09-08T16:00:00Z"));
    assert.equal(spring.start, "2024-09-08T04:00:00.000Z");
    assert.equal(spring.end, "2024-09-09T03:00:00.000Z");
    // April 6 had two 23:30s. An all-day item must outlast both.
    assert.equal(dueAt("2024-04-06") + 1, Date.parse("2024-04-07T04:00:00Z"));
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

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

test("manual deadlines reject skipped local times without shifting the hour", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "America/Los_Angeles";
  assert.equal(toDeadline("2027-03-14", "02:30"), "");
  assert.equal(toDeadline("2027-03-14", "03:30"), "2027-03-14T10:30:00.000Z");
  assert.equal(toDeadline("2027-03-13", "02:30"), "2027-03-13T10:30:00.000Z");
  assert.equal(toDeadline("2027-03-14"), "2027-03-14");
  assert.equal(localDay(new Date("0001-01-01T12:00")), "0001-01-01");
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

test("inference distinguishes new requests from status follow-ups and withdrawals in the same message", () => {
  const sent = new Date(2028, 2, 2, 7).getTime();
  for (const text of [
    "请先不更新配置",
    "麻烦你别把文件发给客户",
    "请暂不提交代码",
    "请帮我整理的周报收到了",
    "请帮我发给同事了吗？",
    "麻烦确认下发给小王了吗？",
    "请告诉我什么时候能完成",
    "请把文档发给我。\n算了，先不用了。",
    "请帮我整理会议材料！这条作废。",
    "请确认清单。\n刚刚发错了，撤回这条。",
    "Could you send me the file? Never mind.",
    "请问可以帮我审核文档吗？",
    "您好！请问什么时候可以完成？",
    "Please review this. Never mind.",
    "请勿将数据发给他人",
    "周五前端有个开发例会",
    "上周三前交付的原型有问题",
  ]) {
    assert.deepEqual(taskFromMessage("m", text, true, sent), [], text);
    assert.equal(taskFromMessage("m", "待办：" + text, false, sent)[0]?.text, text);
  }
  for (const text of [
    "可以帮我复核报价吗？",
    "你好！请在明天前把文档发给我",
    "１月２日前核对清单",
    "能否帮我分析一下表格？",
    "麻烦你把数据发一下",
    "周三前交付原型",
    "1月2日前核对清单",
    "请分别检查两个文档",
    "麻烦帮我识别并整理图片中的表格",
    "请核对是否有遗漏",
    "请帮我整理纪要，谢谢。",
    "请检查配置。补充一下，测试账号已经准备好了。",
  ]) {
    assert.equal(taskFromMessage("m", text, true, sent)[0]?.text, text);
    assert.deepEqual(taskFromMessage("m", text, false, sent), []);
  }
});

test("deadline clues support ordinary work hours, reject inconsistent times and ignore data cutoffs", () => {
  const sent = new Date(2028, 2, 2, 7).getTime();
  for (const [text, time] of [
    ["明天中午11:30前发我报价单", "11:30"],
    ["明天中午12点半前发我报价单", "12:30"],
    ["明天中午一点前发我报价单", "13:00"],
    ["请在明天下午 3 点 15 分前提交", "15:15"],
    ["明天下午三点一刻前整理", "15:15"],
    ["明天下午三点四十五分前提交", "15:45"],
    ["明天上午九点零五分前发我", "09:05"],
    ["明天下午15:20前提交清单", "15:20"],
    ["请在明天下午 18:00 前提交", "18:00"],
    ["明天晚上 20:15 前确认", "20:15"],
    ["明天十七点三十分前确认", "17:30"],
    ["明天凌晨十二点前处理", "00:00"],
    ["今天开会，明天前处理。截止明天", ""],
    ["Please send me the report by 2028-03-03", ""],
  ])
    assert.deepEqual(deadlineParts(messageDeadline(text, sent)), { day: "2028-03-03", time }, text);
  for (const text of [
    "请整理1月2日之前的材料",
    "帮我核对明天以前的票据",
    "请汇总截至今天的合同",
    "整理周五之前已提交的问卷",
    "不用明天前完成",
    "最晚明天晚上2点",
    "最晚明天上午12点",
    "截止明天16点75分",
    "截止明天14:30:60",
    "截止明天中午七点",
    "请在明天中午前提交",
    "麻烦周三前整理报价，周五前发给我",
    "请在明天三点前检查，改到明天五点前交付",
    "Example: standby 2028-03-03",
  ])
    assert.equal(messageDeadline(text, sent), "", text);
  assert.equal(messageDeadline("把今天之前的资料整理好，明天前提交", sent), "2028-03-03");
  assert.equal(messageDeadline("不是明天前，改为后天前交付", sent), "2028-03-04");
});

test("manual quick entry recognizes a leading clock without changing message intake", () => {
  const base = new Date(2028, 1, 28, 20, 30).getTime();
  for (const [text, time] of [
    ["明天 15:00 提交周报", "15:00"],
    ["明天 15:00 到会议室开会", "15:00"],
    [" 明早九点 核对清单", "09:00"],
    ["周二下午三点半 开项目会", "15:30"],
    ["2028-02-29 ３：１５ ＰＭ Draft notes", "15:15"],
  ]) {
    assert.deepEqual(deadlineParts(messageDeadline(text, base, "draft")), { day: "2028-02-29", time }, text);
    assert.equal(messageDeadline(text, base), "", text);
    assert.equal(taskFromMessage("id", "任务：" + text, true, base)[0].deadline, undefined);
  }
  for (const text of [
    "明天 15:00 的会议材料",
    "明天 15:00 到 16:30 开会",
    "今天 9:00 - 10:00 培训",
    "明早九点的汇报",
    "明天三点 交报告",
    "明天 15:00",
    "明天 25:00 交付",
    "明天 15:00 参加会议，周五前交报告",
    "准备明天 15:00 会议的材料",
    "明天 发布更新",
  ])
    assert.equal(messageDeadline(text, base, "draft"), "", text);
});

test("explicit 12-hour deadlines respect noon, midnight and unsupported zones", () => {
  const base = new Date(2028, 1, 28, 20, 30).getTime();
  for (const [clock, time] of [
    ["3:30 PM", "15:30"],
    ["12pm", "12:00"],
    ["12:05 am", "00:05"],
    ["9AM", "09:00"],
  ]) {
    const [task] = taskFromMessage("id", "Please send the notes by 2028-02-29 " + clock, true, base);
    assert.deepEqual(deadlineParts(task.deadline), { day: "2028-02-29", time });
  }
  for (const clock of [
    "0pm",
    "14:00 pm",
    "11:70 AM",
    "3 PM UTC",
    "10:30+08:00",
    "10:30Z",
    "10:30-12:30",
    "10:30 to 11:30",
    "10:30至十一点",
  ]) {
    assert.equal(messageDeadline("due 2028-02-29 " + clock, base), "", clock);
  }
});
