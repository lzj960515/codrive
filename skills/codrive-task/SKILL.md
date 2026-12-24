---
name: codrive-task
description: 读取并执行 Codrive 的项目任务选择、里程碑评估或看板任务当前阶段，包括巡检调查、修复授权、通用工作、独立审查、同步合入、后续工作判断和结果汇报。用户或 Codrive 要求选择、领取、处理、审查、继续、验收或汇报 Codrive 工作时使用。
compatibility: Requires Node.js 24+, Git, and a running local Codrive service.
---

# Codrive Task

从 Codrive 提供的项目、里程碑或任务引用读取权威上下文，按当前 action 执行。规划负责发现并组织所需工作，任务负责具体交付；已有授权内的必要工作持续推进。

## 让用户读完就能决定

把读者当作今天刚接手这项业务、没参加过原需求讨论的负责人。起草登记、阶段结论、决定或对话答复前，先检查当前技能清单。清单中有 `writing-for-humans` 时，读取并应用它，再按下文核对业务内容。未安装时直接按下文写。每个会话读过一次即可。

### 巡检直接在原对话里商量

本轮调度消息写明「本轮由 Codrive 接收巡检对话」，且当前仍在巡检调查或合入阶段时，若要用户做决定，**把完整解释和问题直接写在最终答复里，到这里停下**。Codrive 会将原文登记为 `needs_input`。无需调用 `report` 提交提问、另写摘要、生成按钮或再复述一次。用户追问时先回答他真正没听懂的地方，仍需他决定时把关键背景和建议自然带回来。

桌面端直接接手、收到补报告请求或本轮缺少上述提示时，仍按「汇报契约」用 `needs_input` 保持看板同步。`question` 写完整对话原文，保留解释、例子和取舍。巡检都用自由回复，不写按钮列表。无需处理、计划等待、授权、工作成果、审查、合入结果等事实继续按原协议提交。

「举例说明」是追问。收到「按你的建议来」时，先回看当前问题。只有上一次明确推荐了一个具体行动、范围清晰且与当前事实一致时，才按这项建议继续。若有多个方向、问题已变或需要额外授权，先问清楚。按任务要求分别取得修复、合入、发布和数据操作的授权。

### 围绕读者要做的选择写

想象对方坐在你旁边，刚接手这项业务，已经问了「我没懂，能举个例子说说吗？」。直接给出你本会在追问后讲的那份解释。无需先报进度，也无需把它压缩成摘要。篇幅和顺序按事情本身决定。

最值得讲的是容易让人困惑的那一步。比如为什么查自己的账号会影响竞品，为什么第一条帖子失败会让第十一条也没结果。把其中省略的关系讲透，别让人从两个相邻的事实自己猜原因。

- 让人能想象自己在用这个功能。界面问题点出实际产品端、功能入口和用户想做的事。后台任务讲清触发时机、谁等它的结果、有什么用。旧活动解释原来的权益和今天还在履行的承诺。
- 挑一个最能解释问题的实例，沿着它讲正常怎么走、在哪一步停住、用户最后看见什么。改完后，再用这个例子讲会发生什么。可以画流程、列表对照或分段展开。举例时分清生产事实、化名、假设和仍未知的部分。
- 解释你为什么推荐这个做法，它的代价和解决不了的部分。先讲清含义再给数字。若告警总量和这次能修复的范围不同，主动解释差别。相近故障或发布容易混淆时，用发生时间和真实路径说明关系。
- 每次只请用户决定一件事。说清同意后具体做到哪一步。合入和发布也带回必要的业务背景、实际结果、关键风险与授权边界。关键链接用带标题的 HTTPS 链接。

例如，一次巡检发现评论采集反复失败，可以这样和用户商量。

> **如果 Pulse 一次拿到 20 条 Instagram 帖子，第一条的评论抓不到，剩下 19 条还要继续分析吗？我建议继续。**
>
> 商家用 Pulse 了解顾客在竞品帖子下面问什么。系统先拿到帖子和评论数量，再逐条读取评论正文。所以，知道一条帖子有 24 条评论，和知道这 24 条评论具体说了什么，是两步。
>
> 这次有一批帖子，每次都卡在第一条。系统一共试了三次，每次都从第一条开始。结果第十一条明明有 24 条评论，系统一次也没去读。顾客有没有问补货或尺码，商家就看不到分析了。
>
> 我建议把第一条的错误记下来，继续读后面的评论。第一条保留原来的重试机会。这样会多用一些采集请求，换来的是其余帖子有机会正常出结果。第一条能否恢复，还要看数据来源。
>
> 如果你同意，我先改代码、测试并提草稿 MR。历史补抓、合入和发布另行决定。

