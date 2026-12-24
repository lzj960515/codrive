import { inspectionDue } from "../domain/inspection-schedule.js";
import type { Project } from "../domain/types.js";
import type { ConfigStore } from "../infrastructure/config-store.js";
import { inspectionSkill } from "../infrastructure/inspection-skill.js";
import type { ProjectStore } from "../infrastructure/project-store.js";
import type { CodexGateway } from "./codex-gateway.js";

/** 每次只启动巡检主会话。报告和发现沿用 project.record_inspection。 */
export class InspectionScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly config: ConfigStore,
    private readonly projects: ProjectStore,
    private readonly codex: Pick<CodexGateway, "startThread" | "startTurn">,
    private readonly onError: (error: unknown) => void,
  ) {}

  start(): void {
    if (this.timer) return;
    const tick = () => {
      this.timer = setTimeout(tick, 60_000 - Date.now() % 60_000);
      this.timer.unref();
      void this.runDue(new Date()).catch(this.onError);
    };
    tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  runDue(now: Date): Promise<void> {
    this.running ??= this.check(now).finally(() => { this.running = null; });
    return this.running;
  }

  private async check(now: Date) {
    const { inspectionSchedules } = await this.config.read();
    if (!inspectionSchedules) return;
    const due = Object.entries(inspectionSchedules).filter(([, schedule]) => inspectionDue(schedule, now));
    if (!due.length) return;
    const projects = await this.projects.listProjectSummaries();
    for (const [id] of due) {
      const project = projects.find(entry => entry.project.id === id)?.project;
      if (!project || project.archivedAt || project.status === "cancelled" || project.scheduling !== "running") continue;
      try {
        await this.launch(project, now);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  private async launch(project: Project, now: Date) {
    const { id, repositoryPath } = project;
    const skill = await inspectionSkill(repositoryPath);
    if (!skill) throw new Error(`项目 ${project.name} 未找到唯一的日常巡检技能。`);
    const config = await this.config.read();
    const schedule = config.inspectionSchedules?.[id];
    const plan = schedule && inspectionDue(schedule, now);
    if (!plan || (await this.projects.readInspection(id, plan.date)).report) return;
    const models = project.modelConfig ?? config.models;
    const thread = await this.codex.startThread(repositoryPath, `[巡检] ${project.name} · ${plan.date}`);
    const prompt = `使用 $${skill} 执行本次巡检。Codrive 项目 ID 为 ${id}，上海计划日期为 ${plan.date}。` +
      `按上海时间逐日检查 ${plan.checkDates.join("、")}。用计划日期登记一份日报和本轮任务，交接后结束。`;
    await this.codex.startTurn(thread, repositoryPath, prompt, models.primary, models.primaryReasoningEffort);
    await this.config.update(current => {
      const previous = current.inspectionSchedules![id]!;
      return {
        ...current,
        inspectionSchedules: { ...current.inspectionSchedules, [id]: { ...previous, lastStartedOn: plan.date } },
      };
    });
  }
}
