# 验证方法

按[项目首页](../../README.md)准备 Node.js 24、依赖和客户端构建。以下命令使用临时数据。浏览器场景需要 Playwright 及可启动的 Chromium，使用本机 Chrome 时将 CHROME 设为可执行文件路径。

```sh
node_modules/.bin/vitest run tests/superagent-*.test.ts client/tests/polaris-tasks.test.ts
node task-plugin/start.mjs --smoke
QA_TWO=1 QA_BENCH=1 node task-plugin/tests/polaris.mjs
NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost npm test -- --maxWorkers=4 --testTimeout=180000 --hookTimeout=25000
```

[浏览器脚本](../../task-plugin/tests/polaris.mjs) 在同一台电脑配对两个隔离主机。检查高风险任务审批前后投递次数、暂停与取消、记忆插入，以及跨机接收端待审且无执行消息。模拟智能体不会调用付费模型。

[返回技术报告](../polaris-technical-report.md)
