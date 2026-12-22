import { resolve } from "node:path";
import type { ProjectStore } from "../../infrastructure/project-store.js";
import { findCompetingIntegrationLease } from "../../application/integration-lease.js";
import type { Project, ProjectSnapshot, Task } from "../../domain/types.js";

function waitingForIntegration(task: Task): boolean {
  return task.status === "integrating" && task.requestedAction === "integrate" && !task.currentExecution;
}

/** 只有正在排队的合入需要核对同一仓库的其他执行。 */
export async function integrationScope(store: ProjectStore, project: Project, tasks: Task[]) {
  if (!tasks.some(waitingForIntegration)) return [];
  const repository = resolve(project.repositoryPath);
  const entries = await store.listProjectSummaries();
  const snapshots = await Promise.all(entries
    .filter(entry => resolve(entry.project.repositoryPath) === repository)
    .map(entry => store.getProject(entry.project.id)));
  return snapshots.filter(snapshot => snapshot !== null);
}

export function createTaskDisplay(
  snapshots: ProjectSnapshot[],
  project: Project,
  task: Task,
) {
  const integrationWait = findIntegrationWait(snapshots, project, task);
  return {
    displayStatus: integrationWait ? "waiting_for_integration" : task.status,
    integrationWait,
  };
}

function findIntegrationWait(
  snapshots: ProjectSnapshot[],
  project: Project,
  task: Task,
) {
  if (!waitingForIntegration(task)) return null;
  const holder = findCompetingIntegrationLease(snapshots, project, task.id);
  if (!holder) return null;
  return {
    taskId: holder.task.id,
    taskTitle: holder.task.title,
    message: `「${holder.task.title}」完成合入后，本任务将自动开始合入。`,
  };
}
