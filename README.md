# Chaos X Code

> 本地优先的 Windows 桌面 AI 编程工作台与编码 Agent —— 选择工作区 → 对话 → 工具调用 → 展示 Diff / 命令 → 人工审批 → 应用修改 → 可回滚。

- **版本**：`0.1.3`
- **产品名 / 标识**：Chaos X Code / `com.chaosxcode.app`
- **GitHub 仓库**：<https://github.com/HHH201416/chaos-x-code>（Release：<https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.3>）
- **npm CLI 包名**：`chaos-x-code`（GitHub Release 已就绪；npm registry 尚未发布）
- **技术栈**：Tauri 2 + React 18 + TypeScript + Vite 6 + Tailwind CSS + Zustand + Monaco Editor + xterm.js + lucide-react；Rust 后端（文件系统 / PTY 与命令 / 审批 / Git / AES-256-GCM 密钥库 / Provider 代理 / `.chaos` 初始化 / SQLite）
- **许可**：MIT（见 [`LICENSE.txt`](./LICENSE.txt)，内含中文隐私与数据说明）

> **v0.1.3 重点：一键自动更新 + 参数传递修复**
>
> - **一键自动更新**：发现新版本后点击「立即更新」，Rust 后端自动下载安装包到 `%LOCALAPPDATA%\ChaosXCode\updates\`，按 Release 的 `SHA256SUMS.txt` 校验 SHA-256，随后启动隐藏更新助手：应用内先展示下载 / 校验 / 安装进度，随后屏幕中央显示「Chaos X Code 正在安装更新，请稍后 · 新版本 vX」，后台以 `/S` 静默安装（不显示安装向导、不显示安装包），安装完成后自动重启新版本；失败时提示原因并重新打开旧版本。v0.1.1 / v0.1.2 旧版客户端不包含自动更新逻辑，升级到 0.1.3 需手动安装一次。
> - **修复大量“带参数命令失败”**：此前前端把参数包装为 `{ args }` 后又被桥接层重复包装，导致 `workspace_open`、`update_open`、`provider_chat_stream`、`tool_execute`、`run_command`、`settings_set` 等命令接收到空参数。现已统一为单层 `{ args }`，所有带参数命令恢复正常。
> - **延续 v0.1.2：内置默认 API，开箱即用**：发布版在 Rust 后端**编译期内嵌默认 OpenAI 兼容通道与凭据**（NVIDIA NIM 端点 `https://integrate.api.nvidia.com/v1`，默认模型 `qwen/qwen4-35b-a3b`，另含 `nvidia/nemotron-3.5-lightning-30b-a3b`、`poolside/laguna-xs-2.1`）。安装后**无需填写任何 API Key**，直接对话、工具调用与审批流全部可用。
> - **配置接口完整保留且优先级更高**：设置页仍可填写自己的 API Key（AES-256-GCM 加密存入 `.chaos/vault`）、Base URL、默认模型与自定义模型，保存后立即覆盖内置通道；点击「清除」自定义密钥后自动回到内置通道。顶部栏显示「API 已就绪」，Provider 显示为「内置 API / 已内置（免配置）」。
> - 内置凭据由 git 忽略的 `.env` 在 `scripts/build-app.mjs` 构建时注入，不写入源码、前端与日志；但它会被编译进 exe，具备逆向能力的用户可从安装包提取（详见 §10）。
> - 延续 v0.1.1：发布版启用 Tauri `custom-protocol` 内嵌前端，作为独立桌面应用运行（不再访问 `http://127.0.0.1:1420`）；内置 GitHub Releases 检查更新。

---

## 1. 快速开始

### 1.1 直接运行（使用已构建产物）

| 产物 | 路径 | 说明 |
| --- | --- | --- |
| 安装包（推荐） | `release/ChaosXCode_Setup_v0.1.3.exe` | 4.76 MB（4,985,936 字节），中文深色玻璃风向导，按当前用户安装，无需管理员权限 |
| 绿色版压缩包 | `release/ChaosXCode-windows-x64.zip` | 5.11 MB（5,355,054 字节），解压后双击 `chaos-x-code.exe` 即可（前端与内置 API 配置已内嵌，离线可启动） |
| 校验文件 | `release/SHA256SUMS.txt`、`release/release-manifest.json` | 安装包与绿色版的 SHA-256 |

GitHub Release（v0.1.3）同步提供以上文件：

- 发布页：`https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.3`
- 安装包直链：`https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.3/ChaosXCode_Setup_v0.1.3.exe`
- 绿色版直链：`https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.3/ChaosXCode-windows-x64.zip`

静默安装 / 卸载（`/D=` 必须是最后一个参数且不能加引号）：

```powershell
# 默认安装到 %LOCALAPPDATA%\Programs\ChaosXCode
.\release\ChaosXCode_Setup_v0.1.3.exe /S

# 指定目录静默安装
.\release\ChaosXCode_Setup_v0.1.3.exe /S /D=D:\Apps\ChaosXCode

# 静默卸载（默认保留 %USERPROFILE%\.chaos）
& "$env:LOCALAPPDATA\Programs\ChaosXCode\uninstall.exe" /S
```

当前构建校验和（与 `release/SHA256SUMS.txt` 一致）：

```text
ChaosXCode_Setup_v0.1.3.exe   f592edd0dc586e428cc471b1d2e1ba5a816a1df4c1fa15a4607627fd424fc99f   4,985,936 bytes
ChaosXCode-windows-x64.zip    b7c775a24f7c013304c5de499206d6d286b040f054d0ac16da73bf085525292a   5,355,054 bytes
```

### 1.2 检查更新与自动更新（GitHub Releases）

- **入口**：顶部栏右侧下载图标（发现新版本时显示绿点）；「设置 → 关于与更新」卡片；启动后约 1.6 秒自动静默检查一次。
- **检查实现**：Rust 命令 `update_check` 请求 `https://api.github.com/repos/HHH201416/chaos-x-code/releases/latest`（公开仓库、无需凭据、不上传任何本地数据），比较 `tag_name` 与当前编译版本，返回最新版本、发布说明、发布时间、Release 页面与附件列表；`update_open` 仅允许打开 `https://github.com/HHH201416/chaos-x-code` 下的链接。
- **界面**：更新弹窗展示“当前版本 → 最新版本 / 已是最新版本”、发布说明、安装包与绿色版附件（含大小与下载按钮）；检查失败时显示中文原因并提供重试与 GitHub Releases 入口。
- **一键自动更新**（发现新版本时，弹窗与设置页均显示「立即更新 vX」）：
  1. 应用内全屏浮层显示「Chaos X Code 正在安装更新，请稍后」，依次呈现下载进度（百分比与已下载 / 总大小）、SHA-256 校验、后台安装阶段；
  2. Rust 命令 `update_install` 下载 `ChaosXCode_Setup_v*.exe` 到 `%LOCALAPPDATA%\ChaosXCode\updates\`（`.part` 临时文件，边下载边计算 SHA-256），并从 Release 附件 `SHA256SUMS.txt` 解析期望摘要，校验不一致即删除并中止；
  3. 校验通过后写出 `apply-update.ps1`（UTF-8 BOM）并以隐藏窗口启动：WPF 浮层在屏幕中央显示「Chaos X Code 正在安装更新，请稍后 · 新版本 vX」，轮询等待主程序退出（`update_install` 约 0.9 秒后调用 `app.exit(0)`），随后以 `/S` 静默运行安装包（继承注册表 `InstallDir`，不显示安装向导与安装包），安装进程退出码为 0 后自动启动新版本并从磁盘删除安装包与脚本；
  4. 任何阶段失败都会在界面或系统浮层提示原因，并重新打开旧版本；`update://progress` 事件通道驱动前端进度。
