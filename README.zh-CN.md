<p align="center"><img src="client/src/brand/relay-mark-180.png" width="88" alt="Polaris"></p>
<h1 align="center">Polaris · 北极星</h1>
<p align="center">一张清单，自己做或交给 Agent，做完验收。</p>
<p align="center"><a href="docs/polaris/11-user-guide.md">指南</a> · <a href="task-plugin/README.md" title="接入飞书与微信">消息接入</a> · <a href="docs/polaris-technical-report.md">技术报告</a> · <a href="README.en.md" title="English">EN</a> · <a href="README.ja.md">日本語</a></p>

在电脑侧栏或手机底部打开 **任务**，就能看到截止时间、分类和备注。自己做完，点左侧圆圈打勾。需要帮忙时，选一个在线 Agent，或交给 **中枢** 推荐人选。个人待办无需连接模型，运行 Agent 需先在执行主机上配置引擎。

在「添加待办」输入「明天下午三点前整理访谈记录」，Polaris 识别出 **明天 15:00**。点日期就能接着填分类和备注。

[![桌面操作动图。输入访谈任务，核对明天 15:00，填入工作分类和备注，保存后查看详情](assets/product/polaris-tasks/quick-add.gif)](assets/product/polaris-tasks/quick-add.gif?raw=1)

*浏览器实录，使用示例数据。点动图可放大。* [查看桌面静态图](assets/product/polaris-tasks/desktop.png?raw=1)

## 在手机上改期

打开 **逾期**，点「确认移动端交互细节」右侧的 **12/23**。选 **明天**，点 **保存日期**。这条待办会从逾期列表移出。回到 **全部**，点开它就能核对新日期。

<p align="center">
  <a href="assets/product/polaris-tasks/reschedule.gif?raw=1"><img src="assets/product/polaris-tasks/reschedule.gif" width="300" alt="手机改期动图。从逾期列表把截止日改为明天，再从全部列表打开同一条任务核对日期和备注"></a>
</p>

<details>
<summary>展开三张手机截图，逐步查看操作</summary>

<p align="center">
  <a href="assets/product/polaris-tasks/overdue.png?raw=1"><img src="assets/product/polaris-tasks/overdue.png" width="32%" alt="第一步，逾期清单首条任务的截止日为 12 月 23 日"></a>
  <a href="assets/product/polaris-tasks/reschedule.png?raw=1"><img src="assets/product/polaris-tasks/reschedule.png" width="32%" alt="第二步，在截止时间面板选择明天，点右下角的保存日期"></a>
  <a href="assets/product/polaris-tasks/details.png?raw=1"><img src="assets/product/polaris-tasks/details.png" width="32%" alt="第三步，详情显示明天到期，保留产品设计分类和原备注，可自行完成或指派 Agent"></a>
</p>

</details>

在连接同一主机的电脑上刷新清单，也能看到「明天」。分类和备注都保留在原任务里，改期不会触发派发。

在 **设置 → 通用 → 配色风格** 选择 **北极星蓝**，可切换浅色、深色或跟随系统。首次使用默认浅色。已经选过其他配色的设备会沿用原设置。

## 试一条待办

> 明天下午三点前整理访谈记录

1. 点 **添加待办**，输入上面这句话后按回车。清单会显示「明天 15:00」。想先写详细备注，用 **新建任务** 或在快速输入时按 Shift + Enter。
2. 点开待办，选择 **编辑**。把 **分类** 设为「工作」，备注写「周会上讨论第三条反馈」，在 **Agent 验收要求** 中写「列出三个问题，每个问题附一条原话」。派发时，执行者收到任务正文和验收要求。分类和个人备注留在清单里。
3. 自己做完就勾选。想委托时，先确认 Agent 有权访问访谈资料，再选择在线 Agent 并 **确认派发**。也可以点 **交给中枢**，查看推荐、拆分步骤或安排复核。
4. Agent 交付后，在 **待验收** 的任务里查看结果，选 **验收通过** 或 **要求修改**。保存修改意见后，再次确认派发。历次审批、执行会话、结果和修改意见都能从原任务找到。

每条任务可选一个分类，留空时显示 **未分类**。点详情中的分类名即可修改。按「工作」筛选后，快速添加会沿用这个分类。

在备注里每行写一种食材，点 **转为清单** 并保存。买到一项勾一项，列表显示进度，整条任务仍由你标记完成。[看 13 秒手机演示](assets/product/polaris-tasks/note-checklist.gif?raw=1)。

