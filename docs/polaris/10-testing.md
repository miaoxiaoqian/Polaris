# 可复现验证

先按[首页](../../README.md)安装两个目录的依赖并完成构建。测试使用临时数据库、配对身份和合成数据。不要传正式主机目录或真实账号。

## 构建与协议

```bash
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
npm run test:node:task-plugin
node_modules/.bin/vitest run tests/superagent-*.test.ts client/tests/polaris-tasks.test.ts
node task-plugin/start.mjs --smoke
```

覆盖身份、消息范围、去重、识别开关、日历时间、长备注、并发版本、子任务和风险、回执、返工、迁移及主机 CLI。主机或共享协议更改后重新编译。仓库全量测试使用 `npm test -- --maxWorkers=2 --testTimeout=15000`，包含与任务无关的引擎、网络和客户端用例。

[实例网关用例](../../task-plugin/tests/gateway.test.mjs)由 `npm run test:node:task-plugin` 自动执行。测试在临时目录启动主机和一个模拟 Agent，通过本机 WebSocket 传递任务与回执，不调用真实模型。使用缺失的工作目录模拟执行受阻，核对审批、恢复、两次交付、原会话复用和备注隔离。

## 浏览器工作流

使用已安装的 Chrome 和客户端的 Playwright 依赖。以下为 macOS 命令。其他环境按实际路径配置 `CHROME`。

```bash
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export PLAYWRIGHT_PACKAGE="$PWD/client/node_modules/playwright"
QA_TWO=1 QA_TODO=1 QA_SHARED=1 QA_LEAD=1 QA_TOUCH=1 QA_CONTENT=1 QA_BENCH=1 QA_SLOW_QUERY=1 node task-plugin/tests/polaris.mjs
QA_TWO=1 QA_DRAFT=1 QA_INBOX=1 QA_RECOVER=1 QA_BACKOFF=1 node task-plugin/tests/ui.mjs
node task-plugin/tests/phone.mjs
node task-plugin/tests/day-boundary.mjs
```

复测其他浏览器时，用项目自带的 Playwright 安装测试引擎。WebKit 在 macOS 上可能显示[钥匙串权限提示](../client/playwright-keychain-isolation.md)。Firefox 在 macOS 上使用随测试一起清理的临时应用数据目录。

```bash
node client/node_modules/playwright/cli.js install webkit firefox
for browser in webkit firefox
do
  QA_BROWSER="$browser" QA_TWO=1 QA_TODO=1 QA_SHARED=1 QA_LEAD=1 QA_CONTENT=1 node task-plugin/tests/polaris.mjs
  QA_BROWSER="$browser" node task-plugin/tests/day-boundary.mjs
done
QA_BROWSER=webkit node task-plugin/tests/phone.mjs
```

触摸长按注入和输入法协议测试使用 Chromium。手机触屏浏览器测试支持 Chromium 和 WebKit。这里只用模拟触屏与本机主机连接。

- `polaris.mjs` 使用真实配对界面和两台隔离主机。覆盖讨论会话复用、审批、派发、暂停、取消、跨机复核和直达目标记录。
- `todo.mjs` 由第一条测试调用。覆盖收件、期限、个人完成、多端编辑冲突、撤销移除、验收、修改、长按或右键菜单使用的消息转换路径，以及 320 至 850 像素等宽度的布局检查。
- `QA_CONTENT=1` 模拟长待办的全文读取失败。重试后编辑一项备注，核对多行原文、换行和验收要求。
- `QA_BENCH=1` 额外生成合成记录，检查跨页搜索、切换时的读取请求和[性能样本](09-performance.md)。
- `QA_SLOW_QUERY=1` 在基准数据上延迟一次跨页搜索，等待后台清单自动刷新。原查询应继续完成，只发出一次请求。
- `phone.mjs` 用触屏浏览器从首次配对开始。在没有历史会话和在线 Agent 的情况下，检查 320、375、390 像素下的任务入口，再新建、编辑、刷新、完成并重开一条待办。验证无可用执行者时不提交，模拟 Android 返回操作逐层回到任务详情、清单和消息页。
- `ui.mjs` 验证草稿、弱网重试、恢复和收件。`day-boundary.mjs` 对照上海与洛杉矶两个浏览器时区。默认推进测试页时间，设置 `QA_LIVE_DAY=1` 后等待真实的上海零点。
- 可选的 `QA_OUT` 应指向仓库外的独立输出目录。失败截图可能含配对信息，分享前必须检查。

## 持续运行

```bash
SOAK_SECONDS=1800 SOAK_INTERVAL=30 node --expose-gc --import tsx task-plugin/tests/soak.mjs
SOAK_SECONDS=1800 node --expose-gc --import tsx task-plugin/tests/channel-soak.mjs
```

第一项用独立主机重复导入消息、保存备注、勾选和重开，抽取部分任务经过审批与模拟交付后验收。观察计数、会话续期、延迟及内存。调高持续时间前确认测试机可保持唤醒。应用的真实外部账号与付费模型均不参与这条测试。

第二项向三个渠道的轮询器传入本地模拟请求函数。定期返回令牌失效、限流和服务错误。对照 SQLite 检查发送人、日期和说明、来源标识、遗漏及重复，最后核对执行次数为零。脚本不连接飞书或微信服务器。

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
