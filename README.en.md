<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

Choose an AI agent on a connected computer, approve the assignment and follow the conversation from one desktop workspace.

## Try a handoff

Open **SuperAgent** from the desktop sidebar (⌘5 or Ctrl+5). In the default observation mode, ask `@codex List the tests for this project without changing files`. Check the suggested host and agent, select another target if needed, then queue the ticket for approval. Open the resulting conversation to verify the reply.

For a second opinion, send a separate review request with a diff or an accessible commit link. Hosts do not automatically share files. Suggestions depend on agent names and keywords. Configure an online agent first. The **task panel** handles manual tasks and optional channel imports, with receipts stored on the host.

**Direct dispatch and automatic mode can send high-risk requests without a separate approval.** A dispatched ticket does not prove completion. The client keeps up to 120 tickets with their prompts and 200 audit entries locally. Keep secrets out of prompts.

## Local browser build on macOS

Use Node.js 24, npm and Git.

```bash
git clone https://github.com/miaoxiaoqian/Polaris.git
cd Polaris
npm ci
npm ci --prefix client
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
node --import tsx --test task-plugin/tests/*.test.mjs
node task-plugin/start.mjs --smoke
```

The smoke test uses temporary state. To run a persistent host, execute `node task-plugin/start.mjs` in an interactive terminal. Press Enter to skip optional channels. Pair only your own browser using the one-time link and confirm its code locally. This launcher can reuse an existing task host. Stop with Ctrl+C.

[Technical report in Chinese](docs/polaris-technical-report.md) · [Routing implementation](client/src/superagent-store.ts)

[License](LICENSE) · [Notices](LICENSING.md)
