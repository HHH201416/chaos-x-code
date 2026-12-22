# chaos-x-code（npm 引导 CLI）

`chaos-x-code` 是 **Chaos X Code** 的命令行入口：首次运行时下载 Windows x64 绿色版、
校验 SHA-256、解压到用户缓存目录，然后启动桌面工作台；同时内置跨平台的无头终端
Agent 模式（`agent`）。

本 npm 包只包含引导脚本（`bin/`、`lib/`、`release.json`），**不包含** 桌面程序源码、
`.env`、API Key、`node_modules`、`target`、`dist` 等开发产物。

## 快速开始

```bash
# 直接运行（推荐，无需全局安装）
npx chaos-x-code@latest

# 或全局安装
npm install -g chaos-x-code
chaos-x-code
```

首次运行 `gui` 会依次执行：

1. 检查平台与架构（仅支持 Windows x64；其他平台可改用 `agent` 模式）；
2. 检查本地缓存 `%LOCALAPPDATA%\ChaosXCode\bin\v0.1.4\chaos-x-code.exe`；
3. 缓存未命中时从 `release.json` 配置的下载源获取 `ChaosXCode-windows-x64.zip`；
4. 对下载文件计算 SHA-256，与发布清单不一致立即中止并删除临时文件；
5. 解压到 `%LOCALAPPDATA%\ChaosXCode\bin\v<版本>\`，写入 `install.json` 安装记录；
6. 以分离进程启动 `chaos-x-code.exe`。

> 桌面端自 v0.1.4 起内置默认 API（编译期注入 Rust 后端），安装/解压后无需填写任何 Key 即可对话与调用工具；仍可在桌面端「设置 → 密钥与 Provider」填写自己的 Key 覆盖。本 CLI 的 `agent` 模式是独立的 Node 无头实现，仍需按下文方式配置密钥（不读取桌面端 exe 内嵌凭据）。

## 命令

```text
chaos-x-code [gui] [选项]            启动桌面工作台（默认命令）
chaos-x-code agent [提示词...] [选项] 无头终端 Agent 模式
chaos-x-code --check [--download]    检查平台、缓存、下载源与密钥配置
chaos-x-code --version               显示版本
chaos-x-code --help                  显示帮助
```

常用选项：

| 选项 | 说明 |
| --- | --- |
| `--force-download` | 忽略缓存重新下载并校验绿色版 |
| `--dry-run` | 只打印将要启动的程序路径，不真正启动 GUI（验收/CI 用） |
| `--check --download` | 仅检查环境，并执行一次下载 + 校验 + 解压 |
| `agent --dir <路径>` | 指定 Agent 工作目录（默认当前目录） |
| `agent --provider <deepseek\|codex>` | 选择模型接口（默认 `deepseek`） |
| `agent --model <名称>` | 指定模型（默认读取 `DEEPSEEK_MODEL` 或 `deepseek-chat`） |
| `agent --yes` | 自动批准写文件与执行命令（危险，仅用于受控环境） |
| `agent --show-reasoning` | 打印推理过程（配合 `deepseek-reasoner`） |
| `--no-color` | 关闭彩色输出 |

### 无头 Agent 模式

```bash
# 单次任务
chaos-x-code agent "解释这个项目的目录结构与构建方式"

# 交互式多轮会话（/clear 清空上下文，/exit 退出）
chaos-x-code agent
```

- 只读工具（`read_file`、`list_files`、`search_code`、`git_status`、`git_diff`）直接执行。
- 写工具（`write_file`、`apply_patch`）与 `run_command` 在终端逐项请求批准：
  `y` 批准 / `n` 拒绝 / `a` 本次会话全部批准。非交互环境且未指定 `--yes` 时自动拒绝。
- 所有路径被限制在当前工作目录内，拒绝绝对路径、`..` 越界与符号链接。
- API Key 来源优先级：环境变量 → 工作目录及其上级 `.env` → 全局 `~/.chaos/.env` →
  桌面端加密 vault（自动用 `%USERPROFILE%\.chaos\vault` 中的主密钥解密）。
  **密钥不会打印到终端，也不会写入任何文件。**

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `DEEPSEEK_API_KEY` | DeepSeek 密钥（`agent` 模式必需） |
| `DEEPSEEK_BASE_URL` | 接口地址，默认 `https://api.deepseek.com/v1` |
| `DEEPSEEK_MODEL` | 默认模型，默认 `deepseek-chat` |
| `CODEX_API_KEY` / `OPENAI_API_KEY` | `--provider codex` 时使用 |
| `CHAOS_X_CODE_DOWNLOAD_URL` | 覆盖绿色版 zip 下载地址（本地文件可用 `file:///` 路径） |
| `CHAOS_X_CODE_DRY_RUN=1` | 等同于 `--dry-run` |

## 缓存位置

| 平台 | 目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\ChaosXCode\bin\v<version>\` |
| Linux | `$XDG_DATA_HOME/ChaosXCode/bin/v<version>/` 或 `~/.local/share/ChaosXCode/bin/...` |
| macOS | `~/Library/Application Support/ChaosXCode/bin/v<version>/` |

`--check` 可随时查看当前缓存是否可用；`install.json` 中记录了 zip 的 SHA-256 与来源地址。

## 发布清单 `release.json`

打包后由发布脚本回填以下字段；`gui` 模式在 `zipSha256` 缺失时会拒绝安装：

```json
{
  "version": "0.1.4",
  "zipName": "ChaosXCode-windows-x64.zip",
  "zipSize": 0,
  "zipSha256": "",
  "zipUrl": "",
  "cdnBase": "",
  "githubOwner": "",
  "githubRepo": "chaos-x-code"
}
```

下载地址解析顺序：`CHAOS_X_CODE_DOWNLOAD_URL` → `zipUrl` → `cdnBase/v<version>/<zipName>` →
`https://github.com/<githubOwner>/<repo>/releases/download/v<version>/<zipName>`。

## 本地验收（无需真正发布）

```bash
# 在仓库根目录
node packages/cli/bin/chaos-x-code.js --help
node packages/cli/bin/chaos-x-code.js --version
node packages/cli/bin/chaos-x-code.js --check

# 指定本地绿色版 zip 完成一次真实下载 + 校验 + 解压 + dry-run 启动
CHAOS_X_CODE_DOWNLOAD_URL=file:///D:/project/chaos-x-code/release/ChaosXCode-windows-x64.zip \
  node packages/cli/bin/chaos-x-code.js --check --download
node packages/cli/bin/chaos-x-code.js --dry-run
```

## 许可

MIT
