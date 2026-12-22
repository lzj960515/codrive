import { projectDecisionReply } from "../../domain/decision-reply.js";
import type { Milestone, MilestoneActivity } from "../../domain/milestone.js";
import { createMilestoneView, milestoneTaskWait } from "./milestone-view.js";
import { isActiveProjectTask } from "../../domain/project.js";
import type { Project, ProjectSnapshot } from "../../domain/types.js";
import { createTaskDisplay } from "./task-display.js";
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

export function createBoardView(
  snapshots: ProjectSnapshot[],
  schedulingSnapshots: ProjectSnapshot[] = snapshots,
  milestoneActivities: ReadonlyMap<string, MilestoneActivity[]> = new Map(),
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
        noAction: task.source?.kind === "inspection" && task.status === "done" && !task.workActivityId,
        title: task.title,
        taskDocumentPath: task.taskDocumentPath ?? null,
        description: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        order: task.order,
        status: task.status,
        ...createTaskDisplay(schedulingSnapshots, project, task),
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
