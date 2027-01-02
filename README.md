# Chaos X Code

> 本地优先的 Windows 桌面 AI 编程工作台与编码 Agent —— 选择工作区 → 对话 → 工具调用 → 展示 Diff / 命令 → 人工审批（或完全权限直接执行）→ 应用修改 → 可回滚；内置一键应用内自动更新与可运行时自修改的 Mods 系统。

- **版本**：`0.1.13`
- **产品名 / 标识**：Chaos X Code / `com.chaosxcode.app`
- **GitHub 仓库**：<https://github.com/HHH201416/chaos-x-code>（Release：<https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.13>）
- **npm CLI 包名**：`chaos-x-code`（GitHub Release 就绪，本地已生成 `release/chaos-x-code-0.1.13.tgz`；npm registry 发布需维护者先 `npm login --registry=https://registry.npmjs.org`，再执行 `npm publish release/chaos-x-code-0.1.13.tgz --registry=https://registry.npmjs.org --access public`）
- **技术栈**：Tauri 2 + React 18 + TypeScript + Vite 6 + Tailwind CSS + Zustand + Monaco Editor + xterm.js + lucide-react；Rust 后端（文件系统 / PTY 与命令 / 审批 / Git / AES-256-GCM 密钥库 / Provider 代理 / `.chaos` 初始化 / SQLite / Mod 扫描与沙箱宿主 / Tauri Updater）
- **许可**：MIT（见 [`LICENSE.txt`](./LICENSE.txt)，内含中文隐私与数据说明）

