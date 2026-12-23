import type { Project, Task } from "../domain/types.js";
import type { TaskActivityProjection } from "../domain/task-activity.js";

export interface DispatchRequest {
  project: Project;
  task: Task;
  activity: TaskActivityProjection;
}

export type TurnDispatchResult =
  | { status: "started"; turnId: string }
  | { status: "conversation_active"; writerConflict?: boolean };

export interface TaskConversationAttachment {
  threadId: string;
  disposition: "created" | "resumed" | "conversation_active";
}

export interface TaskDispatcher {
  replyToDecision(
    request: DispatchRequest,
    threadId: string,
    message: string,
  ): Promise<TurnDispatchResult>;
  isThreadActive(threadId: string): Promise<boolean>;
  attachConversation(
    request: DispatchRequest,
  ): Promise<TaskConversationAttachment>;
  resumeThread(request: DispatchRequest, threadId: string): Promise<void>;
  startTurn(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult>;
  requestReport(
    request: DispatchRequest,
    threadId: string,
  ): Promise<TurnDispatchResult>;
  resumeScheduledTurn(
    request: DispatchRequest,
    threadId: string,
    resumePrompt: string,
  ): Promise<TurnDispatchResult>;
  interrupt(request: DispatchRequest): Promise<void>;
}

/** App Server 在 thread/resume 阶段就可能拒绝当前线程的第二个写入者。 */
export function isThreadWriterConflict(error: unknown, threadId: string): boolean {
  return error instanceof Error && error.message.includes(`thread ${threadId} already has an active writer`);
}

/** 这些阶段的巡检主会话可以直接向用户提问。执行结果和独立审查仍须明确汇报。 */
export function usesInspectionConversation(task: Task): boolean {
  return task.source?.kind === "inspection" &&
    (task.currentExecution?.action === "investigate" || task.currentExecution?.action === "integrate");
}
