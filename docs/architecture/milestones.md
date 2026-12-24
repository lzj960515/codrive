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

Assessment starts for an initial goal, changed goal/task definitions or product facts, explicit discoveries, user decisions, and manual replanning. A member task reaching `done` or `cancelled` requests assessment only when an unresolved resolution lists it in `waitForTaskIds`, or every member task has ended. Historical resolved waits have no effect. Work, Review, integration transitions, local blockers, input requests, scheduled waits, and retries stay within the task lifecycle; cross-task implications use `task.report_discovery`. Cancellations applied by the owner's accepted plan request another turn only when an unresolved prerequisite still references those cancelled tasks after the plan's resolutions are applied.

The owner reads both explicit discoveries and valid stage reports when assessment runs; retaining a report as evidence does not itself request assessment. It distinguishes facts from hypotheses, checks missing consumers and failed premises, and records a disposition. Two sources can refer to the same investigation or business question without creating duplicate tasks. Idempotency handles retried requests; AI handles semantic duplication with source references.

A `milestone.report` carries execution and report opportunity identity, definition and planning versions, an outcome, and optional evidence and plan. Outcomes are `progress`, `needs_input`, `blocked`, and `completed`. Plans contain task additions, optimistic unstarted-task updates, justified cancellations, and resolutions. New tasks have keys local to that report; resolutions may reference those keys or existing IDs, and accepted records persist resolved task IDs.

A resolution references the activities it addresses and describes why. It may contain a question, `affectedTaskIds`, and `waitForTaskIds`. Unresolved activities project into questions and task restrictions. An answer does not itself prove required delivery: when the user chooses to migrate a consumer, the same accepted plan resolves the scope question while retaining affected deletion tasks and their wait for the new migration task. No independent hold entity is needed.

Requests to the user concern new scope, changed business results, data semantics, or permissions. Already accepted goals authorize necessary investigation, omitted work, and implementation decisions. A questionable premise is investigated before asking the user to decide a fact.

Waiting for the user ends that evaluation turn, not the owner's responsibility. New evidence can start another turn in the same conversation, extend the current question, or resolve it. Multiple sources share one current question. A late answer to a superseded question is checked against the current state before it can influence the plan. Unrelated work and investigations needed to answer the question remain eligible.

## Restricting work already in progress

Persist the affecting activity before interrupting an in-flight task. Dispatch, retry, recovery, and integration check unresolved restrictions. Confirmed interruption preserves the original task, attempt, conversation, candidate, and checkpoint while releasing task capacity and integration ownership. An unconfirmed interruption retains its actual occupancy and exposes the failure; neither interruption nor cancellation reverses completed external operations.

