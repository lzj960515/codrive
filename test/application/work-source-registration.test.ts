import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WorkflowEngine } from "../../src/application/workflow-engine.js";
import { ProjectStore } from "../../src/infrastructure/project-store.js";
import { createHttpServer } from "../../src/interfaces/http/server.js";
import {
  RecordingProjectExecutor,
  RecordingTaskDispatcher,
  TestRepositoryPathResolver,
  testModels,
} from "../support/recording-executors.js";

const source = { kind: "slack" as const, requestId: "event_login_failure" };
const replyTarget = {
  kind: "slack" as const,
  teamId: "T_owner",
  channelId: "C_project",
  threadTs: "1762141200.000001",
};

describe("external work registration", () => {
  let directory: string;
  let repositoryPath: string;
  let store: ProjectStore;
  let projectExecutor: RecordingProjectExecutor;
  let taskDispatcher: RecordingTaskDispatcher;
  let workflow: WorkflowEngine;
  let server: ReturnType<typeof createHttpServer>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "codrive-work-source-"));
    repositoryPath = join(directory, "repository");
    await mkdir(join(repositoryPath, "docs/tasks"), { recursive: true });
    store = new ProjectStore(join(directory, "state"));
    projectExecutor = new RecordingProjectExecutor();
    taskDispatcher = new RecordingTaskDispatcher();
    workflow = new WorkflowEngine(
      store,
      taskDispatcher,
      { maxConcurrentTasks: 2, models: testModels },
      new TestRepositoryPathResolver(),
      projectExecutor,
    );
    server = createHttpServer({
      store,
      workflow,
      accessToken: "test-token",
      settingsService: {
        readInspectionSchedule: async () => null,
        updateInspectionSchedule: async () => { throw new Error("Unexpected schedule change"); },
        read: async () => ({}),
        update: async () => ({}),
        readProject: async () => ({}),
        updateProject: async () => ({}),
      },
    });
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });

  function projectInput() {
    return {
      name: "登录服务",
      repositoryPath,
      defaultBranch: "main",
      productDocument: "# 登录服务\n\n既有用户可以正常登录。\n",
      tasks: [],
    };
  }

  async function taskInput(name: string) {
    const taskDocumentPath = `docs/tasks/${name}.md`;
    await writeFile(join(repositoryPath, taskDocumentPath), `# ${name}\n\n核实观察到的故障并恢复既有能力。\n`);
    return { title: name, taskDocumentPath, source, replyTarget };
  }

  async function command(payload: Record<string, unknown>) {
    return server.inject({
      method: "POST",
      url: "/api/commands",
      headers: { "x-codrive-token": "test-token" },
      payload,
    });
  }

  it("仅更新本项目的业务勾选，保留说明、日报和其他编辑", async () => {
    const { project } = await workflow.registerProject(projectInput());
    const url = "/api/projects/" + project.id + "/inspection-scope";
    const headers = { "x-codrive-token": "test-token" };
    const read = async () => (await server.inject({ url, headers })).json().scope;
    const save = (revision: string, selected: string[]) =>
      server.inject({ method: "PUT", url, headers, payload: { revision, selected } });
    expect(await read()).toBeNull();
    const file = join(repositoryPath, "docs", "inspection-scope.md");
    const original = "# 范围\r\n\r\n## 分析\r\n- [x] **帖子** 评论和互动\r\n- [ ] **短片** 视频生成\r\n";
    await writeFile(file, original);
    const initial = await read();
    expect(initial.items.map((i: { enabled: boolean }) => i.enabled)).toEqual([true, false]);
    expect((await save(initial.revision, ["其他"])).statusCode).toBe(409);
    expect((await save(initial.revision, ["短片"])).statusCode).toBe(200);
    expect(await readFile(file, "utf8")).toBe(original.replace("[ ]", "[x]").replace("[x]", "[ ]"));
    expect((await save(initial.revision, [])).statusCode).toBe(409);
    const current = await read();
    expect(current.items.map((i: { enabled: boolean }) => i.enabled)).toEqual([false, true]);
    expect((await save(current.revision, [])).statusCode).toBe(200);
    expect((await read()).items.every((i: { enabled: boolean }) => !i.enabled)).toBe(true);
    expect(await store.readInspection(project.id)).toEqual({ dates: [], report: null });
    expect(taskDispatcher.started).toHaveLength(0);
  });

  it("项目清单指向仓库外的文件时拒绝读写", async () => {
    const { project } = await workflow.registerProject(projectInput());
    const file = join(directory, "elsewhere.md");
    await writeFile(file, "## 外部\n- [x] **其他** 说明");
    await symlink(file, join(repositoryPath, "docs", "inspection-scope.md"));
    const response = await server.inject({
      url: "/api/projects/" + project.id + "/inspection-scope",
      headers: { "x-codrive-token": "test-token" },
    });
    expect(response.statusCode).toBe(409);
  });

  it("registers independent daily investigations without Slack, even for the same symptom", async () => {
    const { project } = await workflow.registerProject(projectInput());
    const projectId = project.id;
    const record = (date: string, markdown: string, tasks: object[] = []) =>
      command({ type: "project.record_inspection", payload: { projectId, date, markdown, tasks } });
    const read = (query = "") => server.inject({
      url: "/api/projects/" + projectId + "/inspections" + query,
      headers: { "x-codrive-token": "test-token" },
    });
    expect((await read()).json()).toEqual({ dates: [], report: null });
    const quiet = await record("2026-12-21", "周五至周日未发现异常。");
    expect(quiet.statusCode).toBe(200);
    expect(quiet.json().taskIds).toEqual([]);
    expect(projectExecutor.started).toHaveLength(0);
    const { title, taskDocumentPath } = await taskInput("店铺无法登录");
    const business = "注册登录与团队访问";
    const submit = () => record("2026-12-22", "登录回调超时。", [{ title, taskDocumentPath, business }]);
    const [first, retry] = await Promise.all([submit(), submit()]);
    expect(first.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    const [id] = first.json().taskIds;
    expect((await store.getProject(projectId))?.tasks).toMatchObject([
      { id, source: { kind: "inspection", requestId: "2026-12-22", business } },
    ]);
    expect((await store.findTask(id))!.task.replyTarget).toBeUndefined();
    const next = await taskInput("第二天登录失败");
    const repeated = await record("2026-12-23", "登录回调超时。", [{ title, taskDocumentPath: next.taskDocumentPath }]);
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().taskIds).toHaveLength(1);
    expect(repeated.json().taskIds).not.toContain(id);
    expect((await read()).json()).toEqual({
      dates: ["2026-12-23", "2026-12-22", "2026-12-21"], report: repeated.json(),
    });
    expect((await read("?date=2026-12-21")).json().report).toEqual(quiet.json());
    const restored = new ProjectStore(store.stateDirectory);
    expect(await restored.readInspection(projectId, "2026-12-22")).toEqual({
      dates: ["2026-12-23", "2026-12-22", "2026-12-21"], report: first.json(),
    });
    expect((await restored.findTask(id))?.task.source).toMatchObject({ business });
    const board = await server.inject({
      url: "/api/board/projects/" + projectId, headers: { "x-codrive-token": "test-token" },
    });
    const rows = board.json().tasks;
    expect(rows).toHaveLength(2);
    expect(rows.find((row: { id: string }) => row.id === id)).toMatchObject({ title, business });
    expect(rows.find((row: { id: string }) => row.id !== id)).not.toHaveProperty("business");
  });

  it("starts the next investigation when a decision frees a slot, without asking planning to choose", async () => {
    const { project } = await workflow.registerProject(projectInput());
    const tasks = await Promise.all(["订单", "报表", "汇率"].map(async (title) => ({
      title, taskDocumentPath: (await taskInput(title)).taskDocumentPath,
    })));
    const result = await command({ type: "project.record_inspection", payload: {
      projectId: project.id, date: "2026-12-21", markdown: "三项待调查", tasks,
    } });
    const [first, , third] = result.json().taskIds;
    expect(taskDispatcher.started).toHaveLength(2);
    const execution = (await store.findTask(first))!.task.currentExecution!;
    await workflow.submitReport({
      taskId: first, attemptId: execution.attemptId, reportOpportunityId: execution.reportOpportunityId,
      outcome: "needs_input", summary: "订单未同步", question: "是否修复？",
    });
    await workflow.completeTurn(first, execution.attemptId, execution.turnId!);
    expect((await store.findTask(third))?.task.status).toBe("working");
    expect(projectExecutor.started).toHaveLength(0);
  });

  it("registers a project without inventing development work", async () => {
    const response = await command({ type: "project.register", payload: projectInput() });
    expect(response.statusCode).toBe(200);

    const [snapshot] = await store.listProjects();
    expect(snapshot).toMatchObject({
      project: { name: "登录服务", status: "idle", requestedAction: null },
      tasks: [],
      milestones: [],
    });
    expect(projectExecutor.started).toHaveLength(0);
    expect(taskDispatcher.started).toHaveLength(0);
    expect(await store.readProductDocument(snapshot!.project.id)).toContain("既有用户可以正常登录");
  });

  it("persists the report destination before the first dispatch and exposes it after restart", async () => {
    const created = await workflow.registerProject(projectInput());
    const input = await taskInput("调查登录失败");
    projectExecutor.beforeStartTurn = async (project) => {
      expect((await store.getProject(project.id))!.tasks[0]).toMatchObject({ source, replyTarget });
    };
    const response = await command({
      type: "project.add_work",
      payload: { projectId: created.project.id, decisionSummary: "按观察事实调查故障", tasks: [input] },
    });
    expect(response.statusCode).toBe(200);
    const selected = (await store.getProject(created.project.id))!;
    const execution = selected.project.currentExecution!;
    taskDispatcher.beforeStartTurn = async (request) => {
      expect((await store.findTask(request.task.id))!.task).toMatchObject({ source, replyTarget });
    };
    await workflow.submitProjectReport({
      projectId: created.project.id,
      attemptId: execution.attemptId,
      reportOpportunityId: execution.reportOpportunityId,
      outcome: "selected",
      summary: "开始调查故障",
      taskIds: [selected.tasks[0]!.id],
    });
    await workflow.completeProjectTurn(created.project.id, execution.attemptId, execution.turnId!);
    expect(taskDispatcher.started).toHaveLength(1);

    const taskId = selected.tasks[0]!.id;
    await rm(store.taskPath(created.project.id, taskId));
    const restarted = new ProjectStore(store.stateDirectory);
    await restarted.initialize();
    expect((await restarted.findTask(taskId))!.task).toMatchObject({ source, replyTarget });
    const context = await server.inject({
      url: `/api/contexts/tasks/${taskId}`,
      headers: { "x-codrive-token": "test-token" },
    });
    expect(context.statusCode).toBe(200);
    expect(context.json()).toMatchObject({ source, replyTarget });
    const detail = await server.inject({
      url: `/api/tasks/${taskId}`,
      headers: { "x-codrive-token": "test-token" },
    });
    expect(detail.json().task).toMatchObject({ source, replyTarget });
  });

  it("reuses one multi-task batch when the same source request is retried concurrently", async () => {
    const created = await workflow.registerProject(projectInput());
    const inputs = [await taskInput("调查登录失败"), await taskInput("验证已有用户登录")];
    const [first, repeated] = await Promise.all([
      workflow.addProjectWork(created.project.id, inputs, "调查已报告故障"),
      workflow.addProjectWork(created.project.id, inputs, "调查已报告故障"),
    ]);
    expect(repeated.tasks.map(({ id }) => id)).toEqual(first.tasks.map(({ id }) => id));
    expect(repeated.tasks).toHaveLength(2);
    expect(repeated.project.planning.revision).toBe(first.project.planning.revision);
    expect((await store.getProject(created.project.id))!.tasks).toHaveLength(2);
  });

  it("rejects reusing a source request for a different reply destination", async () => {
    const created = await workflow.registerProject(projectInput());
    const input = await taskInput("调查登录失败");
    await workflow.addProjectWork(created.project.id, [input], "调查已报告故障");
    await expect(workflow.addProjectWork(created.project.id, [{
      ...input,
      replyTarget: { ...replyTarget, channelId: "C_another_project" },
    }], "重试同一请求")).rejects.toThrow(/source|request|registered/i);
    const snapshot = (await store.getProject(created.project.id))!;
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.tasks[0]).toMatchObject({ source, replyTarget });
  });

  it.each(["C_project", "G_private_project"])("rejects a channel destination without its root message: %s", async (channelId) => {
    const created = await workflow.registerProject(projectInput());
    const input = await taskInput("调查登录失败");
    const response = await command({
      type: "project.add_work",
      payload: {
        projectId: created.project.id, decisionSummary: "调查已报告故障",
        tasks: [{ ...input, replyTarget: { kind: "slack", teamId: "T_owner", channelId } }],
      },
    });
    expect(response.statusCode).toBe(409);
    expect((await store.getProject(created.project.id))!.tasks).toEqual([]);
    expect(projectExecutor.started).toHaveLength(0);
    expect(taskDispatcher.started).toHaveLength(0);
  });

  it("accepts a direct message destination without creating a reply thread", async () => {
    const created = await workflow.registerProject(projectInput());
    const input = await taskInput("调查登录失败");
    const directMessage = { kind: "slack", teamId: "T_owner", channelId: "D_owner" };
    const response = await command({
      type: "project.add_work",
      payload: {
        projectId: created.project.id, decisionSummary: "调查私信报告的故障",
        tasks: [{ ...input, replyTarget: directMessage }],
      },
    });
    expect(response.statusCode).toBe(200);
    const [registered] = (await store.getProject(created.project.id))!.tasks;
    expect(registered).toMatchObject({ source, replyTarget: directMessage });
    expect(registered!.replyTarget).not.toHaveProperty("threadTs");
  });

  it("requires source and reply destination together while preserving ordinary tasks", async () => {
    const created = await workflow.registerProject(projectInput());
    const input = await taskInput("调查登录失败");
    const { replyTarget: _replyTarget, ...missingDestination } = input;
    const { source: _source, ...missingSource } = input;
    await expect(store.addTasks(created.project.id, [missingDestination])).rejects.toThrow(/source|reply|destination/i);
    await expect(store.addTasks(created.project.id, [missingSource])).rejects.toThrow(/source|reply|destination/i);
    const { source: _unusedSource, replyTarget: _unusedDestination, ...ordinary } = input;
    const [task] = await store.addTasks(created.project.id, [ordinary]);
    expect(task).not.toHaveProperty("source");
    expect(task).not.toHaveProperty("replyTarget");
    expect((await store.findTask(task!.id))!.task.id).toBe(task!.id);
  });
});
