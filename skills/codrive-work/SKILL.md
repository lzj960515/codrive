---
name: codrive-work
description: 为已有 Codrive 项目增加或修改里程碑、任务和后续工作，判断归属、授权与生命周期；仅在长期产品事实变化时更新产品文档。用户要求给现有产品加功能、修改任务定义、追加工作、登记巡检报告与调查任务，或开启下一阶段时使用；包括判断 backlog 能否原地修改，以及为已经开始、审查中、完成或取消的任务选择安全后续路径。
compatibility: Requires Node.js 24+ and a running local Codrive service.
---

# Codrive Work

在现有产品契约上增加或调整工作，保持任务与当前目标、已完成能力和进行中任务一致。巡检交接直接按「登记巡检」办理。

## 工作流

1. 通过项目 ID 读取项目，或先用 `$codrive-control` 查明当前仓库对应项目；读取 `PROJECT.md`、产品事实同步状态、里程碑及现有任务与活动。
2. 区分长期产品事实、阶段目标和具体交付。产品契约只因用途、能力或长期业务约束改变而修改；阶段目标进入里程碑，具体交付进入任务。
3. 从当前对话、产品契约、里程碑和已有决定还原任务产生的背景、具体问题、目标结果，以及已确认做法与选择理由，并确认授权。已确认目标内的调查、必要漏项和实现选择直接推进；新增产品能力、改变既有结果或扩大阶段范围时，带着事实、影响、选项与推荐向用户请求决定。
4. 判断归属与生命周期。完成某个开放里程碑所必需的任务归入它；独立工作保持独立。普通未开始任务能完整承载结果时修改它；已有文档路径的任务直接在原文档调整已授权内容，已开始任务保持登记信息和归属，反馈继续原会话。证据证明任务失效时按既有取消与替代流程处理；仍需调查时保留现场，让里程碑负责人记录受影响任务与调查去向。无关增强保留候选。
5. 需要拆分任务或安排迁移时，读取[任务拆分方法](references/task-slicing.md)。展示本次目标或任务变化及依据；已有授权覆盖的必要分解直接提交，不逐项重复确认。只是查询当前事实时完成查询后继续原工作流。
6. 新增普通任务先按[任务文档写法](references/task-document.md)在主项目仓库的 `docs/tasks/` 写好并读回文档，核对背景、问题、目标、已确认做法及理由和验收能否让接手者理解为何这样做，再使用 `add` 登记相对路径；创建阶段目标使用 `milestone-create`，目标可以先没有任务。修改未开始任务的登记信息或已确认里程碑定义使用 `$codrive-control`；修改已有任务文档正文直接编辑原文件。只有真实产品事实改变时才先编辑 `PROJECT.md`，并在新增工作或任务修改中携带产品变更元数据。
7. 读取服务端回执，报告实际接受的目标或任务及推进状态，完成交接。

## 查询项目

```text
node <skill-directory>/scripts/codrive-work.mjs show <project-id>
```

## 添加任务

普通工作使用独立的计划摘要；产品文档不变时提交：

```json
{
  "decisionSummary": "补齐已确认迁移目标内的消费者",
  "tasks": [
    {
      "title": "迁移遗漏的消费者",
      "taskDocumentPath": "docs/tasks/迁移遗漏的消费者.md",
      "milestoneId": "已存在的开放里程碑 ID"
    }
  ]
}
```

独立任务省略 `milestoneId`。`taskDocumentPath` 相对项目仓库根目录，指向登记前已经写好的任务文档。同时改变长期产品事实时，先保存修改前的 `productFacts.revision` 与 `acceptedDigest`，编辑 `PROJECT.md`，再增加 `productDocumentChange: { expectedRevision, expectedDigest }`。脚本只在提供该对象时读取文件、计算 `documentDigest`；Codrive 在同一次计划变化中验证产品文档并追加任务。纯工作追加仍要求磁盘产品文档与已接受摘要一致。

```text
node <skill-directory>/scripts/codrive-work.mjs add <project-id> --json '<work-json>'
```

## 登记巡检

登记前按[任务文档写法](references/task-document.md)通读已写的标题和首段。先让读者认出产品、功能和用途，再说异常。材料尚缺时写出要查清的问题。每次巡检独立登记本轮发现。只在本轮内归并同一问题，其他日期出现过的问题仍作为新任务。每个独立问题在主项目 `docs/tasks/` 写好并读回一份[任务文档](references/task-document.md)，文件名带计划运行日期，避免覆盖其他任务。