**待确认** 会在有任务等你处理时出现。点进去看哪些需要审批、补充信息或验收。同名 Agent 会显示编号，派发前可再核对一次。[查看处理步骤](docs/polaris/11-user-guide.md#集中处理待确认的任务) · [看 11 秒验收演示](assets/product/polaris-tasks/review.gif?raw=1)。

**逾期** 只显示已过期限、还没结束的任务。没有日期时，在详情中点 **设置截止时间**。点 **清除截止时间** 会立即移除期限。误勾或误重开个人待办，10 秒内可点清单下方的 **撤销**。

会话存储可用时，刷新同一标签页后可点清单下方的 **继续编辑草稿** 恢复新待办，或打开标有「有未保存的编辑」的任务。关闭窗口前请保存。截止时间用于排序和提示逾期，到期不会自动执行或通知他人。

## 每天收到训练安排和买菜清单

在当前源码版打开 **任务 → 定时任务 → 新建定时任务**，选好 Bot，点 **填入训练和采购示例**。把自己的计划贴在末尾，或让 Bot 读取工作区的 `每日计划.md`。

例如，想每天 07:30 开始整理，就选「每天」，改好时间和时区。核对 **预计下次执行** 和接收结果的 Polaris 对话，点 **创建定时任务**。主机和 Bot 需在线。

只想在训练日收到？选择「每周」，[点选周一、三、五](assets/product/polaris-tasks/weekly-days.png?raw=1)，保存一条计划就够了。点[结果对话](assets/product/polaris-tasks/weekly-list.png?raw=1)读简报，展开[任务详情](assets/product/polaris-tasks/weekly-history.png?raw=1)查看最近的调度记录。

[看 13 秒手机演示，给同一条计划加上周三和周五](assets/product/polaris-tasks/weekly-schedule.gif?raw=1)。画面使用示例数据。

**出门前看清单。** 点 **查看结果 → 加入待办**，把这次的采购清单存到个人备注。买齐后在任务里勾选完成。[只保存这一份](docs/polaris/11-user-guide.md#把这次的清单加入待办)，明天的简报不会自动新增待办。

想在手机上收取，先[开启本人单聊回信](docs/polaris/14-mobile-messaging.md#手机简报)，再到 **任务详情 → 手机简报** 选择一条重复计划。

- **微信、飞书** 都可选「仅查询」。在单聊发 `简报` 查今天的结果，发 `关闭简报` 停用。
- **飞书** 还可选「完成后发送」。先在单聊发一次 `简报` 确认，之后按时执行有了新结果才会发送。[看 14 秒手机演示](assets/product/polaris-tasks/mobile-brief.gif?raw=1)

<details>
<summary>看 13 秒演示，从任务清单到确认时间</summary>

[![从任务清单打开定时任务，填入训练和采购示例，改为每天 07:30，核对下次执行时间和专用对话。演示在创建前结束。](assets/product/polaris-tasks/daily-schedule.gif)](assets/product/polaris-tasks/daily-schedule.gif?raw=1)

</details>

[查看设置截图、计划表和可复制的指令](docs/polaris/11-user-guide.md#每日训练和采购清单)

## 五个入口

| 入口 | 适合做什么 |
| --- | --- |
| 任务 | 管理当前主机的待办。按今天、逾期、待处理、进行中或已结束查看，结合分类与来源筛选，搜索名称、备注和结果 |
| 中枢 | 把目标交给 SuperAgent，确认主机和执行者。默认手动确认，提交后回到对应任务 |
| 聊天 | 讨论需求、追问细节。右键或长按已完成的文字消息，选「加入待办」，详情可回到原消息 |
| 分屏 | 并排查看多段对话，对照文件和执行结果 |
| 协作 | 需要固定步骤和多方配合时，编排可重复使用的工作流 |

电脑上按 **⌘P** 或 **Ctrl+P**，输入 `>待办` 回到清单。要找同名助手，可以连同编号一起搜，如 `项目助手 112233`。[看 13 秒演示](assets/product/polaris-tasks/quick-command.gif?raw=1) · [快捷键用法](docs/polaris/11-user-guide.md#快捷命令与切换主机)

手机上想找以前的采购清单，打开 **消息**，点放大镜输入「采购清单」，再点 **搜索历史消息**。点一条结果就能回到原文，直接看到标出的关键词。[看 9 秒演示](assets/product/polaris-tasks/find-in-chat.gif?raw=1) · [查找和筛选](docs/polaris/11-user-guide.md#在长消息里找到原文)

## 飞书、微信与手机语音

**默认只收件。** [接入指定飞书会话、飞书任务清单或微信机器人私聊](task-plugin/README.md)后，符合条件的消息和未完成事项进入待办，等待你处理。可以只收带「任务：」「待办：」「TODO:」「/task 」标记的消息，也可以让本地规则识别「请帮我整理周报」等明确请求。普通收件不会回信或自动派发，也不读取个人微信聊天数据库。

**手机回信按渠道单独开启。** 在主机上选「只管待办」，就能在本人和机器人的单聊里用文字或语音管理清单。先发「待办」或「逾期」，核对编号后再发「改期 1 明天」。明确授权本机 Agent 后，还可让中枢选人或找指定 Agent 对话。授权的 Agent 可能使用工具、读写工作区文件。

想安排明天，直接问「明天要做什么？」。如果第 1 条是个人待办，发 `完成 1` 就能勾选。误勾后按回信提示发 `重开 1` 即可恢复。[查看示例](docs/polaris/14-mobile-messaging.md#查明天的安排恢复误勾的待办)。

已授权对话时，发 `有哪些助手`，再按回复中的编号发 `找2号助手 讨论周报`。点名仅用于本条消息。[查看点名规则](docs/polaris/14-mobile-messaging.md#按编号联系助手)。

私聊先回文字。开启语音回复后，主机会把回复文字交给你配置的语音合成服务。飞书可追加语音，微信可追加 MP3 附件。连续对话请在已配对手机的 **任务** 页点顶部的声波图标，点 **开始说话** 才会启用麦克风。

**飞书能收件却没有回信？** 打开「任务 → 收件 → 检查飞书」，查看应用鉴权、收件和单聊核验结果。检查不会发送消息，也不会替你开启回信。[看 8 秒操作动图](assets/product/polaris-tasks/feishu-check.gif?raw=1) · [按提示排查](docs/polaris/14-mobile-messaging.md#检查飞书)

语音收发依赖账号权限和主机的转写、解码能力。微信、语音和实体手机的表现需分别实测。[手机授权、语音设置与常用指令](docs/polaris/14-mobile-messaging.md)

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