证据解决相关活动后，原任务按容量和合入资格重新排队。仍有效的任务保留登记信息并结合当前决定继续；有文档路径时，恢复回合读取原文件的最新内容。失效的交付按现有取消流程处理，必要时创建替代任务。已开始任务的登记路径与里程碑归属保持稳定。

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
Codex App 仍可能持有独立的写入锁。巡检合入回复会加入下方的[合入队列](#合入按实际仓库排队)，其他问题保留原有的冲突提示。

## Completion and conversations

All member tasks reaching terminal states triggers assessment, not automatic milestone completion. The owner checks each acceptance criterion against effective reviewed evidence, unresolved sources and questions, and the reasons for cancellation or replacement. Missing deployment, migration, or runtime evidence creates an ordinary verification task. Completion preserves its definition/evidence baseline and stops automatic evaluation; a new goal is subsequent work.

| Role | Persistent conversation in the project repository |
| --- | --- |
| Project selection | `[调度] <project name>`, referenced by `planningThreadId` |
| Milestone assessment | `[里程碑] <milestone title>`, referenced by `threadId` |
| Work and integration | Existing task work conversation |
| Independent Review | Existing `[review] <task title>` conversation |

All conversations are visible in the current project. Each turn rereads authoritative context. Automatic dispatch checks for an already active role conversation, including a user-started reply, and accepts plans through serialized identity/version validation. After a milestone reaches `done`, replies in its persistent conversation remain historical discussion outside the planning execution lifecycle, preserving completion and leaving the project's planning slot available. Model routing, retries, report opportunities, and recovery reuse planning execution mechanisms.

Context reads preserve the identity of an active planning execution. Live `turn/started` notifications adopt user replies; context synchronization of an inactive owner requires an active thread with exactly one in-progress turn. Historical or ambiguous snapshots cannot replace a dispatched execution or erase its accepted report. An accepted milestone assessment remains effective if its turn is interrupted: recovery settles that execution and only schedules another assessment when a newer planning revision exists.

The four managed Skills remain the entry points: Forge registers product goals, Work adds or revises authorized work, Task routes selection/assessment/task stages, and Control reads current progress and applies confirmed controls. Detailed AI judgment lives in `codrive-task/references/planning.md`; this page owns the product lifecycle.


## 巡检任务

项目可在仓库的 `docs/inspection-scope.md` 列出可选业务。二级标题划分组，每行用 `- [x] **业务名** 说明` 或 `- [ ] **业务名** 说明`，业务名全文件唯一。没有清单的项目沿用原界面。

在巡检页打开「巡检范围」，按业务勾选并保存。页面通过 `/api/projects/:projectId/inspection-scope` 读取清单，提交所选业务名和读取时的内容摘要。服务按登记的仓库路径定位文件，只替换复选框标记。若清单已更新，重新加载后再选。

定时巡检技能在每轮开始时读取该项目的清单，筛选本轮检查对象和待登记问题。保存范围不改写日报、既有任务或运行中的巡检。清单属于项目文件，保存后由本地工作副本直接使用，Codrive 不提交 Git。

定时检查由 Codex 发起。每轮用 `codrive-work inspection` 调用 `project.record_inspection`，一次提交计划日期 `date`、报告正文 `markdown` 和本轮任务 `tasks`。服务把报告和本轮新建的任务 ID 写入项目事件 `project.inspection_recorded`。报告可以没有任务。来源为 `inspection`，使用日期作为同批请求的标识，不带 Slack 回执。不同日期的发现各自建单，旧任务保留原始来源。

巡检登记可以为每项任务提供一个 `business` 业务名。它随巡检来源保存在 `source.business`，列表在状态旁显示登记时的名称。后来调整巡检范围时，以前的标签保持原样。未提供名称时不显示标签。业务名不参与去重或调度。

打开项目的 **巡检** 页，按日期查阅报告和本轮发现。列表使用原任务的当前状态，待决定项排在前面。正文和问题由 AI 使用 Markdown 说明原业务需求、实际影响、建议及本次授权的边界。可直接输入回复或打开 Codex 主会话。原任务活动保留技术证据。独立审查另有对话。

巡检问题保留 Codex 最终答复的段落、表格和例子。输入框上方的「按你的建议来」「举例说明」按原话回复当前任务。已有草稿时，两项快捷回复暂时禁用。历史问题中的选项仍可在原文中阅读。AI 结合本轮建议理解回复，按钮本身不触发授权或部署。

Codrive 发起巡检调查或合入时会在提示中说明本轮接收对话。当前回合成功完成、未提交其他结果时，服务按线程和回合读取非空最终答复，沿用 `needs_input` 和 `question` 保存原文。已提交的报告优先。读不到答复时沿用补报告流程。服务重连和静默恢复也核对执行、回合和已有报告。桌面端直接接手的回合仍由任务技能提交提问。其他阶段和非巡检任务的汇报方式不变。

1. 巡检任务登记时直接排入调查队列，按项目并发名额在各自主会话执行只读调查 `investigate`。调查结论为 `no_action` 时直接结束。值得修复时先在对话里征询意见。
2. 用户明确同意后，同一会话以 `repair_authorized` 进入 `work`，使用新的报告机会。追问和补证仍在调查阶段。用户意图由当前会话结合上下文判断。
3. 真正的交付走独立审查。通过后回主会话核对 MR 和授权，需要用户决定时在合入阶段提问。等待期间释放仓库合入名额。看板先接收回复，取得资格后发回原会话，桌面端直接接手时用 `resume-integration`。合入、生产发布和数据处理按各自授权范围推进。
4. 巡检合入阶段的 `work_required` 在原回合切换到 `work`。保留原执行及会话，换用新的报告机会，旧候选留在合入证据中。桌面端沿用接手时的等待回执，Codrive 发起的回合继续跟踪原 turn。只有明确获得发布授权后才执行发布，结果形成新的工作证据并独立送审。普通任务仍单独派发后续工作。
5. 看板通过 `GET /api/projects/:projectId/inspections` 获取日期列表和所选报告，省略 `date` 查询参数时取最近一份。任务活动、问题和回复沿用任务详情及 `decision.reply`。GitLab 状态由任务会话在征询和执行前读取，页面不轮询 GitLab。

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

### 合入按实际仓库排队

项目并发上限控制正在执行的任务总数。合入互斥按当前工作成果所属的 Git 主仓库判断。比如同一工作空间内，EX 正在合入时 Creator 可以同时合入，第二个 EX 任务仍需等待。同一个主仓库下的不同工作树共用名额，登记在不同 Codrive 项目里也遵守这条规则。

调度和看板按任务当前绑定的 `workActivityId` 查找对应的 `work_completed.evidence.repositoryPath`。这条路径在提交工作结果时由 Git 的共享目录确定。没有仓库证据时，先用已有任务来源的仓库路径，再回退到项目登记路径。仅读取内存中的合入任务与工作记录。

巡检合入时，用户点击快捷回复或手动输入一次即可。同仓合入、项目并发已满或原会话忙时，任务转入 `integrating`，执行状态为 `queued_reply`。在原执行的 `queuedReply` 暂存原文和排队时间，沿用当前问题、原会话和工作成果。排队不占用项目和仓库名额。旧问题、重复回复、暂停项目和前置限制仍按原规则处理。

任务调度、服务启动和定期恢复会按排队时间重新检查。原会话占用或启动失败时保留原话，下次调度自动重试。发送成功后轮换报告机会，清除排队内容。取消任务时也会清除。原文只暂存于任务文件，事件历史不留副本。旧版不识别仍在排队的执行，回退前先排空队列。排队的追问仍按追问处理，合入授权只涵盖用户同意的范围。

新合入任务等待原会话接通时继续保留本仓库名额。巡检等待用户决定、任务进入计划等待时释放名额。手动重试、原会话接手、定时恢复和中断恢复也检查同仓竞争。升级时如同一仓库已有多条等待启动或等待答复的记录，优先恢复最早一条。调度顺序不改变修复、合入、发布的授权范围。

### 原会话占用与计划接手

当执行已关联会话且没有运行回合时，看板根据执行状态显示进展。`pending` 表示 Codrive 还在等待会话接通，`awaiting_report` 表示等待原会话汇报。任务阶段仍保留在看板的对应列。

原会话由 Codex 桌面端持有时，App Server 可能在恢复线程或启动回合时返回该线程已有写入者。Codrive 按会话忙碌处理，沿用原线程。补报告保留本轮身份，计划恢复保留检查点，到期首次遇锁后等空闲通知或定期扫描再次检查。其他启动错误仍按原有失败流程处理。

巡检任务等待合入答复或计划恢复时，原会话可用 `resume-integration` 接手。服务核对当前任务、执行、报告机会和原会话，再检查项目状态、并发名额及仓库合入资格。成功后清除计划，回读上下文取得新报告机会。若已经从外部交付，按原授权核对合入、发布和回归证据后汇报，跳过已执行的操作。

已绑定原会话且服务尚未启动回合的任务收到有效报告时，直接应用结果。已有运行回合的任务仍等待对应回合结束。旧报告机会和真正失败的执行仍受原有校验约束。
