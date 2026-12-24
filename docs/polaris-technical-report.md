# Polaris 技术报告

## 当前实现

用户在工作台提交任务，主机保存任务、核验审批并投递到智能体会话。默认路径只需核对目标并批准。项目记忆、任务拆分和复核均由用户选择。跨机复核只传递填写的摘要和来源标识，接收端等待审核。

本轮减少了列表重复读取的正文和结果。1,000 条模拟任务中，最近 300 条的 JSON 从 1,178,714 字节降到 56,413 字节。同机双主机浏览器测试通过，真实模型和实体机跨网测试仍待进行。

- [架构与数据流](polaris/01-architecture.md) · [下一轮验收计划](polaris/02-development-plan.md) · [工作台交互](polaris/03-superagent.md)
- [任务生命周期](polaris/04-task-engine.md) · [分工与复核](polaris/05-multi-agent.md) · [跨主机复核](polaris/06-multi-host.md)
- [审批与权限](polaris/07-security.md) · [SQLite 迁移与恢复](polaris/08-database.md) · [任务列表性能](polaris/09-performance.md) · [验证方法](polaris/10-testing.md)
- [第一次使用](polaris/11-user-guide.md) · [本轮变更](polaris/12-changelog.md) · [已知限制](polaris/13-known-issues.md)

---

## 历史分析与复现实验

以下章节记录早期版本的问题和当时的改造建议。原有代码位置、风险行为与实验脚本仅适用于基线。复现时请在独立工作目录检出 `b6fd454`。当前版本请使用上方验证方法。

