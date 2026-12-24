import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { InspectionScheduler } from "../../src/application/inspection-scheduler.js";
import { ConfigStore } from "../../src/infrastructure/config-store.js";
import { ProjectStore } from "../../src/infrastructure/project-store.js";

it("巡检不受有无待办影响，暂停后不触发，恢复后按新时间逐日检查，重启不重复", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codrive-inspections-"));
  const config = new ConfigStore(dir);
  const store = new ProjectStore(dir);
  const skill = join(dir, ".agents/skills/pietra-daily-inspection");
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "# 巡检");
  const { models } = await config.loadOrCreate();
  const { project } = await store.createProject({
    name: "示例", repositoryPath: dir, defaultBranch: "main", productDocument: "# 示例", tasks: [],
  });
  await store.saveProject({ ...project, status: "idle" });
  const schedule = { enabled: true, weekdays: [1, 4], time: "10:30", lastStartedOn: null };
  const configure = (enabled: boolean) => config.update(c => ({
    ...c, inspectionSchedules: { [project.id]: { ...schedule, enabled } },
  }));
  const codex = { startThread: vi.fn(async () => "inspection-thread"), startTurn: vi.fn(async (_thread: string, _cwd: string, _prompt: string) => "turn") };
  const run = () => new InspectionScheduler(config, store, codex, error => { throw error; });
  const scheduler = run();
  const now = new Date("2026-12-28T02:30:00Z");
  try {
    await configure(false);
    await scheduler.runDue(now);
    await configure(true);
    await scheduler.runDue(new Date("2026-12-28T01:00:00Z"));
    await store.saveProject({ ...project, scheduling: "paused" });
    await scheduler.runDue(now);
    expect(codex.startThread).not.toHaveBeenCalled();
    await store.saveProject({ ...project, status: "idle" });
    await scheduler.runDue(now);
    await run().runDue(now);
    expect(codex.startThread).toHaveBeenCalledTimes(1);
    expect(codex.startTurn).toHaveBeenCalledExactlyOnceWith(
      "inspection-thread", dir, expect.stringContaining("$pietra-daily-inspection"), models.primary, models.primaryReasoningEffort,
    );
    const [, , prompt] = codex.startTurn.mock.calls[0]!;
    for (const text of [project.id, "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28"]) {
      expect(prompt).toContain(text);
    }
    expect((await config.read()).inspectionSchedules?.[project.id]?.lastStartedOn).toBe("2026-12-28");
    await configure(true);
    await store.appendEvent({ schemaVersion: 1, type: "project.inspection_recorded", projectId: project.id,
      occurredAt: now.toISOString(), eventId: "report", data: { date: "2026-12-28", markdown: "已登记", taskIds: [] } });
    await scheduler.runDue(now);
    expect(codex.startTurn).toHaveBeenCalledTimes(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
