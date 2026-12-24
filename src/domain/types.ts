import type { WorkCommunication } from "./work-source.js";
import type { DecisionReplyInput } from "./decision-reply.js";
import type {
  Milestone,
  CreateMilestoneInput,
  UpdateMilestoneDefinitionInput,
  MilestoneReport,
  TaskDiscoveryInput,
} from "./milestone.js";
export type ProjectStatus = "active" | "idle" | "cancelled";

export type SchedulingStatus = "running" | "paused";
export type ProjectAction = "select_tasks";
export type ProjectControlAction =
  | "pause"
  | "resume"
  | "retry"
  | "replan"
  | "archive"
  | "unarchive";

export type ReasoningEffort = string;

export interface ModelRoutingSettings {
  primary: string;
  fallback: string;
  primaryReasoningEffort?: ReasoningEffort;
  fallbackReasoningEffort?: ReasoningEffort;
}

export type ModelRoute = "primary" | "fallback";

export interface ModelTurnError {
  kind: "model_capacity" | "transport_error";
  message: string;
  failedAt: string;
}

export type ModelCircuitBreaker =
  | { state: "closed" }
  | { state: "open"; primaryProbeAt: string }
  | {
      state: "half_open";
      fallbackRetryCount: number;
      probeStartedAt: string;
    };

export interface ExecutionModelRouting {
  model: string;
  reasoningEffort?: ReasoningEffort;
  route: ModelRoute;
  retryCount: number;
  circuitBreaker?: ModelCircuitBreaker;
  nextRetryAt?: string;
  lastError?: ModelTurnError;
}

export type PlanningChangeReason =
  | "project_registered"
  | "work_added"
  | "system_work_added"
  | "task_definition_updated"
  | "task_completed"
  | "task_cancelled"
  | "product_document_updated"
  | "concurrency_changed"
  | "manual_replan";

export interface ProjectPlanningState {
  revision: number;
  evaluatedRevision?: number;
  changedAt: string;
  changeReason: PlanningChangeReason;
  concurrencyLimit?: number;
}

export interface ProductFactsState {
  revision: number;
  digest: string;
  changedAt: string;
}

export interface ProductDocumentChange {
  decisionSummary: string;
  expectedRevision: number;
  expectedDigest: string;
  documentDigest: string;
}

export type LifecycleEventSource =
  | "http"
  | "skill"
  | "scheduler"
  | "recovery"
  | "app_server"
  | "system";

export type LifecycleEventComponent =
  | "http"
  | "workflow"
  | "recovery"
  | "app_server"
  | "store";

export type CancellationDecisionBasis = "user_confirmed" | "agent_decision";
export type CancellationActor = "codex" | "user";

export interface CancellationInput {
  cancelledBy: CancellationActor;
  decisionBasis: CancellationDecisionBasis;
  reason: string;
}

export interface Cancellation extends CancellationInput {
  cancelledAt: string;
}

export interface LifecycleState {
  status: string;
  scheduling?: SchedulingStatus;
  archivedAt?: string;
  requestedAction?: ProjectAction | TaskAction | null;
  attemptId?: string;
  action?: ProjectAction | TaskAction;
  executionStatus?: ExecutionStatus;
  threadId?: string;
  turnId?: string;
}

