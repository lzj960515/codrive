import type { Task } from "../../domain/types.js";

export function createTaskDisplay(waits: ReadonlyMap<string, Task>, task: Task) {
  const holder = task.status === "integrating" && task.requestedAction === "integrate" &&
    !task.currentExecution ? waits.get(task.id) : undefined;
  const integrationWait = holder ? {
    taskId: holder.id,
    taskTitle: holder.title,
    message: `「${holder.title}」完成合入后，本任务将自动开始合入。`,
  } : null;
  return {
    displayStatus: integrationWait ? "waiting_for_integration" : task.status,
    integrationWait,
  };
}