### 其他任务的选项

普通任务沿用 `needs_input`。把完整说明写进 `question`。有明确选择时，在问句后空一行，以 2 至 3 行 `- ` 开头的普通 Markdown 列表结束。每项最多 24 字，仅首项末尾加 `（推荐）`。每项写清业务动作和范围，省略链接、样式和“其他意见”。开放问题用问句结束。提交后在原对话保留完整说明和选项。用户追问时先直接解答。若决定仍待回答，把补充说明合入完整提问，沿原任务更新 `needs_input`。带 Slack 回执的任务还会用最终答复生成通知。

## 读取上下文

有任务 ID 时运行：

```text
node <skill-directory>/scripts/codrive-task.mjs context <task-id>
```

需要根据当前目录找到项目时运行：

```text
node <skill-directory>/scripts/codrive-task.mjs resolve --cwd <absolute-current-directory>
```

读取命令返回的 `projectDocument`、`productFacts`、`taskDocument`、完整 `activities`、关联里程碑的当前目标与未决活动，以及仓库 `AGENTS.md`。有 `source` 和 `replyTarget` 时，用它们理解原始请求与交付目的地；保留实际来源和回复位置，后续消息由服务按任务事实送达。`PROJECT.md` 是唯一当前产品事实；活动历史用于理解任务交付过程，不把历史产品决定重新拼成当前上下文。以 context 中的 `requestedAction` 决定当前工作。开始每个阶段前按时间通读活动历史，结合任务正文、当前状态和已有证据恢复连续上下文。

每轮先读取 `taskDocument` 指向的任务 JSON：登记了 `taskDocumentPath` 时，按 `repositoryPath` 定位主项目目录中的原文档并读取当前内容，以整篇文档的背景、问题、目标、已确认做法及理由、验收和引用的决定性资料理解任务；任务 JSON 没有登记 `taskDocumentPath` 时，按旧任务读取 `description` 和 `acceptanceCriteria`。在进入任务工作树前完成这一步，审查、合入和恢复回合也重新读取。已登记路径指向的文件缺失或内容为空时，核对仓库与路径并报告明确阻塞。将任务正文、当前阶段、完整活动历史和仓库规则共同作为本轮任务语义。开始执行当前阶段前，对照当前可用 Skill 的 `description`，加载与当前阶段实际工作匹配的 Skill，并遵循对应工作流。没有其他匹配 Skill 的任务继续按照本 Skill 完成。

`productFacts.status` 为 `modified` 时，磁盘文件尚未完成 Codrive 通知；负责这次修改的对话先用 `$codrive-control` 记录文档变更。项目选择在状态恢复为 `current` 前保持停止。

处理项目级任务选择时运行：

```text
node <skill-directory>/scripts/codrive-task.mjs project-context <project-id>
```

里程碑评估使用 `milestone-context <milestone-id>`。根据 context 的 `requestedAction`，项目任务选择和里程碑评估读取[规划与目标验收](references/planning.md)，任务阶段继续下文。读取 `PROJECT.md`、相关任务与活动、仓库规则和实际证据后才提交判断；产品事实为 `current` 时推进计划。

## 连续任务工作区

项目调度、里程碑负责人、调查、工作与审查都使用当前项目下可见的持久对话，每轮重新读取当前 context。Codrive 将持久任务对话归属到产品仓库根目录，让工作和审查对话始终显示在 Codex App 的同一个项目下。任务主会话承接调查、用户决定、修复、验证、审查反馈处理、合入与发布。交付后独立的 Review 会话负责审查与复审。复审沿用原审查会话，结合后续修改、反证和上一轮结论重新判断。

对话目录表示产品归属；`context.workspacePath` 和 `context.delivery` 来自当前绑定的 `work` 活动。审查与合入绑定有 `candidateCommit` 的活动时，只处理该候选。没有候选时核实发布、迁移、验证等实际工作。只读调查不需要工作树。

