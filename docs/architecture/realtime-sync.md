# Realtime synchronization

Codrive keeps HTTP authoritative and uses Socket.IO only to tell an open browser which visible scope has changed. This split keeps persisted state, projections, authentication, and command responses in the existing HTTP model while allowing each browser to follow only the project and task it is displaying.

## Runtime model

```text
ProjectStore events ─┐
                     ├─ BoardRealtimeGateway ─ scoped Socket.IO signal ─ browser
System status events ┘                                             │
                                                                  └─ HTTP reread
                                                                      ├─ project snapshot
                                                                      ├─ task detail
                                                                      └─ system status
```

`BoardRealtimeGateway` owns the transport lifecycle. It authenticates each Socket.IO handshake with the same local access token as the HTTP API, validates watch requests against `ProjectStore`, derives room names on the server, and removes its Store and system subscriptions when Fastify closes.

Each connection has at most one project watch and one task watch. A task watch must belong to the watched project. The server handles watch requests in connection order, while the browser's watch coordinator serializes overlapping reconnect and selection changes and finishes on the latest visible scope. Socket.IO owns disconnect cleanup for the connection's rooms.

## Rooms and invalidations

| Browser scope | Server-owned room | Published signal | Authoritative reread |
| --- | --- | --- | --- |
| Default and archived project collections | Authenticated connection | `projects:changed` | `GET /api/board/summary` |
| Selected project | `project:<projectId>` | `project:changed` | `GET /api/board/projects/:projectId`; product routes instead read `GET /api/projects/:projectId` and `GET /api/projects/:projectId/settings` |
| Open task | `task:<taskId>` | `task:changed` | `GET /api/tasks/:taskId` |
| Update status | `system` | `system:changed` | `GET /api/system` |

A projection-changing project event publishes only to its project room. `project.archived` and `project.unarchived` also publish `projects:changed` to authenticated connections because those two transitions move an item between the default and archived collections. A task event publishes both `project:changed` to the owning project room and `task:changed` to that task's room. Audit-only `command.*`, `recovery.*`, `app_server.*`, and `workflow.*` events remain in the lifecycle log without invalidating an unchanged HTTP projection. System version and update status signals publish only to the `system` room. Payloads identify the affected scope; they do not contain project, task, or system state.

The server accepts only typed `watch:*` and `unwatch:*` requests containing a project ID, task ID, or the empty system request. Clients never submit room names.

## 看板加载与刷新

React 入口在 `web/main.tsx`。本机 HTTP 服务返回入口页和构建后的静态文件，巡检模块在首次打开时加载。由 `web/useWorkspace.ts` 管理当前项目与任务的请求、订阅和实时状态。

1. 首次连接后请求 `/api/board/summary` 与 `/api/system`。前者只有项目、归档目录和数量。原有 `/api/board` 和 `/api/board/archived` 继续供需要完整投影的调用方使用。
2. 选中项目后读取该项目的任务列表和里程碑。点击任务按 ID 取正文和活动。项目资料、运行设置按对应路由读取。归档后选中下一个可见项目，归档项目保留详情访问。
3. 巡检页按日期加载报告，列表关联本轮任务，阅读区只读选中项。未指定日期时首次取最新报告。用户开始阅读后，重连和新日报通知沿用已显示的日期。选择其他日期再切换报告。
4. 同一范围的连续事件合并读取。当前项目的普通变更仅刷新快照，选中任务的版本变化才重新加载巡检正文。日报登记事件携带 `inspectionDate`，无发现的日报也会通知页面。断线恢复后重建订阅并重新读取可见范围。切换项目或任务时中止旧请求。
5. 任务列表和阅读区独立滚动。相同问题保留输入和焦点，切换问题时按任务与报告机会区分。回复直接调用 `decision.reply`。

