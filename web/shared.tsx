import { memo, useState } from "react";
import { ArrowUp, ArrowUpRight, Clock3 } from "lucide-react";
import { Marked } from "marked";
import { decisionContent } from "../src/domain/slack-decision.js";
import type { DecisionReplyInput, DecisionReplyTarget } from "../src/domain/decision-reply.js";

export const token =
  typeof document !== "undefined"
    ? document.querySelector<HTMLMetaElement>('meta[name="codrive-token"]')?.content ?? ""
    : "";
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("x-codrive-token", token);
  if (options.body) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    try {
      message = JSON.parse(text).error || text;
    } catch {}
    throw new Error(message || response.statusText);
  }
  return response.json();
}
export function command<T = unknown>(type: string, payload: unknown) {
  return api<T>("/api/commands", { method: "POST", body: JSON.stringify({ type, payload }) });
}
const escapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => escapes[c]!);
const statusLabels: Record<string, string> = {
  active: "进行中",
  selecting_tasks: "安排任务中",
  idle: "当前无待办",
  archived: "已归档",
  waiting_for_input: "等待决定",
  waiting_for_resume: "计划等待",
  blocked: "已阻塞",
  cancelled: "已取消",
  backlog: "待安排",
  working: "工作中",
  investigating: "调查中",
  investigate: "调查",
  no_action: "无需处理",
  repair_authorized: "已同意修复",
  reviewing: "审查中",
  integrating: "合入中",
  done: "已完成",
  waiting_for_integration: "等待合入",
  waiting_for_conversation: "等待会话接通",
  queued_reply: "回复已排队",
  running: "自动推进",
  paused: "已暂停",
  work: "工作",
  review: "审查",
  integrate: "合入",
  pending: "待开始",
  awaiting_report: "等待汇报",
  failed: "执行失败",
  interrupted: "已中断",
  approved: "审查通过",
  needs_review: "等待审查",
  needs_input: "等待决定",
  queued: "待安排",
  selected: "已完成本轮安排",
  waiting_for_task: "等待任务完成",
  retry_scheduled: "等待重试",
  active_paused: "执行中 · 后续已暂停",
  primary: "默认",
  fallback: "备用",
  user_confirmed: "用户确认",
  closed: "正常",
  open: "已熔断",
  half_open: "主模型探测",
  agent_decision: "Codex 判断",
  codex: "Codex",
  user: "用户",
  missing: "待补齐",
  outdated: "待同步",
  current: "已对齐",
  conflict: "存在冲突",
  work_completed: "工作完成",
  integration_work_required: "合入后继续工作",
  review_approved: "审查通过",
  review_changes_requested: "审查退回",
  integration_completed: "合入完成",
  decision_requested: "请求决定",
  scheduled_resume_started: "计划恢复",
  scheduled_resume_rescheduled: "重新安排恢复",
  execution_recovered: "中断恢复",
  execution_failed: "执行失败",
};
const parser = new Marked({
  breaks: true,
  renderer: {
    // 任务正文和 AI 摘要可能包含日志原文。只展示 HTML 与图片说明，不执行或加载。
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
    text(token) {
      return "tokens" in token && token.tokens
        ? this.parser.parseInline(token.tokens)
        : escapeHtml(token.text);
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      if (!/^https?:\/\//i.test(href)) return label;
      return '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
    },
  },
});
function Reply({
  target,
  choices,
  inspection,
  reply,
}: {
  target: DecisionReplyTarget;
  choices: string[];
  inspection: boolean;
  reply: (input: DecisionReplyInput) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<"ready" | "sending" | "sent">("ready");
  const [error, setError] = useState("");
  const busy = status !== "ready";
  async function send(message: string) {
    if (busy || !message.trim()) return;
    setStatus("sending");
    setError("");
    try {
      await reply({ ...target, message: message.trim() });
      setStatus("sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发送失败，请稍后重试");
      setStatus("ready");
    }
  }
  return (
    <section className="ir-reply" aria-label="回复本次决定">
      {choices.length > 0 && (
        <div className={inspection ? "ir-shortcuts" : "ir-choices"}>
          {choices.map((choice, index) => (
            <button
              key={choice}
              disabled={busy || (inspection && !!value.trim())}
              data-decision-choice={choice}
              onClick={() => void send(choice)}
            >
              {choice}
              {!inspection && index === 0 && <small>推荐</small>}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(value);
        }}
      >
        <textarea
          rows={1}
          aria-label={inspection ? "回复巡检任务" : "其他意见"}
          placeholder={inspection ? "写下回复，或继续追问…" : choices.length ? "其他意见，或继续追问…" : "写下你的意见…"}
          value={value}
          disabled={busy}
          maxLength={20000}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(value);
            }
          }}
        />
        <button aria-label="发送回复" title="发送回复 (⌘ / Ctrl + Enter)" disabled={busy || !value.trim()}>
          <ArrowUp />
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{status === "sent" ? "已收到回复" : "发送中…"}</p>}
    </section>
  );
}

export const label = (status?: string | null) =>
  (status && statusLabels[status]) || (status || "").replaceAll("_", " ");
export const formatTime = (value?: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        timeZoneName: "short",
      })
    : "—";
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div
      className="markdown-body ir-prose"
      dangerouslySetInnerHTML={{ __html: parser.parse(text, { async: false }) }}
    />
  );
});

export function QueuedReply({ message, wait }: { message: string; wait?: string | undefined }) {
  return (
    <div className="queued-reply" role="status">
      <strong><Clock3 size={16} />回复已排队</strong>
      <div>{message}</div>
      <small>{wait || "有空位且原会话空闲时会自动发送，无需再次点击。"}</small>
    </div>
  );
}

export function Decision({
  question,
  target,
  inspection = false,
  threadId,
  onSent,
}: {
  question: string;
  target: DecisionReplyTarget | null;
  inspection?: boolean;
  threadId?: string | null | undefined;
  onSent: () => void | Promise<void>;
}) {
  const { body, options } = inspection
    ? { body: question, options: ["按你的建议来", "举例说明"] }
    : decisionContent(question);
  async function submit(input: DecisionReplyInput) {
    await command("decision.reply", input);
    void onSent();
  }
  return (
    <div className="decision">
      <Markdown text={target ? body : question} />
      {target && (
        <Reply
          key={target.id + target.reportOpportunityId}
          target={target}
          choices={options}
          inspection={inspection}
          reply={submit}
        />
      )}
      {threadId && (
        <a className="btn" href={"codex://threads/" + encodeURIComponent(threadId)}>
          打开 Codex 对话
          <ArrowUpRight />
        </a>
      )}
    </div>
  );
}
