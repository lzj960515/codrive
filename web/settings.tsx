import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Cpu,
  FileText,
  GitBranch,
  Hash,
  Layers,
  RefreshCw,
  Settings2,
  SquareArrowUp,
  X,
} from "lucide-react";
import { isActiveUpgradePhase, type UpgradePhase } from "../src/domain/system-update.js";
import type { SlackProjectBindingStatus } from "../src/domain/slack.js";
import type { ModelRoutingSettings } from "../src/domain/types.js";
import type { SlackIntegration } from "../src/application/slack-integration.js";
import type { SystemSettingsService } from "../src/application/system-settings-service.js";
import type { Product, ProjectSettings, System } from "./useWorkspace.js";
import { api, command, Decision, formatTime, label, Markdown } from "./shared.js";
import "./settings.css";

type Runtime = Awaited<ReturnType<SystemSettingsService["read"]>>;
type Slack = Awaited<ReturnType<SlackIntegration["readStatus"]>>;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请稍后重试。";
}

// 设置与 Slack 可独立加载。重连只换服务端数据，表单内的未保存草稿由各自组件持有。
function useSettingsRead<T>(path: string, revision: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const result = await api<T>(path, { signal: controller.signal });
      if (!controller.signal.aborted) setData(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }, [path]);
  useEffect(() => {
    void refresh();
    return () => request.current?.abort();
  }, [refresh, revision]);
  return { data, setData, error, pending, refresh };
}

function ModelFields({
  catalog,
  initial,
  disabled,
}: {
  catalog: Runtime["availableModels"];
  initial: ModelRoutingSettings;
  disabled: boolean;
}) {
  const [chosen, setChosen] = useState(initial);
  return (
    <div className="pref-routes">
      {(["primary", "fallback"] as const).map((route) => {
        const name = route === "primary" ? "默认模型" : "备用模型";
        const value = chosen[route];
        const model = catalog.find((option) => option.id === value);
        const effortKey = `${route}ReasoningEffort` as const;
        const effort = chosen[effortKey];
        const supports = model?.supportedReasoningEfforts.some((item) => item.reasoningEffort === effort);
        return (
          <div className="pref-fields" key={route}>
            <label>
              {name}
              <span className="pref-select">
                <select
                  name={route}
                  value={value}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = catalog.find((option) => option.id === e.target.value);
                    const updated = { ...chosen, [route]: e.target.value };
                    if (!next?.supportedReasoningEfforts.some((item) => item.reasoningEffort === effort))
                      delete updated[effortKey];
                    setChosen(updated);
                  }}
                >
                  {!model && <option value={value}>{value}（当前不可用）</option>}
                  {catalog.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.displayName}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </span>
            </label>
            <label>
              推理强度
              <span className="pref-select">
                <select
                  name={effortKey}
                  aria-label={name + "推理强度"}
                  disabled={disabled}
                  value={supports ? effort : ""}
                  onChange={(e) => setChosen({ ...chosen, [effortKey]: e.target.value })}
                >
                  <option value="">
                    {model?.defaultReasoningEffort
                      ? `模型默认（${model.defaultReasoningEffort}）`
                      : "模型默认"}
                  </option>
                  {model?.supportedReasoningEfforts.map((item) => (
                    <option key={item.reasoningEffort} value={item.reasoningEffort} title={item.description}>
                      {item.reasoningEffort}
                    </option>
                  ))}
                </select>
                <ChevronDown />
              </span>
            </label>
          </div>
        );
      })}
    </div>
  );
}

function readModels(form: HTMLFormElement): ModelRoutingSettings {
  const fields = new FormData(form);
  const models: ModelRoutingSettings = {
    primary: String(fields.get("primary")),
    fallback: String(fields.get("fallback")),
  };
  for (const key of ["primaryReasoningEffort", "fallbackReasoningEffort"] as const) {
    const effort = fields.get(key);
    if (effort) models[key] = String(effort);
  }
  return models;
}

