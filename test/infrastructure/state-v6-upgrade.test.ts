import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProjectStore } from "../../src/infrastructure/project-store.js";
import { ensureCurrentState } from "../../src/infrastructure/state-schema.js";

const createdAt = "2026-12-23T00:00:00.000Z";
const execution = {
  attemptId: "attempt", reportOpportunityId: "op", threadId: "thread", turnId: "turn",
  submittedActivityId: "decision", startedAt: createdAt, turnCompletedAt: createdAt,
  modelRouting: { model: "existing", route: "primary", retryCount: 1 },
};
const base = {
  projectId: "p", description: "巡检发现", acceptanceCriteria: [], title: "处理巡检", order: 1,
  source: { kind: "inspection", requestId: "2026-12-23" }, createdAt, updatedAt: createdAt,
};
const investigation = {
  ...base, id: "investigation", status: "waiting_for_input", requestedAction: "investigate",
  currentExecution: { ...execution, action: "investigate", status: "waiting_for_input" },
};
const integration = {
  ...base, id: "integration", status: "integrating", requestedAction: "integrate", workActivityId: "candidate",
  currentExecution: {
    ...execution, action: "integrate", status: "queued_reply", workActivityId: "candidate",
    queuedReply: { message: "只做集成测试", queuedAt: createdAt },
  },
};

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "codrive-v6-"));
  const project = join(dir, "projects", "p");
  const tasks = join(project, "tasks");
  await mkdir(tasks, { recursive: true });
  const marker = JSON.stringify({ schemaVersion: 5, createdAt });
  await writeFile(join(dir, "state-schema.json"), marker);
  await writeFile(join(project, "project.json"), JSON.stringify({
    id: "p", repositoryPath: "/workspace", status: "active", scheduling: "paused",
    requestedAction: null, productFacts: { revision: 1, digest: "old" }, createdAt, updatedAt: createdAt,
  }));
  await writeFile(join(project, "PROJECT.md"), "# 既有项目");
  const history = JSON.stringify({
    schemaVersion: 1, type: "task.activity_recorded", projectId: "p", taskId: investigation.id,
    occurredAt: createdAt, eventId: "event", state: { task: investigation },
    data: { activity: {
      id: "decision", taskId: investigation.id, projectId: "p", type: "decision_requested",
      action: "investigate", summary: "是否需要修复？", occurredAt: createdAt,
    } },
  }) + "\n";
  await writeFile(join(project, "events.ndjson"), history);
  const path = (id: string) => join(tasks, id + ".json");
  return { dir, project, path, marker, history };
}

it("迁移只合并未结束任务的动作，保留等待、授权与原始历史，历史恢复使用新动作", async () => {
  const { dir, project, path, marker, history } = await fixture();
  const cancelled = {
    ...integration, id: "cancelled", status: "cancelled", requestedAction: null,
    currentExecution: { ...execution, action: "integrate", status: "interrupted", workActivityId: "candidate" },
  };
  const scheduled = {
    ...base, id: "scheduled", status: "blocked", requestedAction: "investigate",
    currentExecution: { ...execution, action: "investigate", status: "waiting_for_resume",
      scheduledResume: { reason: "等 CI", resumePrompt: "核对结果", resumeAt: createdAt } },
  };
  for (const task of [investigation, integration, cancelled, scheduled]) {
    await writeFile(path(task.id), JSON.stringify(task));
  }
  await ensureCurrentState(dir);
  const backup = join(dir, "backups/state-v5");
  expect(await readFile(join(backup, "state-schema.json"), "utf8")).toBe(marker);
  expect(await readFile(join(backup, "projects/p/tasks/integration.json"), "utf8")).toBe(JSON.stringify(integration));
  expect(await readFile(path(cancelled.id), "utf8")).toBe(JSON.stringify(cancelled));
  const store = new ProjectStore(dir);
  await store.initialize();
  const expected = { ...investigation, requestedAction: "work", currentExecution: { ...investigation.currentExecution, action: "work" } };
  expect((await store.findTask(investigation.id))!.task).toEqual(expected);
  expect((await store.findTask(scheduled.id))!.task).toEqual({
    ...scheduled, requestedAction: "work", currentExecution: { ...scheduled.currentExecution, action: "work" },
  });
  const { workActivityId: _old, ...rest } = integration.currentExecution;
  expect((await store.findTask(integration.id))!.task).toEqual({
    ...integration, requestedAction: "work", status: "working", currentExecution: { ...rest, action: "work" },
  });
  await rm(path(investigation.id));
  await ensureCurrentState(dir);
  const restored = new ProjectStore(dir);
  expect((await restored.findTask(investigation.id))!.task).toEqual(expected);
  expect((await restored.listTaskActivities("p", investigation.id))[0]?.action).toBe("investigate");
  expect(await readFile(join(project, "events.ndjson"), "utf8")).toBe(history);
});

