import type {
  ExecutionModelRouting,
  Project,
  Task,
  TaskAction,
  TaskReport,
  TaskStatus,
} from "./types.js";
import { InvalidTaskReportError } from "./errors.js";

const occupiedExecutionStatuses = new Set([
  "pending",
  "running",
  "retry_scheduled",
  "awaiting_report",
  "waiting_for_input",
  "waiting_for_resume",
  "queued_reply",
]);

/** 看板状态表示工作阶段；取消资格取决于本轮是否仍在执行。 */
export function taskCanBeCancelled(project: Project, task: Task): boolean {
  return !project.archivedAt && !["done", "cancelled"].includes(task.status) && !taskHasActiveTurn(task);
}

export function taskHasActiveTurn(task: Task): boolean {
  const execution = task.currentExecution;
  if (!execution) return false;
  return execution.status === "pending" || execution.status === "running" ||
    (execution.status === "awaiting_report" && !execution.turnCompletedAt);
}

export function startTaskExecution(
  task: Task,
  attemptId: string,
  reportOpportunityId: string,
  now: string,
  modelRouting: ExecutionModelRouting,
): Task {
  const action = task.requestedAction;
  if (!action) {
    throw new Error(`Task ${task.id} has no requested action`);
  }
  if (
    task.currentExecution &&
    occupiedExecutionStatuses.has(task.currentExecution.status)
  ) {
    throw new Error(`Task ${task.id} already has an active execution`);
  }

  const nextTask: Task = {
    ...task,
    status: statusForTaskAction(action),
    currentExecution: {
      attemptId,
      reportOpportunityId,
      action,
      status: "pending",
      startedAt: now,
      modelRouting,
      ...(action === "review"
        ? { workActivityId: requireWorkActivity(task) }
        : {}),
    },
    updatedAt: now,
  };

  return nextTask;
}

/** 旧客户端随 completed 提交代码候选时，仍需独立审查。 */
export function requestsReview(report: TaskReport): boolean {
  return report.outcome === "needs_review" ||
    (report.outcome === "completed" && Boolean(report.candidateCommit));
}

export function applyTaskReport(
  task: Task,
  report: TaskReport,
  now: string,
  reportSubmittedAt = now,
): Task {
  validateTaskReport(task, report, reportSubmittedAt);
  const execution = task.currentExecution!;
  if (report.outcome === "needs_input") {
    return suspendTaskForInput(task, now);
  }
  if (isScheduledBlocker(report)) {
    return suspendTaskForScheduledResume(task, report, now);
  }
  const transition = transitionForReport(execution.action, report);
  const { currentExecution: _completedExecution, ...taskWithoutExecution } = task;
  const nextTask: Task = {
    ...taskWithoutExecution,
    status: transition.status,
    requestedAction: transition.action,
    modelRouting: execution.modelRouting,
    ...(requestsReview(report)
      ? { workActivityId: requireSubmittedActivity(execution) }
      : {}),
    updatedAt: now,
  };
  return nextTask;
}

function suspendTaskForScheduledResume(
  task: Task,
  report: TaskReport,
  now: string,
): Task {
  return {
    ...task,
    status: "blocked",
    currentExecution: {
      ...task.currentExecution!,
      status: "waiting_for_resume",
      scheduledResume: {
        reason: report.summary,
        resumeAt: report.resumeAt!,
        resumePrompt: report.resumePrompt!,
      },
    },
    updatedAt: now,
  };
}

function suspendTaskForInput(task: Task, now: string): Task {
  const { scheduledResume: _oldSchedule, ...execution } = task.currentExecution!;
  return {
    ...task,
    status: "waiting_for_input",
    currentExecution: {
      ...execution,
      status: "waiting_for_input",
    },
    updatedAt: now,
  };
}

