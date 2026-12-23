import { resolve } from "node:path";
import { projectMilestoneActivities } from "../domain/milestone-activity.js";
import type { ProjectStore } from "../infrastructure/project-store.js";

import type { ExecutionStatus, Task } from "../domain/types.js";

const integrationLeaseStatuses = new Set<ExecutionStatus>([
  "pending",
  "running",
  "retry_scheduled",
  "awaiting_report",
  "waiting_for_input",
]);

export function taskHoldsIntegrationLease(
  task: Task,
  restrictedTaskIds: ReadonlySet<string> = new Set(),
): boolean {
  const execution = task.currentExecution;
  if (
    execution?.status === "waiting_for_input" &&
    (task.source?.kind === "inspection" || restrictedTaskIds.has(task.id))
  )
    return false;
  return Boolean(
    execution?.action === "integrate" &&
      integrationLeaseStatuses.has(execution.status),
  );
}

/** 以候选成果所属的 Git 主仓为单位。工作空间只决定并发上限。 */
export async function integrationWaits(store: ProjectStore): Promise<Map<string, Task>> {
  const entries = await store.listIntegrations();
  const restricted = new Set<string>();
  const projects = new Set(entries
    .filter(({ task }) => task.currentExecution?.status === "waiting_for_input" && task.source?.kind !== "inspection")
    .map(({ task }) => task.projectId));
  for (const id of projects) {
    const activities = await store.listMilestoneActivities(id);
    for (const taskId of projectMilestoneActivities(activities).restrictedTaskIds) restricted.add(taskId);
  }

  const byRepository = new Map<string, Task[]>();
  for (const { task, repositoryPath } of entries) {
    const key = resolve(repositoryPath);
    const tasks = byRepository.get(key) ?? [];
    tasks.push(task);
    byRepository.set(key, tasks);
  }
  const waits = new Map<string, Task>();
  for (const tasks of byRepository.values()) {
    const holders = tasks.filter(task => taskHoldsIntegrationLease(task, restricted));
    if (!holders.length) continue;
    // 升级前不同项目可能已分别占用同一真实仓库。已启动的合入优先，都在排队或等待答复时只恢复最早的一项。
    const active = holders.filter(t =>
      t.currentExecution!.status !== "pending" && t.currentExecution!.status !== "waiting_for_input"
    );
    const owners = active.length ? active : [holders.sort((a, b) =>
      a.currentExecution!.startedAt.localeCompare(b.currentExecution!.startedAt) || a.id.localeCompare(b.id)
    )[0]!];
    for (const task of tasks) {
      const other = owners.find(owner => owner.id !== task.id);
      if (other) waits.set(task.id, other);
    }
  }
  return waits;
}