> **v0.1.13 重点：WorkBuddy 风格全新界面 · 独立设置整页 · 全中文界面与强制中文输出**
>
> - **WorkBuddy 风格首页与侧栏**：无会话时主区域显示大字标题「Chaos X Code，我帮你」、8 大中文分类胶囊（创作文档 / 分析数据 / 代码开发 / 设计创意 / 生图生视频 / 金融服务 / 制作PPT / 深度研究）、圆角大输入卡（+ 上下文菜单、工作区选择、权限模式、模型选择、语音、蓝色发送圆钮、占位文案「今天帮你做点什么？@ 添加上下文，/ 调用技能与指令」）、当前分类推荐任务与页脚「内容由 AI 生成，请核实重要信息」；左侧栏重做为品牌 / 发现应用 / 新建任务 / 助理（Beta）/ 专家技能 · 连接器 / 定时任务 / 资料库 / 发现 / 置顶 / 项目 / 今天 / 用户与设置通知，并支持折叠为图标栏。
> - **设置改为独立整页**：移除右侧工作台中的设置页签，改为全屏独立页面（`settingsPageOpen`）：左侧分类导航「通用 / 外观 / 系统设置 / 模型 / 工作区 / 账号与云同步 / 数据与安全 / Mods / 关于与更新」，右侧内容区按分类展示；顶栏、状态栏、Provider 选择器、密钥弹窗的入口全部改为打开对应设置分区；按 Esc 或「完成 / 返回」关闭。
> - **界面偏好（本机）**：新增 `services/prefs.ts`（localStorage `chaos.ui.prefs.v1`），提供对话字号 7 档调节（实时写入 `--wb-chat-font` 并用于对话正文与设置页预览）、链接打开方式、锁屏行为、防止休眠、开机自启、代理模式、自动安装技能、自动滚动到最新消息、显示思考过程。
> - **全中文界面与强制中文输出**：对话模式名称改为「问答 / 构建 / 规划 / 目标」，顶栏下拉、设置页、对话占位文案、首页权限胶囊全部中文化；Rust 后端 `provider_chat_stream` 在请求头部注入简体中文系统约束（无 system 消息则插入，已有则追加，幂等），任意 Provider / 模型均以简体中文回答；`provider_chat_stream` 仍先执行内核级隐私脱敏。
> - **新增测试**：`commands::providers::tests::chinese_system_prompt_is_inserted_when_missing` 与 `chinese_system_prompt_is_appended_to_existing_system_message`；`cargo test --lib` 39 项全部通过，`verify-kernel-lock.mjs` 31 项通过（内核锁 14/14），前端 `tsc --noEmit` 与 `vite build` 通过。
>
> **v0.1.13 重点：云同步补全 · 知识库 / 待办 / 自动化任务完整同步**
>
> - **三类数据全量同步**：知识库（`knowledge_notes`）、待办（`todos`）、自动化任务（`automations`）纳入 12 类云同步集合；新增、编辑、完成状态、启用状态、删除均由 SQLite 触发器进入离线队列，登录 / 删除 `.chaos` / 换设备后自动恢复并刷新界面。
> - **修复升级前历史数据不自动上传**：`db::open_db` 在初始化后调用 `db::backfill_sync_outbox`，对所有用户内容集合（projects / threads / messages / tool_calls / todos / plans / tasks / knowledge_notes / automations / checkpoints）做幂等回填：仅当本地行既不在 `sync_outbox` 也不在 `sync_revisions` 时才写入待同步队列，不会重复推送或覆盖云端已有修订；`settings` / `providers` 默认种子不参与回填。
> - **修复知识库标签编辑不同步**：`knowledge_save` 更新已有条目时持久化标签（去空白、去重、最多 20 个、单个最长 32 字符）；`knowledge_list` 展示上限由 500 条提升到 5000 条；`upsert_local_object` 兼容云端标签数组 / 字符串格式。
> - **界面文案**：账号与云同步面板、设置页、资源中心的同步范围与集合标签统一为中文「知识库 / 待办 / 自动化任务」，并列出全部 12 类集合。
> - **新增测试**：`legacy_local_rows_are_backfilled_into_outbox`（回填 payload、幂等、已有云端修订不覆盖）与 `knowledge_tags_are_trimmed_and_deduped`；`cargo test --lib` 37 项全部通过。
> - **发布配置**：`latest.json`（version 0.1.13）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.13；服务端升级至 0.1.13 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.13` 已打包待发布。
>
> **v0.1.13 重点：完全权限（Full Access）解除工作区沙箱**

>
> - **完全权限 = 免审批 + 解除工作区路径沙箱**：设置 → 模式与安全开启「完全权限（Full Access）」（Build / Goal）后，全部文件工具可读写工作区之外的任意绝对路径与 `../` 越界相对路径，`run_command` 的 `cwd` 可指向任意已存在绝对目录；`workspaceRestriction` 动态派生为 `false` 并持久化。
> - **工作区外写入可回滚**：完全权限下在工作区外写入 / 修改 / 删除文件同样写入 `checkpoints`，`rollback` 按绝对路径恢复；系统提示词（`services/tools.ts`）动态告知模型沙箱已解除及可用路径规则。
> - **仍不可关闭的边界**：任意路径段中的 `.chaos`（含 `%USERPROFILE%\.chaos`）、`kernel.lock.json` 与不可变内核文件的相对 / 绝对路径写入仍被 `protected_write_reason` 拒绝；`command_touches_protected` 继续拦截涉及 `.chaos` 或内核目录的命令；Mod iframe 沙箱、内核级隐私保护、内核防篡改保护与内核强制保护模式全部保留。Ask / Plan 始终只读并强制沙箱；关闭完全权限或切换 Ask / Plan 立即恢复沙箱。
> - **持久化与全局同步**：Rust `security/paths.rs` 新增 `UNRESTRICTED` 原子开关与 `set_unrestricted` / `unrestricted`，`security::paths::to_workspace_rel` / `resolve_in_workspace` / `util::resolve_cwd` 据此放行工作区外路径；`settings_get` / `settings_set` / 启动初始化 / 每 3 秒看门狗 / 云同步后 `settingsGet` 均会校准；`workspaceRestriction` 由 `fullAccess && build/goal` 推导，数据库不再能单方面关闭沙箱。
> - **界面**：顶栏模式徽标显示「完全权限 · 无沙箱」，设置页「工作区沙箱限制」显示红色「已解除（完全权限）」并说明可访问范围与仍生效的保护。
> - **新增测试**：`apps/desktop/src-tauri/tests/full_access.rs`（4 项：默认沙箱拒绝越界、完全权限解析并写入工作区外路径 / cwd、`.chaos` 与内核写保护仍生效、设置动态派生与持久化）。
> - **发布配置**：`latest.json`（version 0.1.13）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.13；服务端升级至 0.1.13 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.13` 已打包待发布。
>
> **v0.1.13 重点：内核强制保护模式 · 安装目录 / 数据目录被删除或编辑即全局锁定**
>
> - **持续监控安装目录与数据目录（始终开启，不依赖任何开关）**：启动时记录基线 —— 安装目录（`chaos-x-code.exe`、`WebView2Loader.dll`、`LICENSE.txt`、`icon.ico`、`uninstall.exe`，存在才纳入）的 SHA-256；数据目录 `%USERPROFILE%\.chaos` 下的 `config.json` / `providers.json` / `projects.json` / `account.json` / `sync_state.json`、vault 文件与 `vault / logs / cache / themes / sessions / outbox / sync / cloud` 子目录；`chaos.db` 单独做 SQLite 文件头、12 张核心表结构与 `PRAGMA quick_check` 完整性校验。应用自身写入 vault 后会自动刷新数据基线，不会误报。
> - **检测到删除 / 编辑立刻进入全局锁定页面**：后台看门狗每秒巡检（数据库深度校验每 10 秒），发现安装目录 / 数据目录中的文件或目录被删除、编辑、替换，立即锁存「内核强制保护模式」状态：取消所有在途模型请求与 shell 命令、停止云同步与自动化任务，前端收到 `kernel://force-lock` 事件后立即把整个界面替换为与「内核完整性校验失败」同款的红色全屏锁定页，标题为 **「检测到内核被篡改，已进入内核强制保护模式」**，列出每个被篡改 / 删除的路径、原因与 expected / actual 摘要，所有界面操作被冻结。
> - **恢复方式**：恢复被修改 / 删除的文件（或重新安装官方版本）后点击「重新校验」——按启动基线复查全部通过才解除锁定，否则继续保持冻结；点击「退出应用」关闭程序，重启且目录完整即可正常进入。锁定期间 `provider_chat_stream` / `run_command` / `tool_execute` 等入口直接拒绝执行。
> - **新增接口**：Rust `security/guard.rs`（`init` / `inspect` / `engage` / `recheck` / `refresh_data_baseline` / `active`），Tauri 命令 `kernel_force_status`、`kernel_force_recheck`，事件 `kernel://force-lock`；前端 `ForceLockStatus`、`kernelForceStatus` / `kernelForceRecheck` / `onKernelForceLock`、`useMods.forceLock` 与共享锁定页组件 `TamperLockScreen` / `ForceLockedScreen`。
> - **发布配置**：`latest.json`（version 0.1.13）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.13；服务端升级至 0.1.13 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.13` 已打包待发布。
>
> **v0.1.13 重点：设置页新增「内核级隐私保护」与「内核防篡改保护」（锁定 .chaos 根目录）**
>
> - **内核级隐私保护**：设置 → 模式与安全新增开关，默认关闭。开启后内核在出口统一强化脱敏：发往模型服务商的对话 / 工具调用参数 / 工具返回内容（`provider_chat_stream` 在进入网络前递归脱敏），以及日志、审计与错误信息（`audit::redact`）中的 PEM 私钥块、`sk-` / `ghp_` / `github_pat_` / `AKIA` / `AIza` / `xoxb-` 令牌、Bearer 令牌、password / secret / token / api_key 键值对、邮箱、手机号、身份证号、银行卡号与本地用户名路径（`C:\Users\<name>`、`/home/<name>`、`/Users/<name>`）全部替换为掩码；本地数据库原文、vault 与云端同步数据不经过该出口，保持原样。
> - **内核防篡改保护（锁定 .chaos 根目录）**：设置 → 模式与安全新增开关，默认关闭。开启后立即锁定 `%USERPROFILE%\.chaos`：`icacls /inheritance:r` 断开权限继承，仅保留当前用户 / SYSTEM / Administrators 完全控制，移除 Everyone / Users / Authenticated Users 的权限；根目录设为只读；写入受保护锁定标记 `.kernel-locked.json`（Hidden + ReadOnly，绑定 `kernel.lock.json` 的 SHA-256 与当前用户 SID）。关闭开关时自动恢复权限继承与可写状态并删除标记。
> - **启动与运行时持续校验**：应用启动时加载保护设置并上锁；后台看门狗每 3 秒检查锁定标记、只读属性、权限继承与内核锁摘要，失效时自动重新上锁并发出 `kernel://protection` 事件让前端重新校验；`kernel_verify` 在防篡改开启时校验目录锁定，锁定被解除 / 标记被改 / 权限继承被恢复会让应用进入「内核完整性校验失败，已拒绝启动」拦截页。锁定失败时设置保存自动回滚并提示原因。
> - **设置页可见状态**：模式与安全区域显示两个开关、状态徽标（已开启 / 已锁定 .chaos）、锁定根目录路径与详细校验结果；设置项 `kernelPrivacy` / `kernelAntiTamper` 持久化在 SQLite `settings` 并随云同步一并同步（新设备登录或重启后自动生效）。
> - **发布配置**：`latest.json`（version 0.1.13）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.13；服务端升级至 0.1.13 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.13` 已打包待发布。
>
> **v0.1.9 重点：登录即自动全量恢复 · 12 类应用数据云同步 · 账号与数据云端持久保存 · 后台定时自动拉取**
>
> - **修复“删掉 `.chaos` 后登录无法恢复全部数据”**：此前只同步 7 类集合（缺少工具调用 / 计划 / 任务 / 知识笔记 / 自动化）、`settings` 仅同步 5 个偏好键且排除 `lastWorkspaceId`，且登录后前端不重新加载界面。v0.1.9 将同步集合扩展为 12 类（`projects / threads / messages / tool_calls / todos / plans / tasks / knowledge_notes / automations / settings（全部键）/ provider_metadata / checkpoints`），客户端触发器、拉取回放、服务端白名单三处保持一致。
> - **登录即自动全量恢复（像 WPS / 钉钉）**：`loginAccount` / `registerAccount` 成功后立即 `sync_now` 推送本地并拉取云端，随后 `syncHydrate()` 并行重载全部数据（设置 / 服务商 / 密钥状态 / 工作区 / 会话 / 任务 / 检查点 / 审批 / 待办 / 知识笔记 / 自动化），按 `lastWorkspaceId` → 当前 → 首个可用工作区自动打开，并自动选中或刷新会话；删除 `%USERPROFILE%\.chaos`、卸载重装或换新电脑后登录同一账号即可完整恢复，无需手动点击同步。
> - **账号与数据云端持久保存**：账号、会话、消息与全部应用数据保存在云端 SQLite；`POST /api/auth/logout` 仅吊销 refresh token，不删除账号与同步数据，重新登录即可取回；只有 `DELETE /api/account`（账号面板「删除云端账号」）才会清除。退出登录、卸载重装、删除 `.chaos` 均不会丢失云端账号与数据。
> - **已登录后台自动拉取**：客户端 `auto_sync_tick` 在已登录且无待推送变更时，每 10 秒静默执行一次增量拉取（不闪烁“同步中”）；拉取到新数据后发出 `cloud://data-changed` 事件，前端 `syncHydrate()` 自动刷新界面；多设备同时编辑仍走冲突检测与保留本地 / 保留云端 / 合并。
> - **隐私边界不变**：API Key、vault、`.env`、签名私钥、代码工作区文件永不上云；服务端递归拒绝敏感字段、日志脱敏。
> - **发布配置**：`latest.json`（version 0.1.9）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.9；服务端升级至 0.1.9 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.9` 已打包待发布。
>
> **v0.1.8 重点：例行维护更新 · 修复已知问题 · 优化使用体验（同时用于验证应用内自动更新）**
>
> - **修复已知问题**：修复若干已知问题，优化使用体验与运行稳定性；无破坏性变更，升级后原有数据、登录状态与同步配置保持不变。
> - **应用内升级验证**：本版本用于验证 `v0.1.7 → v0.1.8` 的应用内自动更新链路（检查更新 → 华为云镜像优先下载 → minisign 官方签名与版本绑定校验 → 静默安装 → 自动重启）。
> - **发布配置**：`latest.json`（version 0.1.8）、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.8；服务端 `/releases` 镜像同步上传 v0.1.8 安装包。
>
> **v0.1.7 重点：修复应用内更新卡在 0% + 超时保护 + 华为云镜像优先 / GitHub 兜底多线路 + 官方签名校验后自动换线**
>
> - **根因**：v0.1.5 / v0.1.6 使用 `tauri-plugin-updater` 默认下载实现，未配置任何连接 / 读取超时；GitHub 资产域名 `release-assets.githubusercontent.com` 在当前网络被拦截或丢包时连接 / 读取无限挂起，表现为“正在后台下载安装包 0%”永远不动。
> - **修复**：`commands/update.rs` 改为自研流式下载器（8 秒连接超时、20 秒读取空闲超时、240 秒总时长、128 MB 上限），超时 / HTTP 错误 / 空响应立即判定失败并切换下一条线路；下载字节必须通过内置 minisign 公钥签名与版本绑定校验后才会进入静默安装。
>
> **v0.1.6 重点：真实云同步服务器 + 多设备数据一致 + 冲突解决 + 离线补同步 + 全中文回答 + Mods / 工具修复**
>
> - **真实云同步（取代本地文件夹镜像）**：后端新增独立 `server/`（Node.js 18 + Express 4 + SQLite better-sqlite3 + bcryptjs + jsonwebtoken），已部署在华为云 `http://113.44.38.81:3100`（PM2 进程 `chaos-x-server`，目录 `/root/chaos-x-server`）。接口：`POST /api/auth/register|login|refresh|logout`、`GET /api/auth/me`、`GET /api/health`、`POST /api/devices/register`、`GET /api/devices`、`DELETE /api/devices/:id`、`POST /api/sync/push`、`GET /api/sync/pull?sinceRevision=…`、`POST /api/sync/resolve`、`DELETE /api/account`、`GET /api/account/export`。
> - **客户端 Rust 云同步引擎（`commands/cloud.rs`）**：Access / Refresh Token 使用 AES-256-GCM 加密保存在 `%USERPROFILE%\.chaos\cloud\`（`session.json` + `session.key`），设备标识与同步状态分开存放；数据变更后 5 秒防抖自动推送，启动自动 `GET /api/auth/me` 校验会话并拉取；Access Token 过期自动 refresh 重试一次；断网进入离线队列并指数退避（5s → 60s），恢复联网自动补同步。
> - **冲突解决**：基于 `baseRevision` 的乐观并发控制；同一对象在多设备被修改时服务端返回 `conflicts`，客户端记录本地 / 云端两侧快照，在账号面板中可选「保留本地 / 保留云端 / 合并」（合并策略逐字段合并非空值）。
> - **同步范围与隐私边界**：同步 12 类全量应用数据 `projects / threads / messages / tool_calls / todos / plans / tasks / knowledge_notes / automations / settings（全部设置）/ provider_metadata（仅元数据）/ checkpoints（仅元数据）`；API Key、vault、`.env`、签名私钥、代码工作区文件永不上云；服务端递归拒绝敏感字段、日志脱敏。
> - **同步状态五态可视化**：顶部栏、状态栏、设置页与账号面板统一展示「未登录 / 同步中 / 已同步 / 离线 / 冲突」，并显示云端修订号、待同步数量、冲突数量、上次同步时间 / 结果、设备列表；设置页「立即同步」真实执行 push + pull。
> - **全中文回答**：在系统提示词最顶部加入最高优先级简体中文约束（含思考内容），覆盖所有 Provider 与模式。
> - **修复 Mods 自修改与工具调用**：Mods 统一为用户级 `%USERPROFILE%\.chaos\mods`；新增内部工具 `create_mod_dir` / `write_mod`，不再被受保护目录与普通文件审批阻塞；`update_plan` 兼容字符串化 / 乱序参数，修复工具调用全部失败；并重新生成 `kernel.lock.json`。
>
> **v0.1.5 重点：应用内一键更新 + Mods 运行时自修改系统 + Codex 风格完整工具集 + 完全权限 + 自动滚动到底部**
>
> - **应用内一键更新（与 AXIS 一致）**：基于 Tauri 2 官方 `tauri-plugin-updater`，endpoint 为 `https://github.com/HHH201416/chaos-x-code/releases/latest/download/latest.json`。点击「检查更新」后显示当前版本 / 最新版本 / 更新日志（无更新提示“当前已是最新版本”）；发现新版本点击「安装更新」→ 应用内后台下载（百分比 / 已下载 / 总大小 / 阶段，不跳转 GitHub、不手动下载）→ 自动校验 minisign 更新签名与 SHA-256（失败即停止并中文提示）→ 静默安装（自定义 NSIS `/S /UPDATE /R`，不弹向导、不弹黑框）→ 安装完成自动 relaunch 重启进入新版本。状态（检查中 / 发现新版本 / 下载中 / 校验中 / 安装中 / 待重启 / 已是最新 / 失败）在顶部栏、设置页「关于与更新」、底部状态栏与全屏浮层同步展示；发布脚本自动签名并生成 `latest.json`。
> - **Mods 运行时自修改系统（类 Claude Code，带强制安全边界）**：5 个运行时事件 `prompt.before / tool.before / tool.after / permission.request / ui.render`，hook 签名 `($, e, next) => result`（observe / rewrite / answer / wrap）；Mod 代码运行在隐藏 `sandbox="allow-scripts"` iframe 中，通过 `postMessage`（随机 token）与宿主通信并支持热重载。强制安全边界：**不可变内核**（主进程入口、`lib.rs`、`commands/agent.rs`、`commands/mods.rs`、`security/*`、`src/kernel/*`，共 14 个文件）只读 + SHA-256 锁定（`kernel.lock.json`，启动校验，篡改即拒绝启动并告警）；**AST 静态扫描**（oxc，拦截 eval / new Function / 动态 import / require / process / worker / 网络 / DOM 访问 / 宿主 invoke / 受保护或系统路径 / 绕过审批 / 未知事件等）；**沙箱试运行**（保存前干跑 5 个示例事件）；**`.chaos/mods` 独立 Git 仓库快照 + `/mod undo` 回滚**；**连续 3 次自修改失败自动熔断**（需手动重置）；**自修改默认需确认**（设置可切自动应用，内核保护不可关闭）。对话中可让 Agent 直接写 Mod（`write_mod`），也支持 `/mod list | enable <id> | disable <id> | reload | undo` 命令与设置页 Mods 面板（已安装 / 新建导入 / 日志 / 快照与回滚 / 导入文件）。
> - **Codex 风格完整工具集与路径修复**：只读 `read_file / list_files / search_code / grep / glob / view_image / fetch_url / git_status / git_diff / git_log / git_show / update_plan / plan_get`；变更 `write_file / apply_patch / edit_file / multi_edit / delete_file / run_command / rollback / write_mod`（`shell / list_dir / web_fetch / todo_write` 等别名自动归一）。工作区路径沙箱升级：接受工作区内绝对路径（如 `D:\AXI\src\main.ts`、`\\?\`、正斜杠），越界仍拒绝并给出中文原因，修复了大量工具卡“路径越界：禁止使用盘符绝对路径”的失败。
> - **完全权限（Full Access）**：设置页开启后，在 Build / Goal 模式下写入文件与执行命令不再弹出审批卡，直接执行；顶部栏显示红色“完全权限”徽标，Ask / Plan 仍保持只读。内核保护、路径沙箱与命令拦截在任何模式下都不可关闭。
> - **会话自动滚动到底部**：流式正文、新消息、工具卡、审批卡出现时自动跟随到会话最底部；用户上滚查看历史后暂停跟随并在底部中央显示「回到底部」按钮，点击或重新发送后恢复跟随。
> - **修复**：`UpdateOverlay` 条件调用 Hook 导致点击「安装更新」后白屏的问题；`ModSandbox` 初始化消息 `id` 被覆盖导致“沙箱响应超时”的问题；`ApprovalCard` / `ToolCallCard` 补齐 `multi_edit / delete_file / write_mod` 图标与摘要；Rust 测试目标移除 `cdylib` 修复 GNU 工具链导出符号超限。
>
> **v0.1.4 历史重点：DSH 形态工作台 + Codex 风格阅读层级 + 四种协作模式**
>
> - **DSH 形态布局**：顶部栏（Logo / 工作区切换 / 会话标题 / 模式 / Provider 与模型 / 运行与停止 / 检查更新 / 工作台开关 / 设置 / 同步 / 账号）、可折叠左侧栏、中间会话区与输入框、可折叠右侧工作台（文件树 + Monaco 只读预览 / Diff 审查 / 终端 / 待办 / 设置）、底部状态栏。
> - **Codex 风格阅读层级**：正文 `#F8FAFC` 15.5px / 1.75；用户气泡蓝色半透明；思考折叠为一行 `> 思考中…` / `> 已思考 3.2s`；工具卡默认折叠、点击展开参数与结果；审批卡琥珀色边框内联 Diff 或命令全文；同一轮次中间步骤合并为连续过程轨。
> - **四种协作模式**：Ask（只读）/ Build（工具 + 审批）/ Plan（先计划不改文件）/ Goal（自主多步，关键操作仍审批）；**无工具调用次数上限**。
> - **资源中心与本地账号**：任务看板、知识库、插件·技能清单、自动化任务；本地账号注册 / 登录（`.chaos/account.json` 加盐哈希）与本地镜像云同步（不包含 API Key / vault / `.env` / 代码工作区）。
> - **延续 v0.1.2 / v0.1.3**：发布版编译期内嵌默认 OpenAI 兼容通道（`https://integrate.api.nvidia.com/v1`，默认模型 `qwen/qwen4-35b-a3b`）开箱即用；设置页可填写自己的 Key / Base URL / 模型覆盖，AES-256-GCM 加密存入 `.chaos/vault`；`custom-protocol` 内嵌前端；参数传递单层 `{ args }` 修复。

