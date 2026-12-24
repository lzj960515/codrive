# Milestones and continuous planning

This page defines stage goals, evidence-driven planning, persistent conversations, and completion. It applies within one Codrive project; cross-project goals and independent milestone cancellation, archive, or reopening are outside this model.

## Ownership

`PROJECT.md` 维护当前产品能力和长期规则。里程碑以 `title`、`description` 和 `acceptanceCriteria` 定义阶段目标、范围与验收。普通任务负责具体交付；新任务以 `taskDocumentPath` 指向仓库内的当前文档，历史任务继续读取原描述和验收条件。任务可以归属同项目的一个里程碑，也可以独立存在。

A milestone has `active | done` business status, a separate definition version, planning revisions, a persistent conversation, and its current planning execution. Waiting for a decision, waiting for tasks, and evaluating are execution or activity facts, not extra milestone status values. Current interpretation is reconstructed from typed activities in the existing event log. Discovery, assessment, resolution, and plans do not have separate entity stores.

See [Product facts lifecycle](./product-facts.md) for document acceptance and startup migration. Adding work uses its own decision summary; an unchanged product contract needs no edit or product revision.

## Planning and delivery

Registration accepts tasks, milestones, or both, with at least one source of work. A milestone with no tasks triggers initial assessment. Its owner checks current evidence and produces enough work to begin; later evidence can add, amend, cancel, or replace work within the accepted goal. Project `replan` refreshes planning for active milestones as well as project selection, allowing an initial assessment whose conversation creation failed to run again through normal scheduling eligibility.

Project selection decides which eligible tasks can start across all milestones and independent work. Milestone assessment decides what is still needed. One automatic planning turn per project coordinates both roles; assessment does not consume an ordinary task slot. Selection still requires capacity. New facts trigger planning; free capacity alone does not repeatedly invoke AI.

The coordinator alternates selection and assessment so that discoveries do not indefinitely displace executable work. Reports capture the input revision they processed. Evidence arriving during a turn remains pending, while target or task-version conflicts require rereading before applying the affected plan. Final completion requires a current target and evidence baseline.

Every concrete delivery follows ordinary Work, independent Review, and Integration/completion judgment. Investigation and actual verification are ordinary tasks when they require substantial work. An owner may perform small read-only checks directly. A code-free delivery preserves its evidence contract and does not invent a Git commit.

## Discoveries and decisions

`task.report_discovery` records a stable request ID, current task attempt, summary, evidence, and affected tasks. It is non-terminal and does not consume the current task report opportunity. Review `findings` continue to mean actionable delivery blockers.

Assessment starts for an initial goal, changed goal/task definitions or product facts, explicit discoveries, user decisions, and manual replanning. A member task reaching `done` or `cancelled` requests assessment only when an unresolved resolution lists it in `waitForTaskIds`, or every member task has ended. Historical resolved waits have no effect. Work and Review transitions, local blockers, input requests, scheduled waits, and retries stay within the task lifecycle; cross-task implications use `task.report_discovery`. Cancellations applied by the owner's accepted plan request another turn only when an unresolved prerequisite still references those cancelled tasks after the plan's resolutions are applied.

The owner reads both explicit discoveries and valid stage reports when assessment runs; retaining a report as evidence does not itself request assessment. It distinguishes facts from hypotheses, checks missing consumers and failed premises, and records a disposition. Two sources can refer to the same investigation or business question without creating duplicate tasks. Idempotency handles retried requests; AI handles semantic duplication with source references.

A `milestone.report` carries execution and report opportunity identity, definition and planning versions, an outcome, and optional evidence and plan. Outcomes are `progress`, `needs_input`, `blocked`, and `completed`. Plans contain task additions, optimistic unstarted-task updates, justified cancellations, and resolutions. New tasks have keys local to that report; resolutions may reference those keys or existing IDs, and accepted records persist resolved task IDs.

A resolution references the activities it addresses and describes why. It may contain a question, `affectedTaskIds`, and `waitForTaskIds`. Unresolved activities project into questions and task restrictions. An answer does not itself prove required delivery: when the user chooses to migrate a consumer, the same accepted plan resolves the scope question while retaining affected deletion tasks and their wait for the new migration task. No independent hold entity is needed.

