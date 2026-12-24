import { assertWorkCommunication } from "../domain/work-source.js";
import {
  taskDecisionReply,
  projectDecisionReply,
  milestoneDecisionReply,
  type DecisionReplyInput,
  type DecisionReplyTarget,
} from "../domain/decision-reply.js";
import {
  validateTaskDefinitionUpdate,
  applyTaskDefinitionChanges,
} from "../domain/task-definition.js";
import { validateMilestonePlan } from "../domain/milestone-plan.js";
import { projectMilestoneActivities } from "../domain/milestone-activity.js";
import type {
  Milestone,
  MilestoneActivity,
  MilestoneReport,
  CreateMilestoneInput,
  UpdateMilestoneDefinitionInput,
  TaskDiscoveryInput,
} from "../domain/milestone.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  InvalidTaskReportError,
  WorkflowConflictError,
} from "../domain/errors.js";
import {
  findProjectArchiveBlocker,
  isProjectArchived,
  projectCanSchedule,
  type ProjectArchiveBlocker,
} from "../domain/project.js";
import { advancePlanning, markPlanningEvaluated } from "../domain/planning.js";
import { hasProductFacts } from "../domain/product-facts.js";
import {
  createTaskLifecycleActivity,
  createTaskReportActivity,
  projectTaskActivities,
  taskActivityMatchesReport,
  taskReportFromActivity,
} from "../domain/task-activity.js";
import type {
  CancellationInput,
  CodriveCommand,
  CodriveEvent,
  CreateProjectInput,
  CreateTaskInput,
  ExecutionStatus,
  Project,
  ProjectControlAction,
  ProductDocumentChange,
  ProjectReport,
  InspectionReport,
  RecordInspectionInput,
  ProjectSnapshot,
  Task,
  TaskActivity,
  TaskDefinitionChanges,
  TaskExecutionIdentity,
  TaskReport,
  UpdateTaskDefinitionInput,
  LifecycleEventSource,
  ModelRoutingSettings,
} from "../domain/types.js";
import {
  applyTaskReport,
  requestsReview,
  startTaskExecution,
  statusForTaskAction,
  taskCanBeCancelled,
  taskHasActiveTurn,
  validateTaskReport,
} from "../domain/workflow.js";
import type { ProjectStore } from "../infrastructure/project-store.js";
import { readTaskDocument } from "../infrastructure/task-document.js";
import {
  LifecycleRecorder,
  projectLifecycleState,
  taskLifecycleState,
} from "./lifecycle-recorder.js";
import {
  PlanningCoordinator,
  assertPlanningReportIdentity,
} from "./planning-coordinator.js";
import type { PlanningExecutor } from "./planning-executor.js";
import type { RepositoryPathResolver } from "./repository-path-resolver.js";
import { isThreadWriterConflict, usesInspectionConversation, type DispatchRequest, type TaskDispatcher, type TurnDispatchResult } from "./task-dispatcher.js";
import {
  type CodexTurnFailure,
  defaultModelCapacityRetryDelaysMs,
  defaultModelCapacityRetryResetAfterMs,
  defaultModelPrimaryProbeAfterMs,
  initialModelRouting,
  isRetryDue,
  markRetryStarted,
  planTurnFailureRecovery,
  prepareModelRoutingForTurn,
  resetCapacityFailuresAfterStableTurn,
} from "./model-routing.js";

export interface WorkflowEngineOptions {
  maxConcurrentTasks: number;
  models: ModelRoutingSettings;
  modelCapacityRetryDelaysMs?: readonly number[];
  modelCapacityRetryResetAfterMs?: number;
  modelPrimaryProbeAfterMs?: number;
  executionLeaseMs?: number;
  now?: () => string;
  createId?: (prefix: string) => string;
}

interface TaskTurnRecovery {
  resumePersistedThread: true;
  recoveredTurnId?: string;
  previousTask?: Task;
}

interface AcceptedProductDocumentChange {
  decisionSummary: string;
  digest: string;
}

