import { createRoot } from "react-dom/client";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CalendarCheck2,
  ChevronDown,
  CirclePause,
  CirclePlay,
  FolderOpen,
  FolderKanban,
  GripVertical,
  Info,
  Layers,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings2,
  Target,
  X,
} from "lucide-react";
import {
  projectOrderStorageKey,
  reconcileProjectOrder,
  moveProjectInOrder,
} from "../src/interfaces/http/project-ordering";
import { taskBoardLayout, taskBoardColumn } from "../src/interfaces/http/task-board-layout";
import {
  sortTerminalTasks,
  type TerminalTaskSortDirection,
} from "../src/interfaces/http/task-terminal-ordering";
import { label, formatTime, command, Decision } from "./shared";
import { useWorkspace, type ProjectRow, type Snapshot, type Workspace } from "./useWorkspace";
import { SystemUpdate, ProjectInfo, Settings } from "./settings";
import { TaskPanel, MilestonePanel, Milestones } from "./details";
import "./base.css";
import "./inspections.css";

const Inspections = lazy(() => import("./inspections"));
const path = location.pathname;
const route = path === "/settings" ? "settings" : path.startsWith("/projects/") ? "project" : "board";
const projectPath = (id: string) => "/projects/" + encodeURIComponent(id);
const tabs = [
  ["tasks", "任务", Layers],
  ["inspections", "巡检", CalendarCheck2],
  ["milestones", "里程碑", Target],
] as const;
type Tab = typeof tabs[number][0];
type Filters = {
  project: string | null;
  tab: Tab;
  task: string | null;
  milestone: string | null;
  scope: string;
  status: "all" | "active" | "done";
  item: string | null;
  date: string | null;
};
function initialFilters(): Filters {
  const q = new URLSearchParams(location.search);
  const status = q.get("status");
  return {
    project: route === "project" ? decodeURIComponent(path.slice("/projects/".length)) : q.get("project"),
    tab: tabs.find(([t]) => t === q.get("tab"))?.[0] ?? "tasks",
    task: q.get("task"),
    milestone: q.get("milestone"),
    scope: q.get("scope") || "all",
    status: status === "active" || status === "done" ? status : "all",
    date: q.get("date"),
    item: q.get("item"),
  };
}
function query(filters: Filters) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (
      !value ||
      (key === "tab" && value === "tasks") ||
      ((key === "scope" || key === "status") && value === "all")
    )
      continue;
    if ((key === "item" || key === "date") && filters.tab !== "inspections") continue;
    q.set(key, value);
  }
  return q.size ? "?" + q.toString() : "";
}

