// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemUpdate } from "../../web/settings.js";
import type { SystemUpdateService } from "../../src/application/system-update-service.js";

type System = Awaited<ReturnType<SystemUpdateService["read"]>>;

describe("系统更新", () => {
  let root: ReturnType<typeof createRoot>;
  const element = (id: string) => document.getElementById("update-" + id)!;
  const render = (system: System) => act(() => root.render(createElement(SystemUpdate, {system, refreshSystem: vi.fn()})));
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });
  it("单独缺少 Hook 时可以同步托管资源", () => {
    render(systemUpdate("current", "missing"));
    expect(element("skills").textContent).toContain("4");
    expect(element("hook").textContent).toContain("待补齐");
    expect(element("primary").textContent).toBe("补齐托管资源");
    expect(element("primary").hasAttribute("disabled")).toBe(false);
  });
  it("当前版本且资源完整时不重复升级", () => {
    render(systemUpdate("current", "current"));
    expect(element("hook").textContent).toContain("已启用");
    expect(element("primary").textContent).toBe("已是最新版");
    expect(element("primary").hasAttribute("disabled")).toBe(true);
  });
  it("已安装但未信任时指引审核", () => {
    render(systemUpdate("current", "current", "review_required"));
    expect(element("hook").textContent).toContain("待 Codex 信任");
    expect(element("trigger").dataset.state).toBe("attention");
    expect(element("hook-trust").textContent).toContain("/hooks");
    expect(element("primary").hasAttribute("disabled")).toBe(true);
  });
  it("冲突时保留本地 Hook 并显示冲突路径", () => {
    render(systemUpdate("current", "conflict"));
    expect(element("skills").textContent).toContain("4");
    expect(element("hook").textContent).toContain("存在冲突");
    expect(element("conflict").textContent).toContain("/hooks.json");
    expect(element("primary").hasAttribute("disabled")).toBe(true);
  });
  it.each([["stopping", "正在停止旧服务"], ["migrating", "正在迁移本地状态"]] as const)("展示 %s 更新进度并锁定操作", (phase, title) => {
    const current = systemUpdate("current", "current");
    const updatedAt = "2026-08-17T01:00:00.000Z";
    render({...current, upgrade: {
      operationId: "upgrade", startedAt: updatedAt, targetVersion: "0.8.0", phase, updatedAt,
      phaseStartedAt: { [phase]: updatedAt },
    }});
    expect(element("trigger").textContent).toContain(title);
    expect(element("timeline").textContent).toContain(title);
    expect(element("primary").hasAttribute("disabled")).toBe(true);
  });
});

function systemUpdate(
  skillState: "missing" | "outdated" | "current" | "conflict",
  hookState: "missing" | "outdated" | "current" | "conflict",
  hookRuntimeState:
    | "ready"
    | "review_required"
    | "disabled"
    | "missing"
    | "unavailable" = "ready",
): System {
  const resourcesState = [skillState, hookState].includes("conflict")
    ? "conflict"
    : [skillState, hookState].includes("missing")
      ? "missing"
      : [skillState, hookState].includes("outdated")
        ? "outdated"
        : "current";
  const skills = {
    state: skillState,
    bundledVersion: "0.7.1",
    installedVersion: skillState === "missing" ? null : "0.7.1",
    managedSkillCount: 4,
    conflictPaths: skillState === "conflict" ? ["/skills/codrive-task"] : [],
  };
  const hook: System["resources"]["hook"] = {
    state: hookState,
    bundledVersion: "0.7.1",
    installedVersion: hookState === "missing" ? null : "0.7.1",
    managedHookCount: 1,
    conflictPaths: hookState === "conflict" ? ["/hooks.json"] : [],
  };
  return {
    version: {
      currentVersion: "0.7.1",
      latestVersion: "0.7.1",
      updateAvailable: false,
      lastCheckedAt: "2026-08-17T00:00:00.000Z",
      lastSuccessfulCheckAt: "2026-08-17T00:00:00.000Z",
      checkError: null,
      checking: false,
    },
    upgrade: null,
    resources: {
      state: resourcesState,
      bundledVersion: "0.7.1",
      managedSkillCount: 4,
      managedHookCount: 1,
      conflictPaths: [...skills.conflictPaths, ...hook.conflictPaths],
      skills,
      hook,
    },
    hookRuntime: {
      state: hookRuntimeState,
      definitionCount: hookRuntimeState === "missing" ? 3 : 4,
    },
  };
}
