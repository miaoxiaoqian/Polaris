<p align="center"><img src="client/src/brand/relay-mark-180.png" width="88" alt="Polaris"></p>
<h1 align="center">Polaris</h1>
<p align="center">One list for your own tasks and the work you assign to agents.</p>
<p align="center"><a href="#try-it">Try it</a> · <a href="#feishu-wechat-and-voice">Feishu &amp; WeChat</a> · <a href="README.md" title="简体中文">中文</a> · <a href="README.ja.md">日本語</a></p>

Open **Task** (任务) in the desktop sidebar or the bottom bar on your phone to see deadlines, categories and notes. Personal tasks work without a model. To delegate, configure an engine on the host, then choose an online agent or ask **SuperAgent** (中枢) to recommend one.

Type “明天下午三点前整理访谈记录” (organize interview notes by 3 PM tomorrow). Polaris picks up **tomorrow at 3 PM**. Select the date to add a category and note before saving.

[![Desktop demo showing how to enter a task, check the detected deadline, add a Work category and a note, then save.](assets/product/polaris-tasks/quick-add.gif)](assets/product/polaris-tasks/quick-add.gif?raw=1)

*Recorded in a browser with sample data and the Chinese UI. Select a GIF to enlarge it.* [Desktop screenshot](assets/product/polaris-tasks/desktop.png?raw=1)

## Reschedule on your phone

Open **Overdue** (逾期) and tap **12/23** next to the first task, “Review mobile interactions.” Choose **Tomorrow** (明天) and tap **Save date** (保存日期). The task leaves the overdue list. Open it under **All** (全部) to check the new date.

<p align="center">
  <a href="assets/product/polaris-tasks/reschedule.gif?raw=1"><img src="assets/product/polaris-tasks/reschedule.gif" width="300" alt="Phone demo showing how to move an overdue task to tomorrow, then find it under All with its original note."></a>
</p>

<details>
<summary>View three phone screenshots, step by step</summary>

<p align="center">
  <a href="assets/product/polaris-tasks/overdue.png?raw=1"><img src="assets/product/polaris-tasks/overdue.png" width="32%" alt="Step 1. The first overdue task is due December 23."></a>
  <a href="assets/product/polaris-tasks/reschedule.png?raw=1"><img src="assets/product/polaris-tasks/reschedule.png" width="32%" alt="Step 2. Tomorrow is selected in the date picker. Save date is at the bottom right."></a>
  <a href="assets/product/polaris-tasks/details.png?raw=1"><img src="assets/product/polaris-tasks/details.png" width="32%" alt="Step 3. The same task is due tomorrow. Its Product Design category, note and agent options are visible."></a>
</p>

</details>

Refresh the desktop list on the same host to see the new date. The category and note stay with the task. Changing the date does not start an agent.

New devices start with **Polaris Blue** in light mode. Choose **Settings → General → Color palette** to change the palette or follow your system appearance. Existing preferences take priority.

## Try it

1. Choose **添加待办**, type a task and press Enter. Shift + Enter opens the full form with a deadline, category (分类) and notes.
2. Edit the task to add acceptance criteria. The agent receives the task text and those criteria. Your category and personal notes stay out of the assignment.
3. Choose an online agent or select **交给中枢** to let SuperAgent suggest an assignee, subtasks and reviews. Manual confirmation is the default. HIGH and CRITICAL risks require approval even in automatic mode.
4. Inspect the result, accept it or request changes. Approvals, conversations, earlier results and revision requests stay with the task. You decide when to dispatch it again.

Each task can have one category. Select **未分类** (Uncategorized) or the current category in the details to change it. Combine category, source and status filters. Quick additions inherit the selected category.

Write one grocery item per line in the notes, select **Make checklist** and save. Check off each item as you shop. The list shows your progress and you decide when to close the task. [Watch the 13-second phone demo](assets/product/polaris-tasks/note-checklist.gif?raw=1).

**清除截止时间** removes the deadline immediately. With session storage available, choose **继续编辑草稿** below the list to resume a new task after refreshing the same tab. Save before closing the window.

