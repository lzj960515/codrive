// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Settings, ProjectInfo } from "../../web/settings.js";
import { createProjectDetailView } from "../../src/interfaces/http/project-detail-view.js";
import { api, command } from "../../web/shared.js";

vi.mock("../../web/shared.js", () => ({
  api: vi.fn(), command: vi.fn(), Markdown: () => null, Decision: () => null,
  label: (x: string) => x, formatTime: (x: string) => x,
}));

const models = [
  {
    id: "gpt-6-astra", displayName: "GPT-6 Astra", description: "", isDefault: true,
    defaultReasoningEffort: "low" as const,
    supportedReasoningEfforts: [
      { reasoningEffort: "low" as const, description: "Fast" },
      { reasoningEffort: "high" as const, description: "Thorough" },
      { reasoningEffort: "ultra" as const, description: "Deepest" },
    ],
  },
  {
    id: "other", displayName: "Other", description: "", isDefault: false,
    defaultReasoningEffort: "low" as const,
    supportedReasoningEfforts: [
      { reasoningEffort: "low" as const, description: "Fast" },
      { reasoningEffort: "high" as const, description: "Thorough" },
    ],
  },
];

const saved = { primary: "gpt-6-astra", fallback: "other", primaryReasoningEffort: "ultra", fallbackReasoningEffort: "high" };
const settings = { maxConcurrentTasks: 4, models: saved };
const slack = { enabled: true, configured: true, connected: true, teamId: "T1", authorizedUserId: "U1", projectBindings: [] };
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const click = async (selector: string) => act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click(); });
function change(name: string, value: string) {
  const input = field(name);
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("运行设置", () => {
  let root: ReturnType<typeof createRoot>;
  let availableModels = models;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    availableModels = models;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    vi.mocked(api).mockImplementation(async path => path === "/api/system/settings" ? { settings, availableModels } : slack);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("更换模型后只清掉该模型不支持的推理强度，使用默认值时省略字段", async () => {
    await act(async () => root.render(createElement(Settings, { connectionRevision: 0 })));
    expect(field("primaryReasoningEffort").textContent).toContain("模型默认（low）");
    change("primary", "other");
    expect(field("primaryReasoningEffort").value).toBe("");
    expect(field("fallbackReasoningEffort").value).toBe("high");
    change("primary", "gpt-6-astra");
    vi.mocked(command).mockResolvedValue({ settings, availableModels });
    await click('#settings-form button[type="submit"]');
    expect(command).toHaveBeenCalledWith("system.update_settings", {
      maxConcurrentTasks: 4, models: { primary: "gpt-6-astra", fallback: "other", fallbackReasoningEffort: "high" },
    });
  });

  it("刷新和重连保留并发数、模型和 Slack 连接草稿，模型下架后原选择仍可见", async () => {
    await act(async () => root.render(createElement(Settings, { connectionRevision: 0 })));
    field("maxConcurrentTasks").value = "7";
    field("appToken").value = "pending-token";
    change("primaryReasoningEffort", "high");
    availableModels = [...models, { ...models[0]!, id: "new", displayName: "New Model" }];
    await click("#models-refresh");
    expect(field("primary").textContent).toContain("New Model");
    expect(field("primaryReasoningEffort").value).toBe("high");
    availableModels = [models[1]!];
    await act(async () => root.render(createElement(Settings, { connectionRevision: 1 })));
    expect(field("primary").value).toBe("gpt-6-astra");
    expect(field("primary").textContent).toContain("当前不可用");
    expect(field("primaryReasoningEffort").value).toBe("");
    expect(field("fallbackReasoningEffort").value).toBe("high");
    expect(field("maxConcurrentTasks").value).toBe("7");
    expect(field("appToken").value).toBe("pending-token");
  });

  it("同一工作区允许留空已有 Token，意外刷新不提交，保存后清空敏感输入", async () => {
    await act(async () => root.render(createElement(Settings, { connectionRevision: 0 })));
    expect(field("appToken").required).toBe(false);
    field("appToken").value = "xapp-test";
    await click("#slack-refresh-status");
    expect(command).not.toHaveBeenCalled();
    vi.mocked(command).mockResolvedValue(slack);
    await click('#slack-settings-form button[type="submit"]');
    expect(command).toHaveBeenCalledWith("slack.configure", {
      teamId: "T1", authorizedUserId: "U1", enabled: true, botToken: "", appToken: "xapp-test",
    });
    expect(field("appToken").value).toBe("");
  });

  it("继承全局时项目路由不可编辑，切换开关不丢失项目草稿", async () => {
    const now = "2026-12-22T00:00:00Z";
    const product = createProjectDetailView({
      project: { id: "one", name: "项目", repositoryPath: "/project", defaultBranch: "main",
        status: "idle", scheduling: "running", requestedAction: null,
        planning: { revision: 1, changedAt: now, changeReason: "project_registered" },
        productFacts: { revision: 1, digest: "abc", changedAt: now },
        createdAt: now, updatedAt: now },
      tasks: [], milestones: [],
    }, "# 项目");
    await act(async () => root.render(createElement(ProjectInfo, {
      product, backUrl: "/", connectionRevision: 0, refreshProject: vi.fn(), onArchive: vi.fn(),
      projectSettings: { globalModels: saved, availableModels, settings: { source: "global", modelConfig: null, effectiveModels: saved } },
    })));
    for (const name of ["primary", "fallback", "primaryReasoningEffort", "fallbackReasoningEffort"]) expect(field(name).disabled).toBe(true);
    await click('[name="inheritGlobal"]');
    change("primaryReasoningEffort", "high");
    await click('[name="inheritGlobal"]');
    await click('[name="inheritGlobal"]');
    expect(field("primaryReasoningEffort").value).toBe("high");
  });
});
