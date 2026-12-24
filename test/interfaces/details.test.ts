// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MilestonePanel, Milestones, TaskPanel } from "../../web/details.js";
import type { Detail, Snapshot } from "../../web/useWorkspace.js";

const createdAt = "2026-12-21T02:01:00Z";
const goal: Snapshot["milestones"][number] = {
  id: "delivery",
  title: "店铺导入",
  status: "active",
  statusLabel: "需要决定",
  description: "保留商家现有导入方式",
  summary: "已验证历史导入",
  acceptanceCriteria: ["导入无重复"],
  evidence: ["重复订单验证通过"],
  questions: ["保留汇总邮件吗？", "保留历史编号吗？"],
  taskCount: 2,
  threadId: "owner",
  decisionReply: { scope: "milestone", id: "delivery", reportOpportunityId: "current" },
};

const task: Detail["task"] = {
  id: "task",
  projectId: "project",
  title: "订单同步",
  status: "working",
  displayStatus: "working",
  description: "同步新的订单",
  order: 1,
  createdAt,
  updatedAt: createdAt,
  requestedAction: "work",
  milestoneId: null,
  milestoneTitle: null,
  milestoneWait: null,
  taskDocumentPath: null,
  modelRouting: null,
  executionStatus: "running",
  currentExecution: {
    threadId: "thread",
    turnId: "turn",
    attemptId: "attempt",
    action: "work",
    status: "running",
    scheduledResume: null,
    workActivityId: null,
  },
  cancellation: null,
  canCancel: false,
  acceptanceCriteria: ["订单全部同步"],
  reviewCount: 0,
  source: null,
  replyTarget: null,
};

const detail: Detail = {
  task,
  currentDecisionRequest: null,
  decisionReply: null,
  activities: Array.from({ length: 5 }, (_, n) => ({
    id: String(n),
    taskId: task.id,
    projectId: task.projectId,
    occurredAt: createdAt,
    type: "work_completed",
    summary: "进度 " + n,
    threadId: "thread",
  })),
};
const refresh = async () => {};
const noop = () => {};
let root: Root;
const show = (view: ReactElement) => act(() => root.render(view));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("切换里程碑状态筛选时以负责人验收为准", () => {
  const done = {
    ...goal,
    id: "done",
    title: "结算",
    status: "done" as const,
    statusLabel: "已完成",
    questions: [],
    decisionReply: null,
  };
  const openMilestone = vi.fn();
  const props = { milestones: [goal, done], setFilter: noop, openMilestone, refresh };
  show(h(Milestones, { ...props, filter: "active" }));
  expect(document.body.textContent).toContain("保留汇总邮件吗？");
  expect(document.body.textContent).not.toContain("结算");
  show(h(Milestones, { ...props, filter: "done" }));
  expect(document.body.textContent).toContain("结算");
  expect(document.body.textContent).not.toContain("店铺导入");
  document.querySelector<HTMLButtonElement>('[data-open-milestone="done"]')!.click();
  expect(openMilestone).toHaveBeenCalledWith("done");
});

it("里程碑只展示关联任务，多个未决问题共用一个负责人答复入口", () => {
  const tasks: Snapshot["tasks"] = ["delivery", "other", "delivery"].map((id, n) => ({
    ...task,
    id: String(n),
    milestoneId: id,
    title: "关联 " + n,
    noAction: false,
    progress: null,
    threadId: null,
    terminalAt: null,
    scheduledResume: null,
  }));
  const openTask = vi.fn();
  const props = { milestone: goal, tasks, openTask, onClose: noop, refresh };
  show(h(MilestonePanel, props));
  const drawer = document.querySelector("dialog")!;
  expect(drawer.textContent).toContain(goal.description);
  expect(drawer.textContent).toContain(goal.evidence[0]);
  expect(drawer.textContent).toContain(goal.questions[1]);
  expect(drawer.textContent).toContain("关联 0");
  expect(drawer.textContent).not.toContain("关联 1");
  drawer.querySelector<HTMLButtonElement>('[data-task="2"]')!.click();
  expect(openTask).toHaveBeenCalledWith("2");
  expect(drawer.querySelectorAll("textarea")).toHaveLength(1);
  show(h(MilestonePanel, { ...props, milestone: { ...goal, questions: [], decisionReply: null } }));
  expect(drawer.querySelectorAll("textarea")).toHaveLength(0);
  expect(drawer.querySelector('a[href="codex://threads/owner"]')).toBeTruthy();
});