function RuntimePanel({ revision }: { revision: number }) {
  const { data, setData, error, pending, refresh } = useSettingsRead<Runtime>(
    "/api/system/settings",
    revision
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const models = readModels(form);
    if (models.primary === models.fallback) return setNotice("请选择不同的默认和备用模型。");
    const maxConcurrentTasks = Number(new FormData(form).get("maxConcurrentTasks"));
    setSaving(true);
    setNotice("");
    try {
      setData(await command<Runtime>("system.update_settings", { maxConcurrentTasks, models }));
      setNotice("已保存，后续执行使用新设置。");
    } catch (cause) {
      setNotice(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="pref-panel">
      <header>
        <h2>
          <Cpu />
          模型与调度
        </h2>
        <button
          className="btn"
          id="models-refresh"
          disabled={pending || saving}
          onClick={() => {
            setNotice("");
            void refresh();
          }}
        >
          <RefreshCw />
          {pending ? "正在刷新" : "刷新模型列表"}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {data && (
        <form onSubmit={save} id="settings-form">
          <p className="pref-note">默认模型达到容量上限并重试三次后，切换到备用模型。</p>
          <ModelFields catalog={data.availableModels} initial={data.settings.models} disabled={saving} />
          <label className="pref-limit">
            <span>
              每个项目的并发任务数<small>各项目独立计算，可设为 1 到 32。</small>
            </span>
            <input
              type="number"
              min={1}
              max={32}
              required
              name="maxConcurrentTasks"
              disabled={saving}
              defaultValue={data.settings.maxConcurrentTasks}
            />
          </label>
          <footer>
            <button className="btn primary" type="submit" disabled={saving || pending}>
              {saving ? "保存中…" : "保存并应用"}
            </button>
            <span role="status">{notice || `当前可选 ${data.availableModels.length} 个模型`}</span>
          </footer>
        </form>
      )}
    </section>
  );
}

function SlackPanel({ revision }: { revision: number }) {
  const { data, setData, error, pending, refresh } = useSettingsRead<Slack>("/api/slack", revision);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [enabledDraft, setEnabledDraft] = useState<boolean>();
  const [teamDraft, setTeamDraft] = useState<string>();
  const enabled = enabledDraft ?? data?.enabled ?? false;
  const teamId = teamDraft ?? data?.teamId ?? "";
  const changedWorkspace = Boolean(data?.teamId && teamId.trim() && data.teamId !== teamId.trim());
  const required = changedWorkspace || (enabled && !data?.configured);
  const placeholder = data?.configured && !changedWorkspace ? "留空保留原凭据" : undefined;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) || "").trim();
    setSaving(true);
    setNotice("");
    try {
      const result = await command<Slack>("slack.configure", {
        enabled,
        teamId: teamId.trim(),
        authorizedUserId: field("authorizedUserId"),
        botToken: field("botToken"),
        appToken: field("appToken"),
      });
      form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input) => {
        input.value = "";
      });
      setData(result);
      setTeamDraft(undefined);
      setEnabledDraft(undefined);
      setNotice("Slack 设置已保存。");
    } catch (cause) {
      const reason = errorMessage(cause);
      setNotice(
        reason === "Slack connection settings are incomplete"
          ? "首次启用时，请填写工作区、授权用户和两个 Token。"
          : reason
      );
      await refresh();
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="pref-panel">
      <header>
        <h2>
          <Hash />
          Slack
          {data && !error && (
            <span className={"pref-pill" + (data.connected ? " ok" : "")}>
              {data.connected ? "已连接" : data.enabled ? "尚未连接" : "未启用"}
            </span>
          )}
        </h2>
        <button
          className="btn"
          id="slack-refresh-status"
          disabled={pending || saving}
          onClick={() => {
            setNotice("");
            void refresh();
          }}
        >
          <RefreshCw />
          {pending ? "正在刷新" : "刷新连接状态"}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {data?.lastError && <p role="alert">{data.lastError}</p>}
      {data && (
        <form id="slack-settings-form" autoComplete="off" onSubmit={save}>
          <label className="pref-toggle">
            <input
              type="checkbox"
              name="enabled"
              checked={enabled}
              disabled={saving}
              onChange={(e) => setEnabledDraft(e.target.checked)}
            />
            <span>
              启用机器人连接
              <small>
                已绑定 {data.projectBindings.length} 个项目频道。保存后按新设置连接，现有任务继续执行。
              </small>
            </span>
          </label>
          <div className="pref-fields">
            <label>
              工作区 ID
              <input
                type="text"
                name="teamId"
                disabled={saving}
                required={enabled}
                value={teamId}
                placeholder="T…"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setTeamDraft(e.target.value)}
              />
            </label>
            <label>
              授权用户 ID
              <input
                type="text"
                name="authorizedUserId"
                required={enabled}
                disabled={saving}
                defaultValue={data.authorizedUserId ?? ""}
                placeholder="U…"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              Bot Token
              <input
                type="password"
                name="botToken"
                autoComplete="new-password"
                required={required}
                disabled={saving}
                placeholder={placeholder ?? "xoxb-…"}
              />
            </label>
            <label>
              App Token
              <input
                type="password"
                name="appToken"
                autoComplete="new-password"
                required={required}
                disabled={saving}
                placeholder={placeholder ?? "xapp-…"}
              />
            </label>
          </div>
          <p className="pref-note">
            仅处理授权成员的消息。凭据只保存在本机，首次启用或切换工作区时需要填写两个 Token。
          </p>
          <footer>
            <button className="btn primary" type="submit" disabled={saving || pending}>
              {saving ? "保存中…" : "保存 Slack 设置"}
            </button>
            <span role="status">{notice}</span>
          </footer>
        </form>
      )}
    </section>
  );
}

