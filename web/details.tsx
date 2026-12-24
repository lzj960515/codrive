import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleHelp,
  Clipboard,
  Flag,
  History,
  ListChecks,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { command, Decision, formatTime, label, Markdown, QueuedReply } from "./shared";
import type { Detail, Snapshot, Workspace } from "./useWorkspace";
import "./details.css";

type Milestone = Snapshot["milestones"][number];
type MilestoneFilter = "all" | "active" | "done";
type Task = Detail["task"];
type Refresh = () => Promise<void>;

function Drawer({
  name,
  children,
  back,
  onClose,
}: {
  name: string;
  children: ReactNode;
  back?: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="detail-panel"
      aria-label={name}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="detail-bar">
        <button className="icon-btn" onClick={onClose} aria-label={"关闭" + name}>
          <X />
        </button>
        {back || <strong>{name}</strong>}
      </header>
      <div className="detail-scroll">{children}</div>
    </dialog>
  );
}

function Criteria({ items, complete, empty }: { items: string[]; complete?: boolean; empty: string }) {
  if (!items.length) return <p className="detail-muted">{empty}</p>;
  return (
    <ul className="detail-criteria">
      {items.map((text, index) => (
        <li key={index}>
          {complete ? <CircleCheck /> : <Circle />}
          <Markdown text={text} />
        </li>
      ))}
    </ul>
  );
}

function Thread({ id, children }: { id: string; children: ReactNode }) {
  return (
    <a className="detail-thread" href={"codex://threads/" + encodeURIComponent(id)}>
      {children}
      <ArrowUpRight />
    </a>
  );
}

function MilestoneState({ milestone }: { milestone: Milestone }) {
  const Icon = milestone.questions.length ? CircleHelp : milestone.status === "done" ? CircleCheck : Flag;
  return (
    <span className="detail-state" data-actionable={!!milestone.questions.length}>
      <Icon />
      {milestone.statusLabel}
    </span>
  );
}

const filters = [
  ["all", "全部"],
  ["active", "活动中"],
  ["done", "已完成"],
] as const;

export function Milestones({
  milestones,
  filter,
  setFilter,
  openMilestone,
}: {
  milestones: Milestone[];
  filter: MilestoneFilter;
  setFilter: (filter: MilestoneFilter) => void;
  openMilestone: (id: string) => void;
}) {
  const shown = milestones.filter((m) => filter === "all" || m.status === filter);
  return (
    <section className="goals" aria-label="里程碑">
      <nav aria-label="按状态筛选里程碑">
        {filters.map(([key, title]) => (
          <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {title}
          </button>
        ))}
      </nav>
      <div className="goal-list">
        {shown.map((m) => (
          <button
            className="goal-row"
            key={m.id}
            data-open-milestone={m.id}
            onClick={() => openMilestone(m.id)}
          >
            <MilestoneState milestone={m} />
            <span className="goal-text">
              <strong>{m.title}</strong>
              <span>{m.questions[0] || m.summary}</span>
            </span>
            <span className="goal-count">
              <ListChecks />
              {m.taskCount} 项任务
            </span>
            <ChevronRight />
          </button>
        ))}
        {!shown.length && (
          <div className="goal-empty">
            <Flag />
            {filter === "done"
              ? "还没有已完成的里程碑"
              : filter === "active"
              ? "当前没有活动中的里程碑"
              : "还没有里程碑，独立任务可以照常推进"}
          </div>
        )}
      </div>
    </section>
  );
}