export interface Project {
  id: string;
  name: string;
  repositoryPath: string;
  defaultBranch: string;
  status: ProjectStatus;
  scheduling: SchedulingStatus;
  requestedAction: ProjectAction | null;
  planning: ProjectPlanningState;
  productFacts: ProductFactsState;
  modelConfig?: ModelRoutingSettings;
  planningThreadId?: string;
  planningQuestion?: string;
  currentExecution?: ProjectExecution;
  modelRouting?: ExecutionModelRouting;
  cancellation?: Cancellation;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type ProjectReportOutcome =
  | "selected"
  | "wait_for_active_tasks"
  | "needs_input"
  | "blocked";

export interface ProjectReport {
  projectId: string;
  attemptId: string;
  reportOpportunityId: string;
  outcome: ProjectReportOutcome;
  summary: string;
  taskIds?: string[];
  question?: string;
}

export interface PlanningExecution<TAction extends string, TResult> {
  attemptId: string;
  action: TAction;
  reportOpportunityId: string;
  status: ExecutionStatus;
  threadId?: string;
  turnId?: string;
  turnStartedAt?: string;
  startedAt: string;
  modelRouting: ExecutionModelRouting;
  finishedAt?: string;
  turnCompletedAt?: string;
  result?: TResult;
  reportReminderCount?: number;
  planningRevision?: number;
  definitionVersion?: number;
  selectionCapacity?: number;
  leaseExpiresAt?: string;
}

export type ProjectExecution = PlanningExecution<ProjectAction, ProjectReport>;

export type TaskStatus =
  | "backlog"
  | "investigating"
  | "working"
  | "reviewing"
  | "integrating"
  | "waiting_for_input"
  | "blocked"
  | "done"
  | "cancelled";

export type TaskAction = "investigate" | "work" | "review" | "integrate";

export type ExecutionStatus =
  | "pending"
  | "running"
  | "retry_scheduled"
  | "awaiting_report"
  | "waiting_for_input"
  | "waiting_for_resume"
  | "queued_reply"
  | "completed"
  | "failed"
  | "interrupted";

export interface ScheduledTaskResume {
  reason: string;
  resumeAt: string;
  resumePrompt: string;
  wakeAttemptedAt?: string;
}

export interface TaskExecution {
  attemptId: string;
  reportOpportunityId: string;
  action: TaskAction;
  threadId?: string;
  turnId?: string;
  turnStartedAt?: string;
  status: ExecutionStatus;
  startedAt: string;
  modelRouting: ExecutionModelRouting;
  finishedAt?: string;
  turnCompletedAt?: string;
  submittedActivityId?: string;
  workActivityId?: string;
  scheduledResume?: ScheduledTaskResume;
  queuedReply?: { message: string; queuedAt: string };
  reportReminderCount?: number;
  leaseExpiresAt?: string;
}

export interface TaskExecutionIdentity {
  projectId: string;
  taskId: string;
  action: TaskAction;
  attemptId: string;
  executionStatus: ExecutionStatus;
  threadId: string;
  turnId: string;
}

export type TaskReportOutcome =
  | "no_action"
  | "repair_authorized"
  | "completed"
  | "approved"
  | "changes_requested"
  | "work_required"
  | "needs_review"
  | "needs_input"
  | "blocked";

export interface TaskReport {
  taskId: string;
  attemptId: string;
  reportOpportunityId: string;
  outcome: TaskReportOutcome;
  summary: string;
  workspacePath?: string;
  baseCommit?: string;
  candidateCommit?: string;
  reviewedMainCommit?: string;
  mergedCommit?: string;
  tests?: string;
  findings?: string[];
  question?: string;
  resumeAt?: string;
  resumePrompt?: string;
}

export type TaskActivityType =
  | "no_action"
  | "repair_authorized"
  | "work_completed"
  | "review_approved"
  | "review_changes_requested"
  | "integration_work_required"
  | "integration_completed"
  | "decision_requested"
  | "blocked"
  | "scheduled_resume_started"
  | "scheduled_resume_rescheduled"
  | "execution_recovered"
  | "execution_failed"
  | "cancelled";

export interface TaskActivityEvidence {
  repositoryPath?: string;
  workspacePath?: string;
  baseCommit?: string;
  candidateCommit?: string;
  reviewedMainCommit?: string;
  mergedCommit?: string;
  tests?: string;
  findings?: string[];
  question?: string;
  resumeAt?: string;
  resumePrompt?: string;
  reason?: string;
  decisionBasis?: CancellationDecisionBasis;
}

export interface TaskActivity {
  id: string;
  projectId: string;
  taskId: string;
  type: TaskActivityType;
  summary: string;
  occurredAt: string;
  attemptId?: string;
  reportOpportunityId?: string;
  workActivityId?: string;
  action?: TaskAction;
  outcome?: TaskReportOutcome;
  threadId?: string;
  evidence?: TaskActivityEvidence;
}

export interface Task extends WorkCommunication {
  id: string;
  projectId: string;
  milestoneId?: string;
  title: string;
  taskDocumentPath?: string;
  description?: string;
  acceptanceCriteria?: string[];
  origin?: TaskOrigin;
  order: number;
  status: TaskStatus;
  requestedAction: TaskAction | null;
  workActivityId?: string;
  currentExecution?: TaskExecution;
  modelRouting?: ExecutionModelRouting;
  cancellation?: Cancellation;
  createdAt: string;
  updatedAt: string;
}

/** 历史自动维护任务的来源与仓库绑定；新任务由普通工作流登记。 */
export interface TaskOrigin {
  kind: "semantic_atlas_maintenance";
  repositoryPath?: string;
}

export interface LifecycleEvent {
  schemaVersion: 1;
  eventId: string;
  type: string;
  component?: LifecycleEventComponent;
  source?: LifecycleEventSource;
  projectId?: string;
  milestoneId?: string;
  taskId?: string;
  attemptId?: string;
  threadId?: string;
  turnId?: string;
  commandId?: string;
  correlationId?: string;
  causationId?: string;
  occurredAt: string;
  before?: LifecycleState;
  after?: LifecycleState;
  decision?: string;
  result?: string;
  reason?: string;
  durationMs?: number;
  data?: Record<string, unknown>;
}

export interface CodriveEvent extends LifecycleEvent {
  projectId: string;
  state?: {
    project?: Project;
    task?: Task;
    milestone?: Milestone;
  };
}

export interface ProjectSnapshot {
  project: Project;
  tasks: Task[];
  milestones: Milestone[];
}

export interface CreateTaskInput extends WorkCommunication {
  milestoneId?: string;
  title: string;
  taskDocumentPath?: string;
  description?: string;
  acceptanceCriteria?: string[];
  order?: number;
  origin?: TaskOrigin;
}

export interface TaskDefinitionChanges {
  milestoneId?: string | null;
  title?: string;
  taskDocumentPath?: string;
  description?: string;
  acceptanceCriteria?: string[];
}

export interface UpdateTaskDefinitionInput {
  taskId: string;
  expectedUpdatedAt: string;
  decisionSummary: string;
  changes: TaskDefinitionChanges;
  productDocumentChange?: Omit<ProductDocumentChange, "decisionSummary">;
}

export interface CreateProjectInput {
  name: string;
  repositoryPath: string;
  defaultBranch: string;
  productDocument: string;
  tasks: CreateTaskInput[];
  milestones?: Omit<CreateMilestoneInput, "projectId">[];
}

export interface InspectionReport {
  date: string;
  markdown: string;
  taskIds: string[];
}

export interface RecordInspectionInput extends Omit<InspectionReport, "taskIds"> {
  projectId: string;
  tasks: { title: string; taskDocumentPath: string; business?: string | undefined }[];
}

export type CodriveCommand =
  | { type: "project.record_inspection"; payload: RecordInspectionInput }
  | { type: "decision.reply"; payload: DecisionReplyInput }
  | { type: "milestone.create"; payload: CreateMilestoneInput }
  | {
      type: "milestone.update_definition";
      payload: UpdateMilestoneDefinitionInput;
    }
  | { type: "milestone.report"; payload: MilestoneReport }
  | { type: "task.report_discovery"; payload: TaskDiscoveryInput }
  | { type: "project.register"; payload: CreateProjectInput }
  | {
      type: "project.add_work";
      payload: {
        projectId: string;
        tasks: CreateTaskInput[];
        decisionSummary: string;
        productDocumentChange?: Omit<ProductDocumentChange, "decisionSummary">;
      };
    }
  | {
      type: "project.control";
      payload:
        | {
            projectId: string;
            action: ProjectControlAction;
          }
        | {
            projectId: string;
            action: "cancel";
            decisionBasis: CancellationDecisionBasis;
            reason: string;
          };
    }
  | {
      type: "project.update_product_document";
      payload: { projectId: string } & ProductDocumentChange;
    }
  | {
      type: "task.update_definition";
      payload: UpdateTaskDefinitionInput;
    }
  | {
      type: "task.control";
      payload:
        | { taskId: string; action: "retry" }
        | { taskId: string; action: "continue" }
        | {
            taskId: string;
            action: "resume_integration";
            attemptId: string;
            reportOpportunityId: string;
            threadId: string;
          }
        | { taskId: string; action: "reschedule"; resumeAt: string }
        | {
            taskId: string;
            action: "cancel";
            decisionBasis: CancellationDecisionBasis;
            reason: string;
          };
    }
  | { type: "task.report"; payload: TaskReport }
  | { type: "project.report"; payload: ProjectReport };