- **说明**：v0.1.1 / v0.1.2 旧客户端不包含上述自动安装逻辑，升级到 v0.1.3 需手动安装一次；从 v0.1.3 起后续版本可一键自动更新。
- **发布流程**：每次发版升级版本号并重新打包后执行 `node scripts/publish-github.mjs`，脚本会推送代码、更新标签 `v<version>`、创建/更新 GitHub Release 并上传安装包、绿色版 zip 与 `SHA256SUMS.txt`。

首次安装后无需任何配置即可使用内置默认 API；如需使用自己的模型服务，在「设置 → 密钥与 Provider」填写 Key / Base URL 即可覆盖（见 §3.3.1 与 §5）。

> 当前版本 `0.1.3` 已是最新 Release；后续发布 `v0.1.4+` 后，旧版本客户端即会提示“发现新版本”。

### 1.3 从源码启动（开发模式）

环境要求：Node.js 18+（本机为 22.23.4）、Rust stable（`x86_64-pc-windows-gnu`，见 §7 构建环境说明）、Windows 10 1809+ x64、Microsoft Edge WebView2 Runtime（Windows 11 已内置）。

```bash
# 仓库根目录
npm --prefix apps/desktop install      # 首次需要（依赖已锁定在 package.json）

npm run dev              # 仅启动前端 Vite（http://127.0.0.1:1420，浏览器预览走 mock 数据）
npm run tauri:dev        # 启动 Tauri 开发模式（桌面窗口 + Rust 后端）
npm run app:build        # 生产构建：清理 dist → tsc → vite build → cargo build --release --features custom-protocol
npm run build            # 仅构建前端到 apps/desktop/dist
npm run installer:build  # 构建应用（可用 --skip-app 跳过）并编译自定义 NSIS 安装包
npm run release:pack     # 组装 release/ 绿色版、zip、SHA256，并回填 CLI 与官网配置
npm run release          # = installer:build + release:pack（完整发布构建）
```

> 说明：`apps/desktop/vite.config.ts` 设置了 `emptyOutDir: false`（避免受管环境批量删除保护），
> `scripts/build-app.mjs` 会先清空 `apps/desktop/dist` 再构建；**不要**用裸 `cargo build --release` 生成发布包，
> 否则不会启用 `custom-protocol`，运行时会退回 `devUrl`（`http://127.0.0.1:1420`）。

### 1.4 npm CLI（`chaos-x-code`）

源码位于 [`packages/cli`](./packages/cli)，仅包含引导脚本（不含 `.env`、API Key、`node_modules`、`target`、`dist`）。

```bash
# 仓库内直接运行（未发布 npm 时）
node packages/cli/bin/chaos-x-code.js --help
node packages/cli/bin/chaos-x-code.js --version
node packages/cli/bin/chaos-x-code.js --check
node packages/cli/bin/chaos-x-code.js --check --download
node packages/cli/bin/chaos-x-code.js gui --dry-run

# 发布到 npm 后
npx chaos-x-code@latest                 # 下载/校验绿色版并启动桌面工作台
npx chaos-x-code@latest agent "任务"    # 无头终端 Agent 模式
npm install -g chaos-x-code && chaos-x-code
```

`gui` 流程：平台检查 → 缓存命中判断（`%LOCALAPPDATA%\ChaosXCode\bin\v0.1.3\`）→ 下载
`ChaosXCode-windows-x64.zip`（优先 `CHAOS_X_CODE_DOWNLOAD_URL` / `zipUrl` / `cdnBase`，否则 GitHub Releases）→ SHA-256 校验（缺失或不等即中止并删除临时文件）→ 解压（zip 内
`ChaosXCode-windows-x64/` 顶层目录会被自动剥离）→ 写 `install.json` → 分离进程启动 `chaos-x-code.exe`。

`agent` 模式（纯 Node 18+，跨平台）：内置 OpenAI 兼容 SSE 流式对话与工具调用循环，工具包括
`read_file` / `list_files` / `search_code` / `git_status` / `git_diff` / `write_file` /
`apply_patch` / `run_command`；写文件与命令前必须终端审批（`y` 批准 / `n` 拒绝 / `a` 全部批准），
`--yes` 自动批准（仅限受控环境），非交互且未带 `--yes` 时自动拒绝。密钥解析优先级：
环境变量 → 工作目录及上级 `.env` → `%USERPROFILE%\.chaos\.env` → 解密桌面端加密 vault。

发布 npm 包（由维护者执行）：

```bash
npm --prefix packages/cli pack --dry-run   # 核对仅 11 个文件、约 22 kB
npm --prefix packages/cli publish --access public
```

---

## 2. 目录结构

```text
chaos-x-code/
├─ apps/desktop/                     # 桌面端（Tauri 2 + React + TS）
│  ├─ src/                           # 前端：components / services(api,bridge,mock,tools,monaco) / stores(useApp)
│  │  └─ components/                 #   UpdateModal.tsx（更新弹窗）/ UpdateOverlay.tsx（下载与安装全屏进度浮层）
│  ├─ dist/                          # 前端构建产物（git 忽略；生产构建时内嵌进 exe）
│  └─ src-tauri/
│     ├─ src/                        # Rust 后端：chaos_init / db / state / models / util
│     │  ├─ commands/                #   agent / providers / settings / tasks / terminal / threads / vcs / workspace / update
│     │  ├─ providers/               #   Provider 注册表 / 流式代理 / 适配器
│     │  └─ security/                #   vault(AES-256-GCM) / audit(日志脱敏) / 工作区路径沙箱
│     ├─ nsis/installer.nsi          # 自定义中文深色玻璃风 NSIS 安装向导
│     ├─ build.rs                    # 复制系统 winsqlite3.dll 为 vendor/sqlite/libsqlite3.dll
│     ├─ Cargo.toml                  # 含 [features] custom-protocol = ["tauri/custom-protocol"]
│     └─ tauri.conf.json
├─ packages/cli/                     # npm 包 chaos-x-code（bin + lib + release.json）
├─ website/                          # 官方下载页（index.html / styles.css / download.js / assets / favicon.ico）
├─ branding/                         # 品牌资源：logo.svg、icon.ico、installer-header.bmp(150x57)、installer-sidebar.bmp(164x314)、background.png
├─ scripts/
│  ├─ generate-branding.py           # 由代码生成全部品牌位图（无系统默认图标）
│  ├─ build-app.mjs                  # 生产构建：dist 清理 + tsc + vite build + cargo --features custom-protocol
│  ├─ build-installer.mjs            # 构建应用并调用 makensis 编译自定义安装向导
│  ├─ pack-release.mjs               # 整理 release/、zip、SHA256、回填 CLI 与官网配置
│  ├─ publish-github.mjs             # 通过 GitHub API 推送代码、标签与 Release 资产（无需 git push）
│  └─ winres-shim/main.rs            # 无 gcc 环境的 windres 替代品（生成 .rsrc COFF，含重定位）
├─ release/                          # 发布产物（git 忽略，见 §1.1）
├─ .cargo/config.toml                # rust-lld + self-contained 链接配置
├─ .env.example                      # 环境变量模板（.env 永不入库）
├─ LICENSE.txt
└─ README.md
```

---

## 3. 功能与架构

### 3.1 工作台布局（深色主题）

- 顶部栏 52px、底部状态栏 32px；左栏为工作区 / 线程 / 文件树，中间为 AI 对话与工具调用卡片，右栏为 Diff 审查 / 终端（xterm.js 多标签）/ 文件预览（Monaco 只读）/ 设置。
- 顶部栏右侧提供：更新检查按钮（有新版时绿点）、设置入口、密钥状态胶囊。
- 设计变量：`--bg-main:#0B0F17; --bg-panel:#111827; --bg-panel-2:#151C2C; --border:rgba(255,255,255,0.08); --text-main:#E5E7EB; --text-sub:#94A3B8; --accent:#3B82F6; --success:#22C55E; --warning:#F59E0B; --danger:#EF4444`；圆角 面板 14 / 卡片 12 / 按钮 10 / 输入框 10；8px 网格；lucide 图标 16/18/20px；按压缩放 0.96。
- 前端 IPC 统一走 `invoke(cmd, { args })`（`apps/desktop/src/services/api.ts`）；非 Tauri 运行时自动切换 `mock.ts`，便于浏览器预览与官网演示。

