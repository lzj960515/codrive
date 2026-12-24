import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

import type {
  CodexGateway,
  CodexModelOption,
  CodexTurnSnapshot,
  CodexTurnStatus,
  CodexThreadRuntimeStatus,
} from "../application/codex-gateway.js";
import type { InitializeResponse } from "./app-server-protocol/InitializeResponse.js";
import type { ModelListResponse } from "./app-server-protocol/v2/ModelListResponse.js";
import type { HooksListResponse } from "./app-server-protocol/v2/HooksListResponse.js";
import type { SkillsListResponse } from "./app-server-protocol/v2/SkillsListResponse.js";
import type { ThreadQueueAddParams } from "./app-server-protocol/v2/ThreadQueueAddParams.js";
import type { ThreadQueueListResponse } from "./app-server-protocol/v2/ThreadQueueListResponse.js";
import type { ThreadReadResponse } from "./app-server-protocol/v2/ThreadReadResponse.js";
import type { ThreadStartResponse } from "./app-server-protocol/v2/ThreadStartResponse.js";
import type { ThreadTokenUsageUpdatedNotification } from "./app-server-protocol/v2/ThreadTokenUsageUpdatedNotification.js";
import type { ThreadTokenUsage } from "./app-server-protocol/v2/ThreadTokenUsage.js";
import type { ThreadSettingsUpdatedNotification } from "./app-server-protocol/v2/ThreadSettingsUpdatedNotification.js";
import { CodexThreadSession } from "./codex-thread-session.js";
import { finalAnswerText } from "../application/codex-final-answer.js";
import {
  JsonRpcConnection,
  type JsonRpcNotification,
} from "./json-rpc-connection.js";
import type { ReasoningEffort } from "../domain/types.js";
import type { RuntimeHookDefinition } from "../domain/managed-hook.js";

export interface CodexAppServerOptions {
  executable?: string;
  version?: string;
  onStderr?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
}

export class CodexAppServerClient implements CodexGateway {
  private process: ChildProcessWithoutNullStreams | null = null;
  private connection: JsonRpcConnection | null = null;
  private readonly notifications = new EventEmitter();
  private starting: Promise<void> | null = null;
  private stopping = false;
  private readonly sessions = new Map<string, CodexThreadSession>();
  private readonly tokenUsage = new Map<string, ThreadTokenUsage>();
  private readonly permissions = new Map<string, { approvalPolicy: string | null; sandboxPolicy: string | null }>();

  constructor(private readonly options: CodexAppServerOptions = {}) {}

