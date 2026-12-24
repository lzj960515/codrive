import type { Task } from "../../domain/types.js";

export function createTaskDisplay(waits: ReadonlyMap<string, Task>, task: Task) {
  const execution = task.currentExecution;
  if (execution?.threadId && !execution.turnId) {
    if (execution.status === "pending") {
      return { displayStatus: "waiting_for_conversation", integrationWait: null };
    }
    if (execution.status === "awaiting_report") {
      return { displayStatus: "awaiting_report", integrationWait: null };
    }
  }
  const queued = task.currentExecution?.status === "queued_reply";
  const holder = task.status === "integrating" && task.requestedAction === "integrate" &&
    (!task.currentExecution || queued) ? waits.get(task.id) : undefined;
  const integrationWait = holder ? {
    taskId: holder.id,
    taskTitle: holder.title,
    message: queued
      ? `「${holder.title}」正在使用这个仓库。轮到你时，回复会自动发到原会话。`
      : `「${holder.title}」完成合入后，本任务将自动开始合入。`,
  } : null;
  return {
    displayStatus: queued ? "queued_reply" : integrationWait ? "waiting_for_integration" : task.status,
    integrationWait,
  };
}
