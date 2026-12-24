# SQLite 迁移与恢复

[迁移定义](../../src/hub/superagent/migrations.ts) 使用独立的 `sa_migrations` 账本，保留已应用的迁移定义和校验值。版本号只属于任务引擎。

| 版本 | 变更 | 兼容策略 |
| --- | --- | --- |
| v1 | 任务、执行尝试、事件、审批和项目等核心表 | 既有表按原定义维护 |
| v2 | `required_tools_json` | 历史记录默认空工具数组 |
| v3 | `acceptance_criteria`、`user_accepted_at`、按所有者与最近更新时间查询的索引 | 验收要求为 NULL 的历史交付继续沿用原逻辑，空字符串表示启用用户验收且无额外要求 |

清单另存于 `task_plugin_items`、`task_plugin_details`、`task_plugin_offsets` 和 `task_plugin_settings`。这些表由[任务面板](../../src/hub/task-panel/board.ts)在初始化时检查，包含来源、去重键、个人备注、到期时间、修订号、同步位置与识别偏好。渠道密钥另存于主机目录的配置文件。

## 在离线副本上演练

使用停机后取得的完整副本。`DB` 指向隔离副本，`BACKUP` 和 `BEFORE_ROLLBACK` 指向两个全新的备份文件。以下命令中的回退会删除 v3 增加的列与索引。

```bash
node --import tsx scripts/superagent-db.mjs status --db "$DB"
node --import tsx scripts/superagent-db.mjs backup --db "$DB" --out "$BACKUP"
node --import tsx scripts/superagent-db.mjs rollback --db "$DB" --to 2 --backup "$BEFORE_ROLLBACK"
node --import tsx scripts/superagent-db.mjs status --db "$DB"
```

重新迁移只会补建字段。要找回验收要求和时间，请从回退前的完整备份恢复，在隔离目录核对版本、任务数、权限、审批和几条原始记录。`sa_*` 的 JSON 导出只用于检查，不能替代整库备份。独立任务迁移也不会备份主机文件、凭据或设备身份。

[迁移回归](../../tests/superagent-db-script.test.ts) · [兼容场景](10-testing.md)

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
