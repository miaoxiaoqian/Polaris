# SQLite 迁移与恢复

[迁移定义](../../src/hub/superagent/migrations.ts) 使用独立的 `sa_migrations` 账本。v2 为任务增加 `required_tools_json`，旧行默认 `[]`。保留 v1 定义，避免已有数据库的迁移校验发生变化。

仅在停机后的离线测试副本上演练。将 DB 指向副本，BACKUP 与 NEW_BACKUP 使用两个不同且尚不存在的路径。

```sh
node --import tsx scripts/superagent-db.mjs status --db "$DB"
node --import tsx scripts/superagent-db.mjs backup --db "$DB" --out "$BACKUP"
node --import tsx scripts/superagent-db.mjs rollback --db "$DB" --to 1 --backup "$NEW_BACKUP"
node --import tsx scripts/superagent-db.mjs status --db "$DB"
```

回退会删除 v2 工具约束字段。重新迁移只能重建空字段。恢复时另复制完整备份到隔离目录，核对迁移版本、任务数量和工具约束，再决定是否使用。

[返回技术报告](../polaris-technical-report.md)
