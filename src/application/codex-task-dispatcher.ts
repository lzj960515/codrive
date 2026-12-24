import type { ReasoningEffort } from "../domain/types.js";
import type { CodexGateway } from "./codex-gateway.js";
import { isThreadWriterConflict, usesInspectionConversation } from "./task-dispatcher.js";
import type {
  DispatchRequest,
  TaskConversationAttachment,
  TaskDispatcher,
  TurnDispatchResult,
} from "./task-dispatcher.js";

export interface TaskDispatchSkillAvailability {
  readonly codeReviewSkillAvailable: boolean;
}

export class CodexTaskDispatcher implements TaskDispatcher {
  constructor(
    private readonly codex: CodexGateway,
    private readonly skillAvailability: TaskDispatchSkillAvailability,
  ) {}

  isThreadActive(threadId: string): Promise<boolean> {
    return this.codex.isThreadActive(threadId);
  }

  async attachConversation(
    request: DispatchRequest,
  ): Promise<TaskConversationAttachment> {
    const cwd = conversationDirectory(request);
    const existingThreadId = conversationThreadId(request);
    if (existingThreadId) {
      try {
        await this.resumeThread(request, existingThreadId);
      } catch (error) {
        if (!isThreadWriterConflict(error, existingThreadId)) throw error;
        return { threadId: existingThreadId, disposition: "conversation_active" };
      }
      return { threadId: existingThreadId, disposition: "resumed" };
    }

    const threadId = await this.codex.startThread(
      cwd,
      conversationTitle(request),
    );
    return { threadId, disposition: "created" };
  }

  async resumeThread(request: DispatchRequest, threadId: string): Promise<void> {
    await this.codex.resumeThread(threadId, conversationDirectory(request));
    if (isReviewConversation(request)) {
      await this.codex.setThreadName(threadId, conversationTitle(request));
    }
  }

  async startTurn(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult> {
    return this.startWhenConversationIsIdle(
      threadId,
      conversationDirectory(request),
      this.taskPrompt(request),
      request.task.currentExecution!.modelRouting.model,
      request.task.currentExecution!.modelRouting.reasoningEffort,
    );
  }

  requestReport(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult> {
    return this.startWhenConversationIsIdle(
      threadId,
      conversationDirectory(request),
      `请使用 $codrive-task 汇报任务 ${request.task.id} 的当前处理结果。`,
      request.task.currentExecution!.modelRouting.model,
      request.task.currentExecution!.modelRouting.reasoningEffort,
    );
  }

  async resumeScheduledTurn(
    request: DispatchRequest,
    threadId: string,
    resumePrompt: string,
  ): Promise<TurnDispatchResult> {
    const taskPrompt = this.taskPrompt(request, true);
    const prompt =
      `任务 ${request.task.id} 的计划等待已经结束。` +
      `${taskPrompt}\n\n` +
      `等待前保存的执行检查点：\n${resumePrompt}`;
    return this.startWhenConversationIsIdle(
      threadId,
      conversationDirectory(request),
      prompt,
      request.task.currentExecution!.modelRouting.model,
      request.task.currentExecution!.modelRouting.reasoningEffort,
    );
  }

  async replyToDecision(
    request: DispatchRequest,
    threadId: string,
    message: string,
  ): Promise<TurnDispatchResult> {
    return this.startWhenConversationIsIdle(
      threadId,
      conversationDirectory(request),
      `${this.taskPrompt(request)}\n\n用户对当前问题的回复：\n\n${message}`,
      request.task.currentExecution!.modelRouting.model,
      request.task.currentExecution!.modelRouting.reasoningEffort,
    );
  }

  async interrupt(request: DispatchRequest): Promise<void> {
    const execution = request.task.currentExecution;
    if (execution?.threadId && execution.turnId) {
      await this.codex.interruptTurn(execution.threadId, execution.turnId);
    }
  }

  private taskPrompt(
    request: DispatchRequest,
    scheduledResume = false,
  ): string {
    const instruction = scheduledResume
      ? `请使用 $codrive-task 重新读取任务 ${request.task.id} 的当前上下文并继续原阶段`
      : `请使用 $codrive-task 处理任务 ${request.task.id} 的当前阶段`;
    if (usesInspectionConversation(request.task)) {
      return instruction + "。本轮由 Codrive 接收巡检对话。主会话先只读调查，用户明确同意后再修复。代码送独立审查，审查通过后在原会话按授权直接推进。合入和发布分别核实用户同意的范围。需要用户决定时，直接在最终答复中跟用户讲清楚并提问，不要调用 report 提交这份提问，也不用写按钮选项。" +
        "请像用户已经追问「没懂，能举个例子吗」那样解释。送审和完成时按技能汇报，普通进度无需登记。";
    }
    const codeReviewAvailable =
      isReviewConversation(request) &&
      this.skillAvailability.codeReviewSkillAvailable;
    return codeReviewAvailable
      ? `${instruction}，并加载 $code-review 执行独立审查。`
      : `${instruction}。`;
  }

  private async startWhenConversationIsIdle(
    threadId: string,
    cwd: string,
    prompt: string,
    model: string,
    reasoningEffort?: ReasoningEffort,
  ): Promise<TurnDispatchResult> {
    if (await this.codex.isThreadActive(threadId)) {
      return { status: "conversation_active" };
    }
    return {
      status: "started",
      turnId: await this.codex.startTurn(
        threadId,
        cwd,
        prompt,
        model,
        reasoningEffort,
      ),
    };
  }
}

function conversationThreadId(request: DispatchRequest): string | undefined {
  return isReviewConversation(request)
    ? request.activity.conversations.reviewThreadId
    : request.activity.conversations.workThreadId;
}

function conversationTitle(request: DispatchRequest): string {
  return isReviewConversation(request)
    ? `[review] ${request.task.title}`
    : request.task.title;
}

function isReviewConversation(request: DispatchRequest): boolean {
  return request.task.currentExecution?.action === "review";
}

function conversationDirectory({ project }: DispatchRequest): string {
  return project.repositoryPath;
}
