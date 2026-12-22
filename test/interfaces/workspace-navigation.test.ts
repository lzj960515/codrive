// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace, type Workspace, type WorkspaceOptions } from "../../web/useWorkspace";

const socket = new EventEmitter();
const read = vi.fn<(path: string) => Promise<unknown>>();
vi.mock("../../web/shared", () => ({ token: "test", api: (path: string) => read(path) }));
vi.mock("socket.io-client", () => ({
  io: () =>
    Object.assign(socket, {
      connected: true,
      connect() {
        socket.emit("connect");
      },
      disconnect() {
        socket.removeAllListeners();
      },
      timeout() {
        return { emitWithAck: async () => ({ ok: true }) };
      },
    }),
}));

const first = { id: "a", name: "巡检", archivedAt: null };
const second = { id: "b", name: "另一个项目", archivedAt: null };
const archived = { id: "old", name: "已归档产品", archivedAt: "2026-09-15T00:00:00Z" };
const task = { id: "t", projectId: "a", title: "订单超时" };
const row = (project: { id: string }) => ({ project, taskCount: 1, milestoneCount: 0 });
const routes = () =>
  new Map<string, unknown>([
    ["/api/system", { version: { currentVersion: "0.19.0" } }],
    ["/api/board/summary", { projects: [row(first), row(second)], archived: [row(archived)] }],
    ["/api/board/projects/a", { project: first, tasks: [task], milestones: [] }],
    ["/api/board/projects/b", { project: second, tasks: [], milestones: [] }],
    ["/api/board/projects/old", { project: archived, tasks: [], milestones: [{ id: "goal" }] }],
    ["/api/tasks/t", { task, taskDocumentContent: "订单的业务背景", activities: [] }],
    ["/api/projects/a", { project: first, tasks: [task], milestones: [], productDocument: "# 产品" }],
    ["/api/projects/a/settings", { settings: { source: "global" } }],
  ]);

