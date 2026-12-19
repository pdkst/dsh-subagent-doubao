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

DSH 可以同时有多个 profile（例如 `web`、`desktop`、`tui`），请安装到实际使用的那个。`dsh plugin --profile <profile> ...` 会把参数原样转发给该 profile 目录（`~/.dsh/profiles/<profile>`）里的 `pnpm`；该 profile 尚未初始化时会先按模板初始化。安装成功后，如果新包声明了 `dsh.bundle`（本插件已声明），DSH 会把包名自动写入该 profile `package.json` 的 `dsh.profile.bundles`，并校验其 `engines.dsh` 兼容性（不兼容会拒绝安装）。`desktop` profile 由桌面端独占管理：需先用桌面端初始化并完全退出桌面端后再执行命令，日常也可直接在桌面端的插件页安装。

### 从 GitHub 安装

```bash
dsh plugin --profile <profile> add github:pdkst/dsh-subagent-doubao
```

把 `<profile>` 换成实际使用的 profile，例如 `--profile web`、`--profile desktop`；其它自定义 profile 同理。

### 本地开发目录安装（link:）

在仓库目录（本插件源码）里开发时，用 `link:` 把本地目录链接进 profile，改动源码后无需重新安装：

```bash
cd <仓库绝对路径>
dsh plugin --profile <profile> add "link:$PWD"
```

`$PWD` 由 shell 展开为仓库的绝对路径，请不要照抄别人的本机路径；也可以在仓库目录里执行 `dsh plugin --profile <profile> add link:.`（插件管理器会把相对路径按当前目录解析为绝对路径）。这会在 profile 的 `package.json` 里写入 `"dsh-subagent-doubao": "link:<仓库绝对路径>"`，并让 `node_modules/dsh-subagent-doubao` 软链到本地仓库目录。

### 桌面端插件页安装

也可以不敲命令：打开桌面端 **插件 → 添加插件 → 安装第三方插件**，在「包名或地址」里填入 `github:pdkst/dsh-subagent-doubao` 或本地插件目录的绝对路径，点击「安装」；插件页同样会写入该 profile 的依赖与 `dsh.profile.bundles`，并在需要重启时给出提示。

### 安装后确认与生效时机

安装完成后，在插件列表能看到「豆包子智能体」；新会话的可用工具里会出现 `subagent_doubao`。可以在 `~/.dsh/profiles/<profile>/package.json` 的 `dependencies` 和 `dsh.profile.bundles` 里确认安装结果；在 profile 的 `cordis.patch.yml` 中可以用插件行 id `dsh-subagent-doubao` 覆盖配置（见下文「配置」）。安装、卸载或更新插件（包括更新本地源码或切换 `link:` 目录）后，需要重启 / 重新加载对应的 DSH profile 才会生效：桌面端重启 DSH（或按插件页提示重启），`dsh web` 停止后重新启动。设置页里的配置修改按「配置」一节即时生效，不受此限制。

### 卸载

`--profile` 与安装时保持一致：

```bash
dsh plugin --profile <profile> remove dsh-subagent-doubao
```

