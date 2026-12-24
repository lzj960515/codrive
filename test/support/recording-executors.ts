import type { PlanningExecutor, PlanningRequest } from "../../src/application/planning-executor.js";
import type { RepositoryPathResolver } from "../../src/application/repository-path-resolver.js";
import type {
  DispatchRequest,
  TaskConversationAttachment,
  TaskDispatcher,
  TurnDispatchResult,
} from "../../src/application/task-dispatcher.js";
import type { Project, Task } from "../../src/domain/types.js";

export const testModels = {
  primary: "gpt-5.6-sol",
  fallback: "gpt-5.6-terra",
};

export function testModelRouting() {
  return {
    model: testModels.primary,
    route: "primary" as const,
    retryCount: 0,
  };
}

export class TestRepositoryPathResolver implements RepositoryPathResolver {
  async resolveWorkspaceRepository(workspacePath: string): Promise<string> {
    const worktreeMarker = "/.worktrees/";
    const markerIndex = workspacePath.indexOf(worktreeMarker);
    return markerIndex === -1
      ? workspacePath
      : workspacePath.slice(0, markerIndex);
  }
}

export class RecordingTaskDispatcher implements TaskDispatcher {
  readonly wakeups: Task[] = [];

  async queueWakeup(task: Task): Promise<void> {
    this.wakeups.push(task);
  }

  readonly opened: DispatchRequest[] = [];
  readonly resumed: Array<DispatchRequest & { threadId: string }> = [];
  readonly started: Array<DispatchRequest & { threadId: string; model: string }> = [];
  readonly reminders: Array<DispatchRequest & { threadId: string; model: string }> = [];
  readonly scheduledResumes: Array<
    DispatchRequest & { threadId: string; model: string; resumePrompt: string }
  > = [];
  readonly interrupted: DispatchRequest[] = [];
  beforeStartTurn?: (request: DispatchRequest, threadId: string) => Promise<void>;
  beforeResumeThread?: (request: DispatchRequest, threadId: string) => Promise<void>;
  beforeResumeScheduledTurn?: (
    request: DispatchRequest,
    threadId: string,
    resumePrompt: string,
  ) => Promise<void>;
  conversationActive = false;

  async isThreadActive(_threadId: string): Promise<boolean> {
    return this.conversationActive;
  }

  async attachConversation(
    request: DispatchRequest,
  ): Promise<TaskConversationAttachment> {
    this.opened.push(request);
    const conversations = request.activity.conversations;
    const existingThreadId =
      request.task.currentExecution?.action === "review"
        ? conversations.reviewThreadId
        : conversations.workThreadId;
    if (existingThreadId) {
      return { threadId: existingThreadId, disposition: "resumed" };
    }
    return {
      threadId: `task_thread_${this.opened.length}`,
      disposition: "created",
    };
  }

  async resumeThread(request: DispatchRequest, threadId: string): Promise<void> {
    await this.beforeResumeThread?.(request, threadId);
    this.resumed.push({ ...request, threadId });
  }

  async startTurn(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult> {
    if (this.conversationActive) return { status: "conversation_active" };
    await this.beforeStartTurn?.(request, threadId);
    this.started.push({
      ...request,
      threadId,
      model: request.task.currentExecution!.modelRouting.model,
    });
    return { status: "started", turnId: `task_turn_${this.started.length}` };
  }

  async requestReport(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult> {
    if (this.conversationActive) return { status: "conversation_active" };
    this.reminders.push({
      ...request,
      threadId,
      model: request.task.currentExecution!.modelRouting.model,
    });
    return {
      status: "started",
      turnId: `task_reminder_${this.reminders.length}`,
    };
  }

  async resumeScheduledTurn(
    request: DispatchRequest,
    threadId: string,
    resumePrompt: string,
  ): Promise<TurnDispatchResult> {
    if (this.conversationActive) return { status: "conversation_active" };
    await this.beforeResumeScheduledTurn?.(request, threadId, resumePrompt);
    this.scheduledResumes.push({
      ...request,
      threadId,
      resumePrompt,
      model: request.task.currentExecution!.modelRouting.model,
    });
    return {
      status: "started",
      turnId: `task_scheduled_resume_${this.scheduledResumes.length}`,
    };
  }

  async replyToDecision(request: DispatchRequest, threadId: string, _message: string): Promise<TurnDispatchResult> {
    return this.startTurn(request, threadId);
  }

  async interrupt(request: DispatchRequest): Promise<void> {
    this.interrupted.push(request);
  }
}

export class RecordingProjectExecutor implements PlanningExecutor {
  readonly opened: PlanningRequest[] = [];
  readonly started: Array<PlanningRequest & { threadId: string }> = [];
  readonly reminders: Array<PlanningRequest & { threadId: string }> = [];
  readonly interrupted: PlanningRequest[] = [];
  beforeStartTurn?: (project: Project, threadId: string) => Promise<void>;

  async openThread(request: PlanningRequest): Promise<string> {
    this.opened.push(request);
    const existing = request.milestone ? request.milestone.threadId : request.project.planningThreadId;
    if (existing) return existing;
    return `project_thread_${this.opened.length}`;
  }

  async startTurn(request: PlanningRequest, threadId: string): Promise<string> {
    await this.beforeStartTurn?.(request.project, threadId);
    this.started.push({ ...request, threadId });
    return `project_turn_${this.started.length}`;
  }

  async requestReport(request: PlanningRequest, threadId: string): Promise<string> {
    this.reminders.push({ ...request, threadId });
    return `project_reminder_${this.reminders.length}`;
  }

  async replyToDecision(request: PlanningRequest, threadId: string, _message: string): Promise<string> {
    return this.startTurn(request, threadId);
  }

  async interrupt(request: PlanningRequest): Promise<void> {
    this.interrupted.push(request);
  }
}