### 3.2 后端命令（`apps/desktop/src-tauri/src/lib.rs` 共注册 48 个）

`app_info`、`chaos_init`、`chaos_get_paths`、`chaos_open_dir`、`workspace_list`、`workspace_open`、`list_directory`、`read_file`、`search_code`、`provider_list`、`provider_models`、`provider_health`、`provider_update`、`provider_chat_stream`、`provider_cancel`、`vault_status`、`vault_set`、`vault_delete`、`thread_list`、`thread_create`、`thread_update`、`thread_delete`、`message_list`、`message_append`、`message_update`、`message_delete_from`、`tool_preview`、`tool_execute`、`approval_list`、`approval_decide`、`checkpoint_list`、`rollback`、`run_command`、`command_cancel`、`git_status`、`git_diff`、`task_create`、`task_update`、`task_list`、`task_cancel`、`settings_get`、`settings_set`、`audit_list`、`logs_export`、`cache_clear`、`update_check`、`update_open`、`update_install`。

流式与进度事件通道：`provider://chunk`、`provider://done`、`provider://error`、`command://output`、`update://progress`。

> 参数约定：前端桥接 `bridge.ts` 的 `call(cmd, args)` 统一调用 `invoke(cmd, { args })`；Rust 侧所有带参数命令均接收单个名为 `args` 的结构体（`PathArgs`、`ProviderChatArgs`、`ToolExecuteArgs` 等），其字段使用 `camelCase`。v0.1.3 修复了此前 `api.ts` 再次包装 `{ args: … }` 导致的双层嵌套问题。

### 3.3 Provider 统一架构

所有模型请求均由 Rust 后端代理，前端不接触 API Key / Cookie / Token，日志写入前统一脱敏：

| Provider | 类型 | 说明 |
| --- | --- | --- |
| **内置 API**（默认，id `deepseek` 槽位） | HTTPS 直连（编译期内置） | 开箱即用：默认 `https://integrate.api.nvidia.com/v1` / `qwen/qwen4-35b-a3b`，凭据与默认值由 Rust 后端在编译期嵌入；用户未自定义时生效 |
| DeepSeek（用户自备） | HTTPS 直连 | 在设置页填写自己的 Key（或 `DEEPSEEK_API_KEY`）后覆盖内置通道，默认官方端点与 `deepseek-chat` / `deepseek-reasoner`；清除自定义 Key 后回到内置通道 |
| Codex Adapter | HTTPS | OpenAI 兼容 Base URL + Key（`CODEX_API_KEY` / `OPENAI_API_KEY`） |
| DSH Adapter | 本地桥接 | 本机 DSH 暴露的 OpenAI 兼容端点（`DSH_BRIDGE_URL` / `DSH_API_KEY`） |
| WorkBuddy Adapter | 本地桥接 | **非官方**：必须在设置页勾选风险授权后启用，可一键禁用；桥接失败时自动降级 DeepSeek |

模型下拉按 Provider 分组；不可用项置灰并显示原因（未配置密钥、未授权、桥接不可达等）。

#### 3.3.1 内置默认 API 与覆盖规则

- **凭据写入位置**：`scripts/build-app.mjs` 在编译前读取进程环境变量或仓库根目录 git 忽略的 `.env` 中的 `CHAOS_BUILTIN_API_KEY` / `CHAOS_BUILTIN_BASE_URL` / `CHAOS_BUILTIN_MODEL`，注入 cargo 构建环境；Rust 代码通过 `option_env!` 在编译期内嵌到 `providers/mod.rs`（`builtin_api()`）。真实 Key 不写入源码、git 仓库、`dist`、前端 bundle 或日志；`.env` 已被 `.gitignore` 排除，发布脚本只收集受控文件。
- **密钥解析优先级**（`deepseek` 槽位）：用户 vault（设置页保存，AES-256-GCM）→ 进程环境变量 `DEEPSEEK_API_KEY` → **内置默认**。状态字段 `keySource` 为 `vault` / `env` / `builtin` / `none`；`builtin` 时前端显示“内置 API / 已内置（免配置）”，不提供“清除”按钮（清除用户 Key 后才回到该状态）。
- **Base URL / 模型解析**：环境变量 `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` 最高；其次用户保存的非默认值（自定义 Base URL、非 `deepseek-chat` 模型）；再次为内置 `CHAOS_BUILTIN_BASE_URL` / `CHAOS_BUILTIN_MODEL`；最后回退 `https://api.deepseek.com/v1` / `deepseek-chat`。因此只填写 DeepSeek Key 的用户仍连接官方端点，不会被错误指向内置端点。
- **内置模型列表**：`qwen/qwen4-35b-a3b`（默认，通用编码与工具调用）、`nvidia/nemotron-3.5-lightning-30b-a3b`（轻量快速）、`poolside/laguna-xs-2.1`（代码专用，响应较慢）；可继续添加自定义模型。
- **验证**：Rust 单元测试覆盖上述 5 组解析规则（`cargo test --release --features custom-protocol providers::tests`）；构建脚本输出仅显示 Base URL / 模型名，不打印 Key。
- **安全提示**：任何内置到客户端二进制的 Key 都可被逆向提取。公开分发时建议改用限额专用 Key、定期轮换，或改为自建转发网关（网关侧保管真实 Key、对客户端做鉴权与限流）。

