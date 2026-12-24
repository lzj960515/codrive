import { projectDecisionReply } from "../../domain/decision-reply.js";
import type { Milestone, MilestoneActivity } from "../../domain/milestone.js";
import { createMilestoneView, milestoneTaskWait } from "./milestone-view.js";
import { isActiveProjectTask } from "../../domain/project.js";
import type { Project, ProjectSnapshot, Task, TaskActivity } from "../../domain/types.js";
import { taskDisplayStatus } from "./task-display.js";
import type { ProjectStore } from "../../infrastructure/project-store.js";
import type { ProjectListing } from "../../infrastructure/project-read-index.js";

function projectSummary(project: Project, planningStatus: string, activeTasks: boolean) {
  return {
    id: project.id,
    name: project.name,
    status: project.status,
    displayStatus: projectDisplayStatus(project, planningStatus, activeTasks),
    scheduling: project.scheduling,
    archivedAt: project.archivedAt ?? null,
    updatedAt: project.updatedAt,
  };
}

export function createBoardSummary(entries: ProjectListing[]) {
  const rows = entries.map(entry => ({
    project: projectSummary(entry.project, createPlanningView(entry.project).status, entry.hasActiveTasks),
    taskCount: entry.taskCount,
    milestoneCount: entry.milestoneCount,
  }));
  return {
    projects: rows.filter(({ project }) => project.archivedAt === null),
    archived: rows.filter(({ project }) => project.archivedAt !== null),
  };
}

// 卡片仅展示最新的一小段文字，证据、提问正文和完整历史由任务详情读取。
export async function readTaskProgress(store: ProjectStore, snapshots: readonly ProjectSnapshot[]) {
  const entries = await Promise.all(snapshots.flatMap(({ project, tasks }) => tasks.map(async task =>
    [task.id, await store.latestTaskActivity(project.id, task.id)] as const,
  )));
  return new Map(entries);
}

function taskProgress(task: Task, latest: TaskActivity | undefined) {
  const visible = latest?.type !== "decision_requested" || task.status === "waiting_for_input";
  const summary = task.currentExecution?.scheduledResume?.reason ?? (visible ? latest?.summary : undefined);
  const text = summary?.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
  return {
    noAction: task.status === "done" && latest?.type === "no_action",
    progress: text && text.length > 120 ? text.slice(0, 120) + "…" : text ?? null,
    threadId: task.currentExecution?.threadId ?? (latest?.action !== "review" ? latest?.threadId : null) ?? null,
  };
}

export function createBoardView(
  snapshots: ProjectSnapshot[],
  milestoneActivities: ReadonlyMap<string, MilestoneActivity[]> = new Map(),
  progress: ReadonlyMap<string, TaskActivity | undefined> = new Map(),
) {
  return snapshots.map(({ project, tasks, milestones }) => {
    const planning = createPlanningView(project);
    const milestonesById = new Map(milestones.map(milestone => [milestone.id, milestone]));
    return {
      project: {
        ...projectSummary(project, planning.status, tasks.some(isActiveProjectTask)),
        planningThreadId: project.planningThreadId ?? null,
        requestedAction: project.requestedAction,
        executionStatus: project.currentExecution?.status ?? null,
        cancellation: project.cancellation ?? null,
        attention: projectAttention(project),
        planning: {
          ...planning,
          blockingTaskIds: tasks.filter(task => ["waiting_for_input", "blocked"].includes(task.status))
            .map(task => task.id),
        },
      },
      milestones: milestones.map(milestone => createMilestoneView(
        milestone,
        milestoneActivities.get(milestone.id) ?? [],
        tasks.filter(task => task.milestoneId === milestone.id).length,
        project,
      )),
      tasks: tasks.map((task) => ({
        ...taskMilestoneView(task, milestonesById, milestoneActivities, project),
        id: task.id,
        ...(task.source?.kind === "inspection" && task.source.business
          ? { business: task.source.business }
          : {}),
        ...taskProgress(task, progress.get(task.id)),
        title: task.title,
        taskDocumentPath: task.taskDocumentPath ?? null,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        order: task.order,
        status: task.status,
        displayStatus: taskDisplayStatus(task),
        requestedAction: task.requestedAction,
        executionStatus: task.currentExecution?.status ?? null,
        modelRouting: task.currentExecution?.modelRouting ?? null,
        scheduledResume: task.currentExecution?.scheduledResume
          ? {
              reason: task.currentExecution.scheduledResume.reason,
              resumeAt: task.currentExecution.scheduledResume.resumeAt,
            }
          : null,
        cancellation: task.cancellation ?? null,
        terminalAt:
          task.status === "done"
            ? task.updatedAt
            : task.status === "cancelled"
              ? (task.cancellation?.cancelledAt ?? task.updatedAt)
              : null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      })),
    };
  });
}