卸载会移除该 profile 的依赖，并把 `dsh-subagent-doubao` 从该 profile 的 `dsh.profile.bundles` 中同步移除；`link:` 安装同样用这条命令卸载，不会删除本地仓库目录。卸载后同样需要重启 / 重新加载对应的 DSH profile。桌面端也可以在插件页本插件条目上点击「卸载」。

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
   doubao -C <cwd> -p - [--model <id>] [--effort <level>] --permission-mode <mode> --output-format stream-json [extraArgs...]
   ```

   任务提示词通过 stdin 写入（`-p -`），不会出现在进程参数里。stdout 逐行输出 stream-json 事件，插件边接收边把 `system`/`assistant`/`user`/`result` 事件归并进调用链（见下文）；最终仍解析最后一个 `type: "result"` 事件，把 `result.content` 包装成 DSH 的 `ContentBlock[]`，以 `completed` / `error` / `aborted` 结束。
2. `dsh-subagent-doubao-tool`：官方 `@deepseek-ai/dsh-tool-subagent` 行，绑定 `provider: doubao`、`toolName: subagent_doubao`、`maxDepth: provider-managed`。因此模型侧工具协议、并发/深度、完成通知与资源清理全部复用 DSH 现有实现。

因为豆包 CLI 自己负责工具循环与沙箱，DSH 侧不向它注入 `agentOptions`、preset、结构化输出 schema 或 DSH 工具；插件也不声明 `continuable`，不会伪装成可续聊的本地子智能体。

配置可视化：Host 半区从 `lib/config.js` 导出 schemastery `Config`（顶层 7 个字段全部带 `.volatile()`，默认值与 `DEFAULT_CONFIG`、`normalizeConfig` 一致），并在 `apply` 中向可选 `settings` 服务声明 `configure({ auto: false })`（关闭宿主自动设置页）。Client 半区 `lib/client.js` 以 `window.__ModuleLoader__.load` 裸模块格式加载，在 `settings.section` 插槽注册「豆包子智能体」设置页；页面通过 `configForms` 的 `whileServed` 懒绑定设置命名空间 `dsh-subagent-doubao`，读取 `getSnapshot()` 并用 `mutate([{ op: 'set', path: [字段], value }])` 只提交与已保存值不同的字段。Host 收到 `loader/volatile-update` 后重建并重新注册 provider，使修改即时生效。

模型下拉：Host 通过可选 `webServer` 服务注册 `GET /plugin/dsh-subagent-doubao/models`（沿用默认鉴权，仅同源页面可访问）。每次请求按当前配置的 `cliPath` 执行 `doubao model list --json`，逐行解析 `type: "result"` 事件里的模型条目（`id` / `name` / `is_default` / `efforts` / `default_effort`），返回 `{ ok, models, error }`；CLI 缺失、非零退出、`is_error`、空列表或超时（30 秒，终止进程组）都会转成限长错误信息，不影响子智能体主功能。Client 渲染固定的「跟随豆包 CLI 账号默认模型」空选项 + 返回的模型（带模型名与 id、CLI 默认标记）+ 当前配置值兜底项，不内置其它模型 ID。

调用链（trace）：Host 半区维护一份有界的内存存储（最多 50 次运行、每次最多 100 条时间线事件；单字段保留 24,000 字符）。`assistant` 的文本块按 message id 去重，`tool_use` 与 `tool_result` 按工具调用 id 合并为一条工具记录（名称、入参、状态、输出、错误标记），`result` 记录最终状态/答复/被拒绝的权限请求；没有逐事件输出时回退读取 `result.tool_calls` 快照。查询路由为 `GET /plugin/dsh-subagent-doubao/runs`（摘要列表，支持 `label`/`cwd`/`promptHash`/`status`/`limit` 过滤）与 `GET /plugin/dsh-subagent-doubao/runs/:id`（完整时间线）。Client 半区在 `tool.call.toolview` 插槽以 `subagent_doubao` 为 key 注册自定义卡片：对话中的每次子智能体调用都可以点击「查看调用链」展开助手文本与每次工具调用的输入/输出/耗时摘要，运行中每 1 秒自动刷新；设置页底部同时提供「最近调用链」列表。父智能体拿到的仍只有最终答复，调用链不会注入父会话上下文或 DSH Trajectory。

## 行为与限制

- **默认权限**：`permissionMode: always_allow` 会允许豆包 CLI 使用其普通工具（受豆包 CLI 自己的沙箱约束）。本插件不会自动传 `--dangerously-bypass-approvals-and-sandbox`；需要时请自行评估风险并通过 `extraArgs` 显式添加。
- **超时与取消**：DSH 中止/取消子智能体时，插件向 CLI 发送 `SIGTERM`，2 秒后仍未退出则向进程组发送 `SIGKILL`，最终以 `aborted` 结束；超时同样终止，以 `error` + 可操作诊断结束。
- **并发**：每次调用各自启动独立进程，不内置排队；并发上限受 DSH `subagent.maxActiveSubagents`（默认 8）和豆包账号自身限制约束。大量并行调用时请留意豆包账号额度与限流。
- **输出**：只把最终答复文本交回父智能体；CLI 内部工具调用、思考过程、stderr 日志不会进入 DSH 的对话历史或 Trajectory（调用链只单独保存在插件的内存存储中，并在自定义工具卡片/设置页查看）。失败时只附带安全、限长的错误诊断。
- **调用链保留范围**：仅保存在当前 DSH 进程内存中，DSH 重启后清空；超出 50 次运行或单次 100 条事件上限时会淘汰最老的已结束运行/省略后续事件。`stream_event` 增量与思考块不进入时间线（只保留最终助手文本与工具调用）；入参或结果过大（CLI 标记为 truncated）时只显示截断提示。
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
lib/routes.js      Host HTTP 路由：/models、/runs 与 /runs/:id
lib/trace.js       stream-json 对象切分、事件归并与有界调用链存储
lib/config.js      配置默认值、schemastery Config schema 与校验
lib/client.js      Client 半区：设置页、最近调用链列表与 subagent_doubao 调用链工具卡片
cordis.patch.yml   Host 插件行与 subagent_doubao 工具行
locale/            插件中心展示文案（中文 / 英文）
icon.svg           原始插件图标
test/              node:test 单元测试与假 CLI
```

## 版本记录

- **0.3.0**：支持查看豆包子智能体调用链。CLI 输出切换为 `--output-format stream-json`，捕获助手文本、工具调用（入参/输出/成功失败）与最终结果并存入有界内存存储；新增 `/runs` 与 `/runs/:id` 路由；对话中的 `subagent_doubao` 工具卡片可展开查看调用链（运行中自动刷新），设置页新增「最近调用链」列表。

- **0.2.0**：新增可视化设置页（DSH 设置 → 豆包子智能体），可查看并修改全部 7 个配置项；模型 ID 使用动态下拉，选项来自 Host 实时执行的 `doubao model list --json`（`GET /plugin/dsh-subagent-doubao/models`，支持刷新/失败重试/保留当前值），不手写模型列表；Host 导出 schemastery `Config`（全部字段 volatile），修改保存后即时生效；默认配置改为 `model: seed-2-2-preview`、`effort: high`。
- **0.1.0**：首个可用版本。注册 `doubao` 外部子智能体 provider，并通过 `subagent_doubao` 工具向 DeepSeek 暴露；支持模型/强度/权限/超时配置、stdin 提示词、JSON 结果解析、超时与取消清理。