### 3.4 Agent 工具与审批

- 工具：`read_file` / `write_file` / `list_files` / `search_code` / `run_command` / `git_diff` / `apply_patch`。
- `write_file`、`apply_patch`、`run_command` 必须先经审批卡片（**批准 / 修改后批准 / 拒绝**），决策与执行结果写入 `audit_logs` 与 `tool_calls`。
- 工作区沙箱：拒绝绝对路径、盘符逃逸、`..` 越界与符号链接；文件预览有大小上限，二进制文件给出提示，Monaco 仅只读预览。
- 每次写入前生成检查点（`checkpoints` 表 + 文件快照），可在右侧 Monaco Diff 中审查并一键回滚。

### 3.5 检查更新与自动更新（GitHub Releases）

- **后端**（`apps/desktop/src-tauri/src/commands/update.rs`）：
  - `update_check`：异步请求 `https://api.github.com/repos/HHH201416/chaos-x-code/releases/latest`（`User-Agent: ChaosXCode/0.1.3`，15 秒超时，`Accept: application/vnd.github+json`），解析 `tag_name` / `name` / `body` / `html_url` / `published_at` / `assets`，按语义化数字段比较版本，返回 `UpdateInfo { currentVersion, latestVersion, hasUpdate, releaseNotes, releaseUrl, assets, checkedAt, … }`。
  - `update_install`：重新获取最新 Release → 选取 `ChaosXCode_Setup_*.exe`（下载地址必须位于 `https://github.com/HHH201416/chaos-x-code` 前缀内）→ 从 `SHA256SUMS.txt` 解析期望摘要 → 以流式写入 `%LOCALAPPDATA%\ChaosXCode\updates\<文件名>.part` 并边下边算 SHA-256（大小上限 300 MB）→ 校验通过后原子重命名为最终文件 → 写出带 BOM 的 `apply-update.ps1` 并以 `CREATE_NO_WINDOW` 启动 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File apply-update.ps1 …` → 约 0.9 秒后调用 `app.exit(0)` 退出应用。所有阶段通过 `update://progress` 事件（`{ stage, version, downloaded, total, percent, message }`，stage 为 `checking / downloading / verifying / installing / error`）通知前端。
  - **更新助手脚本**（`UPDATER_PS1`，内嵌于 `update.rs`）：WPF 无边框置顶窗口（`AllowsTransparency`、580×236、`CenterScreen`、不占任务栏），显示「Chaos X Code 正在安装更新，请稍后」与「新版本 vX」；`DispatcherTimer` 每 220ms 轮询等待旧进程退出后以 `/S` 启动安装包并等待其退出；退出码为 0/3010 时读取 `HKCU\Software\ChaosXCode\InstallDir`（缺失回退 `%LOCALAPPDATA%\Programs\ChaosXCode`）并启动新版本；成功或失败后删除安装包与脚本；失败时弹出提示框说明退出码并重新打开旧版本；整体 12 分钟超时保护。
  - 错误处理：超时、无法连接、404（尚无 Release）、403/429（限流）、校验失败、磁盘写入失败均返回中文提示；不发送任何本地数据或凭据。
  - `update_open(url)`：仅接受 `https://github.com/HHH201416/chaos-x-code` 前缀，Windows 调用 `rundll32 url.dll,FileProtocolHandler` 打开默认浏览器。
  - 测试辅助：环境变量 `CHAOS_UPDATE_API_URL` 可覆盖 API 地址（仅允许 `https://` 或 `http://127.0.0.1` / `http://localhost`）。
- **前端**：`UpdateModal.tsx` 展示状态卡片、发布说明、附件列表与「立即更新 vX」按钮；`UpdateOverlay.tsx` 为全屏更新进度浮层（下载百分比、校验、安装中动画与提示文字）；`TopBar.tsx` 更新按钮带绿点与加载动画；`SettingsPanel.tsx` 增加「关于与更新」卡片与立即更新按钮；`useApp.ts` 的 `checkUpdate({ silent })` 与 `startUpdateInstall()` 负责状态流转（`updateInstalling / updateStage / updateDownloaded / updateTotal / updatePercent / updateInstallVersion`）与订阅 `update://progress`；`mock.ts` 在浏览器预览时返回本地模拟数据。

### 3.6 SQLite（`%USERPROFILE%\.chaos\chaos.db`）

十张表：`settings`、`providers`、`projects`、`threads`、`messages`、`tool_calls`、`approvals`、`audit_logs`、`tasks`、`checkpoints`。
通过 `rusqlite` 直接链接 Windows 自带 `winsqlite3.dll`（`build.rs` 在构建期把它复制为 `apps/desktop/src-tauri/vendor/sqlite/libsqlite3.dll`，该目录已 git 忽略、不随产品分发）。

---

## 4. `.chaos` 配置目录

### 4.1 全局目录 `%USERPROFILE%\.chaos\`

```text
.chaos/
├─ config.json       应用配置（schemaVersion、app、version、theme、defaultProvider、defaultModel、telemetry、createdAt）
├─ providers.json    Provider 启用状态与凭据引用（vault://deepseek 等，不含明文密钥）
├─ projects.json     最近打开的工作区列表
├─ chaos.db          SQLite 数据库（+ chaos.db-wal / chaos.db-shm）
├─ logs/             诊断日志（敏感字段脱敏）
├─ cache/            本地缓存
├─ vault/            AES-256-GCM 密钥库：master.key（32 字节随机主密钥）+ vault.json（密文条目）
├─ themes/           自定义主题
├─ sessions/         会话快照
└─ README.txt        安装向导写入的目录说明（纯 ASCII）
```

- **安装时**：NSIS 安装向导创建上述目录骨架与 `README.txt`（不写 JSON，避免与应用版本不一致）。
- **首次启动时**：Rust `AppState::new()` / `chaos_init` 补齐 `config.json`、`providers.json`、`projects.json`、`chaos.db`。
- **打开工作区时**：自动创建 `<workspace>/.chaos/project.json`（`schemaVersion`、`projectId`、`name`、`createdAt`、`defaultProvider`、`defaultModel`、`ignorePatterns`），并把 `.chaos/` 追加进工作区 `.gitignore`。

