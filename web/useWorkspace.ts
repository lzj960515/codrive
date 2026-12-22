import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import type { SystemSettingsService } from "../src/application/system-settings-service";
import type { SystemUpdateService } from "../src/application/system-update-service";
import type { ExecutionActivitySignal, ExecutionActivityUpdate } from "../src/domain/execution-activity";
import type { createBoardSummary, createBoardView } from "../src/interfaces/http/board-view";
import type { createProjectDetailView } from "../src/interfaces/http/project-detail-view";
import type { createTaskDetailView } from "../src/interfaces/http/task-detail-view";
import {
  createRealtimeWatchCoordinator,
  type DesiredRealtimeWatches,
  type RealtimeWatchCoordinator,
} from "../src/interfaces/http/board-realtime-client";
import { api, token } from "./shared";

type Directory = ReturnType<typeof createBoardSummary>;
export type ProjectRow = Directory["projects"][number];
export type Snapshot = ReturnType<typeof createBoardView>[number];
export type Detail = Awaited<ReturnType<typeof createTaskDetailView>> & {
  taskDocumentContent?: string | null;
  taskDocumentError?: string | null;
};
export type Product = ReturnType<typeof createProjectDetailView>;
export type ProjectSettings = Awaited<ReturnType<SystemSettingsService["readProject"]>>;
export type System = Awaited<ReturnType<SystemUpdateService["read"]>>;
export interface WorkspaceOptions {
  route: "board" | "project" | "settings";
  projectId: string | null;
  taskId: string | null;
  onSelectProject: (id: string | null) => void;
}
export type Workspace = ReturnType<typeof useWorkspace>;

type Resource<T> = { path: string; data: T | null; error: string | null };
type Watch = { current: Promise<void> };

function useResource<T>(path: string | null, revision: number, watch?: Watch) {
  const [result, setResult] = useState<Resource<T>>();
  const pending = useRef<AbortController | null>(null);
  const scope = useRef(path);
  const timer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    scope.current = path;
    return () => {
      scope.current = null;
    };
  }, [path]);

  const refresh = useCallback(async () => {
    if (!path || path !== scope.current) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      // 先订阅、后读取，避免在 HTTP 响应与房间生效之间遗漏更新。
      if (watch) await watch.current;
      if (request.signal.aborted) return;
      const data = await api<T>(path, { signal: request.signal });
      if (!request.signal.aborted) {
        setResult((old) =>
          old?.path === path && !old.error && JSON.stringify(old.data) === JSON.stringify(data)
            ? old
            : { path, data, error: null }
        );
      }
    } catch (cause) {
      if (request.signal.aborted) return;
      const error = cause instanceof Error ? cause.message : "读取失败，请重试。";
      setResult((old) => ({ path, data: old?.path === path ? old.data : null, error }));
    }
  }, [path, watch]);

  useEffect(() => {
    void refresh();
    return () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      pending.current?.abort();
    };
  }, [refresh, revision]);

  function invalidate() {
    // 一次工作流动作会产生多条事件，同一范围合并读取。
    if (timer.current === undefined) timer.current = window.setTimeout(refresh, 80);
  }
  const update = useCallback(
    (apply: (value: T) => T) => {
      setResult((old) => {
        if (!old?.data || old.path !== path) return old;
        const data = apply(old.data);
        return data === old.data ? old : { ...old, data };
      });
    },
    [path]
  );

  const visible = result?.path === path ? result : null;
  return { data: visible?.data ?? null, error: visible?.error ?? null, refresh, invalidate, update };
}

// 已打开的项目收到独立更新后，侧栏沿用最近一次的状态和数量，无需重读整个目录。
function updateProjectRow(directory: Directory, view: Snapshot | Product): Directory {
  const { project, tasks, milestones } = view;
  const key = project.archivedAt ? "archived" : "projects";
  const rows = directory[key];
  const item = rows.find((row) => row.project.id === project.id);
  if (!item) return directory;
  const { id, name, status, scheduling, displayStatus, archivedAt, updatedAt } = project;
  const next: ProjectRow = {
    project: { id, name, status, scheduling, displayStatus, archivedAt, updatedAt },
    taskCount: tasks.length,
    milestoneCount: milestones.length,
  };
  if (JSON.stringify(item) === JSON.stringify(next)) return directory;
  return { ...directory, [key]: rows.map((row) => (row === item ? next : row)) };
}

