import type { App, BlockButtonAction, ViewSubmitAction } from "@slack/bolt";
import type { Button, HeaderBlock, SectionBlock } from "@slack/types";
import type { WebClient } from "@slack/web-api";
import { z } from "zod";

import type { SlackDecisionContext, SlackDecisionControls } from "../../domain/slack.js";
import { decisionContent } from "../../domain/slack-decision.js";
import { buildSlackMessages } from "./formatting.js";
import type { SlackFormattedMessage } from "./formatting-types.js";
import { sectionText } from "./section-text.js";

const actionPrefix = "codrive-decision-";
const modalId = "codrive-decision-answer";
const locationSchema = z.object({
  channelId: z.string().min(1), messageTs: z.string().min(1), deliveryId: z.string().min(1),
});
type CardLocation = z.infer<typeof locationSchema>;
type CardContent = (HeaderBlock | SectionBlock)[];

function decisionBlocks({ title, body }: ReturnType<typeof decisionContent>): CardContent | null {
  const heading = `待你决定 · ${title}`;
  const text = sectionText(body);
  if (!text || text.length > 3_000 || heading.length > 150 || /^\s*\|.*\|/m.test(body)) return null;
  return [
    { type: "header", text: { type: "plain_text", text: heading } },
    { type: "section", text: { type: "mrkdwn", text, verbatim: true } },
  ];
}

export function decisionMessages(markdown: string, deliveryId: string): SlackFormattedMessage[] {
  const decision = decisionContent(markdown);
  const content = decisionBlocks(decision);
  // 回执只绑定首条消息。超出单张卡片的内容保留完整报告和原串文字答复。
  if (!content || deliveryId.length > 2_000) {
    return buildSlackMessages(markdown);
  }
  const { options } = decision;
  const buttons: Button[] = options.map((label, index) => ({
    type: "button", action_id: actionPrefix + index, value: deliveryId,
    text: { type: "plain_text", text: index === 0 ? label + "（推荐）" : label },
    ...(index === 0 ? { style: "primary" } : {}),
  }));
  buttons.push({
    type: "button", action_id: actionPrefix + "other", value: deliveryId,
    text: { type: "plain_text", text: options.length ? "其他…" : "填写答复" },
  });
  return [{
    text: [...content.map((block) => block.text?.text), buttons.map(({ text }) => text.text).join(" / ")].join("\n"),
    blocks: [
      ...content,
      { type: "actions", elements: buttons },
    ],
  }];
}

export async function markDecisionAnswered(
  client: WebClient, channel: string, ts: string, original: CardContent | string,
): Promise<void> {
  const blocks = typeof original === "string" ? decisionBlocks(decisionContent(original)) : original;
  if (!blocks) return;
  for (const block of blocks) {
    if (block.type === "header") block.text = { type: "plain_text", text: block.text.text.replace(/^待你决定 · /, "已答复 · ") };
  }
  const result = await client.chat.update({ channel, ts, blocks, text: blocks.map((block) => block.text?.text).join("\n") });
  if (!result.ok) throw new Error(result.error ?? "Slack 未确认卡片更新。");
}

// 弹窗复用原卡片的标题和正文，回写时只取展示块，排除按钮、输入框和私密答复。
function cardContent(blocks: unknown): CardContent {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block): CardContent => {
    if (block?.type === "header" && block.text?.type === "plain_text") return [{ type: "header", text: block.text }];
    if (block?.type === "section" && block.text?.type === "mrkdwn") return [{ type: "section", text: block.text }];
    return [];
  });
}

export function registerDecisionActions(
  app: App, client: WebClient, controls: () => SlackDecisionControls, onError: (error: unknown) => void,
): void {
  async function reply(
    context: SlackDecisionContext, answer: { optionIndex: number } | { text: string }, blocks: CardContent,
  ): Promise<void> {
    if (!blocks.length) throw new Error("卡片内容缺失，请直接在原讨论串答复。");
    await controls().reply(context, answer);
    try {
      await markDecisionAnswered(client, context.channelId, context.messageTs, blocks);
    } catch (error) {
      onError(error);
      await client.chat.postEphemeral({
        channel: context.channelId, user: context.userId, text: "答复已收到，卡片更新失败，无需再次提交。",
      }).catch(onError);
    }
  }

  app.action<BlockButtonAction>(/^codrive-decision-(?:[0-2]|other)$/, async ({ body, context, action, ack, respond }) => {
    await ack();
    try {
      const teamId = body.team?.id ?? context.teamId;
      const channelId = body.channel?.id;
      const messageTs = body.message?.ts;
      if (!teamId || !channelId || !messageTs || !action.value) throw new Error("请从原消息打开答复。");
      const location = { channelId, messageTs, deliveryId: action.value };
      const actor = { ...location, teamId, userId: body.user.id };
      const content = cardContent(body.message?.blocks);
      const selected = action.action_id.slice(actionPrefix.length);
      if (selected !== "other") {
        await reply(actor, { optionIndex: Number(selected) }, content);
        return;
      }
      await controls().check(actor);
      const result = await client.views.open({
        trigger_id: body.trigger_id,
        view: {
          type: "modal", callback_id: modalId, private_metadata: JSON.stringify(location),
          title: { type: "plain_text", text: "填写答复" }, submit: { type: "plain_text", text: "提交" },
          close: { type: "plain_text", text: "取消" },
          blocks: [
            ...content,
            {
              type: "input", block_id: "answer", label: { type: "plain_text", text: "你的意见" },
              element: { type: "plain_text_input", action_id: "text", multiline: true, focus_on_load: true },
            },
          ],
        },
      });
      if (!result.ok) throw new Error("答复窗口打开失败，请直接在原讨论串答复。");
    } catch (error) {
      onError(error);
      await respond({ replace_original: false, response_type: "ephemeral", text: decisionError(error) });
    }
  });

  app.view<ViewSubmitAction>(modalId, async ({ body, context, view, ack }) => {
    const text = view.state.values.answer?.text?.value?.trim();
    if (!text) return ack({ response_action: "errors", errors: { answer: "请填写你的意见。" } });
    const teamId = body.team?.id ?? context.teamId;
    let location: CardLocation;
    try {
      location = locationSchema.parse(JSON.parse(view.private_metadata));
    } catch {
      return ack({ response_action: "errors", errors: { answer: "请从原消息重新打开答复。" } });
    }
    if (!teamId) return ack({ response_action: "errors", errors: { answer: "请从原工作区提交答复。" } });
    // 继续原 Codex 会话可能超过 Slack 的响应时间，先关闭已提交的弹窗。
    await ack();
    try {
      await reply({ ...location, teamId, userId: body.user.id }, { text }, cardContent(view.blocks));
    } catch (error) {
      onError(error);
      await client.chat.postEphemeral({ channel: location.channelId, user: body.user.id, text: decisionError(error) });
    }
  });
}

function decisionError(error: unknown): string {
  return error instanceof Error ? error.message : "答复提交失败，请在原讨论串重试。";
}