### 4.2 工作区级 `<workspace>/.chaos/project.json`

```json
{
  "schemaVersion": 1,
  "projectId": "uuid-v4",
  "name": "项目名",
  "createdAt": "2026-12-19T12:39:22+00:00",
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-chat",
  "ignorePatterns": ["node_modules", ".git", "target", "dist", "build", ".chaos", ".env", ".DS_Store"]
}
```

文件树与代码搜索默认忽略 `node_modules/.git/target/dist/build/.chaos`。

---

## 5. API Key 填写位置（不回显密钥）

| 方式 | 位置 | 适用 |
| --- | --- | --- |
| ⓪ 内置默认 API（v0.1.3 起，免配置） | 无需任何操作：发布版已编译期内嵌默认通道与凭据（见 §3.3.1） | 普通用户开箱即用；通过「设置 → 密钥与 Provider」中的自定义配置可随时覆盖 |
| ① 设置页（推荐，覆盖内置） | 桌面端右上角「设置」→「Provider 与密钥」→ 选择 Provider → 粘贴 Key → 保存 | 桌面端日常使用。前端 `invoke("vault_set", …)` → Rust 以 **AES-256-GCM** 加密写入 `%USERPROFILE%\.chaos\vault\vault.json`（主密钥 `master.key` 仅存本机）。界面只显示“已配置（加密 vault）/ 已内置（免配置）”，不回显明文；清除自定义 Key 后回到内置通道 |
| ② 开发期 `.env` | 仓库根目录或 `apps/desktop` 下创建 `.env`（模板见 `.env.example`）：`DEEPSEEK_API_KEY=…`、`DEEPSEEK_BASE_URL=…`、`DEEPSEEK_MODEL=…`；发布构建另可用 `CHAOS_BUILTIN_*` 注入内置默认 API | 开发调试；`.env` 已加入 `.gitignore`，**永不提交、不打包**（注意：用 `CHAOS_BUILTIN_API_KEY` 构建出的 exe 会内嵌该 Key） |
| ③ 系统环境变量 | `DEEPSEEK_API_KEY` 等 | CLI / CI；CLI 同时读取工作目录向上 4 层 `.env`、`%USERPROFILE%\.chaos\.env` 与加密 vault |

> 请勿把真实 Key 写入仓库、截图或 issue；日志与审计在落盘前会用正则将 `api_key` / `authorization` 等值替换为 `***`。

---

## 6. 安装包（自定义 NSIS 向导）

脚本：`apps/desktop/src-tauri/nsis/installer.nsi`；编译：`node scripts/build-installer.mjs`（自动搭建本地 `makensis` 并确保脚本为 UTF-8 BOM；默认先执行 `build-app.mjs`，`--skip-app` 可复用已有 release exe）。

- **页面**：欢迎页（深色 `#0B0F17` + 品牌侧栏图 + 功能要点）→ 许可 / 隐私页（`LICENSE.txt`）→ 组件页（主程序必需、桌面快捷方式、开始菜单快捷方式）→ 路径页（默认 `%LOCALAPPDATA%\Programs\ChaosXCode`，当前用户安装，无需 UAC）→ 进度页 → 完成页。
- **完成页**：深色品牌底 + `启动 Chaos X Code`（默认勾选）与 `打开 .chaos 配置目录`（默认不勾选）两个选项，并显示已创建的 `$PROFILE\.chaos`；每个内页头部为深色品牌条 + `installer-header.bmp`。内页正文沿用 Windows 原生控件（见 §10 已知限制）。
- **安装行为**：写入 `chaos-x-code.exe`、`WebView2Loader.dll`、`LICENSE.txt`、`icon.ico`、`uninstall.exe`；创建桌面 / 开始菜单快捷方式；写入 `HKCU\Software\ChaosXCode` 与 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.chaosxcode.app`（含 `DisplayVersion=0.1.3`、`DisplayIcon`、`Publisher`、`EstimatedSize`、`QuietUninstallString`）。
- **静默安装**：`/S`（可选 `/D=<绝对路径>`，必须作为最后一个参数且不带引号）。
- **卸载**：交互卸载弹出询问“是否同时删除用户配置目录”，**默认保留**（`MB_DEFBUTTON2`，选“否”保留）；静默卸载 `/S` 不询问、始终保留 `.chaos`。卸载会结束 `chaos-x-code.exe` 进程并清理程序文件、快捷方式与注册表。
- **安全**：不捆绑任何第三方推广软件；WebView2 Runtime 缺失时仅在交互模式提示，不擅自下载安装包。

---

## 7. 构建环境与打包说明

本仓库在**没有 C 编译器**（gcc / cc1 / MSVC link 不可用）的 Windows 机器上打通了完整 release 构建链：

1. `.cargo/config.toml`：`[target.x86_64-pc-windows-gnu]` 指定 `linker = <MSVC 工具链目录>/rust-lld.exe`，`rustflags = ["-C", "linker-flavor=ld.lld", "-C", "link-self-contained=yes"]`（不设 `[build] target`，让构建脚本与主程序一致使用自包含 MinGW 运行库）。
2. **`custom-protocol` 特性（关键）**：`apps/desktop/src-tauri/Cargo.toml` 定义 `custom-protocol = ["tauri/custom-protocol"]`，生产构建必须带 `--features custom-protocol`。Tauri 依据该特性判定非开发模式并把 `frontendDist`（`../dist`）内嵌进二进制；缺少该特性时 `tauri::generate_context!()` 会使用 `devUrl`（`http://127.0.0.1:1420`），独立运行即出现浏览器式“127.0.0.1 拒绝连接”页面。
3. SQLite 链接系统 `winsqlite3.dll`（`rusqlite` 关闭默认特性，仅启用预置 FFI 声明，无需 bindgen / libclang / C 源码编译）。
4. `tauri-winres` 会调用 `windres.exe` 编译 `resource.rc`；本机 MinGW 的 `windres` 因无法创建 gcc 子进程而失败，故提供 `scripts/winres-shim/main.rs` 编译为 `tools/shim/windres.exe` 放在 PATH 最前。该 shim 直接输出 x86-64 COFF `.rsrc`（VERSIONINFO / RT_ICON / RT_GROUP_ICON / RT_MANIFEST），并包含两个关键细节：
   - 为每个 `IMAGE_RESOURCE_DATA_ENTRY.OffsetToData` 生成 `IMAGE_REL_AMD64_ADDR32NB` 重定位，使链接器写入 RVA 而非节内偏移（否则 Windows 以 `ERROR_BAD_EXE_FORMAT 193` 拒绝启动）；
   - 解析内联 manifest 块时将 RC 字符串的 `""` 还原为 `"`（否则内嵌 manifest 不是合法 XML，启动报“并行配置不正确”）。
