<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

Open **Tasks** in the desktop sidebar or in the bottom navigation on a phone to see your to-do list, deadlines and notes. Check off a personal item yourself or open its details to assign an agent. Approvals, execution conversations, results and requests for changes all belong to the same task.

## Try it

1. Add a task with Enter. Use Shift + Enter to add a date, time and private notes before saving. Personal tasks work without an AI engine.
2. Edit the task to add acceptance criteria. The agent receives the task and those criteria. Your private notes stay on the host.
3. Choose an online agent or send the task to **SuperAgent** for routing, optional decomposition and review. Manual confirmation is the default. HIGH and CRITICAL risks require approval even in automatic mode.
4. Inspect the result, accept it or request changes. A revision keeps the previous result and requires a new dispatch decision.

Right-click or long-press a completed text message to add it to Tasks. Optional channel intake supports an authorized Feishu chat, open items from a Feishu task list, and direct messages sent to the linked WeChat bot. Choose explicit markers or local request detection. Incoming messages wait for your decision. Deadlines affect sorting and overdue labels only.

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