```text
node <skill-directory>/scripts/codrive-work.mjs inspection <project-id> --json '<inspection-json>'
```

```json
{
  "date": "2026-12-21",
  "markdown": "周五到周日发现 4 次订单同步失败，涉及同一笔订单。已登记调查。\n\n周五 1 次，周六 1 次，周日 2 次。其余检查未发现新增异常。",
  "tasks": [
    {
      "title": "调查已履约订单未同步",
      "business": "销售订单",
      "taskDocumentPath": "docs/tasks/2026-12-21-order-sync.md"
    }
  ]
}
```

有业务清单的项目为每项任务填写 `business`，原样使用本轮勾选的一个业务名。跨多项时选择直接发生异常的主业务，其他关联写进任务正文。没有业务清单的项目可以省略该字段。

`date` 是按巡检所在时区计算的计划运行日，覆盖的业务日期分别写进自由格式 `markdown`。没有问题时照常记录报告，`tasks` 传 `[]`。一次提交完整批次，服务标记为 `inspection` 来源，不传 Slack 来源和回复位置，不走普通 `add`。按 `result.date`、`result.markdown`、`result.taskIds` 确认，返回 ID 对应本轮新登记的任务。

登记后结束巡检。新任务在各自的 Codex 主会话先只读调查，用户决定是否修复。无需处理时直接结束调查。

## Slack 来源的普通任务

普通查询、报告和资料整理在当前会话直接完成。用户从 Slack 委派工程工作时，用 `add` 并保留原回复位置。

复用本次报告或已核实的来源与回复位置。来源尚未明确时，用 `$codrive-control` 的 `slack-context` 按当前 `CODEX_THREAD_ID` 核实。命中后将回执中的 `source`、`replyTarget` 原样带入每项任务，同一来源的任务一次提交，重试沿用原批次。服务明确返回未关联或没有执行中的 Slack 输入时，沿普通来源登记，其余查询失败按实际错误处理。频道使用原根消息位置，私信使用原私信位置。项目以后改绑时已有任务保留原回报位置。

## 创建里程碑

为需要持续发现工作并最终验收的阶段创建目标，沿用 `title`、`description`、`acceptanceCriteria`。在 `description` 写清范围、非目标和已有自主授权；验收写可核实结果。已有阶段目标可以没有首批任务，由负责人初始评估补齐。

```text
node <skill-directory>/scripts/codrive-work.mjs milestone-create <project-id> --json '<milestone-json>'
```

把完整对象序列化为单行 JSON，通过唯一的 `--json` 参数提交。脚本只在 Codrive 成功接受命令后输出 `ok: true` 和 `result`，并以退出码 `0` 结束；HTTP 或 JSON 校验失败时以非零状态退出。版本冲突时重新读取当前事实，修订同一项变化。

## 调整未开始任务

普通未开始任务的名称、里程碑归属或文档路径需要调整时，读取 `$codrive-control` 并使用其 `task-update` 命令。已有文档路径的任务需要调整正文时，在主项目目录按[任务文档写法](references/task-document.md)编辑原文件，并读回核对背景、问题、目标、做法理由和验收；下一轮规划、执行和审查会读取当前内容。没有文档路径的历史任务修改结果边界或验收标准时，沿用 `description` 和 `acceptanceCriteria` 的定义修改，也可为未开始任务写好文档后设置路径，转为文档模式。登记信息与长期产品事实同时变化时，在命令中携带 `productDocumentChange`，让 Codrive 用一个规划修订接受两项事实。命令成功后重新读取任务，确认返回的登记信息、任务状态和新规划均来自服务端持久化结果。

已经开始或进入审查的任务保留登记路径与归属，已授权的内容调整写入原任务文档。实现与审查反馈没有改变已确认结果时，在任务详情提供的原开发或审查对话中继续；原目标被新证据推翻时，先查清影响；需要新的业务取舍才请求用户决定。已获授权且事实足以判断的取消或替代直接处理，原因引用事实和已有授权。

## 结果交接

确认实际登记的报告或任务和当前状态，按需提供任务 ID 和已有对话入口。有后续工作时，说明将由 Codrive 创建和调度的独立 Codex 对话继续执行。巡检任务先调查，零异常时仅确认日报已登记。完成交接后结束当前回合。