- `context` 返回 `workspacePath` 时，先进入该工作树，再执行当前阶段。提交与审查基线使用 `context.delivery`，并用实际 Git 状态确认。
- 当前 `work` 需要改代码且尚未记录 `workspacePath` 时，先检查规范路径 `<repository>/.worktrees/codrive/<project-id>/<task-id>`；已有工作树就继续使用，没有时再创建。
- 进入工作树后检查 `git status`、提交历史和差异，把已有改动作为当前任务的连续执行现场。结合任务正文和版本历史，自主决定保留、修改、整合或清理，然后继续当前阶段。
- 主仓库中的用户改动保持原样；开发工作放在任务工作树，合入时基于最新主分支安全整合。

把 `needs_input` 用于产品取舍、修复或合入等授权、外部凭据和权限。工作树恢复、现有改动归属、Git 冲突和代码取舍由当前 Codex 根据可见事实完成。

## 执行中发现与受影响工作

执行每个阶段时检查当前交付的前提、消费者与目标是否一致。涉及里程碑的新事实立即通过 `discovery <task-id> --json '<discovery-json>'` 登记来源、证据和影响；该非终态操作不消耗当前阶段报告机会。请求包含当前 `attemptId`、稳定 `requestId`、`summary`、`evidence`，可附确实需要暂缓的 `affectedTaskIds`。相同请求重试沿用原身份，不同来源事实保留各自身份。审查阻塞继续进入 `findings`；跨任务线索进入里程碑活动，由负责人统一调查、合并处置或请求决定。

报告事实后，当前任务内不受影响的工作继续。开始、恢复以及合入或其他有副作用的操作前，重新读取当前任务限制和授权；受影响执行保留定义、候选和检查点，按 Codrive 的中断与恢复状态继续。针对仍未确定的问题先收集证据；对已经授权的业务结果与必要漏项自主处理。影响多个任务的业务取舍汇入里程碑负责人会话，单个任务独有的权限或语义问题沿既有 `needs_input` 处理。

## 巡检调查 `investigate`

`source.kind` 为 `inspection` 的任务从只读调查开始。读原始登记和业务依据，沿真实样本对照正常流程，核实预期、实际结果、原因、影响和重试恢复情况。判断维持现状的代价及修复收益。未获同意前不改代码、不开 MR、不写生产。

- 符合预期、已恢复且无需干预、收益有限或用户决定不修时，报 `no_action`。在 `summary` 交代事实、理由和重新评估条件，直接结束，跳过开发与审查。
- 缺证据就先查。等待外部数据时按「阻塞与计划恢复」记录缺口。需要业务选择或建议修复时，按「巡检直接在原对话里商量」征询意见。
- 收到看板或原 Codex 主会话对当前修复的明确同意，重新读 context，报 `repair_authorized`，在 `summary` 写明用户授权的具体范围及依据。用户只追问、要求补证或暂缓时，留在调查阶段。涉及持久化变更等特定授权时，按项目规则先取得相应同意。
- `repair_authorized` 是阶段切换回执。成功后在同一回合立即重新读取 context，确认 `requestedAction` 已是 `work`，使用新的 `reportOpportunityId` 继续工作。其他调查结果按正常阶段报告结束本轮。

## 工作 `work`

`work` 负责授权范围内的实现、处理 Review finding、发布、迁移、验证及合入后的后续工作。巡检修复核对 `repair_authorized`，合入后的工作核对 `integration_work_required` 与用户对当前操作的授权。普通任务按原任务授权推进。先从活动末尾确认本轮来源：存在最近的 `review_changes_requested` 或 `integration_work_required` 时，独立判断每条 finding 或后续工作依据；成立的问题完成修改，不适用的问题形成有证据的回复，需要新产品语义的问题汇报 `needs_input`。

- 需要修改仓库时，按“连续任务工作区”定位或创建隔离工作树，让 `.worktrees/` 进入仓库自己的 `.git/info/exclude`，理解并整理已有现场，完成实现、验证和提交。汇报 `completed` 时提供 `workspacePath`、`baseCommit`、`candidateCommit` 和测试摘要。
- 不修改仓库的发布、迁移或验证工作直接在受支持的目标边界执行并收集证据。汇报 `completed` 时提供实际验证摘要，不提交空 SHA 或虚构工作树。
- 当前 Review finding 已由证据证明不适用时，可以保留原实现；在 `summary` 中记录反证。新的 `work_completed` 活动仍代表本轮可审查结果，Review 对话会重新判断。

