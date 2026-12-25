# Polaris task list

The [Chinese](../../../README.md), [English](../../../README.en.md) and
[Japanese](../../../README.ja.md) READMEs share four unedited captures of the
Chinese interface from [Polaris source 11995a5](https://github.com/miaoxiaoqian/Polaris/commit/11995a577f95c9634ed4119ff81a7f2c132179d6).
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
live account support. This documentation update leaves the App, host and CLI
unchanged.