---

> **下载源**：官网与 CLI 引导包默认优先使用华为云镜像 `http://113.44.38.81:3100/releases/`（安装包 / 绿色版 zip），GitHub Releases 保留为备用；应用内更新清单 `latest.json` 通过 `mirrors` 字段声明同一镜像。

## 1. 快速开始

### 1.1 直接运行（使用已构建产物）

| 产物 | 路径 | 说明 |
| --- | --- | --- |
| 安装包（推荐） | `release/ChaosXCode_Setup_v0.1.13.exe` | 6.57 MB（6,887,814 字节），中文深色玻璃风向导，按当前用户安装，无需管理员权限；支持 `/S /UPDATE /R` 静默更新 |
| 绿色版压缩包 | `release/ChaosXCode-windows-x64.zip` | 7.19 MB（7,538,728 字节），解压后双击 `ChaosXCode-windows-x64\chaos-x-code.exe` 即可（前端与内置 API 配置已内嵌，离线可启动） |
| 更新签名与清单 | `release/ChaosXCode_Setup_v0.1.13.exe.sig`、`release/latest.json` | minisign 签名（含 `version:0.1.13` 绑定）与 Tauri updater 清单 |
| 校验文件 | `release/SHA256SUMS.txt`、`release/release-manifest.json` | 安装包与绿色版的 SHA-256 |

GitHub Release（v0.1.13）同步提供以上文件：

- 发布页：`https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.13`
- 更新清单：`https://github.com/HHH201416/chaos-x-code/releases/latest/download/latest.json`
- 安装包直链：`https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.13/ChaosXCode_Setup_v0.1.13.exe`
- 签名直链：`https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.13/ChaosXCode_Setup_v0.1.13.exe.sig`
- 绿色版直链：`https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.13/ChaosXCode-windows-x64.zip`

华为云镜像（国内推荐，与应用内更新优先线路一致）：

- 安装包镜像：`http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.13.exe`
- 备用版本：`http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.6.exe`（v0.1.5 / v0.1.6 客户端若更新已卡在 0%，请先手动安装 v0.1.13）

静默安装 / 静默更新 / 卸载（`/D=` 必须是最后一个参数且不能加引号）：

```powershell
# 默认安装到 %LOCALAPPDATA%\Programs\ChaosXCode
.\release\ChaosXCode_Setup_v0.1.13.exe /S

# 指定目录静默安装
.\release\ChaosXCode_Setup_v0.1.13.exe /S /D=D:\Apps\ChaosXCode

# 静默更新（应用内更新使用的参数组合：先结束旧进程再覆盖安装，完成后自动重启）
.\release\ChaosXCode_Setup_v0.1.13.exe /S /UPDATE /R

# 静默卸载（默认保留 %USERPROFILE%\.chaos）
& "$env:LOCALAPPDATA\Programs\ChaosXCode\uninstall.exe" /S
```

当前构建校验和（与 `release/SHA256SUMS.txt` 一致）：

```text
ChaosXCode_Setup_v0.1.13.exe    5fca160366399cf02f820c6715253385024b292cc369420e9b894695f47caff0   6,887,814 bytes
ChaosXCode-windows-x64.zip     99c87649afe021f0409ebb9b7480feb6218f6c33a7350c99257505e686d9bdeb   7,538,728 bytes
```

内嵌主程序 `chaos-x-code.exe`：11,870,720 字节（11.32 MB），SHA-256 `0655c05a8f2d787b…`。

### 1.2 检查更新与应用内自动更新（Tauri Updater + NSIS 静默更新）

- **入口**：顶部栏右侧下载图标（发现新版本时显示绿点；检查/更新中旋转）、底部状态栏版本按钮（显示 `v0.1.13 已是最新` / `发现新版本 vX` / `下载中 N%` 等）、「设置 → 关于与更新 → 检查更新 / 安装更新」；启动后约 1.6 秒自动静默检查一次。
- **配置**（`apps/desktop/src-tauri/tauri.conf.json` → `plugins.updater`）：
  - `endpoints`: `["https://github.com/HHH201416/chaos-x-code/releases/latest/download/latest.json"]`
  - `pubkey`: minisign 公钥（仅公钥入库；私钥只保存在本机 `%USERPROFILE%\.chaos-updater\chaos-x-code.key` 或 CI Secrets，绝不提交 Git）
  - `windows.installMode`: `"quiet"`
- **`latest.json` 格式**（由 `scripts/pack-release.mjs` 生成并随 Release 上传）：

```json
{
  "version": "0.1.13",
  "notes": "Chaos X Code v0.1.13 …",
  "pub_date": "2026-12-25T10:46:36Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<ChaosXCode_Setup_v0.1.13.exe.sig 全文，minisign 签名>",
      "url": "https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.13/ChaosXCode_Setup_v0.1.13.exe"
    }
  }
}
```

- **流程**（Rust 命令位于 `apps/desktop/src-tauri/src/commands/update.rs`）：
  1. **检查更新**（`update_check` → `fetch_update`）：通过 `app.updater_builder().configure_client(...)` 设置 8s 连接 / 20s 读取 / 20s 总超时后拉取 `latest.json`，返回 `UpdateInfo { currentVersion, latestVersion, hasUpdate, releaseName, releaseTag, releaseNotes, releaseUrl, publishedAt, assets, checkedAt, repoUrl }`；无新版本时提示“当前已是最新版本”。
  2. **下载更新**（`update_download`）：`download_sources` 生成候选线路——先读取清单 `mirrors`（为空时用环境变量 `CHAOS_UPDATE_MIRROR_BASE`，再回落内置华为云镜像），最后追加 GitHub 原始资产 URL；通过自研 `download_stream` 逐线路流式下载并约每 90ms / 百分比变化推送 `update://progress`（`{ stage, version, downloaded, total, percent, message }`），message 标明当前线路与切换提示。连接超时 8s、读取空闲超时 20s、总超时 240s、体积上限 128 MB。每条线路下载完成后立即调用 `update.verify(&bytes)` 校验 minisign 签名与 `version` 绑定；校验失败或下载失败自动切换到下一条线路，全部失败时返回中文错误（列出每条线路失败原因）并推送 `error` 事件。
  3. **静默安装**（`update_install`）：安装前再次 `update.verify(&bytes)` 防御性复核，推送 `installing`，随后调用插件的 `install(&bytes)`：在 Windows 上静默启动 NSIS 安装包（`/S /UPDATE /R`），旧进程退出。自定义安装脚本在 `$IsUpdate == "1"` 时先结束旧进程再覆盖文件，静默更新完成后自动重启进入新版本。
  4. **回退重启**（`update_relaunch`）：非 Windows 或安装调用返回后兜底执行 `app.restart()`。
