import {
  milestoneDecisionReply,
  projectDecisionReply,
  taskDecisionReply,
  type DecisionReplyTarget,
} from "../domain/decision-reply.js";
import { projectMilestoneActivities } from "../domain/milestone-activity.js";
import { decisionDeliveryId } from "../domain/slack-decision.js";
import type { MilestoneActivity } from "../domain/milestone.js";
import type { SlackDeliveryRecord } from "../domain/slack-state.js";
import type { Project, Task, TaskActivity, TaskExecution } from "../domain/types.js";
import type { SlackReplyTarget } from "../domain/work-source.js";
import type { ConfigStore } from "../infrastructure/config-store.js";
import type { ProjectStore } from "../infrastructure/project-store.js";
import type { SlackStateStore } from "../infrastructure/slack-state-store.js";
import type { SlackPendingDecision } from "../domain/slack.js";
import type { SlackDeliveryService } from "./slack-delivery.js";
import type { SlackCodexGateway } from "./slack-assistant.js";

interface SlackNotificationsOptions {
  projects: ProjectStore;
  configStore: ConfigStore;
  state: SlackStateStore;
  deliveries: SlackDeliveryService;
  codex: Pick<SlackCodexGateway, "readTurnText">;
  onError(error: unknown): void;
}

type Turn = Pick<TaskExecution, "threadId" | "turnId">;

// 不在频道中转发本机文件地址、凭据或带认证信息的链接。
const webUrl = /https?:\/\/[^\s()<>`\[\]，。；！？（）]+/gi;
function publicUrl(raw: string): string {
  if (!URL.canParse(raw)) return "";
  const url = new URL(raw);
  if (url.username || url.password || url.hostname === "hooks.slack.com") return "";
  for (const key of url.searchParams.keys()) {
    if (/token|password|signature|secret|api[_-]?key|credential|^code$/i.test(key)) return "";
  }
  return raw;
}

/** 去掉 Codex 本地指令、执行回执和日志，保留决策范围及末尾选项。 */
function userText(text: string): string {
  return text
    .replace(/^`{3}[^\n]*\n[\s\S]*?^`{3}[ \t]*$/gm, "")
    .replace(/:{1,2}(?:codex-annotation|code-comment|artifact|browser-complete)\{[^}\n]*\}/g, "")
    .replace(/!?\[([^\]\n]*)\]\((?:\/|~\/|file:|codex:|[a-z]:\\)[^)\n]*\)/gi, "$1")
    .replace(/(?<![\w./-])(?:~\/|file:\/\/|codex:\/\/|\/(?:Users|home|tmp|private|var|Volumes|root)\/)[^\s`，。；！？（）)]+/g, "本机文件")
    .replace(webUrl, publicUrl)
    .replace(/\b(?:Bearer\s+|(?:xox[baprs]|xapp|sk|glpat)-)[a-z0-9._~-]+/gi, "[凭据已隐藏]")
    .replace(/\b(?:activity|report_opportunity|task|attempt|project|milestone)_[a-f\d-]{32,}\b/gi, "")
    .replace(/(?:^|(?<=[。！？\n]))[ \t]*(?:已按[^。！？\n]*?向 )?Codrive [^。！？\n]*?`?(?:needs_input|reportOpportunityId|activityId)`?[^。！？\n]*。/gim, "")
    .replace(/\n{3,}/g, "\n\n").trim();
}

function notificationBody(answer: string, summary = "", question = ""): string {
  const context = userText(summary);
  const prompt = userText(question);
  const brief = context.split(/\n|(?<=[。！？])/u, 1)[0]?.trim() ?? "";
  let body = answer || brief || "请查看 Codrive 工作记录。";
  if (prompt && !answer.includes(prompt) && !/？|\?(?:\s|$)|（推荐）/.test(answer)) {
    // 旧版审查回合有时仅回报已提交等待。优先展示修复原因和完整待决问题。
    body = brief && !prompt.includes(brief) ? `${brief}\n\n${prompt}` : prompt;
  }
  // 预览和 MR 可能只出现在报告中。补在正文前，保留末尾选项的顺序。
  const urls = [context, prompt].join("\n").match(webUrl) ?? [];
  const missing = urls.filter(url => !body.includes(url) && /\/(?:merge_requests|pull)\/\d+|preview|review/i.test(url));
  return [...new Set(missing), body].join("\n\n");
}