[项目首页](../README.md) · [浏览器操作指南](client/web-client.zh-CN.md) · [分析基线 b6fd454](https://github.com/miaoxiaoqian/Polaris/tree/b6fd454)

**评估范围**　桌面端 SuperAgent 中枢、主机任务面板、消息投递和浏览器构建。下文区分代码行为、本地实验和建议目标。测试在 macOS arm64、Node.js 24.24.0 环境完成，复用了本机已安装的项目依赖。未使用真实模型账号，未在两台实体设备上做端到端测试。

## 1. 结论与实施顺序

Polaris 已能将多台主机上的会话放到一个工作台里，按任务内容推荐执行者，并让用户在派发前改选目标。**优先要解决的是派发是否经过授权、重试是否重复执行，以及用户能否据回执判断交付。** 新增更多路由规则可以排在这三件事之后。

| 优先级 | 可观察的问题 | 建议改动 | 验收依据 |
| --- | --- | --- | --- |
| P0 | 高风险工单在自动模式下仍会发送 | 将风险判断接入审批流程，并由主机校验授权 | 未批准时不创建执行会话，不向智能体发送消息 |
| P0 | 创建会话后若发送失败，重试会生成新标识 | 保存派发意图并在主机去重 | 断网后重复提交同一请求，只产生一份工作 |
| P1 | 候选智能体离线也可能排名第一 | 先过滤不可执行目标，再按专长排序 | 离线、只读和同名候选分别有明确结果 |
| P1 | 客户端工单与主机执行结果缺少统一标识 | 建立工单到消息、回执和交付物的关联 | 能区分排队、受理、执行、待复核和已确认 |
| P1 | 测试运行器与品牌断言造成持续集成失败 | 分开运行两类测试，更新可见名称断言 | 两套测试都被执行，任何一套失败均阻止合并 |
| P2 | 主界面加载了较大的脚本，实际首屏代价未知 | 采集浏览器网络和交互时间，再按功能拆包 | 用同一环境下的冷启动和重复访问数据验收 |

## 2. 一条任务如何流转

例如，用户在一台电脑上提出「修复导出按钮」，随后想让另一台电脑复核。第一步是选择执行者，第二步是把可复查的内容交给审阅者。两个步骤应分别记录主机、工作目录、输入版本与结果。当前中枢可以分别发起这两次请求，第二次的材料仍由用户提供。

```mermaid
flowchart TD
    A[桌面工作台] --> B[SuperAgent 中枢]
    A --> C[任务面板]
    B --> D[规则推荐与人工选择]
    D --> E[本地工单和操作记录]
    E --> F[目标主机连接]
    F --> G[创建会话]
    G --> H[消息发件箱]
    H --> I[主机会话与智能体]
    C --> J[主机任务表]
    J --> K[事务内创建会话和首条消息]
    K --> I
    I --> L[会话活动与回复]
    L --> B
    L --> M[任务面板回执核对]
    M --> J
```

### 两条路径的关键差异

| 维度 | SuperAgent 中枢 | 任务面板 |
| --- | --- | --- |
| 输入 | 自由文本、目标覆盖和派发模式 | 手动任务或渠道导入 |
| 数据归属 | 当前客户端的 `localStorage` | 主机 SQLite，按所有者读取 |
| 建立执行上下文 | 客户端依次请求创建会话、发送首条消息 | 主机事务内创建会话、写消息、更新任务关联 |
| 如何判断进度 | 结合工单和会话活动推断 | 查询投递状态与对应回复，调用 `settlement` |
| 故障恢复重点 | 跨请求中断、缓存丢失、跨窗口并发 | 收件重复、游标一致性、结果核对 |

[应用入口](../client/src/App.tsx#L3051)在中枢可见时提供主机列表，没有多主机上下文时使用当前连接。[工作台](../client/src/SuperAgentWorkspace.tsx#L169)用主机 ID 和会话 ID 关联工单，按待答、运行、失败、归档和未读等信号展示状态。列表还会展示没有关联工单但需要处理的会话。**列表里的会话数量不能直接用作自动派发任务数。**

[任务面板](../src/hub/task-panel/board.ts#L118)按所有者、来源、范围及外部 ID 去重。`importPage` 在同一事务内插入任务和更新收件游标。`act` 检查候选智能体并建立执行记录。`reconcile` 结合投递记录、回复指向和作者判断结果。这些实现可以为中枢的恢复机制提供参照，但两套记录当前没有自动合并。

## 3. 路由与权限

### 3.1 如何选人

[路由函数](../client/src/superagent-store.ts#L297)先排除已删除的智能体。匹配顺序为显式指令、复核、复杂开发、办公、代码、调研、默认调度与候选回退。用户还可以在界面覆盖推荐目标。以下结果基于模拟主机和预设名称。

| 输入或条件 | 实测结果 | 对使用者的影响 |
| --- | --- | --- |
| 没有候选者 | 无推荐 | 需要先配置智能体 |
| `修复按钮` | Mini 上的 Codex CLI | 名称与任务关键词共同影响选择 |
| `@hermes 修复按钮` | Hermes | 显式指令优先 |
| `跨机复核` | MacBook 上的 Neon | 只选择审阅者，未同步文件 |
| `删除` | 高风险 | 风险已识别，仍需检查派发模式 |
| 1,600 个英文字母后追加「删除」 | 低风险 | 风险词位于采样窗口外 |
| Mini 的 Codex CLI 离线，其他主机的 Codex 在线 | 仍选 Mini | 专项规则的离线回退早于其他规则的在线候选 |

这里的 1,600 是 JavaScript 字符串切片使用的 UTF-16 代码单元数。完整任务原文仍会发送。将采样范围扩大只能改善部分漏判，**执行权限仍应由主机依据具体操作判定**。例如「不要删除」同样含有风险词，文本匹配也可能误报。

### 3.2 审批在哪里生效

[提交处理](../client/src/SuperAgentWorkspace.tsx#L292)使用 `forceDispatch || sa.mode === "auto"` 决定是否尝试派发。观察模式可选择待审或直接派发。暂停模式收录工单，不会取消先前已发出的请求。风险等级和 `reviewRecommended` 当前只参与提示。一个目标智能体之后能否继续拆分任务，取决于它自己的实现和配置。

[派发函数](../client/src/superagent-store.ts#L399)检查目标主机、连接状态、只读属性和智能体是否存在。[连接层](../client/src/connection.ts#L1877)另有设备配对、撤销、网络授权、消息长度与结构校验。这些检查有各自的职责。现场测试应分别验证“可以连接这台主机”和“获准执行这项操作”。

**建议的审批规则**：在发送前统一校验自动、直接和手动批准三个入口。批准记录绑定用户、主机、智能体、任务内容版本与有效期。用户改派或编辑内容时让原批准失效。若执行过程中出现高影响工具调用，主机还应在调用前再次确认实际操作范围。把失败理由展示给用户，避免静默改投其他主机。

## 4. 投递可靠性与数据保留

### 4.1 为什么同一张工单可能出现两个会话

1. 客户端生成 `clientActionId` 并请求创建单聊，主机返回会话 A。
2. 客户端用新的 `clientMsgId` 发送任务。若这一步抛错，错误分支记录原因，成功分支中的会话关联尚未写入工单。
3. 用户再次批准，当前函数重新生成创建标识。模拟实验观察到两次不同的创建请求。真实主机是否收到第一条消息取决于中断时点，不能据此断言任务已经执行两遍。

`HubConnection.send` 对带 ID 的消息先写发件箱，再尝试刷新。工单变为 `dispatched` 只能说明客户端调用返回。主机已受理、模型正在运行、结果已验证应使用不同证据。

**建议实现**：首次提交时持久保存完整请求 ID，重试沿用相同 ID。主机在事务内为“所有者 + 请求 ID”保存唯一映射，重复请求返回原会话与消息标识。优先复用连接层的发件箱和主机已有的回执查询。外部工具若已发生副作用而回执丢失，将状态标为“待核实”，避免自动重放。

| 故障注入点 | 恢复动作 | 必须验证的结果 |
| --- | --- | --- |
| 创建前离线 | 保留草稿，恢复后再确认 | 主机没有空会话 |
| 创建成功、发送失败 | 找回同一会话，重试同一消息 | 一个会话、一条任务消息 |
| 发送成功、回执迟到 | 先查状态，再决定是否重试 | 无重复执行，迟到回执能归位 |
| 两个窗口同时批准 | 主机原子去重 | 两个窗口显示相同的执行标识 |
| 复核主机无法读取代码 | 提示补充可访问的提交或差异 | 复核保持待处理，不显示已验收 |

### 4.2 本地保存的限制

[工单存储](../client/src/superagent-store.ts#L61)使用 `polaris.superagent.v1`，默认观察模式。每次写入会将工单和日志分别截断到 120 条、200 条。工单包含原文，日志可能包含标题。写入失败时异常被忽略，跨窗口通过存储事件刷新。较旧的待审工单也可能被截断。

建议将未结工单与历史记录分开，给存储失败提供可见提示，按账号和主机隔离索引。只在必要位置保留原文，允许按工单清除内容。跨设备同步前先确定可见范围与保留期。验收时连续创建 121 条未结工单、模拟配额耗尽、切换账号并重载页面，逐项确认用户能找回自己的任务且无法看到其他账号的数据。

## 5. 构建和验证记录

| 检查 | 结果 | 证据范围 |
| --- | --- | --- |
| 主机 TypeScript 编译 | 通过 | `tsconfig.app.json` 对应的入口依赖 |
| 浏览器生产构建 | 通过，有分包警告 | 6,242 个模块完成转换，翻译键和 634 项致谢记录通过检查 |
| 任务模块 Node 测试 | 15 项通过 | 收件、回执、配置、访问控制等，见[测试目录](../task-plugin/tests) |
| 隔离主机冒烟测试 | 通过 | 启动、控制器登记、生成浏览器邀请、首页 200、匿名访问任务接口 401 |
| 4 个 Vitest 文件 | 62 项通过，4 项失败 | 两个主机派发文件通过，路由诊断和资源状态各有两条界面名称断言失败 |
| 路由与失败重试实验 | 下方断言全部复现 | 使用内存模拟，未向真实主机派发 |
| 实体双机、真实模型、签名安装包 | 未验证 | 不据此推断生产可用性或交付成功率 |

### 5.1 持续集成为什么失败

[基线源码检查](https://github.com/miaoxiaoqian/Polaris/actions/runs/51542927947)显示 1,051 个测试文件通过，7 个失败，其中 5 个插件文件由 `node:test` 注册，Vitest 报告没有找到测试套件。另两个文件中共 4 条断言仍然期待旧的界面名称。上表中的本机抽测独立于这次远端运行。

1. 在根 Vitest 配置中精确区分 `task-plugin/tests/*.test.mjs`，并在同一个必跑工作流中新增 Node 测试步骤。先编译主机，否则 [config.mjs](../task-plugin/config.mjs) 引用的渠道模块尚未生成，本机曾因此出现 14 项通过、1 项失败。
2. 更新[连接诊断测试](../client/tests/route-diagnostics.test.ts)与[资源提示测试](../client/tests/workspace-read-status.test.tsx)的可见品牌预期，保留语言、故障类型、CPU 和内存数值断言。避免用宽泛匹配隐藏文案回归。
3. 重新跑完整源码检查，分别报告两套运行器的用例总数。另有一条[独立的 macOS 工作流失败记录](https://github.com/miaoxiaoqian/Polaris/actions/runs/51542921122)，当前证据不足以确定原因，需单独核对配置和运行注释。

在[首页](../README.md)完成依赖安装后，可在仓库根目录复查。最后一条命令在分析基线上预期出现上述四条断言失败。

```bash
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
node --import tsx --test task-plugin/tests/*.test.mjs
node task-plugin/start.mjs --smoke
npm test -- --maxWorkers=2 tests/hub-dispatch-cross-host.test.ts tests/hub-dispatch-auth.test.ts client/tests/route-diagnostics.test.ts client/tests/workspace-read-status.test.tsx
```

### 5.2 路由与重试的最小复现

以下命令适用于 Node.js 24.24.0 和支持 here-document 的终端。它直接导入项目函数并模拟连接。部分断言刻意记录现有缺陷，修复后应同步修改预期。

```bash
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { analyzeSuperAgentTask as route, dispatchSuperAgentTicket as send }
  from './client/src/superagent-store.ts'

const host = (name, agent, online = true) => ({
  id: name, name, bots: [{ id: agent, name: agent, online }],
  connection: { state: { status: 'online' } }
})
const mini = host('Mini', 'Codex CLI')
const book = host('MacBook', 'Neon')
const pool = [mini, book, host('Other', 'Hermes')]
assert.equal(route('修复按钮', []), undefined)
assert.equal(route('修复按钮', pool).targetBotName, 'Codex CLI')
assert.equal(route('@hermes 修复按钮', pool).targetBotName, 'Hermes')
assert.equal(route('跨机复核', pool).targetBotName, 'Neon')
assert.equal(route('删除', pool).risk, 'high')
assert.equal(route('a'.repeat(1600) + '删除', pool).risk, 'low')
assert.equal(route('修复按钮', [
  host('Mini', 'Codex CLI', false), host('Other', 'Codex')
]).targetHostName, 'Mini')
const ticket = { id: 'demo', prompt: '测试', decision: route('测试', [mini]) }
mini.connection.isReadOnly = true
await assert.rejects(send(ticket, [mini]), /只读/)
mini.connection.isReadOnly = false
const ids = new Set()
mini.connection.createConversation = async frame => {
  ids.add(frame.clientActionId)
  return { id: String(ids.size) }
}
mini.connection.send = async () => { throw Error('mock failure') }
for (let i = 0; i < 2; i++) await assert.rejects(send(ticket, [mini]), /mock failure/)
assert.equal(ids.size, 2)
console.log('Routing and retry checks complete')
JS
```

## 6. 客户端性能

对本机构建的 `client/dist/assets` 下 JavaScript 文件按原始字节数排序，用 Node 的 `gzipSync` 默认参数估算传输体积。文件名中的内容哈希已省略。

| 文件前缀 | 原始字节 | gzip 字节 |
| --- | ---: | ---: |
| `chunk-EIO257PC` | 1,821,007 | 735,618 |
| `i18n` | 1,583,951 | 475,340 |
| `index` | 1,430,517 | 438,288 |
| `acknowledgements` | 1,238,661 | 139,167 |

首页 HTML 直接引用 `index`。上表其余文件是否在首屏加载需要观察网络请求，不能把四项相加当作首屏流量。建议先记录冷启动时脚本请求、主线程解析时间和从打开页面到可输入的时间，再决定是否按语言和功能拆包。致谢内容应保持完整且可离线查看。

中枢构造会话列表时遍历各主机的会话，并在循环内查找智能体。若一个主机有 C 个会话、B 个智能体，最坏情况下这部分查找随 C × B 增长。可以先按主机建立智能体 ID 索引，将这一部分降到 C + B。排序、渲染和状态订阅开销仍要单独测量。

建议固定设备与浏览器版本，分别用 100、1,000、5,000 个模拟会话做 30 次切换。记录中位数、P95、峰值内存和筛选结果。初步验收目标为 1,000 个会话下中枢切换 P95 低于 200 毫秒，且状态排序和未读数与优化前一致。该数字是拟定目标，尚无实测基线。

## 7. 建议的交付顺序

1. **恢复可信的测试结果。** 分离测试运行器，修正界面断言，将上面的路由样例加入自动化回归。先确认失败能被准确定位。
2. **收紧派发和重试。** 增加高风险审批、目标再校验和稳定请求 ID。用第 4 节故障表验收，再开放自动模式的扩大使用。
3. **补齐跨机复核。** 为每次复核保存来源提交、审阅者、可读取的材料、结论和时间。准备两台独立主机，分别测试权限不足、版本不一致和成功审阅。
4. **用实测决定性能改动。** 对照网络瀑布图和渲染分析，先处理影响最大的模块。每次只改变一个变量并保存对照数据。

验收时应单列任务受理率、唯一执行率和人工验收通过率。分母分别为有效派发请求数、被重试的逻辑任务数和已提交验收的任务数。样本量为零时标注无数据。这样可以避免把“消息送达”统计成“任务完成”。
