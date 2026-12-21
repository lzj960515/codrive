import { createContext, runInContext } from "node:vm";
import { setImmediate as settleRequests } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { renderBoardClient } from "../../src/interfaces/http/board-client.js";

const milestone = {
  id: "goal", title: "首版可用", description: "完成问候页面", status: "done",
  statusLabel: "已完成", summary: "独立验收通过", questions: [], evidence: ["问候验证通过"],
  acceptanceCriteria: ["显示问候"], threadId: null, taskCount: 1,
};
const task = {
  id: "task", projectId: "archived", milestoneId: "goal", milestoneTitle: "首版可用",
  title: "实现问候", description: "显示 Hello World", status: "done", displayStatus: "done",
  acceptanceCriteria: ["显示问候"], reviewCount: 1, cancellation: null as { reason: string } | null,
};
const archived = {
  project: {
    id: "archived", name: "完成的项目", status: "active", displayStatus: "archived",
    archivedAt: "2026-09-15T00:00:00Z", scheduling: "paused", planning: { status: "idle" },
  },
  tasks: [task], milestones: [milestone],
};

// 只替代 DOM 的输出容器；真实内联客户端负责读 API、URL、选择状态和详情渲染。
class OutputElement {
  innerHTML = "";
  textContent = "";
  scrollTop = 0;
  hidden = false;
  value = "";
  checked = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  classes = new Set<string>();
  classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    contains: (name: string) => this.classes.has(name),
  };
  onclick: (() => void) | null = null;
  elements?: { namedItem(name: string): OutputElement; inheritGlobal?: OutputElement };
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  querySelector(selector: string): OutputElement | null {
    if (selector === 'button[type="submit"]') return new OutputElement();
    return selector === "[data-project-info]" ? this : null;
  }
  querySelectorAll() { return []; }
  focus() {}
  addEventListener() {}
}

function client(search: string, snapshot = archived, pathname = "/") {
  const elements = new Map<string, OutputElement>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, new OutputElement());
    return elements.get(id)!;
  };
  element("settings-form").elements = { namedItem: element };
  element("slack-settings-form").elements = { namedItem: element };
  element("project-model-form").elements = { namedItem: element, inheritGlobal: element("inheritGlobal") };
  const body = new OutputElement();
  let location = "/" + search;
  const responses: Record<string, unknown> = {
    "/api/slack": {
      enabled: false, configured: false, connected: false,
      teamId: null, authorizedUserId: null, projectBindings: [], lastError: null,
    },
    "/api/system/settings": {
      settings: { maxConcurrentTasks: 2, models: { primary: "primary", fallback: "fallback" } },
      availableModels: [],
    },
    "/api/board": [],
    "/api/board/archived": { projects: [snapshot] },
    "/api/board/projects/archived": snapshot,
    "/api/projects/archived": {
      project: {
        ...snapshot.project, repositoryPath: "/projects/greeting", defaultBranch: "main",
        productFacts: { status: "current", revision: 1 },
      },
      productDocument: "# 问候产品\n显示问候页面。", attention: null,
    },
    "/api/projects/archived/settings": {
      settings: { source: "global", modelConfig: null, effectiveModels: { primary: "primary", fallback: "fallback" } },
      globalModels: { primary: "primary", fallback: "fallback" }, availableModels: [],
    },
    "/api/projects/archived/slack": { binding: null, channel: null, teamId: "T_WORKSPACE" },
    "/api/tasks/task": { task, activities: [], currentDecisionRequest: null },
  };
  const context = createContext({
    URLSearchParams, HTMLElement: OutputElement,
    document: {
      body, activeElement: null, scrollingElement: null,
      getElementById: (id: string) => id === "current-execution-activity" ? null : element(id),
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
    },
    window: {
      location: { pathname, search },
      history: { replaceState: (_state: unknown, _title: string, url: string) => { location = url; } },
    },
    localStorage: { getItem: () => null, setItem() {} },
    io: () => ({ connected: false, on() {} }),
    fetch: async (path: string) => {
      if (!(path in responses)) throw new Error("Unexpected request: " + path);
      if (responses[path] instanceof Error) throw responses[path];
      return { ok: true, json: async () => responses[path] };
    },
  });
  const script = renderBoardClient("test").slice("<script>".length).replace(/<\/script>$/, "");
  const startup = script.lastIndexOf("    void (async () => {");
  runInContext(script.slice(0, startup), context);
  return { element, body, responses, location: () => location, run: (code: string) => runInContext(code, context) };
}

