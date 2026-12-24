import { describe, expect, it } from "vitest";

import { CodexTaskDispatcher } from "../../src/application/codex-task-dispatcher.js";
import type { CodexGateway } from "../../src/application/codex-gateway.js";
import type { Project, Task } from "../../src/domain/types.js";

class RecordingGateway implements CodexGateway {
  calls: Array<{ method: string; args: unknown[] }> = [];
  thread = 0;
  turn = 0;
  threadActive = false;

  async startThread(cwd: string, title: string): Promise<string> {
    this.calls.push({ method: "startThread", args: [cwd, title] });
    return `thread_${++this.thread}`;
  }

  async resumeThread(threadId: string, cwd: string): Promise<void> {
    this.calls.push({ method: "resumeThread", args: [threadId, cwd] });
  }

  async setThreadName(threadId: string, name: string): Promise<void> {
    this.calls.push({ method: "setThreadName", args: [threadId, name] });
  }

  async queueMessage(threadId: string, text: string): Promise<void> {
    this.calls.push({ method: "queueMessage", args: [threadId, text] });
  }

  async startTurn(
    threadId: string,
    cwd: string,
    prompt: string,
    model: string,
    reasoningEffort?: string,
  ): Promise<string> {
    this.calls.push({
      method: "startTurn",
      args: [threadId, cwd, prompt, model, ...(reasoningEffort ? [reasoningEffort] : [])],
    });
    return `turn_${++this.turn}`;
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    this.calls.push({ method: "interruptTurn", args: [threadId, turnId] });
  }

  async readTurnStatus(): Promise<null> {
    return null;
  }

  async readTurnSnapshot() {
    return { threadStatus: "idle" as const, activeTurnIds: [], turn: null };
  }

  async listModels(): Promise<[]> {
    return [];
  }

  async hasSkill(cwd: string, skillName: string): Promise<boolean> {
    this.calls.push({ method: "hasSkill", args: [cwd, skillName] });
    return false;
  }

  async isThreadActive(): Promise<boolean> {
    return this.threadActive;
  }
}

