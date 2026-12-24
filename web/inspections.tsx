import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ScopePicker } from "./inspection-scope";
import { SchedulePicker } from "./inspection-schedule";
import { api, Decision, Markdown, QueuedReply } from "./shared";
import * as Popover from "@radix-ui/react-popover";
import { DayPicker } from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleMinus,
  Clock3,
  FileText,
  History,
  Inbox,
  MessageSquareText,
  Search,
  TriangleAlert,
} from "lucide-react";
import type { InspectionReport } from "../src/domain/types.js";
import type { createBoardView } from "../src/interfaces/http/board-view.js";
import type { createTaskDetailView } from "../src/interfaces/http/task-detail-view.js";

type Snapshot = ReturnType<typeof createBoardView>[number];
type Task = Snapshot["tasks"][number];
type Detail = Awaited<ReturnType<typeof createTaskDetailView>> & {
  taskDocumentContent?: string;
  taskDocumentError?: string;
};
type Day = { dates: string[]; report: InspectionReport | null };
interface ViewProps {
  snapshot: Snapshot;
  date: string | null;
  item: string | null;
  revision: number;
  label: (key: string) => string;
  select: (date: string | null, id: string | null) => void;
  openTask: (id: string) => void;
  refresh: () => Promise<void>;
}

const localDate = (key: string) => new Date(key + "T12:00:00");
const dayKey = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
const displayDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
});
const displayTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

function Calendar({ dates, date, pick }: { dates: string[]; date: string; pick: (date: string) => void }) {
  const [open, setOpen] = useState(false);
  const current = localDate(date);
  const index = dates.indexOf(date);
  const go = (next: string) => {
    setOpen(false);
    pick(next);
  };
  return (
    <div className="ir-date">
      <button
        disabled={index < 0 || index === dates.length - 1}
        aria-label="上一份报告"
        onClick={() => go(dates[index + 1]!)}
      >
        <ChevronLeft />
      </button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger className="ir-date-trigger" aria-label="选择巡检日期">
          <CalendarDays />
          {displayDate.format(current).replace("周", " · 周")}
          <ChevronDown />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            className="ir-calendar"
            sideOffset={8}
            collisionPadding={10}
            aria-label="巡检日历"
            onCloseAutoFocus={(event) => {
              // 弹层延后归还焦点时，保留用户已切换到的输入框。
              if (document.activeElement?.matches("textarea, input, [contenteditable=true]")) event.preventDefault();
            }}
          >
            <DayPicker
              mode="single"
              locale={zhCN}
              weekStartsOn={1}
              defaultMonth={current}
              selected={current}
              autoFocus
              startMonth={localDate(dates.at(-1)!)}
              endMonth={localDate(dates[0]!)}
              disabled={(d) => !dates.includes(dayKey(d))}
              onSelect={(d) => go(d ? dayKey(d) : date)}
              formatters={{ formatCaption: (d) => d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月" }}
            />
            <div className="ir-calendar-foot">
              仅可选择有报告的日期<button onClick={() => go(dates[0]!)}>最近一次</button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button disabled={index <= 0} aria-label="下一份报告" onClick={() => go(dates[index - 1]!)}>
        <ChevronRight />
      </button>
    </div>
  );
}

function state(task: Task, label: ViewProps["label"]) {
  if (task.status === "waiting_for_input") return { name: "待你决定", kind: "waiting", icon: CircleHelp };
  if (["pending", "queued_reply", "waiting_for_conversation", "awaiting_report", "retry_scheduled", "interrupted"].includes(task.displayStatus))
    return { name: label(task.displayStatus), kind: "active", icon: Clock3 };
  if (task.noAction) return { name: "无需处理", kind: "quiet", icon: CircleMinus };
  if (task.scheduledResume) return { name: "等待复查", kind: "active", icon: Clock3 };
  if (task.status === "blocked") return { name: label(task.displayStatus), kind: "blocked", icon: TriangleAlert };
  if (task.displayStatus === "backlog") return { name: "待开始", kind: "active", icon: CircleDashed };
  if (task.status === "done") return { name: "已完成", kind: "done", icon: CircleCheck };
  if (task.status === "cancelled") return { name: "已取消", kind: "quiet", icon: CircleMinus };
  return { name: label(task.displayStatus), kind: "active", icon: Search };
}

function Badge({ task, label }: { task: Task; label: ViewProps["label"] }) {
  const { name, kind, icon: Icon } = state(task, label);
  return (
    <span className={"ir-state " + kind}>
      <Icon />
      {name}
    </span>
  );
}

// 请求替换期间保留原文，切换关注项时由组件 key 隔离旧请求和草稿。
function useRead<T>(url: string, revision: string, refreshPath?: (data: T) => string) {
  const [response, setResponse] = useState<{ url: string; data: T }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const resolvePath = useEffectEvent(() =>
    response?.url === url && refreshPath ? refreshPath(response.data) : url
  );
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api<T>(resolvePath(), { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setResponse({ url, data: result });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("读取失败");
      });
    return () => controller.abort();
  }, [url, revision, retry]);
  return {
    data: response?.url === url ? response.data : undefined,
    warning: error && (
      <div className="ir-error" role="alert">
        {error}
        <button onClick={() => setRetry((n) => n + 1)}>重试</button>
      </div>
    ),
  };
}

