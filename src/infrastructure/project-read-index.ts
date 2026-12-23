import { isActiveProjectTask } from "../domain/project.js";
import type { MilestoneActivity } from "../domain/milestone.js";
import type {
  CodriveEvent,
  InspectionReport,
  Project,
  ProjectSnapshot,
  Task,
  TaskActivity,
} from "../domain/types.js";
import { isMilestoneActivity, isTaskActivity } from "./state-validation.js";

export interface ProjectListing {
  project: Project;
  taskCount: number;
  hasActiveTasks: boolean;
  milestoneCount: number;
}

/** 服务启动时从已有快照建立，写入成功后才更新。任务正文和执行详情始终按 ID 从文件读取。 */
export class ProjectReadIndex {
  private readonly projects = new Map<
    string,
    {
      project: Project;
      tasks: Set<string>;
      activeTasks: Set<string>;
      integrations: Map<string, Task>;
      milestones: Set<string>;
    }
  >();

  add({ project, tasks, milestones }: ProjectSnapshot): void {
    this.projects.set(project.id, {
      project: structuredClone(project),
      tasks: new Set(tasks.map((task) => task.id)),
      activeTasks: new Set(tasks.filter(isActiveProjectTask).map((task) => task.id)),
      integrations: new Map(tasks.filter(t => t.requestedAction === "integrate").map(t => [t.id, structuredClone(t)])),
      milestones: new Set(milestones.map((milestone) => milestone.id)),
    });
  }

  saveProject(project: Project): void {
    const entry = this.projects.get(project.id);
    if (entry) entry.project = structuredClone(project);
  }

  saveTask(task: Task): void {
    const entry = this.projects.get(task.projectId);
    if (!entry) return;
    entry.tasks.add(task.id);
    if (task.requestedAction === "integrate") entry.integrations.set(task.id, structuredClone(task));
    else entry.integrations.delete(task.id);
    if (isActiveProjectTask(task)) entry.activeTasks.add(task.id);
    else entry.activeTasks.delete(task.id);
  }

  integrations() {
    return Array.from(this.projects.values()).flatMap(({ project, integrations }) =>
      Array.from(integrations.values(), task => ({
        task: structuredClone(task), projectPath: project.repositoryPath,
      })),
    );
  }

  saveMilestone(projectId: string, milestoneId: string): void {
    this.projects.get(projectId)?.milestones.add(milestoneId);
  }

  repositoryPath(projectId: string) {
    return this.projects.get(projectId)?.project.repositoryPath;
  }

  has(projectId: string): boolean {
    return this.projects.has(projectId);
  }

  owner(kind: "tasks" | "milestones", id: string): Project | null {
    for (const entry of this.projects.values()) {
      if (entry[kind].has(id)) return structuredClone(entry.project);
    }
    return null;
  }

  list(): ProjectListing[] {
    return Array.from(this.projects.values(), ({ project, tasks, activeTasks, milestones }) => ({
      project: structuredClone(project),
      taskCount: tasks.size,
      hasActiveTasks: activeTasks.size > 0,
      milestoneCount: milestones.size,
    }));
  }
}

/** 只保留用户会读取的记录，跳过审计事件和恢复快照。读取与写入方各自持有独立的对象。 */
export class ProjectHistory {
  readonly milestones: MilestoneActivity[] = [];
  private readonly tasks = new Map<string | undefined, TaskActivity[]>();
  readonly reports = new Map<string, InspectionReport>();

  workRepository(task: Task) {
    const id = task.currentExecution?.workActivityId ?? task.workActivityId;
    return this.tasks.get(task.id)?.find(a => a.id === id && a.type === "work_completed")
      ?.evidence?.repositoryPath;
  }

  taskActivities(taskId?: string): TaskActivity[] {
    const records = taskId ? this.tasks.get(taskId) ?? [] : Array.from(this.tasks.values()).flat();
    return structuredClone(records);
  }

  append(event: CodriveEvent): void {
    const activity = event.data?.activity;
    if (event.type === "task.activity_recorded" && isTaskActivity(activity)) {
      const records = this.tasks.get(event.taskId) ?? [];
      records.push(structuredClone(activity));
      this.tasks.set(event.taskId, records);
    }
    const milestone = event.data?.milestoneActivity;
    if (isMilestoneActivity(milestone)) this.milestones.push(structuredClone(milestone));
    if (event.type === "project.inspection_recorded") {
      const { date, markdown, taskIds } = event.data ?? {};
      if (
        typeof date !== "string" ||
        typeof markdown !== "string" ||
        !Array.isArray(taskIds) ||
        !taskIds.every((id) => typeof id === "string")
      ) {
        throw new Error("Invalid inspection report for " + event.projectId);
      }
      this.reports.set(date, { date, markdown, taskIds: [...taskIds] });
    }
  }
}