const timestamp = "2026-08-03T00:00:00.000Z";
const modelRouting = () => ({
  model: "gpt-5.6-sol",
  route: "primary" as const,
  retryCount: 0,
});
const project: Project = {
  id: "project_1",
  name: "Tiny Game",
  repositoryPath: "/workspace/game",
  defaultBranch: "main",
  status: "active",
      scheduling: "running",
      requestedAction: null,
      planning: {
        revision: 1,
        changedAt: timestamp,
        changeReason: "project_registered",
        concurrencyLimit: 4,
      },
      productFacts: {
        revision: 1,
        digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        changedAt: timestamp,
      },
      createdAt: timestamp,
  updatedAt: timestamp,
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    projectId: project.id,
    title: "Playable loop",
    description: "Build the loop",
    acceptanceCriteria: [],
    order: 1,
    status: "working",
    requestedAction: "work",
    currentExecution: {
      attemptId: "attempt_1",
      reportOpportunityId: "report_opportunity_attempt_1",
      action: "work",
      status: "pending",
      startedAt: timestamp,
      modelRouting: modelRouting(),
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function request(currentTask: Task, activity = {}) {
  return {
    project,
    task: currentTask,
    activity: {
      delivery: {},
      conversations: {
        reviewCount: 0,
        ...activity,
      },
      latestDecisionRequest: null,
    },
  };
}

function createDispatcher(
  gateway: CodexGateway,
  codeReviewSkillAvailable = false,
) {
  return new CodexTaskDispatcher(
    gateway,
    { codeReviewSkillAvailable },
  );
}

describe("CodexTaskDispatcher", () => {
  it("原生通知只携带领取命令，避免把用户原话当成新的授权或沿用托管提问规则", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const current = task();
    Object.assign(current.currentExecution!, {
      status: "queued_reply", threadId: "desktop", queuedReply: { message: "不要合入", queuedAt: timestamp },
    });
    await dispatcher.queueWakeup(current);
    const [target, prompt] = gateway.calls[0]!.args;
    expect(target).toBe("desktop");
    expect(prompt).toContain("receive task_1 attempt_1 report_opportunity_attempt_1");
    expect(prompt).not.toContain("不要合入");
    expect(prompt).toContain("needs_input");
  });

  it("sends the exact user answer with stage guidance to the bound conversation", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway, true);
    const current = task();
    current.currentExecution!.action = "review";
    current.currentExecution!.modelRouting.reasoningEffort = "ultra";
    await dispatcher.replyToDecision(request(current), "existing_review_thread", "Only review the agreed changes.");
    expect(gateway.calls).toEqual([{ method: "startTurn", args: ["existing_review_thread", project.repositoryPath, expect.stringContaining("Only review the agreed changes."), "gpt-5.6-sol", "ultra"] }]);
    expect(gateway.calls[0]!.args[2]).toContain("$code-review");
    expect(gateway.calls[0]!.args[2]).toContain("$codrive-task");
  });

  it("preserves configured effort across initial, report and scheduled resume turns", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const current = task();
    current.currentExecution!.modelRouting.reasoningEffort = "ultra";
    const currentRequest = request(current);

    await dispatcher.startTurn(currentRequest, "thread_1");
    await dispatcher.requestReport(currentRequest, "thread_1");
    await dispatcher.resumeScheduledTurn(currentRequest, "thread_1", "Continue the original work.");

    expect(gateway.calls.filter(({ method }) => method === "startTurn").map(({ args }) => args.slice(3)))
      .toEqual(Array.from({ length: 3 }, () => ["gpt-5.6-sol", "ultra"]));
  });

  it("starts ordinary task work with its stage guidance", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const currentRequest = request(task());

    const conversation = await dispatcher.attachConversation(currentRequest);
    const turn = await dispatcher.startTurn(currentRequest, conversation.threadId);

    expect({ conversation, turn }).toEqual({
      conversation: { threadId: "thread_1", disposition: "created" },
      turn: { status: "started", turnId: "turn_1" },
    });
    expect(gateway.calls).toEqual([
      {
        method: "startThread",
        args: ["/workspace/game", "Playable loop"],
      },
      {
        method: "startTurn",
        args: [
          "thread_1",
          "/workspace/game",
          "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
          "gpt-5.6-sol",
        ],
      },
    ]);
  });

  it("labels review conversations and loads the available code-review Skill", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway, true);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1",
        reportOpportunityId: "report_opportunity_review_1",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });
    const currentRequest = request(reviewing, {
      workThreadId: "development_thread",
    });

    const conversation = await dispatcher.attachConversation(currentRequest);
    const turn = await dispatcher.startTurn(currentRequest, conversation.threadId);

    expect({ conversation, turn }).toEqual({
      conversation: { threadId: "thread_1", disposition: "created" },
      turn: { status: "started", turnId: "turn_1" },
    });
    expect(gateway.calls).toEqual([
      {
        method: "startThread",
        args: [project.repositoryPath, "[review] Playable loop"],
      },
      {
        method: "startTurn",
        args: [
          "thread_1",
          project.repositoryPath,
          "请使用 $codrive-task 处理任务 task_1 的当前阶段，并加载 $code-review 执行独立审查。",
          "gpt-5.6-sol",
        ],
      },
    ]);
  });

  it("keeps review and follow-up work attached to the project", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1",
        reportOpportunityId: "report_opportunity_review_1",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });
    const followUpWork = task({
      requestedAction: "work",
      currentExecution: {
        attemptId: "rework_1",
        reportOpportunityId: "report_opportunity_rework_1",
        action: "work",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });

    await dispatcher.attachConversation(
      request(reviewing, { workThreadId: "development_thread" }),
    );
    await dispatcher.attachConversation(
      request(followUpWork, { workThreadId: "development_thread" }),
    );

    expect(gateway.calls).toEqual([
      {
        method: "startThread",
        args: [
          project.repositoryPath,
          "[review] Playable loop",
        ],
      },
      {
        method: "resumeThread",
        args: ["development_thread", project.repositoryPath],
      },
    ]);
  });

  it("reuses the saved review conversation for later reviews of the same task", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_2",
        reportOpportunityId: "report_opportunity_review_2",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });

    const conversation = await dispatcher.attachConversation(
      request(reviewing, {
        workThreadId: "development_thread",
        reviewThreadId: "review_thread",
        reviewCount: 1,
      }),
    );

    expect(conversation).toEqual({
      threadId: "review_thread",
      disposition: "resumed",
    });
    expect(gateway.calls).toEqual([
      {
        method: "resumeThread",
        args: ["review_thread", project.repositoryPath],
      },
      {
        method: "setThreadName",
        args: ["review_thread", "[review] Playable loop"],
      },
    ]);
  });

  it("does not share a review conversation between different tasks", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1",
        reportOpportunityId: "report_opportunity_review_1",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });
    const otherTask = task({
      id: "task_2",
      title: "Second loop",
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1_other",
        reportOpportunityId: "report_opportunity_review_1_other",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });

    await dispatcher.attachConversation(
      request(reviewing, { reviewThreadId: "task_1_review", reviewCount: 1 }),
    );
    await dispatcher.attachConversation(request(otherTask));

    expect(gateway.calls).toEqual([
      {
        method: "resumeThread",
        args: ["task_1_review", project.repositoryPath],
      },
      {
        method: "setThreadName",
        args: ["task_1_review", "[review] Playable loop"],
      },
      {
        method: "startThread",
        args: [
          project.repositoryPath,
          "[review] Second loop",
        ],
      },
    ]);
  });

  it("重试绑定原会话时，桌面写入锁保留原线程，其他恢复错误照常返回", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const current = request(task(), { workThreadId: "original", reviewCount: 0 });
    gateway.resumeThread = async () => { throw new Error("thread original already has an active writer"); };
    await expect(dispatcher.attachConversation(current)).resolves.toEqual({
      threadId: "original", disposition: "conversation_active",
    });
    gateway.resumeThread = async () => { throw new Error("App Server request failed (-32600): thread not found"); };
    await expect(dispatcher.attachConversation(current)).rejects.toThrow("thread not found");
  });

  it("reattaches the persisted task thread during interrupted execution recovery", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const currentRequest = request(task());

    await dispatcher.resumeThread(currentRequest, "persisted_thread");

    expect(gateway.calls).toEqual([
      {
        method: "resumeThread",
        args: ["persisted_thread", project.repositoryPath],
      },
    ]);
  });

  it("restores the review title during interrupted execution recovery", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_recovery_1",
        reportOpportunityId: "report_opportunity_review_recovery_1",
        action: "review",
        status: "running",
        startedAt: timestamp,
        modelRouting: modelRouting(),
        threadId: "persisted_review_thread",
        turnId: "interrupted_review_turn",
      },
    });

    await dispatcher.resumeThread(
      request(reviewing),
      "persisted_review_thread",
    );

    expect(gateway.calls).toEqual([
      {
        method: "resumeThread",
        args: ["persisted_review_thread", project.repositoryPath],
      },
      {
        method: "setThreadName",
        args: ["persisted_review_thread", "[review] Playable loop"],
      },
    ]);
  });

  it("starts task and report turns under the project while preserving the task worktree", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const currentRequest = request(task());

    await dispatcher.startTurn(currentRequest, "thread_1");
    await dispatcher.requestReport(currentRequest, "thread_1");

    expect(gateway.calls).toEqual([
      {
        method: "startTurn",
        args: [
          "thread_1",
          project.repositoryPath,
          "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
          "gpt-5.6-sol",
        ],
      },
      {
        method: "startTurn",
        args: [
          "thread_1",
          project.repositoryPath,
          "请使用 $codrive-task 汇报任务 task_1 的当前处理结果。",
          "gpt-5.6-sol",
        ],
      },
    ]);
  });

  it("keeps stage guidance for review and follow-up work", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1",
        reportOpportunityId: "report_opportunity_review_1",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });
    const followUpWork = task({
      requestedAction: "work",
      currentExecution: {
        attemptId: "rework_1",
        reportOpportunityId: "report_opportunity_rework_1",
        action: "work",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });

    await dispatcher.startTurn(request(reviewing), "review_thread");
    await dispatcher.startTurn(request(followUpWork), "development_thread");

    expect(gateway.calls).toEqual([
      {
        method: "startTurn",
        args: [
          "review_thread",
          project.repositoryPath,
          "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
          "gpt-5.6-sol",
        ],
      },
      {
        method: "startTurn",
        args: [
          "development_thread",
          project.repositoryPath,
          "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
          "gpt-5.6-sol",
        ],
      },
    ]);
  });

  it("uses ordinary task guidance for historical maintenance tasks", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway, true);
    const maintenance = task({
      origin: {
        kind: "semantic_atlas_maintenance",
        repositoryPath: "/workspace/game/apps/api",
      },
    });

    await dispatcher.startTurn(request(maintenance), "maintenance_thread");

    expect(gateway.calls[0]?.args[2]).toBe(
      "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
    );
  });

  it("uses ordinary review guidance for historical maintenance tasks", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway, true);
    const maintenanceReview = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_maintenance_1",
        reportOpportunityId: "report_opportunity_review_maintenance_1",
        action: "review",
        status: "pending",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
      origin: {
        kind: "semantic_atlas_maintenance",
        repositoryPath: "/workspace/game/apps/api",
      },
    });

    await dispatcher.startTurn(
      request(maintenanceReview),
      "maintenance_review_thread",
    );

    expect(gateway.calls).toEqual([
      {
        method: "startTurn",
        args: [
          "maintenance_review_thread",
          project.repositoryPath,
          "请使用 $codrive-task 处理任务 task_1 的当前阶段，并加载 $code-review 执行独立审查。",
          "gpt-5.6-sol",
        ],
      },
    ]);
  });

  it("uses the saved AI checkpoint and stable task identity for a scheduled resume", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway, true);
    const reviewing = task({
      status: "reviewing",
      requestedAction: "review",
      currentExecution: {
        attemptId: "review_1",
        reportOpportunityId: "report_opportunity_review_1",
        action: "review",
        status: "waiting_for_resume",
        startedAt: timestamp,
        modelRouting: modelRouting(),
      },
    });

    const turn = await dispatcher.resumeScheduledTurn(
      request(reviewing),
      "thread_1",
      "Inspect build 42, retain the current worktree, and continue the review.",
    );

    expect(turn).toEqual({ status: "started", turnId: "turn_1" });
    expect(gateway.calls).toEqual([
      {
        method: "startTurn",
        args: [
          "thread_1",
          project.repositoryPath,
          expect.stringContaining("任务 task_1"),
          "gpt-5.6-sol",
        ],
      },
    ]);
    const prompt = String(gateway.calls[0]!.args[2]);
    expect(prompt).toContain("$codrive-task");
    expect(prompt).toContain("$code-review");
    expect(prompt).toContain(
      "Inspect build 42, retain the current worktree, and continue the review.",
    );
  });

  it("leaves task and report messages pending while the conversation is active", async () => {
    const gateway = new RecordingGateway();
    gateway.threadActive = true;
    const dispatcher = createDispatcher(gateway);
    const currentRequest = request(
      task({
        currentExecution: {
          attemptId: "attempt_2",
          reportOpportunityId: "report_opportunity_attempt_2",
          action: "work",
          status: "pending",
          startedAt: timestamp,
          modelRouting: modelRouting(),
          threadId: "thread_1",
        },
      }),
      { workThreadId: "thread_1" },
    );

    const taskTurn = await dispatcher.startTurn(currentRequest, "thread_1");
    const reportTurn = await dispatcher.requestReport(currentRequest, "thread_1");

    expect(taskTurn).toEqual({ status: "conversation_active" });
    expect(reportTurn).toEqual({ status: "conversation_active" });
    expect(gateway.calls).toEqual([]);
  });

  it("interrupts the active App Server turn when a task is cancelled", async () => {
    const gateway = new RecordingGateway();
    const dispatcher = createDispatcher(gateway);
    const active = task({
      currentExecution: {
        attemptId: "attempt_1",
        reportOpportunityId: "report_opportunity_attempt_1",
        action: "work",
        status: "running",
        startedAt: timestamp,
        modelRouting: modelRouting(),
        threadId: "thread_1",
        turnId: "turn_1",
      },
    });

    await dispatcher.interrupt(request(active));

    expect(gateway.calls).toEqual([
      { method: "interruptTurn", args: ["thread_1", "turn_1"] },
    ]);
  });
});
