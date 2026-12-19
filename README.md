# dsh-subagent-doubao

把本机 **豆包 CLI（`doubao`）** 接入 DeepSeek Harness（DSH）的独立子智能体插件。

安装后，DSH 会多出一个模型工具 **`subagent_doubao`**：DeepSeek 可以把一个独立任务交给豆包，豆包在自己的进程和工作目录里自主执行，完成后把最终答复交还给 DeepSeek。它和 DSH 自带的 `subagent` / `subagent_fork` 一样走 DSH 的子智能体运行时（命名、容量限制、完成通知、取消与清理），只是执行后端换成了本机豆包 CLI。

## 前置条件

1. DSH `0.3.0-rc.4`（或同系列兼容版本，见 `package.json` 的 `engines.dsh`）。
2. 本机已安装并登录豆包 CLI：

```bash
doubao --version
doubao auth status
doubao model list --json | head -c 200
```

插件直接复用本机 `doubao` 的登录态与账号额度，不需要 API Key。

## 安装

从 GitHub 安装到实际使用的 DSH profile：

```bash
dsh plugin --profile web add github:pdkst/dsh-subagent-doubao
```

DSH 可以同时有多个 profile（例如 `web`、`desktop`），请安装到实际使用的那个：上面以 `web` 为例，桌面端改用 `--profile desktop` 即可。

也可以在 DSH 的 **插件（Plugins）→ 添加插件 → 本地目录** 里选择本目录进行本地开发安装。安装完成后，在插件列表能看到「豆包子智能体」；新会话的可用工具里会出现 `subagent_doubao`。若通过命令行安装，按 DSH 提示重启或重新加载 profile。

卸载（`--profile` 与安装时保持一致）：

```bash
dsh plugin --profile web remove dsh-subagent-doubao
```

## DeepSeek 怎么调用

不需要用户手动敲 `doubao` 命令，直接让 DeepSeek 委派即可，例如：

> 请用 `subagent_doubao` 让豆包完成这个独立任务：读取 `/path/to/project/package.json`，总结 scripts 字段，并按 JSON 返回文件名和脚本名。工作目录是 `/path/to/project`。

DeepSeek 看到的工具参数：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `description` | 是 | 3–5 个词的短描述，用于界面展示 |
| `prompt` | 是 | 给豆包的**完整、自包含**任务说明；豆包看不到当前 DeepSeek 对话 |
| `name` | 否 | 子智能体名称（小写字母、数字、连字符）；省略时自动分配 `agent-N` |

调用后立即返回 `started subagent <name>`，不会阻塞父智能体；豆包执行完成后，DSH 会把最终答复作为完成通知送回 DeepSeek。拿到结果后由 DeepSeek 决定下一步（汇总、修改、交付等）。

豆包是**外部一次性子智能体**：

- 每次调用都启动一个新的一次性 `doubao` 任务，不复用上一轮 CLI 会话，也不支持给同一个子智能体追加消息。需要多轮时，把必要的上下文写进下一次 `prompt` 再调用即可。
- 豆包在调用方当前工作目录中执行（`-C <cwd>`），可使用豆包 CLI 自己的文件 / 命令工具；这些工具过程不会以 DSH 工具卡片展示，也不会调用 DSH 工具。
- 父智能体需要把关键背景、路径、输入、输出格式和验收标准写清楚；不要让豆包去猜当前对话里有什么。

## 配置

打开 **DSH 设置 → 豆包子智能体** 即可可视化查看并修改本插件的全部配置项（Plugin 页进入本插件也可看到入口）。修改后点击「保存」，配置写入当前 profile 并即时生效，无需重启；「恢复默认值」只会把默认值填入表单，仍需点击「保存」才会写入。

也可以继续在 profile 的 `cordis.patch.yml`（通常为 `~/.dsh/profiles/<profile>/cordis.patch.yml`）中覆盖；插件行 `dsh-subagent-doubao` 的默认 `config: {}` 由 schema 默认值补齐：