function Reading({ task, view }: { task: Task; view: ViewProps }) {
  const { snapshot, revision, label, refresh, openTask } = view;
  const version = [
    revision,
    task.updatedAt,
    task.executionStatus,
    task.status,
    snapshot.project.scheduling,
    snapshot.project.archivedAt,
  ].join("/");
  const { data, warning } = useRead<Detail>("/api/tasks/" + encodeURIComponent(task.id), version);
  const request = data?.currentDecisionRequest;
  const history = data?.activities.slice().reverse() ?? [];
  const active = data?.task.currentExecution;
  const thread =
    request?.threadId ||
    (active?.action !== "review" && active?.threadId) ||
    history.find((a) => a.action !== "review" && a.threadId)?.threadId;
  const raw = data?.taskDocumentContent || data?.taskDocumentError || data?.task.description;
  const latest = history.find((a) => !["decision_requested", "execution_recovered"].includes(a.type));
  const problem = request?.evidence?.question;
  const queued = task.executionStatus === "queued_reply";
  const pending = (task.status === "waiting_for_input" || queued) && problem;
  const text = latest?.summary || raw;
  const target =
    pending && !queued &&
    snapshot.project.scheduling === "running" &&
    !snapshot.project.archivedAt &&
    data?.decisionReply;
  return (
    <article className="ir-reader inspection-reading">
      <div className="ir-paper">
        <div className="ir-meta">
          <Badge task={task} label={label} />
          <time dateTime={task.updatedAt}>{displayTime.format(new Date(task.updatedAt))} 更新</time>
          <div className="ir-links">
            {thread && (
              <a href={"codex://threads/" + encodeURIComponent(thread)}>
                Codex 对话
                <ArrowUpRight />
              </a>
            )}
            <button data-inspection-detail onClick={() => openTask(task.id)}>
              <History />
              任务记录
            </button>
          </div>
        </div>
        <h2>{task.title}</h2>
        {warning}
        {pending ? (
          <Decision inspection question={pending} target={target || null} onSent={refresh} />
        ) : (
          text && <Markdown text={text} />
        )}
        {queued && active?.queuedReply && (
          <QueuedReply message={active.queuedReply.message} />
        )}
        {!data && !warning && (
          <div className="ir-loading" role="status">
            正在读取任务…
          </div>
        )}
        {raw && (pending || text !== raw) && (
          <details className="ir-source">
            <summary>
              <FileText />
              登记原文
              <ChevronDown />
            </summary>
            <Markdown text={raw} />
          </details>
        )}
      </div>
    </article>
  );
}

