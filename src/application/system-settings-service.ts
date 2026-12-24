import type { InspectionSchedule } from "../domain/inspection-schedule.js";
import { inspectionSkill } from "../infrastructure/inspection-skill.js";
import { WorkflowConflictError } from "../domain/errors.js";
import type { ModelRoutingSettings } from "../domain/types.js";
import type { SlackConfigureInput, SlackProjectBinding } from "../domain/slack.js";
import type { ConfigStore } from "../infrastructure/config-store.js";
import type { CodexModelOption } from "./codex-gateway.js";
import type { WorkflowEngine } from "./workflow-engine.js";

export interface RuntimeSettingsInput {
  maxConcurrentTasks: number;
  models: ModelRoutingSettings;
}

export interface ProjectModelSettingsInput {
  modelConfig: ModelRoutingSettings | null;
}

export interface ModelCatalog {
  listModels(): Promise<CodexModelOption[]>;
}

export class SystemSettingsService {
  constructor(
    private readonly configStore: ConfigStore,
    private readonly workflow: WorkflowEngine,
    private readonly modelCatalog: ModelCatalog,
  ) {}

  async read() {
    const [config, availableModels] = await Promise.all([
      this.configStore.read(),
      this.modelCatalog.listModels(),
    ]);
    return {
      settings: {
        maxConcurrentTasks: config.maxConcurrentTasks,
        models: config.models,
      },
      availableModels,
    };
  }

  async update(input: RuntimeSettingsInput) {
    const availableModels = await this.modelCatalog.listModels();
    validateSettings(input, availableModels);
    await this.configStore.update((current) => ({
      ...current,
      maxConcurrentTasks: input.maxConcurrentTasks,
      models: input.models,
    }));
    await this.workflow.updateRuntimeSettings(input);
    return {
      settings: {
        maxConcurrentTasks: input.maxConcurrentTasks,
        models: input.models,
      },
      availableModels,
    };
  }

  async readSlack() {
    const { slack } = await this.configStore.read();
    const configured = Boolean(
      slack?.teamId && slack.authorizedUserId && slack.botToken && slack.appToken,
    );
    return {
      enabled: slack?.enabled ?? false,
      configured,
      teamId: slack?.teamId || null,
      authorizedUserId: slack?.authorizedUserId || null,
      projectBindings: slack?.projectBindings ?? [],
    };
  }

  async configureSlack(input: SlackConfigureInput): Promise<void> {
    const settings = {
      enabled: input.enabled,
      teamId: input.teamId.trim(),
      authorizedUserId: input.authorizedUserId.trim(),
      botToken: input.botToken.trim(),
      appToken: input.appToken.trim(),
    };
    await this.configStore.update((current) => {
      const sameWorkspace = current.slack?.teamId === settings.teamId;
      if (
        current.slack?.teamId && settings.teamId && !sameWorkspace &&
        (!settings.botToken || !settings.appToken)
      ) {
        throw new WorkflowConflictError("切换 Slack 工作区时，请填写新的 Bot Token 和 App Token。");
      }
      const connection = {
        ...settings,
        botToken: settings.botToken || (sameWorkspace ? current.slack?.botToken ?? "" : ""),
        appToken: settings.appToken || (sameWorkspace ? current.slack?.appToken ?? "" : ""),
      };
      if (
        connection.enabled &&
        (!connection.teamId || !connection.authorizedUserId || !connection.botToken || !connection.appToken)
      ) {
        throw new WorkflowConflictError("Slack connection settings are incomplete");
      }
      return {
        ...current,
        slack: { ...connection, projectBindings: current.slack?.projectBindings ?? [] },
      };
    });
  }