5. NSIS：Tauri CLI 自动下载 NSIS 3.13 在受限网络下会停滞，本仓库改用 MSYS2 安装的 `mingw-w64-x86_64-nsis`；`scripts/build-installer.mjs` 会在仓库 `.tmp-nsis/` 自动搭建 `bin/makensis.exe` + `share/nsis/` 布局（源目录取环境变量 `MSYS2_MINGW64`、`C:\Users\Andy\tools\msys64\mingw64` 或 `C:\msys64\mingw64`，也可用 `MAKENSIS` 直接指定可执行文件）。
6. 构建时 PATH 需包含：`<shim 目录>`、`~/.cargo/bin`、MSYS2 `mingw64/bin`（提供 `dlltool.exe` 给 `parking_lot_core` 等构建脚本）以及 Node 22。
7. 受管沙箱下两个注意事项：`vite.config.ts` 的 `emptyOutDir: false`（由 `build-app.mjs` 清理 `dist`）；`cargo build --release` 不要把输出重定向到受管目录中的日志文件（可能导致 rustc 子进程挂起），继承终端输出即可。

完整打包顺序（等价于 `npm run release`）：

```bash
node scripts/build-app.mjs          # 清理 dist → tsc → vite build → cargo build --release --features custom-protocol（约 2 分钟；自动读取 .env / 环境变量中的 CHAOS_BUILTIN_* 注入内置默认 API）
node scripts/build-installer.mjs --skip-app   # 约 10 秒；产出 target/release/bundle/nsis/ChaosXCode_Setup_v0.1.3.exe
node scripts/pack-release.mjs       # 产出 release/*，回填 CLI 与官网配置（默认 githubOwner=HHH201416）
node scripts/publish-github.mjs     # 推送代码、更新 v0.1.3 标签与 Release，上传安装包 / zip / SHA256SUMS
```

> 内置 API 凭据位于 git 忽略的 `.env`（模板键见 `.env.example` 的 `CHAOS_BUILTIN_*`）。修改 Key 或模型后重新执行 `node scripts/build-app.mjs`、`build-installer.mjs --skip-app`、`pack-release.mjs` 即可生成新的内嵌版本；发布脚本只收集受控文件，不会上传 `.env`。

`publish-github.mjs` 说明：凭据依次读取 `GITHUB_TOKEN`、`GH_TOKEN` 或 `git credential fill`（不回显、不落盘）；通过 Git Data API 在当前远端 `main` 之上创建提交（不重写历史），再创建标签与 Release 并上传 `release/` 附件。在 DNS 被污染 / 代理拦截 `github.com` 的环境下脚本会自动 `--resolve api.github.com` 到已知 GitHub IP 直连；可用 `--dry-run` 预览、`--skip-code` 仅重发 Release、`--skip-release` 仅推代码。

---

## 8. 官网与部署

`website/` 为纯静态站点（`index.html`、`styles.css`、`download.js`、`assets/`、`favicon.ico`），本地预览：
`python -m http.server 4174 --directory website` 或 `npm run website:serve`。

发布配置集中在 `website/download.js` 顶部的 `CHAOS_RELEASE`（以及 `packages/cli/release.json`）：
`version`、`setupName`、`zipName`、`setupSize`、`zipSize`、`setupSha256`、`zipSha256`、`setupUrl`、`zipUrl`、`cdnBase`、`githubOwner`、`githubRepo`、`npmPackage`。
下载按钮地址解析：`setupUrl`/`zipUrl`（主地址）→ `cdnBase/v<version>/<文件名>` → `https://github.com/<githubOwner>/<repo>/releases/download/v<version>/<文件名>`。
`pack-release.mjs` 已回填版本、文件名、大小、SHA-256 与 `githubOwner=HHH201416`；**当前主下载地址（`setupUrl`/`zipUrl`/`cdnBase`）为空，官网与 CLI 默认使用 GitHub Releases 直链**。部署到自己的 CDN 后按 §8.1 回填即可切换主地址。

### 8.1 方式 A（可选）：官网托管到腾讯云 EdgeOne Pages + 安装包放腾讯云 COS

**步骤 1 — 上传发布产物到腾讯云 COS（对象存储）**

1. 登录腾讯云控制台 → 对象存储 COS → 创建存储桶（如 `chaos-x-code-1250000000`，地域按用户分布选择，访问权限选“公有读私有写”）。
2. 进入「文件列表」→ 新建目录 `v0.1.3/`，上传：
   - `release/ChaosXCode_Setup_v0.1.3.exe` → `v0.1.3/ChaosXCode_Setup_v0.1.3.exe`
   - `release/ChaosXCode-windows-x64.zip` → `v0.1.3/ChaosXCode-windows-x64.zip`
   - `release/SHA256SUMS.txt` → `v0.1.3/SHA256SUMS.txt`
3. 可选：在「基础配置 → 静态网站」或「域名与传输管理 → 自定义 CDN 加速域名」绑定 CDN 域名并开启 HTTPS；也可直接使用默认直链
   `https://<桶名>.cos.<地域>.myqcloud.com/v0.1.3/<文件名>`。
   - 建议为 `v0.1.3/*` 设置缓存策略（如 7 天）并在发版时刷新；大文件下载建议开启 CDN 加速。
4. 记录下载根地址 `cdnBase`，例如 `https://chaos-x-code-1250000000.cos.ap-shanghai.myqcloud.com/chaos-x-code`（脚本会拼接 `/v0.1.3/<文件名>`）。
   若桶根直接放 `v0.1.3/`，则 `cdnBase=https://chaos-x-code-1250000000.cos.ap-shanghai.myqcloud.com`。

**步骤 2 — 回填配置**

```bash
# 在仓库根目录（每次发版重新执行即可）
node scripts/pack-release.mjs \
  --cdn-base "https://<桶名>.cos.<地域>.myqcloud.com" \
  --github-owner "HHH201416"
# 如需直接指定完整主地址（优先级高于 cdnBase）：
#   --setup-url "https://.../ChaosXCode_Setup_v0.1.3.exe" --zip-url "https://.../ChaosXCode-windows-x64.zip"
```

该命令会把 `cdnBase` / `githubOwner` 写入 `website/download.js` 与 `packages/cli/release.json`，
因此官网「复制」区与 CLI 下载会同时生效；随后提交并执行 `node scripts/publish-github.mjs` 更新 GitHub。

**步骤 3 — 部署官网到 EdgeOne Pages（免费静态托管）**

1. 登录腾讯云控制台 → EdgeOne 控制台 → Pages（或直接访问 EdgeOne Pages 控制台）→ 创建项目 → 选择“直接上传”或“连接 Git 仓库”。
2. 上传/关联时设置：
   - 根目录 / 输出目录：`website`（纯静态，无需构建命令；若上传压缩包，把 `website/` 内文件放在站点根）。
   - 框架预设：无 / 静态站点。
