<p align="center"><img src="client/src/brand/relay-mark-180.png" width="88" alt="Polaris"></p>
<h1 align="center">Polaris · 北极星</h1>
<p align="center">一张待办清单，自己做或交给 Agent，做完回来验收。</p>
<p align="center"><a href="docs/polaris/11-user-guide.md">使用指南</a> · <a href="task-plugin/README.md">接入飞书与微信</a> · <a href="docs/polaris-technical-report.md">技术报告</a> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

在电脑侧栏或手机底部导航打开 **任务**，直接看到待办、截止时间和备注。点左侧圆圈就能完成一项个人待办。需要 AI 帮忙时，点开这一项，选择 Agent 或交给 **中枢**。审批、执行会话、结果和修改意见都能从原任务找到。

## 试一条待办

> 明天下午三点前整理访谈记录

1. 点 **添加待办**，输入上面这句话后按回车。清单会显示「明天 15:00」。想先写详细备注，用 **新建任务** 或在快速输入时按 Shift + Enter。
2. 点开待办，选择 **编辑**。备注写「周会上讨论第三条反馈」，在 **Agent 验收要求** 中写「列出三个问题，每个问题附一条原话」。备注留在任务里，验收要求会随任务发给执行者。
3. 自己做完就勾选。想委托时，先确认 Agent 有权访问访谈资料，再选择在线 Agent 并 **确认派发**。也可以点 **交给中枢**，查看推荐、拆分步骤或安排复核。
4. Agent 交付后，在 **待验收** 的任务里查看结果，选 **验收通过** 或 **要求修改**。保存修改意见后，再次确认派发。原任务保留前一轮的结果和执行记录。

没有连接模型也可以使用个人清单。截止时间用来排序和显示逾期，到了时间不会自动执行、发消息或通知他人。

## 五个入口

| 入口 | 适合做什么 |
| --- | --- |
| 任务 | 管理当前主机的待办。按今天、待处理、进行中、已结束或来源筛选，搜索名称、备注和结果 |
| 中枢 | 把目标交给 SuperAgent，确认主机和执行者。默认手动确认，提交后回到对应任务 |
| 聊天 | 讨论需求、追问细节。右键或长按已完成的文字消息，选「加入待办」，详情可回到原消息 |
| 分屏 | 并排查看多段对话，对照文件和执行结果 |
| 协作 | 需要固定步骤和多方配合时，编排可重复使用的工作流 |

**飞书和微信收件可选。** 授权后，指定飞书会话、飞书任务清单，以及发给微信机器人的指定私聊，都能进入待办。可以只收「任务：」「待办：」「TODO:」「/task 」标记的消息，也可以启用本地规则识别「请帮我整理周报」等明确请求。新收件先等你处理。不会读取个人微信聊天库、代你回复或自动派发。[查看授权范围和配置方法](task-plugin/README.md)

## 在 macOS 上运行

准备 Git、Node.js 24 和 npm。原生依赖如需编译，请准备 Xcode Command Line Tools。在交互式终端执行以下命令。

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

`--smoke` 用临时主机检查启动、浏览器邀请和访问控制，完成即退出。最后一条命令启动持久主机。首次可以回车跳过收件配置，在本机浏览器打开终端给出的一次性链接，核对配对码并在终端确认。保持终端运行，按 Ctrl+C 停止。

此入口使用独立的任务主机目录，可复用已有配对。首次启动的空白主机需要自行配置执行引擎。源码启动不会替换电脑上已安装的应用。

## 数据和执行权限

- <a id="supported-engines"></a>**引擎** · 可在目标主机配置 Codex CLI、Claude Code 等工具。请求是否发送到外部服务取决于引擎和模型配置。
- <a id="connection-options"></a>**主机** · 每台主机将任务保存在自己的 SQLite 数据库中。跨机复核仅发送你填写的摘要和必要来源标识。目标主机另建一条待确认任务，文件留在原处。
- <a id="conversation-features"></a>**会话** · 从任务详情打开执行会话，核对修改、附件和实际交付。高风险和极高风险任务需要审批，使用自动托管时也一样。
- <a id="adhd-workspace"></a>**分屏** · 桌面可以并排查看多个会话。
- <a id="teamwork-workspace"></a>**协作** · 显式编排多个步骤时使用独立的协作工作区。

[浏览器配对](docs/client/web-client.zh-CN.md) · [Browser pairing](docs/client/web-client.md) · [产品与验收标准](docs/polaris/00-product.md) · [源码结构](docs/polaris/01-architecture.md) · [复现实验](docs/polaris/10-testing.md) · [已知限制](docs/polaris/13-known-issues.md) · [后续计划](ROADMAP.md)

[开源许可](LICENSE) · [版权与第三方声明](LICENSING.md)