let replies: ReturnType<typeof routes>;
let root: Root;
let view: Workspace;
let selection: WorkspaceOptions;
function Board() {
  view = useWorkspace(selection);
  return null;
}
async function open(change: Partial<WorkspaceOptions> = {}) {
  selection = { ...selection, ...change };
  await act(async () => root.render(createElement(Board)));
}
const calls = () => read.mock.calls.map(([path]) => path);
const flush = async () =>
  act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  selection = { route: "board", projectId: "a", taskId: null, onSelectProject: vi.fn() };
  replies = routes();
  read.mockReset().mockImplementation(async (path) => {
    if (!replies.has(path)) throw new Error("Unexpected read " + path);
    return replies.get(path);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("工作台分层加载", () => {
  it("未选择项目时只加载目录，由路由接手首个活动项目", async () => {
    await open({ projectId: null });
    expect(selection.onSelectProject).toHaveBeenCalledWith("a");
    expect(calls().sort()).toEqual(["/api/board/summary", "/api/system"]);
    await open({ projectId: "a" });
    expect(view.snapshot?.project.name).toBe("巡检");
  });

  it("启动仅读取目录和当前项目，点开任务后才取正文，重连只补读可见内容", async () => {
    await open();
    expect(calls().sort()).toEqual(["/api/board/projects/a", "/api/board/summary", "/api/system"]);
    expect(view.projects.map((item) => item.project.name)).toEqual(["巡检", "另一个项目"]);
    expect(view.archived[0]?.project.name).toBe("已归档产品");
    expect(view.detail).toBeNull();
    read.mockClear();
    await open({ taskId: "t" });
    expect(calls()).toEqual(["/api/tasks/t"]);
    expect(view.detail?.taskDocumentContent).toBe("订单的业务背景");
    read.mockClear();
    await act(async () => {
      socket.emit("disconnect");
      socket.emit("connect");
    });
    expect(calls().sort()).toEqual([
      "/api/board/projects/a",
      "/api/board/summary",
      "/api/system",
      "/api/tasks/t",
    ]);
    expect(view.connectionRevision).toBe(1);
  });

  it("合并连续信号，保留未变化的详情，同日新报告单独更新", async () => {
    await open({ taskId: "t" });
    const detail = view.detail;
    const rev = view.inspectionRevision;
    replies.set("/api/board/projects/a", {
      project: { ...first, displayStatus: "active" },
      tasks: [task, { ...task, id: "new" }],
      milestones: [],
    });
    read.mockClear();
    for (let i = 0; i < 5; i++) {
      socket.emit("project:changed", { projectId: "a" });
      socket.emit("task:changed", { taskId: "someone-else" });
    }
    await flush();
    expect(calls()).toEqual(["/api/board/projects/a"]);
    expect(view.detail).toBe(detail);
    expect(view.projects[0]?.taskCount).toBe(2);
    expect(view.projects[0]?.project.displayStatus).toBe("active");
    expect(view.inspectionRevision).toBe(rev);
    await act(async () => {
      socket.emit("project:changed", { projectId: "a", inspectionDate: "2026-12-22" });
    });
    await flush();
    expect(view.inspectionRevision).toBeGreaterThan(rev);
    await open({ projectId: "b", taskId: null });
    expect(view.projects[0]?.taskCount).toBe(2);
  });

  it("切换后丢弃较迟返回的任务，短暂读取失败时保留已显示的项目", async () => {
    let finish!: (body: unknown) => void;
    replies.set(
      "/api/tasks/t",
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await open({ taskId: "t" });
    const staleRefresh = view.refreshProject;
    await open({ projectId: "b", taskId: null });
    read.mockClear();
    await act(async () => staleRefresh());
    expect(calls()).toEqual([]);
    await act(async () => {
      finish({ task });
    });
    expect(view.snapshot?.project.id).toBe("b");
    expect(view.detail).toBeNull();
    replies.delete("/api/board/projects/b");
    await act(async () => view.refreshProject());
    expect(view.error).toContain("Unexpected read");
    expect(view.snapshot?.project.id).toBe("b");
  });

  it("可直接打开归档项目；当前项目被归档后选中下一个活动项目", async () => {
    await open({ projectId: "old" });
    expect(view.snapshot?.milestones[0]?.id).toBe("goal");
    await open({ projectId: "a" });
    replies.set("/api/board/summary", { projects: [row(second)], archived: [row(archived), row(first)] });
    await act(async () => view.refreshProjects());
    expect(selection.onSelectProject).toHaveBeenCalledWith("b");
  });

  it("设置页与项目资料页各自读取所需内容", async () => {
    await open({ route: "settings", projectId: null });
    expect(calls().sort()).toEqual(["/api/board/summary", "/api/system"]);
    read.mockClear();
    await open({ route: "project", projectId: "a" });
    expect(calls().sort()).toEqual(["/api/projects/a", "/api/projects/a/settings"]);
    expect(view.product?.productDocument).toBe("# 产品");
    await open({ projectId: "deleted" });
    expect(view.loading).toBe(false);
    expect(view.error).toContain("项目不存在");
  });

  it("只显示当前任务执行回合的活动，切换或断开时清空", async () => {
    const execution = { action: "work", attemptId: "a1", threadId: "thread", turnId: "turn" };
    replies.set("/api/tasks/t", { task: { ...task, currentExecution: execution }, activities: [] });
    await open({ taskId: "t" });
    const current = { ...execution, taskId: "t", projectId: "a", label: "执行测试" };
    const publish = (activity: unknown) =>
      act(async () => {
        socket.emit("task:activity", { taskId: "t", activity });
      });
    await publish({ ...current, turnId: "old" });
    expect(view.activity).toBeNull();
    await publish(current);
    expect(view.activity?.label).toBe("执行测试");
    await act(async () => {
      socket.emit("disconnect");
    });
    expect(view.activity).toBeNull();
    expect(view.online).toBe(false);
  });
});