Requests to the user concern new scope, changed business results, data semantics, or permissions. Already accepted goals authorize necessary investigation, omitted work, and implementation decisions. A questionable premise is investigated before asking the user to decide a fact.

Waiting for the user ends that evaluation turn, not the owner's responsibility. New evidence can start another turn in the same conversation, extend the current question, or resolve it. Multiple sources share one current question. A late answer to a superseded question is checked against the current state before it can influence the plan. Unrelated work and investigations needed to answer the question remain eligible.

## Restricting work already in progress

Persist the affecting activity before interrupting an in-flight task. Dispatch, retry and recovery check unresolved restrictions. Confirmed interruption preserves the original task, attempt, conversation, candidate, and checkpoint while releasing task capacity. An unconfirmed interruption retains its actual occupancy and exposes the failure; neither interruption nor cancellation reverses completed external operations.

证据解决相关活动后，原任务按项目容量重新调度。仍有效的任务保留登记信息并结合当前决定继续；有文档路径时，恢复回合读取原文件的最新内容。失效的交付按现有取消流程处理，必要时创建替代任务。已开始任务的登记路径与里程碑归属保持稳定。

## Replying to a current decision

任务登记时先交代用户原本要完成什么和观察到的异常。调查阶段再核实原用途、现有承诺与实际影响。写作时有 `writing-for-humans` 就读取并应用，缺少该技能时遵循 `codrive-task` 内置写法。待决定时看板读取 `question`，普通结论取自 `summary`。两者都需要让首次接手的人读懂。用户追问后仍需决定时，在同一任务更新完整提问，保留历史活动。

普通任务看板在当前问题下展示 AI 根据具体业务提出的行动，首选项标为推荐。点击后按选项原文回复。其他意见可直接输入，也可以进入对应的 Codex 会话。开放问题仅提供输入框。历史活动沿用原始文字。
`decision.reply` carries
`scope`, the owner `id`, the current `reportOpportunityId`, and `message`.
The serialized workflow validates that the decision is still current and its
previous turn has ended, then applies the existing scheduling and model rules.
A task keeps its attempt and action with a new report opportunity; planning and
assessment start a new attempt in their existing conversation. Historical or
superseded questions do not offer this action. Failed sends retain the original
waiting state and the draft. Successful sends continue in the same conversation.