- **状态展示**：阶段 `checking / downloading / verifying / downloaded / installing / relaunching / error` 与 `updateMessage`（当前线路 / 切换提示）在顶部栏、设置页、底部状态栏、`UpdateModal` 与 `UpdateOverlay` 同步展示。
- **失败处理**：`friendly_updater_error` 将插件错误映射为中文；`describe_download_error` 将超时 / 无法连接 / 下载中断映射为中文。`startUpdateInstall` 捕获错误后恢复 `updateInstalling=false`、重新打开 `UpdateModal` 显示原因并允许重试；若安装器已接管进程导致 IPC 关闭，则提示“安装程序已接管更新，应用正在重启…”。
- **签名与发布**：`scripts/pack-release.mjs` 调用 `tauri signer sign --app-version 0.1.13` 生成 `release/ChaosXCode_Setup_v0.1.13.exe.sig` 并写出 `release/latest.json`（含 `mirrors` 镜像列表）；`scripts/publish-github.mjs` 上传 `ChaosXCode_Setup_v0.1.13.exe`、`.sig`、`latest.json`、`ChaosXCode-windows-x64.zip`、`SHA256SUMS.txt`。发布后需将安装包上传至服务器 `/root/chaos-x-server/releases/` 作为镜像。
- **说明**：从 v0.1.5 起支持应用内一键更新；v0.1.5 / v0.1.6 因无超时限制在 GitHub 资产域名不可达时会卡在 0%，需手动安装一次 v0.1.13；从 v0.1.8 起后续版本均由带超时与镜像回退的流程完成（`version:0.1.13`）。

> 当前版本 `0.1.13` 已是最新 Release；后续发布 `v0.1.13+` 后，旧版本客户端即会提示“发现新版本”。

### 1.3 从源码启动（开发模式）

环境要求：Node.js 18+（本机为 22.23.4）、Rust stable（`x86_64-pc-windows-gnu`，见 §7 构建环境说明）、Windows 10 1809+ x64、Microsoft Edge WebView2 Runtime（Windows 11 已内置）。

```bash
# 仓库根目录
npm --prefix apps/desktop install      # 首次需要（依赖已锁定在 package.json）

npm run dev              # 仅启动前端 Vite（http://127.0.0.1:1420，浏览器预览走 mock 数据）
npm run tauri:dev        # 启动 Tauri 开发模式（桌面窗口 + Rust 后端）
npm run app:build        # 生产构建：清理 dist → tsc → vite build → cargo build --release --features custom-protocol
npm run build            # 仅构建前端到 apps/desktop/dist
npm run kernel:lock      # 重新生成 kernel.lock.json（修改不可变内核文件后必须执行）
npm run installer:build  # 构建应用（可用 --skip-app 跳过）并编译自定义 NSIS 安装包
npm run release:pack     # 组装 release/ 绿色版、zip、SHA256、签名 .sig、latest.json，并回填 CLI 与官网配置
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

`gui` 流程：平台检查 → 缓存命中判断（`%LOCALAPPDATA%\ChaosXCode\bin\v0.1.5\`）→ 下载
`ChaosXCode-windows-x64.zip`（优先 `CHAOS_X_CODE_DOWNLOAD_URL` / `zipUrl` / `cdnBase`，否则 GitHub Releases）→ SHA-256 校验（缺失或不等即中止并删除临时文件）→ 解压（zip 内
`ChaosXCode-windows-x64/` 顶层目录会被自动剥离）→ 写 `install.json` → 分离进程启动 `chaos-x-code.exe`。

`agent` 模式（纯 Node 18+，跨平台）：内置 OpenAI 兼容 SSE 流式对话与工具调用循环，工具包括
`read_file` / `list_files` / `search_code` / `git_status` / `git_diff` / `write_file` /
`apply_patch` / `run_command`；写文件与命令前必须终端审批（`y` 批准 / `n` 拒绝 / `a` 全部批准），
`--yes` 自动批准（仅限受控环境），非交互且未带 `--yes` 时自动拒绝。密钥解析优先级：
环境变量 → 工作目录及上级 `.env` → `%USERPROFILE%\.chaos\.env` → 解密桌面端加密 vault。

发布 npm 包（由维护者执行）：

```bash
npm --prefix packages/cli pack --dry-run   # 核对仅 11 个文件
npm login --registry=https://registry.npmjs.org
npm publish release/chaos-x-code-0.1.13.tgz --registry=https://registry.npmjs.org --access public
```

---

## 2. 目录结构

```text
chaos-x-code/
├─ apps/desktop/                     # 桌面端（Tauri 2 + React + TS）
│  ├─ src/
│  │  ├─ components/                #   TopBar / LeftSidebar / ChatPanel / Workbench / StatusBar / SettingsPanel
│  │  │                             #   ModsPanel（Mods 设置面板）/ ModSlot（Mod 渲染槽位）
│  │  │                             #   UpdateModal / UpdateOverlay / ToolCallCard / ApprovalCard / …
│  │  ├─ kernel/                    #   ★ 不可变内核（SHA-256 锁定）：sandbox.ts / runtime.ts / approvalGate.ts
│  │  ├─ stores/                    #   useApp.ts（主状态）/ useMods.ts（Mods 状态、轮询热加载、熔断、内核校验）
│  │  └─ services/                  #   api / bridge / mock / tools / monaco / types / format
│  ├─ dist/                          # 前端构建产物（git 忽略；生产构建时内嵌进 exe）
│  └─ src-tauri/
│     ├─ src/
│     │  ├─ commands/               #   agent / providers / settings / tasks / terminal / threads / vcs / workspace / update / mods / features
│     │  ├─ providers/              #   Provider 注册表 / 流式代理 / 适配器
│     │  └─ security/               #   vault(AES-256-GCM) / audit(日志脱敏) / 工作区路径沙箱 mod.rs / paths.rs
│     ├─ nsis/installer.nsi         # 自定义中文深色玻璃风 NSIS 安装向导（支持 /S /UPDATE /R 静默更新）
│     ├─ build.rs                   # 复制系统 winsqlite3.dll 为 vendor/sqlite/libsqlite3.dll
│     ├─ Cargo.toml                 # [lib] crate-type = ["staticlib", "rlib"]；[features] custom-protocol
│     └─ tauri.conf.json            # 版本 0.1.5；plugins.updater.pubkey / endpoints / installMode
├─ kernel.lock.json                  # ★ 不可变内核 14 个文件的 SHA-256 锁定清单（入库，运行时校验）
├─ packages/cli/                     # npm 包 chaos-x-code（bin + lib + release.json）
├─ website/                          # 官方下载页（index.html / styles.css / download.js / assets / favicon.ico）
├─ branding/                         # 品牌资源：logo.svg、icon.ico、installer-header.bmp、installer-sidebar.bmp
├─ scripts/
│  ├─ generate-branding.py           # 由代码生成全部品牌位图
│  ├─ build-app.mjs                  # 生产构建：dist 清理 + tsc + vite build + cargo --features custom-protocol
│  ├─ build-installer.mjs            # 构建应用并调用 makensis 编译自定义安装向导
│  ├─ pack-release.mjs               # 整理 release/、zip、SHA256、签名 .sig、latest.json，回填 CLI 与官网配置
│  ├─ publish-github.mjs             # 通过 GitHub API 推送代码、标签与 Release 资产
│  ├─ gen-kernel-lock.mjs            # 生成 kernel.lock.json
│  └─ winres-shim/main.rs            # 无 gcc 环境的 windres 替代品
├─ release/                          # 发布产物（git 忽略，见 §1.1）
├─ .chaos-updater/                   # 本机更新签名私钥目录（位于用户目录，绝不入库）
├─ .cargo/config.toml                # rust-lld + self-contained 链接配置
├─ .env.example                      # 环境变量模板（.env 永不入库）
├─ LICENSE.txt
└─ README.md
```

---

## 3. 功能与架构

### 3.1 工作台布局与阅读层级（深色主题）

- **顶部栏**：Logo + 产品名 + 版本胶囊（`v0.1.5`）；工作区切换；当前会话标题；模式下拉（Ask / Build / Plan / Goal，Build / Goal 且开启完全权限时显示红色“完全权限”徽标）；Provider 与模型下拉；运行 / 停止；检查更新（发现新版本绿点、检查/更新中旋转、失败红点）；右侧工作台折叠；设置；云同步；账号 / 登录。
- **左侧栏（可折叠为 52px 图标轨）**：工作区切换、新建会话、会话列表（重命名 / 删除 / 全部与活跃筛选）、功能入口（文件树 / 我的待办 / 任务看板 / 知识库 / 插件·技能 / 自动化任务 / 设置）。
- **中间会话区**：会话标题 + 模式 chip + 模型 + 运行状态；消息流（自动跟随到底部，见 §3.4.3）；底部输入框（模式提示、Enter 发送、Shift+Enter 换行、运行中切换为停止；`/mod` 命令本地执行）。
- **右侧工作台（可折叠，Tab 持久化）**：文件树 + Monaco 只读预览；Diff 审查；终端（xterm.js 多标签）；待办；设置（Provider 与密钥 / 模式与安全 / 完全权限 / 自修改自动应用 / Mods 面板 / 账号与云同步 / 数据与维护 / 关于与更新）。
- **底部状态栏**：Git 分支与改动数、Provider / 模型、上下文占用进度条、Token 统计、轮次与状态、任务数、同步状态、**Mods 按钮**（`N 个 Mod 活跃` / `N 个 Mod 待加载` / 熔断时红字“自修改已熔断” / 无则 `Mods`，点击打开设置页 Mods 面板）、**Mod 渲染槽位**（`ui.render` 的 `statusbar` 槽，xl 宽度显示）、版本与更新状态（`v0.1.5 已是最新` / `发现新版本 vX` / `下载中 N%` / `校验中…` / `安装中…` / `待重启…` / `更新失败`，点击打开更新弹窗）。
- **阅读层级（Codex 风格）**：
  - 正文：`#F8FAFC`、15.5px、行高 1.75、字重 400/500；行内代码 `#CBD5E1` 12.5px、代码块背景 `#0F172A`；链接与强调 `#60A5FA`。
  - 用户气泡：背景 `rgba(59,130,246,0.18)`、边框 `rgba(59,130,246,0.35)`。
  - 思考：默认折叠为一行灰色 `> 思考中…` / `> 已思考 3.2s`，展开后 12.5px 灰色正文。
  - 工具卡：默认折叠，仅显示图标 + 工具名 + 等宽灰色摘要 + 状态；摘要依次取 `id`（`write_mod`：`id · description（N 字节）`）、`path / file_path`、`command`、`pattern / query`、`url`、`rev`、`checkpoint_id`、`edits.length`、`plan.length`；图标覆盖全部 Codex 风格工具（`grep`、`glob`、`view_image`、`fetch_url`、`edit_file`、`multi_edit`、`delete_file`、`shell`、`git_log`、`git_show`、`update_plan`、`write_mod` 等）；`write_file / apply_patch / edit_file / multi_edit / delete_file / write_mod` 提供「查看 Diff」入口。
  - 审批卡：琥珀色边框 `rgba(245,158,11,0.35)`，展示内联 Diff 或命令全文，按钮为「批准并应用 / 修改后批准 / 拒绝」；`KIND_META` 覆盖 `write_file / apply_patch / multi_edit / delete_file / write_mod / run_command / rollback` 等类型。
  - 同一轮次中间步骤合并为连续过程轨。
  - 浅色主题仅预留变量（`theme.css`），当前仅启用深色主题。