export function Settings({ connectionRevision }: { connectionRevision: number }) {
  return (
    <div className="pref-scroll">
      <div className="pref-wrap">
        <a className="pref-back" href="/">
          <ArrowLeft />
          返回工作区
        </a>
        <h1>运行设置</h1>
        <RuntimePanel revision={connectionRevision} />
        <SlackPanel revision={connectionRevision} />
      </div>
    </div>
  );
}

function ProjectModels({
  projectId,
  config,
  refreshProject,
}: {
  projectId: string;
  config: ProjectSettings;
  refreshProject: () => Promise<void>;
}) {
  const { settings, globalModels, availableModels } = config;
  const [inherit, setInherit] = useState(settings.source === "global");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const modelConfig = inherit ? null : readModels(e.currentTarget);
    if (modelConfig && modelConfig.primary === modelConfig.fallback)
      return setNotice("请选择不同的默认和备用模型。");
    setSaving(true);
    setNotice("");
    try {
      await command("project.update_settings", { projectId, modelConfig });
      await refreshProject();
      setNotice("已应用到后续执行。");
    } catch (cause) {
      setNotice(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="pref-panel">
      <header>
        <h2>
          <Cpu />
          项目模型
        </h2>
        <span className="pref-pill">{settings.source === "global" ? "继承全局" : "项目专用"}</span>
      </header>
      <form id="project-model-form" onSubmit={save}>
        <label className="pref-toggle">
          <input
            name="inheritGlobal"
            type="checkbox"
            disabled={saving}
            checked={inherit}
            onChange={(e) => setInherit(e.target.checked)}
          />
          <span>
            继承全局设置
            <small>
              {globalModels.primary} · {globalModels.primaryReasoningEffort || "模型默认"}
              <br />
              {globalModels.fallback} · {globalModels.fallbackReasoningEffort || "模型默认"}
            </small>
          </span>
        </label>
        <ModelFields
          initial={settings.effectiveModels}
          catalog={availableModels}
          disabled={saving || inherit}
        />
        <footer>
          <button className="btn primary" type="submit" disabled={saving}>
            {saving ? "保存中…" : "保存模型"}
          </button>
          <span role="status">{notice}</span>
        </footer>
      </form>
    </section>
  );
}

function Channel({ id, revision }: { id: string; revision: number }) {
  const { data, error } = useSettingsRead<SlackProjectBindingStatus>(
    "/api/projects/" + encodeURIComponent(id) + "/slack",
    revision
  );
  if (error) return <>频道绑定读取失败</>;
  if (!data) return <>正在读取…</>;
  if (!data.binding) return <>尚未绑定频道</>;
  const name = data.channel?.name ? "#" + data.channel.name : data.binding.channelId;
  if (!data.teamId) return <>{name}</>;
  return (
    <a
      target="_blank"
      rel="noreferrer"
      href={
        "https://app.slack.com/client/" +
        encodeURIComponent(data.teamId) +
        "/" +
        encodeURIComponent(data.binding.channelId)
      }
    >
      {name}
      <ArrowUpRight />
    </a>
  );
}

export function ProjectInfo({
  product,
  projectSettings,
  backUrl,
  refreshProject,
  connectionRevision,
  onArchive,
}: {
  product: Product;
  projectSettings: ProjectSettings;
  backUrl: string;
  refreshProject: () => Promise<void>;
  connectionRevision: number;
  onArchive: () => void;
}) {
  const { project, productDocument, attention } = product;
  const { cancellation, productFacts, archivedAt, id } = project;
  return (
    <div className="pref-scroll" key={id}>
      <div className="pref-wrap pref-info">
        <a className="pref-back" href={backUrl}>
          <ArrowLeft />
          返回工作区
        </a>
        <header className="pref-info-title">
          <h1>{project.name}</h1>
          <a className="btn" href="/settings">
            <Settings2 />
            运行设置
          </a>
          <button className={"btn" + (archivedAt ? "" : " danger")} onClick={onArchive}>
            {archivedAt ? (
              <>
                <ArchiveRestore />
                恢复项目
              </>
            ) : (
              <>
                <Archive />
                归档项目
              </>
            )}
          </button>
        </header>
        <div className="pref-info-meta">
          <span className="pref-pill">{label(project.displayStatus)}</span>
          {label(project.scheduling)}
          <GitBranch />
          {project.defaultBranch}
        </div>
        <div className="pref-info-columns">
          <div>
            {archivedAt && (
              <section className="pref-panel">
                <h2>已归档 · {formatTime(archivedAt)}</h2>
                <p>项目资料、任务记录和对话引用已保留在本机。恢复后，调度保持暂停。</p>
              </section>
            )}
            {cancellation ? (
              <section className="pref-panel">
                <h2>取消理由</h2>
                <p>{cancellation.reason}</p>
                <small>
                  {label(cancellation.decisionBasis)} · {label(cancellation.cancelledBy)} ·{" "}
                  {formatTime(cancellation.cancelledAt)}
                </small>
              </section>
            ) : (
              attention && (
                <section id="attention" className="pref-panel">
                  <header>
                    <h2>{attention.kind === "decision_requested" ? "待你决定" : "项目阻塞"}</h2>
                    <small>{formatTime(attention.occurredAt)}</small>
                  </header>
                  {attention.summary !== attention.question && <Markdown text={attention.summary} />}
                  {attention.decisionReply || attention.question ? (
                    <Decision
                      question={attention.question || attention.summary}
                      target={attention.decisionReply}
                      threadId={project.planningThreadId}
                      onSent={refreshProject}
                    />
                  ) : null}
                </section>
              )
            )}
            <section className="pref-panel pref-description">
              <header>
                <h2>
                  <FileText />
                  项目资料
                </h2>
                <span className="pref-pill">
                  {productFacts.status === "current" ? "已同步" : "有未记录修改"} · v{productFacts.revision}
                </span>
              </header>
              <Markdown text={productDocument} />
            </section>
          </div>
          <aside>
            {project.planningThreadId && (
              <a
                className="btn pref-thread"
                href={"codex://threads/" + encodeURIComponent(project.planningThreadId)}
              >
                打开调度对话 <ArrowUpRight />
              </a>
            )}
            <ProjectModels key={id} projectId={id} config={projectSettings} refreshProject={refreshProject} />
            <section className="pref-panel">
              <h2>
                <Layers />
                注册信息
              </h2>
              <dl className="pref-facts">
                <dt>Slack 频道</dt>
                <dd>
                  <Channel key={id} id={id} revision={connectionRevision} />
                </dd>
                <dt>项目 ID</dt>
                <dd>{id}</dd>
                <dt>仓库</dt>
                <dd>{project.repositoryPath}</dd>
                <dt>默认分支</dt>
                <dd>{project.defaultBranch}</dd>
                <dt>注册时间</dt>
                <dd>{formatTime(project.createdAt)}</dd>
                <dt>更新时间</dt>
                <dd>{formatTime(project.updatedAt)}</dd>
              </dl>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}

const progress: Record<UpgradePhase, [string, number]> = {
  checking: ["正在固定目标版本", 8],
  installing: ["正在安装 Codrive", 28],
  stopping: ["正在停止旧服务", 42],
  migrating: ["正在迁移本地状态", 58],
  syncing_resources: ["正在同步托管资源", 76],
  restarting: ["正在启动新服务", 90],
  succeeded: ["更新完成", 100],
  failed: ["更新未完成", 100],
};

function updateInfo(system: System) {
  const { version, upgrade, resources, hookRuntime } = system;
  const { hook, skills } = resources;
  const active = !!upgrade && isActiveUpgradePhase(upgrade.phase);
  const failed = upgrade?.phase === "failed";
  const missing = resources.state !== "current";
  const conflict = resources.state === "conflict";
  const upgradeNeeded =
    version.updateAvailable && !(failed && upgrade.targetVersion === version.currentVersion && missing);
  const needsTrust =
    hook.state === "current" && ["review_required", "disabled", "missing"].includes(hookRuntime.state);
  const hookLabel = {
    ready: hook.managedHookCount + " 个已启用",
    review_required: "待 Codex 信任",
    disabled: "已被 Codex 禁用",
    missing: "Codex 未载入",
    unavailable: "已安装，状态待确认",
  }[hookRuntime.state];
  const caption = active
    ? progress[upgrade.phase][0]
    : conflict
    ? "存在本地文件冲突"
    : upgradeNeeded
    ? "可更新至 " + version.latestVersion
    : missing
    ? "托管资源待补齐"
    : needsTrust
    ? "Hook 待审核"
    : failed || version.checkError
    ? "检查更新状态"
    : "版本与托管资源";
  const action = active
    ? "更新进行中"
    : upgradeNeeded
    ? failed
      ? "重试更新"
      : "更新至 " + version.latestVersion
    : missing
    ? "补齐托管资源"
    : version.latestVersion
    ? "已是最新版"
    : "等待版本检查";
  const summary = active
    ? `正在更新至 ${upgrade.targetVersion}。重启期间页面会自动重连。`
    : upgradeNeeded
    ? `升级会重启本机服务，并同步 ${skills.managedSkillCount} 个 Skill 和 ${hook.managedHookCount} 个 Hook。`
    : missing
    ? "同步后将使用当前版本随附的托管资源。"
    : failed
    ? "上次更新尚未完成，请查看下方的错误详情。"
    : version.checkError
    ? "稳定版查询失败，任务调度继续运行。"
    : version.latestVersion
    ? "已安装最新稳定版，托管资源已同步。"
    : "正在检查最新稳定版。";
  return {
    active,
    failed,
    missing,
    conflict,
    needsTrust,
    upgradeNeeded,
    caption,
    action,
    summary,
    hookLabel,
  };
}

export function SystemUpdate({
  system,
  refreshSystem,
}: {
  system: System | null;
  refreshSystem: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copyText, setCopyText] = useState("复制命令");
  const status = system && updateInfo(system);
  const polling = status?.active || system?.version.checking || (system && !system.version.lastCheckedAt);
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer = window.setTimeout(check, 1000);
    async function check() {
      await refreshSystem();
      if (!stopped) timer = window.setTimeout(check, 1000);
    }
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [polling, refreshSystem]);

  async function run(type: string) {
    setPending(true);
    setError("");
    try {
      await command(
        type,
        type === "system.start_upgrade" ? { targetVersion: system?.version.latestVersion } : {}
      );
      await refreshSystem();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const needsAction =
    status &&
    (status.missing ||
      status.upgradeNeeded ||
      status.needsTrust ||
      status.failed ||
      system?.version.checkError);
  const version = system?.version;
  const upgrade = system?.upgrade;
  const resources = system?.resources;
  const busy = !!(pending || status?.active || version?.checking);
  return (
    <>
      <button
        className="pref-update"
        id="update-trigger"
        aria-haspopup="dialog"
        data-state={status?.active ? "active" : needsAction ? "attention" : "current"}
        onClick={() => {
          dialog.current?.showModal();
          void refreshSystem();
        }}
      >
        {status?.active ? <RefreshCw /> : needsAction ? <CircleAlert /> : <SquareArrowUp />}
        <span>
          Codrive {version?.currentVersion}
          <small>{status?.caption ?? "查看更新"}</small>
        </span>
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="pref-dialog"
          id="update-dialog"
          aria-labelledby="update-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) dialog.current?.close();
          }}
        >
          <div>
            <header>
              <h2 id="update-title">Codrive 更新</h2>
              <button
                type="button"
                aria-label="关闭更新"
                className="icon-btn"
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </header>
            {status && resources && version ? (
              <>
                <p>{status.summary}</p>
                <dl className="pref-facts">
                  <dt>当前运行</dt>
                  <dd>{version.currentVersion}</dd>
                  <dt>最新稳定版</dt>
                  <dd>{version.latestVersion || "待检查"}</dd>
                  <dt>托管 Skills</dt>
                  <dd id="update-skills">
                    {resources.skills.state === "current"
                      ? resources.skills.managedSkillCount + " 个已对齐"
                      : label(resources.skills.state)}
                  </dd>
                  <dt>Codex Hook</dt>
                  <dd id="update-hook">
                    {resources.hook.state === "current" ? status.hookLabel : label(resources.hook.state)}
                  </dd>
                  <dt>最后检查</dt>
                  <dd>{formatTime(version.lastCheckedAt)}</dd>
                </dl>
                {upgrade && (
                  <details className="pref-progress">
                    <summary>
                      {progress[upgrade.phase][0]} · {upgrade.targetVersion}
                      <small>{formatTime(upgrade.updatedAt)}</small>
                    </summary>
                    <div id="update-timeline">
                      {Object.entries(upgrade.phaseStartedAt || {}).map(([phase, at]) => (
                        <div key={phase}>
                          <span>{progress[phase as UpgradePhase][0]}</span>
                          <time>{formatTime(at)}</time>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
                {upgrade && status.active && (
                  <progress
                    aria-label={progress[upgrade.phase][0]}
                    value={progress[upgrade.phase][1]}
                    max={100}
                  />
                )}
                {status.conflict && (
                  <div id="update-conflict" role="alert">
                    请先移走同名文件，Codrive 会保留以下路径的本地内容。
                    {resources.skills.state === "conflict" && (
                      <pre>{resources.skills.conflictPaths.join("\n")}</pre>
                    )}
                    {resources.hook.state === "conflict" && (
                      <pre>{resources.hook.conflictPaths.join("\n")}</pre>
                    )}
                  </div>
                )}
                {status.needsTrust && (
                  <p id="update-hook-trust">
                    在 Codex 中运行 <code>/hooks</code>，审核并信任四条 Codrive 活动定义后重新检查。
                  </p>
                )}
                {(error || upgrade?.error || version.checkError) && (
                  <p role="alert">{error || upgrade?.error?.summary || version.checkError?.summary}</p>
                )}
                {(status.failed || version.checkError) && (
                  <div className="pref-fallback">
                    <code>codrive upgrade</code>
                    <button
                      className="btn"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText("codrive upgrade");
                          setCopyText("已复制");
                        } catch {
                          setCopyText("请手动复制");
                        }
                      }}
                    >
                      {copyText === "已复制" ? <Check /> : <Copy />}
                      {copyText}
                    </button>
                  </div>
                )}
                <footer>
                  <button
                    className="btn"
                    id="update-check"
                    disabled={busy}
                    onClick={() => void run("system.check_for_updates")}
                  >
                    <RefreshCw />
                    重新检查
                  </button>
                  <button
                    className="btn primary"
                    id="update-primary"
                    disabled={busy || status.conflict || (!status.upgradeNeeded && !status.missing)}
                    onClick={() =>
                      void run(status.upgradeNeeded ? "system.start_upgrade" : "system.install_resources")
                    }
                  >
                    {status.action}
                  </button>
                </footer>
              </>
            ) : (
              <p role="status">正在读取本机版本和资源状态…</p>
            )}
          </div>
        </dialog>,
        document.body
      )}
    </>
  );
}