export function validateTaskReport(
  task: Task,
  report: TaskReport,
  now: string,
): void {
  const execution = task.currentExecution;
  if (
    report.taskId !== task.id ||
    !execution ||
    execution.attemptId !== report.attemptId
  ) {
    throw new Error(`Report does not match the current execution for ${task.id}`);
  }

  validateReportArtifacts(execution.action, report, now);
  if (report.outcome !== "needs_input") {
    transitionForReport(execution.action, report);
  }
}

function validateReportArtifacts(
  action: TaskAction,
  report: TaskReport,
  now: string,
): void {
  validateScheduledBlocker(report, now);
  if (
    report.outcome === "no_action" &&
    (report.workspacePath || report.candidateCommit || report.baseCommit ||
      report.reviewedMainCommit || report.mergedCommit)
  ) {
    throw new InvalidTaskReportError("无需处理的结论不应包含代码交付信息。");
  }
  if (report.outcome === "needs_input") {
    requireReportFields(report, ["question"]);
  }
  if (
    action === "work" &&
    requestsReview(report) &&
    report.candidateCommit
  ) {
    requireReportFields(report, ["workspacePath"]);
  }
  if (
    action === "review" &&
    report.outcome === "changes_requested" &&
    !report.findings?.length
  ) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} requires findings for changes_requested`,
    );
  }
}

const rfc3339AbsoluteTime =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function validateScheduledBlocker(report: TaskReport, now: string): void {
  const hasResumeAt = report.resumeAt !== undefined;
  const hasResumePrompt = report.resumePrompt !== undefined;
  if (hasResumeAt !== hasResumePrompt) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} requires resumeAt and resumePrompt together`,
    );
  }
  if (!hasResumeAt) return;
  if (report.outcome !== "blocked") {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} can only schedule resume for blocked`,
    );
  }
  if (!report.resumePrompt?.trim()) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} requires a non-empty resumePrompt`,
    );
  }
  if (
    !rfc3339AbsoluteTime.test(report.resumeAt!) ||
    !Number.isFinite(Date.parse(report.resumeAt!))
  ) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} resumeAt must be an RFC 3339 absolute time`,
    );
  }
  if (Date.parse(report.resumeAt!) <= Date.parse(now)) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} resumeAt must be in the future`,
    );
  }
}

function isScheduledBlocker(report: TaskReport): boolean {
  return report.outcome === "blocked" && report.resumeAt !== undefined;
}

function requireReportFields(
  report: TaskReport,
  fields: Array<keyof TaskReport>,
): void {
  const missing = fields.filter((field) => !report[field]);
  if (missing.length > 0) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} requires ${missing.join(", ")} for ${report.outcome}`,
    );
  }
}

export function statusForTaskAction(action: TaskAction): TaskStatus {
  if (action === "work") return "working";
  if (action === "review") return "reviewing";
  throw new InvalidTaskReportError(`Unsupported task action ${action}`);
}

function transitionForReport(
  action: TaskAction,
  report: TaskReport,
): { status: TaskStatus; action: TaskAction | null } {
  const { outcome } = report;
  if (outcome === "blocked") return { status: "blocked", action };
  if (action === "work") {
    if (requestsReview(report)) return { status: "reviewing", action: "review" };
    if (outcome === "completed" || outcome === "no_action") {
      return { status: "done", action: null };
    }
  }
  if (action === "review" && (outcome === "approved" || outcome === "changes_requested")) {
    return { status: "working", action: "work" };
  }
  throw new InvalidTaskReportError(`Outcome ${outcome} is invalid for ${action}`);
}

function requireWorkActivity(task: Task): string {
  if (!task.workActivityId) {
    throw new Error(`Task ${task.id} has no work activity for review`);
  }
  return task.workActivityId;
}

function requireSubmittedActivity(
  execution: NonNullable<Task["currentExecution"]>,
): string {
  if (!execution.submittedActivityId) {
    throw new Error(`Task execution ${execution.attemptId} has no submitted activity`);
  }
  return execution.submittedActivityId;
}
