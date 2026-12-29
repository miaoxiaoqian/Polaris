# 可复现验证

先按[首页](../../README.md)安装两个目录的依赖并完成构建。测试使用临时数据库、配对身份和合成数据。不要传正式主机目录或真实账号。

## 构建与协议

```bash
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
npm run test:node:task-plugin
node_modules/.bin/vitest run tests/superagent-*.test.ts client/tests/polaris-tasks.test.ts client/tests/task-drafts.test.ts client/tests/task-edit-conflict.test.tsx client/tests/mobile-talk-media.test.ts tests/core-voice.test.ts
node task-plugin/start.mjs --smoke
```

覆盖身份、消息范围、去重、识别开关、日历时间、长备注、并发版本、子任务和风险、回执、返工、迁移及主机 CLI。主机或共享协议更改后重新编译。仓库全量测试使用 `npm test -- --maxWorkers=2 --testTimeout=15000`，包含与任务无关的引擎、网络和客户端用例。

[实例网关用例](../../task-plugin/tests/gateway.test.mjs)由 `npm run test:node:task-plugin` 自动执行。测试在临时目录启动主机和一个模拟 Agent，通过本机 WebSocket 传递任务与回执，不调用真实模型。使用缺失的工作目录模拟执行受阻，核对审批、恢复、两次交付、原会话复用和个人备注、分类隔离。另一用例从配对页连续提问三次，再从微信和飞书的已验证私聊入口各发一次合成消息。五次回复分别回到三个会话，清单保持为空。

### 桌面通知、托盘和安装脚本

按[源码检查工作流](../../.github/workflows/ci.yml)的桌面测试步骤准备隔离目录。下面使用临时测试包，下载并核对锁定版本的 NSIS 插件。安装包编译依赖 `makensis`，解包检查依赖 `7zz` 或 `7z`。如果工具在独立目录，分别把 `MAKENSIS` 和 `SEVENZIP` 设为可执行文件的绝对路径。只测试编译和内容清单，无需运行生成的安装程序。

```bash
export TAROBOT_UPDATER_LAB_ROOT="$(mktemp -d)/electron-contracts.noindex"
export TAROBOT_NSIS_PLUGINS_DIR="$TAROBOT_UPDATER_LAB_ROOT/nsis-plugins"
mkdir -p "$TAROBOT_NSIS_PLUGINS_DIR"
node client/scripts/windows-electron-installer.mjs setup-nsis
node --import tsx --test --test-concurrency=3 client/electron/tests/*.test.mjs client/scripts/electron-notarization.test.mjs client/scripts/windows-electron-installer.test.mjs
```

核对 Linux 收到旧格式通知后，系统标题显示 Polaris，点击后仍指向原主机、会话和消息。再确认屏幕共享托盘在关闭声音后会更新提示。查看测试汇总的跳过数。缺少编译器时，测试会明确跳过安装包编译。缺少解包工具时，即使编译成功也不能证明包内文件齐全。

### 命令行交互的等待条件

执行 `npx vitest run tests/host-cli-tailscale-status.test.ts tests/host-cli-network-command.test.ts` 复测本机连接诊断。测试在临时目录复用固定的模拟程序，只切换返回内容。单独验证超时、非零退出、无效 JSON、超过 256 KiB 的合法 JSON 和缺失命令。检查状态查询使用固定参数，返回值不含节点名、其他设备或登录地址。无需访问真实网络成员。

构建主机后运行 `npx --no-install vitest run tests/relay.test.ts -t "a fresh terminal install"`，再运行整个 [中继测试文件](../../tests/relay.test.ts)。该交互用例要求非 Windows 环境和可用的 `node-pty`，否则记录为跳过。它在临时目录使用模拟 SSH 程序和回环地址，验证读取、选择、取消、退出和写入顺序。每一轮等待下一条提示才发送输入，进程提前退出时立即失败。不要把模拟结果记作真实部署。

### 加入正在保存的共享演示

运行 `npx --no-install vitest run tests/hub-workbench-design-sharing-join-race.test.ts`。[用例](../../tests/hub-workbench-design-sharing-join-race.test.ts)暂扣访客第一次读取的文件，再让作者保存 A。等访客实际处理了这次文件变更通知，才放行旧回复。访客接着请求 A 时，作者再保存 B。两次交错都要发生，加入时读到的文件内容必须是 B。

### 逾期、撤销和跨端编辑