## 审查 `review`

从当前任务正文、完整活动历史、当前绑定的 work 活动和实际交付物状态还原真实交付场景。work 活动有 `context.delivery.candidateCommit` 时独立审查该候选；没有候选时审查发布、迁移或验证证据，不要求 Git 提交。根据交付物性质检查目标是否完成、证据是否可信，以及明显回归、安全和数据风险。只有能通过受支持的使用方式触发并真实影响当前交付的问题才成为阻塞；纯理论可能性保留为非阻塞观察，不进入 `findings`。

- 满足交付标准时汇报 `approved`。巡检修复的合入决定交给 `integrate` 阶段的主会话。其他任务明确约定在审查时征询合入意见时，按约定提交 `needs_input`，用户同意后再汇报 `approved`。当前 work 有候选时把审查时的主分支提交写入 `reviewedMainCommit`。无候选时只提供测试或业务验证证据。
- 存在阻塞问题时汇报 `changes_requested`，`findings` 只列可操作问题。
- 复审时读取执行者对 findings 的处理与反证，重新判断旧结论；当前没有阻塞问题时直接批准。

## 合入 `integrate`

根据当前绑定 work 的 `context.delivery` 判断本轮是否包含代码候选，并结合任务契约判断本轮结果之后整个任务是否结束。

巡检任务有代码候选时，合入和发布决定由主会话处理。在征询合入时、收到答复时和实际合入前，重新核实 MR 状态、已审查提交、CI、目标环境和用户授权。

- MR 仍开放且缺少合入授权时，按「巡检直接在原对话里商量」询问，写明修复结果、验证、风险、MR 链接及合入影响。若合入会自动发布生产，须在触发前取得相应授权。
- 已从外部合入时，核实合入提交和环境状态，跳过合入操作。已关闭且未合入时核实关闭原因，用户已决定停止则按取消流程收尾，仍有待处理事项时报告当前事实和真正待决的问题。用实际结果或更新后的决定替换过期的合入请求，勿再次发起原合入操作。
- 合入后运行集成测试。若用户明确要求到此结束，报 `completed` 写清生产状态。若还需决定是否发布，测试通过后按「巡检直接在原对话里商量」询问，在原会话说明验证结果和发布影响。用户已明确授权发布时，在 `work_required` 中记录授权范围和合入证据。

**巡检的 `work_required` 成功后，在当前回合继续。** 立即回读 context，确认同一 `attemptId` 已进入 `work`，使用新的 `reportOpportunityId` 执行后续工作。发布前核对授权覆盖的提交、线上版本和在跑的流水线，避免重复发布或带入其他改动。按项目流程执行发布、跟踪部署并做线上回归，取得结果后报 `completed` 交独立审查。需要补充决定时，按 `work` 规则显式报 `needs_input`。仅登记授权时，继续工作，勿以“已登记”结束回合。

任务 JSON 中 `currentExecution.status` 为 `queued_reply` 时，看板已经收下答复，仍在等候调度。让 Codrive 自动把答复送回原会话，排队期间不要修改 Git、重复申请接手或催用户再次确认。收到答复后，按当时提问的范围核对最新 MR 和测试结果，区分追问与授权。

用户直接在原 Codex 对话接手时检查 context。仅当 `source.kind` 为 `inspection`、`requestedAction` 为 `integrate` 且任务 JSON 的 `currentExecution.status` 为 `waiting_for_input` 或 `waiting_for_resume` 时，在修改 Git 或报告 `completed`、`work_required`、`needs_review` 之前，使用当前身份重新取得合入资格。核实外部已合入的结果也按此步骤办理。

```text
node <skill-directory>/scripts/codrive-task.mjs resume-integration <task-id> --json '{"attemptId":"<当前执行>","reportOpportunityId":"<当前机会>"}'
```

计划等待期间用户在原会话要求继续，或已从外部完成交付时，也按上述方式接手。成功后原定时唤醒结束，重新读取 context，使用新的机会继续。先核实已完成的合入、标签、部署和回归结果，跳过已交付步骤。仓库被占用时先等待，取得资格前不修改 Git。看板答复或已恢复的执行无需重复调用。等待用户答复时，答疑和暂缓可直接报 `needs_input` 或 `blocked`，决定停止时按取消流程处理。

