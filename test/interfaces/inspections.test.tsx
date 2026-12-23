// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Decision, Markdown, label } from "../../web/shared";
import { TaskPanel } from "../../web/details";
import Inspections from "../../web/inspections";
import type { Detail, Snapshot } from "../../web/useWorkspace";

let host: HTMLDivElement;
let root: Root;
const send = vi.fn<typeof fetch>();
const target = { scope: "task" as const, id: "a", reportOpportunityId: "first" };
const question = "**停止旧活动的投递吗？**\n\n- 停止新增免邮券作业（推荐）\n- 仅核对积压\n- 保留现有投递";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", send);
  send.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function write(input: HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("普通任务继续使用 AI 写入的选项原文，只把所选行动交给当前问题", async () => {
  const onSent = vi.fn();
  send.mockResolvedValue(new Response("{}"));
  act(() => root.render(<Decision {...{ question, target, onSent }} />));
  const choices = host.querySelectorAll<HTMLButtonElement>("[data-decision-choice]");
  expect(Array.from(choices, (b) => b.dataset.decisionChoice)).toEqual([
    "停止新增免邮券作业",
    "仅核对积压",
    "保留现有投递",
  ]);
  await act(async () => choices[1]!.click());
  expect(onSent).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({
    type: "decision.reply",
    payload: { ...target, message: "仅核对积压" },
  });
});
it.each(["按你的建议来", "举例说明"])("巡检任务详情将「%s」原话直接发给本次问题", async (message) => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  }
  const refresh = vi.fn();
  const detail = {
    task: { id: "a", source: { kind: "inspection", requestId: "2026-12-22" }, status: "waiting_for_input" },
    activities: [],
    decisionReply: target,
    currentDecisionRequest: { evidence: { question: "积压都来自旧活动。我建议停止投递，可以吗？" } },
  } as unknown as Detail;
  send.mockResolvedValue(new Response("{}"));
  act(() => root.render(
    <TaskPanel detail={detail} activity={null} archived={false} onClose={vi.fn()} refresh={refresh} />
  ));
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("button"));
  const shortcut = buttons.find((button) => button.textContent === message);
  expect(shortcut).toBeDefined();
  await act(async () => shortcut!.click());
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({
    type: "decision.reply",
    payload: { ...target, message },
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});
it("开放问题直接输入，发送失败保留原文，切换到新问题时清空", async () => {
  send.mockResolvedValue(new Response('{"error":"会话正在运行"}', { status: 409 }));
  const show = (id: string) =>
    act(() =>
      root.render(
        <Decision
          question="还有什么需要核对？"
          target={{ ...target, reportOpportunityId: id }}
          onSent={vi.fn()}
        />
      )
    );
  show("first");
  expect(host.querySelector("[data-decision-choice]")).toBeNull();
  const input = host.querySelector("textarea")!;
  write(input, "核对实际领取情况");
  await act(async () => host.querySelector<HTMLButtonElement>("form button")!.click());
  expect(input.value).toBe("核对实际领取情况");
  expect(host.textContent).toContain("会话正在运行");
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body)).payload.message).toBe(input.value);
  show("second");
  expect(host.querySelector("textarea")?.value).toBe("");
});
it("仅允许网页链接，外部日志中的标签和图片保持文本", () => {
  act(() =>
    root.render(
      <Markdown
        text={
          "[MR](https://gitlab.com/test) [危险](javascript:alert(1)) ![示意](https://example.com/image.png) <img src=x onerror=alert(1)>"
        }
      />
    )
  );
  expect(host.querySelectorAll("a")).toHaveLength(1);
  expect(host.querySelector("a")?.href).toBe("https://gitlab.com/test");
  expect(host.querySelector("img")).toBeNull();
});
it("另一任务进入待决定时保留正在阅读的原文、焦点和输入，不重取报告或正文", async () => {
  const task = {
    id: "a",
    title: "免邮券积压",
    source: { kind: "inspection", requestId: "2026-12-22" },
    status: "waiting_for_input",
    updatedAt: "2026-12-22T01:00:00Z",
  };
  send.mockImplementation(async (path) =>
    Response.json(
      String(path).endsWith("/inspection-scope") ? { scope: null } :
      String(path).includes("/inspections")
        ? { dates: ["2026-12-22"], report: { date: "2026-12-22", markdown: "订单检查", taskIds: ["a", "b"] } }
        : {
            task,
            activities: [],
            decisionReply: target,
            currentDecisionRequest: { threadId: "thread1", evidence: { question } },
            taskDocumentContent: "原始证据",
          }
    )
  );
  const props = {
    date: null,
    item: null,
    revision: 0,
    select: vi.fn(),
    openTask: vi.fn(),
    label,
    refresh: vi.fn(),
  };
  async function render(status: string, revision = 0) {
    const snapshot = {
      project: { id: "sample", scheduling: "running" },
      tasks: [{ ...task, id: "b", status }, task],
    } as unknown as Snapshot;
    await act(async () => root.render(<Inspections {...props} snapshot={snapshot} revision={revision} />));
  }
  await render("investigating");
  expect(host.querySelector("article li")?.textContent).toBe("停止新增免邮券作业（推荐）");
  const shortcuts = Array.from(host.querySelectorAll<HTMLButtonElement>("article section button"))
    .filter((button) => button.textContent);
  expect(shortcuts.map((button) => button.textContent)).toEqual(["按你的建议来", "举例说明"]);
  const input = host.querySelector("textarea")!;
  input.focus();
  write(input, "先补充证据");
  expect(shortcuts.every((button) => button.disabled)).toBe(true);
  const source = host.querySelector("details")!;
  source.open = true;
  await render("waiting_for_input");
  expect(host.querySelector("textarea")).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("先补充证据");
  expect(host.querySelector("details")?.open).toBe(true);
  expect(send.mock.calls.map(([url]) => String(url)).sort()).toEqual([
    "/api/projects/sample/inspection-scope", "/api/projects/sample/inspections", "/api/tasks/a",
  ]);
  await render("waiting_for_input", 1);
  expect(send.mock.calls.some(([path]) => String(path).endsWith("/inspections?date=2026-12-22"))).toBe(true);
  expect(host.querySelector("textarea")).toBe(input);
  expect(input.value).toBe("先补充证据");
  await act(async () => host.querySelector<HTMLButtonElement>("form button")!.click());
  expect(JSON.parse(String(send.mock.calls.at(-1)![1]!.body))).toEqual({
    type: "decision.reply",
    payload: { ...target, message: "先补充证据" },
  });
});