describe("workspace navigation", () => {
  it("leads with the active decision and offers only its explicit choices", () => {
    const page = client("?project=archived&task=task");
    const question = "订单未同步，详见[原始记录](https://example.org/order)。\n\n**要修复吗？**\n\n- 提交 MR（推荐）\n- 暂缓";
    const request = {
      id: "current", type: "decision_requested", threadId: "work-thread",
      summary: "调查结束", evidence: { question },
    };
    page.run(`taskDetail = ${JSON.stringify({
      task: { ...task, status: "waiting_for_input", taskDocumentPath: "docs/tasks/order.md" },
      taskDocumentContent: "任务登记原文",
      currentDecisionRequest: request,
      decisionReply: { scope: "task", id: task.id, reportOpportunityId: "current-report" },
      activities: [{ ...request, id: "past", evidence: { question: "要发布吗？\n\n- 发布（推荐）\n- 等待" } }, request],
    })}; renderTaskDetail();`);

    const content = page.element("task-detail-content").innerHTML;
    expect(content).toContain("<strong>要修复吗？</strong>");
    expect(content).toContain('href="https://example.org/order"');
    expect(content.indexOf("订单未同步")).toBeLessThan(content.indexOf("任务登记原文"));
    expect(content.match(/<p>订单未同步/g)).toHaveLength(1);
    expect(content.match(/data-decision-choice=/g)).toHaveLength(2);
    expect(content).toContain('data-decision-choice="提交 MR"');
    expect(content).toContain("其他意见");
    expect(content).toContain('href="codex://threads/work-thread"');
    expect(content).not.toContain('data-decision-choice="发布"');
  });

  it("keeps ordinary evidence readable and rejects raw HTML, image loads and unsafe links", () => {
    const page = client("");
    const evidence = "发生了什么？\n\n- 1 次失败\n- 2 次重试\n\n<img onerror=alert(1)>\n\n[异常链接](javascript:alert(1)) ![外部图片](https://example.org/pixel)\n\nhttps://example.org/mr/12";
    const content = page.run(`renderDecision(${JSON.stringify(evidence)}, { scope: "task", id: "task", reportOpportunityId: "op" }, "thread")`);
    expect(content).toContain('<li>1 次失败</li>');
    expect(content).toContain('href="https://example.org/mr/12"');
    expect(content).toContain("在此回复");
    expect(content).not.toMatch(/<img|href="javascript:|data-decision-choice/);
  });

  it("shows the current task document without legacy description or acceptance fields", () => {
    const page = client("?project=archived&task=task");
    const documentedTask = {
      ...task,
      taskDocumentPath: "docs/tasks/greeting.md",
      description: undefined,
      acceptanceCriteria: undefined,
    };
    page.run(`taskDetail = ${JSON.stringify({
      task: documentedTask,
      taskDocumentContent: "# 实现问候\n- 页面显示问候 <script>alert(1)</script>",
      taskDocumentError: null,
      activities: [],
      currentDecisionRequest: null,
    })}; renderTaskDetail();`);

    const content = page.element("task-detail-content").innerHTML;
    expect(content).toContain("docs/tasks/greeting.md");
    expect(content).toContain("<h1>实现问候</h1>");
    expect(content).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(content).not.toContain("验收标准");
    expect(page.run(`taskCard(${JSON.stringify(documentedTask)})`)).toContain("任务文档：docs/tasks/greeting.md");
  });

  it("keeps a documented task visible when its source file cannot be read", () => {
    const page = client("?project=archived&task=task");
    page.run(`taskDetail = ${JSON.stringify({
      task: { ...task, taskDocumentPath: "docs/tasks/missing.md", description: undefined, acceptanceCriteria: undefined },
      taskDocumentContent: null,
      taskDocumentError: "任务文档不存在",
      activities: [],
      currentDecisionRequest: null,
    })}; renderTaskDetail();`);

    const content = page.element("task-detail-content").innerHTML;
    expect(content).toContain("docs/tasks/missing.md");
    expect(content).toContain("任务文档不存在");
    expect(content).toContain("进展记录");
  });

  it.each([
    { status: "backlog", canCancel: true, currentExecution: null, buttons: ["data-cancel-task"] },
    { status: "blocked", canCancel: true, currentExecution: null, buttons: ["data-retry", "data-cancel-task"] },
    { status: "blocked", canCancel: true, currentExecution: { action: "work", status: "waiting_for_resume", scheduledResume: { reason: "等待自然周期", resumeAt: "2026-09-17T00:00:00Z" } }, buttons: ["data-cancel-task"] },
    { status: "working", canCancel: false, currentExecution: { action: "work", status: "running", threadId: "thread" }, buttons: [] },
    { status: "done", canCancel: false, currentExecution: null, buttons: [] },
  ])("keeps $status task controls beside its status", ({ status, canCancel, currentExecution, buttons }) => {
    const page = client("?project=archived&task=task");
    page.run(`taskDetail = ${JSON.stringify({ task: { ...task, status, displayStatus: status, canCancel, currentExecution }, activities: [], currentDecisionRequest: null })}; renderTaskDetail();`);
    const content = page.element("task-detail-content").innerHTML;
    expect(content).toContain("显示 Hello World");
    expect(content).toContain("验收标准");
    const statusRow = content.slice(content.indexOf('class="task-status-row"'), content.indexOf('<h2>'));
    for (const selector of ["data-retry", "data-cancel-task"]) {
      if (buttons.some(button => button === selector)) expect(statusRow).toContain(selector);
      else expect(content).not.toContain(selector);
    }
    expect(statusRow).not.toContain("data-continue-now");
    if (currentExecution?.scheduledResume) {
      const scheduleCard = content.match(/<section class="scheduled-resume-card">[\s\S]*?<\/section>/)?.[0];
      expect(scheduleCard).toContain("data-continue-now");
      expect(scheduleCard).toContain("data-reschedule-at");
    } else expect(content).not.toContain("data-continue-now");
    if (currentExecution?.threadId) expect(content).toContain('href="codex://threads/thread"');
  });

  it("opens global settings and provides a working return link to the workspace", async () => {
    const page = client("", archived, "/settings");
    await page.run("refresh()");
    const content = page.element("project").innerHTML;
    expect(content).toContain("<h1>运行设置</h1>");
    expect(content).toContain('href="/">← 返回工作区</a>');
    expect(content).toContain('id="settings-form"');
    expect(content).toContain('name="maxConcurrentTasks"');
    expect(content).toContain('name="primary"');
    expect(content).toContain('name="fallback"');
    expect(page.element("offline").style.display).toBe("none");
  });

  it("shows the project document before its Slack channel loads and links the named channel", async () => {
    const page = client("", archived, "/projects/archived");
    let deliverChannel!: (value: unknown) => void;
    page.responses["/api/projects/archived/slack"] = new Promise(resolve => { deliverChannel = resolve; });

    await page.run("refresh()");
    expect(page.element("project").innerHTML).toContain("<h1>问候产品</h1>");
    expect(page.element("offline").style.display).toBe("none");
    deliverChannel({
      binding: { projectId: "archived", channelId: "C_GREETING" },
      channel: { id: "C_GREETING", name: "greeting", isPrivate: true, isMember: true },
      teamId: "T_WORKSPACE",
    });
    await settleRequests();

    const channel = page.element("project-slack-binding").innerHTML;
    expect(channel).toContain("#greeting");
    expect(channel).toContain('href="https://app.slack.com/client/T_WORKSPACE/C_GREETING"');
    expect(page.element("project").innerHTML).toContain("<h1>问候产品</h1>");
  });

  it("states when a project has no Slack channel binding", async () => {
    const page = client("", archived, "/projects/archived");
    await page.run("refresh()");
    await settleRequests();

    expect(page.element("project-slack-binding").textContent).toBe("此项目尚未绑定 Slack 频道");
    expect(page.element("project").innerHTML).toContain("<h1>问候产品</h1>");
  });

  it("keeps the saved channel ID and link when Slack channel details are unavailable", async () => {
    const page = client("", archived, "/projects/archived");
    page.responses["/api/projects/archived/slack"] = {
      binding: { projectId: "archived", channelId: "C_GREETING" }, channel: null, teamId: "T_WORKSPACE",
    };
    await page.run("refresh()");
    await settleRequests();

    const channel = page.element("project-slack-binding").innerHTML;
    expect(channel).toContain("C_GREETING");
    expect(channel).toContain('href="https://app.slack.com/client/T_WORKSPACE/C_GREETING"');
    expect(channel).not.toContain("尚未绑定");
  });

  it("keeps the project readable when its Slack binding cannot be loaded", async () => {
    const page = client("", archived, "/projects/archived");
    page.responses["/api/projects/archived/slack"] = new Error("Slack binding unavailable");
    await page.run("refresh()");
    await settleRequests();

    expect(page.element("project").innerHTML).toContain("<h1>问候产品</h1>");
    expect(page.element("project-slack-binding").textContent).toBe("暂时无法读取 Slack 频道绑定。");
    expect(page.element("offline").style.display).toBe("none");
  });

  it("keeps archived milestone history reachable after initial and scoped refreshes", async () => {
    const page = client("?project=archived&tab=milestones&milestone=goal");
    await page.run("refresh()");
    expect(page.element("offline").style.display).toBe("none");
    expect(page.element("archived-project-list").innerHTML).toContain("/?project=archived&tab=milestones");
    expect(page.element("project").innerHTML).toContain("完成的项目");
    expect(page.element("project").innerHTML).not.toMatch(/data-project-action="(?:pause|replan|archive)"/);
    expect(page.element("task-detail-content").innerHTML).toContain("问候验证通过");
    expect(page.element("task-detail-content").innerHTML).toContain('data-task="task"');
    await page.run("refreshProjectLists()");
    await page.run("refreshSelectedProject()");
    expect(page.location()).toContain("milestone=goal");
    expect(page.element("task-detail-content").innerHTML).toContain("问候验证通过");
  });

  it("restores a task URL with its milestone parent and returns to the same goal", async () => {
    const page = client("?project=archived&tab=milestones&status=done&milestone=goal&task=task");
    await page.run("refresh()");
    expect(page.element("offline").style.display).toBe("none");
    expect(page.body.classes.has("detail-open")).toBe(true);
    expect(page.element("task-detail").attributes.get("aria-label")).toBe("任务详情");
    expect(page.element("task-detail-content").innerHTML).toContain("显示 Hello World");
    expect(page.element("task-detail-content").innerHTML).toContain("data-back-milestone");
    page.run("returnToMilestone()");
    expect(page.location()).toContain("status=done");
    expect(page.location()).toContain("milestone=goal");
    expect(new URLSearchParams(page.location().split("?")[1]).has("task")).toBe(false);
    expect(page.element("task-detail").attributes.get("aria-label")).toBe("里程碑详情");
    expect(page.element("task-detail-content").innerHTML).toContain("问候验证通过");
  });

  it("routes archived projects without milestones to the complete task board", async () => {
    const page = client("?project=archived", {
      ...archived, milestones: [], tasks: [{ ...task, milestoneId: "", milestoneTitle: "" }],
    });
    await page.run("refresh()");
    expect(page.element("offline").style.display).toBe("none");
    expect(page.element("archived-project-list").innerHTML).toContain("/?project=archived");
    expect(page.element("project").innerHTML).toContain("实现问候");
  });

  it("filters task ownership without hiding completed or cancelled work", async () => {
    const page = client("?project=archived", {
      ...archived, milestones: [{ ...milestone, status: "active" }, { ...milestone, id: "past", title: "旧里程碑" }],
      tasks: [task, { ...task, id: "independent", title: "独立完成项", milestoneId: "", milestoneTitle: "" },
        { ...task, id: "cancelled", title: "独立取消项", milestoneId: "", milestoneTitle: "", status: "cancelled", cancellation: { reason: "测试取消" } },
        { ...task, id: "past-task", title: "旧里程碑任务", milestoneId: "past" }],
    });
    await page.run("refresh()");
    const all = page.element("project").innerHTML;
    expect(all).toContain('data-milestone-filter="all" disabled>重置</button>');
    expect(all).toContain("实现问候");
    expect(all).toContain("独立完成项");
    expect(all).toContain("独立取消项");
    expect(all).toContain("旧里程碑任务");
    expect(all).not.toContain('data-milestone-filter="past"');
    expect(all).not.toContain('data-milestone-filter="independent"');
    expect(all).not.toContain("独立任务历史");
    expect(all).not.toContain("filter-label");
    page.run('selectTaskScope("goal")');
    const goal = page.element("project").innerHTML;
    expect(goal).toContain('data-milestone-filter="goal" aria-pressed="true"');
    expect(goal).toContain('data-column="done"');
    expect(goal).toContain('data-column="cancelled"');
    expect(goal).toContain("实现问候");
    expect(goal).not.toContain("独立完成项");
    expect(goal).not.toContain("workspace-task-tools");
    page.run('selectTaskScope("all")');
    expect(page.element("project").innerHTML).toContain("独立完成项");
    expect(page.element("project").innerHTML).toContain("旧里程碑任务");
  });
});