- 前端 IPC 统一走 `invoke(cmd, { args })`（`apps/desktop/src/services/api.ts`）；非 Tauri 运行时自动切换 `mock.ts`，便于浏览器预览与官网演示。

### 3.2 后端命令（`apps/desktop/src-tauri/src/lib.rs` 共注册 84 个）

- **工作区 / 文件**：`app_info`、`chaos_init`、`chaos_get_paths`、`chaos_open_dir`、`workspace_list`、`workspace_open`、`list_directory`、`read_file`、`search_code`
- **Provider / 密钥**：`provider_list`、`provider_models`、`provider_health`、`provider_update`、`provider_chat_stream`、`provider_cancel`、`vault_status`、`vault_set`、`vault_delete`
- **会话 / 消息**：`thread_list`、`thread_create`、`thread_update`、`thread_delete`、`message_list`、`message_append`、`message_update`、`message_delete_from`
- **Agent / 工具 / 审批 / 计划**：`tool_preview`、`tool_execute`、`approval_list`、`approval_decide`、`tool_call_list`、`checkpoint_list`、`rollback`、`plan_get`
- **终端 / VCS / 任务**：`run_command`、`command_cancel`、`git_status`、`git_diff`、`task_create`、`task_update`、`task_list`、`task_cancel`
- **设置 / 审计**：`settings_get`、`settings_set`、`audit_list`、`logs_export`、`cache_clear`
- **更新**：`update_check`、`update_download`、`update_install`、`update_relaunch`、`update_open`
- **Mods / 内核锁**：`mod_list`、`mod_read`、`mod_validate`、`mod_save`、`mod_delete`、`mod_set_enabled`、`mod_record_failure`、`mod_record_success`、`mod_reset_circuit`、`mod_log`、`mod_logs`、`mod_history`、`mod_rollback`、`kernel_verify`
- **资源中心 / 账号 / 同步**：`todo_list`、`todo_create`、`todo_update`、`todo_delete`、`knowledge_list`、`knowledge_save`、`knowledge_delete`、`automation_list`、`automation_save`、`automation_delete`、`automation_mark_run`、`account_get`、`account_register`、`account_login`、`account_logout`、`account_update_sync`、`sync_status`、`sync_now`

流式与进度事件通道：`provider://chunk`、`provider://done`、`provider://error`、`command://output`、`update://progress`。

> 参数约定：前端桥接 `bridge.ts` 的 `call(cmd, args)` 统一调用 `invoke(cmd, { args })`；Rust 侧所有带参数命令均接收单个名为 `args` 的结构体，字段使用 `camelCase`。

### 3.3 Provider 统一架构

所有模型请求均由 Rust 后端代理，前端不接触 API Key / Cookie / Token，日志写入前统一脱敏：

| Provider | 类型 | 说明 |
| --- | --- | --- |
| **内置 API**（默认，id `deepseek` 槽位） | HTTPS 直连（编译期内置） | 开箱即用：默认 `https://integrate.api.nvidia.com/v1` / `qwen/qwen4-35b-a3b`；用户未自定义时生效 |
| DeepSeek（用户自备） | HTTPS 直连 | 设置页填写自己的 Key 后覆盖内置通道，清除自定义 Key 后回到内置通道 |
| Codex Adapter | HTTPS | OpenAI 兼容 Base URL + Key（`CODEX_API_KEY` / `OPENAI_API_KEY`） |
| DSH Adapter | 本地桥接 | 本机 DSH 暴露的 OpenAI 兼容端点（`DSH_BRIDGE_URL` / `DSH_API_KEY`） |
| WorkBuddy Adapter | 本地桥接 | **非官方**：须勾选风险授权后启用，可一键禁用；桥接失败自动降级 DeepSeek |

#### 3.3.1 内置默认 API 与覆盖规则

- **凭据写入位置**：`scripts/build-app.mjs` 在编译前读取进程环境变量或仓库根目录 git 忽略的 `.env` 中的 `CHAOS_BUILTIN_API_KEY` / `CHAOS_BUILTIN_BASE_URL` / `CHAOS_BUILTIN_MODEL`，注入 cargo 构建环境；Rust 代码通过 `option_env!` 在编译期内嵌。真实 Key 不写入源码、git 仓库、`dist`、前端 bundle 或日志；发布脚本只收集受控文件。
- **密钥解析优先级**（`deepseek` 槽位）：用户 vault（AES-256-GCM）→ 进程环境变量 `DEEPSEEK_API_KEY` → 内置默认。状态字段 `keySource` 为 `vault / env / builtin / none`。
- **Base URL / 模型解析**：环境变量最高；其次用户保存的非默认值；再次内置默认；最后回退官方端点。
- **安全提示**：任何内置到客户端二进制的 Key 都可被逆向提取。公开分发时建议改用限额专用 Key 或自建转发网关。

### 3.4 Agent 工具、权限与协作

#### 3.4.1 工具集（与 Codex 对齐）

| 类别 | 工具 | 说明 |
| --- | --- | --- |
| 只读 | `read_file` | 读取文件（支持工作区内绝对路径或相对路径，大文件/二进制给出提示） |
| 只读 | `list_files`（别名 `list_dir`） | 列出目录（忽略 `node_modules/.git/target/dist/build/.chaos`） |
| 只读 | `search_code`、`grep`、`glob` | 文本搜索 / 正则搜索（可按文件 glob 过滤）/ 文件名通配查找 |
| 只读 | `view_image` | 查看工作区内图片（返回图像内容给模型） |
| 只读 | `fetch_url`（别名 `web_fetch`） | 抓取网页/URL 文本（带大小与协议限制） |
| 只读 | `git_status`、`git_diff`、`git_log`、`git_show` | Git 状态 / 差异 / 日志 / 指定提交或文件内容 |
| 只读 | `update_plan`（别名 `todo_write`）、`plan_get` | 维护并读取当前会话的分步实施计划（`plan.json` / 计划事件） |
| 变更 | `write_file` | 写入 / 覆盖文件（生成检查点，Diff 预览） |
| 变更 | `apply_patch`（别名 `edit_file`） | 应用补丁 / 修改文件 |
| 变更 | `multi_edit` | 一次修改同一文件的多个位置（`edits[]`） |
| 变更 | `delete_file` | 删除工作区内文件 |
| 变更 | `run_command`（别名 `shell`） | 在工作区执行命令（输出流入终端） |
| 变更 | `rollback` | 回滚到检查点 |
| 变更 | `write_mod` | 安装 / 更新一个运行时 Mod（见 §3.4.4） |

- **无工具调用次数上限**：`runLoop` 不设迭代上限，持续到模型返回纯文本回复或用户点击停止。
- **别名归一**：`shell → run_command`、`edit_file → apply_patch`、`list_dir → list_files`、`web_fetch → fetch_url`、`todo_write → update_plan`（`canonicalToolName`）。
- **工具调用记录**：`tool_calls` 表持久化参数、状态与结果，历史工具卡重启后仍显示真实状态。

#### 3.4.2 工作区路径沙箱与审批策略

- **工作区内绝对路径可用**：`security/paths.rs` 的 `to_workspace_rel(root_canon, raw)` 接受相对路径、工作区内绝对路径（`D:\AXI\src\main.ts`、verbatim `\\?\D:\…`、正斜杠写法），统一转为工作区相对路径；工作区外路径返回中文错误 `路径越界：… 不在当前工作区 … 内`。修复了 AXI 等工作区中 Agent 传入盘符绝对路径导致大批工具“路径越界：禁止使用盘符绝对路径”失败的问题。
- **受保护写入**：`protected_write_reason(rel)` 拒绝对 `.chaos/` 与不可变内核文件的写入；`command_touches_protected(cmd)` 拦截涉及内核文件 / 系统目录的命令。
- **审批策略**：
  - `Ask`：只读问答，`toolsForMode("ask")` 仅暴露只读工具；任何写入类调用即使出现也被拒绝。
  - `Build`：可调用全部工具；默认写入、修改、删除与命令需经审批（`tool_preview` → 审批卡 → 批准 / 修改后批准 / 拒绝 → 执行）；**开启「完全权限」后不再审批，直接执行**。
  - `Plan`：只读并可输出实施计划（`update_plan`），不改文件。
  - `Goal`：自主多步执行直至完成；默认关键写入与命令需审批；**开启「完全权限」后不再审批**。
  - **完全权限（Full Access）**：`settings.fullAccess`（设置页“模式与安全 → 完全权限（Full Access）”）；仅在 Build / Goal 下生效（Ask / Plan 强制只读，可预先勾选待切换）。`auto_status` 对 `full` / `auto` 直接返回 `approved`，前端也跳过审批卡。**不可关闭的安全底线**：内核保护（只读内核 + 哈希锁定 + 启动校验）、路径沙箱（越界与 `.chaos/` 写入拒绝）、命令受保护路径拦截、Mod AST 扫描与沙箱试运行在任何模式下始终生效。
- 每次写入前生成检查点（`checkpoints` 表 + 文件快照），可在右侧 Monaco Diff 中审查并一键回滚。

#### 3.4.3 会话自动滚动

- `ChatPanel.tsx` 以「粘性跟随」策略管理滚动：距底部 < 80px 视为跟随状态（`atBottom`）；流式正文增长、新消息、工具卡 / 审批卡出现、运行状态变化时调用 `pinToBottom()`；`ResizeObserver` 同时观察滚动容器与内容容器，跟随状态下内容尺寸变化即滚到底部；切换会话时强制到底。
- 用户主动上滚超过阈值后暂停跟随，并在会话区底部中央显示浮动「回到底部」按钮，点击或发送新消息后恢复跟随。

#### 3.4.4 Mods 运行时自修改系统（v0.1.5）

**运行时事件总线**（仅以下 5 个事件允许，白名单之外在扫描与加载阶段均被拒绝）：

| 事件 | 载荷（示例字段） | 用途 |
| --- | --- | --- |
| `prompt.before` | `{ text, threadId }` | 发送前改写提示词（返回 `{ text }`） |
| `tool.before` | `{ name, args }` | 拦截（返回 `{ blocked: true, reason }`）、改写工具名或参数，或重试 |
| `tool.after` | `{ name, args, ok, output / error }` | 清洗 / 追加工具输出（返回新的 `output`） |
| `permission.request` | `{ kind, title, detail, path, command }` | 返回 `{ decision: "approve" | "deny" | "ask" }`；默认 `ask` 回退到审批门 |
| `ui.render` | `{ slot, text }` | 渲染界面槽位文本：`statusbar` / `chat.header` / `chat.footer` |