  async start(): Promise<void> {
    if (this.connection) {
      return;
    }
    if (this.starting) {
      return this.starting;
    }
    this.stopping = false;
    this.starting = this.startProcess();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async startProcess(): Promise<void> {
    const command = resolveCodexCommand(this.options.executable);
    this.process = spawn(command.executable, [...command.args, "app-server", "-c", "thread_unload_delay_secs=0"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: this.options.env ?? process.env,
    });
    this.process.stderr.on("data", (data: Buffer) => {
      this.options.onStderr?.(data.toString("utf8"));
    });
    this.connection = new JsonRpcConnection(this.process.stdout, this.process.stdin);
    this.connection.onNotification((notification) => {
      this.handleNotification(notification);
    });
    this.process.once("exit", (code, signal) => {
      this.connection?.close(
        new Error(`Codex App Server exited (${code ?? signal ?? "unknown"})`),
      );
      this.disconnectSessions(new Error("Codex App Server disconnected"));
      this.connection = null;
      this.process = null;
      if (!this.stopping) {
        this.notifications.emit("notification", {
          method: "transport/disconnected",
          params: { code, signal },
        } satisfies JsonRpcNotification);
      }
    });

    await this.connection.request<InitializeResponse>("initialize", {
      clientInfo: {
        name: "codrive",
        title: "Codrive",
        version: this.options.version ?? "0.1.0",
      },
      capabilities: {
        // 内置 Codex 的 thread/queue/list 和 thread/queue/add 要求此客户端能力。
        experimentalApi: true,
        requestAttestation: false,
      },
    });
    this.connection.notify("initialized", {});
  }

  async startThread(
    cwd: string,
    title: string,
  ): Promise<string> {
    await this.start();
    const connection = this.requireConnection();
    const response = await connection.request<ThreadStartResponse>("thread/start", {
      cwd,
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      serviceName: "codrive",
    });
    if (!this.permissions.has(response.thread.id)) {
      this.permissions.set(response.thread.id, {
        approvalPolicy: approvalDescription(response.approvalPolicy),
        sandboxPolicy: response.sandbox?.type ?? null,
      });
    }
    this.sessions.set(response.thread.id, new CodexThreadSession(connection, response.thread.id, true));
    await this.setThreadName(response.thread.id, title);
    return response.thread.id;
  }

  async resumeThread(threadId: string, cwd: string): Promise<void> {
    await this.start();
    await this.session(threadId).resume(cwd);
  }

  async setThreadName(threadId: string, name: string): Promise<void> {
    await this.start();
    await this.requireConnection().request("thread/name/set", {
      threadId,
      name,
    });
  }

  /** 由持有会话的 App Server 消费。恢复扫描时跳过仍在原生队列里的同一条通知。 */
  async queueMessage(threadId: string, text: string): Promise<void> {
    await this.start();
    const connection = this.requireConnection();
    let cursor: string | null = null;
    do {
      const page: ThreadQueueListResponse = await connection.request("thread/queue/list", { threadId, cursor });
      if (page.data.some(({ input }) =>
        input.length === 1 && input[0]?.type === "text" && input[0].text === text,
      )) return;
      cursor = page.nextCursor;
    } while (cursor);

    await connection.request("thread/queue/add", {
      threadId,
      clientUserMessageId: randomUUID(),
      input: [{ type: "text", text, text_elements: [] }],
    } satisfies ThreadQueueAddParams);
  }

  async startTurn(
    threadId: string,
    cwd: string,
    prompt: string,
    model: string,
    reasoningEffort?: ReasoningEffort,
  ): Promise<string> {
    await this.start();
    const effort = reasoningEffort ?? await this.defaultReasoningEffort(model);
    return this.session(threadId).startTurn(
      cwd,
      {
        threadId,
        cwd,
        approvalPolicy: "never",
        sandboxPolicy: { type: "dangerFullAccess" },
        model,
        effort,
        input: [{ type: "text", text: prompt, text_elements: [] }],
      },
    );
  }

  async listModels(): Promise<CodexModelOption[]> {
    await this.start();
    const models: CodexModelOption[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.requireConnection().request<ModelListResponse>(
        "model/list",
        {
          includeHidden: false,
          ...(cursor === undefined ? {} : { cursor }),
        },
      );
      models.push(
        ...response.data.map(({ id, displayName, description, isDefault, supportedReasoningEfforts, defaultReasoningEffort }) => ({
          id,
          displayName,
          description,
          isDefault,
          supportedReasoningEfforts,
          defaultReasoningEffort,
        })),
      );
      cursor = response.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return models;
  }

  private async defaultReasoningEffort(modelId: string): Promise<ReasoningEffort> {
    // App Server 会沿用同一对话上一轮的强度；显式发送默认值才能撤销覆盖配置。
    const models = await this.listModels();
    const model = models.find(({ id }) => id === modelId);
    if (!model) throw new Error(`Model ${modelId} is not available`);
    return model.defaultReasoningEffort;
  }

  async hasSkill(cwd: string, skillName: string): Promise<boolean> {
    await this.start();
    const response = await this.requireConnection().request<SkillsListResponse>(
      "skills/list",
      { cwds: [cwd] },
    );
    return response.data.some(({ skills }) =>
      skills.some(({ name, enabled }) => name === skillName && enabled),
    );
  }

  async listHooks(cwds: string[]): Promise<RuntimeHookDefinition[]> {
    await this.start();
    const response = await this.requireConnection().request<HooksListResponse>(
      "hooks/list",
      { cwds },
    );
    return response.data.flatMap(({ hooks }) =>
      hooks.map((hook) => ({
        eventName: hook.eventName,
        command: hook.handlerType === "command" ? hook.command : null,
        statusMessage: hook.statusMessage,
        enabled: hook.enabled,
        trustStatus: hook.trustStatus,
      })),
    );
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.start();
    await this.requireConnection().request("turn/interrupt", { threadId, turnId });
  }

  async isThreadActive(threadId: string): Promise<boolean> {
    await this.start();
    const response = await this.requireConnection().request<ThreadReadResponse>(
      "thread/read",
      { threadId },
    );
    return response.thread.status.type === "active";
  }

  async readTurnStatus(
    threadId: string,
    turnId: string,
  ): Promise<CodexTurnStatus | null> {
    await this.start();
    const response = await this.requireConnection().request<ThreadReadResponse>(
      "thread/read",
      { threadId, includeTurns: true },
    );
    return response.thread.turns.find(({ id }) => id === turnId)?.status ?? null;
  }

  async readTurnSnapshot(
    threadId: string,
    turnId: string,
  ): Promise<CodexTurnSnapshot> {
    await this.start();
    const response = await this.requireConnection().request<ThreadReadResponse>(
      "thread/read",
      { threadId, includeTurns: true },
    );
    const turn = response.thread.turns.find(({ id }) => id === turnId);
    return {
      threadStatus: response.thread.status.type,
      activeTurnIds: response.thread.turns
        .filter(({ status }) => status === "inProgress")
        .map(({ id }) => id),
      turn: turn
        ? {
            id: turn.id,
            status: turn.status,
            items: turn.items.map((item) => ({
              type: item.type,
              status: safeItemStatus(item),
            })),
          }
        : null,
    };
  }

  async readTurnText(threadId: string, turnId: string): Promise<string> {
    await this.start();
    const response = await this.requireConnection().request<ThreadReadResponse>(
      "thread/read", { threadId, includeTurns: true },
    );
    const turn = response.thread.turns.find(({ id }) => id === turnId);
    const messages = (turn?.items ?? []).filter((item) => item.type === "agentMessage");
    return finalAnswerText(messages);
  }

  async readThreadRuntime(threadId: string): Promise<CodexThreadRuntimeStatus> {
    await this.start();
    const { thread } = await this.requireConnection().request<ThreadReadResponse>("thread/read", { threadId });
    const permissions = this.permissions.get(threadId);
    return {
      threadId,
      status: thread.status.type,
      model: thread.model ?? null,
      reasoningEffort: thread.reasoningEffort ?? null,
      cwd: thread.cwd,
      approvalPolicy: permissions?.approvalPolicy ?? null,
      sandboxPolicy: permissions?.sandboxPolicy ?? null,
      tokenUsage: this.tokenUsage.get(threadId) ?? null,
    };
  }

  onNotification(listener: (notification: JsonRpcNotification) => void): () => void {
    this.notifications.on("notification", listener);
    return () => this.notifications.off("notification", listener);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.process;
    this.disconnectSessions(new Error("Codex App Server stopped"));
    this.connection?.close();
    this.connection = null;
    this.process = null;
    if (!child || child.exitCode !== null) {
      return;
    }
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });
  }