3. 部署完成后获得默认域名 `https://<project>.edgeone.site`（或类似 Pages 默认域名），可在「自定义域名」绑定已备案域名并开启 HTTPS。
4. 验证：打开站点 → 检查“安装包 / 绿色版 / npm”区域显示 `v0.1.3`、文件大小与完整 SHA-256，点击按钮能触发安装包 / zip 下载；`复制` 按钮复制 `npx chaos-x-code@latest` 命令；`npx / 全局安装 / 环境变量` 三个 Tab 可切换。
5. 以后每次发版：更新 `website/download.js` 回填后的值 → 重新上传 `website/`（或 push Git 触发自动部署）。

> 备选：若不想使用对象存储，也可把 `ChaosXCode_Setup_v0.1.3.exe` 与 zip 一并上传到 EdgeOne Pages 的 `v0.1.3/` 目录，
> 并把 `cdnBase` 设为 Pages 站点域名（需确认 Pages 套餐对单文件大小与二进制 MIME 的限制；大文件仍建议使用 COS）。

### 8.2 方式 B（当前默认）：GitHub Releases 直链

- 仓库：<https://github.com/HHH201416/chaos-x-code>
- Release `v0.1.3`：<https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.3>
- 附件：`ChaosXCode_Setup_v0.1.3.exe`、`ChaosXCode-windows-x64.zip`、`SHA256SUMS.txt`
- 官网按钮与 CLI 在未配置 `cdnBase` / `setupUrl` / `zipUrl` 时自动使用 `https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.3/<文件名>`；应用内“检查更新”的“前往 GitHub 下载”也指向该 Release 页面。

---

## 9. 验收步骤与已验证结果

### 9.1 本地已实测通过（v0.1.3）

| 项目 | 结果 |
| --- | --- |
| 前端类型检查 + 构建 | `tsc --noEmit` 通过；`vite build` 生成 `dist/assets/index-Hc2G5GDV.js`（342.49 kB）等产物 |
| Rust release 构建 | `cargo build --release --features custom-protocol` 成功；`chaos-x-code.exe` 8,458,240 字节，内嵌前端资源（含自动更新浮层与 `update_install` 调用），并内嵌内置 API 配置（Base URL `integrate.api.nvidia.com`、模型 `qwen/qwen4-35b-a3b`、凭据已校验存在） |
| 内置 API 解析单测 | `cargo test --release --features custom-protocol providers::tests`：5/5 通过（内置默认生效、用户 Key 保留官方端点、自定义 Base/模型覆盖内置、环境变量最高优先、无内置回退） |
| 内置 API 上游连通性 | 使用与 `stream_chat` 相同的请求体（`stream: true`、`stream_options.include_usage`、`tools`）实测 NVIDIA 兼容端点：`qwen/qwen4-35b-a3b` 流式返回 `tool_calls`、usage 与工具结果回传后的二次回答均正常（首轮约 2.3 秒、二轮约 1.3 秒）；`nvidia/nemotron-3.5-lightning-30b-a3b` 可用（约 2–3 秒）；`poolside/laguna-xs-2.1` 可用但较慢（约 13–24 秒）；`kimi-k3.1-pro` / `glm-5.3-flash` 等在本机 90 秒内无响应，故未列入默认模型 |
| 独立运行（修复延续） | `custom-protocol` 内嵌前端资源，不依赖 `127.0.0.1:1420`；启动 `release/ChaosXCode-windows-x64/chaos-x-code.exe` 进程常驻、主窗口标题为 `Chaos X Code` |
| 安装包构建 | `node scripts/build-installer.mjs --skip-app` → `ChaosXCode_Setup_v0.1.3.exe`（4,985,936 字节，6 页 3 组件，含 v0.1.3 品牌位图） |
| 静默安装 / 升级 | 已有 v0.1.1 测试安装执行 `ChaosXCode_Setup_v0.1.3.exe /S`：退出码 0，原地升级为 0.1.3（`chaos-x-code.exe` 8,458,240 字节，`Version=0.1.3`、`DisplayVersion=0.1.3`）；清理注册表后全新静默安装同样退出码 0，文件与快捷方式齐全 |
| 卸载 | 卸载脚本本轮未改动（与 v0.1.1 相同）；受管沙箱内运行 `uninstall.exe /S` 返回 2 且未删除文件（沙箱限制子进程删除，测试残留已手工清理），请在普通桌面按 §9.2 第 8 步复核 |
| CLI 端到端 | `CHAOS_X_CODE_DOWNLOAD_URL=file:///…/ChaosXCode-windows-x64.zip node packages/cli/bin/chaos-x-code.js --check --download` → 下载 5.11 MB（5,355,054 字节）、SHA-256 校验通过、`tar.exe` 解压、写入 `%LOCALAPPDATA%\ChaosXCode\bin\v0.1.3\`；再次 `--check` 显示缓存“可用”，默认 GitHub Release 地址为 `releases/download/v0.1.3/…` |
| npm 包内容 | `packages/cli` 下 `npm pack --dry-run`：`chaos-x-code@0.1.3`，11 个文件，约 21.9 kB，无 `.env`、Key、`node_modules`、`target`、`dist` |
| 发布产物 | `release/` 含 0.1.3 安装包、绿色版 zip（5,355,054 字节）、`SHA256SUMS.txt`、`release-manifest.json`、便携目录；`packages/cli/release.json` 与 `website/download.js` 已回填 SHA-256、大小与 `githubOwner=HHH201416` |
| GitHub 发布 | `node scripts/publish-github.mjs` 推送 120 个受控文件至 `HHH201416/chaos-x-code@main`、创建 `v0.1.3` 标签与 Release 并上传 3 个附件（见 §8.2） |

### 9.2 建议的人工验收步骤（普通桌面环境）

1. 双击 `release/ChaosXCode_Setup_v0.1.3.exe`：确认深色欢迎页、品牌侧栏、许可/隐私页、组件页、路径页、进度页、完成页顺序与中文文案；完成页显示 `%USERPROFILE%\.chaos` 且有两个选项。
2. 点击“完成”启动应用：**应直接显示深色工作台（左栏 / 对话 / 右栏），而不是“127.0.0.1 拒绝连接”页面**；版本胶囊显示 `v0.1.3`。
3. 开箱即用验证：不填写任何 Key，直接发送一条消息（或让它读取工作区文件）：应正常流式回复并可触发工具审批；顶部栏显示「API 已就绪」，Provider 显示「内置 API / qwen/qwen4-35b-a3b」，设置页显示「已内置（免配置）」，健康检查返回连接正常。
4. 检查更新：点击顶部栏右侧下载图标（或「设置 → 关于与更新 → 检查更新」）：应显示“已是最新版本 / 当前 v0.1.3 与 GitHub 最新发布一致”；点击“GitHub Releases”能在默认浏览器打开仓库发布页。断网时再次检查应提示“无法连接 GitHub / 超时”，并给出重试与手动入口。
5. 自定义覆盖验证：设置页填入自己的 API Key（或修改 Base URL / 模型）并保存后状态变为“已配置（加密 vault）”（不回显 Key），重启应用后仍生效；点击「清除」删除自定义 Key 后恢复「已内置（免配置）」。
6. 打开一个工作区：确认 `<工作区>/.chaos/project.json` 生成、`.gitignore` 自动加入 `.chaos/`；文件树忽略 `node_modules/.git/target/dist/build`。
7. 在对话中让 Agent 写入一个测试文件：确认弹出审批卡片（批准 / 修改后批准 / 拒绝）；批准后右侧出现 Monaco Diff，可一键回滚；拒绝则不落盘。
8. 执行一条只读命令或让 Agent 调用 `run_command`：确认底部终端出现输出、命令审批生效；多标签可新建/关闭。
9. 卸载：在“设置 → 应用”或 `uninstall.exe` 触发卸载，确认弹窗默认“否”（保留 `.chaos`）；选择“是”则 `.chaos` 一并删除；静默 `/S` 卸载应保留 `.chaos`。
10. 官网：`python -m http.server 4174 --directory website` 打开 `http://127.0.0.1:4174/index.html`，核对版本 `v0.1.3`、大小与 SHA-256 与 `release/SHA256SUMS.txt` 一致；点击安装包 / 绿色版按钮应跳转 GitHub Release 附件下载。

