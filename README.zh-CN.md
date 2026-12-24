<p align="center"><img src="client/src/brand/relay-mark-180.png" width="94" alt="Polaris"></p>
<h1 align="center">Polaris · 北极星</h1>
<p align="center">在一个工作台里，决定让哪台电脑上的哪个 AI 接手任务，并跟进它的回复。</p>
<p align="center"><a href="docs/polaris-technical-report.md"><b>技术报告与优化计划</b></a> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

**从一条任务开始。** 假设你在 Mac mini 上运行 Codex CLI，在 MacBook 上运行 Neon。输入「修复导出按钮，并补一个单元测试」，Polaris 会展示推荐的主机、智能体和理由。你可以先把它放进待审队列，确认后再发。拿到修改结果后，另开一条 `@跨机复核` 工单，把需要审阅的差异或双方可访问的提交链接交给另一台电脑。

两次派发由你分别确认。两台电脑无需共享同一个工作目录，**代码和上下文也不会自动复制**。单机同样可以使用，示例中的智能体需自行配置。

## 两个入口，怎么选

| 你想做什么 | 从哪里开始 | 如何跟进 |
| --- | --- | --- |
| 给一段新需求挑选执行者 | **SuperAgent 中枢** · 桌面侧栏或 ⌘5 / Ctrl+5 | 查看推荐理由和风险，批准或改派，在执行会话里追问 |
| 处理手动记录、飞书或微信收件 | **任务面板** · 选择来源和任务 | 核对原文、主机与智能体后确认派发，查看主机记录的回执 |
| 处理多个主机上的未读、异常和待答问题 | **SuperAgent 中枢** · 查看会话列表 | 打开原会话，核对最新消息和交付物 |

### 第一次派发

1. 在已配对的主机上准备一个在线智能体。按自己的环境配置对应 CLI 和授权。
2. 打开 **SuperAgent 中枢**，保留默认的「观察模式」。输入「列出这个项目的测试命令，只读，不改文件」。
3. 查看推荐结果。路由按名称和关键词匹配。如果主机或智能体名称与示例不同，请手动选择目标。
4. 点击「加入观察待审」，核对后批准。打开执行会话查看回复，按需追问。

> [!IMPORTANT]
> 「直接派发」会跳过待审步骤。「自动托管」会在提交后立即尝试发送，包括标为高风险的请求。涉及删除、发布或生产环境时，请先人工核对主机、目录和权限。已派发只表示客户端完成了发送流程，交付结果仍需检查。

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

- **工单**保存在当前客户端的本地存储，最多保留 120 条工单和 200 条操作记录。工单包含任务原文。请勿粘贴凭据，也不要把本地记录当作跨设备备份。
- **主机**管理会话和任务面板数据。连接多台主机后可以集中查看会话。模型请求是否离开本机取决于所选引擎和服务配置。
- **调度**依赖可解释的规则。当前入口一次向一个目标发送消息。复核建议、模型自主规划和多机并行执行是不同能力，具体执行取决于目标智能体。

## 深入了解

[浏览器配对与排错](docs/client/web-client.zh-CN.md) · [Browser guide](docs/client/web-client.md)

- [技术报告](docs/polaris-technical-report.md) · 架构、路由样例、失败复现、构建数据与分阶段验收
- [中枢界面](client/src/SuperAgentWorkspace.tsx) · [路由与工单](client/src/superagent-store.ts) · [主机任务面板](src/hub/task-panel/board.ts)

[开源许可](LICENSE) · [版权与第三方声明](LICENSING.md)
