# 使用指南

## 先记下来

在电脑侧栏或手机底部导航点「任务」。首次配对后就能使用清单，无需先建会话。已连接多台主机时，可以在标题旁切换。

点「添加待办」，输入内容后按回车或点「添加」。中文输入法确认候选词时不会顺带提交任务。按 Shift + Enter 或点日期按钮可展开完整表单。需要一开始就写备注时，也可直接点右上角的「＋」。

- **截止时间**　只填日期表示当天结束前到期。填写具体时间后，其他设备按当地时区显示。点击日期旁的清除按钮可取消期限。今天到期和已经逾期分别标示。快速输入支持「明早九点前」「周五之前」和「1 月 2 日前」。月日按今年或明年最近一次匹配，其他年份请写出完整日期。
- **备注**　可保存背景、链接和个人检查清单。点击条目查看完整内容。只要草稿还在当前页面，切换到其他主机再回来可继续编辑。
- **个人完成**　点击左侧圆圈，或在详情中选择「标记完成」。在「已结束」可以重新打开。移除待处理项目后，清单下方短时提供「撤销」。
- **查找**　按任务、备注、Agent、验收要求或结果搜索。来源和状态筛选可以组合。今天只显示当天到期且尚未结束的事项。

## 让 Agent 接手

选择「编辑」填写可选的验收要求。核对原文、目标主机和 Agent。任务指令会包含验收要求。个人备注、用于排序的日期字段留在任务记录中。正文里写出的时间、链接或材料仍属于指令。

明确由谁执行时，在详情选在线 Agent 并确认派发。需要帮助选人时，点击「交给中枢」。原主机没有在线 Agent 时，待办会留在清单里。点左上角的返回箭头可回到原任务。手动确认模式下，选定执行者后还需在任务中派发。高风险操作按主机规则审批。打开执行会话可以继续追问。

有结果后检查交付物。合格就选「验收通过」。需要返工就选「要求修改」，写清缺少什么并保存，再次决定是否派发。需要另一台主机复核时，填写允许共享的摘要，发送后可以直接打开目标任务。

## 从消息收件

右键或长按一条已完成的普通文字消息，选「加入待办」。详情中的「查看原消息」可返回来源。同一消息重复操作不会新增副本。飞书和微信需要另行授权，详见[收件设置](../../task-plugin/README.md)。

## 从命令行管理

启动任务主机后，在另一个终端进入仓库根目录。下列命令先定位启动器使用的主机目录。如需管理其他主机，请明确指定对应目录并确认已授权本机 CLI。

```bash
TASK_DIR="$(node --input-type=module -e 'import {taskHostDirectory} from "./task-plugin/host-directory.mjs"; console.log(taskHostDirectory())')"
function polaris_tasks() {
  node bin/polaris.mjs superagent "$@" --state-dir "$TASK_DIR" --json
}
polaris_tasks inbox --state todo --page 1
polaris_tasks todo --text "整理访谈材料" --notes "保留分组" --criteria "附三条反馈"
```

在返回中找到 `createdId`。下表的 `ID`、`N` 和 `BOT` 均需换成实际值。普通编辑使用 `item` 返回的 `revision`。每次操作后重新核对最新版。验收与修改使用 `detail` 返回的 `task.version`。

| 操作 | 接在 `polaris_tasks` 后面的参数 |
| --- | --- |
| 查看完整备注 | `item ID` |
| 只修改期限 | `edit ID --revision N --due 2028-03-01` |
| 清除期限 | `edit ID --revision N --due ""` |
| 修改验收要求 | `edit ID --revision N --criteria "附验证步骤"` |
| 勾选或重开 | `check ID --revision N` 或 `reopen ID --revision N` |
| 移除与撤销 | `dismiss ID --revision N --yes`，使用返回的 `dismissed.revision` 执行 `restore ID --revision N` |
| 从会话加入 | `chat --conversation CONVERSATION_ID --message MESSAGE_ID` |
| 选择收件方式 | `capture --mode requests` 或 `capture --mode marked` |
| 核对后指派 | `assign ID --bot BOT --revision N --yes` |
| 查看执行记录 | `detail ID` |
| 验收 | `accept ID --expected-version N` |
| 记录修改要求 | `revise ID --expected-version N --text "请附测试结果"` |

命令行输出可能包含任务和备注。请在可信终端使用。`todo` 使用 UUID 请求标识，提交结果不确定时保留相同正文和 `--request-id` 重试。

[技术报告](../polaris-technical-report.md) · [项目首页](../../README.md)