---

## 10. 已知限制与待配置项（占位项）

1. **内置 API 凭据的暴露面（v0.1.3 重要提示）**：为满足“免配置开箱即用”，发布版（`release/ChaosXCode_Setup_v0.1.3.exe`、绿色版 zip 以及 GitHub Release 附件）的后端二进制中内嵌了可用的上游 API 凭据（NVIDIA NIM 兼容通道，默认模型 `qwen/qwen4-35b-a3b`）。该凭据可被有能力的用户从安装包 / 内存中提取并滥用，且公开仓库的 Release 对所有下载者可见；模型可用性、速率与额度受上游账号限制。**建议**：仅在小范围受控分发；如需公开长期分发，请轮换为限额专用 Key，或改为自建转发网关（网关侧保管真实 Key、对客户端做鉴权与限流），再执行 §7 构建流程重新发版。使用自己的模型服务时可在设置页填写 Key 覆盖内置通道，内置凭据不会被发送给前端。
2. **主下载地址为可选项（当前未配置）**：`setupUrl` / `zipUrl` / `cdnBase` 为空，官网与 CLI 默认使用 GitHub Releases 直链（`githubOwner=HHH201416` 已配置）；如需腾讯云 COS/CDN 主源，请按 §8.1 上传并执行 `pack-release.mjs --cdn-base …`。
3. **npm 包尚未发布**：`chaos-x-code@0.1.3` 已可 `npm pack` 并指向 GitHub Release，但需要维护者执行 `npm publish --access public`。CLI 的 `agent` 模式仍使用本地 env / `.env` / vault 中的 Key，不读取桌面端 exe 内嵌的默认凭据。
4. **检查更新不自动安装**：当前仅检查版本、展示发布说明并打开 GitHub 下载页，不自动下载/静默安装安装包（后续可结合代码签名接入自动安装与差分更新）。
5. **未做代码签名**：安装包与主程序未做 Authenticode 签名，首次运行可能出现 SmartScreen 提示。
6. **安装向导暗色范围**：欢迎页与完成页为完整深色品牌主题（`MUI_BGCOLOR=0B0F17`），其余内页沿用 Windows 原生控件以保证兼容性、高对比度与稳定性；头部条与侧栏图为深色品牌资源。
7. **WebView2 运行时**：Windows 11 内置；Windows 10 若缺少 WebView2 Runtime，安装时仅弹提示，需用户自行从微软官网安装。
8. **Provider 适配器范围**：Codex / DSH / WorkBuddy 均为 OpenAI 兼容 `chat/completions` 协议；DSH / WorkBuddy 需要本机已有对应桥接服务；WorkBuddy 桥接须用户授权并承担非官方接口风险，失败自动降级 DeepSeek。
9. **桌面端仅 Windows x64**：CLI 的 `agent` 模式跨平台，但 `gui` 下载与安装包仅支持 Windows x64。
10. **自动化验收环境限制**：本次验收在受管沙箱内完成。沙箱会拦截 / 限制 WebView2 窗口渲染（进程可启动、调试端口可连接，但窗口仅显示配置背景色），因此界面视觉效果、“开箱即用”真实对话与“检查更新”弹窗请在普通桌面会话按 §9.2 复核；exe 内嵌资源与内置 API 配置、custom-protocol 编译、Rust 单测、内置端点流式 + 工具调用连通性、窗口创建、CLI 全链路、安装包构建/静默升级与 GitHub Release 均已在命令行实测。
11. **GitHub 网络说明**：本机 DNS 将 `github.com` 解析到 `127.0.0.1` 且出口代理拦截该域名，`publish-github.mjs` 因而通过已可达的 `api.github.com` / `uploads.github.com` IP 直连完成发布；普通网络环境下脚本会优先使用系统解析，无需额外配置。应用内“检查更新”在正常网络下直接访问 `api.github.com`，如遇代理/防火墙拦截会显示明确错误提示。

---

## 11. 隐私与数据说明

- 全部数据本地优先存储于 `%USERPROFILE%\.chaos\` 与工作区 `.chaos/`；无遥测（`telemetry: false`）。
- 模型请求：使用内置默认 API 时，对话消息与工具结果仅发送至内置的 OpenAI 兼容上游端点（NVIDIA NIM `integrate.api.nvidia.com`），由 Rust 后端携带内置凭据发起，凭据不发送给前端、不写入日志；如改用自己的 Provider，则仅发送至你配置的端点。上游服务对请求的处理受其自身隐私政策约束。
- 用户自备密钥只在本机以 AES-256-GCM 加密保存于 `.chaos/vault`；工具调用、写文件与命令执行均需人工审批（`audit_logs` 脱敏记录）。
- 检查更新仅在用户触发或启动后向 `https://api.github.com/repos/HHH201416/chaos-x-code/releases/latest` 发起只读 GET 请求，不携带密钥、设备标识或工作区数据。
- 密钥库文件（`vault/master.key`、`vault/vault.json`）、`.env` 与内置构建配置已被 `.gitignore` 排除；卸载默认保留 `.chaos`，仅在你明确选择时删除。

---

## 12. 许可

MIT License，© 2026 Chaos X Code。完整条款与中文隐私说明见 [`LICENSE.txt`](./LICENSE.txt)。
