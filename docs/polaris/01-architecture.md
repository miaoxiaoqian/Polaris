# 架构与数据流

工作台负责收集意图、展示候选并向选定主机提交请求。主机负责鉴权、保存任务、判断风险和投递。智能体会话保存执行过程，操作员通过关联会话核验交付。

| 要排查的问题 | 首先查看 |
| --- | --- |
| 推荐或选项不符合预期 | [任务输入](../../client/src/SuperAgentWorkspace.tsx) 和 [本地记录](../../client/src/superagent-store.ts) |
| 列表和详情不同步 | [看板](../../client/src/PolarisTasks.tsx) 和 [主机接口](../../src/hub/superagent/routes.ts) |
| 审批后没有执行 | [任务引擎](../../src/hub/superagent/engine.ts) 的审批范围、目标资格和投递记录 |
| 项目或跨机复核 | [上下文控件](../../client/src/PolarisContext.tsx) 中选择的主机及实际发送字段 |

一个主机对应一份任务账本。多主机工作台汇总各连接的结果。断开一台主机后，应先恢复连接检查原任务，避免在另一台重复提交。

[返回技术报告](../polaris-technical-report.md)
