<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

Open **Task** (任务) in the desktop sidebar or the bottom navigation on a phone to see your to-do list, deadlines and notes. Check off a personal item yourself or open its details to assign an agent. Approvals, execution conversations, results and requests for changes all belong to the same task.

New devices start with **Polaris Blue** in light mode. Choose **Settings → General → Color palette** to change the palette or follow your system appearance. Existing preferences take priority.

## Try it

1. Choose **添加待办**, type a task and press Enter. Shift + Enter opens the full form with a deadline, category (分类) and notes. Personal tasks work without an AI engine.
2. Edit the task to add acceptance criteria. The agent receives the task text and those criteria. Your category and personal notes stay out of the assignment.
3. Choose an online agent or select **交给中枢** to let SuperAgent suggest an assignee, subtasks and reviews. Manual confirmation is the default. HIGH and CRITICAL risks require approval even in automatic mode.
4. Inspect the result, accept it or request changes. A revision keeps the previous result and requires a new dispatch decision.

Each task can have one category. Select **未分类** (Uncategorized) or the current category in the details to change it. Combine category, source and status filters. Quick additions inherit the selected category.

To reschedule an open task, select its date and choose **保存日期**. **清除截止时间** removes the deadline immediately. With session storage available, choose **继续编辑草稿** below the list to resume a new task after refreshing the same tab. Save before closing the window.

Choose **逾期** to see open tasks past their deadline. If you set only a date, the task becomes overdue when the next day begins in your time zone. If you complete or reopen a personal task by mistake, choose **撤销** within 10 seconds.

Right-click or long-press a completed text message and choose **加入待办** to add it to your list. A deadline never starts an agent.

## Feishu, WeChat and voice

By default, connected channels only import tasks. Choose explicit markers or local request detection for an authorized Feishu chat or direct messages to your WeChat bot. Feishu task lists import open items. Intake sends no replies and starts no agent work.

Enable replies on the host for each private chat with your bot. Choose **只管待办** (tasks only) to manage tasks by text or voice. Send `待办` to check item numbers, then `改期 1 明天` to move item 1 to tomorrow. To chat with an agent, authorize local agents and let **中枢** choose one or select a default. These agents may use tools and modify workspace files.

Replies start with text. Enabling voice replies sends that text to your configured speech service. Feishu can add a voice message and WeChat can attach an MP3. For continuous conversation on a paired phone, open **任务 → 语音对话** and tap **开始说话** to activate the microphone.

Voice support depends on channel permissions, transcription and audio codecs. Testing with live accounts and physical phones is still pending. [Mobile setup and commands (Chinese)](docs/polaris/14-mobile-messaging.md)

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