  async bindSlackProject(input: SlackProjectBinding): Promise<void> {
    const binding = {
      projectId: input.projectId.trim(),
      channelId: input.channelId.trim(),
    };
    if (!binding.projectId || !binding.channelId) {
      throw new WorkflowConflictError("Project and Slack channel are required");
    }
    await this.configStore.update((current) => {
      if (!current.slack) {
        throw new WorkflowConflictError("Configure Slack before binding a project");
      }
      const retainedBindings = current.slack.projectBindings.filter(
        (existing) => existing.projectId !== binding.projectId &&
          existing.channelId !== binding.channelId,
      );
      return {
        ...current,
        slack: {
          ...current.slack,
          projectBindings: [...retainedBindings, binding],
        },
      };
    });
  }

  async readInspectionSchedule(projectId: string, root: string) {
    const saved = (await this.configStore.read()).inspectionSchedules?.[projectId];
    if (saved) return saved;
    if (!await inspectionSkill(root)) return null;
    return { enabled: false, weekdays: [1, 2, 3, 4, 5], time: "09:00", lastStartedOn: null };
  }

  async updateInspectionSchedule(
    projectId: string, root: string, input: Omit<InspectionSchedule, "lastStartedOn">, reportDate: string | undefined,
  ) {
    const available = await inspectionSkill(root);
    const updated = await this.configStore.update(current => {
      const previous = current.inspectionSchedules?.[projectId];
      if (!available && (input.enabled || !previous)) {
        throw new WorkflowConflictError("请先在项目中配置唯一的日常巡检技能。");
      }
      const schedule = { ...input, lastStartedOn: reportDate ?? previous?.lastStartedOn ?? null };
      return { ...current, inspectionSchedules: { ...current.inspectionSchedules, [projectId]: schedule } };
    });
    return updated.inspectionSchedules![projectId]!;
  }

  async readProject(projectId: string) {
    const [config, availableModels, modelConfig] = await Promise.all([
      this.configStore.read(),
      this.modelCatalog.listModels(),
      this.workflow.readProjectModelConfig(projectId),
    ]);
    return projectSettingsResponse(config.models, availableModels, modelConfig);
  }

  async updateProject(projectId: string, input: ProjectModelSettingsInput) {
    const [config, availableModels] = await Promise.all([
      this.configStore.read(),
      this.modelCatalog.listModels(),
    ]);
    if (input.modelConfig) validateModels(input.modelConfig, availableModels);
    await this.workflow.updateProjectModelConfig(projectId, input.modelConfig);
    return projectSettingsResponse(
      config.models,
      availableModels,
      input.modelConfig,
    );
  }
}

function validateSettings(
  input: RuntimeSettingsInput,
  availableModels: CodexModelOption[],
): void {
  if (!Number.isInteger(input.maxConcurrentTasks) || input.maxConcurrentTasks < 1) {
    throw new WorkflowConflictError("Concurrent tasks must be a positive integer");
  }
  validateModels(input.models, availableModels);
}

function validateModels(
  models: ModelRoutingSettings,
  availableModels: CodexModelOption[],
): void {
  if (models.primary === models.fallback) {
    throw new WorkflowConflictError(
      "Fallback model must differ from the primary model",
    );
  }
  for (const route of ["primary", "fallback"] as const) {
    const modelId = models[route];
    const model = availableModels.find(({ id }) => id === modelId);
    if (!model) {
      throw new WorkflowConflictError(`Model ${modelId} is not available`);
    }
    const effort = models[`${route}ReasoningEffort`];
    if (effort !== undefined && !model.supportedReasoningEfforts.some(
      ({ reasoningEffort }) => reasoningEffort === effort,
    )) {
      throw new WorkflowConflictError(
        `Reasoning effort ${effort} is not supported by ${modelId}`,
      );
    }
  }
}

function projectSettingsResponse(
  globalModels: ModelRoutingSettings,
  availableModels: CodexModelOption[],
  modelConfig: ModelRoutingSettings | null,
) {
  return {
    settings: {
      modelConfig,
      effectiveModels: modelConfig ?? globalModels,
      source: modelConfig ? ("project" as const) : ("global" as const),
    },
    globalModels,
    availableModels,
  };
}