- **Mod 入口**：`export function register(on, options) { on(event, matcher?, hook) }`。`matcher` 可为省略（全部）、字符串（匹配 `name / slot / kind / event`）、正则或函数。
- **Hook 签名**：`async ($, e, next) => result`，`$` 提供 `$.modId` 与 `$.log(message)`（日志写入 `.chaos/mods/mods.log`）。四种用法：
  - **observe**：`return next(e)` 仅观察；
  - **rewrite**：`return next({ ...e, text: e.text + "…" })` 改写载荷后传递；
  - **answer**：不调用 `next`，直接返回结果（如 `{ blocked: true }` 或 `{ decision: "deny" }`）；
  - **wrap**：`const r = await next(e); …; return r` 在前后包裹。
- **执行顺序**：多个 Mod 按加载顺序进入中间件链；先加载的 Mod 先看到事件、最后拿到返回结果；未调用 `next` 即短路，后续 Mod 与核心处理不再执行。
- **文件结构**（工作区 `.chaos/mods/<id>/`）：

```text
.chaos/mods/<id>/
├─ .claude-plugin/plugin.json    # { "name": "<id>", "version": "1.0.0", "description": "…" }
├─ hooks/hooks.json              # { "modules": ["hooks/register.ts"] }
├─ hooks/register.ts             # export function register(on, options) { … }
└─ types/index.d.ts              # 类型声明（on / ModEvent / ModContext / Hook）
```

- **沙箱执行**（`apps/desktop/src/kernel/sandbox.ts`、`runtime.ts`）：每个运行时实例创建一个隐藏 `<iframe sandbox="allow-scripts">`（不透明源，无法访问应用 DOM / 存储），TypeScript 源码经 `typescript.transpileModule` 转为 CommonJS 后以 `new Function` 在 iframe 内加载，宿主与 iframe 仅通过 `postMessage` + 每实例随机 token 通信；事件调用带超时保护，失败时 fail-open 回退原载荷（`permission.request` 回退 `{ decision: "ask" }`）并记录日志。
- **强制安全边界**：
  1. **不可变内核**：`apps/desktop/src-tauri/src/main.rs`、`lib.rs`、`commands/agent.rs`、`commands/mods.rs`、`security/{mod,paths,vault,audit,privacy,tamper,guard}.rs` 与 `apps/desktop/src/kernel/{approvalGate,runtime,sandbox}.ts` 共 14 个文件；Agent 与 Mod 均不可写（工具路径与命令拦截双重保护）。
  2. **哈希锁定**：`kernel.lock.json` 记录上述文件 SHA-256；启动时 `App.tsx` 调 `verifyKernel()`（`kernel_verify` 命令），任一不一致即显示 `KernelBlockedScreen`「内核完整性校验失败，已拒绝启动」并列出篡改文件、期望 / 实际摘要，提供「重新校验」与「退出应用」。**修改任何内核文件后必须执行 `npm run kernel:lock` 重新生成清单**。
  3. **AST 静态扫描**（`commands/mods.rs`，基于 `oxc` 0.38）：保存 / 校验时解析源码，规则覆盖空源码、语法错误、体积超限、`import` 声明、动态 `import()`、`Function` 构造器、Worker、`eval`、`require`、`process`、网络 API、运行时逃逸、DOM 访问、宿主 `invoke`、受保护路径与系统路径字符串、绕过审批、未知事件名、事件名必须为字符串字面量、缺少 `register` 导出等。
  4. **沙箱试运行**：新建面板与 Agent `write_mod` 预检均先在临时沙箱注册并试跑 5 个示例事件（其中 `tool.before` 若阻断普通只读工具 `read_file` 即判失败），通过后才允许保存。
  5. **Git 快照与回滚**：`.chaos/mods` 为独立 Git 仓库，每次保存 Mod 自动提交 `mod(<id>): …`；`/mod undo` 或面板「撤销」调用 `mod_rollback`（默认 `git revert --no-edit HEAD`，仅允许最近一次提交为 Mod 快照；也可指定历史快照哈希；失败自动 `revert --abort` 并中文提示）。
  6. **熔断**：连续 3 次自修改失败（`stage` 为 `preflight / preview / save / sandbox`）→ `circuit.frozen = true`，冻结自修改功能并在状态栏 / 面板显示“自修改已熔断”，需点击「重置熔断」（`mod_reset_circuit`）手动恢复；成功保存后计数清零。
  7. **自修改确认**：Agent 调用 `write_mod` 默认经审批门（展示代码与 Diff）后才保存；设置页开启「自修改自动应用（Mods）」或完全权限模式下自动应用。内核保护不可关闭。
- **自修改流程（对话中）**：用户说“帮我写一个 mod，实现 XXX” → Agent 生成 `register(on, options)` 代码并调用 `write_mod` → 后端 AST 校验 + 沙箱试运行 → 审批（或自动）→ 保存到 `.chaos/mods/<id>/` 并自动 git 提交 → 前端 `refreshAndReload()` 热加载立即生效；失败则记入熔断计数并返回中文原因。
- **热重载**：`useMods.startPolling()` 每 2 秒（页面隐藏时跳过）扫描 `.chaos/mods` 目录签名（文件 mtime / 大小），变化即重新读取、校验、重建沙箱；也可点击面板「刷新」。
- **命令**（输入框输入，本地执行、不调用模型）：`/mod list`、`/mod enable <id>`、`/mod disable <id>`、`/mod reload`、`/mod undo`。
- **UI**：
  - 设置页「Mods（运行时自修改）」面板：头部显示已安装数与活跃数、内核锁状态（已校验 N 个内核文件，一致 / 不一致）与「重新校验」、熔断状态与「重置熔断」；四个页签「已安装」（启用开关、活跃 / Agent 自修改徽标、删除、版本 / 描述 / 哈希 / 来源 / 更新时间）、「新建 / 导入」（Mod Id、描述、模板代码、静态校验、沙箱试运行、校验并保存启用）、「日志」（倒序日志列表）、「快照与回滚」（历史快照列表、逐条撤销与撤销最近一次）；右上「导入文件」支持 `.ts / .js / .json / .txt`。
  - 底部状态栏 Mods 按钮；顶部栏更新状态；`ModSlot` 渲染 `ui.render` 输出（`chat.header` 模式 chip 旁、`chat.footer` 输入框上方、`statusbar` 右侧）。

### 3.5 检查更新与应用内更新（实现细节）

- **后端**（`apps/desktop/src-tauri/src/commands/update.rs`）：见 §1.2。`update_check` 基于 `tauri_plugin_updater::UpdaterExt` 的 `check()`；`update_download` 基于 `Update::download(callback, on_chunk)` 并在下载回调中限频发射 `update://progress`；`update_install` 调用 `Update::verify` 与 `Update::install`；`update_relaunch` 调用 `app.restart()`；`update_open` 仅允许打开 `https://github.com/HHH201416/chaos-x-code` 前缀链接（辅助入口）。
- **前端**：`useApp.ts` 的 `checkUpdate({ silent })`（无更新时 toast“当前已是最新版本”；静默检查发现新版本时 toast 提示）、`startUpdateInstall()`（订阅 `update://progress`，依次推进 `checking → downloading → verifying → downloaded → installing → relaunching`，异常转为中文并保留重试）；`TopBar.tsx`、`StatusBar.tsx`、`SettingsPanel.tsx`（关于与更新卡片：当前版本 / 发现新版本徽标 / 检查更新 / `安装更新到 vX（应用内下载 · 静默安装 · 自动重启）` / 阶段 chip / 错误条）；`UpdateModal.tsx`（当前版本 → 最新版本、更新日志、重新检查、`安装更新 vX`、GitHub Releases 辅助入口）；`UpdateOverlay.tsx`（全屏浮层，各阶段文案与进度条 / 流动动画）。
- **签名私钥**：默认读取 `%USERPROFILE%\.chaos-updater\chaos-x-code.key`（可用 `--signing-key` 或 `TAURI_SIGNING_PRIVATE_KEY_PATH` / `TAURI_SIGNING_PRIVATE_KEY` 覆盖），仅存在于本机或 CI Secrets，`.gitignore` 亦排除 `*.key`；公钥写入 `tauri.conf.json`。

### 3.6 SQLite（`%USERPROFILE%\.chaos\chaos.db`）

十三张表：`settings`、`providers`、`projects`、`threads`、`messages`、`tool_calls`、`approvals`、`audit_logs`、`tasks`、`checkpoints`、`todos`、`knowledge_notes`、`automations`；`messages` 表含 `reasoning_ms` 列（启动时自动迁移）。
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
├─ account.json      本地账号（邮箱、加盐密码哈希、同步目录与端点，不存明文密码）
├─ cloud/            真实云同步客户端状态（session.json / session.key 加密会话与同步状态，绝不含明文密码）
├─ sync_state.json   云同步状态（status、lastSyncAt、revision、syncedCounts、snapshotPath）
├─ sync/             旧版同步镜像目录（v0.1.6 起已被 cloud/ 与云端服务器取代）
├─ outbox/           待推送记录（last-sync.json）
└─ README.txt        安装向导写入的目录说明（纯 ASCII）
```

### 4.2 工作区级 `<workspace>/.chaos/`

```text
<workspace>/.chaos/
├─ project.json         项目元数据（schemaVersion、projectId、name、createdAt、defaultProvider、defaultModel、ignorePatterns）
└─ mods/                Mod 仓库（独立 git 仓库，.gitignore 由应用自动写入）
   ├─ .git/
   ├─ .mods-state.json  启用状态与熔断状态 { enabled: { id: bool }, circuit: { consecutiveFailures, threshold: 3, frozen, frozenAt, lastError } }
   ├─ mods.log          JSONL 日志（保存 / 启用 / 禁用 / 回滚 / 钩子日志 / 失败）
   └─ <id>/
      ├─ .claude-plugin/plugin.json
      ├─ hooks/hooks.json
      ├─ hooks/register.ts
      └─ types/index.d.ts