export default function Inspections(view: ViewProps) {
  const { snapshot, revision, label, select } = view;
  const [date, setDate] = useState(view.date);
  const [item, setItem] = useState(view.item);
  const [mode, setMode] = useState<"all" | "ask" | "active" | "closed">("all");
  const [reportOpen, setReportOpen] = useState(false);
  const [showList, setShowList] = useState(!view.item);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const path = (day: string | null) =>
    "/api/projects/" +
    encodeURIComponent(snapshot.project.id) +
    "/inspections" +
    (day ? "?date=" + encodeURIComponent(day) : "");
  // 首次默认最近一份。后续通知只刷新正在阅读的日期，保留当前问题和草稿。
  const { data, warning } = useRead<Day>(path(date), String(revision), (previous) =>
    path(previous.report?.date ?? date)
  );
  const report = data?.report;
  const ids = new Set(report?.taskIds);
  const rows = snapshot.tasks.filter((t) => ids.has(t.id));
  const group = (task: Task) =>
    task.status === "waiting_for_input"
      ? "ask"
      : task.status === "done" || task.status === "cancelled"
      ? "closed"
      : "active";
  const sorted = rows.sort((a, b) => Number(group(b) === "ask") - Number(group(a) === "ask"));
  const chosen = sorted.find((t) => t.id === item) ?? sorted[0];
  const tabRows = sorted.filter((t) => mode === "all" || group(t) === mode);
  const selected = tabRows.find((t) => t.id === chosen?.id) ?? tabRows[0];
  const tabs = [
    ["all", "全部"],
    ["ask", "待决定"],
    ["active", "跟进中"],
    ["closed", "已结束"],
  ] as const;
  const mobileList = showList && !reportOpen && !!rows.length;
  useLayoutEffect(() => {
    if (!data) return;
    // 打开后固定当前项，避免其他任务状态变化把正在回复的问题挤走。
    const id = selected?.id ?? null;
    if (id) setItem(id);
    select(report?.date ?? date, id);
  }, [data, date, report?.date, selected?.id, select]);
  useLayoutEffect(() => {
    const button = selectedRef.current;
    if (!button) return;
    const list = button.parentElement!;
    const pos = button.getBoundingClientRect(),
      area = list.getBoundingClientRect();
    if (pos.top < area.top || pos.bottom > area.bottom) list.scrollTop += pos.top - area.top;
  }, [selected?.id, mode, mobileList]);
  if (!data)
    return (
      warning || (
        <div className="ir-loading" role="status">
          正在读取巡检报告…
        </div>
      )
    );
  const settings = (
    <>
      <ScopePicker projectId={snapshot.project.id} />
      <SchedulePicker project={snapshot.project} />
    </>
  );
  if (!data.dates.length)
    return (
      <div className="ir-empty ir-no-report">
        <Inbox />
        暂无巡检报告
        <div className="ir-actions">{settings}</div>
      </div>
    );
  const day = report?.date ?? data.dates[0]!;
  function pick(next: string) {
    if (next === report?.date) return;
    setItem(null);
    setMode("all");
    setShowList(true);
    setReportOpen(false);
    setDate(next);
  }
  return (
    <div className="ir" data-mobile-list={mobileList}>
      <div className="ir-toolbar">
        {!mobileList && !!rows.length && (
          <button
            className="ir-back"
            aria-label="返回发现列表"
            onClick={() => {
              setShowList(true);
              setReportOpen(false);
            }}
          >
            <ArrowLeft />
          </button>
        )}
        <Calendar dates={data.dates} date={day} pick={pick} />
        <span className="ir-totals">{rows.length} 项发现</span>
        <div className="ir-actions">
          {rows.length > 0 && (
            <button
              className="ir-report-link"
              aria-pressed={reportOpen}
              onClick={() => setReportOpen(!reportOpen)}
            >
              <FileText />
              {reportOpen ? "返回任务" : "巡检日报"}
            </button>
          )}
          {settings}
        </div>
      </div>
      {warning}
      {!report ? (
        <div className="ir-empty">
          <Inbox />
          该日期没有报告<button onClick={() => pick(day)}>查看最新报告</button>
        </div>
      ) : (
        <div className="ir-panels">
          {rows.length > 0 && (
            <section className="ir-inbox">
              <div className="ir-filters" aria-label="按状态查看">
                {tabs.map(([key, title]) => (
                  <button
                    key={key}
                    aria-pressed={mode === key}
                    onClick={() => {
                      setMode(key);
                      setReportOpen(false);
                    }}
                  >
                    {title}
                    {key === "ask" && <b>{rows.filter((t) => group(t) === "ask").length}</b>}
                  </button>
                ))}
              </div>
              <nav key={day + mode} className="ir-list" aria-label="当日发现">
                {tabRows.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    data-inspection-item={t.id}
                    ref={selected?.id === t.id ? selectedRef : null}
                    aria-pressed={!reportOpen && selected?.id === t.id}
                    onClick={() => {
                      setShowList(false);
                      setItem(t.id);
                      setReportOpen(false);
                    }}
                  >
                    <span className="ir-row-head">
                      <Badge task={t} label={label} />
                      {t.business && <span className="ir-business" title={t.business}>{t.business}</span>}
                      <time dateTime={t.updatedAt}>{displayTime.format(new Date(t.updatedAt))}</time>
                    </span>
                    <strong>{t.title}</strong>
                  </button>
                ))}
                {!tabRows.length && (
                  <div className="ir-empty">
                    <CircleCheck />
                    该状态下暂无任务
                  </div>
                )}
              </nav>
            </section>
          )}
          {(reportOpen || !rows.length) && (
            <article className="ir-reader ir-report" key={day}>
              <div className="ir-paper">
                <div className="ir-meta">
                  <FileText />
                  巡检日报 · {day}
                </div>
                <Markdown text={report.markdown} />
              </div>
            </article>
          )}
          {selected && (
            <div hidden={reportOpen} className="ir-detail">
              <Reading task={selected} key={selected.id} view={view} />
            </div>
          )}
          {!selected && !reportOpen && !!rows.length && (
            <div className="ir-empty">
              <MessageSquareText />
              请选择其他状态
            </div>
          )}
        </div>
      )}
    </div>
  );
}
