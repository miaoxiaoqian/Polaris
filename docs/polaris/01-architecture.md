# 源码结构与数据流

一台主机管理一份清单。桌面、浏览器和命令行共享主机接口。浏览器上的任务选择、未提交草稿、筛选条件和推荐预览只影响当前设备，主机决定可操作的状态。

| 排查问题 | 入口 | 核心责任 |
| --- | --- | --- |
| 清单、勾选、收件和详情 | [TaskPanel](../../client/src/TaskPanel.tsx) · [TaskFields](../../client/src/TaskFields.tsx) | 选择主机，区分个人待办和已委托任务 |
| 日期或备注不一致 | [日期](../../src/task-deadline.ts) · [编辑比较](../../client/src/task-edit.ts) | 全天与具体时刻区分保存，合并未冲突字段 |
| 识别与来源 | [规则](../../src/hub/task-panel/inbox.ts) · [渠道](../../src/hub/task-panel/channels.ts) · [连接管理](../../src/hub/task-panel/plugin.ts) | 先按授权过滤，再解析文字和截止时间，按来源同步 |
| 同一条收件重复出现 | [写入](../../src/hub/task-panel/board.ts) · [列表](../../src/hub/task-panel/list.ts) | 事务去重、首次指派、筛选、分页 |
| 推荐或派发目标异常 | [中枢](../../client/src/SuperAgentWorkspace.tsx) · [提交与重试](../../client/src/superagent-store.ts) | 推荐、提交和连接身份校验 |
| 审批、执行、结果和返工 | [引擎](../../src/hub/superagent/engine.ts) · [详情](../../client/src/PolarisTasks.tsx) | 风险策略、状态变化、投递回执与用户验收 |
| 从会话回到任务 | [任务链接](../../client/src/TaskLinks.tsx) | 主机返回真实的会话与任务关联，避免按标题猜测 |
| 项目记忆和跨机复核 | [上下文](../../client/src/PolarisContext.tsx) | 只插入用户选定的材料，复核摘要发送前再核对目标 |
| 终端管理 | [命令入口](../../src/host-cli/superagent.ts) | 使用相同的已认证 HTTP 接口 |

写入请求先经过[主机路由](../../src/hub/server.ts)的身份检查。需要更改状态时，在写入队列内再次验证会话和所有权。界面不能替代主机权限判断。

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
