import type { DecisionReplyTarget } from "../../domain/decision-reply.js";

/** 卡片仅携带服务端投影出的当前决定，历史记录保留普通对话入口。 */
export function createDecisionReplyPresenter(escapeHtml: (value: string) => string) {
  return function decisionActions(
    target: DecisionReplyTarget | null | undefined,
    question: string,
    threadId: string | null | undefined,
    conversationLabel = "前往对应对话回复",
    choices: string[] = [],
  ): string {
    const conversation = threadId
      ? '<a class="detail-link' + (target ? '' : ' primary') + '" href="codex://threads/' + escapeHtml(threadId) + '">' + escapeHtml(conversationLabel) + ' <span>↗</span></a>'
      : '';
    const binding = ' type="button" data-decision-reply="' + escapeHtml(JSON.stringify(target ?? null)) + '"';
    const reply = target
      ? '<button class="' + (choices.length ? 'quiet-button' : 'primary-button') + '"' + binding + ' data-decision-question="' + escapeHtml(question) + '" aria-haspopup="dialog">' + (choices.length ? '其他意见' : '在此回复') + '</button>'
      : '';
    const options = target ? choices.map((choice, index) =>
      '<button class="' + (index ? 'action-button' : 'primary-button') + '"' + binding + ' data-decision-choice="' + escapeHtml(choice) + '">' +
        escapeHtml(choice) + (index ? '' : '（推荐）') + '</button>'
    ).join('') : '';
    return conversation || reply ? '<div class="decision-actions">' + options + reply + conversation + '</div>' : '';
  };
}