function Sidebar({
  workspace: w,
  current,
  choose,
  archive,
  close,
}: {
  workspace: Workspace;
  current: string | null;
  choose: (id: string) => void;
  archive: (row: ProjectRow) => void;
  close: () => void;
}) {
  const [order, setOrder] = useState<unknown>(() => {
    try {
      return JSON.parse(localStorage.getItem(projectOrderStorageKey) || "[]");
    } catch {
      return [];
    }
  });
  const ids = reconcileProjectOrder(
    w.projects.map((row) => row.project.id),
    order
  );
  const [drag, setDrag] = useState("");
  const [hover, setHover] = useState("");
  const [archives, setArchives] = useState<boolean>();
  const position = (e: DragEvent<HTMLElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return e.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
  };
  function move(from: string, to: string, where: "before" | "after") {
    const next = moveProjectInOrder(ids, from, to, where);
    setOrder(next);
    try {
      localStorage.setItem(projectOrderStorageKey, JSON.stringify(next));
    } catch {}
    setHover("");
    setDrag("");
  }
  const isArchive = w.archived.some((row) => row.project.id === current);
  return (
    <aside className="sidebar" id="project-sidebar" aria-label="项目导航">
      <div className="brand">
        <span>
          <FolderKanban />
        </span>
        Codrive
        <button className="icon-btn mobile-only" onClick={close} aria-label="关闭项目列表">
          <X />
        </button>
      </div>
      <div className="nav-caption">
        项目 <span>{ids.length}</span>
      </div>
      <nav className="project-list">
        {ids.map((id, i) => {
          const { project, taskCount } = w.projects.find((row) => row.project.id === id)!;
          return (
            <div
              key={id}
              className={"project-row " + (hover.startsWith(id + "/") ? hover.split("/")[1] : "")}
              onDragOver={(e) => {
                if (drag && drag !== id) {
                  e.preventDefault();
                  setHover(id + "/" + position(e));
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) move(drag, id, position(e));
              }}
            >
              <button
                className="drag"
                draggable
                onDragStart={(e) => {
                  setDrag(id);
                  e.dataTransfer.setData("text/plain", id);
                }}
                onDragEnd={() => {
                  setHover("");
                  setDrag("");
                }}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                  e.preventDefault();
                  const down = e.key === "ArrowDown",
                    to = ids[i + (down ? 1 : -1)];
                  if (to) move(id, to, down ? "after" : "before");
                }}
                aria-label={"调整 " + project.name + " 的顺序"}
              >
                <GripVertical />
              </button>
              <button
                className="project-pick"
                aria-current={current === id ? "page" : undefined}
                data-project={id}
                title={project.name}
                onClick={() => choose(id)}
              >
                <span className="glyph" data-tint={project.name.length % 5}>
                  {project.name.trim().slice(0, 1).toUpperCase()}
                </span>
                <span>
                  <strong>{project.name}</strong>
                  <small>{label(project.displayStatus)}</small>
                </span>
                <span className="row-count">{taskCount}</span>
              </button>
            </div>
          );
        })}
      </nav>
      <div className="side-actions">
        <button
          className="nav-action"
          aria-expanded={archives ?? isArchive}
          onClick={() => setArchives(!(archives ?? isArchive))}
        >
          <Archive />
          已归档<span>{w.archived.length}</span>
          <ChevronDown />
        </button>
        {(archives ?? isArchive) && (
          <div className="archived-list">
            {w.archived.map((row) => (
              <div key={row.project.id}>
                <a
                  href={
                    "/?project=" +
                    encodeURIComponent(row.project.id) +
                    (row.milestoneCount ? "&tab=milestones" : "")
                  }
                  title={formatTime(row.project.archivedAt)}
                >
                  {row.project.name}
                </a>
                <button onClick={() => archive(row)}>恢复</button>
              </div>
            ))}
            {!w.archived.length && <small>暂无归档项目</small>}
          </div>
        )}
        <a className="nav-action" href="/settings" aria-current={route === "settings" ? "page" : undefined}>
          <Settings2 />
          运行设置
        </a>
        <SystemUpdate system={w.system} refreshSystem={w.refreshSystem} />
      </div>
    </aside>
  );
}

