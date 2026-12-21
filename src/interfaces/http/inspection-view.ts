import type { InspectionReport } from "../../domain/types.js";
import type { DecisionReplyTarget } from "../../domain/decision-reply.js";
import type { createBoardView } from "./board-view.js";
import type { createTaskDetailView } from "./task-detail-view.js";

type BoardTask = ReturnType<typeof createBoardView>[number]["tasks"][number];
type TaskDetail = Awaited<ReturnType<typeof createTaskDetailView>> & {
  taskDocumentContent?: string;
  taskDocumentError?: string;
};

export function createInspectionView(
  escape: (text: string) => string,
  label: (status: string) => string,
  markdown: (text: string) => string,
  decision: (question: string, target: DecisionReplyTarget | null, threadId: string | null) => string,
) {
  function status(task: BoardTask): string {
    if (task.status === "waiting_for_input") return "待你决定";
    if (task.noAction) return "无需处理";
    if (task.scheduledResume) return "等待复查";
    if (task.status === "blocked") return "执行受阻";
    if (task.status === "backlog") return "待调查";
    return label(task.displayStatus);
  }

  function day(
    dates: string[],
    report: InspectionReport | null,
    tasks: BoardTask[],
    chosenId: string | null,
    expanded: boolean,
  ) {
    if (!dates.length) return { html: '<p class="inspection-empty">暂无巡检报告</p>', id: null };
    const selector = '<select aria-label="巡检日期" data-inspection-date>' +
      dates.map(date => '<option value="' + escape(date) + '"' + (date === report?.date ? ' selected' : '') + '>' +
        escape(date) + '</option>').join("") + '</select>';
    if (!report) return { html: selector + '<p class="inspection-empty">请选择有报告的日期。</p>', id: null };
    const pending = (item: BoardTask) => item.status === "waiting_for_input";
    const rows = tasks.filter(task => report.taskIds.includes(task.id))
      .sort((a, b) => Number(pending(b)) - Number(pending(a)));
    const selected = rows.find(item => item.id === chosenId) ?? rows[0];
    const count = rows.filter(pending).length;
    const list = rows.map(task => '<button type="button" data-inspection-item="' + escape(task.id) +
      '" aria-pressed="' + (task === selected) + '"><span class="inspection-state" data-state="' +
      escape(task.status) + '">' + escape(status(task)) + '</span><strong>' + escape(task.title) + '</strong></button>').join("");
    const header = '<div class="inspection-top">' + selector + '<span>' + rows.length + ' 项发现</span>' +
      (count ? '<b>' + count + ' 项待你决定</b>' : '') + '</div>';
    const article = '<article class="markdown-body inspection-report">' + markdown(report.markdown) + '</article>';
    const html = header + (!selected ? article :
      '<details class="inspection-summary"' + (expanded ? " open" : "") + '><summary>查看巡检报告</summary>' +
      article + '</details><div class="inspection-split"><nav aria-label="当天发现">' + list +
      '</nav><article class="inspection-reading" aria-live="polite"></article></div>');
    return { html, id: selected?.id ?? null };
  }

  function reading(detail: TaskDetail) {
    const { task, activities, currentDecisionRequest: request } = detail;
    const history = [...activities].reverse();
    const thread = task.currentExecution?.action !== "review" && task.currentExecution?.threadId ||
      history.find(item => item.action !== "review" && item.threadId)?.threadId;
    const question = request?.evidence?.question;
    const latest = history.find(item => item.type !== "decision_requested" &&
      item.type !== "execution_failed" && item.type !== "execution_recovered");
    const document = detail.taskDocumentContent || detail.taskDocumentError || task.description || "";
    const main = question
      ? decision(question, detail.decisionReply, request?.threadId ?? null)
      : '<div class="markdown-body">' + markdown(latest?.summary || document) + '</div>';
    const background = document && (question || latest)
      ? '<details><summary>登记原文</summary><div class="markdown-body">' + markdown(document) + '</div></details>'
      : "";
    const actions = '<footer>' + (thread && thread !== request?.threadId
      ? '<a href="codex://threads/' + escape(thread) + '">打开 Codex 主会话 ↗</a>' : "") +
      '<button type="button" data-inspection-detail>完整任务记录 →</button></footer>';
    return '<h2>' + escape(task.title) + '</h2>' + main + background + actions;
  }
  return { day, reading };
}
