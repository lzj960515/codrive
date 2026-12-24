import { taskDecisionReply } from "../../domain/decision-reply.js";
import { taskCanBeCancelled } from "../../domain/workflow.js";
import { milestoneTaskWait } from "./milestone-view.js";
import { projectTaskActivities } from "../../domain/task-activity.js";
import type { Project, Task } from "../../domain/types.js";
import type { ProjectStore } from "../../infrastructure/project-store.js";
import { createTaskDisplay } from "./task-display.js";

export async function createTaskDetailView(
  store: ProjectStore,
  project: Project,
  task: Task,
  waits: ReadonlyMap<string, Task>,
) {
  const milestoneOwner = task.milestoneId ? await store.findMilestone(task.milestoneId) : null;
  const milestoneActivities = milestoneOwner ? await store.listMilestoneActivities(project.id, milestoneOwner.milestone.id) : [];
  const activities = await store.listTaskActivities(project.id, task.id);
  const publicActivities = activities.map((activity) => {
    if (!activity.evidence?.resumePrompt) return activity;
    const { resumePrompt: _resumePrompt, ...evidence } = activity.evidence;
    return { ...activity, evidence };
  });
  const projection = projectTaskActivities(
    activities,
    task.currentExecution?.workActivityId ?? task.workActivityId,
  );
  const currentExecution = task.currentExecution
    ? {
        attemptId: task.currentExecution.attemptId,
        action: task.currentExecution.action,
        status: task.currentExecution.status,
        workActivityId: task.currentExecution.workActivityId ?? null,
        threadId: task.currentExecution.threadId ?? null,
        turnId: task.currentExecution.turnId ?? null,
        ...(task.currentExecution.queuedReply ? { queuedReply: task.currentExecution.queuedReply } : {}),
        scheduledResume: task.currentExecution.scheduledResume
          ? {
              reason: task.currentExecution.scheduledResume.reason,
              resumeAt: task.currentExecution.scheduledResume.resumeAt,
            }
          : null,
      }
    : null;
  const currentDecisionRequest =
    (task.currentExecution?.status === "waiting_for_input" || task.currentExecution?.status === "queued_reply") &&
    task.currentExecution.submittedActivityId
      ? (activities.find(
          ({ id, type }) =>
            id === task.currentExecution?.submittedActivityId &&
            type === "decision_requested",
        ) ?? null)
      : null;

  return {
    task: {
      id: task.id,
      projectId: task.projectId,
      source: task.source ?? null,
      replyTarget: task.replyTarget ?? null,
      milestoneId: task.milestoneId ?? null,
      milestoneTitle: milestoneOwner?.milestone.title ?? null,
      milestoneWait: milestoneOwner ? milestoneTaskWait(milestoneOwner.milestone, milestoneActivities, task.id, project) : null,
      title: task.title,
      taskDocumentPath: task.taskDocumentPath ?? null,
      description: task.description,
      acceptanceCriteria: task.acceptanceCriteria,
      order: task.order,
      status: task.status,
      ...createTaskDisplay(waits, task),
      requestedAction: task.requestedAction,
      executionStatus: task.currentExecution?.status ?? null,
      currentExecution,
      modelRouting: task.currentExecution?.modelRouting ?? null,
      cancellation: task.cancellation ?? null,
      canCancel: taskCanBeCancelled(project, task),
      reviewCount: projection.conversations.reviewCount,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    },
    activities: publicActivities,
    currentDecisionRequest,
    decisionReply: taskDecisionReply(project, task, activities),
  };
}