function ArchiveDialog({
  row,
  close,
  refresh,
}: {
  row: ProjectRow;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const restore = !!row.project.archivedAt;
  const name = restore ? "恢复" : "归档";
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function confirm() {
    setBusy(true);
    try {
      await command("project.control", {
        projectId: row.project.id,
        action: restore ? "unarchive" : "archive",
      });
      await refresh();
      close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={modal}
      className="archive-dialog"
      aria-labelledby="archive-title"
      onCancel={(e) => (busy ? e.preventDefault() : close())}
    >
      <h2 id="archive-title">
        {name}「{row.project.name}」？
      </h2>
      <p>
        {restore
          ? "项目将回到项目列表，调度保持暂停。"
          : "项目会移入归档并暂停调度，任务、对话和工作成果会保留。"}
      </p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="btn" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={busy} onClick={confirm}>
          {name}项目
        </button>
      </footer>
    </dialog>
  );
}

type Change = (params: Partial<Filters>) => void;

function Header({
  snapshot,
  filters,
  change,
  archive,
  refresh,
}: {
  snapshot: Snapshot;
  filters: Filters;
  change: Change;
  archive: () => void;
  refresh: () => Promise<void>;
}) {
  const { project, milestones } = snapshot;
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const paused = project.scheduling === "paused";
  const active = !project.archivedAt && project.status !== "cancelled";
  const attention = project.attention;
  const planning = project.planning;
  useEffect(() => {
    const outside = (e: Event) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, []);
  async function control(action: string) {
    setPending(true);
    setError("");
    try {
      await command("project.control", { projectId: project.id, action });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <header className="project-heading">
      <div className="project-top">
        <h1 title={project.name}>{project.name}</h1>
        <span className={"schedule " + (paused ? "paused" : "")}>
          {project.archivedAt
            ? "已归档"
            : project.status === "cancelled"
            ? "已取消"
            : label(project.scheduling)}
        </span>
        <div className="project-tools">
          <a className="btn project-info" href={projectPath(project.id) + query(filters)}>
            <Info />
            项目资料
          </a>
          <details
            ref={menu}
            className="menu"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.open = false;
                e.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <summary className="icon-btn" aria-label="项目操作">
              <MoreHorizontal />
            </summary>
            <div
              className="menu-items"
              onClick={() => {
                menu.current!.open = false;
              }}
            >
              <a href={projectPath(project.id) + query(filters)} className="mobile-only">
                <Info />
                项目资料
              </a>
              {project.planningThreadId && (
                <a href={"codex://threads/" + encodeURIComponent(project.planningThreadId)}>
                  <ArrowUpRight />
                  调度对话
                </a>
              )}
              {active && (
                <button disabled={pending} onClick={() => control(paused ? "resume" : "pause")}>
                  {paused ? <CirclePlay /> : <CirclePause />}
                  {paused ? "继续调度" : "暂停调度"}
                </button>
              )}
              {active && project.executionStatus === "failed" && project.requestedAction && (
                <button disabled={pending} onClick={() => control("retry")}>
                  <RefreshCw />
                  重试失败执行
                </button>
              )}
              {active &&
                (["waiting_for_task", "needs_input", "blocked"].includes(planning.status) ||
                  milestones.some((m) => m.statusLabel === "评估失败")) && (
                  <button disabled={pending} onClick={() => control("replan")}>
                    <RefreshCw />
                    重新判断任务
                  </button>
                )}
              <button disabled={pending} onClick={archive}>
                <Archive />
                {project.archivedAt ? "恢复项目" : "归档项目"}
              </button>
            </div>
          </details>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {attention && (
        <div className="project-attention">
          <Decision
            question={attention.question || attention.summary}
            target={attention.decisionReply}
            threadId={project.planningThreadId}
            onSent={refresh}
          />
        </div>
      )}
      {project.cancellation && <p>取消理由　{project.cancellation.reason}</p>}
      <nav className="workspace-tabs" aria-label="项目视图">
        {tabs.map(([key, title, Icon]) => (
          <button
            key={key}
            data-workspace-tab={key}
            aria-current={filters.tab === key ? "page" : undefined}
            onClick={() => change({ task: null, milestone: null, tab: key })}
          >
            <Icon />
            {title}
          </button>
        ))}
      </nav>
    </header>
  );
}

const cardTime = new Intl.DateTimeFormat("zh-CN", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

function Board({ snapshot, filters, change }: { snapshot: Snapshot; filters: Filters; change: Change }) {
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [sort, setSort] = useState<Record<string, TerminalTaskSortDirection | null>>({
    done: "desc",
    cancelled: null,
  });
  const active = snapshot.milestones.filter((m) => m.status === "active");
  const scoped = active.find((m) => m.id === filters.scope);
  const tasks = snapshot.tasks.filter((t) => !scoped || t.milestoneId === scoped.id);
  return (
    <>
      <div className="board-toolbar">
        {active.length > 0 && (
          <>
            <select
              aria-label="按里程碑筛选"
              value={scoped?.id ?? "all"}
              onChange={(e) => change({ scope: e.target.value })}
            >
              <option value="all">全部里程碑</option>
              {active.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
            {scoped && (
              <button className="btn" onClick={() => change({ milestone: scoped.id })}>
                查看里程碑
              </button>
            )}
          </>
        )}
        <span>{tasks.length} 项任务</span>
        <span>{tasks.filter((t) => t.status === "waiting_for_input").length} 项待决定</span>
        <span>{tasks.filter((t) => t.status === "done").length} 项已完成</span>
        {tasks.length > 0 && (
          <label className="empty-control">
            <input
              type="checkbox"
              checked={includeEmpty}
              onChange={(e) => setIncludeEmpty(e.target.checked)}
            />
            显示空列
          </label>
        )}
      </div>
      <div className="board-scroll">
        {!tasks.length && <div className="empty">这里还没有任务</div>}
        {taskBoardLayout.columns.map(([key, title]) => {
          const rows = tasks.filter((t) => taskBoardColumn(t.displayStatus) === key);
          if (!rows.length && !includeEmpty) return null;
          const terminal = key === "done" || key === "cancelled";
          const visible = terminal
            ? sortTerminalTasks(
                rows.map((t) => ({ ...t, terminalAt: t.terminalAt ?? t.updatedAt })),
                sort[key] ?? null
              )
            : rows;
          const Icon = sort[key] === "desc" ? ArrowDown : sort[key] === "asc" ? ArrowUp : ArrowUpDown;
          return (
            <section key={key} className="lane" data-column={key}>
              <div className="lane-heading">
                <i />
                {title}
                {terminal && (
                  <button
                    className="icon-btn"
                    aria-label={title + "按时间排序"}
                    onClick={() => setSort({ ...sort, [key]: sort[key] === "desc" ? "asc" : "desc" })}
                  >
                    <Icon />
                  </button>
                )}
                <span>{rows.length}</span>
              </div>
              <div className="lane-items">
                {visible.map((task) => {
                  const note =
                    task.cancellation?.reason ||
                    task.milestoneWait?.summary ||
                    task.progress ||
                    task.scheduledResume?.reason ||
                    task.description;
                  const status = task.noAction ? "无需处理" : label(task.displayStatus);
                  return (
                    <article className="task-card" key={task.id} data-status={task.displayStatus}>
                      <div className="task-meta">
                        <span>{task.business || "任务 " + String(task.order).padStart(2, "0")}</span>
                        <span className="task-state">{status}</span>
                      </div>
                      <button data-task={task.id} onClick={() => change({ task: task.id })}>
                        {task.title}
                      </button>
                      {note && <p>{note}</p>}
                      {task.milestoneTitle && (
                        <small>
                          <Target />
                          {task.milestoneTitle}
                        </small>
                      )}
                      <footer>
                        {task.scheduledResume ? (
                          <time dateTime={task.scheduledResume.resumeAt} title={formatTime(task.scheduledResume.resumeAt)}>
                            {cardTime.format(new Date(task.scheduledResume.resumeAt))} 继续
                          </time>
                        ) : (
                          <time dateTime={task.updatedAt} title={formatTime(task.updatedAt)}>
                            {cardTime.format(new Date(task.updatedAt))}
                          </time>
                        )}
                        {task.threadId && (
                          <a href={"codex://threads/" + encodeURIComponent(task.threadId)}>
                            打开对话 <ArrowUpRight />
                          </a>
                        )}
                      </footer>
                    </article>
                  );
                })}
                {!rows.length && <p className="empty-lane">暂无任务</p>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

function App() {
  const [filters, setFilters] = useState(initialFilters);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [archive, setArchive] = useState<ProjectRow | null>(null);
  const change: Change = useCallback((params) => setFilters((prev) => ({ ...prev, ...params })), []);
  const choose = useCallback((project: string | null) => {
    setMobile(false);
    setFilters((prev) =>
      project === prev.project
        ? prev
        : {
            project,
            tab: "tasks",
            scope: "all",
            status: "all",
            task: null,
            milestone: null,
            item: null,
            date: null,
          }
    );
  }, []);
  const w = useWorkspace({
    route,
    projectId: filters.project,
    taskId: route === "board" ? filters.task : null,
    onSelectProject: choose,
  });
  const { snapshot, product } = w;
  const row = [...w.projects, ...w.archived].find((r) => r.project.id === filters.project);
  const milestone = snapshot?.milestones.find((m) => m.id === filters.milestone);
  const related = w.detail?.task.milestoneId;
  const chooseInspection = useCallback((date: string | null, item: string | null) => {
    setFilters((f) => (f.date === date && f.item === item ? f : { ...f, date, item }));
  }, []);
  const openTask = (id: string) => change({ task: id });
  const close = () => change({ task: null, milestone: null });
  const refresh = async () => {
    await Promise.all([w.refreshTask(), w.refreshProject()]);
  };
  useEffect(() => {
    if (route === "board") history.replaceState(null, "", "/" + query(filters));
    document.title = (route === "settings" ? "运行设置" : row?.project.name ?? "产品工作台") + " · Codrive";
  }, [filters, row]);
  useEffect(() => {
    if (!snapshot) return;
    if (filters.task && !snapshot.tasks.some((t) => t.id === filters.task)) change({ task: null });
    if (filters.milestone && !milestone) change({ milestone: null });
  }, [snapshot, filters.task, filters.milestone, milestone, change]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobile(false);
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  function toggle() {
    if (matchMedia("(max-width: 860px)").matches) setMobile((open) => !open);
    else setCollapsed((t) => !t);
  }
  function chooseFromNav(id: string) {
    if (route === "board") choose(id);
    else location.assign(projectPath(id));
  }
  const openArchive = () => {
    if (row) setArchive(row);
  };
  return (
    <div className={"app-shell" + (collapsed ? " collapsed" : "") + (mobile ? " nav-open" : "")}>
      {mobile && <button className="backdrop" onClick={() => setMobile(false)} aria-label="收起导航" />}
      <Sidebar
        workspace={w}
        choose={chooseFromNav}
        archive={setArchive}
        current={route === "settings" ? null : filters.project}
        close={() => setMobile(false)}
      />
      <main className={"workspace " + route + "-view"}>
        <button className="icon-btn sidebar-toggle" aria-label="切换项目导航" onClick={toggle}>
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          <Menu className="mobile-only" />
        </button>
        {!w.online && (
          <div className="network-note" role="status">
            正在重新连接本机服务…
          </div>
        )}
        {w.error && (
          <div className="network-note" role="alert">
            {w.error}
            <button className="btn" onClick={() => location.reload()}>
              重新加载
            </button>
          </div>
        )}
        {route === "settings" && <Settings connectionRevision={w.connectionRevision} />}
        {route === "project" && product && w.projectSettings && (
          <ProjectInfo
            product={product}
            projectSettings={w.projectSettings}
            backUrl={"/" + query(filters)}
            onArchive={openArchive}
            refreshProject={w.refreshProject}
            connectionRevision={w.connectionRevision}
          />
        )}
        {route === "board" && snapshot && (
          <>
            <Header
              key={"header-" + snapshot.project.id}
              snapshot={snapshot}
              filters={filters}
              change={change}
              archive={openArchive}
              refresh={w.refreshProject}
            />
            {filters.tab === "tasks" && (
              <Board
                key={"board-" + snapshot.project.id}
                snapshot={snapshot}
                filters={filters}
                change={change}
              />
            )}
            {filters.tab === "milestones" && (
              <Milestones
                milestones={snapshot.milestones}
                filter={filters.status}
                setFilter={(status) => change({ status })}
                openMilestone={(milestone) => change({ milestone })}
              />
            )}
            {filters.tab === "inspections" && (
              <section className="inspection" aria-label="每日巡检">
                <Suspense fallback={<div className="ir-loading">正在加载巡检…</div>}>
                  <Inspections
                    snapshot={snapshot}
                    key={snapshot.project.id}
                    date={filters.date}
                    item={filters.item}
                    label={label}
                    select={chooseInspection}
                    openTask={openTask}
                    refresh={refresh}
                    revision={w.inspectionRevision}
                  />
                </Suspense>
              </section>
            )}
            {milestone && (
              <MilestonePanel
                key={milestone.id}
                milestone={milestone}
                tasks={snapshot.tasks}
                onClose={close}
                openTask={openTask}
                refresh={w.refreshProject}
              />
            )}
            {filters.task && (
              <TaskPanel
                key={filters.task}
                detail={w.detail}
                activity={w.activity}
                archived={!!snapshot.project.archivedAt}
                onClose={close}
                onBack={
                  milestone || related
                    ? () => change({ task: null, milestone: milestone?.id ?? related ?? null })
                    : undefined
                }
                refresh={refresh}
              />
            )}
          </>
        )}
        {route !== "settings" && !snapshot && !product && !w.error && (
          <section className="empty">
            {w.loading ? (
              "正在加载项目…"
            ) : (
              <>
                <FolderOpen />
                <h2>告诉 Codex 你的项目计划</h2>
                <p>在 Codex 对话中使用 Codrive 登记项目，任务和进展会出现在这里。</p>
              </>
            )}
          </section>
        )}
      </main>
      {archive && (
        <ArchiveDialog
          row={archive}
          close={() => setArchive(null)}
          refresh={async () => {
            await w.refreshProjects();
            if (route === "project" || archive.project.archivedAt) await w.refreshProject();
          }}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