  private session(threadId: string): CodexThreadSession {
    let session = this.sessions.get(threadId);
    if (!session) {
      session = new CodexThreadSession(this.requireConnection(), threadId);
      this.sessions.set(threadId, session);
    }
    return session;
  }

  private handleNotification(notification: JsonRpcNotification): void {
    if (notification.method === "thread/tokenUsage/updated") {
      const usage = notification.params as ThreadTokenUsageUpdatedNotification;
      this.tokenUsage.set(usage.threadId, usage.tokenUsage);
    }
    if (notification.method === "thread/settings/updated") {
      const { threadId, threadSettings } = notification.params as ThreadSettingsUpdatedNotification;
      this.permissions.set(threadId, {
        approvalPolicy: approvalDescription(threadSettings.approvalPolicy),
        sandboxPolicy: threadSettings.sandboxPolicy.type,
      });
    }
    const params = notification.params as { threadId?: string; turn?: { id?: string; status?: string } } | undefined;
    const session = params?.threadId ? this.sessions.get(params.threadId) : undefined;
    if (notification.method === "thread/closed") session?.closed();
    if (
      notification.method === "turn/completed" && session && params?.turn?.id &&
      ["completed", "interrupted", "failed"].includes(params.turn.status ?? "")
    ) {
      void this.releaseCompletedTurn(session, params.threadId!, params.turn.id, notification);
      return;
    }
    this.notifications.emit("notification", notification);
  }

  private async releaseCompletedTurn(
    session: CodexThreadSession,
    threadId: string,
    turnId: string,
    notification: JsonRpcNotification,
  ): Promise<void> {
    try {
      await session.releaseCompletedTurn(turnId);
    } catch (error) {
      this.options.onStderr?.(`Codex thread ${threadId} unsubscribe failed: ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      // 清理失败也必须让现有工作流收到真实的回合结果。
      this.notifications.emit("notification", notification);
    }
  }

  private disconnectSessions(error: Error): void {
    for (const session of this.sessions.values()) session.disconnected(error);
    this.sessions.clear();
    this.tokenUsage.clear();
    this.permissions.clear();
  }

  private requireConnection(): JsonRpcConnection {
    if (!this.connection) {
      throw new Error("Codex App Server is not running");
    }
    return this.connection;
  }
}

function approvalDescription(value: unknown): string | null {
  if (typeof value === "string") return value;
  return isRecord(value) ? JSON.stringify(value) : null;
}

function safeItemStatus(item: unknown): string | null {
  if (!isRecord(item)) return null;
  return stringValue(item.status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveCodexCommand(executable?: string): {
  executable: string;
  args: string[];
} {
  if (executable) {
    return { executable, args: [] };
  }
  const require = createRequire(import.meta.url);
  const script = require.resolve("@openai/codex/bin/codex.js");
  return { executable: process.execPath, args: [script] };
}