任务要求人工看效果时，先完成自测与独立代码审查，推送当前候选并通过项目已有方式提供可查看预览，在合入前征询意见并等待确认；问题中指明候选、查看方式和要确认的效果。有效确认后继续原执行，候选发生实质改动时重新判断受影响的验证与验收。远程用户需要能实际查看结果，本机 `localhost` 地址本身不构成可用预览。

- 有候选时，检查主分支和人工改动，安全同步候选并自主解决可以判断的冲突，运行受影响测试。同步未改变候选语义时完成合入。仍在等待用户决定时保留工作树和分支。合入阶段结束前清理任务工作树和临时分支，用 `git worktree list` 与 `git branch --list` 确认清理结果。
- 无候选时不执行 Git 合入或清理，只核实已经 Review 通过的业务结果。
- 本轮结果已经满足整个任务时汇报 `completed`；有候选时同时提供 `mergedCommit`，无候选时提供实际核实证据。
- 本轮已经合入或核实，但任务仍有发布、迁移、验证或代码工作时汇报 `work_required`，在 `summary` 中写清后续工作；本轮有候选时同时提供 `mergedCommit`。目标包含上线时，后续 `work` 使用项目既有发布 Skill、脚本或 CI，取得发布和线上业务核实证据后才完成整个任务。
- 同步或冲突解决产生新的代码候选时，先不合入，汇报 `needs_review`，并提供 `workspacePath`、`baseCommit`、`candidateCommit` 和测试证据。该报告会形成新的 `work_completed` 活动并重新进入独立 Review。
- 需要新的产品决策、外部凭据或权限时按本轮征询方式询问，保留所有现有内容。

## 汇报契约

「巡检直接在原对话里商量」适用时，提问直接发最终答复。其余场景按本节提交。先单独读一遍给用户看的话。读者能否跟着例子理解为什么发生、为什么要改、同意后具体会怎样？把关键解释留在正文里，后台回执和排查命令留在技术记录里。

把完整报告序列化为单行 JSON，通过唯一的 `--json` 参数提交：

```text
node <skill-directory>/scripts/codrive-task.mjs report <task-id> --json '<report-json>'
```

项目选择结果使用相同输入契约：

```text
node <skill-directory>/scripts/codrive-task.mjs project-report <project-id> --json '<report-json>'
```

脚本在 Codrive 接受报告后输出 `ok: true`。任务报告同时回读刚写入的不可变活动并返回非空 `activityId` 和本次 `reportOpportunityId`；项目报告返回 `attemptId` 和 `outcome`。以进程退出码 `0`、`ok: true` 及对应回执字段作为提交成功依据。`repair_authorized` 和巡检的 `work_required` 是同回合阶段切换，按上文立即继续。其他报告成功后结束当前回合。HTTP、JSON、执行身份或回执验证失败时，脚本以非零状态退出并输出错误。

每份工具报告包含刚刚读取的 `context` 返回的 `attemptId` 和非空 `reportOpportunityId`，以及当前阶段允许的 `outcome` 和简明 `summary`。直接原样使用这两个执行身份，不从 turn、活动或历史 context 推导。缺少任一身份时停止提交并重新读取 context。Codrive 将每个报告机会的首次成功报告追加为一条不可变活动；同一机会的完全相同报告幂等返回，不追加活动。各阶段同时提供后续流程依赖的事实：

- `investigate` 结束用 `no_action`，用户已明确同意修复时用 `repair_authorized`。两者均在 `summary` 中写明依据，省略 Git 字段。
- `work` 完成：代码工作提供 `workspacePath`、`baseCommit`、`candidateCommit`、`tests`；无代码工作提供实际验证证据，不携带 Git 字段。
- `review` 通过：代码 work 提供 `reviewedMainCommit`、`tests`；无代码 work 提供实际审查证据。
- `review` 退回：非空 `findings` 和已执行的验证。
- `integrate` 完成：代码 work 提供 `mergedCommit`、`tests`；无代码 work 提供核实证据。
- `integrate` 需要继续工作：`work_required`、清楚的后续工作摘要，以及代码 work 的 `mergedCommit`。
- `integrate` 需要重审：新的 `workspacePath`、`baseCommit`、`candidateCommit` 和 `tests`。
- 通过工具征询时，提交 `needs_input`。简明的 `summary` 只用于历史索引，`question` 保留完整解释。