it("旧的合入绑定冲突时保留原任务与版本", async () => {
  const { dir, path, marker } = await fixture();
  const original = JSON.stringify({ ...integration, workActivityId: "another" });
  await writeFile(path(integration.id), original);
  await expect(ensureCurrentState(dir)).rejects.toThrow(/mismatched work activity/);
  expect(await readFile(path(integration.id), "utf8")).toBe(original);
  expect(await readFile(join(dir, "state-schema.json"), "utf8")).toBe(marker);
});

it("计划等待只替换已占用的报告机会，丢失快照后可重建同一机会", async () => {
  const { dir, project, path } = await fixture();
  const schedule = { reason: "发布后核实", resumeAt: createdAt, resumePrompt: "核实结果" };
  const waiting = {
    ...integration, status: "blocked", currentExecution: {
      ...execution, action: "integrate", status: "waiting_for_resume", workActivityId: "candidate",
      submittedActivityId: "blocked-1", scheduledResume: schedule,
    },
  };
  const rotated = {
    ...waiting, id: "rotated", requestedAction: "work",
    currentExecution: { ...execution, action: "work", status: "waiting_for_resume",
      submittedActivityId: "blocked-2", scheduledResume: schedule, reportOpportunityId: "fresh" },
  };
  const existing = {
    ...rotated, id: "existing",
    currentExecution: { ...rotated.currentExecution, reportOpportunityId: execution.reportOpportunityId, submittedActivityId: "blocked-3" },
  };
  const events = [waiting, rotated, existing].map((task) => JSON.stringify({
    schemaVersion: 1, type: "task.activity_recorded", projectId: "p", taskId: task.id,
    occurredAt: createdAt, eventId: "event-" + task.id, state: { task }, data: { activity: {
      id: task.currentExecution.submittedActivityId, taskId: task.id, projectId: "p",
      type: "blocked", action: task.requestedAction, outcome: "blocked",
      attemptId: execution.attemptId, reportOpportunityId: execution.reportOpportunityId,
      workActivityId: "candidate", summary: "核实结果", occurredAt: createdAt,
    } },
  }));
  await writeFile(join(project, "events.ndjson"), events.join("\n") + "\n");
  for (const task of [waiting, rotated, existing]) await writeFile(path(task.id), JSON.stringify(task));
  await ensureCurrentState(dir);
  const store = new ProjectStore(dir);
  const migrated = (await store.findTask(waiting.id))!.task;
  expect(migrated.currentExecution).toMatchObject({
    action: "work", status: "waiting_for_resume", threadId: execution.threadId, attemptId: execution.attemptId,
    scheduledResume: schedule, submittedActivityId: "blocked-1",
  });
  expect(migrated.currentExecution!.reportOpportunityId).not.toBe(execution.reportOpportunityId);
  expect((await store.findTask(rotated.id))!.task).toEqual(rotated);
  const resumed = (await store.findTask(existing.id))!.task;
  expect(resumed.currentExecution!.reportOpportunityId).not.toBe(execution.reportOpportunityId);
  expect(await readFile(path(existing.id), "utf8")).toBe(JSON.stringify(existing));
  expect((await store.getProject("p"))!.tasks.find(t => t.id === existing.id)).toEqual(resumed);
  await rm(path(waiting.id));
  expect((await new ProjectStore(dir).findTask(waiting.id))!.task).toEqual(migrated);
});