/** 观察已保存的业务结果；通知失败只影响送达，不回写开发阶段或重新执行工作。 */
export class SlackNotifications {
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly options: SlackNotificationsOptions) {}

  async start(): Promise<void> {
    if (this.unsubscribe) return;
    this.unsubscribe = this.options.projects.subscribe((event) => {
      this.enqueue(event.projectId);
    });
    for (const { project } of await this.options.projects.listProjects()) {
      this.enqueue(project.id);
    }
    await this.queue;
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.queue;
  }

  async pendingDecisions(target: SlackReplyTarget): Promise<SlackPendingDecision[]> {
    await this.queue;
    const config = await this.options.configStore.read();
    if (!config.slack?.enabled || target.teamId !== config.slack.teamId) return [];
    const pending = new Map<string, SlackPendingDecision>();
    for (const delivery of await this.options.state.listDeliveries()) {
      if (!delivery.sentAt || !delivery.decision || !this.isReplyDestination(delivery, target)) continue;
      const current = await this.currentQuestion(delivery.decision);
      if (current && current.reportOpportunityId === delivery.decision.reportOpportunityId) {
        pending.set(`${current.scope}:${current.id}:${current.reportOpportunityId}`, current);
      }
    }
    return [...pending.values()];
  }

  private enqueue(projectId: string): void {
    // Store 的同步订阅回调只排队，外部发送不占用业务状态转换。
    this.queue = this.queue.then(() => this.notifyProject(projectId)).catch(this.options.onError);
  }

  private async notifyProject(projectId: string): Promise<void> {
    const config = await this.options.configStore.read();
    const slack = config.slack;
    if (!slack?.enabled) return;
    const snapshot = await this.options.projects.getProject(projectId);
    if (!snapshot) return;
    const taskActivities = await this.options.projects.listTaskActivities(projectId);
    for (const task of snapshot.tasks) {
      if (!task.replyTarget || task.replyTarget.teamId !== slack.teamId) continue;
      const activities = taskActivities.filter(({ taskId }) => taskId === task.id);
      await this.notifyTask(snapshot.project, task, activities);
    }

    const channelId = slack.projectBindings.find((binding) => binding.projectId === projectId)?.channelId;
    if (!channelId) return;
    const target: SlackReplyTarget = { kind: "slack", teamId: slack.teamId, channelId };
    const projectDecision = projectDecisionReply(snapshot.project);
    if (projectDecision) {
      await this.sendQuestion(
        projectId, target, projectDecision, snapshot.project.name,
        this.projectQuestion(snapshot.project),
        snapshot.project.currentExecution,
        snapshot.project.currentExecution?.result?.summary,
      );
    }
    const milestoneActivities = await this.options.projects.listMilestoneActivities(projectId);
    for (const milestone of snapshot.milestones) {
      const activities = milestoneActivities.filter(({ milestoneId }) => milestoneId === milestone.id);
      const decision = milestoneDecisionReply(snapshot.project, milestone, activities);
      if (decision) {
        await this.sendQuestion(
          projectId, target, decision, milestone.title, this.milestoneQuestion(activities),
          milestone.currentExecution,
          milestone.currentExecution?.result?.summary,
        );
      }
    }
  }

  private async notifyTask(project: Project, task: Task, activities: TaskActivity[]): Promise<void> {
    const currentActivity = activities.find(({ id }) => id === task.currentExecution?.submittedActivityId)
      ?? activities.at(-1);
    const identity = {
      projectId: project.id,
      target: task.replyTarget!,
      ...(task.source ? { source: task.source } : {}),
    };
    if (task.status === "done") {
      await this.publish({ ...identity, id: `task:${task.id}:done`, createdAt: task.updatedAt },
        `已完成 · ${task.title}`, task.currentExecution ?? currentActivity, currentActivity?.summary);
      return;
    }
    if (task.status === "blocked") {
      const execution = task.currentExecution;
      const failedActivity = execution && [...activities].reverse().find((activity) =>
        activity.type === "execution_failed" && activity.attemptId === execution.attemptId,
      );
      const blockedActivity = failedActivity ?? (
        currentActivity?.type === "blocked" && (!execution || currentActivity.reportOpportunityId === execution.reportOpportunityId)
          ? currentActivity
          : undefined
      );
      // 失败状态先保存，原因活动随后追加；等原因到达后再发送同一机会的通知。
      if (!blockedActivity) return;
      const blocker = execution ?? blockedActivity;
      const opportunity = blocker.attemptId && blocker.reportOpportunityId
        ? `${blocker.attemptId}:${blocker.reportOpportunityId}`
        : task.updatedAt;
      const reason = failedActivity && /already has an active writer/i.test(failedActivity.summary)
        ? "其他窗口正在使用原会话，Codrive 已暂停执行，请先查看原会话的最新进展。"
        : blockedActivity.summary;
      await this.publish({ ...identity, id: `task:${task.id}:blocked:${opportunity}`, createdAt: task.updatedAt },
        `受阻 · ${task.title}`, failedActivity ? undefined : blocker, reason);
      return;
    }
    const decision = taskDecisionReply(project, task, activities);
    if (decision) {
      const work = activities.find(({ id }) => id === currentActivity?.workActivityId);
      await this.sendQuestion(
        project.id, task.replyTarget!, decision, task.title,
        currentActivity?.evidence?.question ?? "",
        task.currentExecution,
        [work?.summary, currentActivity?.summary].filter(Boolean).join("\n"),
        task.source,
      );
    }
  }

  private async finalAnswer(source: Turn | TaskActivity | undefined): Promise<string> {
    if (!source) return "";
    try {
      // 普通完成和阻塞会移除 currentExecution。仅用这条报告写入时保存的执行快照。
      let turn: Turn | undefined;
      if ("taskId" in source) {
        const events = await this.options.projects.listProjectEvents(source.projectId);
        turn = events.find(event => event.type === "task.activity_recorded" && event.taskId === source.taskId &&
          event.state?.task?.currentExecution?.submittedActivityId === source.id)?.state?.task?.currentExecution;
      } else {
        turn = source;
      }
      if (!turn?.threadId || !turn.turnId) return "";
      return userText(await this.options.codex.readTurnText(turn.threadId, turn.turnId));
    } catch {
      // 原会话不可用时，仍按已保存的报告交付。
      return "";
    }
  }

  private async sendQuestion(
    projectId: string,
    target: SlackReplyTarget,
    decision: DecisionReplyTarget,
    title: string,
    question: string,
    turn: Turn | undefined,
    summary?: string,
    source?: Task["source"],
  ): Promise<void> {
    const { kind, teamId, channelId } = target;
    const separateCard = source?.kind === "codex_native" && !channelId.startsWith("D");
    await this.publish({
      id: decisionDeliveryId(decision),
      projectId, target: separateCard ? { kind, teamId, channelId } : target,
      decision, createdAt: new Date().toISOString(),
      ...(source ? { source } : {}),
    }, `待你决定 · ${title}`, turn, summary, question);
  }

  private async publish(
    notification: Omit<SlackDeliveryRecord, "markdown">,
    title: string,
    source: Turn | TaskActivity | undefined,
    summary?: string,
    question?: string,
  ): Promise<void> {
    // 同一结果继续使用首次保存的正文和地址，频道后续改绑不会搬走已产生的通知。
    const existing = await this.options.state.getDelivery(notification.id);
    if (existing?.sentAt) return;
    try {
      if (existing) {
        await this.options.deliveries.deliver(existing);
        return;
      }
      const answer = await this.finalAnswer(source);
      const content = notificationBody(answer, summary, question);
      await this.options.deliveries.deliver({ ...notification, markdown: `## ${userText(title)}\n\n${content}` });
    } catch (error) {
      this.options.onError(error);
    }
  }

  async currentQuestion(decision: DecisionReplyTarget): Promise<SlackPendingDecision | null> {
    if (decision.scope === "task") {
      const found = await this.options.projects.findTask(decision.id);
      if (!found) return null;
      const activities = await this.options.projects.listTaskActivities(found.project.id, found.task.id);
      const current = taskDecisionReply(found.project, found.task, activities);
      if (!current) return null;
      const activity = activities.find(({ id }) => id === found.task.currentExecution?.submittedActivityId);
      return { ...current, question: activity?.evidence?.question ?? activity?.summary ?? "请确认后续处理方式。" };
    }
    if (decision.scope === "project") {
      const snapshot = await this.options.projects.getProject(decision.id);
      if (!snapshot) return null;
      const current = projectDecisionReply(snapshot.project);
      return current ? { ...current, question: this.projectQuestion(snapshot.project) } : null;
    }
    const found = await this.options.projects.findMilestone(decision.id);
    if (!found) return null;
    const activities = await this.options.projects.listMilestoneActivities(found.project.id, found.milestone.id);
    const current = milestoneDecisionReply(found.project, found.milestone, activities);
    return current ? { ...current, question: this.milestoneQuestion(activities) } : null;
  }

  private projectQuestion(project: Project): string {
    return project.planningQuestion ?? project.currentExecution?.result?.question
      ?? project.currentExecution?.result?.summary ?? "请确认后续处理方式。";
  }

  private milestoneQuestion(activities: MilestoneActivity[]): string {
    return projectMilestoneActivities(activities).unresolvedActivities.flatMap((activity) =>
      activity.type === "resolution" && activity.resolution.question ? [activity.resolution.question] : [],
    ).join("\n\n");
  }

  private isReplyDestination(delivery: SlackDeliveryRecord, target: SlackReplyTarget): boolean {
    const destination = delivery.target;
    if (destination.teamId !== target.teamId || destination.channelId !== target.channelId) return false;
    if (destination.threadTs) return destination.threadTs === target.threadTs;
    // 私信任务可直接回答，也可在已送达的问题下开串；频道根问题在对应串内回答。
    if (destination.channelId.startsWith("D") && delivery.decision?.scope === "task" && !target.threadTs) return true;
    return delivery.messageTs === target.threadTs;
  }
}