服务启动时，`ProjectStore` 利用已有快照恢复和事件读取建立项目目录、任务归属及活动索引。成功保存后更新内存索引，重启从原 JSON 文件重建。索引不落盘。项目列表和任务详情使用[同一套合入排队规则](milestones.md#合入按实际仓库排队)，只从内存索引核对同一 Git 主仓库的合入执行。存量数据沿用原格式。

## Failure behavior

Socket.IO uses its built-in reconnect behavior and preserves connection-local event order. A disconnect shows the existing local-service recovery banner. Missed signals do not require a custom sequence or event log because the reconnect path rereads each visible authoritative HTTP scope.

An absent or incorrect handshake token rejects the Socket.IO connection. Invalid IDs, extra request fields, a task outside the watched project, and unsupported watch payloads receive a failed acknowledgement without joining a room.

## Execution activity and silence recovery

Live activity and liveness share one accepted signal boundary:

```text
Managed Codex Hook ─ POST /api/hooks/activity ─ recordHook()
                                                   ├─ latest safe activity ─ task room
                                                   └─ exact execution lastSeen
                                                                    │ 10 minutes silent
                                                                    v
RecoveryManager minute scan ─ thread/read(includeTurns: true) ─ WorkflowEngine
```

`ExecutionActivityBridge` associates every accepted Hook request with the current project, task, action, attempt, thread, and turn. It keeps the replaceable activity and `lastSeen` only in process memory. `PreToolUse` displays the canonical safe tool name, `PostToolUse` shows that its result is being processed, and `Stop` clears the activity. An identity change starts a new observation, while a terminal or excluded execution removes the old observation. Startup initializes current `pending`, `running`, and `awaiting_report` turns at the startup time, so losing process memory never makes a persisted turn immediately recoverable. Opening a task detail reads only the latest accepted Hook activity and otherwise waits for the next signal; App Server items are not presented as live Activity.

`RecoveryManager` claims each due observation before awaiting App Server, which prevents overlapping scans from checking or recovering the same window twice. A valid Hook request invalidates an outstanding claim. Read failures and uncertain snapshots remain retryable without creating a task activity, execution field, or presence status. Normal App Server lifecycle notifications such as turn completion, thread status changes, and transport disconnection continue through the existing workflow lifecycle; item notifications are not activity heartbeats.

### Authoritative turn decisions

The App Server gateway returns only the thread status, in-progress turn IDs, the exact turn status, and safe item type/status pairs. Prompt text, reasoning, tool arguments, output, paths, and other item content do not cross this boundary.

| Exact snapshot | Decision |
| --- | --- |
| Thread active; saved turn is the only `inProgress` turn | Keep running and begin a new ten-minute window |
| Thread idle or not loaded; exact saved turn is `completed` and no turn is active | Use the existing completion and report path |
| Thread idle or not loaded; exact saved turn is `interrupted` or `failed` and no turn is active | Ask `WorkflowEngine` to recover the same execution |
| Exact turn missing or App Server unreadable | Keep current state and retry later |
| Thread and turn disagree, or another turn is active | Keep current state and retry later |

A persisted thread can be `notLoaded` after an App Server restart or unload even though `thread/read(includeTurns: true)` returns its turns. That status is conclusive only when the exact saved turn is terminal and no turn is active; `active`, `systemError`, missing turns, and any active-turn conflict remain uncertain.

Recovery is serialized by `WorkflowEngine`. Immediately before resuming, it compares the project, task, action, attempt, execution status, thread, and turn, then verifies that the project is unarchived, active, and running, its concurrency limit still covers the execution, and no other task owns the repository integration lease. A failed check leaves the current execution untouched. A successful check reuses the persisted conversation, attempt, action, and model route, starts at most one new turn, and records the existing `execution_recovered` lifecycle activity.

Planned waits, model retry waits, user decisions, blocked or cancelled tasks, terminal executions, paused projects, and archived projects never enter silence recovery. Stopping the service removes lifecycle, Store, and timer subscriptions; the next service start creates fresh observation windows.
