import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CodexAppServerClient } from "../../src/infrastructure/codex-app-server-client.js";

describe("CodexAppServerClient", () => {
  it.each([
    {
      scenario: "使用原生阶段保留完整最终答复",
      messages: [
        { phase: "commentary", text: "我先核实账号。" },
        { phase: null, text: "查询已完成。" },
        { phase: "final_answer", text: "费用为 162.51 美元。\n\n主要费用是 RDS。" },
      ],
      expected: "费用为 162.51 美元。\n\n主要费用是 RDS。",
    },
    {
      scenario: "未知阶段沿用最后一条完整消息",
      messages: [{ phase: null, text: "查询中。" }, { phase: null, text: "费用为 162.51 美元。" }],
      expected: "费用为 162.51 美元。",
    },
    {
      scenario: "只有过程说明时保持正文为空",
      messages: [{ phase: "commentary", text: "查询中。" }],
      expected: "",
    },
  ])("恢复读取最终答复：$scenario", async ({ messages, expected }) => {
    const directory = await mkdtemp(join(tmpdir(), "codrive-final-answer-"));
    const executable = join(directory, "fake-codex.mjs");
    const items = messages.map((message, index) => ({ type: "agentMessage", id: `message-${index}`, ...message }));
    await writeFile(executable, fakeAppServer(join(directory, "requests.ndjson"), items), "utf8");
    await chmod(executable, 0o755);
    const client = new CodexAppServerClient({ executable });
    try {
      expect(await client.readTurnText("thread_1", "turn_completed")).toBe(expected);
    } finally {
      await client.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports actual thread settings and usage, while a restarted client leaves unknown metrics empty", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codrive-status-client-"));
    const executable = join(directory, "fake-status-codex.mjs");
    await writeFile(executable, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
lines.on('line', (line) => {
  const request = JSON.parse(line);
  if (!('id' in request)) return;
  if (request.method === 'thread/start') {
    send({id:request.id,result:{thread:{id:'status-thread'},approvalPolicy:'on-request',sandbox:{type:'readOnly',networkAccess:false}}});
    return;
  }
  if (request.method === 'thread/name/set') {
    send({method:'thread/tokenUsage/updated',params:{threadId:'status-thread',turnId:'turn-status',tokenUsage:{
      total:{totalTokens:500000,inputTokens:450000,cachedInputTokens:300000,cacheWriteInputTokens:0,outputTokens:50000,reasoningOutputTokens:10000},
      last:{totalTokens:12300,inputTokens:12000,cachedInputTokens:11000,cacheWriteInputTokens:0,outputTokens:300,reasoningOutputTokens:100},modelContextWindow:200000}}});
    send({id:request.id,result:{}});
    return;
  }
  if (request.method === 'thread/read') {
    send({id:request.id,result:{thread:{id:'status-thread',model:'reported-model',reasoningEffort:'medium',cwd:'/workspace/status',status:{type:'idle'}}}});
    return;
  }
  send({id:request.id,result:{}});
});
`, "utf8");
    await chmod(executable, 0o755);
    const client = new CodexAppServerClient({ executable });
    try {
      await client.startThread("/workspace/status", "Status");
      expect(await client.readThreadRuntime("status-thread")).toMatchObject({
        model: "reported-model", reasoningEffort: "medium", cwd: "/workspace/status", status: "idle",
        approvalPolicy: "on-request", sandboxPolicy: "readOnly",
        tokenUsage: { total: { totalTokens: 500000 }, last: { totalTokens: 12300 }, modelContextWindow: 200000 },
      });
      await client.stop();
      expect(await client.readThreadRuntime("status-thread")).toMatchObject({
        model: "reported-model", reasoningEffort: "medium", tokenUsage: null, approvalPolicy: null, sandboxPolicy: null,
      });
    } finally { await client.stop(); }
  });

  it("恢复扫描跨页识别已排队的通知，只追加新一轮消息，传递入队失败", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codrive-queue-"));
    const tracePath = join(directory, "requests.ndjson");
    const executable = join(directory, "fake-codex.mjs");
    await writeFile(executable, fakeAppServer(tracePath), { mode: 0o755 });
    const client = new CodexAppServerClient({ executable });
    try {
      await client.queueMessage("thread_1", "接收第一轮审查");
      await client.queueMessage("thread_1", "接收第二轮审查");
      await expect(client.queueMessage("archived", "接收第三轮审查")).rejects.toThrow(/thread archived/);
      const writes = (await readFile(tracePath, "utf8")).trim().split("\n")
        .map(line => JSON.parse(line))
        .filter(request => request.method !== "thread/queue/list" && request.method.startsWith("thread/"));
      expect(writes).toMatchObject([
        { method: "thread/queue/add", params: { threadId: "thread_1", input: [{ text: "接收第二轮审查" }] } },
        { method: "thread/queue/add", params: { threadId: "archived", input: [{ text: "接收第三轮审查" }] } },
      ]);
    } finally {
      await client.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("names persistent task threads for Codex App visibility", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codrive-app-server-"));
    const tracePath = join(directory, "requests.ndjson");
    const executable = join(directory, "fake-codex.mjs");
    await writeFile(executable, fakeAppServer(tracePath), "utf8");
    await chmod(executable, 0o755);

    const client = new CodexAppServerClient({ executable });
    try {
      const threadId = await client.startThread("/workspace/game", "Game task");
      await client.setThreadName(threadId, "[review] Game task");
    } finally {
      await client.stop();
    }

    const requests = (await readFile(tracePath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; params: unknown });
    expect(
      requests
        .filter(({ method }) => method === "thread/name/set")
        .map(({ params }) => params),
    ).toEqual([
      { threadId: "thread_1", name: "Game task" },
      { threadId: "thread_1", name: "[review] Game task" },
    ]);
  });

  it("grants autonomous turns the Git and local API access required by Codrive", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codrive-app-server-"));
    const tracePath = join(directory, "requests.ndjson");
    const executable = join(directory, "fake-codex.mjs");
    await writeFile(executable, fakeAppServer(tracePath), "utf8");
    await chmod(executable, 0o755);

    const client = new CodexAppServerClient({ executable });
    try {
      const threadId = await client.startThread("/workspace/game", "Game task");
      await client.resumeThread(threadId, "/workspace/game/.worktrees/task");
      const turnId = await client.startTurn(
        threadId,
        "/workspace/game/.worktrees/task",
        "请使用 $codrive-task 处理任务 task_1 的当前阶段。",
        "gpt-6-astra",
        "ultra",
      );
      await expect(client.listModels()).resolves.toEqual([
        {
          id: "gpt-6-astra",
          displayName: "GPT-6-Astra",
          description: "Frontier coding model",
          isDefault: true,
          supportedReasoningEfforts: [{ reasoningEffort: "low", description: "Fast" }, { reasoningEffort: "ultra", description: "Deepest" }],
          defaultReasoningEffort: "low",
        },
        {
          id: "gpt-5.6-terra",
          displayName: "GPT-5.6-Terra",
          description: "Balanced coding model",
          isDefault: false,
          supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }],
          defaultReasoningEffort: "medium",
        },
      ]);
      await expect(client.listHooks(["/workspace/game"])).resolves.toEqual([
        {
          eventName: "preToolUse",
          command: 'node "/home/user/.codex/hooks/codrive/codrive-activity-hook.mjs"',
          statusMessage: "Reporting Codrive activity",
          enabled: true,
          trustStatus: "trusted",
        },
        ...["mcpTool", "prompt", "agent"].map(() => ({
          eventName: "preToolUse",
          command: null,
          statusMessage: "Reporting Codrive activity",
          enabled: true,
          trustStatus: "trusted",
        })),
      ]);
      await expect(
        client.hasSkill("/workspace/game", "code-review"),
      ).resolves.toBe(true);
      await expect(
        client.hasSkill("/workspace/game", "disabled-review"),
      ).resolves.toBe(false);
      await expect(client.isThreadActive(threadId)).resolves.toBe(true);
      await expect(client.readTurnStatus(threadId, turnId)).resolves.toBe(
        "inProgress",
      );
      await expect(client.readTurnSnapshot(threadId, turnId)).resolves.toEqual({
        threadStatus: "active",
        activeTurnIds: ["turn_1"],
        turn: {
          id: "turn_1",
          status: "inProgress",
          items: [{ type: "fileChange", status: "inProgress" }],
        },
      });
      for (const status of ["completed", "interrupted", "failed"] as const) {
        await expect(
          client.readTurnSnapshot(threadId, `turn_${status}`),
        ).resolves.toMatchObject({
          threadStatus: "active",
          activeTurnIds: ["turn_1"],
          turn: { id: `turn_${status}`, status },
        });
      }
      await expect(
        client.readTurnSnapshot(threadId, "turn_missing"),
      ).resolves.toMatchObject({ turn: null });
      await expect(
        client.readTurnSnapshot("thread_not_loaded", "turn_completed"),
      ).resolves.toEqual({
        threadStatus: "notLoaded",
        activeTurnIds: [],
        turn: {
          id: "turn_completed",
          status: "completed",
          items: [],
        },
      });
      await client.startTurn(threadId, "/workspace/game", "Continue with model default", "gpt-5.6-terra");
      await client.interruptTurn(threadId, turnId);
    } finally {
      await client.stop();
    }

    const requests = (await readFile(tracePath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; params: unknown });
    const startThread = requests.find(({ method }) => method === "thread/start");
    const setThreadName = requests.find(({ method }) => method === "thread/name/set");
    const resumeThread = requests.find(({ method }) => method === "thread/resume");
    const startTurn = requests.find(({ method }) => method === "turn/start");
    const interruptTurn = requests.find(({ method }) => method === "turn/interrupt");
    const readThreads = requests.filter(({ method }) => method === "thread/read");

    expect(startThread?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "danger-full-access",

    });
    expect(startThread?.params).not.toHaveProperty("ephemeral");
    expect(setThreadName?.params).toEqual({ threadId: "thread_1", name: "Game task" });
    expect(resumeThread?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "danger-full-access",
    });
    expect(startTurn?.params).toMatchObject({
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
      model: "gpt-6-astra",
      effort: "ultra",
    });
    expect(requests.filter(({ method }) => method === "turn/start").at(-1)?.params)
      .toMatchObject({ model: "gpt-5.6-terra", effort: "medium" });
    expect(
      requests
        .filter(({ method }) => method === "model/list")
        .map(({ params }) => params),
    ).toEqual([
      { includeHidden: false },
      { includeHidden: false, cursor: "page_2" },
      { includeHidden: false },
      { includeHidden: false, cursor: "page_2" },
    ]);
    expect(requests.find(({ method }) => method === "hooks/list")?.params).toEqual({
      cwds: ["/workspace/game"],
    });
    expect(
      requests
        .filter(({ method }) => method === "skills/list")
        .map(({ params }) => params),
    ).toEqual([
      { cwds: ["/workspace/game"] },
      { cwds: ["/workspace/game"] },
    ]);
    expect(interruptTurn?.params).toEqual({
      threadId: "thread_1",
      turnId: "turn_1",
    });
    expect(readThreads.map(({ params }) => params)).toEqual([
      { threadId: "thread_1" },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_1", includeTurns: true },
      { threadId: "thread_not_loaded", includeTurns: true },
    ]);
  });
});

function fakeAppServer(tracePath: string, completedItems: Array<Record<string, unknown>> = []): string {
  return `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const tracePath = ${JSON.stringify(tracePath)};
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const request = JSON.parse(line);
  appendFileSync(tracePath, JSON.stringify(request) + "\\n");
  if (!("id" in request)) return;

  let result = {};
  if (request.method === "thread/queue/list") {
    const secondPage = request.params.cursor === "next";
    const text = secondPage ? "接收第一轮审查" : "用户的其他消息";
    result = { data: [{ input: [{ type: "text", text }] }], nextCursor: secondPage ? null : "next" };
  }
  if (request.method === "thread/queue/add" && request.params.threadId === "archived") {
    process.stdout.write(JSON.stringify({ id: request.id, error: { message: "thread archived" } }) + "\\n");
    return;
  }
  if (request.method === "thread/start") result = { thread: { id: "thread_1" } };
  if (request.method === "thread/resume") result = { thread: { id: request.params.threadId } };
  if (request.method === "turn/start") result = { turn: { id: "turn_1" } };
  if (request.method === "model/list") result = request.params.cursor === "page_2"
    ? {
        data: [
          { id: "gpt-5.6-terra", model: "gpt-5.6-terra", displayName: "GPT-5.6-Terra", description: "Balanced coding model", hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }], defaultReasoningEffort: "medium" }
        ],
        nextCursor: null
      }
    : {
        data: [
          { id: "gpt-6-astra", model: "gpt-6-astra", displayName: "GPT-6-Astra", description: "Frontier coding model", hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low", description: "Fast" }, { reasoningEffort: "ultra", description: "Deepest" }], defaultReasoningEffort: "low" }
        ],
        nextCursor: "page_2"
      };
  if (request.method === "hooks/list") result = { data: [{ cwd: request.params.cwds[0], warnings: [], errors: [], hooks: [{ handlerType: "command", eventName: "preToolUse", command: "node \\\"/home/user/.codex/hooks/codrive/codrive-activity-hook.mjs\\\"", statusMessage: "Reporting Codrive activity", enabled: true, trustStatus: "trusted" }, ...["mcpTool", "prompt", "agent"].map((handlerType) => ({ handlerType, eventName: "preToolUse", statusMessage: "Reporting Codrive activity", enabled: true, trustStatus: "trusted", ...(handlerType === "mcpTool" ? { server: "example", tool: "check" } : {}) }))] }] };
  if (request.method === "skills/list") result = { data: [{ cwd: request.params.cwds[0], errors: [], skills: [
    { name: "code-review", description: "Review code", path: "/home/user/.agents/skills/code-review/SKILL.md", scope: "user", enabled: true },
    { name: "disabled-review", description: "Disabled review", path: "/home/user/.agents/skills/disabled-review/SKILL.md", scope: "user", enabled: false }
  ] }] };
  if (request.method === "thread/read") result = request.params.threadId === "thread_not_loaded"
    ? { thread: { status: { type: "notLoaded" }, turns: [
        { id: "turn_completed", status: "completed", startedAt: 1786841900, completedAt: 1786841950, items: [] }
      ] } }
    : { thread: { status: { type: "active", activeFlags: [] }, turns: [
        { id: "turn_1", status: "inProgress", startedAt: 1786842000, completedAt: null, items: [{ type: "fileChange", id: "item_1", changes: [{ path: "SECRET_PATH" }], status: "inProgress" }] },
        { id: "turn_completed", status: "completed", startedAt: 1786841900, completedAt: 1786841950, items: ${JSON.stringify(completedItems)} },
        { id: "turn_interrupted", status: "interrupted", startedAt: 1786841800, completedAt: 1786841850, items: [] },
        { id: "turn_failed", status: "failed", startedAt: 1786841700, completedAt: 1786841750, items: [] }
      ] } };
  process.stdout.write(JSON.stringify({ id: request.id, result }) + "\\n");
  if (request.method === "thread/start") {
    process.stdout.write(JSON.stringify({ method: "item/started", params: { threadId: "thread_1", turnId: "turn_1", startedAtMs: 1786842001000, item: { type: "commandExecution", id: "item_search", command: "SECRET_QUERY", commandActions: [{ type: "search", command: "SECRET_QUERY", query: "SECRET_QUERY", path: "/workspace" }] } } }) + "\\n");
    process.stdout.write(JSON.stringify({ method: "item/started", params: { threadId: "thread_1", turnId: "turn_1", startedAtMs: 1786842002000, item: { type: "commandExecution", id: "item_test", command: "pnpm test -- SECRET_SUITE", commandActions: [] } } }) + "\\n");
  }
});
`;
}