const activeExecutionStatuses = new Set([
  "pending",
  "running",
  "retry_scheduled",
  "awaiting_report",
]);
const inFlightExecutionStatuses = new Set(["running", "awaiting_report"]);
const reportableExecutionStatuses = new Set([
  ...activeExecutionStatuses,
  "waiting_for_input",
  "waiting_for_resume",
  "queued_reply",
]);
const reportSubmissionStatuses = new Set([
  "pending",
  "running",
  "awaiting_report",
  "waiting_for_input",
]);
export class WorkflowEngine {
  readonly lifecycle: LifecycleRecorder;
  private readonly now: () => string;
  private readonly createId: (prefix: string) => string;
  private readonly executionLeaseMs: number;
  private readonly modelCapacityRetryDelaysMs: readonly number[];
  private readonly modelCapacityRetryResetAfterMs: number;
  private readonly modelPrimaryProbeAfterMs: number;
  private maxConcurrentTasks: number;
  private models: ModelRoutingSettings;
  private readonly planningCoordinator: PlanningCoordinator | undefined;
  private operation: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: ProjectStore,
    private readonly dispatcher: TaskDispatcher,
    private readonly options: WorkflowEngineOptions,
    private readonly repositoryPaths: RepositoryPathResolver,
    planningExecutor?: PlanningExecutor,
    lifecycle?: LifecycleRecorder,
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId =
      options.createId ?? ((prefix) => `${prefix}_${randomUUID()}`);
    this.executionLeaseMs = options.executionLeaseMs ?? 6 * 60 * 60 * 1000;
    this.modelCapacityRetryDelaysMs =
      options.modelCapacityRetryDelaysMs ?? defaultModelCapacityRetryDelaysMs;
    this.modelCapacityRetryResetAfterMs =
      options.modelCapacityRetryResetAfterMs ??
      defaultModelCapacityRetryResetAfterMs;
    this.modelPrimaryProbeAfterMs =
      options.modelPrimaryProbeAfterMs ?? defaultModelPrimaryProbeAfterMs;
    this.maxConcurrentTasks = options.maxConcurrentTasks;
    this.models = options.models;
    this.lifecycle =
      lifecycle ??
      new LifecycleRecorder(store, {
        now: this.now,
        createId: this.createId,
      });
    this.planningCoordinator = planningExecutor
      ? new PlanningCoordinator(this.store, planningExecutor, {
          now: this.now,
          createId: this.createId,
          leaseExpiration: () => this.leaseExpiration(),
          modelSettings: (project) => this.modelSettingsFor(project),
          modelCapacityRetryDelaysMs: this.modelCapacityRetryDelaysMs,
          modelCapacityRetryResetAfterMs: this.modelCapacityRetryResetAfterMs,
          modelPrimaryProbeAfterMs: this.modelPrimaryProbeAfterMs,
          recordEvent: async (event) => {
            await this.recordEvent(event);
          },
        })
      : undefined;
  }

  execute(
    command: CodriveCommand,
    source: LifecycleEventSource = "http",
  ): Promise<unknown> {
    const commandId = this.createId("command");
    const startedAt = Date.now();
    return this.lifecycle.run(
      {
        source,
        component: "http",
        commandId,
        correlationId: commandId,
      },
      async () => {
        let target = await this.commandTarget(command);
        const received = await this.lifecycle.record({
          type: "command.received",
          ...target,
          result: "received",
          data: commandSummary(command),
        });
        return this.lifecycle.run(
          {
            source,
            component: "workflow",
            commandId,
            correlationId: commandId,
            causationId: received.eventId,
          },
          async () => {
            try {
              const result = await this.dispatchCommand(command, source);
              target = target.projectId ? target : commandResultTarget(result);
              await this.lifecycle.record({
                type: "command.succeeded",
                ...target,
                result: "succeeded",
                durationMs: Date.now() - startedAt,
                data: commandSummary(command),
              });
              return result;
            } catch (error) {
              await this.lifecycle.record({
                type: "command.rejected",
                ...target,
                result: "rejected",
                reason: error instanceof Error ? error.message : String(error),
                durationMs: Date.now() - startedAt,
                data: commandSummary(command),
              });
              throw error;
            }
          },
        );
      },
    );
  }

  private dispatchCommand(
    command: CodriveCommand,
    source: LifecycleEventSource,
  ): Promise<unknown> {
    switch (command.type) {
      case "decision.reply":
        return this.replyToDecision(command.payload);
      case "milestone.create":
        return this.createMilestone(command.payload);
      case "milestone.update_definition":
        return this.updateMilestoneDefinition(command.payload);
      case "milestone.report":
        return this.submitMilestoneReport(command.payload);
      case "task.report_discovery":
        return this.reportDiscovery(command.payload);
      case "project.register":
        return this.registerProject(command.payload);
      case "project.record_inspection":
        return this.recordInspection(command.payload);
      case "project.add_work":
        return this.addProjectWork(
          command.payload.projectId,
          command.payload.tasks,
          command.payload.decisionSummary,
          command.payload.productDocumentChange,
        );
      case "project.control":
        if (command.payload.action === "retry") {
          return this.retryProject(command.payload.projectId);
        }
        if (command.payload.action === "cancel") {
          return this.cancelProject(
            command.payload.projectId,
            cancellationInput(command.payload, source),
          );
        }
        return this.controlProject(
          command.payload.projectId,
          command.payload.action,
        );
      case "project.update_product_document":
        return this.updateProductDocument(
          command.payload.projectId,
          command.payload,
        );
      case "task.update_definition":
        return this.updateTaskDefinition(command.payload);
      case "task.control":
        switch (command.payload.action) {
          case "receive_wakeup":
            return this.receiveWakeup(command.payload);
          case "retry":
            return this.retryTask(command.payload.taskId);
          case "continue":
            return this.continueTaskNow(command.payload.taskId);
          case "reschedule":
            return this.rescheduleTaskResume(
              command.payload.taskId,
              command.payload.resumeAt,
            );
          case "cancel":
            return this.cancelTask(
              command.payload.taskId,
              cancellationInput(command.payload, source),
            );
        }
      case "task.report":
        return this.submitReport(command.payload);
      case "project.report":
        return this.submitProjectReport(command.payload);
    }
  }

  reconcile(): Promise<void> {
    return this.enqueue(() => this.reconcileInternal());
  }

  recoverProjectsWithoutActiveWork(): Promise<void> {
    return this.enqueue(async () => {
      await this.reconcileInternal();
      await this.recordSuppressedPlanningRecovery();
    });
  }

  async availableTaskSlots(projectId: string): Promise<number> {
    const snapshot = await this.store.getProject(projectId);
    if (
      !snapshot ||
      !projectCanSchedule(snapshot.project) ||
      !(await this.productDocumentIsCurrent(snapshot.project))
    ) {
      return 0;
    }
    const execution = snapshot.project.currentExecution;
    if (
      execution?.action === "select_tasks" &&
      activeExecutionStatuses.has(execution.status) &&
      execution.selectionCapacity !== undefined
    ) {
      return execution.selectionCapacity;
    }
    return availableProjectPlanningCapacity(
      snapshot,
      projectConcurrencyLimit(snapshot.project, this.maxConcurrentTasks),
    );
  }

  updateRuntimeSettings(settings: {
    maxConcurrentTasks: number;
    models: ModelRoutingSettings;
  }): Promise<void> {
    return this.enqueue(async () => {
      this.maxConcurrentTasks = settings.maxConcurrentTasks;
      this.models = settings.models;
      await this.reconcileInternal();
    });
  }

  async readProjectModelConfig(
    projectId: string,
  ): Promise<ModelRoutingSettings | null> {
    const snapshot = await this.requireSnapshot(projectId);
    return snapshot.project.modelConfig ?? null;
  }

  updateProjectModelConfig(
    projectId: string,
    modelConfig: ModelRoutingSettings | null,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      const current = snapshot.project.modelConfig ?? null;
      if (
        current?.primary === modelConfig?.primary &&
        current?.fallback === modelConfig?.fallback &&
        current?.primaryReasoningEffort ===
          modelConfig?.primaryReasoningEffort &&
        current?.fallbackReasoningEffort ===
          modelConfig?.fallbackReasoningEffort
      ) {
        return snapshot.project;
      }

      const updated: Project = {
        ...snapshot.project,
        ...(modelConfig ? { modelConfig } : {}),
        updatedAt: this.now(),
      };
      if (!modelConfig) delete updated.modelConfig;
      await this.store.saveProject(updated);
      await this.recordEvent({
        type: "project.model_config_updated",
        projectId,
        before: projectLifecycleState(snapshot.project),
        after: projectLifecycleState(updated),
        data: {
          source: modelConfig ? "project" : "global",
          ...(modelConfig
            ? {
                primaryModel: modelConfig.primary,
                fallbackModel: modelConfig.fallback,
                primaryReasoningEffort: modelConfig.primaryReasoningEffort,
                fallbackReasoningEffort: modelConfig.fallbackReasoningEffort,
              }
            : {}),
        },
      });
      return updated;
    });
  }

  async milestoneContext(milestoneId: string) {
    const found = await this.enqueue(async () => {
      const current = await this.requireMilestone(milestoneId);
      if (this.planningCoordinator)
        current.milestone =
          await this.planningCoordinator.synchronizeConversation(
            current.milestone,
          );
      return current;
    });
    const snapshot = await this.requireSnapshot(found.project.id);
    const activities = await this.store.listMilestoneActivities(
      found.project.id,
      milestoneId,
    );
    return {
      project: snapshot.project,
      milestone: found.milestone,
      tasks: snapshot.tasks,
      activities,
      projection: projectMilestoneActivities(activities),
    };
  }

  createMilestone(input: CreateMilestoneInput): Promise<Milestone> {
    return this.enqueue(async () => {
      const { project } = await this.requireSnapshot(input.projectId);
      if (project.status === "cancelled" || isProjectArchived(project))
        throw new WorkflowConflictError("Project cannot accept a milestone");
      await this.validateTaskDocuments(
        project.repositoryPath,
        input.tasks ?? [],
      );
      const now = this.now();
      const milestone: Milestone = {
        id: this.createId("milestone"),
        projectId: project.id,
        title: input.title,
        description: input.description,
        acceptanceCriteria: input.acceptanceCriteria,
        definitionVersion: 1,
        status: "active",
        planning: {
          revision: 1,
          changedAt: now,
          changeReason: "project_registered",
        },
        createdAt: now,
        updatedAt: now,
      };
      await this.store.saveMilestone(project.id, milestone);
      if (input.tasks?.length)
        await this.store.addTasks(
          project.id,
          input.tasks.map((task) => ({ ...task, milestoneId: milestone.id })),
        );
      await this.recordEvent({
        type: "milestone.created",
        projectId: project.id,
        milestoneId: milestone.id,
        state: { milestone },
      });
      await this.revisePlanning(project.id, "manual_replan");
      await this.reconcileInternal();
      return (await this.requireMilestone(milestone.id)).milestone;
    });
  }

  updateMilestoneDefinition(
    input: UpdateMilestoneDefinitionInput,
  ): Promise<Milestone> {
    return this.enqueue(async () => {
      const { project, milestone } = await this.requireMilestone(
        input.milestoneId,
      );
      if (
        milestone.status !== "active" ||
        project.status === "cancelled" ||
        isProjectArchived(project)
      )
        throw new WorkflowConflictError("Milestone definition cannot change");
      if (
        milestone.definitionVersion !== input.expectedDefinitionVersion ||
        !input.decisionSummary.trim()
      )
        throw new WorkflowConflictError(
          "Milestone definition is stale or missing a decision",
        );
      const stopped = this.planningCoordinator
        ? await this.planningCoordinator.cancel(milestone)
        : milestone;
      const updated: Milestone = {
        ...stopped,
        ...input.changes,
        definitionVersion: milestone.definitionVersion + 1,
        planning: advancePlanning(
          milestone.planning,
          "manual_replan",
          this.now(),
        ),
        updatedAt: this.now(),
      };
      await this.store.saveMilestone(project.id, updated);
      await this.recordEvent({
        type: "milestone.definition_updated",
        projectId: project.id,
        milestoneId: milestone.id,
        decision: input.decisionSummary,
        state: { milestone: updated },
      });
      await this.revisePlanning(project.id, "manual_replan");
      await this.reconcileInternal();
      return (await this.requireMilestone(milestone.id)).milestone;
    });
  }

  reportDiscovery(input: TaskDiscoveryInput): Promise<MilestoneActivity> {
    return this.enqueue(async () => {
      const { project, task } = await this.requireTask(input.taskId);
      if (!task.milestoneId)
        throw new WorkflowConflictError("Discovery requires a milestone task");
      const activities = await this.store.listMilestoneActivities(
        project.id,
        task.milestoneId,
      );
      const existing = activities.find(
        (activity) =>
          activity.type === "discovery" &&
          activity.requestId === input.requestId &&
          activity.taskId === task.id,
      );
      if (existing) {
        if (
          existing.type !== "discovery" ||
          existing.attemptId !== input.attemptId ||
          existing.summary !== input.summary ||
          JSON.stringify(existing.evidence) !==
            JSON.stringify(input.evidence) ||
          JSON.stringify(existing.affectedTaskIds) !==
            JSON.stringify(input.affectedTaskIds ?? [])
        )
          throw new WorkflowConflictError(
            "Discovery conflicts with its existing receipt",
          );
        return existing;
      }
      if (
        task.currentExecution?.attemptId !== input.attemptId ||
        !reportableExecutionStatuses.has(task.currentExecution.status)
      )
        throw new WorkflowConflictError(
          "Discovery does not match current task execution",
        );
      if (!input.summary.trim() || !input.requestId.trim())
        throw new WorkflowConflictError(
          "Discovery requires a summary and request identity",
        );
      const activity: MilestoneActivity = {
        id: this.createId("milestone_activity"),
        projectId: project.id,
        milestoneId: task.milestoneId,
        type: "discovery",
        taskId: task.id,
        attemptId: input.attemptId,
        requestId: input.requestId,
        summary: input.summary,
        evidence: input.evidence,
        affectedTaskIds: input.affectedTaskIds ?? [],
        occurredAt: this.now(),
      };
      await this.recordMilestoneActivity(activity);
      await this.advanceMilestone(task.milestoneId);
      await this.reconcileInternal();
      return activity;
    });
  }

  submitMilestoneReport(report: MilestoneReport): Promise<Milestone> {
    return this.enqueue(async () => {
      const { project, milestone } = await this.requireMilestone(
        report.milestoneId,
      );
      const previous = (
        await this.store.listMilestoneActivities(project.id, milestone.id)
      )
        .filter(
          (activity) =>
            activity.type === "assessment" &&
            activity.report.reportOpportunityId === report.reportOpportunityId,
        )
        .at(-1);
      if (previous?.type === "assessment") {
        if (!isDeepStrictEqual(previous.report, report))
          throw new WorkflowConflictError(
            "Milestone report conflicts with accepted result",
          );
        if (!previous.appliedAt) await this.applyMilestoneAssessment(previous);
        return (await this.requireMilestone(milestone.id)).milestone;
      }
      assertPlanningReportIdentity(milestone, report);
      await this.validateMilestoneReport(project, milestone, report);
      const activity: Extract<MilestoneActivity, { type: "assessment" }> = {
        id: this.createId("milestone_activity"),
        projectId: project.id,
        milestoneId: milestone.id,
        type: "assessment",
        report,
        summary: report.summary,
        createdTaskIds: (report.plan?.tasks ?? []).map(() =>
          this.createId("task"),
        ),
        occurredAt: this.now(),
      };
      // 先保存确定的计划与任务身份，恢复只补全这份已经接受的结果。
      await this.recordMilestoneActivity(activity);
      await this.applyMilestoneAssessment(activity);
      await this.reconcileInternal();
      return (await this.requireMilestone(milestone.id)).milestone;
    });
  }

  private async validateMilestoneReport(
    project: Project,
    milestone: Milestone,
    report: MilestoneReport,
  ): Promise<void> {
    if (!(await this.productDocumentIsCurrent(project)))
      throw new WorkflowConflictError(
        "PROJECT.md has unrecorded changes; update product facts before milestone planning",
      );
    const snapshot = await this.requireSnapshot(project.id);
    const activities = await this.store.listMilestoneActivities(
      project.id,
      milestone.id,
    );
    validateMilestonePlan(snapshot, milestone, activities, report);
    await this.validateTaskDocuments(project.repositoryPath, [
      ...(report.plan?.tasks ?? []),
      ...(report.plan?.updates ?? []).map(({ changes }) => changes),
    ]);
  }

  private async validateTaskDocuments(
    repositoryPath: string,
    definitions: readonly { taskDocumentPath?: string }[],
  ): Promise<void> {
    for (const { taskDocumentPath } of definitions) {
      if (taskDocumentPath !== undefined) {
        await readTaskDocument(repositoryPath, taskDocumentPath);
      }
    }
  }

  private async applyMilestoneAssessment(
    activity: Extract<MilestoneActivity, { type: "assessment" }>,
  ): Promise<void> {
    const { report, projectId, milestoneId } = activity;
    const snapshot = await this.requireSnapshot(projectId);
    const unrelatedTasks = snapshot.tasks.filter(
      (task) => !activity.createdTaskIds.includes(task.id),
    );
    const firstOrder =
      Math.max(0, ...unrelatedTasks.map((task) => task.order)) + 1;
    const keyIds = new Map(
      (report.plan?.tasks ?? []).map((task, index) => [
        task.key,
        activity.createdTaskIds[index]!,
      ]),
    );
    const resolveIds = (ids: string[] | undefined) =>
      ids?.map((id) => keyIds.get(id) ?? id);
    for (const [index, addition] of (report.plan?.tasks ?? []).entries()) {
      const id = activity.createdTaskIds[index]!;
      if (await this.store.findTask(id)) continue;
      const { key: _key, ...definition } = addition;
      const task: Task = {
        ...definition,
        id,
        projectId,
        milestoneId,
        order: addition.order ?? firstOrder + index,
        status: "backlog",
        requestedAction: null,
        createdAt: activity.occurredAt,
        updatedAt: activity.occurredAt,
      };
      await this.store.saveTask(projectId, task);
      await this.recordEvent({
        type: "task.created",
        projectId,
        taskId: id,
        state: { task },
      });
    }
    for (const update of report.plan?.updates ?? []) {
      const found = await this.requireTask(update.taskId);
      const task = applyTaskDefinitionChanges(
        found.task,
        update.changes,
        activity.occurredAt,
      );
      await this.store.saveTask(projectId, task);
      await this.recordEvent({
        type: "task.definition_updated",
        projectId,
        taskId: task.id,
        state: { task },
        decision: report.summary,
      });
    }
    for (const cancellation of report.plan?.cancellations ?? []) {
      const found = await this.requireTask(cancellation.taskId);
      await this.cancelTaskInternal(found.project, found.task, {
        reason: cancellation.reason,
        decisionBasis: cancellation.decisionBasis,
        cancelledBy: "codex",
        cancelledAt: activity.occurredAt,
      });
    }
    const savedActivities = await this.store.listMilestoneActivities(
      projectId,
      milestoneId,
    );
    for (const [index, resolution] of (
      report.plan?.resolutions ?? []
    ).entries()) {
      const id = `${activity.id}_resolution_${index}`;
      if (savedActivities.some((saved) => saved.id === id)) continue;
      await this.recordMilestoneActivity({
        id,
        projectId,
        milestoneId,
        type: "resolution",
        assessmentActivityId: activity.id,
        occurredAt: activity.occurredAt,
        summary: resolution.summary,
        resolution: {
          ...resolution,
          ...(resolution.affectedTaskIds
            ? { affectedTaskIds: resolveIds(resolution.affectedTaskIds)! }
            : {}),
          ...(resolution.waitForTaskIds
            ? { waitForTaskIds: resolveIds(resolution.waitForTaskIds)! }
            : {}),
        },
      });
    }
    const current = (await this.requireMilestone(milestoneId)).milestone;
    const completed: Milestone = {
      ...current,
      status: report.outcome === "completed" ? "done" : "active",
      latestAssessmentActivityId: activity.id,
      planning: {
        ...current.planning,
        evaluatedRevision: report.planningRevision,
      },
      ...(current.currentExecution
        ? {
            currentExecution: {
              ...current.currentExecution,
              status: current.currentExecution.turnCompletedAt
                ? ("completed" as const)
                : current.currentExecution.status,
              result: report,
              finishedAt: this.now(),
            },
          }
        : {}),
      updatedAt: this.now(),
    };
    await this.store.saveMilestone(projectId, completed);
    const cancelledTaskIds = (report.plan?.cancellations ?? []).map(
      ({ taskId }) => taskId,
    );
    // 同轮已消解的等待无需重评；仍等待已取消交付的任务需要负责人继续处置。
    if (
      completed.status === "active" &&
      cancelledTaskIds.length &&
      (await this.milestoneWaitsForTasks(projectId, milestoneId, cancelledTaskIds))
    )
      await this.advanceMilestone(milestoneId);
    await this.recordMilestoneActivity({ ...activity, appliedAt: this.now() });
    await this.recordEvent({
      type:
        report.outcome === "completed"
          ? "milestone.completed"
          : "milestone.assessed",
      projectId,
      milestoneId,
      state: { milestone: completed },
    });
    await this.enforceMilestoneRestrictions(projectId);
    await this.revisePlanning(projectId, "manual_replan");
  }

  recoverAcceptedMilestonePlans(): Promise<void> {
    return this.enqueue(() => this.recoverMilestonePlans());
  }

  private async recoverMilestonePlans(): Promise<void> {
    for (const snapshot of await this.store.listProjects()) {
      const activities = await this.store.listMilestoneActivities(
        snapshot.project.id,
      );
      const assessments = new Map<
        string,
        Extract<MilestoneActivity, { type: "assessment" }>
      >();
      for (const activity of activities)
        if (activity.type === "assessment")
          assessments.set(activity.id, activity);
      for (const assessment of assessments.values())
        if (!assessment.appliedAt)
          await this.applyMilestoneAssessment(assessment);
    }
  }

  private async recordMilestoneActivity(
    activity: MilestoneActivity,
  ): Promise<void> {
    await this.recordEvent({
      type: "milestone.activity_recorded",
      projectId: activity.projectId,
      milestoneId: activity.milestoneId,
      data: { milestoneActivity: activity },
    });
  }

  private async requireMilestone(id: string) {
    const found = await this.store.findMilestone(id);
    if (!found) throw new WorkflowConflictError(`Milestone ${id} not found`);
    return found;
  }

  private async validateTaskMilestone(
    project: Project,
    milestoneId?: string,
  ): Promise<void> {
    if (!milestoneId) return;
    const found = await this.requireMilestone(milestoneId);
    if (found.project.id !== project.id || found.milestone.status !== "active")
      throw new WorkflowConflictError(
        "Task requires an active milestone in the same project",
      );
  }

  private async advanceMilestone(milestoneId: string): Promise<void> {
    const { milestone } = await this.requireMilestone(milestoneId);
    if (milestone.status !== "active") return;
    const updated = {
      ...milestone,
      planning: advancePlanning(
        milestone.planning,
        "manual_replan",
        this.now(),
      ),
      updatedAt: this.now(),
    };
    await this.store.saveMilestone(milestone.projectId, updated);
    await this.recordEvent({
      type: "milestone.planning_changed",
      projectId: milestone.projectId,
      milestoneId,
      state: { milestone: updated },
    });
  }

  private async reassessMilestoneAfterTaskEnd(task: Task): Promise<void> {
    const { projectId, milestoneId } = task;
    if (!milestoneId) return;
    const snapshot = await this.requireSnapshot(projectId);
    const milestone = snapshot.milestones.find(({ id }) => id === milestoneId)!;
    if (milestone.status !== "active") return;
    const memberTasks = snapshot.tasks.filter(
      (member) => member.milestoneId === milestoneId,
    );
    const allTasksEnded = memberTasks.every((task) =>
      ["done", "cancelled"].includes(task.status),
    );
    if (
      allTasksEnded ||
      (await this.milestoneWaitsForTasks(projectId, milestoneId, [task.id]))
    )
      await this.advanceMilestone(milestoneId);
  }

  private async milestoneWaitsForTasks(
    projectId: string,
    milestoneId: string,
    taskIds: readonly string[],
  ): Promise<boolean> {
    const activities = await this.store.listMilestoneActivities(
      projectId,
      milestoneId,
    );
    const { unresolvedActivities } = projectMilestoneActivities(activities);
    return unresolvedActivities.some(
      (activity) =>
        activity.type === "resolution" &&
        activity.resolution.waitForTaskIds?.some((id) => taskIds.includes(id)),
    );
  }

  private async restrictedTaskIds(projectId: string): Promise<Set<string>> {
    const snapshot = await this.requireSnapshot(projectId);
    const restricted = new Set<string>();
    for (const milestone of snapshot.milestones) {
      const projection = projectMilestoneActivities(
        await this.store.listMilestoneActivities(projectId, milestone.id),
      );
      for (const id of projection.restrictedTaskIds) restricted.add(id);
    }
    return restricted;
  }

  private async taskCanContinue(
    project: Project,
    task: Task,
  ): Promise<boolean> {
    return (
      projectCanSchedule(project) &&
      !(await this.restrictedTaskIds(project.id)).has(task.id)
    );
  }

  private async resumeRestrictedTaskContinuations(): Promise<void> {
    const snapshots = await this.store.listProjects();
    for (const snapshot of snapshots) {
      if (!projectCanSchedule(snapshot.project)) continue;
      for (const task of snapshot.tasks) {
        if (
          task.currentExecution?.status !== "interrupted" ||
          !task.requestedAction ||
          ["done", "cancelled"].includes(task.status)
        )
          continue;
        if (!(await this.taskCanContinue(snapshot.project, task))) continue;
        const current = await this.requireSnapshot(snapshot.project.id);
        if (
          countActiveTasks(current.tasks) >=
          projectConcurrencyLimit(current.project, this.maxConcurrentTasks)
        )
          continue;
        const execution = task.currentExecution;
        const pending: Task = {
          ...task,
          currentExecution: { ...execution, status: "pending" },
          updatedAt: this.now(),
        };
        delete pending.currentExecution!.turnId;
        delete pending.currentExecution!.turnCompletedAt;
        delete pending.currentExecution!.finishedAt;
        await this.store.saveTask(current.project.id, pending);
        const recovery = {
          resumePersistedThread: true as const,
          previousTask: task,
          ...(execution.turnId ? { recoveredTurnId: execution.turnId } : {}),
        };
        if (execution.reportReminderCount)
          await this.continueTaskReportRequest(
            current.project,
            pending,
            recovery,
          );
        else
          await this.continueTaskDispatch(current.project, pending, recovery);
      }
    }
  }

  private async deferRestrictedTaskTurn(
    project: Project,
    task: Task,
  ): Promise<Task> {
    if (
      !(await this.restrictedTaskIds(project.id)).has(task.id) ||
      !task.currentExecution ||
      ["waiting_for_input", "waiting_for_resume", "queued_reply"].includes(
        task.currentExecution.status,
      )
    )
      return task;
    const deferred: Task = {
      ...task,
      currentExecution: {
        ...task.currentExecution,
        status: "interrupted",
        finishedAt: this.now(),
      },
    };
    await this.store.saveTask(project.id, deferred);
    return deferred;
  }

  private async enforceMilestoneRestrictions(projectId: string): Promise<void> {
    const snapshot = await this.requireSnapshot(projectId);
    const restricted = await this.restrictedTaskIds(projectId);
    for (const task of snapshot.tasks) {
      if (!restricted.has(task.id) || !task.currentExecution) continue;
      const execution = task.currentExecution;
      if (
        execution.status === "retry_scheduled" ||
        (execution.status === "pending" && !execution.turnId) ||
        (execution.status === "awaiting_report" && (execution.turnCompletedAt || !execution.turnId))
      ) {
        await this.store.saveTask(projectId, {
          ...task,
          currentExecution: { ...execution, status: "interrupted" },
        });
      } else if (inFlightExecutionStatuses.has(execution.status)) {
        try {
          await this.dispatcher.interrupt(
            await this.taskDispatchRequest(snapshot.project, task),
          );
        } catch (error) {
          await this.recordEvent({
            type: "turn.interrupt_failed",
            projectId,
            taskId: task.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  replyToDecision(
    input: DecisionReplyInput,
  ): Promise<Task | Project | Milestone> {
    return this.enqueue(async () => {
      const message = input.message.trim();
      if (!message || message.length > 20_000)
        throw new WorkflowConflictError("请填写回复，长度不超过 20000 字。");
      try {
        if (input.scope === "task")
          return await this.replyToTaskDecision(input, message);
        if (input.scope === "milestone") {
          const { project, milestone } = await this.requireMilestone(input.id);
          if (!projectCanSchedule(project))
            throw new WorkflowConflictError(
              "请先恢复项目运行，再回复当前问题。",
            );
          const activities = await this.store.listMilestoneActivities(
            project.id,
            milestone.id,
          );
          this.assertCurrentDecision(
            input,
            milestoneDecisionReply(project, milestone, activities),
          );
          return await this.requirePlanningCoordinator().replyToDecision(
            milestone,
            message,
          );
        }
        const { project } = await this.requireSnapshot(input.id);
        this.assertCurrentDecision(input, projectDecisionReply(project));
        return await this.requirePlanningCoordinator().replyToDecision(
          project,
          message,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (
          /another (?:app|process)|already (?:in use|opened|loaded|has an active writer)|thread.*(?:locked|ownership)|different app/i.test(
            reason,
          )
        )
          throw new WorkflowConflictError(
            "该会话仍被 Codex App 或其他应用占用，请先在那边释放会话，再重新发送；当前问题仍保留。",
          );
        throw error;
      }
    });
  }

  private assertCurrentDecision(
    input: DecisionReplyTarget,
    target: DecisionReplyTarget | null,
  ): void {
    if (
      !target ||
      target.scope !== input.scope ||
      target.id !== input.id ||
      target.reportOpportunityId !== input.reportOpportunityId
    )
      throw new WorkflowConflictError(
        "当前问题已变化、已回复，或上一轮仍在结束中，请刷新后重试。",
      );
  }

  private async taskResumeWait(project: Project, task: Task): Promise<string | null> {
    if (!(await this.taskCanContinue(project, task)))
      throw new WorkflowConflictError(
        "当前任务仍在等待里程碑决定或前置任务，请先处理对应事项。",
      );
    const snapshot = await this.requireSnapshot(project.id);
    if (
      countActiveTasks(snapshot.tasks) >=
      projectConcurrencyLimit(project, this.maxConcurrentTasks)
    )
      return "项目当前运行名额已满，请等待正在执行的任务结束后再回复。";
    return null;
  }

  private async replyToTaskDecision(
    input: DecisionReplyInput,
    message: string,
  ): Promise<Task> {
    const { project, task } = await this.requireTask(input.id);
    const activities = await this.store.listTaskActivities(project.id, task.id);
    this.assertCurrentDecision(
      input,
      taskDecisionReply(project, task, activities),
    );
    const wait = await this.taskResumeWait(project, task);
    const queueable = task.requestedAction === "work";
    if (wait && !queueable) throw new WorkflowConflictError(wait);
    if (!wait) {
      const started = await this.startTaskReply(project, task, message);
      if (started) return started;
      if (!queueable) throw new WorkflowConflictError("原会话仍在处理上一轮，请等它结束后再发送。");
    }

    return this.queueTaskReply(project, task, message);
  }

  private async queueTaskReply(project: Project, task: Task, message: string): Promise<Task> {
    const queuedAt = this.now();
    const queued: Task = {
      ...task,
      status: "working",
      currentExecution: {
        ...task.currentExecution!,
        status: "queued_reply",
        queuedReply: { message, queuedAt },
      },
      updatedAt: queuedAt,
    };
    await this.store.saveTask(project.id, queued);
    await this.recordEvent({
      type: "decision.reply_queued",
      projectId: project.id,
      taskId: task.id,
      attemptId: queued.currentExecution!.attemptId,
      threadId: queued.currentExecution!.threadId!,
      before: taskLifecycleState(task),
      after: taskLifecycleState(queued),
    });
    return queued;
  }

  private async startTaskReply(project: Project, task: Task, message: string): Promise<Task | null> {
    const threadId = task.currentExecution!.threadId!;
    const taskForTurn = this.prepareTaskForTurn(project, task, {
      rotateReportOpportunity: true,
    });
    const execution = taskForTurn.currentExecution!;
    const pending: Task = {
      ...taskForTurn,
      status: statusForTaskAction(execution.action),
      currentExecution: { ...execution, status: "pending" },
    };
    delete pending.currentExecution!.turnId;
    delete pending.currentExecution!.turnCompletedAt;
    delete pending.currentExecution!.finishedAt;
    delete pending.currentExecution!.reportReminderCount;
    delete pending.currentExecution!.queuedReply;
    const request = await this.taskDispatchRequest(project, pending);
    // 排队期间保留原话，直到 App Server 接收。重启时仍按答复恢复，避免变成普通合入指令。
    const queued = execution.status === "queued_reply";
    const start = async (): Promise<TurnDispatchResult> => {
      await this.dispatcher.resumeThread(request, threadId);
      if (await this.dispatcher.isThreadActive(threadId)) return { status: "conversation_active" };
      if (!queued) await this.store.saveTask(project.id, pending);
      return this.dispatcher.replyToDecision(request, threadId, message);
    };
    let dispatch: TurnDispatchResult;
    try {
      dispatch = execution.action === "work"
        ? await dispatchWhenAvailable(threadId, start)
        : await start();
    } catch (error) {
      if (!queued) {
        await this.store.saveTask(project.id, task);
        throw error;
      }
      // App Server 重连期间仍保存用户原话，交给下一次恢复扫描。
      await this.recordRecoverySuppressed(project.id, task, execution.attemptId, "queued_reply_dispatch_failed");
      return null;
    }
    if (dispatch.status === "conversation_active") {
      if (dispatch.writerConflict) {
        const waiting = queued ? task : await this.queueTaskReply(project, task, message);
        await this.queueWakeup(project, waiting);
        return queued ? null : waiting;
      }
      if (!queued) await this.store.saveTask(project.id, task);
      return null;
    }
    const turnId = dispatch.turnId;
    const turnStartedAt = this.now();
    const running: Task = {
      ...pending,
      currentExecution: {
        ...pending.currentExecution!,
        status: "running",
        turnId,
        turnStartedAt,
        leaseExpiresAt: this.leaseExpiration(),
      },
      updatedAt: turnStartedAt,
    };
    await this.store.saveTask(project.id, running);
    await this.recordEvent({
      type: "decision.replied",
      projectId: project.id,
      taskId: task.id,
      attemptId: execution.attemptId,
      threadId,
      turnId,
      before: taskLifecycleState(task),
      after: taskLifecycleState(running),
    });
    await this.recordEvent({
      type: "turn.started",
      projectId: project.id,
      taskId: task.id,
      attemptId: execution.attemptId,
      threadId,
      turnId,
      before: taskLifecycleState(task),
      after: taskLifecycleState(running),
    });
    return running;
  }

  async observePlanningTurn(threadId: string, turnId: string): Promise<void> {
    return this.enqueue(async () => {
      const found = await this.store.findMilestoneByThreadId(threadId);
      if (found) {
        if (found.milestone.currentExecution?.turnId === turnId) return;
        await this.advanceMilestone(found.milestone.id);
        await this.requirePlanningCoordinator().adoptTurn(
          (
            await this.requireMilestone(found.milestone.id)
          ).milestone,
          turnId,
        );
        return;
      }
      const snapshot = (await this.store.listProjects()).find(
        (item) => item.project.planningThreadId === threadId,
      );
      if (snapshot && snapshot.project.currentExecution?.turnId !== turnId)
        await this.requirePlanningCoordinator().adoptTurn(
          snapshot.project,
          turnId,
        );
    });
  }

  async synchronizeProjectContext(projectId: string): Promise<void> {
    return this.enqueue(async () => {
      const { project } = await this.requireSnapshot(projectId);
      await this.planningCoordinator?.synchronizeConversation(project);
    });
  }

  async recoverMilestoneExecution(
    milestoneId: string,
    attemptId: string,
    observedTurnId: string | undefined,
    decision: "complete" | "keep_running" | "recover",
  ): Promise<void> {
    return this.enqueue(async () => {
      const { project, milestone } = await this.requireMilestone(milestoneId);
      const execution = milestone.currentExecution;
      if (
        !projectCanSchedule(project) ||
        !execution ||
        execution.attemptId !== attemptId ||
        execution.turnId !== observedTurnId
      )
        return;
      if (decision === "keep_running") {
        await this.requirePlanningCoordinator().renewLease<Milestone>(
          milestoneId,
          attemptId,
        );
        return;
      }
      // 已接纳的评估结果在轮次中断后仍然有效，恢复只收尾，不重复请求评估。
      if ((decision === "complete" || execution.result) && execution.turnId) {
        const completed =
          await this.requirePlanningCoordinator().completeTurn<Milestone>(
            milestoneId,
            attemptId,
            execution.turnId,
          );
        if (completed.currentExecution?.result)
          await this.store.saveMilestone(project.id, {
            ...completed,
            currentExecution: {
              ...completed.currentExecution,
              status: "completed",
            },
          });
        await this.reconcileInternal();
        return;
      }
      if (
        this.hasRunningPlanning(
          await this.requireSnapshot(project.id),
          milestone.id,
        )
      )
        return;
      if (execution.status === "pending")
        await this.requirePlanningCoordinator().resume(milestone, attemptId);
      else
        await this.requirePlanningCoordinator().restart(milestone, attemptId);
    });
  }

  async completeMilestoneTurn(
    milestoneId: string,
    attemptId: string,
    turnId: string,
  ): Promise<void> {
    return this.enqueue(async () => {
      const milestone =
        await this.requirePlanningCoordinator().completeTurn<Milestone>(
          milestoneId,
          attemptId,
          turnId,
        );
      if (
        milestone.currentExecution?.result &&
        milestone.currentExecution.turnId === turnId
      ) {
        await this.store.saveMilestone(milestone.projectId, {
          ...milestone,
          currentExecution: {
            ...milestone.currentExecution,
            status: "completed",
            finishedAt: this.now(),
          },
        });
      }
      await this.reconcileInternal();
    });
  }

  async failMilestoneTurn(
    milestoneId: string,
    attemptId: string,
    failure: CodexTurnFailure,
  ): Promise<void> {
    return this.enqueue(async () => {
      await this.requirePlanningCoordinator().failTurn<Milestone>(
        milestoneId,
        attemptId,
        failure,
      );
      await this.reconcileInternal();
    });
  }

  registerProject(input: CreateProjectInput): Promise<ProjectSnapshot> {
    return this.enqueue(async () => {
      const created = await this.store.createProject(input);
      await this.store.saveProject({
        ...created.project,
        planning: {
          ...created.project.planning,
          concurrencyLimit: this.maxConcurrentTasks,
        },
      });
      await this.reconcileInternal();
      return (await this.store.getProject(created.project.id))!;
    });
  }

  addProjectWork(
    projectId: string,
    tasks: CreateTaskInput[],
    decisionSummary: string,
    productDocumentChange?: Omit<ProductDocumentChange, "decisionSummary">,
  ): Promise<ProjectSnapshot> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      const added = await this.registerWork(snapshot, tasks, decisionSummary, productDocumentChange);
      if (!added.length) return snapshot;
      await this.reconcileInternal();
      return this.requireSnapshot(projectId);
    });
  }

  private recordInspection(input: RecordInspectionInput): Promise<InspectionReport> {
    return this.enqueue(async () => {
      const { projectId, date, markdown, tasks } = input;
      const snapshot = await this.requireSnapshot(projectId);
      if (isProjectArchived(snapshot.project) || snapshot.project.status === "cancelled") {
        throw new WorkflowConflictError("归档或取消的项目已停止巡检。");
      }
      const added = await this.registerWork(snapshot, tasks.map(({ business, ...task }) => ({
        ...task,
        source: { kind: "inspection", requestId: date, ...(business ? { business } : {}) },
      })), date + " 巡检登记调查任务");
      // 请求重投沿用同一批任务，次日即使标题相同也独立登记。
      const batch = added.length ? added : snapshot.tasks.filter(({ source }) =>
        source?.kind === "inspection" && source.requestId === date);
      const report = { date, markdown, taskIds: batch.map((task) => task.id) };
      await this.recordEvent({ type: "project.inspection_recorded", projectId, data: report });
      if (tasks.length) await this.reconcileInternal();
      return report;
    });
  }

  private async registerWork(
    snapshot: ProjectSnapshot,
    tasks: CreateTaskInput[],
    decisionSummary: string,
    productDocumentChange?: Omit<ProductDocumentChange, "decisionSummary">,
  ): Promise<Task[]> {
    const projectId = snapshot.project.id;
    const pendingTasks = this.unregisteredProjectWork(snapshot.tasks, tasks);
    if (pendingTasks.length === 0) return [];
    if (snapshot.project.status === "cancelled") {
      throw new WorkflowConflictError(
        `Cancelled project ${projectId} cannot accept work`,
      );
    }
    if (!decisionSummary.trim())
      throw new WorkflowConflictError("Work requires a decision summary");
    await this.validateTaskDocuments(snapshot.project.repositoryPath, pendingTasks);
    const acceptedDocument = productDocumentChange
      ? await this.acceptProductDocumentChange(snapshot.project, {
          ...productDocumentChange,
          decisionSummary,
        })
      : undefined;
    if (
      !acceptedDocument &&
      !(await this.productDocumentIsCurrent(snapshot.project))
    )
      throw new WorkflowConflictError("PROJECT.md has unrecorded changes");
    for (const task of pendingTasks)
      await this.validateTaskMilestone(snapshot.project, task.milestoneId);
    const added = await this.store.addTasks(projectId, pendingTasks);
    const currentProject = hasActiveProjectExecution(snapshot.project)
      ? await this.requirePlanningCoordinator().cancel(snapshot.project)
      : snapshot.project;
    const changedAt = this.now();
    const project: Project = {
      ...currentProject,
      ...(acceptedDocument
        ? {
            productFacts: {
              revision: currentProject.productFacts.revision + 1,
              digest: acceptedDocument.digest,
              changedAt,
            },
          }
        : {}),
      status: "active",
      requestedAction: null,
      planning: advancePlanning(
        currentProject.planning,
        "work_added",
        changedAt,
        this.maxConcurrentTasks,
      ),
      updatedAt: changedAt,
    };
    await this.store.saveProject(project);
    if (acceptedDocument)
      await this.recordProductDocumentChange(
        snapshot.project,
        project,
        acceptedDocument,
      );
    await this.recordSupersededSelection(
      snapshot.project,
      project,
      "work_added",
    );
    await this.recordEvent({
      type: "project.work_added",
      projectId,
      before: projectLifecycleState(snapshot.project),
      after: projectLifecycleState(project),
      data: { taskCount: pendingTasks.length, decisionSummary },
    });
    await this.recordPlanningRevision(
      project,
      snapshot.project.planning.revision,
    );
    for (const id of new Set(pendingTasks.map((task) => task.milestoneId)))
      if (id) await this.advanceMilestone(id);
    return added;
  }

  private unregisteredProjectWork(existing: Task[], inputs: CreateTaskInput[]): CreateTaskInput[] {
    for (const input of inputs) assertWorkCommunication(input);
    const requestGroups = new Map<string, CreateTaskInput[]>();
    for (const input of inputs) {
      if (!input.source) continue;
      const key = `${input.source.kind}:${input.source.requestId}`;
      const group = requestGroups.get(key) ?? [];
      group.push(input);
      requestGroups.set(key, group);
    }
    const registeredRequests = new Set<string>();
    for (const [key, group] of requestGroups) {
      const source = group[0]!.source!;
      if (group.some((input) => !isDeepStrictEqual(input.replyTarget, group[0]!.replyTarget))) {
        throw new WorkflowConflictError(
          `Source request ${source.requestId} has conflicting reply destinations`,
        );
      }
      const registered = existing.filter((task) => task.source?.kind === source.kind &&
        task.source.requestId === source.requestId);
      if (registered.length === 0) continue;
      if (registered.length !== group.length || group.some((input) =>
        registered.some((task) => !isDeepStrictEqual(task.replyTarget, input.replyTarget)))) {
        throw new WorkflowConflictError(
          `Source request ${source.requestId} was already registered with different work or reply destination`,
        );
      }
      // 以已保存的工作为准，重投不会撤销选择、改变回传位置或重启开发。
      registeredRequests.add(key);
    }
    return inputs.filter((input) => !input.source ||
      !registeredRequests.has(`${input.source.kind}:${input.source.requestId}`));
  }

  updateProductDocument(
    projectId: string,
    change: ProductDocumentChange,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      if (snapshot.project.status === "cancelled") {
        throw new WorkflowConflictError(
          `Cancelled project ${projectId} cannot update product facts`,
        );
      }
      const acceptedDocument = await this.acceptProductDocumentChange(
        snapshot.project,
        change,
      );
      const currentProject = hasActiveProjectExecution(snapshot.project)
        ? await this.requirePlanningCoordinator().cancel(snapshot.project)
        : snapshot.project;
      const changedAt = this.now();
      const project: Project = {
        ...currentProject,
        productFacts: {
          revision: currentProject.productFacts.revision + 1,
          digest: acceptedDocument.digest,
          changedAt,
        },
        status: "active",
        requestedAction: null,
        planning: advancePlanning(
          currentProject.planning,
          "product_document_updated",
          changedAt,
          this.maxConcurrentTasks,
        ),
        updatedAt: changedAt,
      };
      await this.store.saveProject(project);
      await this.recordProductDocumentChange(
        snapshot.project,
        project,
        acceptedDocument,
      );
      await this.recordSupersededSelection(
        snapshot.project,
        project,
        project.planning.changeReason,
      );
      await this.recordPlanningRevision(
        project,
        snapshot.project.planning.revision,
      );
      for (const milestone of snapshot.milestones)
        await this.advanceMilestone(milestone.id);
      await this.reconcileInternal();
      return (await this.requireSnapshot(projectId)).project;
    });
  }

  updateTaskDefinition(
    input: UpdateTaskDefinitionInput,
  ): Promise<ProjectSnapshot> {
    return this.enqueue(async () => {
      const found = await this.requireTask(input.taskId);
      const { project, task } = found;
      const { decisionSummary, changedFields } = validateTaskDefinitionUpdate(
        project,
        task,
        input,
      );
      await this.validateTaskDocuments(project.repositoryPath, [input.changes]);
      const acceptedDocument = await this.acceptTaskDefinitionProductFacts(
        project,
        input,
        decisionSummary,
      );

      const currentProject = hasActiveProjectExecution(project)
        ? await this.requirePlanningCoordinator().cancel(project)
        : project;
      const changedAt = this.now();
      await this.validateTaskMilestone(
        project,
        input.changes.milestoneId === undefined
          ? task.milestoneId
          : input.changes.milestoneId ?? undefined,
      );
      const updatedTask = applyTaskDefinitionChanges(
        task,
        input.changes,
        changedAt,
      );
      const updatedProject: Project = {
        ...currentProject,
        ...(acceptedDocument
          ? {
              productFacts: {
                revision: currentProject.productFacts.revision + 1,
                digest: acceptedDocument.digest,
                changedAt,
              },
            }
          : {}),
        status: "active",
        requestedAction: null,
        planning: advancePlanning(
          currentProject.planning,
          "task_definition_updated",
          changedAt,
          this.maxConcurrentTasks,
        ),
        updatedAt: changedAt,
      };

      await this.store.saveTask(project.id, updatedTask);
      await this.store.saveProject(updatedProject);
      if (acceptedDocument) {
        await this.recordProductDocumentChange(
          project,
          updatedProject,
          acceptedDocument,
        );
      }
      await this.recordEvent({
        type: "task.definition_updated",
        projectId: project.id,
        taskId: task.id,
        decision: decisionSummary,
        before: taskLifecycleState(task),
        after: taskLifecycleState(updatedTask),
        data: {
          changedFields,
          previousUpdatedAt: task.updatedAt,
          updatedAt: updatedTask.updatedAt,
          ...(acceptedDocument
            ? { productDocumentRevision: updatedProject.productFacts.revision }
            : {}),
        },
      });
      await this.recordSupersededSelection(
        project,
        updatedProject,
        updatedProject.planning.changeReason,
      );
      await this.recordPlanningRevision(
        updatedProject,
        project.planning.revision,
      );
      for (const id of new Set([task.milestoneId, updatedTask.milestoneId]))
        if (id) await this.advanceMilestone(id);
      await this.reconcileInternal();
      return this.requireSnapshot(project.id);
    });
  }

  private async acceptTaskDefinitionProductFacts(
    project: Project,
    input: UpdateTaskDefinitionInput,
    decisionSummary: string,
  ): Promise<AcceptedProductDocumentChange | undefined> {
    if (input.productDocumentChange) {
      return this.acceptProductDocumentChange(project, {
        decisionSummary,
        ...input.productDocumentChange,
      });
    }
    if (await this.productDocumentIsCurrent(project)) return undefined;
    throw new WorkflowConflictError(
      "PROJECT.md has unrecorded changes; include productDocumentChange with the task definition update",
    );
  }

  submitReport(report: TaskReport): Promise<Task> {
    return this.enqueue(() => this.acceptTaskReport(report));
  }

  private async acceptTaskReport(report: TaskReport): Promise<Task> {
    const found = await this.requireTask(report.taskId);
    const execution = found.task.currentExecution;
    const activities = await this.store.listTaskActivities(
      found.project.id,
      report.taskId,
    );
    if (
      execution?.attemptId === report.attemptId &&
      (!execution.reportOpportunityId ||
        !report.reportOpportunityId ||
        execution.reportOpportunityId !== report.reportOpportunityId)
    ) {
      throw new WorkflowConflictError(
        `Report opportunity does not match the current execution for ${report.taskId}`,
      );
    }
    const previousActivity = reportActivityForIdempotency(activities, report);
    if (previousActivity) {
      if (taskActivityMatchesReport(previousActivity, report))
        return found.task;
      throw new WorkflowConflictError(
        `Report conflicts with the recorded result for ${report.taskId}`,
      );
    }
    const scheduledReply = found.task.source?.kind === "inspection" &&
      execution?.action === "work" && execution.status === "waiting_for_resume";
    if (
      !execution ||
      execution.attemptId !== report.attemptId ||
      !(reportSubmissionStatuses.has(execution.status) || scheduledReply)
    ) {
      throw new WorkflowConflictError(
        `Report does not match the current execution for ${report.taskId}`,
      );
    }
    validateTaskReport(found.task, report, this.now());
    if ((execution.status === "waiting_for_input" || scheduledReply) &&
        !(await this.taskCanContinue(found.project, found.task))) {
      throw new WorkflowConflictError("任务已暂停或在等待前置结果，请先处理对应事项。");
    }
    validateBoundWorkReport(found.task, activities, report);

    const repositoryPath = await this.repositoryPathForReport(
      found.task,
      execution,
      activities,
      report,
    );

    const activity = createTaskReportActivity({
      activityId: this.createId("activity"),
      projectId: found.project.id,
      action: execution.action,
      report,
      ...(found.task.workActivityId ? { workActivityId: found.task.workActivityId } : {}),
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      ...(repositoryPath ? { repositoryPath } : {}),
      occurredAt: this.now(),
    });
    // 原会话直接报告时，Codrive 尚未启动回合，后面不会再有 turn/completed。
    const desktopReport = (execution.status === "pending" || execution.status === "awaiting_report") &&
      execution.threadId && !execution.turnId;
    const task: Task = {
      ...found.task,
      currentExecution: {
        ...execution,
        ...(desktopReport ? { turnCompletedAt: activity.occurredAt } : {}),
        submittedActivityId: activity.id,
      },
      updatedAt: this.now(),
    };
    await this.store.saveTask(found.project.id, task);
    await this.recordEvent({
      type: "task.activity_recorded",
      projectId: found.project.id,
      taskId: task.id,
      attemptId: execution.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      data: { activity },
    });

    if (
      scheduledReply ||
      task.currentExecution!.turnCompletedAt ||
      execution.status === "waiting_for_input"
    ) {
      const completed = await this.finalizeTaskReport(
        found.project,
        task,
        report,
        activity.occurredAt,
      );
      await this.reconcileInternal();
      return completed;
    }
    return task;
  }

  submitProjectReport(report: ProjectReport): Promise<Project> {
    return this.enqueue(async () => {
      const reported = await this.requirePlanningCoordinator().submitReport(
        report,
        (project, currentReport) =>
          this.validateProjectReportBeforeSave(project, currentReport),
      );
      if (reported.currentExecution?.turnCompletedAt) {
        const completed = await this.finalizeProjectReport(reported, report);
        await this.reconcileInternal();
        return completed;
      }
      return reported;
    });
  }

  completeTurn(
    taskId: string,
    attemptId: string,
    turnId: string,
    finalAnswer = "",
  ): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      const execution = found.task.currentExecution;
      if (!execution || execution.attemptId !== attemptId) {
        await this.recordEvent({
          type: "workflow.event_suppressed",
          projectId: found.project.id,
          taskId,
          attemptId,
          turnId,
          decision: "ignore",
          reason: "execution_changed",
          data: { currentAttemptId: execution?.attemptId ?? null },
        });
        return found.task;
      }
      if (execution.turnId !== turnId) {
        await this.recordEvent({
          type: "workflow.event_suppressed",
          projectId: found.project.id,
          taskId,
          attemptId,
          turnId,
          decision: "ignore",
          reason: "turn_changed",
          data: { currentTurnId: execution.turnId ?? null },
        });
        return found.task;
      }
      if (!inFlightExecutionStatuses.has(execution.status)) {
        await this.recordEvent({
          type: "workflow.event_suppressed",
          projectId: found.project.id,
          taskId,
          attemptId,
          turnId,
          decision: "ignore",
          reason: "execution_not_in_flight",
          data: { executionStatus: execution.status },
        });
        return found.task;
      }

      const now = this.now();
      if (execution.submittedActivityId) {
        return this.finalizeSubmittedTaskReport(found.project, found.task);
      }

      // 只收录提问，任何授权和交付结论仍由显式报告驱动。
      if (usesInspectionConversation(found.task) && execution.status === "running" &&
          execution.threadId && finalAnswer.trim()) {
        const reported = await this.acceptTaskReport({
          taskId,
          attemptId,
          reportOpportunityId: execution.reportOpportunityId,
          outcome: "needs_input",
          summary: finalAnswer.trim().split(/\n\s*\n/, 1)[0]!,
          question: finalAnswer,
        });
        return this.finalizeSubmittedTaskReport(found.project, reported);
      }

      const reportReminderCount = (execution.reportReminderCount ?? 0) + 1;
      if (reportReminderCount >= 3) {
        return this.blockTaskForMissingReport(
          found.project,
          found.task,
          reportReminderCount,
        );
      }

      const awaitingReport: Task = {
        ...found.task,
        currentExecution: {
          ...execution,
          status: "awaiting_report",
          reportReminderCount,
          turnCompletedAt: now,
        },
        updatedAt: now,
      };
      await this.store.saveTask(found.project.id, awaitingReport);
      await this.recordEvent({
        type: "turn.completed",
        projectId: found.project.id,
        taskId,
        attemptId,
        ...(execution.threadId ? { threadId: execution.threadId } : {}),
        turnId,
        before: taskLifecycleState(found.task),
        after: taskLifecycleState(awaitingReport),
      });
      return this.continueTaskReportRequest(found.project, awaitingReport);
    });
  }

  completeProjectTurn(
    projectId: string,
    attemptId: string,
    turnId: string,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const project = await this.requirePlanningCoordinator().completeTurn(
        projectId,
        attemptId,
        turnId,
      );
      if (project.currentExecution?.result) {
        const completed = await this.finalizeProjectReport(
          project,
          project.currentExecution.result,
        );
        await this.reconcileInternal();
        return completed;
      }
      return project;
    });
  }

  // 投递前会检查原生队列。出队到桌面执行领取命令之间，避免恢复扫描再次投递。
  private readonly wakeups = new Map<string, number>();

  private async queueWakeup(project: Project, task: Task): Promise<void> {
    const execution = task.currentExecution!;
    const now = Date.parse(this.now());
    for (const [id, until] of this.wakeups) if (until <= now) this.wakeups.delete(id);
    if (this.wakeups.has(execution.reportOpportunityId)) return;
    try {
      await this.dispatcher.queueWakeup(task);
      this.wakeups.set(execution.reportOpportunityId, now + 2 * 60_000);
    } catch (error) {
      // 保留原执行和未投递的回复，下一次恢复仍可直接接通或重新入队。
      await this.recordRecoverySuppressed(project.id, task, execution.attemptId,
        `原会话通知入队失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private receiveWakeup(input: {
    taskId: string; attemptId: string; reportOpportunityId: string; threadId: string;
  }) {
    return this.enqueue(async () => {
      const { project, task } = await this.requireTask(input.taskId);
      const execution = task.currentExecution;
      if (!execution || !task.requestedAction || task.requestedAction !== execution.action ||
          execution.threadId !== input.threadId || execution.attemptId !== input.attemptId ||
          execution.reportOpportunityId !== input.reportOpportunityId || !(await this.taskCanContinue(project, task))) {
        throw new WorkflowConflictError("通知已过期或任务已暂停，请停止本次处理。");
      }

      const reply = execution.status === "queued_reply" ? execution.queuedReply : undefined;
      const schedule = execution.status === "waiting_for_resume" ? execution.scheduledResume : undefined;
      const pending = execution.status === "pending" && !execution.turnId && !execution.submittedActivityId;
      const reminder = this.canRequestReport(execution) && !execution.submittedActivityId;
      if (!pending && !reminder && !reply && !schedule) {
        throw new WorkflowConflictError("已有其他回合接手或任务已变化，请停止本次处理。");
      }
      if (schedule && (!schedule.wakeAttemptedAt || Date.parse(schedule.resumeAt) > Date.parse(this.now()))) {
        throw new WorkflowConflictError("任务已改期，请等待下次通知。");
      }
      if ((reply || schedule) && await this.taskResumeWait(project, task)) {
        throw new WorkflowConflictError("项目运行名额已满，Codrive 会稍后重试。");
      }

      const prepared = this.prepareTaskForTurn(project, task, { rotateReportOpportunity: true });
      const current = executionWithoutWait(prepared.currentExecution!);
      delete current.turnId;
      delete current.turnCompletedAt;
      delete current.turnStartedAt;
      delete current.finishedAt;
      delete current.reportReminderCount;
      const resumed: Task = {
        ...prepared,
        status: statusForTaskAction(current.action),
        currentExecution: { ...current, status: "awaiting_report", leaseExpiresAt: this.leaseExpiration() },
      };
      await this.store.saveTask(project.id, resumed);
      this.wakeups.delete(input.reportOpportunityId);
      if (reply || schedule) {
        await this.recordEvent({
          type: reply ? "decision.replied" : "task.scheduled_resume_started",
          projectId: project.id, taskId: task.id, attemptId: execution.attemptId, threadId: input.threadId,
          before: taskLifecycleState(task), after: taskLifecycleState(resumed),
        });
      }
      if (schedule) {
        await this.recordTaskLifecycleActivity(project, resumed, "scheduled_resume_started",
          "计划等待结束，已在原任务对话中继续执行。", resumed.updatedAt, { resumeAt: schedule.resumeAt });
      }
      return {
        taskId: task.id, action: current.action,
        ...(reply ? { userReply: reply.message } : {}),
        ...(schedule ? { resumePrompt: schedule.resumePrompt } : {}),
        ...(reminder || (pending && execution.reportReminderCount) ? { reportOnly: true } : {}),
      };
    });
  }

  retryTask(taskId: string): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      if (!projectCanSchedule(found.project)) {
        throw new WorkflowConflictError(
          `Project ${found.project.id} must be restored and resumed before task ${taskId} can retry`,
        );
      }
      if (!found.task.requestedAction) {
        throw new WorkflowConflictError(
          `Task ${taskId} has no action to retry`,
        );
      }
      if (!(await this.taskCanContinue(found.project, found.task))) {
        throw new WorkflowConflictError(
          `Task ${taskId} is waiting for a milestone decision or prerequisite`,
        );
      }
      if (
        found.task.currentExecution &&
        reportableExecutionStatuses.has(found.task.currentExecution.status)
      ) {
        throw new WorkflowConflictError(
          `Task ${taskId} is still active and cannot be retried`,
        );
      }
      return this.startReplacementTaskExecution(found.project, found.task);
    });
  }

  continueTaskNow(taskId: string): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireScheduledTaskResume(taskId);
      const now = this.now();
      const schedule = resetScheduledWakeAttempt(
        found.task.currentExecution!.scheduledResume!,
        now,
      );
      const task = {
        ...found.task,
        currentExecution: {
          ...found.task.currentExecution!,
          scheduledResume: schedule,
        },
        updatedAt: now,
      };
      await this.store.saveTask(found.project.id, task);
      await this.recordEvent({
        type: "task.scheduled_resume_requested",
        projectId: found.project.id,
        taskId,
        attemptId: task.currentExecution!.attemptId,
        ...(task.currentExecution!.threadId
          ? { threadId: task.currentExecution!.threadId }
          : {}),
        before: taskLifecycleState(found.task),
        after: taskLifecycleState(task),
        data: { resumeAt: now, trigger: "manual" },
      });
      await this.reconcileInternal();
      return (await this.requireTask(taskId)).task;
    });
  }

  rescheduleTaskResume(taskId: string, resumeAt: string): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireScheduledTaskResume(taskId);
      const normalizedResumeAt = requireFutureRfc3339(resumeAt, this.now());
      const execution = found.task.currentExecution!;
      const previousResumeAt = execution.scheduledResume!.resumeAt;
      const schedule = resetScheduledWakeAttempt(
        execution.scheduledResume!,
        normalizedResumeAt,
      );
      const task: Task = {
        ...found.task,
        currentExecution: {
          ...execution,
          scheduledResume: schedule,
        },
        updatedAt: this.now(),
      };
      await this.store.saveTask(found.project.id, task);
      await this.recordEvent({
        type: "task.scheduled_resume_rescheduled",
        projectId: found.project.id,
        taskId,
        attemptId: execution.attemptId,
        ...(execution.threadId ? { threadId: execution.threadId } : {}),
        before: taskLifecycleState(found.task),
        after: taskLifecycleState(task),
        data: { previousResumeAt, resumeAt: normalizedResumeAt },
      });
      await this.recordTaskLifecycleActivity(
        found.project,
        task,
        "scheduled_resume_rescheduled",
        "计划恢复时间已重新安排。",
        this.now(),
        { resumeAt: normalizedResumeAt },
      );
      return task;
    });
  }

  private canRequestReport(execution: NonNullable<Task["currentExecution"]>): boolean {
    if (execution.status !== "awaiting_report") return false;
    if (execution.turnId) return Boolean(execution.turnCompletedAt);
    // 桌面已接手的回合由原会话主动汇报，过期后才请求补报。原有的补报重试仍可直接恢复。
    return Boolean(execution.reportReminderCount && !execution.turnCompletedAt) ||
      !execution.leaseExpiresAt || Date.parse(execution.leaseExpiresAt) <= Date.parse(this.now());
  }

  recoverTask(taskId: string, expectedAttemptId: string): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      if (
        !found.task.requestedAction ||
        !(await this.taskCanContinue(found.project, found.task))
      )
        return found.task;
      if (!projectCanSchedule(found.project)) {
        await this.recordRecoverySuppressed(
          found.project.id,
          found.task,
          expectedAttemptId,
          isProjectArchived(found.project)
            ? "project_archived"
            : found.project.scheduling !== "running"
            ? "project_paused"
            : "project_not_active",
        );
        return found.task;
      }
      const execution = found.task.currentExecution;
      if (!execution || execution.attemptId !== expectedAttemptId) {
        await this.recordRecoverySuppressed(
          found.project.id,
          found.task,
          expectedAttemptId,
          "execution_changed",
        );
        return found.task;
      }
      if (execution.status === "pending") {
        if (execution.reportReminderCount) {
          return this.continueTaskReportRequest(
            found.project,
            found.task,
            execution.threadId ? { resumePersistedThread: true } : undefined,
          );
        }
        return this.continueTaskDispatch(
          found.project,
          found.task,
          execution.threadId ? { resumePersistedThread: true } : undefined,
        );
      }
      if (this.canRequestReport(execution)) {
        return this.continueTaskReportRequest(
          found.project,
          found.task,
          execution.threadId ? { resumePersistedThread: true } : undefined,
        );
      }
      if (execution.status === "awaiting_report" && !execution.turnId) return found.task;
      await this.recordRecoverySuppressed(
        found.project.id,
        found.task,
        expectedAttemptId,
        "execution_already_progressed",
      );
      return found.task;
    });
  }

  resumeTaskAfterInterruption(target: TaskExecutionIdentity): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(target.taskId);
      const execution = found.task.currentExecution;
      if (!matchesRecoveryTarget(found.project.id, found.task, target)) {
        await this.recordRecoverySuppressed(
          found.project.id,
          found.task,
          target.attemptId,
          "execution_changed",
        );
        return found.task;
      }
      if (
        !(await this.taskCanContinue(found.project, found.task)) &&
        (await this.restrictedTaskIds(found.project.id)).has(found.task.id)
      ) {
        if (execution?.submittedActivityId)
          return this.finalizeSubmittedTaskReport(found.project, found.task);
        const stopped: Task = {
          ...found.task,
          currentExecution: {
            ...execution!,
            status: "interrupted",
            finishedAt: this.now(),
          },
        };
        await this.store.saveTask(found.project.id, stopped);
        await this.reconcileInternal();
        return stopped;
      }
      if (execution?.submittedActivityId) {
        // A report is the turn's final side effect, so its persisted result wins over a later interruption.
        return this.finalizeSubmittedTaskReport(found.project, found.task);
      }
      if (
        !projectCanSchedule(found.project) ||
        found.task.status === "blocked" ||
        !found.task.requestedAction
      ) {
        await this.recordRecoverySuppressed(
          found.project.id,
          found.task,
          target.attemptId,
          isProjectArchived(found.project)
            ? "project_archived"
            : found.project.scheduling !== "running"
            ? "project_paused"
            : "task_no_longer_active",
        );
        return found.task;
      }
      const snapshots = await this.store.listProjects();
      const snapshot = snapshots.find(
        ({ project }) => project.id === found.project.id,
      );
      if (
        !snapshot ||
        countActiveTasks(snapshot.tasks) >
          projectConcurrencyLimit(found.project, this.maxConcurrentTasks)
      ) {
        await this.recordRecoverySuppressed(
          found.project.id,
          found.task,
          target.attemptId,
          "project_capacity_unavailable",
        );
        return found.task;
      }
      if (!execution?.threadId) {
        return this.blockTaskAfterRecoveryFailure(
          found.project,
          found.task,
          "任务执行中断后缺少可恢复的原对话。",
        );
      }

      const now = this.now();
      const modelRouting = resetCapacityFailuresAfterStableTurn(
        execution.modelRouting,
        execution.turnStartedAt,
        new Date(now),
        this.modelCapacityRetryResetAfterMs,
      );
      const pending: Task = {
        ...found.task,
        currentExecution: {
          ...execution,
          status: execution.reportReminderCount ? "awaiting_report" : "pending",
          modelRouting,
          leaseExpiresAt: this.leaseExpiration(),
        },
        updatedAt: now,
      };
      delete pending.currentExecution?.turnId;
      delete pending.currentExecution?.turnStartedAt;
      delete pending.currentExecution?.turnCompletedAt;
      delete pending.currentExecution?.finishedAt;
      const recovery = {
        resumePersistedThread: true,
        ...(execution.turnId ? { recoveredTurnId: execution.turnId } : {}),
        previousTask: found.task,
      } as const;
      return execution.reportReminderCount
        ? this.continueTaskReportRequest(found.project, pending, recovery)
        : this.continueTaskDispatch(found.project, pending, recovery);
    });
  }

  recoverProjectExecution(
    projectId: string,
    expectedAttemptId: string,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      return this.requirePlanningCoordinator().resume(
        snapshot.project,
        expectedAttemptId,
      );
    });
  }

  restartProjectAfterInterruption(
    projectId: string,
    expectedAttemptId: string,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      return this.requirePlanningCoordinator().restart(
        snapshot.project,
        expectedAttemptId,
      );
    });
  }

  renewTaskLease(taskId: string, attemptId: string): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      const execution = found.task.currentExecution;
      if (!execution || execution.attemptId !== attemptId) return found.task;
      const task: Task = {
        ...found.task,
        currentExecution: {
          ...execution,
          leaseExpiresAt: this.leaseExpiration(),
        },
        updatedAt: this.now(),
      };
      await this.store.saveTask(found.project.id, task);
      return task;
    });
  }

  renewProjectLease(projectId: string, attemptId: string): Promise<Project> {
    return this.enqueue(() =>
      this.requirePlanningCoordinator().renewLease(projectId, attemptId),
    );
  }

  retryProject(projectId: string): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      if (snapshot.project.status === "cancelled") {
        throw new WorkflowConflictError(
          `Cancelled project ${projectId} is terminal`,
        );
      }
      if (!projectCanSchedule(snapshot.project)) {
        throw new WorkflowConflictError(
          `Project ${projectId} must be active, restored, and resumed before its execution can retry`,
        );
      }
      if (!snapshot.project.requestedAction) {
        throw new WorkflowConflictError(
          `Project ${projectId} has no action to retry`,
        );
      }
      if (
        snapshot.project.currentExecution &&
        activeExecutionStatuses.has(snapshot.project.currentExecution.status)
      ) {
        throw new WorkflowConflictError(
          `Project ${projectId} is still active and cannot be retried`,
        );
      }
      return this.requirePlanningCoordinator().restart(
        snapshot.project,
        snapshot.project.currentExecution?.attemptId,
      );
    });
  }

  controlProject(
    projectId: string,
    action: Exclude<ProjectControlAction, "retry">,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);

      if (action === "archive") {
        if (isProjectArchived(snapshot.project)) return snapshot.project;
        for (const milestone of snapshot.milestones) {
          const projection = projectMilestoneActivities(
            await this.store.listMilestoneActivities(projectId, milestone.id),
          );
          if (
            projection.unresolvedActivities.some(
              (activity) =>
                activity.type === "resolution" && activity.resolution.question,
            ) ||
            (milestone.currentExecution &&
              activeExecutionStatuses.has(milestone.currentExecution.status))
          )
            throw new WorkflowConflictError(
              "Milestone still has active execution or unresolved decisions",
            );
        }
        const blocker = findProjectArchiveBlocker(snapshot);
        if (blocker) {
          throw new WorkflowConflictError(projectArchiveConflict(blocker));
        }
        const archivedAt = this.now();
        const project: Project = {
          ...snapshot.project,
          scheduling: "paused",
          archivedAt,
          updatedAt: archivedAt,
        };
        await this.store.saveProject(project);
        await this.recordEvent({
          type: "project.archived",
          projectId,
          before: projectLifecycleState(snapshot.project),
          after: projectLifecycleState(project),
        });
        return project;
      }

      if (action === "unarchive") {
        if (!isProjectArchived(snapshot.project)) return snapshot.project;
        const { archivedAt, ...projectWithoutArchive } = snapshot.project;
        const project: Project = {
          ...projectWithoutArchive,
          scheduling: "paused",
          updatedAt: this.now(),
        };
        await this.store.saveProject(project);
        await this.recordEvent({
          type: "project.unarchived",
          projectId,
          before: projectLifecycleState(snapshot.project),
          after: projectLifecycleState(project),
          data: { archivedAt },
        });
        return project;
      }

      if (snapshot.project.status === "cancelled") {
        throw new WorkflowConflictError(
          `Cancelled project ${projectId} is terminal`,
        );
      }

      if (action === "replan") {
        const project = await this.revisePlanning(projectId, "manual_replan");
        for (const milestone of snapshot.milestones)
          await this.advanceMilestone(milestone.id);
        await this.reconcileInternal();
        return (await this.requireSnapshot(project.id)).project;
      }

      if (action === "pause" || action === "resume") {
        if (action === "resume" && isProjectArchived(snapshot.project)) {
          throw new WorkflowConflictError(
            `Project ${projectId} must be restored before scheduling can resume`,
          );
        }
        const scheduling = action === "pause" ? "paused" : "running";
        const project: Project = {
          ...snapshot.project,
          scheduling,
          updatedAt: this.now(),
        };
        await this.store.saveProject(project);
        await this.recordEvent({
          type: action === "pause" ? "project.paused" : "project.resumed",
          projectId,
          before: projectLifecycleState(snapshot.project),
          after: projectLifecycleState(project),
        });
        if (action === "resume") await this.reconcileInternal();
        return (await this.requireSnapshot(projectId)).project;
      }

      throw new WorkflowConflictError(
        `Unsupported project control action ${action}`,
      );
    });
  }

  cancelProject(
    projectId: string,
    cancellationInput: CancellationInput,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const snapshot = await this.requireSnapshot(projectId);
      if (snapshot.project.status === "cancelled") {
        throw new WorkflowConflictError(
          `Cancelled project ${projectId} is terminal`,
        );
      }
      const cancellation = {
        ...cancellationInput,
        reason: requireCancellationReason(cancellationInput.reason),
        cancelledAt: this.now(),
      };
      let project = await this.requirePlanningCoordinator().cancel(
        snapshot.project,
      );
      project = {
        ...project,
        status: "cancelled",
        scheduling: "paused",
        requestedAction: null,
        cancellation,
        updatedAt: cancellation.cancelledAt,
      };
      await this.store.saveProject(project);
      await this.recordEvent({
        type: "project.cancelled",
        projectId,
        reason: cancellation.reason,
        before: projectLifecycleState(snapshot.project),
        after: projectLifecycleState(project),
        data: {
          cancelledBy: cancellation.cancelledBy,
          decisionBasis: cancellation.decisionBasis,
        },
      });
      for (const milestone of snapshot.milestones)
        await this.store.saveMilestone(
          project.id,
          await this.requirePlanningCoordinator().cancel(milestone),
        );
      for (const task of snapshot.tasks) {
        await this.cancelTaskInternal(project, task, cancellation);
      }
      return (await this.requireSnapshot(projectId)).project;
    });
  }

  cancelTask(
    taskId: string,
    cancellationInput: CancellationInput,
  ): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      if (["done", "cancelled"].includes(found.task.status)) return found.task;
      if (cancellationInput.cancelledBy === "user") {
        await this.assertTaskCanBeCancelled(found.project, found.task);
      }
      const cancellation = {
        ...cancellationInput,
        reason: requireCancellationReason(cancellationInput.reason),
        cancelledAt: this.now(),
      };
      const cancelled = await this.cancelTaskInternal(
        found.project,
        found.task,
        cancellation,
      );
      if (cancelled !== found.task) {
        // 外部取消按等待或最终验收通知负责人；计划内取消在处置落地后判断。
        await this.reassessMilestoneAfterTaskEnd(cancelled);
        await this.revisePlanning(found.project.id, "task_cancelled");
      }
      await this.reconcileInternal();
      return cancelled;
    });
  }

  failTurn(
    taskId: string,
    attemptId: string,
    failure: CodexTurnFailure,
  ): Promise<Task> {
    return this.enqueue(async () => {
      const found = await this.requireTask(taskId);
      const execution = found.task.currentExecution;
      if (
        !execution ||
        execution.attemptId !== attemptId ||
        execution.turnId !== failure.turnId ||
        !inFlightExecutionStatuses.has(execution.status)
      ) {
        return found.task;
      }
      let exhaustedModelRouting;
      const failureTime = new Date(this.now());
      const recovery = planTurnFailureRecovery(
        execution.modelRouting,
        failure,
        this.modelSettingsFor(found.project),
        failureTime,
        this.modelCapacityRetryDelaysMs,
        this.modelCapacityRetryResetAfterMs,
        this.modelPrimaryProbeAfterMs,
        execution.turnStartedAt,
      );
      if (recovery) {
        if (recovery.outcome === "retry_scheduled") {
          const scheduled: Task = {
            ...found.task,
            currentExecution: {
              ...execution,
              status: "retry_scheduled",
              modelRouting: recovery.routing,
            },
            updatedAt: this.now(),
          };
          await this.store.saveTask(found.project.id, scheduled);
          await this.recordEvent({
            type: "turn.retry_scheduled",
            projectId: found.project.id,
            taskId,
            attemptId,
            ...(execution.threadId ? { threadId: execution.threadId } : {}),
            turnId: failure.turnId,
            reason: failure.message,
            before: taskLifecycleState(found.task),
            after: taskLifecycleState(scheduled),
            data: {
              model: recovery.routing.model,
              modelRoute: recovery.routing.route,
              retryCount: recovery.routing.retryCount,
              nextRetryAt: recovery.routing.nextRetryAt,
            },
          });
          await this.reconcileInternal();
          return (await this.requireTask(taskId)).task;
        }
        exhaustedModelRouting = recovery.routing;
      }
      const now = this.now();
      const failed: Task = {
        ...found.task,
        status: "blocked",
        currentExecution: {
          ...execution,
          status: "failed",
          ...(exhaustedModelRouting
            ? { modelRouting: exhaustedModelRouting }
            : {}),
          finishedAt: now,
        },
        updatedAt: now,
      };
      await this.store.saveTask(found.project.id, failed);
      await this.recordEvent({
        type: "turn.failed",
        projectId: found.project.id,
        taskId,
        attemptId,
        ...(execution.threadId ? { threadId: execution.threadId } : {}),
        ...(execution.turnId ? { turnId: execution.turnId } : {}),
        reason: failure.message,
        before: taskLifecycleState(found.task),
        after: taskLifecycleState(failed),
      });
      await this.recordTaskLifecycleActivity(
        found.project,
        failed,
        "execution_failed",
        failure.message,
        now,
      );
      await this.reconcileInternal();
      return failed;
    });
  }

  failProjectTurn(
    projectId: string,
    attemptId: string,
    failure: CodexTurnFailure,
  ): Promise<Project> {
    return this.enqueue(async () => {
      const failed = await this.requirePlanningCoordinator().failTurn(
        projectId,
        attemptId,
        failure,
      );
      await this.reconcileInternal();
      return (await this.requireSnapshot(failed.id)).project;
    });
  }

  retryScheduledExecutions(now = new Date(this.now())): Promise<void> {
    return this.enqueue(() => this.dispatchScheduledModelRetries(now));
  }

  resumeScheduledTasks(
    now = new Date(this.now()),
    threadId?: string,
    includeDeferred = false,
  ): Promise<void> {
    return this.enqueue(() =>
      this.dispatchScheduledTaskResumes(now, threadId, includeDeferred),
    );
  }

  resetStableModelCapacityFailures(now = new Date(this.now())): Promise<void> {
    return this.enqueue(async () => {
      for (const snapshot of await this.store.listProjects()) {
        const projectExecution = snapshot.project.currentExecution;
        if (
          projectExecution &&
          inFlightExecutionStatuses.has(projectExecution.status)
        ) {
          const modelRouting = resetCapacityFailuresAfterStableTurn(
            projectExecution.modelRouting,
            projectExecution.turnStartedAt,
            now,
            this.modelCapacityRetryResetAfterMs,
          );
          if (modelRouting !== projectExecution.modelRouting) {
            const project: Project = {
              ...snapshot.project,
              currentExecution: { ...projectExecution, modelRouting },
              updatedAt: now.toISOString(),
            };
            await this.store.saveProject(project);
            await this.recordEvent({
              type: "turn.capacity_failures_reset",
              projectId: project.id,
              attemptId: projectExecution.attemptId,
              ...(projectExecution.threadId
                ? { threadId: projectExecution.threadId }
                : {}),
              ...(projectExecution.turnId
                ? { turnId: projectExecution.turnId }
                : {}),
              before: projectLifecycleState(snapshot.project),
              after: projectLifecycleState(project),
              data: { scope: "project", modelRoute: modelRouting.route },
            });
          }
        }

        for (const task of snapshot.tasks) {
          const execution = task.currentExecution;
          if (!execution || !inFlightExecutionStatuses.has(execution.status)) {
            continue;
          }
          const modelRouting = resetCapacityFailuresAfterStableTurn(
            execution.modelRouting,
            execution.turnStartedAt,
            now,
            this.modelCapacityRetryResetAfterMs,
          );
          if (modelRouting === execution.modelRouting) continue;
          const current = (await this.requireTask(task.id)).task;
          if (current.currentExecution?.attemptId !== execution.attemptId)
            continue;
          const reset: Task = {
            ...current,
            currentExecution: { ...current.currentExecution, modelRouting },
            updatedAt: now.toISOString(),
          };
          await this.store.saveTask(snapshot.project.id, reset);
          await this.recordEvent({
            type: "turn.capacity_failures_reset",
            projectId: snapshot.project.id,
            taskId: task.id,
            attemptId: execution.attemptId,
            ...(execution.threadId ? { threadId: execution.threadId } : {}),
            ...(execution.turnId ? { turnId: execution.turnId } : {}),
            before: taskLifecycleState(current),
            after: taskLifecycleState(reset),
            data: { modelRoute: modelRouting.route },
          });
        }
      }
    });
  }

  private async reconcileInternal(): Promise<void> {
    await this.recoverMilestonePlans();
    await this.resumeRestrictedTaskContinuations();
    await this.dispatchDeferredPlanning();
    await this.alignPlanningConcurrency();
    await this.dispatchScheduledModelRetries(new Date(this.now()));
    await this.dispatchScheduledTaskResumes(new Date(this.now()));
    await this.dispatchTaskContinuations();
    await this.startPendingTaskSelection();
    await this.markProjectsWithoutWorkIdle();
  }

  private async dispatchScheduledTaskResumes(
    now: Date,
    threadId?: string,
    includeDeferred = false,
  ): Promise<void> {
    const snapshots = await this.store.listProjects();
    const activeCountByProject = new Map(
      snapshots.map(({ project, tasks }) => [
        project.id,
        countActiveTasks(tasks),
      ]),
    );
    const candidates = snapshots
      .filter(({ project }) => projectCanSchedule(project))
      .flatMap(({ project, tasks }) =>
        tasks
          .filter((task) =>
            isScheduledTaskResumeDue(task, now, threadId, includeDeferred),
          )
          .map((task) => ({ project, task })),
      )
      .sort(compareScheduledTaskResumes);

    for (const candidate of candidates) {
      const concurrencyLimit = projectConcurrencyLimit(
        candidate.project,
        this.maxConcurrentTasks,
      );
      const activeCount = activeCountByProject.get(candidate.project.id) ?? 0;
      if (activeCount >= concurrencyLimit) continue;

      const current = await this.store.findTask(candidate.task.id);
      if (
        !current ||
        !projectCanSchedule(current.project) ||
        !isScheduledTaskResumeDue(
          current.task,
          now,
          threadId,
          includeDeferred,
        ) ||
        !(await this.taskCanContinue(current.project, current.task))
      ) {
        continue;
      }

      const resumed = await this.startScheduledTaskResume(
        current.project,
        current.task,
      );
      if (!hasActiveTaskExecution(resumed)) continue;
      activeCountByProject.set(current.project.id, activeCount + 1);
    }
  }

  private async startScheduledTaskResume(
    project: Project,
    task: Task,
  ): Promise<Task> {
    const waitingExecution = task.currentExecution!;
    const schedule = waitingExecution.scheduledResume!;
    if (!waitingExecution.threadId) {
      return this.blockTaskAfterRecoveryFailure(
        project,
        task,
        "计划恢复缺少可继续的原任务对话。",
      );
    }
    const threadId = waitingExecution.threadId;

    try {
      const taskForTurn = this.prepareTaskForTurn(project, task, {
        rotateReportOpportunity: true,
      });
      const execution = taskForTurn.currentExecution!;
      const request = await this.taskDispatchRequest(project, taskForTurn);
      const dispatch = await dispatchWhenAvailable(threadId, async () => {
        await this.dispatcher.resumeThread(request, threadId);
        await this.store.saveTask(project.id, taskForTurn);
        return this.dispatcher.resumeScheduledTurn(request, threadId, schedule.resumePrompt);
      });
      if (dispatch.status === "conversation_active") {
        // 同一轮延期只记一次，原会话读到的接手凭据在下一次检查时仍有效。
        if (schedule.wakeAttemptedAt) {
          await this.store.saveTask(project.id, task);
          if (dispatch.writerConflict) await this.queueWakeup(project, task);
          return task;
        }
        const deferred: Task = {
          ...task,
          currentExecution: {
            ...(dispatch.writerConflict ? waitingExecution : execution),
            scheduledResume: { ...schedule, wakeAttemptedAt: this.now() },
          },
          updatedAt: this.now(),
        };
        await this.store.saveTask(project.id, deferred);
        await this.recordEvent({
          type: "task.scheduled_resume_deferred",
          projectId: project.id,
          taskId: task.id,
          attemptId: execution.attemptId,
          threadId,
          decision: "wait_for_conversation_idle",
          before: taskLifecycleState(task),
          after: taskLifecycleState(deferred),
        });
        if (dispatch.writerConflict) await this.queueWakeup(project, deferred);
        return deferred;
      }

      const turnStartedAt = this.now();
      const running: Task = {
        ...taskForTurn,
        status: statusForTaskAction(execution.action),
        currentExecution: executionWithoutWait({
          ...execution,
          status: "running",
          turnId: dispatch.turnId,
          turnStartedAt,
          leaseExpiresAt: this.leaseExpiration(),
        }),
        updatedAt: turnStartedAt,
      };
      delete running.currentExecution?.turnCompletedAt;
      delete running.currentExecution?.finishedAt;
      await this.store.saveTask(project.id, running);
      await this.recordEvent({
        type: "task.scheduled_resume_started",
        projectId: project.id,
        taskId: task.id,
        attemptId: execution.attemptId,
        threadId,
        turnId: dispatch.turnId,
        before: taskLifecycleState(task),
        after: taskLifecycleState(running),
        data: { resumeAt: schedule.resumeAt, trigger: "deadline_or_manual" },
      });
      await this.recordTaskLifecycleActivity(
        project,
        running,
        "scheduled_resume_started",
        "计划等待结束，已在原任务对话中继续执行。",
        turnStartedAt,
        { resumeAt: schedule.resumeAt },
      );
      return running;
    } catch (error) {
      const current = (await this.requireTask(task.id)).task;
      const reason = error instanceof Error ? error.message : String(error);
      return this.blockTaskAfterRecoveryFailure(
        project,
        current,
        `计划恢复失败：${reason}`,
      );
    }
  }

  private async dispatchScheduledModelRetries(now: Date): Promise<void> {
    for (const snapshot of await this.store.listProjects()) {
      if (!projectCanSchedule(snapshot.project)) {
        continue;
      }
      if (
        snapshot.project.currentExecution?.status === "retry_scheduled" &&
        !this.hasRunningPlanning(
          await this.requireSnapshot(snapshot.project.id),
          snapshot.project.id,
        ) &&
        isRetryDue(snapshot.project.currentExecution.modelRouting, now)
      ) {
        await this.requirePlanningCoordinator().retryScheduled(
          snapshot.project,
          now,
        );
      }
      for (const milestone of snapshot.milestones) {
        if (
          milestone.currentExecution?.status === "retry_scheduled" &&
          !this.hasRunningPlanning(
            await this.requireSnapshot(snapshot.project.id),
            milestone.id,
          )
        )
          await this.requirePlanningCoordinator().retryScheduled(
            milestone,
            now,
          );
      }
      for (const task of snapshot.tasks) {
        if (
          task.currentExecution?.status === "retry_scheduled" &&
          isRetryDue(task.currentExecution.modelRouting, now)
        ) {
          await this.startScheduledTaskRetry(snapshot.project, task);
        }
      }
    }
  }

  private async startScheduledTaskRetry(
    project: Project,
    task: Task,
  ): Promise<Task> {
    const current = (await this.requireTask(task.id)).task;
    if (!(await this.taskCanContinue(project, current))) return current;
    const execution = current.currentExecution;
    if (!execution || execution.status !== "retry_scheduled") return current;

    const pending: Task = {
      ...current,
      currentExecution: {
        ...execution,
        status: execution.reportReminderCount ? "awaiting_report" : "pending",
        modelRouting: markRetryStarted(execution.modelRouting),
        leaseExpiresAt: this.leaseExpiration(),
      },
      updatedAt: this.now(),
    };
    await this.store.saveTask(project.id, pending);
    return execution.reportReminderCount
      ? this.continueTaskReportRequest(project, pending)
      : this.continueTaskDispatch(project, pending);
  }

  private async alignPlanningConcurrency(): Promise<void> {
    for (const { project } of await this.store.listProjects()) {
      if (project.status === "cancelled") continue;
      if (project.planning.concurrencyLimit === undefined) {
        await this.store.saveProject({
          ...project,
          planning: {
            ...project.planning,
            concurrencyLimit: this.maxConcurrentTasks,
          },
        });
        continue;
      }
      if (project.planning.concurrencyLimit !== this.maxConcurrentTasks) {
        await this.revisePlanning(project.id, "concurrency_changed");
      }
    }
  }

  private async dispatchTaskContinuations(): Promise<void> {
    const snapshots = await this.store.listProjects();
    const activeCountByProject = new Map(
      snapshots.map(({ project, tasks }) => [
        project.id,
        countActiveTasks(tasks),
      ]),
    );
    const candidates = snapshots
      .filter(({ project }) => projectCanSchedule(project))
      .flatMap(({ project, tasks }) =>
        tasks.filter(canDispatchTask).map((task) => ({ project, task })),
      )
      .sort(compareTaskDispatchCandidates);

    for (const candidate of candidates) {
      const concurrencyLimit = projectConcurrencyLimit(
        candidate.project,
        this.maxConcurrentTasks,
      );
      const activeCount = activeCountByProject.get(candidate.project.id) ?? 0;
      if (activeCount >= concurrencyLimit) continue;
      const current = await this.store.findTask(candidate.task.id);
      if (
        !current ||
        !canDispatchTask(current.task) ||
        !(await this.taskCanContinue(current.project, current.task))
      )
        continue;
      if (!projectCanSchedule(current.project)) {
        continue;
      }
      const reply = current.task.currentExecution?.queuedReply;
      const dispatched = reply
        ? await this.startTaskReply(current.project, current.task, reply.message)
        : await this.dispatchTask(current.project, current.task);
      if (!dispatched) continue;
      activeCountByProject.set(current.project.id, activeCount + 1);
    }
  }

  private async dispatchDeferredPlanning(): Promise<void> {
    if (!this.planningCoordinator) return;
    for (const snapshot of await this.store.listProjects()) {
      if (!projectCanSchedule(snapshot.project)) continue;
      for (const owner of [snapshot.project, ...snapshot.milestones]) {
        const execution = owner.currentExecution;
        if (!execution) continue;
        if (execution.status === "pending")
          await this.planningCoordinator.resume(owner, execution.attemptId);
        else if (
          execution.status === "awaiting_report" &&
          execution.turnCompletedAt
        )
          await this.planningCoordinator.completeTurn(
            owner.id,
            execution.attemptId,
            execution.turnId!,
          );
      }
    }
  }

  private readonly lastPlanningRole = new Map<
    string,
    "project" | "milestone"
  >();

  private async startPendingTaskSelection(): Promise<void> {
    if (!this.planningCoordinator) return;
    for (const snapshot of await this.store.listProjects()) {
      const { project } = snapshot;
      if (!projectCanSchedule(project) || this.hasRunningPlanning(snapshot))
        continue;
      if (!(await this.productDocumentIsCurrent(project))) continue;
      const milestones = snapshot.milestones
        .filter(
          (milestone) =>
            milestone.status === "active" &&
            milestone.planning.evaluatedRevision !==
              milestone.planning.revision &&
            !activeExecutionStatuses.has(
              milestone.currentExecution?.status ?? "",
            ),
        )
        .sort((a, b) =>
          a.planning.changedAt.localeCompare(b.planning.changedAt),
        );
      const restrictions = await this.restrictedTaskIds(project.id);
      const capacity = availableProjectPlanningCapacity(
        snapshot,
        projectConcurrencyLimit(project, this.maxConcurrentTasks),
      );
      const canSelect =
        capacity > 0 &&
        project.planning.evaluatedRevision !== project.planning.revision &&
        !hasActiveProjectExecution(project) &&
        snapshot.tasks.some(
          (task) =>
            task.status === "backlog" &&
            !task.requestedAction &&
            !restrictions.has(task.id),
        );
      if (
        milestones.length &&
        (!canSelect || this.lastPlanningRole.get(project.id) !== "milestone")
      ) {
        await this.planningCoordinator.start(milestones[0]!);
        this.lastPlanningRole.set(project.id, "milestone");
      } else if (canSelect) {
        await this.planningCoordinator.start(project, {
          planningRevision: project.planning.revision,
          selectionCapacity: capacity,
        });
        this.lastPlanningRole.set(project.id, "project");
      }
    }
  }

  private hasRunningPlanning(
    snapshot: ProjectSnapshot,
    exceptOwnerId?: string,
  ): boolean {
    return [snapshot.project, ...snapshot.milestones].some(
      (owner) =>
        owner.id !== exceptOwnerId &&
        ["pending", "running", "awaiting_report"].includes(
          owner.currentExecution?.status ?? "",
        ),
    );
  }

  private async markProjectsWithoutWorkIdle(): Promise<void> {
    for (const snapshot of await this.store.listProjects()) {
      const { project, tasks } = snapshot;
      if (
        isProjectArchived(project) ||
        project.status === "cancelled" ||
        project.status === "idle" ||
        hasActiveProjectExecution(project) ||
        snapshot.milestones.some(
          (milestone) => milestone.status === "active",
        ) ||
        !tasks.every(({ status }) => ["done", "cancelled"].includes(status))
      ) {
        continue;
      }
      const idle: Project = {
        ...project,
        status: "idle",
        requestedAction: null,
        planning: markPlanningEvaluated(project.planning),
        updatedAt: this.now(),
      };
      await this.store.saveProject(idle);
      await this.recordEvent({
        type: "project.idle",
        projectId: project.id,
        before: projectLifecycleState(project),
        after: projectLifecycleState(idle),
      });
    }
  }

  private async recordSuppressedPlanningRecovery(): Promise<void> {
    for (const { project, tasks } of await this.store.listProjects()) {
      const execution = project.currentExecution;
      const result =
        execution?.action === "select_tasks" &&
        execution.planningRevision === project.planning.revision
          ? execution.result
          : undefined;
      const hasUnevaluatedBacklog = tasks.some(
        ({ status, requestedAction }) =>
          status === "backlog" && !requestedAction,
      );
      if (
        !projectCanSchedule(project) ||
        hasActiveProjectExecution(project) ||
        tasks.some(hasActiveTaskExecution) ||
        !hasUnevaluatedBacklog ||
        project.planning.evaluatedRevision !== project.planning.revision
      ) {
        continue;
      }
      await this.recordEvent({
        type: "recovery.planning_suppressed",
        component: "recovery",
        projectId: project.id,
        decision: "keep_current",
        reason: "planning_revision_already_evaluated",
        data: {
          planningRevision: project.planning.revision,
          outcome: result?.outcome ?? "unknown",
        },
      });
    }
  }

  private async dispatchTask(
    project: Project,
    task: Task,
    previous: Task = task,
  ): Promise<boolean> {
    if (!(await this.taskCanContinue(project, task))) return false;
    const attemptId = this.createId("attempt");
    let pending: Task;
    try {
      if (task.requestedAction === "review") {
        const activities = await this.store.listTaskActivities(
          project.id,
          task.id,
        );
        const boundWork = activities.find(
          ({ id, type }) =>
            id === task.workActivityId && type === "work_completed",
        );
        if (!boundWork) {
          throw new Error(
            `Task ${task.id} cannot ${task.requestedAction} without its bound work activity`,
          );
        }
      }
      pending = startTaskExecution(
        task,
        attemptId,
        this.createId("report_opportunity"),
        this.now(),
        task.modelRouting ??
          initialModelRouting(this.modelSettingsFor(project)),
      );
    } catch (error) {
      await this.recordEvent({
        type: "workflow.invariant_violated",
        projectId: project.id,
        taskId: task.id,
        attemptId,
        decision: "suppress_dispatch",
        reason: error instanceof Error ? error.message : String(error),
        before: taskLifecycleState(previous),
      });
      throw error;
    }
    pending.currentExecution!.leaseExpiresAt = this.leaseExpiration();
    await this.store.saveTask(project.id, pending);
    await this.recordEvent({
      type: "task.execution_started",
      projectId: project.id,
      taskId: pending.id,
      attemptId,
      before: taskLifecycleState(previous),
      after: taskLifecycleState(pending),
      data: {
        action: pending.currentExecution?.action,
        previousAttemptId: task.currentExecution?.attemptId ?? null,
      },
    });
    const result = await this.continueTaskDispatch(project, pending);
    return hasActiveTaskExecution(result);
  }

  private async continueTaskDispatch(
    project: Project,
    task: Task,
    recovery?: TaskTurnRecovery,
  ): Promise<Task> {
    if (!(await this.taskCanContinue(project, task)))
      return this.deferRestrictedTaskTurn(project, task);
    const execution = task.currentExecution!;
    const taskForTurn = this.prepareTaskForTurn(project, task);
    if (taskForTurn !== task) {
      await this.store.saveTask(project.id, taskForTurn);
    }
    const request = await this.taskDispatchRequest(project, taskForTurn);
    try {
      let withThread = taskForTurn;
      let threadId = execution.threadId;
      if (!threadId) {
        const conversation = await this.dispatcher.attachConversation(request);
        threadId = conversation.threadId;
        withThread = {
          ...taskForTurn,
          currentExecution: {
            ...taskForTurn.currentExecution!,
            threadId,
          },
          updatedAt: this.now(),
        };
        await this.store.saveTask(project.id, withThread);
        if (conversation.disposition === "conversation_active") {
          await this.queueWakeup(project, withThread);
          return withThread;
        }
        if (conversation.disposition === "created") {
          await this.recordEvent({
            type: "thread.created",
            projectId: project.id,
            taskId: task.id,
            attemptId: execution.attemptId,
            threadId,
            before: taskLifecycleState(taskForTurn),
            after: taskLifecycleState(withThread),
          });
        }
      }

      const dispatch = await dispatchWhenAvailable(threadId, async () => {
        if (execution.threadId && recovery?.resumePersistedThread) {
          await this.dispatcher.resumeThread(request, threadId);
        }
        return this.dispatcher.startTurn({ ...request, task: withThread }, threadId);
      });
      if (dispatch.status === "conversation_active") {
        if (dispatch.writerConflict && !recovery?.previousTask) await this.queueWakeup(project, withThread);
        return recovery?.previousTask
          ? this.restoreTaskAfterRecoveryRace(project, recovery.previousTask)
          : withThread;
      }

      const turnId = dispatch.turnId;
      const turnStartedAt = this.now();
      const running: Task = {
        ...withThread,
        currentExecution: {
          ...withThread.currentExecution!,
          status: "running",
          turnId,
          turnStartedAt,
          leaseExpiresAt: this.leaseExpiration(),
        },
        updatedAt: turnStartedAt,
      };
      await this.store.saveTask(project.id, running);
      if (recovery?.previousTask) {
        await this.recordTaskRecoveryStarted(
          project,
          recovery.previousTask,
          running,
        );
      }
      await this.recordEvent({
        type: "turn.started",
        projectId: project.id,
        taskId: task.id,
        attemptId: execution.attemptId,
        threadId,
        turnId,
        before: taskLifecycleState(withThread),
        after: taskLifecycleState(running),
      });
      if (recovery) {
        await this.recordTaskRecovery(
          project,
          running,
          turnId,
          turnStartedAt,
          recovery.recoveredTurnId,
        );
      }
      return running;
    } catch (error) {
      const current = (await this.requireTask(task.id)).task;
      const now = this.now();
      const reason = error instanceof Error ? error.message : String(error);
      if (recovery) {
        return this.blockTaskAfterRecoveryFailure(
          project,
          current,
          `任务执行恢复失败：${reason}`,
        );
      }
      const failed: Task = {
        ...current,
        status: "blocked",
        currentExecution: {
          ...current.currentExecution!,
          status: "failed",
          finishedAt: now,
        },
        updatedAt: now,
      };
      await this.store.saveTask(project.id, failed);
      const failedExecution = failed.currentExecution!;
      await this.recordEvent({
        type: "turn.failed",
        projectId: project.id,
        taskId: task.id,
        attemptId: execution.attemptId,
        ...(failedExecution.threadId
          ? { threadId: failedExecution.threadId }
          : {}),
        ...(failedExecution.turnId ? { turnId: failedExecution.turnId } : {}),
        reason,
        before: taskLifecycleState(current),
        after: taskLifecycleState(failed),
      });
      await this.recordTaskLifecycleActivity(
        project,
        failed,
        "execution_failed",
        reason,
        now,
      );
      return failed;
    }
  }

  private async continueTaskReportRequest(
    project: Project,
    task: Task,
    recovery?: TaskTurnRecovery,
  ): Promise<Task> {
    if (!(await this.taskCanContinue(project, task)))
      return this.deferRestrictedTaskTurn(project, task);
    const execution = task.currentExecution!;
    try {
      const taskForTurn = this.prepareTaskForTurn(project, task);
      if (taskForTurn !== task) {
        await this.store.saveTask(project.id, taskForTurn);
      }
      const request = await this.taskDispatchRequest(project, taskForTurn);
      const threadId = execution.threadId!;
      const dispatch = await dispatchWhenAvailable(threadId, async () => {
        if (recovery?.resumePersistedThread) {
          await this.dispatcher.resumeThread(request, threadId);
        }
        return this.dispatcher.requestReport(request, threadId);
      });
      if (dispatch.status === "conversation_active") {
        if (dispatch.writerConflict && !recovery?.previousTask) await this.queueWakeup(project, taskForTurn);
        return recovery?.previousTask
          ? this.restoreTaskAfterRecoveryRace(project, recovery.previousTask)
          : taskForTurn;
      }

      const turnStartedAt = this.now();
      const reminded: Task = {
        ...taskForTurn,
        currentExecution: {
          ...taskForTurn.currentExecution!,
          status: "awaiting_report",
          turnId: dispatch.turnId,
          turnStartedAt,
          leaseExpiresAt: this.leaseExpiration(),
        },
        updatedAt: turnStartedAt,
      };
      delete reminded.currentExecution?.turnCompletedAt;
      await this.store.saveTask(project.id, reminded);
      if (recovery?.previousTask) {
        await this.recordTaskRecoveryStarted(
          project,
          recovery.previousTask,
          reminded,
        );
      }
      await this.recordEvent({
        type: "turn.started",
        projectId: project.id,
        taskId: task.id,
        attemptId: execution.attemptId,
        ...(execution.threadId ? { threadId: execution.threadId } : {}),
        turnId: dispatch.turnId,
        before: taskLifecycleState(taskForTurn),
        after: taskLifecycleState(reminded),
      });
      if (recovery) {
        await this.recordTaskRecovery(
          project,
          reminded,
          dispatch.turnId,
          turnStartedAt,
          recovery.recoveredTurnId,
        );
      }
      return reminded;
    } catch (error) {
      if (!recovery) throw error;
      const current = (await this.requireTask(task.id)).task;
      const reason = error instanceof Error ? error.message : String(error);
      return this.blockTaskAfterRecoveryFailure(
        project,
        current,
        `任务执行恢复失败：${reason}`,
      );
    }
  }

  private async recordTaskRecovery(
    project: Project,
    task: Task,
    turnId: string,
    occurredAt: string,
    recoveredTurnId?: string,
  ): Promise<void> {
    const execution = task.currentExecution!;
    await this.recordEvent({
      type: "task.execution_recovered",
      projectId: project.id,
      taskId: task.id,
      attemptId: execution.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      turnId,
      decision: "resume_current_execution",
      result: "turn_started",
      data: { recoveredTurnId: recoveredTurnId ?? null },
    });
    await this.recordTaskLifecycleActivity(
      project,
      task,
      "execution_recovered",
      "服务中断后已在原任务对话中恢复执行。",
      occurredAt,
    );
  }

  private async recordTaskRecoveryStarted(
    project: Project,
    previousTask: Task,
    recoveredTask: Task,
  ): Promise<void> {
    const execution = previousTask.currentExecution!;
    await this.recordEvent({
      type: "task.execution_recovery_started",
      projectId: project.id,
      taskId: previousTask.id,
      attemptId: execution.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      ...(execution.turnId ? { turnId: execution.turnId } : {}),
      before: taskLifecycleState(previousTask),
      after: taskLifecycleState(recoveredTask),
      data: { action: execution.action },
    });
  }

  private async restoreTaskAfterRecoveryRace(
    project: Project,
    previousTask: Task,
  ): Promise<Task> {
    await this.store.saveTask(project.id, previousTask);
    await this.recordRecoverySuppressed(
      project.id,
      previousTask,
      previousTask.currentExecution!.attemptId,
      "conversation_became_active",
    );
    return previousTask;
  }

  private async repositoryPathForReport(
    task: Task,
    execution: NonNullable<Task["currentExecution"]>,
    activities: readonly TaskActivity[],
    report: TaskReport,
  ): Promise<string | undefined> {
    if (requestsReview(report) && report.workspacePath) {
      const repositoryPath =
        await this.repositoryPaths.resolveWorkspaceRepository(
          report.workspacePath,
        );
      const originalRepository = task.origin?.repositoryPath;
      if (
        originalRepository &&
        resolve(repositoryPath) !== resolve(originalRepository)
      ) {
        throw new InvalidTaskReportError(
          `Task ${task.id} is bound to ${originalRepository} and cannot report work from ${repositoryPath}`,
        );
      }
      return repositoryPath;
    }

    const workId = execution.workActivityId ?? task.workActivityId;
    const boundWork = workId
      ? activities.find(({ id }) => id === workId)
      : undefined;
    return boundWork?.evidence?.repositoryPath ?? task.origin?.repositoryPath;
  }

  private async finalizeTaskReport(
    project: Project,
    task: Task,
    report: TaskReport,
    reportSubmittedAt: string,
  ): Promise<Task> {
    let completed = applyTaskReport(
      task,
      report,
      this.now(),
      reportSubmittedAt,
    );
    if (completed.currentExecution?.status === "waiting_for_input" ||
        (completed.currentExecution?.status === "waiting_for_resume" &&
          completed.source?.kind === "inspection" && completed.requestedAction === "work")) {
      completed = this.rotateReportOpportunity(completed);
    }
    await this.store.saveTask(project.id, completed);
    await this.recordEvent({
      type: eventForTask(completed),
      projectId: project.id,
      taskId: task.id,
      attemptId: report.attemptId,
      ...(task.currentExecution?.threadId
        ? { threadId: task.currentExecution.threadId }
        : {}),
      ...(task.currentExecution?.turnId
        ? { turnId: task.currentExecution.turnId }
        : {}),
      before: taskLifecycleState(task),
      after: taskLifecycleState(completed),
    });
    if (completed.status === "done" && task.status !== "done") {
      await this.reassessMilestoneAfterTaskEnd(completed);
      await this.revisePlanning(project.id, "task_completed");
    }
    return completed;
  }

  private async finalizeSubmittedTaskReport(
    project: Project,
    task: Task,
  ): Promise<Task> {
    const execution = task.currentExecution;
    if (!execution?.submittedActivityId || !execution.turnId) {
      throw new Error(`Task ${task.id} has no submitted report to finalize`);
    }
    const activity = await this.requireTaskActivity(
      project.id,
      task.id,
      execution.submittedActivityId,
    );
    const now = this.now();
    const taskWithCompletedTurn: Task = {
      ...task,
      currentExecution: { ...execution, turnCompletedAt: now },
      updatedAt: now,
    };
    await this.recordEvent({
      type: "turn.completed",
      projectId: project.id,
      taskId: task.id,
      attemptId: execution.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      turnId: execution.turnId,
      before: taskLifecycleState(task),
      after: taskLifecycleState(taskWithCompletedTurn),
    });
    const completed = await this.finalizeTaskReport(
      project,
      taskWithCompletedTurn,
      taskReportFromActivity(activity),
      activity.occurredAt,
    );
    await this.reconcileInternal();
    return completed;
  }

  private async finalizeProjectReport(
    project: Project,
    report: ProjectReport,
  ): Promise<Project> {
    return this.finalizeTaskSelection(project, report);
  }

  private async finalizeTaskSelection(
    project: Project,
    report: ProjectReport,
  ): Promise<Project> {
    if (!(await this.productDocumentIsCurrent(project))) {
      throw new WorkflowConflictError(
        "PROJECT.md has unrecorded changes; task selection was superseded",
      );
    }
    const execution = project.currentExecution!;
    const planningRevision =
      execution.planningRevision ?? project.planning.revision;
    if (planningRevision !== project.planning.revision) {
      throw new WorkflowConflictError(
        `Task selection revision ${planningRevision} was superseded by ${project.planning.revision}`,
      );
    }
    const selected = await this.validateTaskSelectionReport(project.id, report);
    if (report.outcome === "selected") {
      for (const task of selected) {
        await this.store.saveTask(project.id, {
          ...task,
          requestedAction: "work",
          updatedAt: this.now(),
        });
      }
    }

    const completed: Project = {
      ...project,
      status: "active",
      requestedAction: null,
      currentExecution: completedProjectExecution(project, this.now()),
      modelRouting: execution.modelRouting,
      planning: markPlanningEvaluated(project.planning),
      updatedAt: this.now(),
    };
    await this.store.saveProject(completed);
    await this.recordEvent({
      type: `project.selection_${report.outcome}`,
      projectId: project.id,
      attemptId: report.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      ...(execution.turnId ? { turnId: execution.turnId } : {}),
      before: projectLifecycleState(project),
      after: projectLifecycleState(completed),
      data: { taskIds: report.taskIds ?? [] },
    });
    return completed;
  }

  private async validateProjectReportBeforeSave(
    project: Project,
    report: ProjectReport,
  ): Promise<void> {
    if (!(await this.productDocumentIsCurrent(project))) {
      throw new WorkflowConflictError(
        "PROJECT.md has unrecorded changes; update product facts before task selection",
      );
    }
    await this.validateTaskSelectionReport(project.id, report);
  }

  private async validateTaskSelectionReport(
    projectId: string,
    report: ProjectReport,
  ): Promise<Task[]> {
    const snapshot = await this.requireSnapshot(projectId);
    const execution = snapshot.project.currentExecution;
    if (
      execution?.planningRevision !== undefined &&
      execution.planningRevision !== snapshot.project.planning.revision
    ) {
      throw new WorkflowConflictError(
        `Task selection revision ${execution.planningRevision} was superseded by ${snapshot.project.planning.revision}`,
      );
    }
    if (report.outcome === "selected") {
      const taskIds = report.taskIds!;
      if (new Set(taskIds).size !== taskIds.length) {
        throw new WorkflowConflictError("Selected task IDs must be unique");
      }

      const restricted = await this.restrictedTaskIds(projectId);
      const availableTasks = snapshot.tasks.filter(
        ({ id, status, requestedAction }) =>
          status === "backlog" && !requestedAction && !restricted.has(id),
      );
      const availableTasksById = new Map(
        availableTasks.map((task) => [task.id, task]),
      );
      const unavailableTaskIds = taskIds.filter(
        (taskId) => !availableTasksById.has(taskId),
      );
      if (unavailableTaskIds.length > 0) {
        const availableTaskIds = availableTasks.map(({ id }) => id).join(", ");
        throw new WorkflowConflictError(
          `Task IDs ${unavailableTaskIds.join(
            ", ",
          )} are not available for selection. ` +
            `Available task IDs: ${availableTaskIds || "none"}`,
        );
      }

      const selectionCapacity =
        execution?.selectionCapacity ??
        availableProjectPlanningCapacity(
          snapshot,
          projectConcurrencyLimit(snapshot.project, this.maxConcurrentTasks),
        );
      if (taskIds.length > selectionCapacity) {
        throw new WorkflowConflictError(
          `Selected ${taskIds.length} tasks but only ${selectionCapacity} slots are available to this selection`,
        );
      }
      return taskIds.map((taskId) => availableTasksById.get(taskId)!);
    }

    if (
      report.outcome === "wait_for_active_tasks" &&
      !snapshot.tasks.some(hasOngoingTaskExecution)
    ) {
      throw new WorkflowConflictError(
        "wait_for_active_tasks requires at least one ongoing task",
      );
    }
    return [];
  }

  private async blockTaskForMissingReport(
    project: Project,
    task: Task,
    reportReminderCount: number,
  ): Promise<Task> {
    const now = this.now();
    const blocked: Task = {
      ...task,
      status: "blocked",
      currentExecution: {
        ...task.currentExecution!,
        status: "failed",
        reportReminderCount,
        turnCompletedAt: now,
        finishedAt: now,
      },
      updatedAt: now,
    };
    await this.store.saveTask(project.id, blocked);
    await this.recordEvent({
      type: "turn.failed",
      projectId: project.id,
      taskId: task.id,
      attemptId: task.currentExecution!.attemptId,
      ...(task.currentExecution?.threadId
        ? { threadId: task.currentExecution.threadId }
        : {}),
      ...(task.currentExecution?.turnId
        ? { turnId: task.currentExecution.turnId }
        : {}),
      reason: "missing_report",
      before: taskLifecycleState(task),
      after: taskLifecycleState(blocked),
    });
    await this.recordTaskLifecycleActivity(
      project,
      blocked,
      "execution_failed",
      "任务对话结束后未提交有效汇报。",
      now,
    );
    return blocked;
  }

  private async blockTaskAfterRecoveryFailure(
    project: Project,
    task: Task,
    reason: string,
  ): Promise<Task> {
    const now = this.now();
    const blocked: Task = {
      ...task,
      status: "blocked",
      currentExecution: executionWithoutWait({
        ...task.currentExecution!,
        status: "failed",
        finishedAt: now,
      }),
      updatedAt: now,
    };
    await this.store.saveTask(project.id, blocked);
    await this.recordEvent({
      type: "task.execution_recovery_failed",
      projectId: project.id,
      taskId: task.id,
      attemptId: task.currentExecution!.attemptId,
      reason,
      before: taskLifecycleState(task),
      after: taskLifecycleState(blocked),
    });
    await this.recordTaskLifecycleActivity(
      project,
      blocked,
      "execution_failed",
      reason,
      now,
    );
    return blocked;
  }

  private async startReplacementTaskExecution(
    project: Project,
    current: Task,
  ): Promise<Task> {
    const execution = current.currentExecution;
    const restartable: Task = execution
      ? {
          ...current,
          currentExecution: executionWithoutWait({
            ...execution,
            status: "interrupted",
            finishedAt: this.now(),
          }),
        }
      : current;
    const dispatched = await this.dispatchTask(project, restartable, current);
    return dispatched ? (await this.requireTask(current.id)).task : current;
  }

  private async assertTaskCanBeCancelled(project: Project, task: Task): Promise<void> {
    if (isProjectArchived(project)) {
      throw new WorkflowConflictError("项目已归档，请恢复项目后再取消任务。");
    }
    const runningMessage = "任务正在执行，暂时无法取消。请等待本轮结束后重试。";
    if (!taskCanBeCancelled(project, task)) throw new WorkflowConflictError(runningMessage);

    // 普通阻塞会结束执行，但工作与审查对话仍可由用户手动继续。
    const activities = await this.store.listTaskActivities(project.id, task.id);
    const { conversations } = projectTaskActivities(activities, task.workActivityId);
    const threadIds = new Set([
      task.currentExecution?.threadId,
      conversations.workThreadId,
      conversations.reviewThreadId,
    ].filter((threadId): threadId is string => Boolean(threadId)));
    const activeThreads = await Promise.all(
      [...threadIds].map(threadId => this.dispatcher.isThreadActive(threadId)),
    );
    if (activeThreads.some(Boolean)) throw new WorkflowConflictError(runningMessage);
  }

  private async cancelTaskInternal(
    project: Project,
    task: Task,
    cancellation: NonNullable<Task["cancellation"]>,
  ): Promise<Task> {
    if (["done", "cancelled"].includes(task.status)) return task;
    const now = cancellation.cancelledAt;
    const execution = task.currentExecution;
    const wasActive = taskHasActiveTurn(task);
    const cancelled: Task = {
      ...task,
      status: "cancelled",
      requestedAction: null,
      cancellation,
      ...(execution
        ? {
            currentExecution: executionWithoutWait({
              ...execution,
              status: "interrupted" as const,
              finishedAt: now,
            }),
          }
        : {}),
      updatedAt: cancellation.cancelledAt,
    };
    await this.store.saveTask(project.id, cancelled);
    await this.recordEvent({
      type: "task.cancelled",
      projectId: project.id,
      taskId: task.id,
      ...(execution ? { attemptId: execution.attemptId } : {}),
      ...(execution?.threadId ? { threadId: execution.threadId } : {}),
      ...(execution?.turnId ? { turnId: execution.turnId } : {}),
      reason: cancellation.reason,
      before: taskLifecycleState(task),
      after: taskLifecycleState(cancelled),
      data: {
        cancelledBy: cancellation.cancelledBy,
        decisionBasis: cancellation.decisionBasis,
      },
    });
    await this.recordTaskLifecycleActivity(
      project,
      cancelled,
      "cancelled",
      cancellation.reason,
      now,
      {
        reason: cancellation.reason,
        decisionBasis: cancellation.decisionBasis,
      },
    );
    if (wasActive && execution?.threadId && execution.turnId) {
      try {
        await this.dispatcher.interrupt(
          await this.taskDispatchRequest(project, task),
        );
      } catch (error) {
        await this.recordEvent({
          type: "turn.interrupt_failed",
          projectId: project.id,
          taskId: task.id,
          attemptId: execution.attemptId,
          data: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    }
    return cancelled;
  }

  private async taskDispatchRequest(
    project: Project,
    task: Task,
  ): Promise<DispatchRequest> {
    return {
      project,
      task,
      activity: projectTaskActivities(
        await this.store.listTaskActivities(project.id, task.id),
        task.currentExecution?.workActivityId ?? task.workActivityId,
      ),
    };
  }

  private prepareTaskForTurn(
    project: Project,
    task: Task,
    options: { rotateReportOpportunity?: boolean } = {},
  ): Task {
    const execution = task.currentExecution!;
    const now = this.now();
    const modelRouting = prepareModelRoutingForTurn(
      execution.modelRouting,
      this.modelSettingsFor(project),
      new Date(now),
      this.modelPrimaryProbeAfterMs,
    );
    if (
      !options.rotateReportOpportunity &&
      modelRouting === execution.modelRouting
    ) {
      return task;
    }
    const prepared: Task = {
      ...task,
      currentExecution: {
        ...execution,
        modelRouting,
        ...(options.rotateReportOpportunity
          ? { reportOpportunityId: this.createId("report_opportunity") }
          : {}),
      },
      updatedAt: now,
    };
    if (options.rotateReportOpportunity) {
      delete prepared.currentExecution?.submittedActivityId;
    }
    return prepared;
  }

  private modelSettingsFor(project: Project): ModelRoutingSettings {
    return project.modelConfig ?? this.models;
  }

  private async productDocumentIsCurrent(project: Project): Promise<boolean> {
    const document = await this.store.readProductDocumentSnapshot(project.id);
    return (
      hasProductFacts(document.document) &&
      document.digest === project.productFacts.digest
    );
  }

  private async acceptProductDocumentChange(
    project: Project,
    change: ProductDocumentChange,
  ): Promise<AcceptedProductDocumentChange> {
    const decisionSummary = change.decisionSummary.trim();
    if (!decisionSummary) {
      throw new WorkflowConflictError(
        "Product document changes require a decision summary",
      );
    }
    if (
      change.expectedRevision !== project.productFacts.revision ||
      change.expectedDigest !== project.productFacts.digest
    ) {
      throw new WorkflowConflictError(
        `Product document revision ${change.expectedRevision} is stale; ` +
          `current revision is ${project.productFacts.revision}`,
      );
    }

    const document = await this.store.readProductDocumentSnapshot(project.id);
    if (!hasProductFacts(document.document)) {
      throw new WorkflowConflictError("PROJECT.md must not be empty");
    }
    if (document.digest !== change.documentDigest) {
      throw new WorkflowConflictError(
        "PROJECT.md changed after the notification was prepared",
      );
    }
    if (document.digest === project.productFacts.digest) {
      throw new WorkflowConflictError("PROJECT.md has no unrecorded changes");
    }
    return { decisionSummary, digest: document.digest };
  }

  private recordProductDocumentChange(
    previous: Project,
    project: Project,
    change: AcceptedProductDocumentChange,
  ): Promise<unknown> {
    return this.recordEvent({
      type: "project.product_document_updated",
      projectId: project.id,
      decision: change.decisionSummary,
      before: projectLifecycleState(previous),
      after: projectLifecycleState(project),
      data: {
        previousDocumentRevision: previous.productFacts.revision,
        documentRevision: project.productFacts.revision,
        previousDocumentDigest: previous.productFacts.digest,
        documentDigest: project.productFacts.digest,
      },
    });
  }

  private recordSupersededSelection(
    previous: Project,
    project: Project,
    reason: string,
  ): Promise<unknown> {
    const execution = previous.currentExecution;
    if (!execution || !hasActiveProjectExecution(previous)) {
      return Promise.resolve();
    }
    return this.recordEvent({
      type: "project.selection_superseded",
      projectId: project.id,
      attemptId: execution.attemptId,
      ...(execution.threadId ? { threadId: execution.threadId } : {}),
      ...(execution.turnId ? { turnId: execution.turnId } : {}),
      before: projectLifecycleState(previous),
      after: projectLifecycleState(project),
      data: {
        planningRevision:
          execution.planningRevision ?? previous.planning.revision,
        reason,
      },
    });
  }

  private rotateReportOpportunity(task: Task): Task {
    return {
      ...task,
      currentExecution: {
        ...task.currentExecution!,
        reportOpportunityId: this.createId("report_opportunity"),
      },
    };
  }

  private async recordTaskLifecycleActivity(
    project: Project,
    task: Task,
    type:
      | "scheduled_resume_started"
      | "scheduled_resume_rescheduled"
      | "execution_recovered"
      | "execution_failed"
      | "cancelled",
    summary: string,
    occurredAt: string,
    evidence?: NonNullable<TaskActivity["evidence"]>,
  ): Promise<void> {
    const execution = task.currentExecution;
    const activity = createTaskLifecycleActivity({
      activityId: this.createId("activity"),
      projectId: project.id,
      taskId: task.id,
      type,
      summary,
      occurredAt,
      ...(execution?.attemptId ? { attemptId: execution.attemptId } : {}),
      ...(execution?.action ? { action: execution.action } : {}),
      ...(execution?.threadId ? { threadId: execution.threadId } : {}),
      ...(evidence ? { evidence } : {}),
    });
    await this.recordEvent({
      type: "task.activity_recorded",
      projectId: project.id,
      taskId: task.id,
      ...(execution?.attemptId ? { attemptId: execution.attemptId } : {}),
      ...(execution?.threadId ? { threadId: execution.threadId } : {}),
      data: { activity },
    });
  }

  private async revisePlanning(
    projectId: string,
    reason:
      | "task_completed"
      | "task_cancelled"
      | "concurrency_changed"
      | "manual_replan",
  ): Promise<Project> {
    const snapshot = await this.requireSnapshot(projectId);
    let current = snapshot.project;
    const execution = current.currentExecution;
    if (
      execution?.action === "select_tasks" &&
      activeExecutionStatuses.has(execution.status)
    ) {
      current = await this.requirePlanningCoordinator().cancel(current);
      await this.recordEvent({
        type: "project.selection_superseded",
        projectId,
        attemptId: execution.attemptId,
        before: projectLifecycleState(snapshot.project),
        after: projectLifecycleState(current),
        data: {
          planningRevision:
            execution.planningRevision ?? current.planning.revision,
          reason,
        },
      });
    }

    const revised: Project = {
      ...current,
      status: current.status === "cancelled" ? "cancelled" : "active",
      requestedAction:
        current.currentExecution?.action === "select_tasks"
          ? null
          : current.requestedAction,
      planning: advancePlanning(
        current.planning,
        reason,
        this.now(),
        this.maxConcurrentTasks,
      ),
      updatedAt: this.now(),
    };
    await this.store.saveProject(revised);
    await this.recordPlanningRevision(
      revised,
      snapshot.project.planning.revision,
    );
    return revised;
  }

  private recordPlanningRevision(
    project: Project,
    previousRevision: number,
  ): Promise<unknown> {
    return this.recordEvent({
      type: "project.planning_revision_advanced",
      projectId: project.id,
      before: { status: project.status },
      after: { status: project.status },
      data: {
        previousRevision,
        planningRevision: project.planning.revision,
        reason: project.planning.changeReason,
      },
    });
  }

  private async requireTask(
    taskId: string,
  ): Promise<{ project: Project; task: Task }> {
    const found = await this.store.findTask(taskId);
    if (!found) throw new Error(`Task ${taskId} was not found`);
    return found;
  }

  private async requireScheduledTaskResume(
    taskId: string,
  ): Promise<{ project: Project; task: Task }> {
    const found = await this.requireTask(taskId);
    if (
      found.task.currentExecution?.status !== "waiting_for_resume" ||
      !found.task.currentExecution.scheduledResume
    ) {
      throw new WorkflowConflictError(
        `Task ${taskId} is not waiting for a scheduled resume`,
      );
    }
    return found;
  }

  private async requireTaskActivity(
    projectId: string,
    taskId: string,
    activityId: string,
  ): Promise<TaskActivity> {
    const activity = (
      await this.store.listTaskActivities(projectId, taskId)
    ).find(({ id }) => id === activityId);
    if (!activity) throw new Error(`Task activity ${activityId} was not found`);
    return activity;
  }

  private async requireSnapshot(projectId: string): Promise<ProjectSnapshot> {
    const snapshot = await this.store.getProject(projectId);
    if (!snapshot) throw new Error(`Project ${projectId} was not found`);
    return snapshot;
  }

  private async commandTarget(
    command: CodriveCommand,
  ): Promise<{ projectId?: string; taskId?: string }> {
    if (command.type === "decision.reply") {
      const { scope, id } = command.payload;
      if (scope === "project")
        return (await this.store.getProject(id)) ? { projectId: id } : {};
      if (scope === "milestone") {
        const found = await this.store.findMilestone(id);
        return found ? { projectId: found.project.id } : {};
      }
      const found = await this.store.findTask(id);
      return found ? { projectId: found.project.id, taskId: id } : {};
    }
    if ("projectId" in command.payload) {
      return (await this.store.getProject(command.payload.projectId))
        ? { projectId: command.payload.projectId }
        : {};
    }
    if ("milestoneId" in command.payload) {
      const found = await this.store.findMilestone(command.payload.milestoneId);
      return found ? { projectId: found.project.id } : {};
    }
    if ("taskId" in command.payload) {
      const found = await this.store.findTask(command.payload.taskId);
      return {
        ...(found ? { projectId: found.project.id } : {}),
        taskId: command.payload.taskId,
      };
    }
    return {};
  }

  private async recordRecoverySuppressed(
    projectId: string,
    task: Task,
    expectedAttemptId: string,
    reason: string,
  ): Promise<void> {
    const execution = task.currentExecution;
    await this.recordEvent({
      type: "recovery.execution_suppressed",
      component: "recovery",
      projectId,
      taskId: task.id,
      attemptId: expectedAttemptId,
      ...(execution?.threadId ? { threadId: execution.threadId } : {}),
      ...(execution?.turnId ? { turnId: execution.turnId } : {}),
      decision: "keep_current",
      reason,
      data: {
        currentAttemptId: execution?.attemptId ?? null,
        currentExecutionStatus: execution?.status ?? null,
      },
    });
  }

  private requirePlanningCoordinator(): PlanningCoordinator {
    if (!this.planningCoordinator) {
      throw new Error("Project execution is not configured");
    }
    return this.planningCoordinator;
  }

  private recordEvent(
    event: Omit<CodriveEvent, "schemaVersion" | "eventId" | "occurredAt">,
  ): Promise<unknown> {
    return this.lifecycle.record(event);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operation.then(operation, operation);
    this.operation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private leaseExpiration(): string {
    return new Date(
      Date.parse(this.now()) + this.executionLeaseMs,
    ).toISOString();
  }
}

function canDispatchTask(task: Task): boolean {
  if (!task.requestedAction) return false;
  if (task.status === "blocked") return false;
  if (!task.currentExecution) return true;
  return task.currentExecution.status === "completed" || task.currentExecution.status === "queued_reply";
}

function hasActiveTaskExecution(task: Task): boolean {
  return task.currentExecution
    ? activeExecutionStatuses.has(task.currentExecution.status)
    : false;
}

function matchesRecoveryTarget(
  projectId: string,
  task: Task,
  target: TaskExecutionIdentity,
): boolean {
  const execution = task.currentExecution;
  return Boolean(
    projectId === target.projectId &&
      task.id === target.taskId &&
      task.requestedAction === target.action &&
      execution?.action === target.action &&
      execution.attemptId === target.attemptId &&
      execution.status === target.executionStatus &&
      execution.threadId === target.threadId &&
      execution.turnId === target.turnId &&
      inFlightExecutionStatuses.has(execution.status),
  );
}

function hasOngoingTaskExecution(task: Task): boolean {
  return task.currentExecution
    ? reportableExecutionStatuses.has(task.currentExecution.status)
    : false;
}

function hasActiveProjectExecution(project: Project): boolean {
  return project.currentExecution
    ? activeExecutionStatuses.has(project.currentExecution.status)
    : false;
}

function countActiveTasks(tasks: Task[]): number {
  return tasks.filter(hasActiveTaskExecution).length;
}

function availableProjectPlanningCapacity(
  snapshot: ProjectSnapshot,
  concurrencyLimit: number,
): number {
  const reservedWorkTasks = snapshot.tasks.filter(
    ({ status, requestedAction }) =>
      status === "backlog" && requestedAction !== null,
  ).length;
  return Math.max(
    0,
    concurrencyLimit - countActiveTasks(snapshot.tasks) - reservedWorkTasks,
  );
}

function projectConcurrencyLimit(project: Project, fallback: number): number {
  return project.planning.concurrencyLimit ?? fallback;
}

function projectArchiveConflict(blocker: ProjectArchiveBlocker): string {
  const status = archiveExecutionStatusLabel(blocker.status);
  if (blocker.scope === "project") {
    return `项目规划执行仍处于“${status}”，请先完成或取消该执行后再归档。`;
  }
  return `任务“${blocker.taskTitle}”的执行仍处于“${status}”，请先完成或取消该执行后再归档。`;
}

function archiveExecutionStatusLabel(status: ExecutionStatus): string {
  switch (status) {
    case "pending":
      return "正在启动";
    case "running":
      return "正在运行";
    case "retry_scheduled":
      return "等待重试";
    case "awaiting_report":
      return "等待汇报";
    case "waiting_for_input":
      return "等待输入";
    case "waiting_for_resume":
      return "计划等待";
    case "queued_reply":
      return "回复排队中";
    default:
      return status;
  }
}

function compareTaskDispatchCandidates(
  left: { project: Project; task: Task },
  right: { project: Project; task: Task },
): number {
  const actionPriority = (task: Task) =>
    task.requestedAction === "review" ? 0 : 1;
  return (
    actionPriority(left.task) - actionPriority(right.task) ||
    (left.task.currentExecution?.queuedReply?.queuedAt ?? left.task.updatedAt).localeCompare(
      right.task.currentExecution?.queuedReply?.queuedAt ?? right.task.updatedAt,
    ) ||
    left.project.id.localeCompare(right.project.id) ||
    left.task.order - right.task.order ||
    left.task.id.localeCompare(right.task.id)
  );
}

function compareScheduledTaskResumes(
  left: { project: Project; task: Task },
  right: { project: Project; task: Task },
): number {
  return (
    Date.parse(left.task.currentExecution!.scheduledResume!.resumeAt) -
      Date.parse(right.task.currentExecution!.scheduledResume!.resumeAt) ||
    left.project.id.localeCompare(right.project.id) ||
    left.task.order - right.task.order ||
    left.task.id.localeCompare(right.task.id)
  );
}

function isScheduledTaskResumeDue(
  task: Task,
  now: Date,
  threadId?: string,
  includeDeferred = false,
): boolean {
  const execution = task.currentExecution;
  return Boolean(
    task.requestedAction &&
      execution?.status === "waiting_for_resume" &&
      execution.scheduledResume &&
      (!threadId
        ? includeDeferred || !execution.scheduledResume.wakeAttemptedAt
        : execution.threadId === threadId) &&
      Date.parse(execution.scheduledResume.resumeAt) <= now.getTime(),
  );
}

function comparePlanningCandidates(
  left: ProjectSnapshot,
  right: ProjectSnapshot,
): number {
  return (
    left.project.planning.changedAt.localeCompare(
      right.project.planning.changedAt,
    ) || left.project.id.localeCompare(right.project.id)
  );
}

function completedProjectExecution(
  project: Project,
  now: string,
): NonNullable<Project["currentExecution"]> {
  return {
    ...project.currentExecution!,
    status: "completed",
    finishedAt: now,
  };
}

function eventForTask(task: Task): string {
  if (task.currentExecution?.status === "waiting_for_resume") {
    return "task.scheduled_resume_waiting";
  }
  switch (task.status) {
    case "reviewing":
      return "task.review_requested";
    case "working":
      return "task.work_requested";
    case "done":
      return "task.completed";
    case "waiting_for_input":
      return "task.waiting_for_input";
    default:
      return "task.updated";
  }
}

function validateBoundWorkReport(
  task: Task,
  activities: readonly TaskActivity[],
  report: TaskReport,
): void {
  const execution = task.currentExecution!;
  if (report.outcome === "no_action" && task.workActivityId) {
    throw new InvalidTaskReportError("已有交付结果，请完成审查和交付，或按取消流程结束任务。");
  }
  const closing = execution.action === "work" && report.outcome === "completed" && !requestsReview(report);
  if (!closing && execution.action !== "review") return;
  const workId = execution.workActivityId ?? task.workActivityId;
  if (closing && !workId && !report.mergedCommit) return;
  const work = activities.find(({ id, type }) => id === workId && type === "work_completed");
  if (!work) {
    throw new WorkflowConflictError(`Task execution ${execution.attemptId} is not bound to a work activity`);
  }
  if (closing) {
    const review = [...activities].reverse().find(a => a.workActivityId === work.id &&
      (a.type === "review_approved" || a.type === "review_changes_requested"));
    if (review?.type !== "review_approved") {
      throw new InvalidTaskReportError("当前成果尚未通过独立审查，请先送审。");
    }
    // 迁移前已经合入并进入发布的任务仍可沿用原合入凭证。
    const alreadyMerged = activities.some(a => a.type === "integration_work_required" &&
      a.workActivityId === work.id && a.evidence?.mergedCommit);
    if (work.evidence?.candidateCommit && !alreadyMerged) {
      requireGitEvidence(report, "mergedCommit");
    }
  } else if (work.evidence?.candidateCommit && report.outcome === "approved") {
    requireGitEvidence(report, "reviewedMainCommit");
  }
}

function requireGitEvidence(
  report: TaskReport,
  field: "reviewedMainCommit" | "mergedCommit",
): void {
  if (!report[field]) {
    throw new InvalidTaskReportError(
      `Report ${report.attemptId} requires ${field} for code-backed work`,
    );
  }
}

function reportActivityForIdempotency(
  activities: readonly TaskActivity[],
  report: TaskReport,
): TaskActivity | undefined {
  return activities.find(
    ({ attemptId, outcome, reportOpportunityId }) =>
      attemptId === report.attemptId &&
      outcome !== undefined &&
      reportOpportunityId === report.reportOpportunityId,
  );
}

function commandSummary(command: CodriveCommand): Record<string, unknown> {
  const summary: Record<string, unknown> = { commandType: command.type };
  if ("action" in command.payload) summary.action = command.payload.action;
  if ("decisionBasis" in command.payload) {
    summary.decisionBasis = command.payload.decisionBasis;
  }
  if ("outcome" in command.payload) summary.outcome = command.payload.outcome;
  if ("tasks" in command.payload) {
    summary.taskCount = command.payload.tasks.length;
  }
  if (command.type === "project.update_product_document") {
    summary.expectedDocumentRevision = command.payload.expectedRevision;
  }
  if (command.type === "task.update_definition") {
    summary.changedFields = Object.keys(command.payload.changes);
    summary.updatesProductDocument = Boolean(
      command.payload.productDocumentChange,
    );
  }
  return summary;
}

function cancellationInput(
  payload: Pick<CancellationInput, "decisionBasis" | "reason">,
  source: LifecycleEventSource,
): CancellationInput {
  return {
    cancelledBy: source === "skill" ? "codex" : "user",
    decisionBasis: payload.decisionBasis,
    reason: requireCancellationReason(payload.reason),
  };
}

function requireCancellationReason(reason: string): string {
  const normalized = reason.trim();
  if (!normalized) {
    throw new WorkflowConflictError("Cancellation requires a reason");
  }
  return normalized;
}

const rfc3339AbsoluteTime =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function requireFutureRfc3339(value: string, now: string): string {
  if (!rfc3339AbsoluteTime.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new WorkflowConflictError(
      "resumeAt must be an RFC 3339 absolute time",
    );
  }
  if (Date.parse(value) <= Date.parse(now)) {
    throw new WorkflowConflictError("resumeAt must be in the future");
  }
  return new Date(value).toISOString();
}

// 桌面端持有原会话时，App Server 可能在恢复线程时就返回占用，早于回合状态检查。
async function dispatchWhenAvailable(
  threadId: string,
  start: () => Promise<TurnDispatchResult>,
): Promise<TurnDispatchResult> {
  try {
    return await start();
  } catch (error) {
    if (isThreadWriterConflict(error, threadId)) {
      return { status: "conversation_active", writerConflict: true };
    }
    throw error;
  }
}

function resetScheduledWakeAttempt(
  schedule: NonNullable<Task["currentExecution"]>["scheduledResume"] & {},
  resumeAt: string,
) {
  const { wakeAttemptedAt: _wakeAttemptedAt, ...waiting } = schedule;
  return { ...waiting, resumeAt };
}

function executionWithoutWait(
  execution: NonNullable<Task["currentExecution"]>,
): NonNullable<Task["currentExecution"]> {
  const { scheduledResume: _schedule, queuedReply: _reply, ...rest } = execution;
  return rest;
}

function commandResultTarget(result: unknown): {
  projectId?: string;
  taskId?: string;
} {
  if (!result || typeof result !== "object") return {};
  if (
    "project" in result &&
    result.project &&
    typeof result.project === "object" &&
    "id" in result.project &&
    typeof result.project.id === "string"
  ) {
    return { projectId: result.project.id };
  }
  if ("projectId" in result && typeof result.projectId === "string") {
    return {
      projectId: result.projectId,
      ...("id" in result && typeof result.id === "string"
        ? { taskId: result.id }
        : {}),
    };
  }
  if ("id" in result && typeof result.id === "string") {
    return { projectId: result.id };
  }
  return {};
}