function taskMilestoneView(
  task: ProjectSnapshot["tasks"][number],
  milestones: ReadonlyMap<string, Milestone>,
  activities: ReadonlyMap<string, MilestoneActivity[]>,
  project: ProjectSnapshot["project"],
) {
  const milestone = task.milestoneId ? milestones.get(task.milestoneId) : undefined;
  return {
    milestoneId: milestone?.id ?? null,
    milestoneTitle: milestone?.title ?? null,
    milestoneWait: milestone
      ? milestoneTaskWait(milestone, activities.get(milestone.id) ?? [], task.id, project)
      : null,
  };
}

function createPlanningView(project: Project) {
  const execution = project.currentExecution;
  const result =
    execution?.action === "select_tasks" &&
    execution.planningRevision === project.planning.revision
      ? execution.result
      : undefined;
  const status =
    execution?.action === "select_tasks" &&
    ["pending", "running", "retry_scheduled", "awaiting_report"].includes(
      execution.status,
    )
      ? execution.status === "retry_scheduled"
        ? "retry_scheduled"
        : "selecting"
      : project.planning.evaluatedRevision !== project.planning.revision
        ? "pending"
        : result?.outcome === "wait_for_active_tasks"
          ? "waiting_for_task"
          : (result?.outcome ?? "waiting_for_task");
  return {
    revision: project.planning.revision,
    evaluatedRevision: project.planning.evaluatedRevision ?? null,
    status: ["cancelled", "idle"].includes(project.status)
      ? project.status
      : status,
    outcome: result?.outcome ?? null,
    selectedTaskIds: result?.taskIds ?? [],
  };
}

function projectAttention(project: ProjectSnapshot["project"]) {
  if (project.status !== "active") return null;
  const execution = project.currentExecution;
  const result = execution?.result;
  if (!execution || !result || !["needs_input", "blocked"].includes(result.outcome)) {
    return null;
  }
  if (
    execution.action === "select_tasks" &&
    execution.planningRevision !== project.planning.revision
  ) {
    return null;
  }
  return {
    decisionReply: projectDecisionReply(project),
    kind: result.outcome === "needs_input" ? "decision_requested" : "blocked",
    summary: result.summary,
    question: result.question ?? null,
    occurredAt: execution.finishedAt ?? execution.startedAt,
  };
}

function projectDisplayStatus(
  { archivedAt, status, scheduling }: Project,
  planningStatus: string,
  activeTasks: boolean,
): string {
  if (archivedAt) return "archived";
  if (status !== "active") return status;
  if (scheduling === "paused") return activeTasks ? "active_paused" : "paused";
  if (activeTasks) return "active";
  if (planningStatus === "retry_scheduled") return "retry_scheduled";
  if (planningStatus === "selecting" || planningStatus === "pending") {
    return "selecting_tasks";
  }
  if (planningStatus === "needs_input") return "waiting_for_input";
  if (planningStatus === "blocked") return "blocked";
  return "waiting_for_task";
}