```

- 打开工作区时自动创建 `.chaos/project.json` 并把 `.chaos/` 追加进 `.gitignore`；首次保存 Mod 时初始化 `.chaos/mods` 的 Git 仓库。
- 文件树与代码搜索默认忽略 `node_modules/.git/target/dist/build/.chaos`。

---

## 5. API Key 填写位置（不回显密钥）

| 方式 | 位置 | 适用 |
| --- | --- | --- |
| ⓪ 内置默认 API（免配置） | 无需操作：发布版已编译期内嵌默认通道与凭据（见 §3.3.1） | 普通用户开箱即用；「设置 → 密钥与 Provider」可随时覆盖 |
| ① 设置页（推荐，覆盖内置） | 桌面端右上角「设置」→「Provider 与密钥」→ 选择 Provider → 粘贴 Key → 保存 | AES-256-GCM 加密写入 `%USERPROFILE%\.chaos\vault\vault.json`；界面只显示“已配置（加密 vault）/ 已内置（免配置）”，不回显明文；清除自定义 Key 后回到内置通道 |
| ② 开发期 `.env` | 仓库根目录或 `apps/desktop` 下创建 `.env`（模板见 `.env.example`） | 开发调试；`.env` 已加入 `.gitignore`，**永不提交、不打包** |
| ③ 系统环境变量 | `DEEPSEEK_API_KEY` 等 | CLI / CI；CLI 同时读取工作目录向上 4 层 `.env`、`%USERPROFILE%\.chaos\.env` 与加密 vault |

> 请勿把真实 Key 写入仓库、截图或 issue；日志与审计在落盘前会用正则将 `api_key` / `authorization` 等值替换为 `***`。

---

## 6. 安装包（自定义 NSIS 向导 + 静默更新）

脚本：`apps/desktop/src-tauri/nsis/installer.nsi`；编译：`node scripts/build-installer.mjs`（自动搭建本地 `makensis` 并确保脚本为 UTF-8 BOM；默认先执行 `build-app.mjs`，`--skip-app` 可复用已有 release exe）。

- **页面**：欢迎页（深色 `#0B0F17` + 品牌侧栏图 + 功能要点）→ 许可 / 隐私页（`LICENSE.txt`）→ 组件页（主程序必需、桌面快捷方式、开始菜单快捷方式）→ 路径页（默认 `%LOCALAPPDATA%\Programs\ChaosXCode`，当前用户安装，无需 UAC）→ 进度页 → 完成页（启动应用 / 打开 `.chaos` 配置目录）。
- **安装行为**：写入 `chaos-x-code.exe`、`WebView2Loader.dll`、`LICENSE.txt`、`icon.ico`、`uninstall.exe`；创建桌面 / 开始菜单快捷方式；写入 `HKCU\Software\ChaosXCode`（含 `InstallDir`）与 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.chaosxcode.app`（含 `DisplayVersion=0.1.5`、`DisplayIcon`、`Publisher`、`EstimatedSize`、`QuietUninstallString`）。
- **静默安装**：`/S`（可选 `/D=<绝对路径>`，必须作为最后一个参数且不带引号）。
- **静默更新参数**（由 Tauri Updater 以 `quiet` 模式调用）：`/S /UPDATE /R`——`/UPDATE` 先结束运行中的 `chaos-x-code.exe` 并等待 500ms 再覆盖文件（跳过交互式卸载检查）；`/R` 在静默安装完成后等待 600ms 并自动启动新版本。
- **卸载**：交互卸载弹出询问“是否同时删除用户配置目录”，**默认保留**（`MB_DEFBUTTON2`）；静默卸载 `/S` 始终保留 `.chaos`。卸载会结束 `chaos-x-code.exe` 进程并清理程序文件、快捷方式与注册表。
- **安全**：不捆绑任何第三方推广软件；WebView2 Runtime 缺失时仅在交互模式提示；安装包本身不含 `.env`、API Key 明文配置文件或签名私钥。

---

## 7. 构建环境与打包说明

本机为无完整 C 工具链的 Windows 环境，仓库已打通完整 release 构建链：

1. `.cargo/config.toml`：`[target.x86_64-pc-windows-gnu]` 指定 `linker = <MSVC 工具链目录>/rust-lld.exe`、`rustflags = ["-C","linker-flavor=ld.lld","-C","link-self-contained=yes", "-L", "native=vendor/mingw-imports"]`；`[env]` 配置 `SQLITE3_LIB_DIR` 与 `CC/CXX/AR_x86_64_pc_windows_gnu`（MSYS2 clang64 工具供 `ring` 等构建脚本使用）。`vendor/mingw-imports/libktmw32.a` 为从 MSYS2 mingw64 复制的单个 import library（新版 `windows-sys` 引用的 Windows 8 API，GNU sysroot 缺失；**不要**把整个 mingw64/lib 加入 `-L`，会与 rust-lld 自带的 crt 冲突）。
2. 构建 PATH 需包含：`~/.cargo/bin`、`tools/shim`（`windres` 替代品）、MSYS2 `clang64/bin`（`clang / clang++ / ar / dlltool`）与 Node 22。
3. **`custom-protocol` 特性（关键）**：`apps/desktop/src-tauri/Cargo.toml` 定义 `custom-protocol = ["tauri/custom-protocol"]`，生产构建必须带 `--features custom-protocol`，否则运行时会退回 `devUrl`。
4. **crate-type**：`[lib] crate-type = ["staticlib", "rlib"]`（移除 `cdylib`，避免 `cargo test --release` 链接测试二进制时导出符号超过 PE 上限 65535 报 `rust-lld: error: too many exported symbols`）。
5. SQLite 链接系统 `winsqlite3.dll`（`rusqlite` 关闭默认特性，仅启用预置 FFI 声明）。
6. `tauri-winres` 调用的 `windres` 由 `scripts/winres-shim/main.rs` 编译的 `tools/shim/windres.exe` 提供（生成 `.rsrc` 含 `ADDR32NB` 重定位，并还原 manifest 的 `""` 转义）。
7. NSIS：使用 MSYS2 的 `mingw-w64-x86_64-nsis`，`build-installer.mjs` 自动在 `.tmp-nsis/` 搭建 `bin/makensis.exe` + `share/nsis/` 布局（或 `MAKENSIS` 环境变量指定）。
8. 受管沙箱注意：`vite.config.ts` 的 `emptyOutDir: false`（由 `build-app.mjs` 清理 `dist`）；`cargo build --release` 不要把输出重定向到受管目录中的日志文件。

完整打包顺序（等价于 `npm run release`，签名步骤在 `pack-release.mjs` 内）：

```bash
node scripts/build-app.mjs                   # 清理 dist → tsc → vite build → cargo build --release --features custom-protocol
node scripts/build-installer.mjs --skip-app  # 产出 target/release/bundle/nsis/ChaosXCode_Setup_v0.1.5.exe
node scripts/pack-release.mjs                # 产出 release/*（安装包、zip、SHA256、.sig、latest.json），回填 CLI 与官网配置
node scripts/publish-github.mjs              # 推送代码、更新 v0.1.5 标签与 Release，上传全部附件
```

`publish-github.mjs` 说明：凭据读取 `GITHUB_TOKEN` / `GH_TOKEN` 或 `git credential fill`（不回显、不落盘）；通过 Git Data API 在当前远端 `main` 之上创建提交（不重写历史），再创建标签与 Release 并上传 `release/` 附件（安装包、`.exe.sig`、`latest.json`、绿色版 zip、`SHA256SUMS.txt`、`release-manifest.json`）。支持 `--dry-run`、`--skip-code`、`--skip-release`。

---

## 8. 官网与部署

`website/` 为纯静态站点（`index.html`、`styles.css`、`download.js`、`assets/`、`favicon.ico`），本地预览：
`python -m http.server 4174 --directory website` 或 `npm run website:serve`。

发布配置集中在 `website/download.js` 顶部的 `CHAOS_RELEASE`（以及 `packages/cli/release.json`）：`version`、`setupName`、`zipName`、`setupSize`、`zipSize`、`setupSha256`、`zipSha256`、`setupUrl`、`zipUrl`、`cdnBase`、`githubOwner`、`githubRepo`、`npmPackage`。下载按钮地址解析：`setupUrl` / `zipUrl`（主地址）→ `cdnBase/v<version>/<文件名>` → GitHub Releases 直链。`pack-release.mjs` 已回填版本、文件名、大小、SHA-256 与 `githubOwner=HHH201416`；**当前主下载地址（`setupUrl / zipUrl / cdnBase`）为空，官网与 CLI 默认使用 GitHub Releases 直链**。部署到自己的 CDN 后按 §8.1 回填即可切换主地址。

### 8.1 方式 A（可选）：官网托管到腾讯云 EdgeOne Pages + 安装包放腾讯云 COS

1. 对象存储 COS 创建存储桶（公有读私有写）→ 新建目录 `v0.1.5/` → 上传 `release/ChaosXCode_Setup_v0.1.5.exe`、`release/ChaosXCode_Setup_v0.1.5.exe.sig`、`release/latest.json`、`release/ChaosXCode-windows-x64.zip`、`release/SHA256SUMS.txt`。
2. 回填配置：`node scripts/pack-release.mjs --cdn-base "https://<桶名>.cos.<地域>.myqcloud.com" --github-owner "HHH201416"`（或 `--setup-url … --zip-url …` 指定完整主地址），随后提交并执行 `node scripts/publish-github.mjs`。
3. 官网部署到 EdgeOne Pages（直接上传 `website/` 目录或关联 Git 仓库）。
4. 官网版本、大小、SHA-256 与 `release/SHA256SUMS.txt` 一致。

### 8.2 方式 B（当前默认）：GitHub Releases 直链

- 仓库：<https://github.com/HHH201416/chaos-x-code>
- Release `v0.1.5`：<https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.5>
- 附件：`ChaosXCode_Setup_v0.1.5.exe`、`ChaosXCode_Setup_v0.1.5.exe.sig`、`latest.json`、`ChaosXCode-windows-x64.zip`、`SHA256SUMS.txt`
- 更新清单：`https://github.com/HHH201416/chaos-x-code/releases/latest/download/latest.json`（`tauri.conf.json` 的 endpoint）。

---

## 9. 验收步骤与已验证结果

### 9.1 本地已实测通过（v0.1.5）