export function MilestonePanel({
  milestone,
  tasks,
  onClose,
  openTask,
  refresh,
}: {
  milestone: Milestone;
  tasks: Snapshot["tasks"];
  onClose: () => void;
  openTask: (id: string) => void;
  refresh: Refresh;
}) {
  const relevant = tasks.filter((t) => t.milestoneId === milestone.id);
  return (
    <Drawer name="里程碑详情" onClose={onClose}>
      <div className="detail-main">
        <div className="detail-row">
          <MilestoneState milestone={milestone} />
          {!milestone.questions.length && milestone.threadId && (
            <Thread id={milestone.threadId}>负责人对话</Thread>
          )}
        </div>
        <h2>{milestone.title}</h2>
        <Markdown text={milestone.summary} />
        {!!milestone.questions.length && (
          <Decision
            key={milestone.decisionReply?.reportOpportunityId}
            question={milestone.questions.join("\n\n")}
            target={milestone.decisionReply}
            threadId={milestone.threadId}
            onSent={refresh}
          />
        )}
        <section>
          <h3>目标</h3>
          <Markdown text={milestone.description} />
        </section>
        <section>
          <h3>验收标准</h3>
          <Criteria
            items={milestone.acceptanceCriteria}
            complete={milestone.status === "done"}
            empty="尚未设置验收标准"
          />
        </section>
        <section>
          <h3>结果依据</h3>
          <Criteria items={milestone.evidence} empty="尚无验收依据" />
        </section>
        <section>
          <h3>
            关联任务 <small>{relevant.length}</small>
          </h3>
          {relevant.map((t) => (
            <button key={t.id} data-task={t.id} className="goal-task" onClick={() => openTask(t.id)}>
              <span>{t.title}</span>
              <small>{label(t.displayStatus)}</small>
              <ChevronRight />
            </button>
          ))}
          {!relevant.length && <p className="detail-muted">尚无关联任务</p>}
        </section>
      </div>
    </Drawer>
  );
}

function Activity({ item, current }: { item: Detail["activities"][number]; current: boolean }) {
  const evidence = item.evidence;
  const refs = [
    ["工作树", evidence?.workspacePath],
    ["基础提交", evidence?.baseCommit],
    ["候选提交", evidence?.candidateCommit],
    ["审查基线", evidence?.reviewedMainCommit],
    ["合入提交", evidence?.mergedCommit],
  ].filter(([, value]) => value);
  return (
    <li data-activity-entry={item.id}>
      <header className="detail-row">
        <strong>{label(item.type)}</strong>
        <time dateTime={item.occurredAt}>{formatTime(item.occurredAt)}</time>
        {item.threadId && <Thread id={item.threadId}>打开对话</Thread>}
      </header>
      <Markdown text={item.summary} />
      {evidence?.question && !current && (
        <details>
          <summary>历史决定请求</summary>
          <Markdown text={evidence.question} />
        </details>
      )}
      {!!evidence?.findings?.length && (
        <details open>
          <summary>审查发现</summary>
          <ul>
            {evidence.findings.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </details>
      )}
      {evidence?.tests && (
        <details>
          <summary>验证结果</summary>
          <Markdown text={evidence.tests} />
        </details>
      )}
      {!!refs.length && (
        <details>
          <summary>版本与工作树</summary>
          <dl>
            {refs.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </li>
  );
}

function HistoryList({ detail }: { detail: Detail }) {
  const { activities, currentDecisionRequest } = detail;
  // 记录被折叠的旧条数，新增进展保持已展开部分可见。
  const [first, setFirst] = useState(() => Math.max(activities.length - 2, 0));
  return (
    <section>
      <h3>
        <History />
        进展记录 <small>{activities.length}</small>
      </h3>
      {!activities.length && <p className="detail-muted">尚无进展记录</p>}
      {first > 0 && (
        <button
          className="btn detail-more"
          data-reveal-activities
          aria-controls="task-activity-timeline"
          onClick={() => setFirst((index) => Math.max(0, index - 2))}
        >
          查看更早进展 <span>剩余 {first} 条</span>
        </button>
      )}
      <ol className="detail-history" id="task-activity-timeline">
        {activities.slice(first).map((item) => (
          <Activity key={item.id} item={item} current={item.id === currentDecisionRequest?.id} />
        ))}
      </ol>
    </section>
  );
}

function ExecutionInfo({ task }: { task: Task }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 1800);
    return () => clearTimeout(timer);
  }, [message]);
  const model = task.modelRouting;
  return (
    <section>
      <h3>执行信息</h3>
      <div className="detail-id">
        <code>{task.id}</code>
        <button
          className="btn"
          aria-label="复制任务 ID"
          aria-live="polite"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(task.id);
              setMessage("已复制");
            } catch {
              setMessage("复制失败");
            }
          }}
        >
          {message === "已复制" ? <Check /> : <Clipboard />}
          {message || "复制 ID"}
        </button>
      </div>
      <dl>
        <div>
          <dt>当前阶段</dt>
          <dd>
            {label(task.executionStatus === "retry_scheduled" ? task.executionStatus : task.displayStatus)}
          </dd>
        </div>
        {model && (
          <>
            <div>
              <dt>当前模型</dt>
              <dd>
                {model.model} · {label(model.route)}
              </dd>
            </div>
            {model.circuitBreaker && (
              <div>
                <dt>主模型熔断</dt>
                <dd>
                  {label(model.circuitBreaker.state)}
                  {model.circuitBreaker.state === "open" &&
                    " · " + formatTime(model.circuitBreaker.primaryProbeAt)}
                </dd>
              </div>
            )}
            <div>
              <dt>重试次数</dt>
              <dd>
                {model.retryCount}
                {model.nextRetryAt && " · " + formatTime(model.nextRetryAt)}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>审查次数</dt>
          <dd>{task.reviewCount}</dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{formatTime(task.createdAt)}</dd>
        </div>
        <div>
          <dt>更新时间</dt>
          <dd>{formatTime(task.updatedAt)}</dd>
        </div>
      </dl>
    </section>
  );
}

