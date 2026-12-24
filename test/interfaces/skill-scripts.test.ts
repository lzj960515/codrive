import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowEngine } from "../../src/application/workflow-engine.js";
import type { Milestone } from "../../src/domain/milestone.js";
import type { ProjectSnapshot } from "../../src/domain/types.js";
import { ProjectStore } from "../../src/infrastructure/project-store.js";
import { createHttpServer } from "../../src/interfaces/http/server.js";
import {
  RecordingProjectExecutor,
  RecordingTaskDispatcher,
  TestRepositoryPathResolver,
  testModelRouting,
} from "../support/recording-executors.js";

interface CommandSuccess<T> {
  ok: true;
  result: T;
}

describe("bundled Skill scripts", () => {
  let stateDirectory: string;
  let store: ProjectStore;
  let workflow: WorkflowEngine;
  let dispatcher: RecordingTaskDispatcher;
  let server: ReturnType<typeof createHttpServer>;
  let runtimeSettings: {
    maxConcurrentTasks: number;
    models: { primary: string; fallback: string };
  };

  beforeEach(async () => {
    stateDirectory = await mkdtemp(join(tmpdir(), "codrive-skills-"));
    runtimeSettings = {
      maxConcurrentTasks: 2,
      models: {
        primary: "gpt-5.6-sol",
        fallback: "gpt-5.6-terra",
      },
    };
    store = new ProjectStore(stateDirectory);
    dispatcher = new RecordingTaskDispatcher();
    workflow = new WorkflowEngine(
      store,
      dispatcher,
      {
        maxConcurrentTasks: 2,
        models: {
          primary: "gpt-5.6-sol",
          fallback: "gpt-5.6-terra",
        },
      },
      new TestRepositoryPathResolver(),
      new RecordingProjectExecutor(),
    );
    server = createHttpServer({
      store,
      workflow,
      settingsService: {
        readInspectionSchedule: async () => null,
        updateInspectionSchedule: async () => { throw new Error("Unexpected schedule change"); },
        read: async () => ({ settings: runtimeSettings, availableModels: [] }),
        update: async (settings: typeof runtimeSettings) => {
          runtimeSettings = settings;
          return { settings: runtimeSettings, availableModels: [] };
        },
        readProject: async () => ({
          settings: {
            modelConfig: null,
            effectiveModels: runtimeSettings.models,
            source: "global" as const,
          },
          globalModels: runtimeSettings.models,
          availableModels: [],
        }),
        updateProject: async () => ({
          settings: {
            modelConfig: null,
            effectiveModels: runtimeSettings.models,
            source: "global" as const,
          },
          globalModels: runtimeSettings.models,
          availableModels: [],
        }),
      },
      accessToken: "secret",
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address() as AddressInfo;
    await writeFile(
      join(stateDirectory, "config.json"),
      JSON.stringify({
        host: "127.0.0.1",
        port: address.port,
        accessToken: "secret",
      }),
      "utf8",
    );
  });

  afterEach(async () => {
    await server.close();
  });

  async function writeTaskDocument(repositoryPath: string, name: string, content: string): Promise<string> {
    const taskDocumentPath = `docs/tasks/${name}.md`;
    const filePath = join(repositoryPath, taskDocumentPath);
    await mkdir(join(repositoryPath, "docs/tasks"), { recursive: true });
    await writeFile(filePath, content, "utf8");
    return taskDocumentPath;
  }

  async function desktopInspection() {
    const { tasks } = await workflow.registerProject({
      name: "桌面任务", repositoryPath: stateDirectory, defaultBranch: "main", productDocument: "# 测试",
      tasks: [{ title: "竞品监控", description: "跟踪改名", acceptanceCriteria: [],
        source: { kind: "inspection", requestId: "2026-12-24" } }],
    });
    const id = tasks[0]!.id;
    const current = async () => (await store.findTask(id))!.task.currentExecution!;
    const original = await current();
    const threadId = original.threadId!;
    await workflow.completeTurn(id, original.attemptId, original.turnId!, "是否修复？");
    const attach = dispatcher.attachConversation.bind(dispatcher);
    dispatcher.attachConversation = async request =>
      request.task.requestedAction === "work" ? { threadId, disposition: "conversation_active" } : attach(request);
    return { id, current, threadId };
  }

  it("桌面送审后由 Codrive 独立审查，原会话接收退回、重新送审、接收通过", async () => {
    const { id, current, threadId } = await desktopInspection();
    for (const outcome of ["changes_requested", "approved"] as const) {
      const { attemptId, reportOpportunityId } = await current();
      const sending = runSkillProcess("codrive-task", ["report", id, "--json", JSON.stringify({
        attemptId, reportOpportunityId, outcome: "needs_review", summary: "已提交",
        workspacePath: stateDirectory, candidateCommit: "sha-" + outcome,
      })], threadId);
      await vi.waitFor(async () => expect(await current()).toMatchObject({ action: "review", status: "running" }), { timeout: 5000 });
      const review = await current();
      expect(review.threadId).not.toBe(threadId);
      await workflow.submitReport({
        taskId: id, attemptId: review.attemptId, reportOpportunityId: review.reportOpportunityId,
        outcome, summary: "独立审查", ...(outcome === "approved" ? { reviewedMainCommit: "main" } : { findings: ["需更新用量"] }),
      });
      await workflow.completeTurn(id, review.attemptId, review.turnId!);
      const response = JSON.parse(await sending);
      expect(response).toMatchObject({ ok: true, reportOpportunityId, review: { outcome, summary: "独立审查" } });
      expect(response.review.workActivityId).toBe(response.activityId);
      expect(response.result.currentExecution).toMatchObject({ action: "work", status: "awaiting_report", threadId });
      if (outcome === "changes_requested") expect(response.review.evidence.findings).toEqual(["需更新用量"]);
      const next = await current();
      expect(next).toMatchObject({ action: "work", threadId, status: "awaiting_report" });
      const before = dispatcher.started.length;
      await workflow.recoverTask(id, next.attemptId);
      expect(dispatcher.started).toHaveLength(before);
      expect(dispatcher.reminders).toHaveLength(0);
    }
    const { attemptId, reportOpportunityId } = await current();
    const result = await workflow.submitReport({ taskId: id, attemptId, reportOpportunityId,
      outcome: "needs_input", summary: "复审通过", question: "是否合入？" });
    expect(result.status).toBe("waiting_for_input");
  });

  it("桌面送审命令中断后只允许原会话接收本轮结论一次，退回的候选仍须复审", async () => {
    const { id, current, threadId } = await desktopInspection();
    const { attemptId, reportOpportunityId } = await current();
    const submitted = await workflow.submitReport({
      taskId: id, attemptId, reportOpportunityId, outcome: "needs_review", summary: "提交候选",
      workspacePath: stateDirectory, candidateCommit: "sha",
    });
    const workActivityId = submitted.workActivityId!;
    const reviewer = await current();
    await workflow.submitReport({
      taskId: id, attemptId: reviewer.attemptId, reportOpportunityId: reviewer.reportOpportunityId,
      outcome: "changes_requested", summary: "用量统计遗漏", findings: ["缺少月度峰值"],
    });
    await workflow.completeTurn(id, reviewer.attemptId, reviewer.turnId!);
    const pending = await current();
    const receive = {
      action: "receive_review" as const, taskId: id, threadId, workActivityId, attemptId: pending.attemptId,
    };
    const args = ["wait-review", id, workActivityId];
    await expect(runSkillProcess("codrive-task", args, reviewer.threadId)).rejects.toThrow(/原会话/);
    for (const stale of [{ workActivityId: "old" }, { attemptId }, { threadId: reviewer.threadId! }]) {
      await expect(workflow.execute({ type: "task.control", payload: { ...receive, ...stale } })).rejects.toThrow(/接手/);
    }
    expect(await current()).toEqual(pending);
    const accepted = JSON.parse(await runSkillProcess("codrive-task", args, threadId));
    expect(accepted.review.evidence.findings).toEqual(["缺少月度峰值"]);
    await expect(workflow.execute({ type: "task.control", payload: receive })).rejects.toThrow(/接手/);
    await expect(workflow.submitReport({
      taskId: id, attemptId: pending.attemptId, reportOpportunityId: pending.reportOpportunityId,
      outcome: "completed", summary: "完成", mergedCommit: "merged",
    })).rejects.toThrow(/独立审查/);
  });

  it("服务托管回合立即返回送审回执，回合结束后才调度审查", async () => {
    const { tasks } = await workflow.registerProject({
      name: "看板任务", repositoryPath: stateDirectory, defaultBranch: "main", productDocument: "# 测试",
      tasks: [{ title: "确认修复", description: "修正用量", acceptanceCriteria: [],
        source: { kind: "inspection", requestId: "2026-12-24" } }],
    });
    const id = tasks[0]!.id;
    const active = (await store.findTask(id))!.task.currentExecution!;
    const response = JSON.parse(await runSkillProcess("codrive-task", ["report", id, "--json", JSON.stringify({
      attemptId: active.attemptId, reportOpportunityId: active.reportOpportunityId, outcome: "needs_review", summary: "送审",
    })], active.threadId));
    expect(response.ok).toBe(true);
    expect(response.review).toBeUndefined();
    expect((await store.findTask(id))!.task.requestedAction).toBe("work");
    await workflow.completeTurn(id, active.attemptId, active.turnId!);
    expect((await store.findTask(id))!.task.requestedAction).toBe("review");
  });

  it("archives, lists, and restores a project through codrive-control", async () => {
    const created = await store.createProject({
      name: "Quiet project",
      repositoryPath: "/workspace/quiet",
      defaultBranch: "main",
      productDocument: "# Quiet project\n",
      tasks: [{ title: "Later", description: "Backlog", acceptanceCriteria: [] }],
    });

    const archived = commandResult<{ archivedAt: string; scheduling: string }>(
      await runSkill("codrive-control", [
        "project-control",
        created.project.id,
        "archive",
      ]),
    );
    const archivedProjects = JSON.parse(
      await runSkill("codrive-control", ["archived"]),
    ) as { count: number; projects: Array<{ project: { id: string } }> };
    const restored = commandResult<{ archivedAt?: string; scheduling: string }>(
      await runSkill("codrive-control", [
        "project-control",
        created.project.id,
        "unarchive",
      ]),
    );

    expect(archived).toMatchObject({
      archivedAt: expect.stringMatching(/^\d{4}-/),
      scheduling: "paused",
    });
    expect(archivedProjects).toMatchObject({
      count: 1,
      projects: [{ project: { id: created.project.id } }],
    });
    expect(restored).toMatchObject({ scheduling: "paused" });
    expect(restored).not.toHaveProperty("archivedAt");
  });

  it("uses the context and command APIs across all four Skills", async () => {
    const repositoryPath = join(stateDirectory, "game-repository");
    const loopPath = await writeTaskDocument(repositoryPath, "loop", "# 可玩的主流程\n");
    const created = commandResult<ProjectSnapshot>(
      await runSkill("codrive-forge", ["register"], {
        name: "Game",
        repositoryPath,
        defaultBranch: "main",
        productDocument: "# Game\n",
        tasks: [{ title: "Loop", taskDocumentPath: loopPath }],
      }),
    );

    const projectContext = JSON.parse(
      await runSkill("codrive-task", ["project-context", created.project.id]),
    ) as {
      requestedAction: string;
      taskDocuments: string[];
      projectDocument: string;
      productFacts: {
        revision: number;
        acceptedDigest: string;
        status: string;
      };
    };
    expect(projectContext).toMatchObject({ requestedAction: "select_tasks" });
    expect(projectContext.taskDocuments).toHaveLength(1);
    expect(projectContext.productFacts.status).toBe("current");

    const reportedOutput = JSON.parse(
      await runSkill("codrive-task", ["project-report", created.project.id], {
        attemptId: created.project.currentExecution!.attemptId,
        reportOpportunityId: created.project.currentExecution!.reportOpportunityId,
        outcome: "selected",
        summary: "Start the first task",
        taskIds: [created.tasks[0]!.id],
      }),
    ) as CommandSuccess<{ currentExecution: { result: { outcome: string } } }> & {
      attemptId: string;
      outcome: string;
    };
    expect(reportedOutput).toMatchObject({
      ok: true,
      attemptId: created.project.currentExecution!.attemptId,
      outcome: "selected",
    });
    const reported = reportedOutput.result;
    expect(reported.currentExecution.result.outcome).toBe("selected");

    await writeFile(
      projectContext.projectDocument,
      "# Game\n\n## Audio\n\nAdd an audio milestone.\n",
    );
    const audioPath = await writeTaskDocument(repositoryPath, "audio", "# 加入声音反馈\n");
    const added = commandResult<ProjectSnapshot>(
      await runSkill("codrive-work", ["add", created.project.id], {
        decisionSummary: "Add the audio milestone.",
        productDocumentChange: {
          expectedRevision: projectContext.productFacts.revision,
          expectedDigest: projectContext.productFacts.acceptedDigest,
        },
        tasks: [{ title: "Audio", taskDocumentPath: audioPath }],
      }),
    );
    expect(added.tasks).toHaveLength(2);

    await writeFile(
      projectContext.projectDocument,
      "# Game\n\n## Controls\n\nUse keyboard controls.\n\n## Audio\n\nAdd an audio milestone.\n",
    );
    const controlled = commandResult<{
      productFacts: { revision: number; digest: string };
    }>(
      await runSkill("codrive-control", ["product-document-changed", created.project.id], {
        decisionSummary: "Use keyboard controls.",
        expectedRevision: added.project.productFacts.revision,
        expectedDigest: added.project.productFacts.digest,
      }),
    );
    expect(controlled.productFacts).toMatchObject({
      revision: added.project.productFacts.revision + 1,
    });

    await writeFile(
      projectContext.projectDocument,
      "# Game\n\n## Controls\n\nUse keyboard controls.\n\n## Audio\n\nAdd audible gameplay feedback.\n",
    );

    await writeFile(join(repositoryPath, audioPath), "# 加入声音反馈\n\n游戏过程能听到反馈。\n");
    const updated = commandResult<ProjectSnapshot>(
      await runSkill(
        "codrive-control",
        ["task-update", added.tasks[1]!.id],
        {
          expectedUpdatedAt: added.tasks[1]!.updatedAt,
          decisionSummary: "Clarify the audio task contract.",
          changes: { title: "完整的声音反馈" },
          productDocumentChange: {
            expectedRevision: controlled.productFacts.revision,
            expectedDigest: controlled.productFacts.digest,
          },
        },
      ),
    );
    expect(updated.project.productFacts.revision).toBe(
      controlled.productFacts.revision + 1,
    );
    expect(updated.tasks.find(({ id }) => id === added.tasks[1]!.id)).toMatchObject({
      title: "完整的声音反馈",
      taskDocumentPath: audioPath,
      status: "backlog",
    });

    const board = JSON.parse(
      await runSkill("codrive-control", ["board"]),
    ) as Array<{ tasks: unknown[] }>;
    expect(board[0]?.tasks).toHaveLength(2);

    const cancelled = commandResult<{
      status: string;
      cancellation: { decisionBasis: string; reason: string };
    }>(
      await runSkill(
        "codrive-control",
        ["task-control", added.tasks[1]!.id, "cancel"],
        {
          decisionBasis: "agent_decision",
          reason: "The feature is no longer part of the approved product scope",
        },
      ),
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancellation).toMatchObject({
      decisionBasis: "agent_decision",
      reason: "The feature is no longer part of the approved product scope",
    });

    const project = JSON.parse(
      await runSkill("codrive-control", ["project", created.project.id]),
    ) as { productDocument: string };
    expect(project.productDocument).toContain("Use keyboard controls.");
    expect(project.productDocument).toContain("Add audible gameplay feedback.");

    const task = JSON.parse(
      await runSkill("codrive-control", ["task", created.tasks[0]!.id]),
    ) as { task: { id: string }; activities: unknown[] };
    expect(task.task.id).toBe(created.tasks[0]!.id);
    expect(task.activities).toEqual([]);

    const scheduledTask = added.tasks[0]!;
    await store.saveTask(added.project.id, {
      ...scheduledTask,
      status: "working",
      requestedAction: "work",
      currentExecution: {
        attemptId: "attempt_skill_report",
        reportOpportunityId: "report_opportunity_skill_report",
        action: "work",
        status: "running",
        startedAt: new Date().toISOString(),
        modelRouting: testModelRouting(),
      },
    });
    const taskContext = JSON.parse(
      await runSkill("codrive-task", ["context", scheduledTask.id]),
    ) as { attemptId: string; reportOpportunityId: string };
    const resumeAt = new Date(Date.now() + 60 * 60 * 1_000).toISOString();
    const reportPayload = {
      attemptId: taskContext.attemptId,
      reportOpportunityId: taskContext.reportOpportunityId,
      outcome: "blocked",
      summary: "Wait for the external build",
      resumeAt,
      resumePrompt: "Inspect the external build and continue.",
    };
    const blocked = JSON.parse(
      await runSkill("codrive-task", ["report", scheduledTask.id], reportPayload),
    ) as CommandSuccess<{ currentExecution: { status: string } }> & {
      activityId: string;
      reportOpportunityId: string;
    };
    expect(blocked).toMatchObject({
      ok: true,
      activityId: expect.stringMatching(/^activity_/),
      reportOpportunityId: taskContext.reportOpportunityId,
    });
    expect(blocked.result.currentExecution.status).toBe("running");

    const idempotent = JSON.parse(
      await runSkill("codrive-task", ["report", scheduledTask.id], reportPayload),
    ) as { ok: true; activityId: string };
    expect(idempotent).toMatchObject({
      ok: true,
      activityId: blocked.activityId,
    });

    const settings = JSON.parse(
      await runSkill("codrive-control", ["settings"]),
    ) as { settings: typeof runtimeSettings };
    expect(settings.settings.maxConcurrentTasks).toBe(2);

    const updatedSettings = commandResult<{ settings: typeof runtimeSettings }>(
      await runSkill("codrive-control", ["update-settings"], {
        maxConcurrentTasks: 3,
        models: {
          primary: "gpt-5.6-terra",
          fallback: "gpt-5.6-sol",
        },
      }),
    );
    expect(updatedSettings.settings).toEqual(runtimeSettings);
    expect(runtimeSettings.maxConcurrentTasks).toBe(3);
  });

  it("adds ordinary work without editing or advancing product facts", async () => {
    const repositoryPath = join(stateDirectory, "migration-repository");
    const created = await store.createProject({
      name: "Migration",
      repositoryPath,
      defaultBranch: "main",
      productDocument: "# Stable product contract\n",
      tasks: [{ title: "Original", description: "Existing work", acceptanceCriteria: [] }],
    });
    const taskDocumentPath = await writeTaskDocument(repositoryPath, "consumer", "# 迁移消费者\n");
    const added = commandResult<ProjectSnapshot>(await runSkill(
      "codrive-work", ["add", created.project.id], {
        decisionSummary: "Cover an omitted consumer within the accepted scope",
        tasks: [{ title: "Consumer", taskDocumentPath }],
      },
    ));
    expect(added.tasks).toHaveLength(2);
    expect(added.project.productFacts).toEqual(created.project.productFacts);
    const context = JSON.parse(await runSkill("codrive-work", ["show", created.project.id]));
    expect(context.productFacts.status).toBe("current");
  });

  it("records inspection reports without a Slack destination, including days with no findings", async () => {
    const repositoryPath = join(stateDirectory, "inspection-repository");
    const { project } = await store.createProject({
      name: "巡检",
      repositoryPath,
      defaultBranch: "main",
      productDocument: "# 订单同步\n",
      tasks: [],
    });
    const taskDocumentPath = await writeTaskDocument(repositoryPath, "sync", "# 调查订单同步失败\n");
    const first = {
      date: "2026-12-21",
      markdown: "周五至周日共 4 次失败，涉及同一笔订单。\n\n实际影响待查。",
      tasks: [{ title: "调查订单同步失败", taskDocumentPath }],
    };
    const receipt = commandResult<{ taskIds: string[] }>(
      await runSkill("codrive-work", ["inspection", project.id], first),
    );
    expect(receipt.taskIds).toHaveLength(1);
    const [taskId] = receipt.taskIds;
    const context = JSON.parse(await runSkill("codrive-task", ["context", taskId!]));
    expect(context).toMatchObject({
      source: { kind: "inspection", requestId: first.date },
      replyTarget: null,
      taskDocumentPath,
    });
    const quiet = { date: "2026-12-22", markdown: "周一各项检查正常。" };
    expect(commandResult(await runSkill("codrive-work", ["inspection", project.id], {
      ...quiet, tasks: [],
    }))).toEqual({ ...quiet, taskIds: [] });
  });

  it("registers a goal without tasks and reports an evidence-backed plan", async () => {
    const repositoryPath = join(stateDirectory, "social-rehearsal-repository");
    const created = commandResult<ProjectSnapshot>(await runSkill("codrive-forge", ["register"], {
      name: "Social rehearsal",
      repositoryPath,
      defaultBranch: "main",
      productDocument: "# Fictional core collection and display\n",
      tasks: [],
      milestones: [{
        title: "Migrate core Social",
        description: "Preserve core collection and display",
        acceptanceCriteria: ["All core consumers have verified destinations"],
      }],
    }));
    expect(created.tasks).toEqual([]);
    expect(created.milestones).toHaveLength(1);
    const milestone = created.milestones[0]!;
    const context = JSON.parse(await runSkill("codrive-task", ["milestone-context", milestone.id]));
    expect(context.requestedAction).toBe("assess_milestone");
    const taskDocumentPath = await writeTaskDocument(repositoryPath, "consumers", "# 排查消费者\n");
    const report = {
      attemptId: context.attemptId,
      reportOpportunityId: context.reportOpportunityId,
      definitionVersion: context.definitionVersion,
      planningRevision: context.planningRevision,
      outcome: "progress",
      summary: "Investigate consumers before migration",
      plan: { tasks: [{ key: "consumers", title: "Inspect consumers", taskDocumentPath }] },
    };
    const accepted = JSON.parse(await runSkill("codrive-task", ["milestone-report", milestone.id], report));
    expect(accepted).toMatchObject({ ok: true, reportOpportunityId: context.reportOpportunityId });
    await runSkill("codrive-task", ["milestone-report", milestone.id], report);
    const snapshot = (await store.getProject(created.project.id))!;
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.tasks[0]!.milestoneId).toBe(milestone.id);
    expect(snapshot.project.productFacts).toEqual(created.project.productFacts);
  });

  it("creates and revises milestone definitions through work and control", async () => {
    const created = await store.createProject({
      name: "Product", repositoryPath: "/workspace/product", defaultBranch: "main",
      productDocument: "# Product\n", tasks: [],
    });
    const milestone = commandResult<Milestone>(await runSkill("codrive-work", ["milestone-create", created.project.id], {
      title: "Migration", description: "Core migration", acceptanceCriteria: ["Core verified"],
    }));
    const context = JSON.parse(await runSkill("codrive-control", ["milestone", milestone.id]));
    expect(context.milestone.id).toBe(milestone.id);
    const updated = commandResult<Milestone>(await runSkill("codrive-control", ["milestone-update", milestone.id], {
      expectedDefinitionVersion: context.milestone.definitionVersion,
      decisionSummary: "User included the historical export",
      changes: { title: "Migration", description: "Core and historical export", acceptanceCriteria: ["Core and export verified"] },
    }));
    expect(updated.definitionVersion).toBe(context.milestone.definitionVersion + 1);
    expect(updated.description).toBe("Core and historical export");
  });

  it("records a non-terminal discovery without occupying the task report opportunity", async () => {
    const repositoryPath = join(stateDirectory, "discovery-repository");
    const created = await store.createProject({
      name: "Discovery", repositoryPath, defaultBranch: "main",
      productDocument: "# Product\n", tasks: [],
    });
    const taskDocumentPath = await writeTaskDocument(repositoryPath, "inspect", "# 排查消费者\n");
    const milestone = commandResult<Milestone>(await runSkill("codrive-work", ["milestone-create", created.project.id], {
      title: "Migration", description: "Keep results", acceptanceCriteria: ["Consumers covered"],
      tasks: [{ title: "Inspect", taskDocumentPath }],
    }));
    const snapshot = (await store.getProject(created.project.id))!;
    const task = snapshot.tasks[0]!;
    await store.saveTask(created.project.id, {
      ...task, status: "working", requestedAction: "work",
      currentExecution: {
        attemptId: "attempt_discovery", reportOpportunityId: "opportunity_discovery",
        action: "work", status: "running", startedAt: new Date().toISOString(), modelRouting: testModelRouting(),
      },
    });
    const discovery = { attemptId: "attempt_discovery", requestId: "request_consumer", summary: "Additional consumer", evidence: ["fixture/consumer.ts:4"] };
    const first = JSON.parse(await runSkill("codrive-task", ["discovery", task.id], discovery));
    const retry = JSON.parse(await runSkill("codrive-task", ["discovery", task.id], discovery));
    expect(first.ok).toBe(true);
    expect(retry.result).toEqual(first.result);
    const context = JSON.parse(await runSkill("codrive-task", ["context", task.id]));
    expect(context).toMatchObject({ attemptId: "attempt_discovery", reportOpportunityId: "opportunity_discovery", requestedAction: "work" });
    const goal = JSON.parse(await runSkill("codrive-control", ["milestone", milestone.id]));
    expect(goal.activities.filter((activity: { type: string }) => activity.type === "discovery")).toHaveLength(1);
  });

  it.each([
    ["codrive-forge", ["register"]],
    ["codrive-task", ["report", "task_missing"]],
    ["codrive-work", ["add", "project_missing"]],
    ["codrive-control", ["update-settings"]],
    ["codrive-control", ["task-update", "task_missing"]],
    ["codrive-work", ["milestone-create", "project_missing"]],
    ["codrive-control", ["milestone-update", "milestone_missing"]],
    ["codrive-task", ["milestone-report", "milestone_missing"]],
    ["codrive-task", ["discovery", "task_missing"]],
  ])(
    "%s requires explicit --json input and never accepts stdin payloads",
    async (skill, args) => {
      await expect(runSkill(skill, args)).rejects.toThrow(
        "requires --json <payload>",
      );
      await expect(runSkillWithOpenStdin(skill, args, {})).rejects.toThrow(
        "requires --json <payload>",
      );
    },
  );

  it.each([
    ["codrive-forge", ["register"]],
    ["codrive-task", ["report", "task_missing"]],
    ["codrive-work", ["add", "project_missing"]],
    ["codrive-control", ["update-settings"]],
    ["codrive-control", ["task-update", "task_missing"]],
    ["codrive-work", ["milestone-create", "project_missing"]],
    ["codrive-control", ["milestone-update", "milestone_missing"]],
    ["codrive-task", ["milestone-report", "milestone_missing"]],
    ["codrive-task", ["discovery", "task_missing"]],
  ])("%s reports invalid --json input as a command-line error", async (skill, args) => {
    await expect(
      runSkill(skill, [...args, "--json", "not-json"]),
    ).rejects.toThrow("Invalid JSON supplied to --json");
  });

  it("uses a nonzero exit when Codrive rejects an explicit JSON command", async () => {
    await expect(
      runSkill("codrive-task", ["report", "task_missing"], {
        attemptId: "attempt_missing",
        reportOpportunityId: "report_opportunity_missing",
        outcome: "blocked",
        summary: "Missing task",
      }),
    ).rejects.toThrow(/Codrive (404|500)/);
  });

  function runSkill(
    skill: string,
    args: string[],
    input?: Record<string, unknown>,
  ): Promise<string> {
    const commandArgs = input
      ? [...args, "--json", JSON.stringify(input)]
      : args;
    return runSkillProcess(skill, commandArgs);
  }

  function runSkillWithOpenStdin(
    skill: string,
    args: string[],
    input: Record<string, unknown>,
  ): Promise<string> {
    const script = resolve("skills", skill, "scripts", `${skill}.mjs`);
    return new Promise((resolveOutput, reject) => {
      const child = spawn(process.execPath, [script, ...args], {
        env: { ...process.env, CODEDRIVE_HOME: stateDirectory },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`${skill} waited for stdin EOF`));
      }, 1_000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(stderr || `Skill script exited with code ${code}`));
      });
      child.stdin.write(JSON.stringify(input));
    });
  }

  function runSkillProcess(
    skill: string,
    args: string[],
    threadId?: string,
  ): Promise<string> {
    const script = resolve("skills", skill, "scripts", `${skill}.mjs`);
    return new Promise((resolveOutput, reject) => {
      const child = spawn(process.execPath, [script, ...args], {
        env: { ...process.env, CODEDRIVE_HOME: stateDirectory, CODEX_THREAD_ID: threadId },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(stderr || `Skill script exited with code ${code}`));
      });
    });
  }
});

function commandResult<T>(output: string): T {
  const response = JSON.parse(output) as CommandSuccess<T>;
  expect(response.ok).toBe(true);
  return response.result;
}