When a task needs your input, open **待确认** to review approvals, requests for information and completed work. Agents with the same name on a host have distinct ID labels. [Review a task](docs/polaris/11-user-guide.md#集中处理待确认的任务) · [Watch the 11-second review](assets/product/polaris-tasks/review.gif?raw=1).

Choose **逾期** to see open tasks past their deadline. If you set only a date, the task becomes overdue when the next day begins in your time zone. If you complete or reopen a personal task by mistake, choose **撤销** within 10 seconds.

Right-click or long-press a completed text message and choose **加入待办** to add it to your list. A deadline never starts an agent.

## Get a daily workout and shopping list

In the current source build, open **Task → Scheduled tasks → New scheduled task**. Choose a Bot and select **Use workout and grocery example**. Paste your plan at the end or put `每日计划.md` in the Bot’s workspace.

For a daily 7:30 AM start, set the time and time zone. Check the next run and the Polaris conversation that will receive the result, then select **Create scheduled task**. Keep the host and Bot online.

For training days only, choose **Weekly** and [select Monday, Wednesday and Friday](assets/product/polaris-tasks/weekly-days.png?raw=1) in one schedule. Read the brief in the [results conversation](assets/product/polaris-tasks/weekly-list.png?raw=1) or open [task details](assets/product/polaris-tasks/weekly-history.png?raw=1) for recent runs.

[Watch the 13-second phone demo of adding Wednesday and Friday to a Monday schedule](assets/product/polaris-tasks/weekly-schedule.gif?raw=1). The demo and screenshots use sample data.

**Heading to the store?** Choose **View output → Add to tasks** on a private run. Give your shopping list a title, then check it off after shopping. The list stays in your personal notes. Future runs won’t add more tasks. [See the steps in Chinese](docs/polaris/11-user-guide.md#把这次的清单加入待办).

To get the next brief on your phone, [set up replies in your own direct chat](docs/polaris/14-mobile-messaging.md#手机简报), then open **Task details → Mobile briefs** on a recurring schedule.

- **WeChat and Feishu** support **On request**. Send `简报` for today’s result or `关闭简报` to turn off sharing in that chat.
- **Feishu** also supports **Send when done**. Send `简报` once to confirm the chat before future scheduled runs can send you new results. [Watch the 14-second phone demo](assets/product/polaris-tasks/mobile-brief.gif?raw=1).

<details>
<summary>Watch the 13-second setup demo</summary>

[![From the task list, fill in the workout and grocery example, set 7:30 AM and check the next run and dedicated chat. The demo stops before saving.](assets/product/polaris-tasks/daily-schedule.gif)](assets/product/polaris-tasks/daily-schedule.gif?raw=1)

</details>

[Setup screenshot, sample plan and instructions in Chinese](docs/polaris/11-user-guide.md#每日训练和采购清单)

On desktop, press **⌘P** or **Ctrl+P** and enter `>tasks` to return to your list. If two agents share a name, search for the name and the number beside it. [Watch the 13-second demo in Chinese](assets/product/polaris-tasks/quick-command.gif?raw=1).

## Feishu, WeChat and voice

By default, connected channels only import tasks. Choose explicit markers or local request detection for an authorized Feishu chat or direct messages to your WeChat bot. Feishu task lists import open items. Intake sends no replies and starts no agent work.

Enable replies on the host for each private chat with your bot. Choose **只管待办** (tasks only) to manage tasks by text or voice. Send `待办` to check item numbers, then `改期 1 明天` to move item 1 to tomorrow. To chat with an agent, authorize local agents and let **中枢** choose one or select a default. These agents may use tools and modify workspace files.

Send `明天` to see what’s due tomorrow. If the first item is a personal to-do, send `完成 1` to check it off. Made a mistake? Reply with `重开 1` to reopen it. [See the example in Chinese](docs/polaris/14-mobile-messaging.md#查明天的安排恢复误勾的待办).

In an authorized chat, send `有哪些助手` to see the numbered agent list. If your agent is second, send `找2号助手 讨论周报` to discuss a weekly report. This applies to one message. [How to address an agent](docs/polaris/14-mobile-messaging.md#按编号联系助手).

Replies start with text. Enabling voice replies sends that text to your configured speech service. Feishu can add a voice message and WeChat can attach an MP3. For continuous conversation on a paired phone, open **任务 → 语音对话** and tap **开始说话** to activate the microphone.

**Receiving tasks but no reply in Feishu?** Open **Tasks → Inbox → Check Feishu** to check app authentication, inbox access and the direct chat. The check sends no messages and leaves replies off if disabled. [Watch the 8-second demo](assets/product/polaris-tasks/feishu-check.gif?raw=1) · [Troubleshooting (Chinese)](docs/polaris/14-mobile-messaging.md#检查飞书)

Voice support depends on channel permissions, transcription and audio codecs. Test WeChat, voice and delivery to a physical phone separately. [Mobile setup and commands (Chinese)](docs/polaris/14-mobile-messaging.md)

## Run the local browser app on macOS

Use Git, Node.js 24 and npm. Native dependencies may need Xcode Command Line Tools.

```bash
git clone https://github.com/miaoxiaoqian/Polaris.git
cd Polaris
npm ci
npm ci --prefix client
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
node task-plugin/start.mjs --smoke
node task-plugin/start.mjs
```

The smoke test uses temporary state. In the interactive launcher, press Enter to skip optional channel setup. Open the one-time link in your own browser and confirm its pairing code in the terminal. Keep the host running until you press Ctrl+C. The launcher can reuse an existing task host and leaves installed applications untouched.

Each host keeps its own tasks in SQLite. For a second opinion, explicitly share a summary and source identifiers with another paired host. It receives a pending review task. Files stay on the original computer. Model traffic depends on the selected engine and provider.

[Browser pairing](docs/client/web-client.md) · [Channel setup](task-plugin/README.md) · [Technical report](docs/polaris-technical-report.md) · [Verification](docs/polaris/10-testing.md) · [Known limits](docs/polaris/13-known-issues.md) (Chinese)

[License](LICENSE) · [Notices](LICENSING.md)
