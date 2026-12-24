import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { CodriveEvent, Project, Task } from "../domain/types.js";
import { upgradeProjects, writeJson } from "./state-project-upgrade.js";
import { assertCurrentEvent, assertCurrentProject, assertCurrentTask, assertTaskSnapshot } from "./state-validation.js";

export async function upgradeStateV5ToV6(stateDirectory: string, migratedAt: string, createdAt: string): Promise<void> {
  await upgradeProjects(stateDirectory, { schemaVersion: 6, createdAt, migratedAt }, migrateProject);
}

async function migrateProject(directory: string): Promise<void> {
  const project = assertCurrentProject(JSON.parse(await readFile(join(directory, "project.json"), "utf8")) as Project);
  const log = await readFile(join(directory, "events.ndjson"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  for (const line of log.split("\n")) {
    if (line.trim()) assertCurrentEvent(JSON.parse(line) as CodriveEvent);
  }
  const tasks = join(directory, "tasks");
  for (const file of await readdir(tasks)) {
    if (!file.endsWith(".json")) continue;
    const path = join(tasks, file);
    const task = assertTaskSnapshot(JSON.parse(await readFile(path, "utf8")) as Task);
    if (task.projectId !== project.id) throw new Error(`Task ${task.id} belongs to a different project`);
    const migrated = upgradeTaskSnapshot(task);
    if (migrated !== task) await writeJson(path, migrated);
  }
}

/** 仅转换可执行快照。事件重建时沿用相同规则，历史活动不改写。 */
export function upgradeTaskSnapshot(task: Task): Task {
  if (task.status === "done" || task.status === "cancelled") return task;
  const execution = task.currentExecution;
  const moveExecution = execution?.action === "investigate" || execution?.action === "integrate";
  const moveAction = task.requestedAction === "investigate" || task.requestedAction === "integrate";
  const moveStatus = task.status === "investigating" || task.status === "integrating";
  if (!moveStatus && !moveAction && !moveExecution) return task;
  const migrated = { ...task };
  if (moveStatus) migrated.status = "working";
  if (moveAction) migrated.requestedAction = "work";
  if (execution && moveExecution) {
    const { workActivityId: _binding, ...current } = execution;
    migrated.currentExecution = { ...current, action: "work" };
  }
  return assertCurrentTask(migrated);
}
