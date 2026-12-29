# 源码结构与数据流

一台主机管理一份清单。桌面、浏览器和命令行共享主机接口。浏览器上的任务选择、未提交草稿、筛选条件和推荐预览只影响当前设备，主机决定可操作的状态。

| 排查问题 | 入口 | 核心责任 |
| --- | --- | --- |
| Agent 启动占用 | [选择引擎](../../src/core/engine-factory.ts) · [能力名称](../../src/client-protocol/host-feature-names.ts) · [构建检查](../../scripts/check-standalone-graph.mjs) | 先解析引擎配置，再加载需要的适配器。网关使用共有的消息编号和线路提醒协议，启动检查覆盖主机服务与管理接口的间接依赖 |
| 上下文读数 | [桌面读数](../../client/src/use-usage-readings.ts) · [会话桥接](../../src/runtime/bridge.ts) · [会话存储](../../src/state/session-store.ts) | 桌面分开请求额度与上下文。桥接层按会话共享正在进行的被动查询。存储层在读文件前收集待查的会话键，进入文件锁之前封闭本批。网关在同一条连接上前后核对会话、绑定和工作目录，不写入持久待发队列。引擎返回后再查一次本地绑定 |
| 长时间运行 | [网关状态](../../src/gateway/transport.ts) · [Codex](../../src/codex/app-server-adapter.ts) · [进程输出](../../src/codex/process-text.ts) | 网关最多保留一项排队的状态刷新，写设置时使旧读取失效。Codex 查完工作区搜索配置即释放请求。各引擎只复制需要保留的诊断尾部，避免短字符串占住大块输入 |
| 本机主机启动失败 | [启动进程](../../src/hub/service.ts) · [入口](../../src/index.ts) · [错误码](../../src/runtime/startup-error.ts) · [桌面提示](../../client/src/local-controller-message.ts) | 先核对控制接口，再处理本次启动进程的退出状态。桌面与 CLI 复用同一判定。系统托管服务沿用原有启动规则 |
| 会话搜索耗时 | [主机搜索](../../src/hub/store.ts) · [全文索引](../../src/hub/database.ts) · [合成数据测量](../../scripts/benchmark-hub-search.mjs) | 小范围按行号读取并核对消息 ID，大范围先查全文表。每页读取时复查成员资格和个人删除状态 |
| 编辑计划后的计时器 | [调度器](../../src/runtime/cron-scheduler.ts) · [计划存储](../../src/state/cron-store.ts) | 按计划修订、表达式、时区和计时器状态判断能否复用。执行时重新读取最新版本 |
| 清单、勾选、收件和详情 | [TaskPanel](../../client/src/TaskPanel.tsx) · [TaskFields](../../client/src/TaskFields.tsx) | 选择主机，区分个人待办和已委托任务 |
| 待确认与执行者 | [同一份清单](../../src/hub/task-panel/list.ts) · [名称和编号](../../client/src/bot-references.ts) · [审批与验收](../../client/src/PolarisTasks.tsx) | 先将子任务和验收状态折算到主任务，再筛选与分页。根据主机内完整 ID 区分同名 Agent，界面标签不参与派发 |
| 个人备注中的检查项 | [解析与定位](../../src/task-checklist.ts) · [编辑与勾选](../../client/src/TaskChecklist.tsx) · [按修订号保存](../../src/hub/task-panel/board.ts) | 列表按页给出完成数。桌面、手机和 CLI 按同一版备注的序号勾选，不改主任务状态 |
| 审批、恢复与重试 | [操作面板](../../client/src/PolarisTasks.tsx) · [CLI](../../src/host-cli/superagent.ts) · [执行引擎](../../src/hub/superagent/engine.ts) | 比较用户看到的任务版本。后续派发复用刚保存的版本，再验证当前会话 |
| 取消、回执和复核 | [任务接口](../../src/hub/superagent/routes.ts) · [执行引擎](../../src/hub/superagent/engine.ts) | 取消前校验会话，在同一事务内更新未结束子任务、执行记录和状态日志。回执核对消息与任务版本。独立复核另核对执行者和当前轮次 |
| 后台检查 | [执行引擎](../../src/hub/superagent/engine.ts) · [集成测试](../../tests/superagent-engine.test.ts) | 回执、复核与计划按用户分别翻页。目录检查在数据库事务外执行，每轮共享结果。写入告警前核对用户和任务版本 |
| 停止指定消息 | [执行引擎](../../src/hub/superagent/engine.ts) · [网关](../../src/gateway/service.ts) | 取消事务内撤出未领取的消息，提交后通知队列。已领取的消息按 Agent、会话和消息编号请求停止。仅向仍匹配该消息的已取消任务写入停止回信 |
| 手机选择助手 | [识别点名](../../src/hub/task-panel/mobile-assistants.ts) · [名单有效期](../../src/hub/task-panel/mobile-actions.ts) · [投递检查](../../src/hub/task-panel/mobile-chat.ts) | 名单按当前对话授权生成。按编号联系前核对同一份有序名单，再走已有风险检查。待办编号和助手编号分别解析 |
| 飞书收件检查 | [收件设置](../../client/src/TaskChannels.tsx) · [只读结果](../../src/client-protocol/feishu-check.ts) · [终端入口](../../task-plugin/setup.mjs) | 从当前主机检查鉴权、收件和会话类型。只在用户操作时发起，不派发任务或发送测试消息 |
| 配色或明暗模式不一致 | [外观选项](../../client/src/palettes.ts) · [主题色](../../client/src/porcelain-details.css) · [设置](../../client/src/PreferencesPanel.tsx) | 读取已有选择，为初次使用提供北极星蓝。主题预览与工作区使用同一组颜色 |
| 快捷命令与切换主机 | [目录与动作](../../client/src/HostApp.tsx) · [面板与选择](../../client/src/QuickCommandPalette.tsx) · [主机快捷键](../../client/src/use-desktop-quick-shortcuts.ts) | 结果按类型、主机注册记录和对象 ID 定位，命令按操作名定位。按主机复用[同名编号](../../client/src/bot-references.ts)。切换主机时使用当前界面已有的控件。定时计划交给所选主机的创建表单 |
| 刷新后的本地草稿 | [暂存](../../client/src/task-drafts.ts) · [设备清理](../../client/src/storage.ts) | 按主机、配对设备和用户隔离本标签页的未提交内容，旧回执只能清除对应版本 |
| 日期或备注不一致 | [日期](../../src/task-deadline.ts) · [编辑比较](../../client/src/task-edit.ts) | 全天与具体时刻区分保存，合并未冲突字段 |
| 保存某次简报 | [保存与核对](../../client/src/ScheduleTodoAction.tsx) · [定位原消息](../../src/hub/schedule-answer.ts) · [写入待办](../../src/hub/task-panel/board.ts) | 复用聊天来源的唯一键，标题经本人确认。回复单独存入个人备注。重复提交保留原任务与编辑进度 |
| 识别与来源 | [规则](../../src/hub/task-panel/inbox.ts) · [渠道](../../src/hub/task-panel/channels.ts) · [连接管理](../../src/hub/task-panel/plugin.ts) | 先按授权过滤，再解析文字和截止时间，按来源同步 |
| 私聊收发和手机编号 | [接入](../../src/hub/task-panel/mobile.ts) · [命令](../../src/hub/task-panel/mobile-actions.ts) · [对话](../../src/hub/task-panel/mobile-chat.ts) | 核对授权与最近回信、阻止重复执行、限制回传内容。任务指令先于普通对话处理 |
| 查明天和重开待办 | [日期边界](../../src/task-deadline.ts) · [查询](../../src/hub/task-panel/list.ts) · [写入](../../src/hub/task-panel/board.ts) | 以消息时间找到次日的起止边界。编号绑定对话、页面和任务 ID，按 ID 重读当前任务，核对修订号后沿用个人勾选操作。手机命令查询跳过执行者列表 |
| 授权失效与限流 | [错误分类和等待](../../src/hub/task-panel/channel-retry.ts) · [轮询](../../src/hub/task-panel/channels.ts) · [连接状态](../../src/hub/task-panel/plugin.ts) | 只重读未确认的收件页，保留原同步位置。重试前核对服务要求的等待时间 |
| 私聊格式与附件 | [飞书](../../src/hub/task-panel/feishu-mobile.ts) · [微信](../../src/hub/task-panel/weixin-mobile.ts) | 核对消息与收件人，按授权处理附件，回复上下文只保留在内存 |
| 手机连续对话 | [界面](../../client/src/MobileTalk.tsx) · [录音与播放](../../client/src/mobile-talk-media.ts) · [主机语音](../../src/hub/task-panel/mobile-speech.ts) | 所有者按轮发起，取消时停止录音及播放，语音不可用时保留文字 |
| 分类与多端编辑 | [任务字段](../../client/src/TaskFields.tsx) · [草稿恢复](../../client/src/UnlistedTaskEdits.tsx) | 分类、期限和备注分别比较。任务不在当前清单时保留未提交内容 |
| 同一条收件重复出现 | [写入](../../src/hub/task-panel/board.ts) · [列表](../../src/hub/task-panel/list.ts) | 事务去重、首次指派、筛选、分页 |
| 推荐或派发目标异常 | [中枢](../../client/src/SuperAgentWorkspace.tsx) · [提交与重试](../../client/src/superagent-store.ts) | 推荐、提交和连接身份校验 |
| 审批、执行、结果和返工 | [引擎](../../src/hub/superagent/engine.ts) · [详情](../../client/src/PolarisTasks.tsx) | 风险策略、状态变化、投递回执与用户验收 |
| 从会话回到任务 | [任务链接](../../client/src/TaskLinks.tsx) | 主机返回真实的会话与任务关联，避免按标题猜测 |
| 项目记忆和跨机复核 | [上下文](../../client/src/PolarisContext.tsx) | 只插入用户选定的材料，复核摘要发送前再核对目标 |
| 定时任务与每日简报 | [清单入口](../../client/src/TaskScheduleEntry.tsx) · [表单](../../client/src/ScheduleForm.tsx) · [计划时间](../../src/runtime/cron-timing.ts) | 沿用清单所在主机，核对执行者、时区和接收位置，保存前预览 |
| 定时任务执行 | [写入与回执](../../src/gateway/schedules.ts) · [调度器](../../src/runtime/cron-scheduler.ts) · [执行上下文](../../src/core/cron.ts) | 校验并发修改，按任务时区选择执行时间，排队后重新检查目标 |
| 查看单次结果 | [结果核对](../../src/hub/schedule-answer.ts) · [展开与复制](../../client/src/ScheduleActivity.tsx) | 记录只保存消息引用。读取时核对任务、私聊成员、消息作者和完成状态 |
| 手机简报 | [授权界面](../../client/src/ScheduleBriefs.tsx) · [设置与发送](../../src/hub/task-panel/briefs.ts) · [单聊指令](../../src/hub/task-panel/mobile.ts) | 每个渠道独立授权一条重复计划。飞书主动发送先确认单聊，微信只在用户查询时回信 |
| 星期多选与状态 | [周期识别](../../client/src/schedule-cadence.ts) · [编辑还原](../../client/src/schedule-draft.ts) · [状态与历史](../../client/src/ScheduleActivity.tsx) · [到点刷新](../../client/src/use-schedule-refresh.ts) | 表单和列表共用周期识别规则。按任务时区显示，计划到点后有限次重读，展开时才格式化历史 |
| 单次任务错过时间 | [主机存储](../../src/state/cron-store.ts) · [字段定义](../../src/state/cron-store-schema.ts) | 在同一写入中核对版本、保存错过记录和停用任务。旧回调不向新版本补写错误 |
| 终端管理 | [清单](../../src/host-cli/superagent.ts) · [定时任务](../../src/host-cli/schedules.ts) | 本地预览无需连接主机，实际操作使用相同的已认证 HTTP 接口 |

写入请求先经过[主机路由](../../src/hub/server.ts)的身份检查。需要更改状态时，在写入队列内再次验证会话和所有权。界面不能替代主机权限判断。

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
