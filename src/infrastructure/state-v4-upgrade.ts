import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodriveEvent, Project, ProjectExecution, ProjectReport, Task } from "../domain/types.js";
import { assertCurrentEvent, assertCurrentProject, assertTaskSnapshot } from "./state-validation.js";
import { upgradeProjects, writeJson } from "./state-project-upgrade.js";

type LegacyProject = Omit<Project, "currentExecution"> & {
  currentExecution?: Omit<ProjectExecution, "reportOpportunityId" | "result"> & {
    result?: Omit<ProjectReport, "reportOpportunityId">;
  };
};
type LegacyEvent = Omit<CodriveEvent, "state"> & { state?: { project?: LegacyProject; task?: Task } };

/** 旧临时规划没有磁盘会话；保留事实与问题，让新版在原项目中重新规划。 */
export async function upgradeStateV4ToV5(stateDirectory: string, migratedAt: string, createdAt: string): Promise<void> {
  await upgradeProjects(stateDirectory, { schemaVersion: 5, createdAt, migratedAt }, migrateProject);
}

async function migrateProject(directory: string, migratedAt: string): Promise<void> {
  const projectPath = join(directory, "project.json");
  const original = JSON.parse(await readFile(projectPath, "utf8")) as LegacyProject;
  const project = migrateProjectSnapshot(original, migratedAt);
  assertCurrentProject(project);
  await mkdir(join(directory, "milestones"), { recursive: true });
  for (const entry of await readdir(join(directory, "tasks"))) {
    if (!entry.endsWith(".json")) continue;
    const task = JSON.parse(await readFile(join(directory, "tasks", entry), "utf8")) as Task;
    assertTaskSnapshot(task);
    if (task.projectId !== project.id) throw new Error(`Task ${task.id} belongs to a different project`);
  }
  const eventsPath = join(directory, "events.ndjson");
  const events = await readEvents(eventsPath);
  const migratedEvents = events.map((originalEvent): CodriveEvent => {
    let event: CodriveEvent;
    const state = originalEvent.state;
    if (state?.project) {
      const { project: previousProject, ...remainingState } = state;
      const currentProjectState = ["active", "idle", "cancelled"].includes(previousProject.status);
      event = {
        ...originalEvent,
        data: {
          ...originalEvent.data,
          ...(currentProjectState
            ? (previousProject.currentExecution ? { previousExecution: previousProject.currentExecution } : {})
            : { previousPlanningSnapshot: previousProject }),
        },
        state: currentProjectState
          ? { ...remainingState, project: migrateProjectSnapshot(previousProject, previousProject.updatedAt) }
          : remainingState,
      };
    } else {
      event = originalEvent as CodriveEvent;
    }
    assertCurrentEvent(event);
    return event;
  });
  const transition: CodriveEvent = {
    schemaVersion: 1, eventId: randomUUID(), type: "project.planning_migrated", source: "system",
    projectId: project.id, occurredAt: migratedAt,
    data: {
      previousExecution: original.currentExecution ?? null,
      reason: "Persistent project planning replaces ephemeral selection",
    },
    state: { project },
  };
  assertCurrentEvent(transition);
  migratedEvents.push(transition);
  await writeJson(projectPath, project);
  await writeFile(eventsPath, migratedEvents.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
}

function migrateProjectSnapshot(original: LegacyProject, changedAt: string): Project {
  const { currentExecution, ...project } = original;
  const result = currentExecution?.result;
  const unfinished = currentExecution && currentExecution.status !== "completed";
  const planning = { ...project.planning };
  if (unfinished) {
    planning.revision += 1;
    delete planning.evaluatedRevision;
    planning.changedAt = changedAt;
    planning.changeReason = "manual_replan";
  }
  return {
    ...project,
    requestedAction: null,
    planning,
    ...(result?.outcome === "needs_input" ? {
      planningQuestion: [result.summary, result.question].filter(Boolean).join("\n\n"),
    } : {}),
    updatedAt: changedAt,
  };
}

async function readEvents(path: string): Promise<LegacyEvent[]> {
  try {
    return (await readFile(path, "utf8")).split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