export function useWorkspace({ route, projectId, taskId, onSelectProject }: WorkspaceOptions) {
  const [online, setOnline] = useState(true);
  const [connection, setConnection] = useState(-1);
  const [inspectionRevision, setInspectionRevision] = useState(0);
  const [signal, setSignal] = useState<ExecutionActivitySignal | null>(null);
  const desired = useRef<DesiredRealtimeWatches>({ projectId: null, taskId: null });
  const coordinator = useRef<RealtimeWatchCoordinator | null>(null);
  const watch = useRef(Promise.resolve());
  const [watchError, setWatchError] = useState<string | null>(null);

  const directory = useResource<Directory>(connection >= 0 ? "/api/board/summary" : null, connection);
  const runtime = useResource<System>(connection >= 0 ? "/api/system" : null, connection);
  const projects = directory.data?.projects ?? [];
  const archived = directory.data?.archived ?? [];
  const active = projects.some((row) => row.project.id === projectId);
  const known = active || archived.some((row) => row.project.id === projectId);
  const selected = route !== "settings" && projectId && known ? projectId : null;
  const select = useEffectEvent(onSelectProject);
  const previousActive = useRef<string | null>(null);
  useEffect(() => {
    if (!directory.data || route !== "board") return;
    const justArchived = previousActive.current === projectId && projectId && !active;
    previousActive.current = active ? projectId : null;
    if (!known || justArchived) {
      const next = projects[0]?.project.id ?? null;
      if (next !== projectId) select(next);
    }
  }, [route, directory.data, active, known, projectId]);

  const board = useResource<Snapshot>(
    route === "board" && selected ? "/api/board/projects/" + encodeURIComponent(selected) : null,
    connection,
    watch
  );
  const projectPath =
    route === "project" && selected ? "/api/projects/" + encodeURIComponent(selected) : null;
  const product = useResource<Product>(projectPath, connection, watch);
  const settings = useResource<ProjectSettings>(projectPath && projectPath + "/settings", connection, watch);
  const openTask = taskId && board.data?.tasks.some((task) => task.id === taskId) ? taskId : null;
  const task = useResource<Detail>(
    openTask ? "/api/tasks/" + encodeURIComponent(openTask) : null,
    connection,
    watch
  );
  const view = board.data ?? product.data;
  useEffect(() => {
    if (view) directory.update((data) => updateProjectRow(data, view));
  }, [view, directory.update]);

  const refreshProject = useCallback(async () => {
    await Promise.all([board.refresh(), product.refresh(), settings.refresh()]);
  }, [board.refresh, product.refresh, settings.refresh]);

  useLayoutEffect(() => {
    desired.current = { projectId: selected, taskId: openTask };
    if (!coordinator.current || connection < 0) return;
    const sync = coordinator.current.sync().then(
      () => {
        if (watch.current === sync) setWatchError(null);
      },
      () => {
        if (watch.current === sync) setWatchError("实时连接异常，请重新打开页面。");
      }
    );
    watch.current = sync;
  }, [selected, openTask, connection]);

  const projectChanged = useEffectEvent((event: { projectId: string; inspectionDate?: string }) => {
    if (event.projectId !== selected) return;
    if (event.inspectionDate) setInspectionRevision((revision) => revision + 1);
    if (route === "board") board.invalidate();
    else {
      product.invalidate();
      settings.invalidate();
    }
  });
  const taskChanged = useEffectEvent((event: { taskId: string }) => {
    if (event.taskId === openTask) task.invalidate();
  });
  const projectsChanged = useEffectEvent(() => directory.invalidate());
  const systemChanged = useEffectEvent(() => runtime.invalidate());

  useEffect(() => {
    const socket = io({ auth: { token }, autoConnect: false });
    const watches = createRealtimeWatchCoordinator({
      isConnected: () => socket.connected,
      readDesiredWatches: () => desired.current,
      request: async (event, payload) => {
        const result = await socket.timeout(2000).emitWithAck(event, payload);
        if (!result?.ok) throw new Error(result?.error || "订阅失败");
        if (event === "watch:task" && "taskId" in payload && payload.taskId === desired.current.taskId) {
          setSignal(result.activity ?? null);
        }
      },
    });
    coordinator.current = watches;
    let connected = false;
    socket.on("connect", () => {
      watches.reset();
      setOnline(true);
      if (connected) setInspectionRevision((revision) => revision + 1);
      connected = true;
      setConnection((revision) => revision + 1);
    });
    socket.on("disconnect", () => {
      setOnline(false);
      setSignal(null);
    });
    socket.on("connect_error", () => {
      setOnline(false);
      setConnection((revision) => Math.max(0, revision));
    });
    socket.on("projects:changed", projectsChanged);
    socket.on("project:changed", projectChanged);
    socket.on("task:changed", taskChanged);
    socket.on("system:changed", systemChanged);
    socket.on("task:activity", (event: ExecutionActivityUpdate) => {
      if (event.taskId === desired.current.taskId) setSignal(event.activity);
    });
    socket.connect();
    return () => {
      coordinator.current = null;
      watches.reset();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, []);

  const execution = task.data?.task.currentExecution;
  const activity =
    signal &&
    execution &&
    signal.projectId === selected &&
    signal.taskId === openTask &&
    signal.action === execution.action &&
    signal.attemptId === execution.attemptId &&
    signal.threadId === execution.threadId &&
    signal.turnId === execution.turnId
      ? signal
      : null;
  const missingProject =
    route === "project" && directory.data && !known ? "项目不存在，请从目录重新选择。" : null;
  const error =
    directory.error ||
    missingProject ||
    board.error ||
    product.error ||
    settings.error ||
    task.error ||
    watchError ||
    runtime.error;
  const loading =
    !error &&
    (!directory.data ||
      (route === "board" && (known || projects.length > 0) && !board.data) ||
      (route === "project" && (!product.data || !settings.data)) ||
      Boolean(openTask && !task.data));
  return {
    projects,
    archived,
    snapshot: board.data,
    detail: task.data,
    product: product.data,
    projectSettings: settings.data,
    activity,
    system: runtime.data,
    online,
    error,
    loading,
    inspectionRevision,
    connectionRevision: Math.max(0, connection),
    refreshProjects: directory.refresh,
    refreshProject,
    refreshTask: task.refresh,
    refreshSystem: runtime.refresh,
  };
}
