<div align="center">
  <h1>Codrive</h1>
  <p><strong>面向 Codex App 的自动任务管理工具。</strong></p>

  <p>
    <a href="https://www.npmjs.com/package/codrive"><img alt="npm version" src="https://img.shields.io/npm/v/codrive?style=flat-square&color=cb3837"></a>
    <a href="https://github.com/lzj960515/codrive/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/lzj960515/codrive/ci.yml?branch=main&style=flat-square&label=ci"></a>
    <a href="https://www.npmjs.com/package/codrive"><img alt="Node.js version" src="https://img.shields.io/node/v/codrive?style=flat-square&color=43853d"></a>
    <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/lzj960515/codrive?style=flat-square&color=2d5b46"></a>
  </p>

  <p><a href="./README.md">English</a> · <strong>简体中文</strong></p>
</div>

## Codrive 是什么？

Codrive 是运行在本机的 **Codex App** 任务管理工具。它将已确认的目标组织成里程碑和任务，自动推进执行、独立审查与验收，并通过看板展示进度。

<p align="center">
  <img src="https://raw.githubusercontent.com/lzj960515/codrive/main/docs/images/codrive-board.jpg" alt="Codrive 看板：里程碑、任务与活动记录">
</p>

## 为什么使用 Codrive？

- **自动推进：** 把目标拆成可执行的任务，安排好先后顺序并持续推进。
- **动态规划：** 执行中发现新情况时及时调整任务和计划；需要扩大工作范围时，由你决定。
- **独立审查：** 主会话负责从调查到交付，代码由独立会话审查。审查通过后回到主会话，按你的授权合入和发布。
- **过程可见：** 你可以通过看板掌握进度，随时查看规划、执行和审查过程，也可以直接参与决定。

## 开始使用

需要 **Node.js 24+、Git、Codex App**，并完成 Codex 登录。

```bash
npm install --global codrive@latest
codrive setup
codrive
```

`setup` 安装随包提供的 Skills 和活动 Hook，启动后终端会显示看板地址。

1. 在 Codex 中运行 `/hooks`，审核并信任四条 Codrive 活动 Hook 定义。
2. 用 Codex App 打开项目，说明你的目标：

   > 用 Codrive 规划并推进这项工作，开始前先和我确认范围与验收标准。

后续也可以直接通过对话追加任务、调整计划、查询进度或暂停调度。

**在 Mac mini 上安装：** 将[Mac mini 安装与验收说明](./docs/operations/mac-mini-install.md)交给那台机器上的 AI，即可按步骤安装、检查 Codex、启动服务和配置 Slack。Slack 功能需要 Codrive **0.15.0+**。如果 `setup` 提示 Hook 待审阅，先在 Codex 完成 `/hooks` 审阅，再运行 `codrive doctor` 核实。

普通任务需要你决定时，看板会展示 AI 提出的具体行动。点击选项即可回复，或在「其他意见」中输入你的想法。也可以直接打开对应的 Codex 对话。

## 巡检

项目的 **巡检** 页按日期展示报告和本轮发现。需要你决定的问题排在前面，可以直接输入回复，点「按你的建议来」或「举例说明」，也可以回到同一 Codex 主会话。快捷回复会把按钮上的话直接发给 AI。AI 先调查，需要修复时先征得你同意。无需处理的调查到此结束。实际改动独立审查，合入和发布各按你的授权执行。详见[巡检任务](./docs/architecture/milestones.md#巡检任务)。

## Slack

直接私信机器人进行全局交流，或把项目绑定到频道后直接发普通消息，无需艾特。频道里每条新消息建立一个会话，机器人在它下面的讨论串回复。普通请求直接完成，工程工作沿现有开发、独立审查与交付流程推进。

[Slack 接入与 Mac 运行](./docs/operations/slack.md)说明应用配置、频道绑定和 Codex 原生定时报告。新巡检任务在看板处理。对 Slack 来源的任务，可以点选建议、填写其他意见或回复讨论串。

在看板打开 **运行设置 → Slack**，填写工作区 ID、授权成员 ID、机器人 `xoxb-…` Token 和 Socket Mode `xapp-…` Token，启用后保存并连接。Token 只保存在本机 `~/.codrive/config.json`（权限 `0600`），页面不回显，代码中没有真实 Token；同工作区留空会保留已保存的值。也可以让 AI 按安装文档通过私有文件配置。

Slack 命令：`/new` 在私信中开启新会话，`/models` 查看模型列表，`/model` 切换模型，`/state` 查看会话状态。私信使用独立干净目录，文字原样传给 Codex，项目目录和当前 Slack 来源按需查询；项目资料显示对应的 Slack 频道。机器人支持接收图片、文档等附件，并将生成的文件发回原讨论串。

从 **0.16.0** 起，可以私信机器人创建项目频道、邀请本人并绑定，全程使用 Slack API。模板包含公开频道 `channels:manage` 和私有频道 `groups:write` 权限；已有应用补权限后重新授权。私信按本机保存的工作空间名称和真实目录识别目标，`/state` 可查看当前执行目录。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `codrive` | 启动本地服务 |
| `codrive status` | 查看服务状态 |
| `codrive stop` / `codrive restart` | 停止或重启 |
| `codrive upgrade` | 更新到最新版本 |
| `codrive doctor` | 检查环境与安装配置 |

运行设置中的模型与推理强度来自内置 Codex 服务。点击“刷新模型列表”可重新读取目录，服务重连后也会自动刷新，并保留尚未保存的设置。新增模型依赖内置 Codex 版本时，执行 `codrive upgrade` 更新后再选择。

## 本地运行

Codrive 安装后即可在本机使用，项目与任务记录保存在本机。AI 请求由你配置的 Codex 模型服务处理。

**自动任务拥有完整本机访问权限**，可以修改文件、执行命令和 Git 操作，无需逐次终端审批。请在可信仓库中使用，并明确工作的授权范围。

## 参与开发

使用 Node.js 24+ 和 pnpm 11.5.1：

```bash
corepack enable
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm dev
```

进一步了解：[文档入口](./docs/README.md)，包含安装说明、架构、方案与实际验收记录。

[MIT 许可证](./LICENSE)
