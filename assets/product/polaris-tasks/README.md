# Polaris task list

The [Chinese](../../../README.md), [English](../../../README.en.md) and
[Japanese](../../../README.ja.md) READMEs show the Chinese interface in
Chromium. The examples use isolated hosts and fictional data.

## Screen recordings

- [Desktop quick entry](quick-add.gif) runs for 13.2 seconds at 1200 × 760.
  Enter a deadline in Chinese, review the detected time, add a category and
  note, then save. The last frame shows where to assign an agent.
- [Rescheduling on a phone](reschedule.gif) runs for 9.09 seconds at
  585 × 885. Open Overdue, move a task to tomorrow and check the same task
  under All. Its note and category stay intact.
- [Setting up a daily brief](daily-schedule.gif) runs for 12.74 seconds at
  1110 × 988. Open Scheduled tasks from the list, insert the workout and
  grocery example, set 07:30 and check the next run and destination.

The first two recordings use [Polaris source 8e4dc96](https://github.com/miaoxiaoqian/Polaris/commit/8e4dc965d491b2c7460c0668fdd31d125eb8a01e).
The third recording and [schedule screenshot](daily-schedule.png) show the
[daily brief form in f636782](https://github.com/miaoxiaoqian/Polaris/blob/f63678224fdd2b20b79ec7ed1ed7b79495b2d7aa/client/src/ScheduleForm.tsx).
Pointer and tap indicators show the interactions. The form in the
[setup guide](../../../docs/polaris/11-user-guide.md#每日训练和采购清单) was left
unsaved. None of these three recordings dispatched a task, invoked a model or
contacted an external messenger.

## Weekly schedules

The [phone recording](weekly-schedule.gif) runs for 12.95 seconds at
585 × 798. Open a Monday schedule, select Wednesday and Friday, save,
and expand the run history. The task ID stays the same. The READMEs link
to the recording so it loads only on request.

The [weekday picker](weekly-days.png) and [compact list](weekly-list.png)
show one 07:30 schedule on Monday, Wednesday and Friday. The
[history view](weekly-history.png) shows the same example in dark mode.
These are Chromium captures at twice the 390 CSS pixel width. An isolated
host saved the sample with timers disabled. Its three history entries are
synthetic. The captures used no personal plan or external channel.
See the [weekly setup guide](../../../docs/polaris/11-user-guide.md#每周选几天).

## Private note checklist

The [phone recording](note-checklist.gif) runs for 12.95 seconds at 585 × 1206.
Open a grocery task, turn three lines of notes into a checklist and save.
Check off eggs and bananas. The list now shows 2/3 with the task still open.
The taps use an isolated Chromium session with a paired local host and
three fictional tasks. No agent ran. See the [checklist guide](../../../docs/polaris/11-user-guide.md#在备注里逐项勾选).

## Review an agent's result

The [phone recording](review.gif) runs for 11.39 seconds at 585 × 1013.
Open the two pending decisions and accept the meeting notes. One approval
remains. Return to the full list to see the accepted item. The browser used
an isolated host with four fictional tasks and two same-name agents. The
delivery was seeded for the recording. Acceptance was saved on the host
and no agent executed. See the [review guide](../../../docs/polaris/11-user-guide.md#集中处理待确认的任务).

## Jump to a conversation and back to tasks

The [desktop recording](quick-command.gif) runs for 13.19 seconds at 1100 × 716.
Press **⌘P** or **Ctrl+P** and search for `项目助手`. Add `112233` to pick the
right agent, then open its autumn plan. Open the palette again and enter
`>待办` to see the three sample tasks. The keyboard hints are overlays.
An isolated browser paired with a temporary host used fictional messages,
two agents with the same name and three personal tasks. No agent ran.
See the [keyboard guide](../../../docs/polaris/11-user-guide.md#快捷命令与切换主机).

## Feishu inbox check

The [read-only check](feishu-check.gif) runs for 7.6 seconds at 585 × 1008.
The recording follows **Tasks → Inbox → Check Feishu** in a paired phone
viewport. The host uses three fictional tasks and a simulated Feishu
connection. The final screen confirms that replies are still off. No
messages were sent. See the [check guide](../../../docs/polaris/14-mobile-messaging.md#检查飞书).

## Mobile briefs

The [phone recording](mobile-brief.gif) runs for 14.09 seconds at 585 × 798.
It shows [the original sharing controls](https://github.com/miaoxiaoqian/Polaris/commit/c55953fa39e8e238b0e61334bec39f738c614d07).
Newer builds also offer **Add to tasks** beside **Copy result**.
Open a workout and grocery list from a specific run, choose **Send when done**
for Feishu and confirm the selection. The last two states show the change
after a simulated private message confirms the chat.

An isolated host ran the schedule manually with a fixed reply. The mock
channel used a fictional account. The recording shows [how to opt in](../../../docs/polaris/14-mobile-messaging.md#手机简报).
It did not send that manual run to a phone, call a model or use an external service.

## Static walkthrough

The four original screenshots use
[Polaris source 11995a5](https://github.com/miaoxiaoqian/Polaris/commit/11995a577f95c9634ed4119ff81a7f2c132179d6).
Two Chromium sessions used the same temporary host, fictional tasks, a demo
agent and simulated Feishu and WeChat imports. Both used Polaris Blue at
twice the viewport resolution.

1. In the dark mobile layout (390 × 590), open [Overdue](overdue.png)
   and tap the first task’s date.
2. Choose [Tomorrow](reschedule.png) and save. The task leaves
   the overdue list.
3. Open the task under All to check its [new due date, category and note](details.png).
4. Refresh the [desktop list](desktop.png) in the light layout
   (1320 × 828) and open the same task.

The task ID, category and note stayed the same. No agent ran. These are
browser captures with sample data. They do not establish physical phone or
live account support.