| 项目 | 结果 |
| --- | --- |
| 前端类型检查 + 构建 | `tsc --noEmit` 0 错误；`vite build` 成功产出 `dist` |
| Rust release 构建 | `node scripts/build-app.mjs`：`cargo build --release --features custom-protocol` 成功；`chaos-x-code.exe` 11,493,376 字节（10.96 MB），内嵌前端与内置默认 API 配置 |
| Rust 单元测试 | `cargo test --release --features custom-protocol --lib`：19/19 通过（含路径沙箱、Mod AST 扫描、Mod 保存与回滚、熔断、Provider 解析、更新错误映射等） |
| 内核锁 | `node scripts/gen-kernel-lock.mjs` 生成 `kernel.lock.json`（14 个不可变内核文件）；逐文件 SHA-256 复核全部一致 |
| 安装包构建 | `ChaosXCode_Setup_v0.1.5.exe` 6,766,363 字节，SHA-256 `c691f684…47de4`；`/S /UPDATE /R` 静默更新逻辑编译通过 |
| 更新签名与清单 | `ChaosXCode_Setup_v0.1.5.exe.sig`（436 字节，信任注释含 `version:0.1.5`）；`latest.json`（`version: 0.1.5`、`url` 指向 `releases/download/v0.1.5/ChaosXCode_Setup_v0.1.5.exe`、`signature` 为完整签名） |
| 静默升级安装 | 已安装环境执行 `ChaosXCode_Setup_v0.1.5.exe /S /UPDATE`：退出码 0，`%LOCALAPPDATA%\Programs\ChaosXCode\chaos-x-code.exe` 更新为 11,493,376 字节且 SHA-256 与构建产物一致；`FileVersion=0.1.5`、注册表 `DisplayVersion=0.1.5` |
| 发布产物 | `release/` 含 0.1.5 安装包、`.exe.sig`、`latest.json`、绿色版 zip（7,377,474 字节，SHA-256 `8a8d0895…61a971`）、`SHA256SUMS.txt`、`release-manifest.json`；`website/download.js` 与 `packages/cli/release.json` 已回填 |
| 浏览器预览验收（Vite + mock，无头 Edge 1139×1242 截图） | 顶栏 `v0.1.5` / 状态栏 `v0.1.5 已是最新`；设置页「完全权限（Full Access）」开启后顶栏显示红色完全权限模式、审批策略文本切换为 `full`；Mods 面板内核锁“已校验 12 个内核文件，全部一致”（预览 mock 含一条示例项）、自修改熔断 0/3；新建 Mod → 静态校验通过（`事件: ui.render 未发现风险项`）→ 沙箱试运行通过（5 个示例事件均正常执行）→ 校验并保存启用 → 列表显示 `ui-badge` 活跃、状态栏 `2 个 Mod 活跃`、`ui.render` 实时渲染 `chat.header`（“对话头部 · 由 Mod 渲染”）与 `chat.footer`（“对话底部 · 由 Mod 渲染”）；模拟新版本 `v0.1.6` 时顶栏绿点、设置页「发现新版本 v0.1.6」与「安装更新到 v0.1.6（应用内下载 · 静默安装 · 自动重启）」、状态栏「发现新版本 v0.1.6」、`UpdateModal`（当前版本 v0.1.5 → 最新版本 v0.1.6、更新日志、安装更新按钮）、`UpdateOverlay`（新版本 v0.1.6、「安装完成，正在重启进入新版本…」/ 重启中 / 流动进度条）均正常渲染 |
| 修复验证 | `UpdateOverlay` 条件 Hook 崩溃修复后全屏浮层可正常显示；`ModSandbox` 初始化 id 覆盖修复后沙箱试运行由“响应超时”变为通过（5/5 示例事件，输出日志 1 条） |
| GitHub 发布 | `node scripts/publish-github.mjs` 推送受控文件至 `HHH201416/chaos-x-code@main`、创建 `v0.1.5` 标签与 Release 并上传 5 个附件（安装包、`.exe.sig`、`latest.json`、绿色版 zip、`SHA256SUMS.txt`） |

### 9.2 建议的人工验收步骤（普通桌面环境）

1. 双击 `release/ChaosXCode_Setup_v0.1.5.exe`：确认深色欢迎页、品牌侧栏、许可/隐私页、组件页、路径页、进度页、完成页；完成页显示 `%USERPROFILE%\.chaos`。
2. 启动应用：直接显示深色工作台，顶部栏版本胶囊显示 `v0.1.5`；启动时不出现内核校验失败页面（`kernel.lock.json` 与内核文件一致）。
3. 开箱即用：不填任何 Key 直接发送消息，确认流式回复与工具调用正常，顶部栏显示「API 已就绪」。
4. 自动滚动：发送一条长回复任务，确认生成过程中会话始终跟随到底部；向上滚动后出现「回到底部」按钮，点击后回到底部并恢复跟随（工具卡 / 审批卡出现时同样跟随）。
5. 完全权限：设置页开启「完全权限（Full Access）」并处于 Build 或 Goal 模式，让 Agent 写入文件并执行命令，确认不弹审批卡直接执行；切到 Ask / Plan 确认仍只读；输入框 `/mod` 命令与状态栏 Mods 按钮可用。
6. Mods：设置 → Mods → 新建 / 导入 → 编写一个 `prompt.before` 或 `ui.render` Mod → 静态校验 → 沙箱试运行 → 校验并保存启用；确认状态栏显示活跃 Mod 数、聊天头部 / 底部出现 `ui.render` 文本、新发消息的提示词被改写；在对话中让 Agent “写一个 mod 实现 XXX”，确认出现安装审批卡、批准后热加载生效；输入 `/mod undo` 确认回滚并恢复；在 `.chaos/mods` 中执行 `git log` 确认每次保存均有 `mod(...)` 提交。
7. 熔断：连续 3 次保存非法 Mod（或让 Agent 生成违规代码）→ 状态栏提示“自修改已熔断”，新建 / 保存被冻结，点击「重置熔断」恢复。
8. 内核保护：手动修改 `apps/desktop/src-tauri/src/commands/mods.rs`（或任一内核文件）的发布版对应内容后启动（或用篡改后的 `kernel.lock.json` 与之对比），确认出现“内核完整性校验失败，已拒绝启动”；恢复后重新通过。检查 `.chaos/mods/<id>/hooks/register.ts` 无法写入内核文件与 `.chaos/` 之外路径。
9. 路径沙箱（AXI 工作区）：打开 `D:\AXI` 等位于 D 盘的工作区，让 Agent 调用 `read_file` / `grep` / `edit_file` 并传入 `D:\AXI\...` 绝对路径，确认不再报“路径越界：禁止使用盘符绝对路径”；传入工作区外路径（如 `D:\Windows\win.ini`）确认仍被拒绝并给出中文原因。
10. 应用内更新：在 v0.1.5 上等待下一次发布（或临时把本地 `latest.json` 指向更高版本的测试清单），点击「检查更新」→ 显示当前 / 最新版本与更新日志；点击「安装更新」→ 观察应用内下载进度（百分比、已下载 / 总大小）、校验、安装阶段，全程不跳转 GitHub、不弹向导、不弹黑框，完成后自动重启并显示新版本号；断网 / 篡改签名时确认给出中文失败提示且应用不崩溃可重试。
11. 官网：`python -m http.server 4174 --directory website` 打开 `index.html`，核对 `v0.1.5`、大小与 SHA-256 与 `release/SHA256SUMS.txt` 一致。

---

## 10. 已知限制与待配置项

1. **内置 API 凭据的暴露面**：发布版内嵌可用的上游 API 凭据（NVIDIA NIM 兼容通道）。公开分发时建议轮换为限额专用 Key 或自建转发网关。使用自己的模型服务时可在设置页填写 Key 覆盖内置通道。
2. **主下载地址为可选项（当前未配置）**：`setupUrl / zipUrl / cdnBase` 为空，官网与 CLI 默认使用 GitHub Releases 直链（`githubOwner=HHH201416` 已配置）。
3. **npm 包尚未发布**：`chaos-x-code@0.1.5` 可 `npm pack` 并指向 GitHub Release，但需维护者执行 `npm publish --access public`。
4. **云同步当前为本地镜像**：`sync_now` 写入本地同步镜像快照，`syncEndpoint` 仅做配置保存，尚未接入远端服务。
5. **更新签名私钥管理**：私钥仅存本机 `%USERPROFILE%\.chaos-updater\chaos-x-code.key`（空密码）。更换机器或 CI 发布时需通过 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PATH` 提供同一私钥，否则新签名无法被已安装客户端的公钥验证；私钥丢失将导致已发布客户端无法应用内更新（需手动安装一次新公钥版本）。**绝不可提交仓库。**
6. **未做 Authenticode 代码签名**：安装包与主程序未做 Windows 代码签名，首次运行可能出现 SmartScreen 提示（与更新签名 minisign 是两套机制）。
7. **安装向导暗色范围**：欢迎页与完成页为完整深色主题，其余内页沿用 Windows 原生控件。
8. **WebView2 运行时**：Windows 11 内置；Windows 10 缺失时交互安装仅提示，需用户自行安装。
9. **Provider 适配器范围**：Codex / DSH / WorkBuddy 均为 OpenAI 兼容 `chat/completions` 协议；DSH / WorkBuddy 需要本机桥接服务；WorkBuddy 须授权并承担非官方接口风险。
10. **桌面端仅 Windows x64**：CLI 的 `agent` 模式跨平台，但 `gui` 下载与安装包仅支持 Windows x64。
11. **Mod 运行时能力边界**：Mod 只能通过 5 个白名单事件与宿主交互，运行在不透明源 iframe 中，不能访问网络 / 文件系统 / 应用 DOM / 宿主 `invoke`；`ui.render` 仅渲染纯文本；`permission.request` 不能绕过内核保护与路径沙箱。修改内核文件后必须执行 `npm run kernel:lock`，否则启动校验会拒绝启动（这是预期行为）。
12. **验收环境限制**：本次自动化验收在受管沙箱内完成，WebView2 窗口在该环境下无法创建（`0x80070005`），因此桌面端界面通过 Vite 预览 + mock 截图验收，静默升级安装、退出码、已安装文件哈希与版本、签名与清单生成均在命令行实测；应用内“下载 → 校验 → 安装 → 自动重启”的真实端到端流程（含“检查更新”后由真实 `latest.json` 驱动）请在普通桌面会话按 §9.2 第 10 步复核。
13. **浅色主题未启用**：仅深色主题。
14. **浏览器预览演示数据**：`mock.ts` 仅在非 Tauri 环境生效，桌面版不加载 `mock.ts`。

---

## 11. 隐私与数据说明

- 全部数据本地优先存储于 `%USERPROFILE%\.chaos\` 与工作区 `.chaos/`；无遥测（`telemetry: false`）。
- 模型请求：使用内置默认 API 时，对话消息与工具结果仅发送至内置的 OpenAI 兼容上游端点（NVIDIA NIM `integrate.api.nvidia.com`），由 Rust 后端携带内置凭据发起；如改用自己的 Provider，则仅发送至你配置的端点。
- 用户自备密钥只在本机以 AES-256-GCM 加密保存于 `.chaos/vault`。
- 云端账号保存邮箱、显示名与密码哈希（bcrypt，服务端），云端同步数据仅包含 12 类应用数据（项目 / 会话 / 消息 / 工具调用 / 待办 / 计划 / 任务 / 知识笔记 / 自动化 / 全部设置 / 服务商元数据 / 检查点元数据），不包含 API Key、vault、`.env`、签名私钥与代码工作区文件；退出登录不会删除云端账号与数据，仅「删除云端账号」会清除。
- 检查更新仅请求 `https://github.com/HHH201416/chaos-x-code/releases/latest/download/latest.json`（公开清单，不含任何本地数据或凭据）；下载安装包同样只访问 GitHub Releases 公布的地址。
- Mod 代码在浏览器沙箱 iframe 内执行，应用仅授予 5 个白名单事件的数据；Mod 日志只写入工作区 `.chaos/mods/mods.log`。
- 密钥库文件、`.env`、更新签名私钥（`*.key`）均已被 `.gitignore` 排除；卸载默认保留 `.chaos`。

---

## 12. 许可

MIT License，© 2026 Chaos X Code。完整条款与中文隐私说明见 [`LICENSE.txt`](./LICENSE.txt)。