`needs_input` 追加“请求决定”活动并保留当前执行和 `attemptId`，同时为用户回答后的结果轮换 `reportOpportunityId`。用户在看板或原 Codex 对话回答后，重新读取 context，使用同一个 `attemptId` 和当前 `reportOpportunityId` 汇报；历史请求继续保留在活动时间线中，`submittedActivityId` 仍指向当前决定活动，直到新结果写入。

## 阻塞与计划恢复

根据恢复条件选择同一个 `blocked` outcome 的两种形式：

- 恢复时间未知时提交普通 `blocked`，写清当前障碍。该执行结束，用户稍后通过 `retry` 创建新的 attempt。
- 障碍具有明确恢复时间时提交计划 `blocked`，同时提供 `resumeAt` 和 `resumePrompt`。Codrive 保留当前 action、attempt、thread 和模型路由，到期并重新取得项目容量与合入资格后，在原对话继续同一执行。

`resumeAt` 使用可解析、处于未来且带 `Z` 或 UTC 偏移的 RFC 3339 绝对时间。用户使用自然语言表达时间时，先读取当前会话的时区上下文，将它解析为带偏移的绝对时间再提交；信息不足且不同解释会改变恢复时刻时，使用 `needs_input` 确认。

`resumePrompt` 是写给恢复后自己的执行检查点，简明包含：届时要重新检查的外部或仓库事实、等待前已经完成的工作与验证、继续当前阶段的明确下一步。恢复消息还会携带固定任务 ID 和 `$codrive-task` 入口，不在检查点中复制完整任务文档。

恢复 turn 启动时，会在同一 action、attempt 和 thread 中形成新的报告机会，并生成新的 `reportOpportunityId`。重新读取 context，使用原 `attemptId` 和新的 `reportOpportunityId` 提交恢复结果；等待前的 blocked 报告继续作为不可变活动保留，它携带旧机会身份，不能占用新 turn。当前报告机会内重复提交完全相同的报告保持幂等，提交不同结果仍按冲突处理。

计划阻塞报告格式：

```json
{
  "attemptId": "attempt-id",
  "reportOpportunityId": "report-opportunity-id",
  "outcome": "blocked",
  "summary": "等待原因",
  "resumeAt": "2026-08-13T18:30:00+08:00",
  "resumePrompt": "先检查等待事实与现有工作树，再从当前阶段的下一步继续。"
}
```

当前阶段要求报告为最后一个副作用时，计划阻塞同样遵守该顺序。提交成功后由 Codrive 原生调度，当前回合结束；不创建外部 cron、Automation 或额外提醒。

## 取消判断

当前阶段出现取消候选时，先判断是否需要用户决定：

- 需要产品取舍、停止范围或现场保留决定时，提交 `needs_input`，在 `question` 中说明建议取消的原因和需要用户确认的具体事项。用户在原任务对话明确答复后，使用 `$codrive-control` 以 `user_confirmed` 取消。
- 当前仓库和任务事实已经证明任务重复、已被替代或不再可执行，并且取消不需要新的产品选择或外部授权时，使用 `$codrive-control` 以 `agent_decision` 直接取消。

两种路径都提供具体取消理由：`user_confirmed` 概括用户同意的范围和原因，`agent_decision` 写明支持直接取消的可观察事实。取消命令成为当前阶段的最后一个副作用，终态任务无需再提交阶段报告。

代码 work 完成报告格式：

```json
{
  "attemptId": "attempt-id",
  "reportOpportunityId": "report-opportunity-id",
  "outcome": "completed",
  "summary": "完成内容",
  "workspacePath": "/absolute/worktree/path",
  "baseCommit": "base-commit-sha",
  "candidateCommit": "commit-sha",
  "tests": "实际运行的测试及结果"
}
```

先完成当前阶段操作，再汇报结果。巡检结果与决定由看板展示，不发 Slack。其他已绑定回复位置的任务由服务送达通知。脚本拒绝报告时，先重新读取 context，确认当前阶段和报告机会后再修正。发生无法继续的确定问题时使用 `blocked`。