it("历史每次向前展开两条，实时进度变化不折叠已读内容，切换任务恢复初始范围", () => {
  const props = { detail, activity: null, onClose: noop, onBack: undefined, archived: false, refresh };
  const items = () =>
    Array.from(document.querySelectorAll("[data-activity-entry]"), (e) =>
      e.getAttribute("data-activity-entry")
    );
  show(h(TaskPanel, props));
  expect(items()).toEqual(["3", "4"]);
  act(() => document.querySelector<HTMLButtonElement>("[data-reveal-activities]")!.click());
  expect(items()).toEqual(["1", "2", "3", "4"]);
  const retained = document.querySelector('[data-activity-entry="1"]');
  const newer = { ...detail, activities: [...detail.activities, { ...detail.activities[0]!, id: "5" }] };
  show(h(TaskPanel, { ...props, detail: newer }));
  expect(items()).toEqual(["1", "2", "3", "4", "5"]);
  expect(retained?.isConnected).toBe(true);
  act(() => document.querySelector<HTMLButtonElement>("[data-reveal-activities]")!.click());
  expect(items()).toEqual(["0", "1", "2", "3", "4", "5"]);
  show(h(TaskPanel, { ...props, detail: { ...detail, task: { ...task, id: "next" } } }));
  expect(items()).toEqual(["3", "4"]);
});

it("收到新活动时只更新执行提示，保留已打开的证据和历史对话", () => {
  const current = {
    ...detail,
    activities: [{ ...detail.activities[0]!, evidence: { question: "保留旧的导入配置吗？" } }],
  };
  const props = { detail: current, activity: null, onClose: noop, archived: false, refresh };
  show(h(TaskPanel, props));
  const history = document.querySelector<HTMLDetailsElement>(".detail-history details")!;
  history.open = true;
  const signal = {
    projectId: "project",
    taskId: "task",
    action: "work" as const,
    attemptId: "attempt",
    threadId: "thread",
    turnId: "turn",
    category: "reading" as const,
    label: "正在核实订单范围",
    occurredAt: createdAt,
    source: "hook" as const,
  };
  show(h(TaskPanel, { ...props, activity: signal }));
  show(h(TaskPanel, { ...props, activity: { ...signal, label: "正在核实权限" } }));
  expect(history.isConnected && history.open).toBe(true);
  expect(document.body.textContent).toContain("正在核实权限");
  expect(document.body.textContent).not.toContain("正在核实订单范围");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.querySelector('a[href="codex://threads/thread"]')).toBeTruthy();
});

it("计划等待可调整时间，服务拒绝变更后保留输入，归档后仅显示原计划", async () => {
  const scheduled: Detail = {
    ...detail,
    task: {
      ...task,
      status: "blocked",
      displayStatus: "blocked",
      executionStatus: "waiting_for_resume",
      currentExecution: {
        ...task.currentExecution!,
        status: "waiting_for_resume",
        scheduledResume: { resumeAt: "2030-03-02T01:00:00Z", reason: "等待商家结算" },
      },
    },
  };
  const request = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ error: "这次等待已经结束" }), { status: 409 }));
  vi.stubGlobal("fetch", request);
  const props = { detail: scheduled, activity: null, onClose: noop, archived: false, refresh };
  show(h(TaskPanel, props));
  expect(document.body.textContent).toContain("等待商家结算");
  expect(document.querySelector("[data-retry]")).toBeNull();
  const input = document.querySelector<HTMLInputElement>("[data-reschedule-at]")!;
  const local = "2030-03-04T09:30";
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, local);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-reschedule]")!.click();
  });
  expect(JSON.parse(request.mock.calls[0]![1].body)).toEqual({
    type: "task.control",
    payload: {
      taskId: "task",
      action: "reschedule",
      resumeAt: new Date(local).toISOString(),
    },
  });
  expect(document.querySelector("[role=alert]")?.textContent).toBe("这次等待已经结束");
  expect(input.value).toBe(local);
  show(h(TaskPanel, { ...props, archived: true }));
  expect(document.body.textContent).toContain("等待商家结算");
  expect(document.querySelector("[data-continue-now]")).toBeNull();
  expect(document.querySelector("[data-reschedule]")).toBeNull();
});
