import type { App } from "@slack/bolt";
import type { Button } from "@slack/types";
import type { WebClient } from "@slack/web-api";
import { describe, expect, it, vi } from "vitest";

import { decisionMessages, registerDecisionActions } from "../../../src/infrastructure/slack/decision-card.js";

const mr = "https://gitlab.com/pietrastudio/web/pietra-landing-pages/-/merge_requests/439";
const question = `## 待你决定 · 官网博客\n\n**访问旧链接时页面报错。**\n\n是否合入 [MR !439](${mr})？`;
const markdown = question + "\n\n- 合入 MR（推荐）\n- 暂不合入";
const deliveryId = "decision:task:task_blog:question1";
const location = { channelId: "C_project", messageTs: "10.11", deliveryId };
const actor = { ...location, userId: "U_owner", teamId: "T_owner" };

function simulateCard(content = markdown) {
  const card = decisionMessages(content, deliveryId)[0]!;
  const actions = card.blocks.find((b) => b.type === "actions");
  if (!actions) throw new Error("缺少答复按钮");
  const buttons = actions.elements as Button[];
  const app = { action: vi.fn(), view: vi.fn() };
  const client = {
    chat: { update: vi.fn().mockResolvedValue({ ok: true }), postEphemeral: vi.fn().mockResolvedValue({ ok: true }) },
    views: { open: vi.fn().mockResolvedValue({ ok: true }) },
  };
  const controls = { reply: vi.fn(), check: vi.fn() };
  const onError = vi.fn();
  registerDecisionActions(app as unknown as App, client as unknown as WebClient, () => controls, onError);
  const respond = vi.fn();
  const click = async (button: Button) => {
    const [, handler] = app.action.mock.calls.find(([id]) => id.test(button.action_id))!;
    await handler({
      body: {
        team: { id: actor.teamId }, user: { id: actor.userId }, channel: { id: actor.channelId },
        message: { ts: actor.messageTs, blocks: card.blocks, thread_ts: "9.00" }, trigger_id: "trigger",
      },
      context: {}, action: button, ack: vi.fn(), respond,
    });
  };
  const submit = async (text: string, userId = actor.userId) => {
    const { view } = client.views.open.mock.calls[0]![0];
    const [, handler] = app.view.mock.calls.find(([id]) => id === view.callback_id)!;
    const ack = vi.fn();
    await handler({
      body: { team: { id: actor.teamId }, user: { id: userId } }, context: {}, ack,
      view: { ...view, state: { values: { answer: { text: { value: text } } } } },
    });
    return ack;
  };
  return { card, buttons, client, controls, respond, click, submit };
}

describe("Slack 待决定卡片", () => {
  it("保留问题和可点击的 MR，只传所选项位置，答复被接受后原地收起操作", async () => {
    const { card, buttons, client, controls, click } = simulateCard();
    expect(card.blocks[1]).toMatchObject({
      type: "section", text: { type: "mrkdwn", text: `*访问旧链接时页面报错。*\n\n是否合入 <${mr}|MR !439>？` },
    });
    expect(buttons.map((button) => button.text.text)).toEqual(["合入 MR（推荐）", "暂不合入", "其他…"]);
    expect(buttons[0]!.style).toBe("primary");
    await click(buttons[1]!);
    expect(controls.reply).toHaveBeenCalledWith(actor, { optionIndex: 1 });
    expect(client.chat.update).toHaveBeenCalledWith(expect.objectContaining({
      channel: location.channelId, ts: location.messageTs,
      blocks: [expect.objectContaining({ type: "header", text: { type: "plain_text", text: "已答复 · 官网博客" } }), card.blocks[1]],
    }));
  });

  it("无推荐选项时直接填写，弹窗保留问题，提交使用实际用户身份且不公开输入", async () => {
    const { buttons, client, controls, submit, click } = simulateCard(question);
    expect(buttons.map((button) => button.text.text)).toEqual(["填写答复"]);
    await click(buttons[0]!);
    expect(controls.check).toHaveBeenCalledWith(actor);
    expect(controls.reply).not.toHaveBeenCalled();
    const view = client.views.open.mock.calls[0]![0].view;
    expect(JSON.parse(view.private_metadata)).toEqual(location);
    expect(view.blocks.at(-1)).toMatchObject({ type: "input", element: { type: "plain_text_input", multiline: true } });
    const blank = await submit(" ");
    expect(blank).toHaveBeenCalledWith(expect.objectContaining({ response_action: "errors" }));
    expect(controls.reply).not.toHaveBeenCalled();
    await submit("先看另一种方案");
    expect(controls.reply).toHaveBeenCalledWith(actor, { text: "先看另一种方案" });
    expect(client.chat.update).toHaveBeenCalledOnce();
    expect(JSON.stringify(client.chat.update.mock.calls)).not.toMatch(/先看另一种方案|plain_text_input|actions/);
  });

  it("本人以外的提交、过期卡片私下提示，保持原消息和按钮", async () => {
    const { buttons, client, controls, respond, submit, click } = simulateCard();
    await click(buttons.at(-1)!);
    controls.reply.mockRejectedValueOnce(new Error("仅限本人"));
    await submit("同意", "U_other");
    expect(controls.reply).toHaveBeenCalledWith({ ...actor, userId: "U_other" }, { text: "同意" });
    expect(client.chat.postEphemeral).toHaveBeenCalledWith({ channel: actor.channelId, user: "U_other", text: "仅限本人" });
    controls.check.mockRejectedValueOnce(new Error("问题已更新"));
    await click(buttons.at(-1)!);
    expect(client.views.open).toHaveBeenCalledOnce();
    expect(respond).toHaveBeenCalledWith({ response_type: "ephemeral", replace_original: false, text: "问题已更新" });
    expect(client.chat.update).not.toHaveBeenCalled();
  });

  it("卡片刷新失败时提示答复已收到，不重复提交用户决定", async () => {
    const { buttons, client, controls, click, respond } = simulateCard();
    client.chat.update.mockRejectedValueOnce(new Error("offline"));
    client.chat.postEphemeral.mockRejectedValueOnce(new Error("offline"));
    await click(buttons[0]!);
    expect(controls.reply).toHaveBeenCalledOnce();
    expect(client.chat.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("答复已收到") }));
    expect(respond).not.toHaveBeenCalled();
  });

  it("紧跟中文问号的裸 MR 地址可点击，并保留原文中的合入边界", () => {
    const { card } = simulateCard(
      `## 待你决定 · 官网博客\n\n是否同意将 Draft MR !439（550197ca）合入 master？${mr} 当前尚未合入或发布。`,
    );
    expect(card.blocks[1]).toMatchObject({
      type: "section", text: { text: `是否同意将 Draft MR !439（550197ca）合入 master？<${mr}|查看 MR !439> 当前尚未合入或发布。` },
    });
  });

  it("超长问题仍完整按消息分段展示，不把授权按钮放在缺少依据的首条消息上", () => {
    const long = "## 待你决定 · 长报告\n\n" + "详细依据。".repeat(3_000) + "\n\n是否合入？\n\n- 合入（推荐）\n- 等待";
    const messages = decisionMessages(long, deliveryId);
    expect(messages.length).toBeGreaterThan(1);
    expect(messages.map(({ text }) => text).join("")).toBe(long);
    expect(messages.flatMap(({ blocks }) => blocks).some((block) => block.type === "actions")).toBe(false);
  });
});