Codrive unsubscribes after a managed turn actually completes, fails, or is
interrupted. Its own App Server uses `thread_unload_delay_secs=0`; per-conversation
operations wait for `thread/closed` before resuming and starting the next turn.
A failed start also releases the subscription when a fresh snapshot confirms an
idle conversation. Submitting a report alone does not release an active turn.
Codex App 仍可能持有独立的写入锁。主会话回复会[暂存至原会话可用](#主会话回复与并发)，其他问题保留原有的冲突提示。

## Completion and conversations

All member tasks reaching terminal states triggers assessment, not automatic milestone completion. The owner checks each acceptance criterion against effective reviewed evidence, unresolved sources and questions, and the reasons for cancellation or replacement. Missing deployment, migration, or runtime evidence creates an ordinary verification task. Completion preserves its definition/evidence baseline and stops automatic evaluation; a new goal is subsequent work.

| Role | Persistent conversation in the project repository |
| --- | --- |
| Project selection | `[调度] <project name>`, referenced by `planningThreadId` |
| Milestone assessment | `[里程碑] <milestone title>`, referenced by `threadId` |
| Work | Existing task work conversation |
| Independent Review | Existing `[review] <task title>` conversation |

All conversations are visible in the current project. Each turn rereads authoritative context. Automatic dispatch checks for an already active role conversation, including a user-started reply, and accepts plans through serialized identity/version validation. After a milestone reaches `done`, replies in its persistent conversation remain historical discussion outside the planning execution lifecycle, preserving completion and leaving the project's planning slot available. Model routing, retries, report opportunities, and recovery reuse planning execution mechanisms.

Context reads preserve the identity of an active planning execution. Live `turn/started` notifications adopt user replies; context synchronization of an inactive owner requires an active thread with exactly one in-progress turn. Historical or ambiguous snapshots cannot replace a dispatched execution or erase its accepted report. An accepted milestone assessment remains effective if its turn is interrupted: recovery settles that execution and only schedules another assessment when a newer planning revision exists.

The four managed Skills remain the entry points: Forge registers product goals, Work adds or revises authorized work, Task routes selection/assessment/task stages, and Control reads current progress and applies confirmed controls. Detailed AI judgment lives in `codrive-task/references/planning.md`; this page owns the product lifecycle.


## 巡检任务

项目可在仓库的 `docs/inspection-scope.md` 列出可选业务。二级标题划分组，每行用 `- [x] **业务名** 说明` 或 `- [ ] **业务名** 说明`，业务名全文件唯一。没有清单的项目沿用原界面。

在巡检页打开「巡检范围」，按业务勾选并保存。页面通过 `/api/projects/:projectId/inspection-scope` 读取清单，提交所选业务名和读取时的内容摘要。服务按登记的仓库路径定位文件，只替换复选框标记。若清单已更新，重新加载后再选。

定时巡检技能在每轮开始时读取该项目的清单，筛选本轮检查对象和待登记问题。保存范围不改写日报、既有任务或运行中的巡检。清单属于项目文件，保存后由本地工作副本直接使用，Codrive 不提交 Git。

### 巡检计划

项目在 `.agents/skills/` 中提供一个名称以 `-daily-inspection` 结尾的技能后，巡检页显示「巡检计划」。在这里勾选星期、设置上海时间并保存。启停立即生效，暂停只影响之后的定时巡检。已有任务和日报保持原状。归档和取消的项目只读，暂停调度的项目暂不启动巡检。

本机 `config.json` 的 `inspectionSchedules` 按项目 ID 保存启停、星期、时间和最近启动日期。新项目初始暂停。Codrive 在计划分钟内启动独立 Codex 主会话，采用项目的模型设置，未覆盖时沿用全局配置。当天已经启动或已有日报时不再启动。服务需要在计划时间运行，错过的计划不补跑。接管已有 Codex 原生计划时须暂停原计划。

每次从上一排定日期查到昨天，逐日统计。例如只勾周一、周四，周四查周一到周三，周一查上周四到周日。暂停期间不累积待补任务。

### 巡检记录

每轮用 `codrive-work inspection` 调用 `project.record_inspection`，一次提交计划日期 `date`、报告正文 `markdown` 和本轮任务 `tasks`。服务把报告和本轮新建的任务 ID 写入项目事件 `project.inspection_recorded`。报告可以没有任务。来源为 `inspection`，使用日期作为同批请求的标识，不带 Slack 回执。不同日期的发现各自建单，旧任务保留原始来源。

巡检登记可以为每项任务提供一个 `business` 业务名。它随巡检来源保存在 `source.business`，列表在状态旁显示登记时的名称。后来调整巡检范围时，以前的标签保持原样。未提供名称时不显示标签。业务名不参与去重或调度。

打开项目的 **巡检** 页，按日期查阅报告和本轮发现。列表使用原任务的当前状态，待决定项排在前面。正文和问题由 AI 使用 Markdown 说明原业务需求、实际影响、建议及本次授权的边界。可直接输入回复或打开 Codex 主会话。原任务活动保留技术证据。独立审查另有对话。

巡检问题保留 Codex 最终答复的段落、表格和例子。输入框上方的「按你的建议来」「举例说明」按原话回复当前任务。已有草稿时，两项快捷回复暂时禁用。历史问题中的选项仍可在原文中阅读。AI 结合本轮建议理解回复，按钮本身不触发授权或部署。

Codrive 发起巡检主会话时会在提示中说明本轮接收对话。当前回合成功完成、未提交其他结果时，服务按线程和回合读取非空最终答复，沿用 `needs_input` 和 `question` 保存原文。已提交的报告优先。读不到答复时沿用补报告流程。服务重连和静默恢复也核对执行、回合和已有报告。桌面端直接接手的回合仍由任务技能提交提问。其他阶段和非巡检任务的汇报方式不变。

1. 主会话 `work` 先只读调查。不需处理时用 `no_action` 结束。值得修复时说明问题，取得用户同意后直接实现。
2. 代码改动用 `needs_review` 送审。独立 `review` 会话按本轮候选审查，退回和通过都交回主会话。没有代码改动时可以直接完成，必要时也可主动送审。
3. 主会话根据授权合入、测试和发布。只授权测试时，报告测试结果，若仍需要上线就另行征询。用 `completed` 提交最终结果。修改过已审查的候选时重新送审。
4. 看板从 `GET /api/projects/:projectId/inspections` 读取日期与日报，任务详情保留原问题。回复走 `decision.reply`，AI 在原会话核对 GitLab 和部署状态。

## Project workspace

The task tab retains all task states, including completed and cancelled work.
活动中的里程碑可以筛选任务，选择全部时展示当前项目全部任务。选中后可打开里程碑详情。默认隐藏空列，可勾选「显示空列」查看完整流程。

The milestone tab lists all goals with active and completed filters. Its detail
shows the goal, acceptance criteria, current questions, evidence, and every
associated task directly. Opening a task keeps a return path to the milestone.
Completion remains an explicit milestone assessment, never a task-count inference.

Project information stays on a separate page for `PROJECT.md`, model settings,
and registration details. Workspace URLs retain the project, view, filters, and
open detail when reloading or returning from project information. Archived
projects retain read access to goals and tasks through the same workspace;
scheduling stays paused until the existing restore and resume controls are used.

Users can cancel unfinished tasks from task details when no AI turn is executing.
The HTTP view derives eligibility from execution state, independently of the board
stage. The serialized cancellation command checks current state again and reads
any attached conversation to reject a manually resumed active turn. Pending,
running, and active report turns cannot be cancelled; idle blockers, decisions,
scheduled waits, and capacity retry waits can. Cancellation preserves history,
clears scheduled resumes, and uses the existing planning and milestone updates.
Agent-directed and project cancellation retain their explicit interruption path.

### 主会话回复与并发

项目并发上限和里程碑限制继续生效。同一仓库可以同时推进多个任务。合入前核对实际主线、候选与 CI，处理冲突后重新验证。集成测试要确认环境运行的版本。发布前核对提交范围、生产版本和在途流水线，避免重复部署或带入未授权改动。

主会话忙或项目并发已满时，看板将用户原文和时间暂存在原执行的 `queuedReply`，显示“回复已排队”。调度、启动和定期恢复会重试，送达或取消后清除。追问仍按追问处理。旧问题、重复回复、暂停项目和前置限制仍按原规则检查。

### 独立审查如何回到主会话

两种入口都由 Codrive 创建或恢复独立的 `review` 会话，审查绑定本次送审的 `work_completed` 活动。审查通过和退回都交回原主会话，合入、发布各按用户授权执行。

- **看板发起**的回合提交候选后先结束。服务收到回合结束通知才调度审查。审查结束后服务在原主会话启动下一轮。
- **桌面直接接手**时，Codrive 收到送审报告就调度审查。[送审命令](../../skills/codrive-task/scripts/codrive-task.mjs)留在原回合读取任务快照。审查结束后，如果桌面仍持有原会话，命令通过 `task.control` 的 `receive_review` 接收结论。服务核实项目可继续、本次成果、执行身份、原会话和独立审查记录，将尚未启动的工作从 `pending` 转为 `awaiting_report`。原回合重新读取任务继续处理。服务已启动后续回合时，命令交给该回合处理。

每次等待最长 15 分钟。等待中断时，原主会话可按[任务技能](../../skills/codrive-task/SKILL.md#汇报契约)用 `wait-review` 续接。接收前保留服务的恢复机制。接收后沿用已有执行租约，期间服务等待原会话报告，租约到期后按补报告流程恢复。

### 原会话占用与计划接手

当执行已关联会话且没有运行回合时，看板根据执行状态显示进展。`pending` 表示 Codrive 还在等待会话接通，`awaiting_report` 表示等待原会话汇报。任务阶段仍保留在看板的对应列。

原会话由 Codex 桌面端持有时，App Server 可能在恢复线程或启动回合时返回该线程已有写入者。Codrive 按会话忙碌处理，沿用原线程。补报告保留本轮身份，计划恢复保留检查点，到期首次遇锁后等空闲通知或定期扫描再次检查。其他启动错误仍按原有失败流程处理。

用户在原主会话答复后可按授权继续，不用单独登记接手。巡检计划等待期间，原会话也可提交当前处理结果。服务保留执行、会话和检查点，给已占用的报告机会换新身份，采纳新结果后撤销旧计划。

已绑定原会话且服务尚未启动回合的任务收到有效报告时，直接应用结果。已有运行回合的任务仍等待对应回合结束。旧报告机会和真正失败的执行仍受原有校验约束。