- [主机清单](../../task-plugin/tests/board.test.mjs)核对等于截止时刻和刚过期限的区别，检查超过 300 条时的总数、翻页、已结束项和个人勾选回执。[CLI](../../tests/superagent-cli.test.ts)检查 `--state overdue` 及旧主机不支持时的提示。
- 在根目录分别运行 `TZ=UTC node --import tsx --test task-plugin/tests/board.test.mjs` 和 `TZ=America/Los_Angeles node --import tsx --test task-plugin/tests/board.test.mjs`。查看端固定为洛杉矶。夏令时开始和结束后检查第 300 与 301 条任务，确认主机与查看端在不同或相同时区时排序一致。参见[日期排序测量](09-performance.md#跨时区的日期排序)。
- 运行 `TZ=America/Santiago node --import tsx --test task-plugin/tests/inbox.test.mjs task-plugin/tests/board.test.mjs` 核对午夜调钟。2024 年 4 月 6 日第二次 23:30 的任务先于全天任务到期。9 月 8 日从 01:00 开始，9 日凌晨的任务不计入 8 日。
- [手机命令](../../task-plugin/tests/mobile-actions.test.mjs)覆盖自然说法、跨日延迟、早到和迟到的编号、含多个日期或多个编号的指令。[私聊回信](../../task-plugin/tests/mobile-chat.test.mjs)检查回信丢失后不能再用旧编号。
- [字段冲突](../../client/tests/task-edit-conflict.test.tsx)先在另一端修改备注和分类，再在本端清除分类或填写新分类。分别选择保留本地或另一端的备注。四种组合都应保留新分类和本地期限。

### 备注清单

在根目录运行以下命令。浏览器需要已构建的客户端及可用的 Playwright Chromium。

```bash
npx --no-install vitest run tests/task-checklist.test.ts tests/superagent-cli.test.ts tests/client-screen-request-timeout.test.ts client/tests/task-note.test.ts client/tests/task-edit-conflict.test.tsx
node --import tsx --test task-plugin/tests/checklist-http.test.mjs task-plugin/tests/board.test.mjs
npm run build --prefix client
(cd client && npm run test:e2e -- e2e/task-checklist.spec.ts e2e/schedules.spec.ts e2e/schedule-form.spec.ts --workers=1)
```

- [主机与 CLI](../../task-plugin/tests/checklist-http.test.mjs)覆盖未授权、非所有者、重复提交、任务重排、同名项、跨页定位和长备注截断。另用[命令行](../../tests/superagent-cli.test.ts)先读序号，再勾选和取消。主任务仍是待办。
- [配对浏览器](../../client/e2e/task-checklist.spec.ts)在 390 和 1360 像素宽度验证选区、撤销转换、输入法、长度限制、65 项滚动位置、延迟回执、长备注搜索及旧主机。检查 409 后重新读取，不能把操作套到新插入的行。
- [定时回复](../../client/e2e/schedules.spec.ts)使用临时主机和模拟 Agent，分别返回普通文字和带方框的采购清单。手机先保存、逐项勾选、改名，再查看原消息。每种情形只执行一次、保存一条待办。该结果只覆盖模拟回复和浏览器，不代表真实模型必然按示例排版。

### 待确认与同名 Agent

```bash
node --import tsx --test task-plugin/tests/board.test.mjs task-plugin/tests/mobile-actions.test.mjs task-plugin/tests/mobile-chat.test.mjs
npx --no-install vitest run tests/superagent-cli.test.ts client/tests/polaris-tasks.test.ts
npm run build --prefix client
(cd client && npm run test:e2e -- e2e/task-review.spec.ts e2e/task-assignee.spec.ts e2e/task-cancel.spec.ts --workers=1)
```

1. [主机](../../task-plugin/tests/board.test.mjs)先插入跨页数据。核对首页未显示的主任务也能计入待确认。合并子任务后每个主任务只出现一次。手机投影保持精简。
2. [任务页](../../client/e2e/task-review.spec.ts)分别验证本地筛选与主机分页。组合分类、来源和备注搜索。验收后清除筛选，确认详情没有重新盖住手机清单。另一端更新版本后，原先的审批确认按钮必须失效。
3. [指派](../../client/e2e/task-assignee.spec.ts)在临时主机插入同名、同尾号和独名的模拟 Agent。在配对手机上核对对话对象，在桌面上核对中枢预览。切换所选 Agent 的在线状态，再检查审批前后各执行者的待收消息数量。
4. [消息入口](../../task-plugin/tests/mobile-actions.test.mjs)使用合成文字，覆盖翻页、编号、口语和全角数字。检查待确认查询不含备注或交付正文。编号审批和验收不写入、不转给 Agent。普通提问仍能按原授权对话。

### 跨端审批与派发

运行 `npx --no-install vitest run tests/superagent-engine.test.ts tests/superagent-cli.test.ts tests/superagent-db-script.test.ts`，再运行上方的 `task-review.spec.ts`。

- [引擎测试](../../tests/superagent-engine.test.ts)在新建、审批、恢复和重试保存状态后插入另一次修改，同时更换执行者。新旧 Agent 的收件都应为空。另在恢复和重试的第二次校验时模拟会话失效，确认本次调用不写执行记录。
- [命令行测试](../../tests/superagent-cli.test.ts)使用配对的主机，拿旧版本依次请求审批、派发、暂停、恢复、取消和重试。六次都要被拒绝。用已核对的新版本审批并派发，重复请求不能产生第二条执行消息。
- [浏览器测试](../../client/e2e/task-review.spec.ts)分别模拟点确认前和点确认后的另一端编辑。前者取消旧确认，后者显示版本变化提示和最新内容。两种情况均不增加审批记录和执行消息。
- 取消计划前，暂停一步，同时让另一步在相同毫秒结束。只有暂停的步骤新增取消记录，并写入真实前态和新版本。另让取消前的扫描、旧回执和返工消息延迟到达，检查取消状态、执行次数和消息编号。
- [配对浏览器取消](../../client/e2e/task-cancel.spec.ts)在 390 和 1360 像素宽度分别核对三种结果。未领取的消息只撤出队列。执行端确认和未确认的提示必须不同。模拟事务写入失败时，任务和队列都应还原。
- 在根目录执行 `node --import tsx --test --test-name-pattern="paired cancellation" task-plugin/tests/gateway.test.mjs`。[本机网关测试](../../task-plugin/tests/gateway.test.mjs)在同一会话放入两个模拟执行，配对用户取消其中一条。只有目标的停止信号生效。放行迟到回复后，任务仍为已取消。
- 对复核任务分别模拟缺失、改派给原执行者、旧主机留下的自审结论和上一轮的迟到报告。不得自动通过。配对客户端再用当前版本提交有效的外部报告并重放一次。应只接受首次提交，仍需本人验收。

## 慢速执行环境下的回归

- [Codex 权限测试](../../tests/app-server-adapter.test.ts)等待初始化、恢复会话和开始回合的请求帧，逐步核对授权范围。逐次等待有上限，保留原有权限断言。
- [手机前台推送测试](../../tests/hub-push.test.ts)先确认主机收到前台状态，再核对已抑制的推送。保持连接，模拟最后活动时间已过期。没有配置推送服务时，第二条记录需要同时处于待发送状态且已安排下次尝试。

## Agent 工作进程启动

用 Node.js 24 在仓库根目录运行。[启动脚本](../../scripts/benchmark-worker-startup.mjs)在临时目录初始化网关桥接层，记录实际载入的适配器、耗时、主动回收后的 JavaScript 堆和进程 RSS。每次启动一个新进程，不发送模型请求。对照不同版本时在两边使用相同的脚本和运行时，交替执行并取中位数。构建还会[检查网关的静态依赖](../../scripts/check-standalone-graph.mjs)，同时保留动态导入的模块供打包。

```bash
npm run build
for engine in codex claude pi kimi; do
  node --expose-gc scripts/benchmark-worker-startup.mjs "$engine"
done
```

[对照结果和边界](../polaris-technical-report.md#831-agent-工作进程启动)。使用真实引擎的长测另行授权运行。隔离测试工作区和会话，只发送合成输入。逐次确认回复、会话标签、文件读取和上下文用量。定时采样桌面、主机、网关、测试驱动与引擎子进程，区分进程物理内存占用和 RSS。核对测试结束后进程是否退出。只保留汇总数字。

检查[主机能力名称](../../src/client-protocol/host-feature-names.ts)时，对照新旧版本的 `CAPABILITIES` 和 `SERVER_CAPABILITIES`，包括顺序。原模块应继续导出相同的值。线路提醒需通过[主机监控测试](../../tests/hub-route-monitor.test.ts)和[网关测试](../../tests/gateway-service.test.ts)。在 macOS 上可以在启动脚本输出后、销毁桥接层之前，用 `proc_pid_rusage` 采样测试进程的 `ri_phys_footprint`。[新一轮启动对照](../polaris-technical-report.md#832-多对话刷新与工作进程内存)

## Agent 上下文与常驻内存

在仓库根目录执行。脚本使用临时会话文件、模拟网关和模拟引擎，不读取个人会话，也不向模型发送请求。

```bash
npm run build
node_modules/.bin/vitest run tests/gateway-conversation-cache.test.ts tests/gateway-context-usage.test.ts tests/hub-context-usage-http.test.ts tests/bridge-shared-session.test.ts tests/app-server-adapter.test.ts client/tests/usage-readings-hook.test.tsx
node --expose-gc scripts/benchmark-agent-context.mjs
node --expose-gc scripts/benchmark-agent-context.mjs --soak
node --expose-gc scripts/benchmark-context-batch.mjs
node --expose-gc scripts/benchmark-context-batch.mjs --soak
node_modules/.bin/vitest run tests/session-store.test.ts tests/session-manager.test.ts tests/process-text.test.ts tests/native-search-mcp.test.ts
node_modules/.bin/vitest run tests/gateway-status-coalescing.test.ts tests/gateway-metadata-timeout.test.ts tests/settings-commit-abort.test.ts
```

- [基准脚本](../../scripts/benchmark-agent-context.mjs)预热 1,000 个会话，随后分四组各访问 5,000 个不同会话。记录垃圾回收后的 JavaScript 堆增量和缓存条目数。对比版本时使用同一脚本和 Node.js 版本。[测量结果](../polaris-technical-report.md#830-agent-上下文与常驻内存)
- 长测模式额外运行 30 分钟，每 5 秒一轮，共 360 轮。每轮增加 500 个会话，用 64 个并发请求检查同一绑定，再在查询期间换绑、模拟一次引擎离线并恢复。断言旧读数被丢弃、后续读数成功、在途查询归零，缓存不超过 128 条。每 60 轮记录一次回收后的堆占用。测试不以单次堆大小波动判定通过。
- [多对话脚本](../../scripts/benchmark-context-batch.mjs)使用 5,000 条合成绑定和真实文件锁。先预热，再对末尾的 64 个不同对话并发查询 9 轮。核对每个读数、引擎调用数、文件读取数和整批耗时。对比旧版时也使用这份脚本。长测模式默认运行 30 分钟，可用 `SOAK_SECONDS` 设置秒数。交替模拟同时返回与延迟 0 到 15 毫秒返回。同步返回时每轮应读两次文件，错峰时允许多次复查。
- [会话存储](../../tests/session-store.test.ts)检查旧键、首条匹配、存储隔离、正在读取时加入的新请求和等锁时取消。[会话管理](../../tests/session-manager.test.ts)检查文件损坏与权限拒绝，两种错误保留各自的可修复标记。[桌面读数测试](../../client/tests/usage-readings-hook.test.tsx)检查额度阻塞、快速连续回复和离开视图时的取消行为。
- [网关状态](../../tests/gateway-status-coalescing.test.ts)用 256 个并发请求验证一次上报。挂起配置读取，在返回前完成一次设置写入，旧结果不能上报。持续写入期间连续触发 12 次超时，每次都要释放监听器，写入结束后应能读取最新配置。
- [进程文本](../../tests/process-text.test.ts)检查大块输入和拆开的 UTF-16 字符。[搜索配置](../../tests/native-search-mcp.test.ts)检查同一工作区的并发请求、新禁用的搜索服务和受限分支。涉及凭据的测试只用合成值，日志和线程参数都不写入凭据。
- 超时、停止等待、重新连接和迟到的压缩事件由单元测试覆盖。客户端在两台主机上复用会话和 Agent 编号，验证切换后不会显示旧数字。浏览器用例见[用量显示](../../client/e2e/usage-indicators.spec.ts)。

[主机接口测试](../../tests/hub-context-usage-http.test.ts)使用隔离主机、真实 HTTP 与 WebSocket、模拟引擎。24 次并发查询应触发 48 次在线绑定核验，待发队列写入和额外状态刷新均为零。断开连接，等新连接就绪后再释放旧样本，确认只有新查询能显示数据。另测撤销身份、迟到回包和无成员权限的对话。

## 本机主机启动

在根目录构建后执行。使用临时主机和回环端口，浏览器测试使用模拟的桌面接口。

```bash
npm run build
node_modules/.bin/vitest run tests/desktop-host-reenable.test.ts tests/windows-host-directory.test.ts tests/host-cli-start-migration.test.ts tests/startup-error.test.ts tests/local-host-start.test.ts --maxWorkers=2
cd client
node_modules/.bin/playwright test e2e/welcome-compact.spec.ts e2e/local-host-start.spec.ts e2e/local-host-start-network.spec.ts e2e/startup-failure.spec.ts
```

- [端口冲突和并发启动](../../tests/desktop-host-reenable.test.ts)使用真实子进程。占用端口后检查错误码和停用状态，释放后重试。另一个用例持有实例锁，等竞争进程退出再提供模拟控制接口，验证启动方仍能识别已就绪的主机。
- 核对欢迎页重试保留名称和加入意图，已加入的离线设备仍在网络成员中，独立设备只在未加入列表中。错误提示不得带出原始日志或私人路径。
- 对比耗时可在两个版本分别构建后，执行 `node_modules/.bin/vitest run tests/desktop-host-reenable.test.ts -t 'port in use' --reporter=verbose`。比较该用例的耗时，包含正常启动、停止、冲突和恢复。[测量范围](../polaris-technical-report.md#829-本机主机启动)

## 执行回执与健康检查

在根目录执行 `node_modules/.bin/vitest run tests/superagent*.test.ts`。其中[引擎集成测试](../../tests/superagent-engine.test.ts)在临时 SQLite 主机中模拟投递、目录访问和重启。

- 分别构造 301 条待核对回执、101 条独立复核和 51 个多步计划。验证相同时间戳下的批次边界、切换用户、扫完回到开头，以及原执行尝试数。计划测试只记录进入推进函数的 ID，另用有真实依赖的计划检查合并结果和阻塞状态。
- 用两个用户验证告警隔离。检查目录时取消任务，确认旧结果不会写回。再让执行者离线、补齐投递回执、恢复活动，检查离线、停滞和恢复的顺序。
- 复测[后台开销](../polaris-technical-report.md#828-执行回执与健康检查)时，在引擎初始化后插入同一用户的 1,000 条 pending 和 100 条 running。每条正文用 SQLite 的 `hex(zeroblob(2048))`，时间戳为当前毫秒，使用同一个在线执行者和工作目录。目录检查替身返回成功。对 `inspectHealth` 预热一次，记录接下来 7 次耗时的中位数，并分别统计每轮数据库的 `all`、`get`、`run` 与目录检查次数。回归判断使用调用次数和结果，不依赖耗时阈值。

## 主机调度和会话检索

在仓库根目录执行。使用临时主机和合成消息，避免填写个人主机目录。

```bash
npm run build
node_modules/.bin/vitest run tests/cron-scheduler.test.ts tests/cron-run-once-claim.test.ts tests/hub-search.test.ts
node scripts/benchmark-hub-search.mjs
```

- 定时测试用模拟时钟验证临近触发点的修改。检查其他周期任务的计时器是否保留、实际执行是否读取新内容，以及停用、一次性补发和重试行为。测量刷新开销时用同一会话的 50 条周期计划，逐次修改其中一条并调用 `refresh()`。预热一次后记录 21 次的耗时和 `scheduleJob` 调用次数。
- 搜索脚本的 `scopedPages` 使用 30,000 条较长的合成正文。核对 60、512、513 和 30,000 条范围内的首条结果、页大小和无结果查询。自动化测试检查查询顺序和结果，不按单机耗时判定成败。
- 复测[技术报告](../polaris-technical-report.md#827-主机调度和会话检索)中的短正文对照时，以提交 `171d3fb` 为基线。每条将「早上训练，记得核对采购和饮食计划。」重复六次并附序号，时间戳取序号。比较单会话 30,000 条和另有 60 条的小会话。按相同参数交替调用新旧 `searchPage`，不计前三次预热。日期组取时间戳 1 至 513，单独测三次。核对新旧返回值时还要比较下一页游标。

## 定时任务

在仓库根目录完成构建。先运行只读预览。随后在临时主机和浏览器测试夹具上验证。Playwright 需可用的 Chromium。

```bash
node bin/polaris.mjs schedules preview --from docs/polaris/examples/daily-schedule.json
node bin/polaris.mjs schedules preview --from docs/polaris/examples/weekly-schedule.json
node --import tsx task-plugin/tests/schedule-calendar.mjs
node_modules/.bin/vitest run --maxWorkers=2 --testTimeout=15000 \
  tests/cron*.test.ts tests/core-cron.test.ts \
  tests/gateway-group-schedules.test.ts tests/gateway-schedules.test.ts tests/gateway-briefs.test.ts tests/gateway-service.test.ts \
  tests/client-screen-request-timeout.test.ts \
  tests/group-schedule-registrations.test.ts tests/shared-cron-commands.test.ts \
  tests/client-schedule*.test.ts tests/shared-tool-executor.test.ts tests/bot-dashboard.test.ts \
  tests/host-cli-schedules.test.ts tests/host-cli-agent-bus.test.ts tests/host-cli-entry.test.ts
npm --prefix client run test:e2e -- schedule-form.spec.ts schedule-picker.spec.ts schedules.spec.ts schedules-reconnect.spec.ts creation.spec.ts layout-density.spec.ts iphone-duo.spec.ts
QA_TWO=1 node task-plugin/tests/ui.mjs
node task-plugin/tests/phone.mjs
```

- 预览结果的本地时间为 07:30，时区为 `Asia/Shanghai`。更换设备时区后应指向同一时刻。没有写入主机身份、对话和任务。
- 双主机切换后从「任务」进入定时任务，确认使用清单所在主机。手机上收起窗口后仍能看到原搜索词和未提交的待办。窄屏下检查软键盘遮挡和横竖屏切换。
- 群聊任务勾选确认后粘贴新内容，立刻提交时应没有请求发出。重新确认后只提交一次。点删除但未确认时，从另一台设备更新任务，刷新后检查旧确认已收起。
- 在测试主机按 CLI、手机、桌面的顺序读写同一条记录。核对重放同一请求、复用编号更换内容、跨端版本冲突、归档或失去权限、改期前已排队的回调和预算不足。
- [每日简报示例](11-user-guide.md#每日训练和采购清单)中的食材差额另行手算核对。测试使用模拟模型，无法证明真实模型一定能读取个人计划或正确整理库存。

### 每周计划和执行记录

- [日历遍历](../../task-plugin/tests/schedule-calendar.mjs)另行按需运行。使用 2028 年的每一天，以当地 07:30 为起点，从次日开始逐日查找下一个选中的星期。17 个时区、127 种非空选择、366 个起点，共 790,194 例。用当地日历核对基准时刻，再逐一对比表单预览和主机返回的下次时间。无模型、网络或常驻计时器。
- [周期和草稿](../../tests/client-schedule-draft.test.ts)检查星期清空、保存再编辑、另一台设备改时间和复杂表达式往返。[浏览器](../../client/e2e/schedule-form.spec.ts)在 320 像素宽度下检查可点范围。选群后修改星期必须重新确认。用 Esc 触发一次关闭，选择继续编辑，再模拟手机返回和 Esc，检查第二次取消仍保留草稿。实际表单与列表由[配对主机测试](../../client/e2e/schedules.spec.ts)串起。
- [等待简报](../../client/e2e/schedules.spec.ts)使用单独的临时主机。让手机先看到一次待执行的任务，再启用主机的真实计时器。测试助手暂缓回复，等卡片显示「已启动」后再返回固定文字。观察列表自动更新为「调度完成」，展开只有一条记录，点「结果对话」能读到这条回复。确认执行一次，手机没有对定时任务接口发出写请求。
- [计时器测试](../../tests/cron-scheduler.test.ts)用模拟时钟覆盖提前 30 秒、晚到 60 分钟和超过 60 分钟 1 毫秒。另让两次刷新持有同一旧版本，预期只写一条错过记录、停用一次、通知一次。先改期再运行旧回调时新记录必须逐字段不变。
- 批量复测可用四个调度器实例，各自打开同一临时目录下的 `CronStore`，只接入计数用的执行器和通知函数。先创建 48 条过期 90 分钟的单次任务并保留初始快照，等分为保持原样、改到未来、暂停和删除四组。每个实例将原始快照交给 `scheduleJob` 三轮。等全部记录写入完成，再按任务 ID 对照状态和通知次数。不可对真实任务目录做这项测试。
- [主机协议](../../tests/gateway-schedules.test.ts)先占用单次任务，再模拟结果无法确认、改期和再次启用前的读取。最近十条记录不带历史错误原文或进程身份。使用[命令行测试](../../tests/host-cli-schedules.test.ts)区分摘要和完整内容。让已到期的列表保持原版本，首次查看后最多重读三次。核对提前收到结果会停止重读，发起删除确认时不会调用刷新。
- 在 390 像素宽的手机视口模拟自动读取先收到 503、再收到 408。第三次应显示最新记录并撤下旧记录提示。认证失败或拒绝访问时检查 401、403 各自对应的说明和隐藏的旧列表。限流时检查 429 对应的稍后重试提示。三种情况下把浏览器时钟再向前推进一小时，应无追加请求。手动刷新且恢复权限后重新显示列表。核对全程没有写请求。

### 查看结果与手机简报

- 从「查看结果」[保存一份清单](11-user-guide.md#把这次的清单加入待办)，核对标题、备注与原消息。另一台设备重试后只能有一条。试着改标题、改备注、删除原消息，个人修改仍在。另测普通聊天收件，原文仍不可编辑。
- [表单测试](../../client/e2e/schedule-form.spec.ts)模拟保存超时和不匹配的回执。「重新核对」只发送原消息的读取请求。已保存时显示任务入口，未保存且版本未变时保留标题。旧主机没有此能力时仍可看结果、复制。

- [主机与渠道测试](../../tests/gateway-briefs.test.ts)使用隔离数据库、一个私聊 Bot 和两种模拟渠道。先确认非所有者、不可见计划、错误版本、指定收件人或附加正文均不能开启简报。仅授权飞书还不能自动发送，必须有一次来自该单聊的确认。检查修改计划、更换账号、手动执行、跨日和重复通知。
- [命令行测试](../../tests/host-cli-schedules.test.ts)核对预览与最终请求的一致性。在预览和确认之间切换计划版本，确认没有写入。[手机消息测试](../../task-plugin/tests/feishu-mobile.test.mjs)核对会话类型、收件人与未确认回执。
- [表单与结果](../../client/e2e/schedule-form.spec.ts)在打开记录前不请求正文。切换、收起、失效或删除后，旧响应不得重新显示。核对复制文字、私聊设置、替换提示和首次确认状态。[配对页面](../../client/e2e/schedules.spec.ts)测试删除原消息后已展开的结果消失。另用[请求超时测试](../../tests/client-screen-request-timeout.test.ts)模拟响应正文阻塞。
- 做新旧版本交叉检查时，用上一版的任务列表解析器读取新 Bot 和主机的响应。每条任务仍须通过严格校验。新主机遇到旧 Bot 时保留原列表，无版本依据的计划不能开启简报。

以下命令需先在仓库根目录完成 `npm run build`。它在临时目录中启用回环主机和真实计时器，启动构建后的 CLI，使用固定回复与模拟平台接口。无需配置账号。每分钟执行一轮，可在 3 到 60 之间指定次数，默认 6 次。

```bash
BRIEF_TICKS=12 node task-plugin/tests/brief-soak.mjs
```

第一轮预览的最新结果在第二轮不再可以确认。全程不保存时待办数应为零。停止计时、关闭授权后分别选择最早保留和最新的回复，用 CLI 预览、保存并各重复确认一次。应有两个不同编号，分别对应原文，均处于待处理状态。

[定时简报复测](../../task-plugin/tests/brief-soak.mjs)在第二次自动发送时返回 503。核对该次状态为未确认，后续执行可正常发送。每轮追加五次重复通知、一次微信转写文本查询，分别按最新记录和指定消息 ID 核对同一条结果。跑满 12 轮后，预期自动发送确认 11 次、未确认 1 次、主动查询 12 次、额外发送 0 次。执行历史保留最近 10 条，最早一条已移出的记录不可按消息 ID 取回。结束时关闭两个渠道并移除临时环境。

测试会先让飞书模拟接口连续九次返回同一条确认指令。在启动定时器前应有一次单聊核验和一次确认回信。运行十二轮后，`historyReads` 为 9，`chatChecks` 为 13，覆盖确认消息和每一轮实际发送尝试。超过十轮后还要验证最旧的结果已从最近十条中移出。

## 本机更新与回退

先用[桌面更新测试](../../tests/desktop-update.test.ts)核对主机空闲等待、身份保留和失败恢复。用[主机终端测试](../../tests/host-terminal.test.ts)独立确认设备撤权后的输出拦截和关闭记录。两组都使用临时环境。

```bash
node_modules/.bin/vitest run tests/desktop-update.test.ts tests/desktop-host.test.ts tests/desktop-host-reenable.test.ts tests/host-terminal.test.ts tests/audit-log.test.ts tests/hub-audit-retention.test.ts --maxWorkers=2 --testTimeout=15000
```

打包使用 `npm run pack:standalone`，随后对安装了生产依赖的独立目录运行 `node scripts/verify-standalone-package.mjs <目录>`。[安装校验](../../scripts/verify-standalone-package.mjs)在临时目录加载随包提供的 Claude 历史读取组件，防止开发机上已安装的依赖掩盖缺件。若其间单独执行过 TypeScript 编译，打包前重新运行完整构建。

仅在明确要求本机替换时操作现有安装。核对应用标识、签名、用户目录和运行中的主机归属，切换期间暂留回退副本。等工作结束后按[桌面更新流程](../entrypoint-map.md#macos-app-replacement-and-running-host-compatibility)切换。独立运行的主机不随窗口切换。已停用的主机保持停用。

更新第二台 Mac 时，先完成第一台的真实 Agent 长测。检查回复和文件读取结果、会话绑定、进程数量、内存趋势及退出后残留。核对目标架构、应用标识、签名权限和运行状态。只传已经复测的应用包及必要的校验工具。校验传输摘要和签名后，在目标机独立暂留回退副本并等待空闲。更新后对照该机原来的主机身份、任务、配对、对话、渠道设置和运行状态。两台机器的 Agent 数量可以不同，不能从第一台覆盖第二台的数据目录。

两台设备分别通过验收后，核对应用标识、版本、签名和运行路径，再按[应用副本清理流程](../macos-artifact-retention.md)清理确认过的旧版应用及临时副本。复查每台设备只保留已验证的最新版。用户数据、数据备份和其他应用均不在清理范围内。切换失败时优先恢复原安装。

重新打开后，检查实际加载的前端和主机版本。对照任务、会话与设备的原有标识，确认备注、分类、期限和收件模式保持不变。旧版升级与回退演练使用合成数据，单独记录验证范围。公开报告不写入本机路径、账号、消息或配对信息。

复测「逾期」和撤销时，用 [5cb821b](https://github.com/miaoxiaoqian/Polaris/commit/5cb821baf474d829566d7b62ee82c9cc4896b2d3) 作旧版。分别构建两份主机、命令行和网页，固定一个回环端口、一个临时主机目录和一个浏览器会话。每次切换前关闭上一台测试主机。

1. 用旧 CLI 添加一条已过期的个人待办，写入备注、分类和日期。用 `importPage` 各导入一条飞书和微信样例。新版网页连接旧主机时看不到「逾期」，勾选不会出现缺少版本回执的撤销按钮。新版 CLI 查询逾期会提示升级。
2. 切换到新主机。用原浏览器筛选逾期、勾选并撤销，再通过 CLI 更新备注、分类和日期。用旧 CLI 按同一 ID 读回。让旧网页在新主机勾选并重新打开任务，检查新版 CLI 查询结果先少一条再恢复。
3. 回到旧主机，再切换到新主机。每次先查两个收件来源的同步位置，再重放同一页。保留设备配对、主机身份、全部任务标识与最新字段，主机中始终只有三条任务，执行尝试为零。

## 手机通信与分类

### 点名与助手编号

在根目录运行 `node --import tsx --test task-plugin/tests/mobile-actions.test.mjs task-plugin/tests/mobile-chat.test.mjs`。用例使用临时主机。文字、转写结果、授权名单和助手回复均来自测试数据。

- 在[命令测试](../../task-plugin/tests/mobile-actions.test.mjs)里先查清单，再查助手，两份编号可分别使用。覆盖同名、名称含空格、超长名称、相同尾号、引号、全角数字、中文序号和 20 位名单。重查、断开、授权变化和迟到的名单均不得改投其他人。
- 问「请问有哪些助手？」应直接得到名单。在两条点名之间使用「和」「、找」「；再找」「／」等连接词或标点，应提示一次只指定一位，不自动新建待办。把一位名为「1号助手」的已授权候选人放在第 21 位时，第一行也要提示核对，不能误投。
- 在[收发测试](../../task-plugin/tests/mobile-chat.test.mjs)中固定默认对象为 A，按编号指定 B。模拟语音转写，B 只收到去掉称呼后的正文。再发普通消息，确认回到 A。对同一条入站消息重复投递，B 的执行消息仍只有一份。
- 让文字回信失败，或在配对手机发请求时省略上次已收到的回复标识。后续编号点名要提示重查，不能调用默认对象。需审批的指令仍须回到 Polaris。

### 收件、分类与对话

`npm run test:node:task-plugin` 包含以下隔离场景。只执行手机和分类回归时，先完成上方主机编译，再运行 `node --import tsx --test task-plugin/tests/*mobile*.test.mjs task-plugin/tests/category-http.test.mjs`。

- 在[手机指令测试](../../task-plugin/tests/mobile-actions.test.mjs)中问「看看明天要做什么」，核对全天、零点和次日最后一毫秒。跨日再翻页时若原列表改变，应先刷新。问「明天要做什么菜」仍由对话处理。
- 单独运行 `node --import tsx task-plugin/tests/mobile-calendar.mjs`。[日期测试](../../task-plugin/tests/mobile-calendar.mjs)只改变子进程的时区，枚举本机运行时支持的时区。核对年界、闰日和 2028 年当地时钟调整前后的查询。输出的查询数应为日期样本数的两倍。
- 在[回信测试](../../task-plugin/tests/mobile-chat.test.mjs)中给两个模拟渠道分别发「明天」「完成 1」，再用模拟语音转写重开。检查一次恢复、重复投递、清单回信丢失和另一个会话的编号。对[清单查询](../../task-plugin/tests/board.test.mjs)另测只按 ID 读目标，不返回私人备注和执行者名单。
- [分类与分页](../../task-plugin/tests/category-http.test.mjs)检验缺省、空分类、组合查询、旧数据和越权输入。配合 [CLI 用例](../../tests/superagent-cli.test.ts)核对前后端语义。
- [渠道联调](../../task-plugin/tests/mobile-channels.test.mjs)使用临时配置、真实轮询和注入的本地响应，验证授权更换、单条去重、语音失败与进度范围。
- [任务指令](../../task-plugin/tests/mobile-actions.test.mjs)和[手机回执](../../task-plugin/tests/mobile-chat.test.mjs)检查编号过期、重排、回信丢失、会话隔离、子任务等待、投递取消与重放。带附件的录音测试仅使用格式标记与替身服务。
- [手机对话](../../task-plugin/tests/mobile-talk.mjs)使用真实配对页面与临时主机。浏览器媒体设备、转写和合成由测试替身提供。检查发起、打断、静音、挂断、后台与权限变化，不能据此推断真机音质或第三方服务可用性。

### 飞书收件检查

构建后从仓库根目录运行以下两组测试。前一组使用本地接口和临时数据库，后一组用浏览器配对主机，均无需真实账号。

```bash
node --import tsx --test task-plugin/tests/{feishu-check,feishu-mobile,mobile-channels,mobile-setup,channels,setup}.test.mjs
(cd client && npx playwright test e2e/feishu-check.spec.ts)
```

- [只读检查](../../task-plugin/tests/feishu-check.test.mjs)分别拒绝鉴权、收件和会话信息请求。仅会话核验收到权限错误时提示 `im:chat:read`。失败时不得泄露令牌、账号、原始错误或消息。目录缺失不新建，桌面主机存在歧义时停止，写命令拒绝 `--desktop`。
- 在鉴权、读取历史消息、核验单聊三个阶段分别取消绑定、换绑、换绑后切回。终端应提示配置已更改，不再请求下一步，也不显示旧的通过结果。
- [重复收件](../../task-plugin/tests/mobile-channels.test.mjs)用同一个编号重复返回指令并改变文字。原应用不再次查询或按普通收件导入，另一个应用的同号指令正常处理。新消息核验失败时没有回信或待办，恢复后只处理一次。
- [配对页面](../../client/e2e/feishu-check.spec.ts)分别用 390 像素触屏和 1360 像素桌面。打开页面没有主动检查。手动检查时只读，不改变回信开关。在上次请求返回前切换绑定，结果区清空，旧回执不显示。另用主机接口测试确认权限在收件读取后被撤销时不再请求会话信息。
- 真实账号验证与上述测试分开。经授权后仅核对本人单聊，先按[自检步骤](14-mobile-messaging.md#检查飞书)检查。不保存正文或凭据。需要验证实际回信时另行确认范围，并区分服务端回执、客户端可见和手机通知。

### 三端并发验证

从项目根目录运行一次即可。脚本每 30 轮核对写入、重复请求和权限，最后核对第二页与冲突拦截数。两个私聊使用通过授权检查后的内存消息，配对页面通过真实的本机 HTTP 端点访问。独立的渠道测试验证原始消息过滤。主机响应耗时不含外部平台或模型。

```bash
node --import tsx task-plugin/tests/mobile-workflow.mjs
```

## 浏览器工作流

使用已安装的 Chrome 和客户端的 Playwright 依赖。以下为 macOS 命令。其他环境按实际路径配置 `CHROME`。

```bash
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export PLAYWRIGHT_PACKAGE="$PWD/client/node_modules/playwright"
QA_TWO=1 QA_TODO=1 QA_SHARED=1 QA_LEAD=1 QA_TOUCH=1 QA_CONTENT=1 QA_BENCH=1 QA_SLOW_QUERY=1 QA_ARCHIVE=1 node task-plugin/tests/polaris.mjs
QA_TWO=1 QA_DRAFT=1 QA_INBOX=1 QA_RECOVER=1 QA_BACKOFF=1 node task-plugin/tests/ui.mjs
node task-plugin/tests/phone.mjs
node task-plugin/tests/mobile-talk.mjs
node task-plugin/tests/day-boundary.mjs
```

复测其他浏览器时，用项目自带的 Playwright 安装测试引擎。WebKit 在 macOS 上可能显示[钥匙串权限提示](../client/playwright-keychain-isolation.md)。Firefox 在 macOS 上使用随测试一起清理的临时应用数据目录。

```bash
node client/node_modules/playwright/cli.js install webkit firefox
for browser in webkit firefox
do
  QA_BROWSER="$browser" QA_TWO=1 QA_TODO=1 QA_SHARED=1 QA_LEAD=1 QA_CONTENT=1 QA_ARCHIVE=1 node task-plugin/tests/polaris.mjs
  QA_BROWSER="$browser" node task-plugin/tests/day-boundary.mjs
  QA_BROWSER="$browser" node task-plugin/tests/phone.mjs
done
```

触摸长按注入和输入法协议测试使用 Chromium。手机触屏浏览器测试支持 Chromium、WebKit 和 Firefox。这里只用模拟触屏与本机主机连接。

- `polaris.mjs` 使用真实配对界面和两台隔离主机。覆盖讨论会话复用、审批、派发、暂停、取消、跨机复核和直达目标记录。
- `todo.mjs` 由第一条测试调用。覆盖收件、期限、个人完成、多端编辑冲突、撤销移除、验收、修改、长按或右键菜单使用的消息转换路径，以及 320 至 850 像素等宽度的布局检查。
- `QA_SHARED=1` 暂停第一次保存的回执，返回清单后再次编辑同一条待办。新内容应保留。添加或移除期间切换搜索和详情，检查迟到的回执不会改变焦点。两台配对浏览器同时改期，旧弹窗只能载入最新日期，载入时主机修订号保持不变。再测试不同字段合并和同字段冲突。还会在修改意见未提交时生成第二轮交付，确认旧意见只能在核对后主动沿用。
  - 快速添加未返回时切换分类，检查原标题只保存一份。用备注末尾的词搜索再刷新，验收意见应保留。
  - 故意延迟保存后的详情读取，旧交付不能再操作。模拟另一端改备注后撤销，检查冲突提示和主机实际修订号。
- `QA_ARCHIVE=1` 核对从任务回到已归档的原消息。会话保持归档状态，输入框不可用。
- `QA_CONTENT=1` 模拟长待办的全文读取失败。重试后编辑一项备注，核对多行原文、换行和验收要求。
- `QA_BENCH=1` 额外生成合成记录，检查超出列表预览长度的全角备注、跨页搜索、切换时的读取请求和[性能样本](09-performance.md)。使用 5,000 条任务检查数量简写与原值，再模拟六项均为 `999+` 时的按钮宽度。
- `QA_SLOW_QUERY=1` 在基准数据上延迟一次跨页搜索，等待后台清单自动刷新。原查询应继续完成，只发出一次请求。
- `phone.mjs` 用触屏浏览器从首次配对开始。在没有历史会话和在线 Agent 的情况下，检查 320、375、390 像素下的任务入口，再新建、编辑、刷新、完成并重开一条待办。刷新后可继续新待办和已有任务的未保存修改，不会自动提交。主动丢弃后再次刷新，确认草稿未恢复。模拟竖屏和横屏软键盘，分别保留 260 和 196 像素的可视高度。检查日期和添加按钮、带草稿搜索、点开结果和返回后的内容。另检查圆圈四角是否可点、勾选后是否出现重复对勾、无可用执行者时是否阻止提交，并模拟 Android 返回操作逐层回到任务详情、清单和消息页。
- 触屏测试也检查六个状态按钮、搜索和两个筛选框的点击区域。勾选后直接撤销，核对原来的筛选条件和备注。重开后立即调出横屏键盘搜索，结果仍要能点开，收起键盘后可继续撤销。
- `ui.mjs` 验证草稿、弱网重试、恢复、收件和执行者离线或移除时的指派保护。长备注重新加载时已选的执行者不能被自动替换。`day-boundary.mjs` 对照上海与洛杉矶两个浏览器时区。默认推进测试页时间，设置 `QA_LIVE_DAY=1` 后等待真实的上海零点。分别检查「今天」和「逾期」的可见行与数量。
- 可选的 `QA_OUT` 应指向仓库外的独立输出目录。失败截图可能含配对信息，分享前必须检查。

## 搜索历史消息与未读列表

先按本页开头构建项目。所有浏览器测试均使用临时主机和合成消息。以下命令在根目录运行。

```bash
npm --prefix client run test:e2e -- e2e/search.spec.ts e2e/adhd-search.spec.ts e2e/message-focus.spec.ts e2e/deletion-result-sync.spec.ts
npm --prefix client run test:e2e -- e2e/unread-badge.spec.ts e2e/group-unread-target.spec.ts e2e/sidebar-unread-filter.spec.ts e2e/sidebar-host-scope.spec.ts
npm --prefix client run test:e2e -- e2e/brand-wordmark.spec.ts e2e/message-context-menu.spec.ts
```

1. 用 320 像素宽的英文大字号和 480 像素宽的中文界面查找历史消息。首条结果在屏幕上半部开始。筛选收起时输入、提交与展开入口均至少 44 像素高。展开后日期和 Bot 选择器不越界。
2. 选择 Bot、起始日期、结束日期和「含附件」。收起后计数为 4，原列表不动。点 **搜索** 更新结果。从手机消息首页发起新的搜索时，旧条件清空。
3. 搜索「采购清单」，只编辑关键词而不提交，打开那条包含 90 项明细的长回复。原词的两处匹配都要高亮，第一处在可视区内。复制首段得到完整纯文本。手动滚动再追加回复，位置变化不超过 2 像素。删除命中消息后，检查对应的高亮范围已清除。
4. 在分屏中用快捷键打开搜索，按 Esc 返回，再用指针操作一次。键盘和强制颜色模式下应能辨认焦点，鼠标关闭后不留键盘焦点标记。Chromium 通过浏览器调试接口输入拼音，其余引擎使用组合输入事件验证未提交的拼音不会提前筛选。
5. 新版桌面折叠有未读消息的主机。选 **未读** 时能看到匹配对话，切回 **全部** 恢复原来的折叠状态。经典桌面从主机下拉框选单台主机，结果只包含该主机。两种布局均保留全局未读总数。
6. 关闭聊天搜索并在下一次绘制前转到侧栏查找框，输入「没有这个会话」。核对查找框收到完整关键词，聊天输入框没有新增文字。首次连接的历史同步可能调整行序，按标题选择会话并确认页头后再测试草稿。
7. 运行 `npm --prefix client run test:e2e -- e2e/search.spec.ts --grep "dense matches"`。手机宽度下使用 500 段文字，桌面宽度下将同样内容连成一段。查「鸡蛋」，先核对第一项，再直接滚到最后一项，调整窗口宽度并返回开头。当前项应有高亮，远端的项不应占用绘制范围。删除消息后不再有标记。

**高亮性能复测。** 在 WebKit 的 390 × 800 窗口中，给上述分段样本的每个「鸡蛋」前加上 🍳，新建临时主机并重新搜索。点击前启动 `requestAnimationFrame` 采样。在结果按钮的 `click` 事件记下起点，用 `MutationObserver` 记录首次出现 `.focused-message .message-blocks` 的时间。逐帧检查 `CSS.highlights.get("conversation-search-match")?.size`，第一次大于零时停止采样。记录点击至正文出现、点击至首次检测到高亮，以及采样期间相邻帧的最大间隔。保持数据和窗口一致，分别重复 5 次，以中位数比较。另在固定高度的可滚动代码块中跳到中段、放大字号，再核对可见文字。时间只作对照，自动化验收以原文、位置和清理结果为准。

浏览器测试不代表系统输入法或实体手机验收。详见[搜索与定位的技术记录](../polaris-technical-report.md#824-从搜索结果定位到原文)和[密集匹配的测量](../polaris-technical-report.md#826-一条回复里的大量匹配)。

## 快捷命令与切换主机

在完成客户端构建的项目根目录运行下列浏览器检查。

```bash
npm --prefix client run test:e2e -- e2e/quick-command.spec.ts e2e/keyboard-shortcuts.spec.ts e2e/keyboard.spec.ts
npm --prefix client run test:e2e -- e2e/desktop-modern-layout.spec.ts e2e/sidebar-layout.spec.ts e2e/host-source-badges.spec.ts e2e/model-brands.spec.ts
npm --prefix client run test:e2e -- e2e/sidebar-resize.spec.ts e2e/multiple-hosts.spec.ts e2e/settings-language.spec.ts e2e/startup.spec.ts
npm --prefix client run test:e2e -- e2e/host-workspace.spec.ts e2e/mobile-host-filter.spec.ts
npm --prefix client run test:e2e -- e2e/schedules.spec.ts --grep "quick schedule"
```

1. 用两个同名助手分别创建「秋季计划」和「冬季计划」。选中后一行，再向这行发一条模拟回复让它排到首行。回车仍打开原对话。归档当前选项后回车不跳转，重新选择后才可进入。按名称和编号搜索时，核对结果、对话标题旁的编号和实际助手。
2. 搜索 `>待办`。中文输入法正在选字时回车不执行，Tab 切到清除按钮后按回车只清空。用 Esc 退出后检查原草稿和焦点。切换到英文或日文，检查操作译名、原对话标题、深色模式和自定义新建对话快捷键。
3. 测试两个临时主机使用相同的 Bot 名称和 ID。用 `＞定时` 打开新建表单。单主机直接核对运行位置，双主机先选执行位置。第一台继续编辑后确认放弃，两边都没有新增计划或对话。在第二台保存一次性示例，只有它有一条记录和一个结果对话。测试完毕关闭本地调度器并清理临时目录。
4. 分别检查现代界面工作区菜单和经典侧栏选择器。经典布局的列表模式、来源标记和分组测试要先通过设置切换布局。用模拟的 Android 横屏软键盘验证普通和大字号的长群名、工具栏两端可达性，以及断线后继续编辑、重连后只发一条的行为。真实设备、桌面原生菜单和输入法仍需单独实测。
5. 两台主机使用相同的对话和消息 ID。第一台上传附件时切到第二台，检查两边的草稿和附件。明确移除第一台后，从设备和设置界面返回聊天，再从第二台发送原草稿。模拟 Windows 桌面时先检查搜索框旁的快捷键已更新，再触发按键。

## 插件查找、工具来源和通知

在装好根目录和客户端依赖的临时检出目录执行。官方目录测试会用到固定版本的画布包。准备包需要访问上游代码库与包源，构建脚本会校验版本、许可和校验和。先构建主机，再构建插件和客户端，确保开发服务器也能读到生成的致谢文件。

```bash
npm run build
node scripts/build-infinite-canvas-plugin.mjs
npm --prefix client run build
npm --prefix client run test:e2e -- e2e/capability-groups.spec.ts e2e/capabilities.spec.ts e2e/capability-help.spec.ts e2e/capability-help-lifecycle.spec.ts e2e/capability-recovery.spec.ts
npm --prefix client run test:e2e -- e2e/official-plugin-catalog.spec.ts e2e/plugins.spec.ts e2e/plugins-follow-device.spec.ts e2e/plugin-side-panel-session.spec.ts e2e/local-plugin-file.spec.ts
npm --prefix client run test:e2e -- e2e/notification-readiness.spec.ts e2e/notification-design.spec.ts e2e/unifiedpush-native.spec.ts e2e/system-push-native.spec.ts
npm --prefix client run test:e2e -- e2e/desktop-notifications.spec.ts e2e/host-push.spec.ts e2e/settings-notifications.spec.ts
```

1. 搜索 `Polaris` 和带空格、大小写混合的写法，核对官方目录结果和原有安装状态。用第三方和本地插件作对照，确认发布者没有被改写。检查离线缓存、手动更新、回退及无效包被拒绝。
2. 为同一 Bot 准备两个来源的同名工具。用 `Polaris / Pi` 搜索，展开并预览检查请求，核对原始配置来源。关闭预览后不应新增聊天消息。再检查另一来源的同名工具仍能单独找到。
3. 用两台临时主机发出对话 ID、消息 ID 都相同的模拟通知。检查点击目标、确认回执、删除、断线和免打扰。关闭预览后，核对默认标题及锁屏摘要，正文不能泄露。检查经典侧栏与现代工作区两种布局。
4. 在隔离配置下登记 CLI 设备，修改设备名后重新连接。核对设备 ID、配对记录和自定义名称。分别查看新旧 CLI 启动入口的帮助。桌面回调、推送提供方和手机系统在这些用例中由本地测试替身提供，真实投递需要单独确认。

## 配色和侧栏

```bash
npm --prefix client run test:e2e -- e2e/palettes.spec.ts e2e/retired-palettes.spec.ts e2e/theme-font-size.spec.ts e2e/porcelain-details.spec.ts
npm --prefix client run test:e2e -- e2e/inline-report-palette.spec.ts e2e/widget-theme-contrast.spec.ts e2e/desktop-modern-layout.spec.ts e2e/sidebar-resize.spec.ts
```

检查新设备默认值、旧偏好迁移、主题预览、明暗切换和刷新后的首帧。核对每套配色的图表系列是否可区分，以及图表和小组件在明暗背景上的对比度。手机视口检查长名称和单选按钮是否重叠。桌面分别检查侧栏展开、收起、拖动、键盘调节、跨主机切换和滚到底部后的可读性。

## 首次打开与恢复

在客户端安装 Playwright 对应的 Chromium 后，从仓库根目录执行。

```bash
npm --prefix client run test:e2e -- e2e/startup.spec.ts e2e/settings-language.spec.ts
npm --prefix client run test:e2e -- e2e/startup-failure.spec.ts e2e/connection-notice.spec.ts e2e/desktop-migration-startup.spec.ts
npm --prefix client run test:e2e -- 'e2e/pairing.*\.spec\.ts$'
npm --prefix client run test:e2e -- e2e/task-assignee.spec.ts e2e/task-cancel.spec.ts e2e/task-checklist.spec.ts e2e/task-list-navigation.spec.ts e2e/task-review.spec.ts
```

检查空白浏览器首次加载的脚本范围、两个标签页的并发配对、已批准设备的恢复、离线资源、语言切换和刷新。配对测试只使用临时主机。

1. 在页面脚本运行前监听 `securitypolicyviolation`。确认主机仍返回 `script-src 'self'`，5 次首次加载均不触发违规。脚本体积按解码后的字节数计算，单次应小于 700,000 字节。
2. 在同一窗口依次导入仅 Cloudflare、两种中转和仅 VPS 的模拟邀请。核对线路名称和域名，最后仍需手动点下一步。保存线路时检查保存回执，避免把侧栏或线路诊断的状态提示误当结果。
3. 临时主机断开后，先模拟错误的主机身份，检查分屏中没有重复的异常提醒。移除模拟响应，推进测试页时钟跨过最长 60 秒的重试间隔，等实际的下一次健康探测，再检查普通断线原因。实测重试耗时要保留真实时钟。
4. 桌面首次连接页在浅色 390 和 1180 像素宽、深色 320×568 和 844×390 下分别核对图标、名称和操作按钮。触屏任务页在 812×375 和 844×390 下还要勾选备注并返回清单。侧栏占用宽度后，详情可能独占面板，也可能和列表并排。
5. 在「待确认」下保留默认筛选，分别核对「全部分类」和「全部来源」。不能只检查容器有没有出现横向滚动条。原生下拉菜单可能在容器内截短文字。扣除左右内边距后，两个控件都应留出至少 4 个当前字号的宽度。再选择「工作」和「手动」，核对结果与清除筛选。

### 对照测量

```bash
QA_SAMPLES=6 node task-plugin/tests/startup.mjs
QA_SAMPLES=6 QA_LIMITED=1 node task-plugin/tests/startup.mjs
```

默认测试中文、英文和日文。第二条仅用中文和 Chromium，在浏览器中设置 80 毫秒延迟，下载速率 8 Mbps，上传速率 2 Mbps。可另设 `QA_REFERENCE_DIST` 指向自己构建并信任的另一份 `client/dist` 目录。脚本逐轮交换两个构建的测试顺序，输出单次记录和各版本中位数。主机在配对码可见后立即批准，每次应只有一项设备申请。[指标定义](09-performance.md)

## 读取与回信时断线

从项目根目录运行[本机 HTTP 断线测试](../../task-plugin/tests/channel-disconnect.mjs)，约需 20 秒。脚本只监听回环地址的随机端口，使用合成消息和临时数据库。

```bash
node --import tsx task-plugin/tests/channel-disconnect.mjs
```

测试服务先截断收件响应，再让微信轮询等待 12 秒。飞书在第二页更换令牌，清单按限流窗口等待 7 秒。服务端接到回信后主动断开，主机无法确认回信结果。预期四条不同任务各写入一次，回信请求只有一次，页面状态提示核对，自动派发为零。最后的 `replyConfirmed: false` 对应测试刻意丢失的回执。

## 持续运行

```bash
SOAK_SECONDS=1800 SOAK_INTERVAL=5 node --expose-gc --import tsx task-plugin/tests/soak.mjs
CHANNEL_MODE=clean SOAK_SECONDS=1800 node --expose-gc --import tsx task-plugin/tests/channel-soak.mjs
CHANNEL_MODE=recovery SOAK_SECONDS=1800 node --expose-gc --import tsx task-plugin/tests/channel-soak.mjs
```

第一条命令在[独立主机](../../task-plugin/tests/soak.mjs)上重复导入同一条消息、保存备注、设置或清除截止时间，再走两种处理流程。调高持续时间前先确认测试机可保持唤醒。测试不连接外部账号或付费模型。

- 每轮都勾选两条同名检查项中的第二条，再用旧修订号提交相同操作。对照完整备注，第一条保持未勾选。成功勾选次数 `marked` 和收到 HTTP 409 的次数 `staleRejected` 都应等于轮数 `cycles`。后者另计，不纳入成功请求数 `requests`、成功写入数 `writes` 或延迟统计。
- 第一轮起每隔五轮，从两个同名 Agent 中指定一位。审批前不投递，审批后只有指定的 Agent 收到一条指令，且不带个人备注。「待确认」在审批前和模拟交付后各显示同一项，验收后归零。结束时 `sent` 和 `accepted` 应相等。
- 其余轮次依次完成、重开、再完成。两种流程结束后都要复核清单勾选状态，检查收件条数、会话续期、延迟及内存。

后两条命令在独立数据库中运行同一个[收件脚本](../../task-plugin/tests/channel-soak.mjs)，都不连接外部平台。

- `clean` 正常收件，不注入错误。即使接口把相同记录返回两次，也只应写入一次。
- `recovery` 是默认模式。脚本先保留原消息，再模拟飞书令牌失效、飞书清单限流和微信服务中断。下次请求必须沿用原同步位置。飞书要带新令牌，限流请求要等满指定窗口。恢复后重新交付原来的那一页。
- 脚本使用真实计时，每次生成的消息总数可能不同。以每组各自的预期记录为准。两组都按来源和原始 ID 核对 SQLite 中的来源、日期和说明，检查消息过滤和执行次数。

跨日复测沿用上面三条命令，改为 `SOAK_SECONDS=1860`，在所选时区的午夜前约 30 分钟启动。只给测试进程指定时区。报告第 8.2 节使用 `TZ=America/St_Johns`，第 8.4 节使用 `TZ=America/Los_Angeles`。语音另行核验。可在[指令测试](../../task-plugin/tests/mobile-actions.test.mjs)中重现发送日和补收日不同的情况。实时时钟下的复测在零点前保留两条带「明天」的语音样例，模拟首次读取失败，恢复后对照发送日、期限、回信次数和执行记录。

第 8.4 节的浏览器对照使用 `day-boundary.mjs` 的临时副本。参考日按当年 12 月洛杉矶的 UTC 偏移量计算，两页分别使用 `America/Los_Angeles` 和 `America/Adak`。阿达克 2027 年 3 月 14 日 03:30 对应 12:30 UTC。脚本中默认的上海、洛杉矶组合仍可独立复测同一跨日行为。

**如何读结果**　以进程退出码为 0 且最后一行 `phase` 为 `complete` 为准。运行中的 `pendingRecovery` 表示还在等待的记录。

| 字段 | 通过条件 |
| --- | --- |
| `injectedFaults`、`recovered` | 前者为脚本主动模拟的次数。正常组均为 0，恢复组每个来源都要覆盖且最终两者相等 |
| `received`、`expected` | 实际收到的不同记录数等于该组预期数 |
| `unexpectedErrors`、`pendingRecovery`、`missing`、`duplicates`、`dispatched` | 完成时意外错误、未恢复、遗漏、重复和自动派发均为 0 |

[接口测试](../../task-plugin/tests/channels.test.mjs)单独核对重试上限、超大响应、读取中断和时间窗口。[面板测试](../../task-plugin/tests/board.test.mjs)让一次面板读取跨过飞书消息和清单的重试。清单恢复后，此次响应应同时带回成功同步时间和「已连接」。消息持续失效时应单独提示「需重新授权」，不写入成功时间。

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
