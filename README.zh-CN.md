<p align="center"><img src="client/src/brand/relay-mark-180.png" width="94" alt="Polaris"></p>
<h1 align="center">Polaris · 北极星</h1>
<p align="center">在一个工作台里，决定让哪台电脑上的哪个 AI 接手任务，并跟进它的回复。</p>
<p align="center"><a href="docs/polaris-technical-report.md"><b>技术报告与优化计划</b></a> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

**从一条任务开始。** 输入「修复导出按钮，并补一个单元测试」，在 SuperAgent 中枢核对执行主机和智能体。提交待审后，批准任务，再打开关联会话检查修改和测试结果。

单机就能用。需要第二台电脑复核时，在已完成的任务中填写可共享的摘要，选择复核主机。对方收到待审任务，**不会自动执行或复制文件**。需要看代码时，请附上对方能访问的提交链接。

## 两个入口，怎么选

| 你想做什么 | 从哪里开始 | 如何跟进 |
| --- | --- | --- |
| 给一段新需求挑选执行者 | **SuperAgent 中枢** · 桌面侧栏或 ⌘5 / Ctrl+5 | 核对目标、批准任务，在执行会话里追问 |
| 处理手动记录、飞书或微信收件 | **任务面板** · 选择来源和任务 | 核对原文、主机与智能体后确认派发，查看主机记录的回执 |
| 处理多个主机上的未读、异常和待答问题 | **SuperAgent 中枢** · 查看会话列表 | 打开原会话，核对最新消息和交付物 |

### 第一次派发

1. 在已配对的主机上准备一个在线智能体。按自己的环境配置对应 CLI 和授权。
2. 打开 **SuperAgent 中枢**，保留默认的「观察模式」。输入「列出这个项目的测试命令，只读，不改文件」。
3. 核对目标。系统会检查在线状态、权限、工具和负载，再按任务内容推荐。需要指定执行者时，从列表手动选择。
4. 点击「提交待审」，核对任务和目标后批准。想拆分任务、指定项目或安排独立复核时，再展开「任务选项」。

> [!IMPORTANT]
> 「请求派发」和「自动托管」受主机策略约束。主机判定为 HIGH 或 CRITICAL 的任务需要审批。风险识别可能漏判，涉及生产环境时请手动检查权限和目录。派发成功后仍需核对交付物。

## 在 macOS 上从源码运行

以下步骤启动本机浏览器版，使用 Node.js 24、npm 和 Git。原生依赖如需编译，请先准备 Xcode Command Line Tools。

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

冒烟测试会创建临时主机，检查浏览器邀请、首页响应和未授权访问，然后退出。看到 `HTTP 200 + protected board 401` 即表示这一步通过。

在交互式终端执行 `node task-plugin/start.mjs` 启动持久主机。首次可直接回车跳过外部渠道配置，在本机浏览器打开终端给出的一次性链接，核对配对码并在终端确认。保持终端运行，按 Ctrl+C 停止。首次创建的空白主机需要单独配置智能体。再次启动会复用本机的任务主机数据，配对前请核对主机身份。

## 从工作台进入会话

- <a id="supported-engines"></a>**引擎** · 例如 Codex CLI、Claude Code。先在目标主机安装并登录相应工具，再配置智能体。名称匹配不会自动安装引擎。
- <a id="connection-options"></a>**连接** · 从本机配对开始。跨设备使用前，逐台验证主机身份和访问权限。
- <a id="conversation-features"></a>**会话** · 打开任务关联的对话，核对代码块、文件变更和需要你回答的问题。
- <a id="adhd-workspace"></a>**多窗格** · 需要对照几份输出时，在桌面 ADHD 工作区并排打开多个会话。
- <a id="teamwork-workspace"></a>**Team work** · 需要把多个对话连成可视化工作流时，使用独立的协作工作区。

## 数据与能力边界

- **任务记录**由登记任务的主机保存在 SQLite 中。浏览器另存待处理草稿、最近 120 条非待审工单和 200 条操作记录。请勿在任务或项目记忆里写入密钥。
- **主机**管理会话和任务面板数据。连接多台主机后可以集中查看会话。模型请求是否离开本机取决于所选引擎和服务配置。
- **项目记忆**默认留在所属主机。手动插入草稿后，它会随任务正文发送。跨机复核会发送你填写的摘要和来源标识。

## 深入了解

[浏览器配对与排错](docs/client/web-client.zh-CN.md) · [Browser guide](docs/client/web-client.md)

- [使用指南](docs/polaris/11-user-guide.md) · [技术报告](docs/polaris-technical-report.md) · [后续计划](ROADMAP.md)
- [中枢界面](client/src/SuperAgentWorkspace.tsx) · [路由与工单](client/src/superagent-store.ts) · [主机任务面板](src/hub/task-panel/board.ts)

[开源许可](LICENSE) · [版权与第三方声明](LICENSING.md)
