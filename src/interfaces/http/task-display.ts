import type { Task } from "../../domain/types.js";

/** 展示真实执行状态。等待回合启动或等待重试时，阶段名称不表示 AI 正在运行。 */
export function taskDisplayStatus({ status, currentExecution: execution }: Task) {
  if (status === "done" || status === "cancelled" || status === "waiting_for_input") return status;
  if (!execution) return status === "blocked" ? "blocked" : "backlog";
  switch (execution.status) {
    case "running":
      return execution.action === "review" ? "reviewing" : "working";
    case "pending":
      return execution.threadId ? "waiting_for_conversation" : "pending";
    case "completed":
      return "backlog";
    default:
      return execution.status;
  }
}