type PanelProps = {
  detail: Detail | null;
  activity: Workspace["activity"];
  archived: boolean;
  onBack?: (() => void) | undefined;
  onClose: () => void;
  refresh: Refresh;
};

function TaskHeader({ detail, archived, refresh }: { detail: Detail; archived: boolean; refresh: Refresh }) {
  const { task } = detail;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [resumeAt, setResumeAt] = useState("");
  const schedule = task.currentExecution?.scheduledResume;
  const status = schedule
    ? "waiting_for_resume"
    : detail.activities.at(-1)?.type === "no_action"
    ? "no_action"
    : task.displayStatus;
  async function control(action: "retry" | "cancel" | "continue" | "reschedule") {
    if (pending) return;
    setError("");
    setPending(true);
    try {
      await command("task.control", {
        taskId: task.id,
        action,
        ...(action === "cancel" && {
          decisionBasis: "user_confirmed",
          reason: "用户在任务详情中取消任务",
        }),
        ...(action === "reschedule" && { resumeAt: new Date(resumeAt).toISOString() }),
      });
      await refresh();
      setResumeAt("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请稍后再试。");
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <div className="detail-row">
        <span
          className="detail-state"
          data-actionable={status === "waiting_for_input" || status === "blocked"}
        >
          {schedule ? (
            <CalendarClock />
          ) : status === "waiting_for_input" ? (
            <CircleHelp />
          ) : task.status === "done" ? (
            <CircleCheck />
          ) : (
            <Circle />
          )}
          {label(status)}
        </span>
        <div className="detail-actions">
          {task.status === "blocked" && !archived && !schedule && (
            <button className="btn" disabled={pending} data-retry onClick={() => void control("retry")}>
              <RotateCcw />
              重试
            </button>
          )}
          {task.canCancel && !archived && (
            <button
              className="btn danger"
              disabled={pending}
              data-cancel-task
              onClick={() => void control("cancel")}
            >
              取消任务
            </button>
          )}
        </div>
      </div>
      <h2>{task.title}</h2>
      {schedule && (
        <div className="detail-notice">
          <strong>计划恢复</strong>
          <Markdown text={schedule.reason} />
          <time dateTime={schedule.resumeAt}>{formatTime(schedule.resumeAt)}</time>
          {!archived && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void control("reschedule");
              }}
            >
              <label>
                重新安排
                <input
                  type="datetime-local"
                  data-reschedule-at
                  required
                  value={resumeAt}
                  onChange={(event) => setResumeAt(event.target.value)}
                />
              </label>
              <button type="submit" className="btn" disabled={pending || !resumeAt} data-reschedule>
                保存时间
              </button>
              <button
                type="button"
                className="btn primary"
                data-continue-now
                disabled={pending}
                onClick={() => void control("continue")}
              >
                <Play />
                提前继续
              </button>
            </form>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function TaskBody({
  detail,
  activity,
  archived,
  refresh,
}: Pick<PanelProps, "activity" | "archived" | "refresh"> & { detail: Detail }) {
  const { task, currentDecisionRequest, taskDocumentContent, taskDocumentError } = detail;
  const { currentExecution: execution, milestoneWait, cancellation } = task;
  const question = currentDecisionRequest?.evidence?.question;
  const document = task.taskDocumentPath ? (
    <>
      <code className="detail-path">{task.taskDocumentPath}</code>
      {taskDocumentError ? (
        <p role="alert">{taskDocumentError}</p>
      ) : (
        <Markdown text={taskDocumentContent || ""} />
      )}
    </>
  ) : (
    <>
      <Markdown text={task.description || ""} />
      <h3>验收标准</h3>
      <Criteria
        items={task.acceptanceCriteria || []}
        complete={task.status === "done"}
        empty="尚未设置验收标准"
      />
    </>
  );
  return (
    <div className="detail-main">
      <TaskHeader detail={detail} archived={archived} refresh={refresh} />
      {question && (
        <Decision
          question={question}
          inspection={task.source?.kind === "inspection"}
          target={detail.decisionReply}
          threadId={currentDecisionRequest.threadId ?? execution?.threadId}
          onSent={refresh}
        />
      )}
      {milestoneWait && (
        <div className="detail-notice">
          <strong>等待前置结果</strong>
          <Decision
            question={milestoneWait.summary}
            target={milestoneWait.decisionReply}
            threadId={milestoneWait.threadId}
            onSent={refresh}
          />
        </div>
      )}
      {task.status === "cancelled" && (
        <div className="detail-notice">
          <strong>取消理由</strong>
          <Markdown text={cancellation?.reason || "此历史任务未记录取消原因。"} />
          <small>
            {cancellation &&
              label(cancellation.decisionBasis) + " · " + label(cancellation.cancelledBy) + " · "}
            {formatTime(cancellation?.cancelledAt ?? task.updatedAt)}
          </small>
        </div>
      )}
      {execution?.queuedReply ? (
        <QueuedReply message={execution.queuedReply.message} wait={task.integrationWait?.message} />
      ) : task.integrationWait && <p className="detail-notice">{task.integrationWait.message}</p>}
      {execution && !question && (
        <div className="detail-notice" aria-label="当前执行">
          <div className="detail-row">
            <span>
              {label(execution.action)} · {label(execution.status)}
            </span>
            {execution.threadId && (
              <Thread id={execution.threadId}>
                {execution.status === "waiting_for_input" ? "前往回复" : "打开对话"}
              </Thread>
            )}
          </div>
          {task.displayStatus === "waiting_for_conversation" ? (
            <div className="detail-live">Codrive 还没启动本轮，会自动重试连接原会话。</div>
          ) : task.displayStatus === "awaiting_report" ? (
            <div className="detail-live">原会话已接手，Codrive 正在等它汇报结果。</div>
          ) : ["pending", "running", "awaiting_report"].includes(execution.status) && (
            <div className="detail-live" role="status" aria-live="polite">
              <span>{activity?.label ?? "等待下一条活动信号"}</span>
              {activity && <time dateTime={activity.occurredAt}>{formatTime(activity.occurredAt)}</time>}
            </div>
          )}
        </div>
      )}
      {detail.activities.length > 0 && !taskDocumentError ? (
        <details className="detail-original">
          <summary>任务原文</summary>
          {document}
        </details>
      ) : (
        <section>
          <h3>任务说明</h3>
          {document}
        </section>
      )}
      <HistoryList detail={detail} />
      <ExecutionInfo task={task} />
    </div>
  );
}

export function TaskPanel({ detail, activity, archived, onClose, onBack, refresh }: PanelProps) {
  return (
    <Drawer
      name="任务详情"
      onClose={onClose}
      back={
        onBack && (
          <button className="detail-parent" onClick={onBack}>
            <ArrowLeft />
            {detail?.task.milestoneTitle || "返回里程碑"}
          </button>
        )
      }
    >
      {detail ? (
        <TaskBody
          key={detail.task.id}
          detail={detail}
          activity={activity}
          archived={archived}
          refresh={refresh}
        />
      ) : (
        <p className="detail-loading" role="status">
          正在读取任务…
        </p>
      )}
    </Drawer>
  );
}
