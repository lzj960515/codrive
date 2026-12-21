import type { DecisionReplyTarget } from "./decision-reply.js";

export function decisionDeliveryId(decision: DecisionReplyTarget): string {
  return `decision:${decision.scope}:${decision.id}:${decision.reportOpportunityId}`;
}

/** 仅把正文末尾明确推荐的独立选项列表变为按钮。普通证据列表仍是正文。 */
export function decisionContent(markdown: string): { title: string; body: string; options: string[] } {
  const text = markdown.trim().replace(/\r\n/g, "\n");
  const heading = /^## 待你决定 · ([^\n]+)\n+/.exec(text);
  const title = heading?.[1]?.trim() || "需要你的意见";
  const body = text.slice(heading?.[0].length ?? 0).trim();
  const fallback = { title, body, options: [] };
  const split = body.lastIndexOf("\n\n");
  if (split <= 0) return fallback;
  const question = body.slice(0, split).trim();
  const lines = body.slice(split + 2).split("\n");
  if (!/？|\?(?:\s|\*|$)/.test(question) || lines.length < 2 || lines.length > 3) return fallback;
  const options: string[] = [];
  for (const line of lines) {
    const match = /^[-*] +(.+?)\s*$/.exec(line);
    if (!match) return fallback;
    const value = match[1]!.trim();
    if (options.length === 0 && !value.endsWith("（推荐）")) return fallback;
    const label = options.length === 0 ? value.slice(0, -4).trimEnd() : value;
    if (!label || label.length > 24 || /[\[\]*<>`]|https?:\/\/|^其他|（推荐）/.test(label) ||
        options.includes(label)) return fallback;
    options.push(label);
  }
  return { title, body: question, options };
}
