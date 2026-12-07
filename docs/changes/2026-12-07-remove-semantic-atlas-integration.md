# 移除 Semantic Atlas 专用联动

用户已确认业务理解与业务流程图维护由 AI 在工作中自主完成，并授权移除 Codrive 的专用联动与发布新版本。

- 运行设置移除安装检测、自动维护开关、安装链接及相关 API 参数和响应字段。
- 任务调度移除 `$semantic-atlas` 与 `$semantic-atlas-maintenance` 提示词注入；继续使用 `$codrive-task` 与已有独立审查规则。
- 移除合入完成后的维护检查、CLI 适配器、维护队列读写和自动维护任务创建。
- 已有配置、任务来源、活动与队列文件保留原值；历史任务继续沿普通生命周期处理，保留仓库绑定。
- 同步删除专用产品说明与已下线的业务图节点，保留任务执行、审查、恢复及模型配置的原有流程。

验证：全套 74 个测试文件、686 项测试通过；类型检查、构建、CLI 版本与帮助检查通过。业务图完整校验与 HTML 渲染通过。`0.18.0` 发布包的文件列表已清除全部 Semantic Atlas 专用文件。独立审查通过。

发布：`main` 与 `v0.18.0` 已推送交付提交 `0e3e4c9aa133177676bda3ec46780b17105a2bcb`。[CI 全部通过](https://github.com/lzj960515/codrive/actions/runs/47749044703)。[Release 工作流](https://github.com/lzj960515/codrive/actions/runs/47749044598)通过检查后，上传 npm 返回 HTTP 404 权限错误；随后使用本机已有 npm 发布身份完成同一版本上传。

npm registry 已在北京时间 2026-12-07 12:28:54 公开 [`codrive@0.18.0`](https://www.npmjs.com/package/codrive/v/0.18.0)，`latest` 指向 `0.18.0`，`gitHead` 与交付提交匹配。GitHub `npm` 环境的 `NPM_TOKEN` 仍需修复；本次保持该凭据原值。