```yaml
- id: dsh-subagent-doubao
  config:
    cliPath: doubao
    model: seed-2-2-preview
    effort: high
    permissionMode: always_allow
    timeoutSeconds: 900
    extraArgs: []
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `providerName` | `doubao` | 注册到 DSH 的 SubagentProvider 名称；一般不用改 |
| `cliPath` | `doubao` | 豆包 CLI 路径或命令名。DSH 以 GUI 启动时 PATH 可能缺少 Homebrew，插件会自动补查 `/opt/homebrew/bin`、`/usr/local/bin`、`~/.local/bin`；仍找不到时把它设为绝对路径 |
| `model` | `seed-2-2-preview` | 传给 `--model` 的模型 ID；设置页里是**动态下拉选择**，选项由 Host 实时执行 `doubao model list --json` 获取（不手写、不内置模型列表），可点「刷新模型列表」；留空则不传 `--model`，使用豆包 CLI 当前账号的默认模型。模型列表读取失败时页面会显示可读错误，并保留下拉中当前配置值，可重试 |
| `effort` | `high` | 推理强度；可选 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，留空则跟随模型默认值 |
| `permissionMode` | `always_allow` | 传给 `--permission-mode`；可选 `ask_always`、`ask_risky`、`always_allow`。`always_allow` 让豆包在非交互任务中无需逐次审批即可使用 CLI 工具；如希望保守，可改为 `ask_risky`（需要审批的操作在非交互模式下可能被拒绝） |
| `timeoutSeconds` | `900` | 单次豆包任务超时（秒），设置页范围 10–3600。超时后终止 CLI 进程组并让子智能体以 `error` 结束 |
| `extraArgs` | `[]` | 追加给 `doubao` 的额外参数（每个元素一个独立 argv）。高级用法；不要用它重复指定 `--output-format` 或 `-C` |

## 实现方式

`cordis.patch.yml` 在 Host 平面插入两行：

1. `dsh-subagent-doubao`：本包实现的 SubagentProvider。调用时以 spawn（不经过 shell）启动：

   ```text
   doubao -C <cwd> -p - [--model <id>] [--effort <level>] --permission-mode <mode> --output-format json [extraArgs...]
   ```

   任务提示词通过 stdin 写入（`-p -`），不会出现在进程参数里。解析 stdout 的 `type: "result"` JSON，把 `result.content` 包装成 DSH 的 `ContentBlock[]`，以 `completed` / `error` / `aborted` 结束。
2. `dsh-subagent-doubao-tool`：官方 `@deepseek-ai/dsh-tool-subagent` 行，绑定 `provider: doubao`、`toolName: subagent_doubao`、`maxDepth: provider-managed`。因此模型侧工具协议、并发/深度、完成通知与资源清理全部复用 DSH 现有实现。

因为豆包 CLI 自己负责工具循环与沙箱，DSH 侧不向它注入 `agentOptions`、preset、结构化输出 schema 或 DSH 工具；插件也不声明 `continuable`，不会伪装成可续聊的本地子智能体。

配置可视化：Host 半区从 `lib/config.js` 导出 schemastery `Config`（顶层 7 个字段全部带 `.volatile()`，默认值与 `DEFAULT_CONFIG`、`normalizeConfig` 一致），并在 `apply` 中向可选 `settings` 服务声明 `configure({ auto: false })`（关闭宿主自动设置页）。Client 半区 `lib/client.js` 以 `window.__ModuleLoader__.load` 裸模块格式加载，在 `settings.section` 插槽注册「豆包子智能体」设置页；页面通过 `configForms` 的 `whileServed` 懒绑定设置命名空间 `dsh-subagent-doubao`，读取 `getSnapshot()` 并用 `mutate([{ op: 'set', path: [字段], value }])` 只提交与已保存值不同的字段。Host 收到 `loader/volatile-update` 后重建并重新注册 provider，使修改即时生效。

模型下拉：Host 通过可选 `webServer` 服务注册 `GET /plugin/dsh-subagent-doubao/models`（沿用默认鉴权，仅同源页面可访问）。每次请求按当前配置的 `cliPath` 执行 `doubao model list --json`，逐行解析 `type: "result"` 事件里的模型条目（`id` / `name` / `is_default` / `efforts` / `default_effort`），返回 `{ ok, models, error }`；CLI 缺失、非零退出、`is_error`、空列表或超时（30 秒，终止进程组）都会转成限长错误信息，不影响子智能体主功能。Client 渲染固定的「跟随豆包 CLI 账号默认模型」空选项 + 返回的模型（带模型名与 id、CLI 默认标记）+ 当前配置值兜底项，不内置其它模型 ID。

## 行为与限制

- **默认权限**：`permissionMode: always_allow` 会允许豆包 CLI 使用其普通工具（受豆包 CLI 自己的沙箱约束）。本插件不会自动传 `--dangerously-bypass-approvals-and-sandbox`；需要时请自行评估风险并通过 `extraArgs` 显式添加。
- **超时与取消**：DSH 中止/取消子智能体时，插件向 CLI 发送 `SIGTERM`，2 秒后仍未退出则向进程组发送 `SIGKILL`，最终以 `aborted` 结束；超时同样终止，以 `error` + 可操作诊断结束。
- **并发**：每次调用各自启动独立进程，不内置排队；并发上限受 DSH `subagent.maxActiveSubagents`（默认 8）和豆包账号自身限制约束。大量并行调用时请留意豆包账号额度与限流。
- **输出**：只把最终答复文本交回父智能体；CLI 内部工具调用、思考过程、stderr 日志不会进入 DSH 的对话历史。失败时只附带安全、限长的错误诊断。
- **模型选择**：可通过配置固定 `model` / `effort`（默认 `seed-2-2-preview` / `high`），工具调用本身不暴露按次选择模型的参数；把 `model` 或 `effort` 留空则跟随豆包 CLI 账号默认模型或模型默认档位。
- **上下文**：不继承 DeepSeek 的对话，不是 `subagent_fork`。父智能体必须在 `prompt` 中给出完整任务。
- **费用**：调用消耗豆包账号额度，不走 DSH 的 DeepSeek 计费。

## 开发与测试

```bash
npm run check
npm test
```

测试全部使用假 CLI（`test/fake-doubao.mjs`）覆盖成功、CLI 错误、非零退出码、不可解析输出、空输出、超时、取消、找不到 CLI 与提示词长度校验，不消耗豆包额度。

目录结构：

```text
lib/index.js       Host 插件入口，注册 provider、声明设置策略、挂载模型列表路由
lib/provider.js    SubagentProvider 适配（能力声明、请求转换、结果映射）
lib/cli.js         豆包 CLI 发现、参数拼装、子进程生命周期与 JSON 解析
lib/models.js      执行 doubao model list --json 并解析模型目录
lib/routes.js      Host HTTP 路由：GET /plugin/dsh-subagent-doubao/models
lib/config.js      配置默认值、schemastery Config schema 与校验
lib/client.js      Client 半区：设置页组件与 settings.section 插槽注册
cordis.patch.yml   Host 插件行与 subagent_doubao 工具行
locale/            插件中心展示文案（中文 / 英文）
icon.svg           原始插件图标
test/              node:test 单元测试与假 CLI
```

## 版本记录

- **0.2.0**：新增可视化设置页（DSH 设置 → 豆包子智能体），可查看并修改全部 7 个配置项；模型 ID 使用动态下拉，选项来自 Host 实时执行的 `doubao model list --json`（`GET /plugin/dsh-subagent-doubao/models`，支持刷新/失败重试/保留当前值），不手写模型列表；Host 导出 schemastery `Config`（全部字段 volatile），修改保存后即时生效；默认配置改为 `model: seed-2-2-preview`、`effort: high`。
- **0.1.0**：首个可用版本。注册 `doubao` 外部子智能体 provider，并通过 `subagent_doubao` 工具向 DeepSeek 暴露；支持模型/强度/权限/超时配置、stdin 提示词、JSON 结果解析、超时与取消清理。
