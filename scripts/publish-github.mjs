#!/usr/bin/env node
/**
 * 将当前仓库内容与发布产物发布到 GitHub（无需 git push / 无需 gh CLI）：
 *   1. 通过 Git Data API 上传工作区全部受控文件并提交到默认分支
 *      （父提交为远端当前 HEAD，不改写历史）；
 *   2. 创建/更新标签 v<version>；
 *   3. 创建/更新 GitHub Release 并上传 release/ 下的安装包、绿色版 zip 与校验文件。
 *
 * 凭据解析顺序：GITHUB_TOKEN → GH_TOKEN → `git credential fill`（不落盘、不回显）。
 * 网络：优先直连 GitHub API；若解析到 127.0.0.1 / 被代理拦截，则自动使用
 * `--resolve api.github.com:443:<ip>` 直连已知 GitHub IP（可用 GITHUB_API_IP 覆盖）。
 *
 * 用法：
 *   node scripts/publish-github.mjs [--dry-run] [--skip-code] [--skip-release]
 *        [--owner HHH201416] [--repo chaos-x-code]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const DRY_RUN = flag("--dry-run");
const SKIP_CODE = flag("--skip-code");
const SKIP_RELEASE = flag("--skip-release");
const OWNER = opt("--owner", "HHH201416");
const REPO = opt("--repo", "chaos-x-code");

const API_IPS = [
  process.env.GITHUB_API_IP,
  "140.82.113.6",
  "140.82.112.6",
  "140.82.114.6",
  "20.205.243.168",
].filter(Boolean);
// uploads.github.com 是独立的上传入口（CNAME → alambic-origin.githubusercontent.com），
// 与 api.github.com 不共用地址：用 API 的 IP 上传会得到 404。真实地址排在前面。
const UPLOAD_IPS = [process.env.GITHUB_UPLOAD_IP, "20.205.243.161", ...API_IPS].filter(Boolean);

function fail(msg) {
  console.error("✗ " + msg);
  process.exit(1);
}
function info(msg) {
  console.log("• " + msg);
}
function ok(msg) {
  console.log("✓ " + msg);
}

/* ----------------------------- 版本与发布文件 ----------------------------- */

const cargoToml = fs.readFileSync(path.join(ROOT, "apps", "desktop", "src-tauri", "Cargo.toml"), "utf8");
const VERSION = (cargoToml.match(/^\s*version\s*=\s*"([^"]+)"/m) || [])[1];
if (!VERSION) fail("无法从 Cargo.toml 读取版本号");
const TAG = "v" + VERSION;
const SETUP_NAME = `ChaosXCode_Setup_${TAG}.exe`;
const ZIP_NAME = "ChaosXCode-windows-x64.zip";

/* ----------------------------- 凭据 ----------------------------- */

function resolveToken() {
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) return process.env.GH_TOKEN.trim();
  const r = spawnSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const creds = {};
  for (const line of (r.stdout || "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) creds[line.slice(0, i)] = line.slice(i + 1);
  }
  if (creds.password) return creds.password;
  fail("未找到 GitHub 凭据：请设置 GITHUB_TOKEN / GH_TOKEN，或先执行 gh auth login / git credential 登录。");
}

const TOKEN = resolveToken();

/** 把认证头放进临时 curl 配置文件，避免出现在命令行参数与日志中。 */
const curlConfigPath = path.join(os.tmpdir(), `chaos-gh-${crypto.randomBytes(6).toString("hex")}.cfg`);
fs.writeFileSync(
  curlConfigPath,
  [
    `header = "Authorization: Bearer ${TOKEN}"`,
    'header = "User-Agent: chaos-x-code-release"',
    'header = "Accept: application/vnd.github+json"',
    'header = "X-GitHub-Api-Version: 2022-11-28"',
    "",
  ].join("\n"),
  { encoding: "utf8", mode: 0o600 }
);
process.on("exit", () => {
  try {
    fs.unlinkSync(curlConfigPath);
  } catch {
    /* ignore */
  }
});

/* ----------------------------- HTTP (curl) ----------------------------- */

const curlBase = ["-sS", "--noproxy", "*", "--ssl-no-revoke", "-K", curlConfigPath];

function curlOnce(url, { method = "GET", headers = [], body, bodyFile, timeout = 60, resolveHost, resolveIp } = {}) {
  const tmpOut = path.join(os.tmpdir(), `chaos-gh-out-${crypto.randomBytes(6).toString("hex")}`);
  const tmpHdr = tmpOut + ".h";
  const a = [...curlBase, "--max-time", String(timeout), "-D", tmpHdr, "-o", tmpOut, "-X", method];
  if (resolveIp) a.push("--resolve", `${resolveHost}:443:${resolveIp}`);
  for (const h of headers) a.push("-H", h);
  let extraBody = null;
  if (bodyFile) a.push("--data-binary", "@" + bodyFile);
  if (body !== undefined) {
    extraBody = tmpOut + ".b";
    fs.writeFileSync(extraBody, body);
    a.push("--data-binary", "@" + extraBody);
  }
  a.push(url);
  const r = spawnSync("curl", a, { encoding: "utf8", windowsHide: true });
  let headerText = "";
  let text = "";
  try {
    headerText = fs.readFileSync(tmpHdr, "utf8");
  } catch {}
  try {
    text = fs.readFileSync(tmpOut, "utf8");
  } catch {}
  for (const f of [tmpOut, tmpHdr, extraBody]) {
    try {
      if (f) fs.unlinkSync(f);
    } catch {}
  }
  const statusLine = headerText.split(/\r?\n/).find((l) => l.startsWith("HTTP/")) || "";
  const status = Number((statusLine.match(/\s(\d{3})\s?/) || [])[1] || 0);
  if (r.error || r.status !== 0) {
    return { status: 0, text: "", error: r.error ? r.error.message : `curl exit ${r.status}: ${(r.stderr || "").trim()}` };
  }
  return { status, text };
}

/** 依次尝试候选 IP，直到拿到非 0 的 HTTP 状态。 */
function curlWithFallback(url, options, ips) {
  if (!options.resolveIp) {
    // 先尝试系统默认解析/代理
    const direct = curlOnce(url, options);
    if (direct.status) return direct;
    const host = new URL(url).hostname;
    for (const ip of ips) {
      const r = curlOnce(url, { ...options, resolveHost: host, resolveIp: ip });
      if (r.status) return r;
    }
    return direct;
  }
  return curlOnce(url, options);
}

function api(method, apiPath, { json, timeout = 60, allow = [] } = {}) {
  const url = "https://api.github.com" + apiPath;
  const opts = { method, timeout };
  if (json !== undefined) {
    opts.headers = ["Content-Type: application/json"];
    opts.body = JSON.stringify(json);
  }
  const r = curlWithFallback(url, opts, API_IPS);
  if (!r.status) fail(`${method} ${apiPath} 网络失败：${r.error || "无响应"}`);
  let data = null;
  if (r.text) {
    try {
      data = JSON.parse(r.text);
    } catch {
      data = null;
    }
  }
  if (r.status >= 400 && !allow.includes(r.status)) {
    const msg = data && data.message ? data.message : r.text.slice(0, 300);
    fail(`${method} ${apiPath} 失败：HTTP ${r.status} ${msg}`);
  }
  return { status: r.status, data, raw: r.text };
}

/* ----------------------------- 1. 代码提交 ----------------------------- */

function listRepoFiles() {
  const r = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) fail("无法列出仓库文件：" + (r.stderr || "").trim());
  const files = Array.from(new Set(r.stdout.split("\0").filter(Boolean))).sort();

  // 已跟踪文件的实际 git mode（100644 / 100755）
  const modeRes = spawnSync("git", ["ls-files", "-s", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const modes = new Map();
  for (const entry of (modeRes.stdout || "").split("\0")) {
    const m = entry.match(/^(\d{6}) [0-9a-f]+ \d+\t(.+)$/s);
    if (m) modes.set(m[2], m[1]);
  }
  return files
    .filter((f) => fs.existsSync(path.join(ROOT, f)) && fs.lstatSync(path.join(ROOT, f)).isFile())
    .map((f) => ({ path: f, mode: modes.get(f) || (f.endsWith(".sh") ? "100755" : "100644"), local: path.join(ROOT, f) }));
}

async function mapPool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

function uploadBlob(file) {
  const content = fs.readFileSync(file.local).toString("base64");
  const r = api("POST", `/repos/${OWNER}/${REPO}/git/blobs`, { json: { content, encoding: "base64" } });
  if (!r.data || !r.data.sha) fail("创建 blob 失败：" + file.path);
  return r.data.sha;
}

async function publishCode() {
  info(`列出仓库受控文件…`);
  const files = listRepoFiles();
  ok(`共 ${files.length} 个文件（不含 .gitignore 忽略项）`);

  const repoInfo = api("GET", `/repos/${OWNER}/${REPO}`).data;
  const branch = repoInfo.default_branch || "main";
  const refRes = api("GET", `/repos/${OWNER}/${REPO}/git/ref/heads/${branch}`, { allow: [404, 409] });
  let parentSha = null;
  if (refRes.status === 200 && refRes.data && refRes.data.object) parentSha = refRes.data.object.sha;
  info(`目标分支 ${branch}，远端当前 HEAD：${parentSha ? parentSha.slice(0, 12) : "（空仓库）"}`);

  if (DRY_RUN) {
    ok(`[dry-run] 将上传 ${files.length} 个 blob 并提交到 ${branch}`);
    return { branch, commitSha: parentSha, files: files.length, dryRun: true };
  }

  info(`创建 ${files.length} 个 Git blob（并发 6）…`);
  let done = 0;
  const entries = [];
  await mapPool(files, 6, async (file, i) => {
    const sha = uploadBlob(file);
    entries[i] = { path: file.path, mode: file.mode, type: "blob", sha };
    done++;
    if (done % 20 === 0 || done === files.length) info(`  blob ${done}/${files.length}`);
  });

  info("创建 tree…");
  const tree = api("POST", `/repos/${OWNER}/${REPO}/git/trees`, { json: { tree: entries } });
  if (!tree.data || !tree.data.sha) fail("创建 tree 失败");
  const treeSha = tree.data.sha;

  const sha256s = fs.existsSync(path.join(ROOT, "release", "SHA256SUMS.txt"))
    ? fs.readFileSync(path.join(ROOT, "release", "SHA256SUMS.txt"), "utf8").trim()
    : "";
  const message = [
    `release: Chaos X Code ${TAG}`,
    "",
    "- 新增内核强制保护模式：持续监控安装目录与 %USERPROFILE%\\.chaos 数据目录，启动时记录 SHA-256 基线，chaos.db 另做文件头 / 核心表 / quick_check 校验",
    "- 检测到安装目录或数据目录被删除 / 编辑时立即进入全局锁定页面（同内核完整性校验失败页，显示「检测到内核被篡改，已进入内核强制保护模式」）",
    "- 锁定期间冻结所有操作：取消在途模型请求与 shell 命令、停止云同步与自动化，timer 与后台任务全部暂停",
    "- 新增 kernel_force_status / kernel_force_recheck 命令与 kernel://force-lock 事件；前端共享 TamperLockScreen / ForceLockedScreen 全屏锁定页",
    "- vault 合法写入自动刷新基线不误报；恢复文件后「重新校验」通过解除锁定，退出或重启且目录完整即正常进入",
    `- 版本升级至 ${TAG}，重新生成安装包、绿色版 zip 与官网 / CLI 发布配置`,
    "",
    "SHA-256:",
    sha256s,
  ].join("\n");

  info("创建 commit…");
  const commitBody = { message, tree: treeSha, parents: parentSha ? [parentSha] : [] };
  const commit = api("POST", `/repos/${OWNER}/${REPO}/git/commits`, { json: commitBody });
  if (!commit.data || !commit.data.sha) fail("创建 commit 失败");
  const commitSha = commit.data.sha;

  info(`更新 refs/heads/${branch} → ${commitSha.slice(0, 12)}`);
  if (parentSha) {
    api("PATCH", `/repos/${OWNER}/${REPO}/git/refs/heads/${branch}`, { json: { sha: commitSha, force: false } });
  } else {
    api("POST", `/repos/${OWNER}/${REPO}/git/refs`, { json: { ref: `refs/heads/${branch}`, sha: commitSha } });
  }
  ok(`代码已推送到 ${OWNER}/${REPO}@${branch}（${commitSha.slice(0, 12)}）`);
  return { branch, commitSha, files: files.length };
}

/* ----------------------------- 2. 标签 ----------------------------- */

function ensureTag(commitSha) {
  if (!commitSha) fail("缺少 commit SHA，无法创建标签");
  const existing = api("GET", `/repos/${OWNER}/${REPO}/git/ref/tags/${TAG}`, { allow: [404, 409] });
  if (existing.status === 200 && existing.data && existing.data.object) {
    if (DRY_RUN) return ok(`[dry-run] 标签 ${TAG} 已存在（${existing.data.object.sha.slice(0, 10)}）`);
    api("PATCH", `/repos/${OWNER}/${REPO}/git/refs/tags/${TAG}`, { json: { sha: commitSha, force: true } });
    return ok(`标签 ${TAG} 已更新 → ${commitSha.slice(0, 12)}`);
  }
  if (DRY_RUN) return ok(`[dry-run] 将创建标签 ${TAG} → ${commitSha.slice(0, 12)}`);
  api("POST", `/repos/${OWNER}/${REPO}/git/refs`, { json: { ref: `refs/tags/${TAG}`, sha: commitSha } });
  ok(`标签 ${TAG} 已创建 → ${commitSha.slice(0, 12)}`);
}

/* ----------------------------- 3. Release 与附件 ----------------------------- */

function releaseBody(assetsInfo) {
  const lines = [
    `## Chaos X Code ${TAG}`,
    "",
    "### 主要变更（v0.1.11）",
    "",
    "- **新增内核强制保护模式（始终开启，不依赖任何开关）**：启动时记录安装目录（`chaos-x-code.exe`、`WebView2Loader.dll`、`LICENSE.txt`、`icon.ico`、`uninstall.exe`）与数据目录 `%USERPROFILE%\\.chaos`（`config.json` / `providers.json` / `projects.json` / `account.json` / `sync_state.json`、vault 文件及 `vault / logs / cache / themes / sessions / outbox / sync / cloud` 子目录）的 SHA-256 基线；`chaos.db` 单独做 SQLite 文件头、核心表结构与 `PRAGMA quick_check` 完整性校验。应用自身写入 vault 后自动刷新基线，不会误报。",
    "- **检测到安装目录或数据目录被删除 / 编辑即全局锁定**：后台看门狗每秒巡检安装目录与数据目录（数据库深度校验每 10 秒），一旦发现文件 / 目录被删除、编辑或替换，立即锁存强制保护状态：取消所有在途模型请求与 shell 命令、停止云同步与自动化任务，`provider_chat_stream` / `run_command` / `tool_execute` 直接拒绝执行，并向前端发送 `kernel://force-lock` 事件。",
    "- **全局锁定页面**：前端立即把整个界面替换为与「内核完整性校验失败，已拒绝启动」同款的红色全屏锁定页面，标题为「检测到内核被篡改，已进入内核强制保护模式」，列出每个被篡改 / 删除的路径、原因与 expected / actual 摘要，任何界面操作均被冻结。",
    "- **恢复方式**：恢复被修改 / 删除的文件（或重新安装官方版本）后点击「重新校验」，按启动基线复查全部通过才解除锁定，否则继续保持冻结；点击「退出应用」关闭程序，重启且目录完整即可正常进入。",
    "- **新增接口**：Rust `security/guard.rs`（`init` / `inspect` / `engage` / `recheck` / `refresh_data_baseline` / `active`），Tauri 命令 `kernel_force_status`、`kernel_force_recheck`，事件 `kernel://force-lock`；前端 `ForceLockStatus`、`kernelForceStatus` / `kernelForceRecheck` / `onKernelForceLock`、`useMods.forceLock` 与共享锁定页 `TamperLockScreen` / `ForceLockedScreen`。",
    "- **发布配置**：更新清单、安装包、绿色版 zip、官网与 CLI 发布配置同步升级至 0.1.11；服务端升级至 0.1.11 并同步上传安装包镜像；npm 包 `chaos-x-code@0.1.11` 已打包。",
    "- **延续**：v0.1.10 内核级隐私保护与内核防篡改保护（锁定 .chaos 根目录）、v0.1.9 登录即自动全量恢复与 12 类应用数据云同步、账号与数据云端持久保存、每 10 秒后台自动拉取，以及真实云同步与冲突解决、断网离线队列、Mods 运行时、不可变内核、完全权限、Codex 风格工具集、多线路应用内自动更新。",
    "",
    "### 下载",
    "",
    "| 文件 | 说明 | 大小 |",
    "| --- | --- | --- |",
  ];
  for (const a of assetsInfo) {
    lines.push(`| ${a.name} | ${a.desc} | ${a.sizeText} |`);
  }
  lines.push(
    "",
    "### 安装",
    "",
    "1. 下载并运行 `ChaosXCode_Setup_v" + VERSION + ".exe`（中文深色向导，当前用户安装，无需管理员权限）；",
    "2. 或解压 `ChaosXCode-windows-x64.zip` 后直接运行 `chaos-x-code.exe`；",
    "3. 静默安装：`ChaosXCode_Setup_v" + VERSION + ".exe /S`；卸载默认保留 `%USERPROFILE%\\.chaos` 配置与密钥。",
    "",
    "首次使用：安装后直接打开即可对话（内置默认 API，无需配置）。如需改用自己的 Key / 接口，打开右上角「设置 → 密钥与 Provider」填写并保存，即可覆盖内置通道（AES-256-GCM 加密存入 `%USERPROFILE%\\.chaos\\vault\\`，界面与日志不回显）。",
    "",
    "### SHA-256",
    "",
    "```text",
  );
  for (const a of assetsInfo) {
    if (a.sha256) lines.push(`${a.sha256}  ${a.name}`);
  }
  lines.push(
    "```",
    "",
    "> 应用内更新：点击顶部栏下载图标或「设置 → 关于与更新 → 检查更新」，发现新版本后点击「安装更新」即可应用内后台下载、校验官方签名与版本绑定、静默安装并自动重启；优先使用华为云镜像 `http://113.44.38.81:3100/releases/`，失败自动回退 GitHub。更新源 `https://github.com/" + OWNER + "/" + REPO + "/releases/latest/download/latest.json`。",
    "",
    "> 内置 API 说明：默认凭据编译进发布版后端，便于开箱即用，但可被有能力的用户从安装包中提取；建议仅在受控范围内分发，或替换为带额度限制的专用 Key / 自建转发网关后重新构建。",
    "",
    `官网源码：\`website/\` · 更新源：https://github.com/${OWNER}/${REPO}/releases/latest/download/latest.json`
  );
  return lines.join("\n");
}

function human(bytes) {
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

function collectReleaseAssets() {
  const releaseDir = path.join(ROOT, "release");
  const list = [
    { name: SETUP_NAME, file: path.join(releaseDir, SETUP_NAME), desc: "Windows x64 安装包（中文深色向导）", type: "application/vnd.microsoft.portable-executable" },
    { name: SETUP_NAME + ".sig", file: path.join(releaseDir, SETUP_NAME + ".sig"), desc: "安装包更新签名（Tauri updater / minisign）", type: "text/plain; charset=utf-8" },
    { name: "latest.json", file: path.join(releaseDir, "latest.json"), desc: "应用内更新清单（版本号、下载 URL、签名）", type: "application/json; charset=utf-8" },
    { name: ZIP_NAME, file: path.join(releaseDir, ZIP_NAME), desc: "Windows x64 绿色版", type: "application/zip" },
    { name: "SHA256SUMS.txt", file: path.join(releaseDir, "SHA256SUMS.txt"), desc: "SHA-256 校验清单", type: "text/plain; charset=utf-8" },
  ];
  for (const a of list) {
    if (!fs.existsSync(a.file)) fail("缺少发布产物：" + a.file + "（请先运行 npm run release）");
    const buf = fs.readFileSync(a.file);
    a.size = buf.length;
    a.sizeText = human(buf.length);
    a.sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  }
  return list;
}

function uploadAsset(releaseId, asset) {
  const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(asset.name)}`;
  const base = {
    method: "POST",
    headers: [`Content-Type: ${asset.type}`, `Content-Length: ${asset.size}`],
    bodyFile: asset.file,
    timeout: 300,
  };
  // 先试系统默认解析，再依次直连候选 IP；上传入口对错误的 IP 可能返回 404，继续换下一个。
  let r = { status: 0, text: "", error: "无候选地址" };
  for (const ip of [null, ...UPLOAD_IPS]) {
    r = ip
      ? curlOnce(url, { ...base, resolveHost: "uploads.github.com", resolveIp: ip })
      : curlOnce(url, base);
    if (r.status && r.status !== 404) break;
  }
  if (!r.status) fail(`上传 ${asset.name} 失败：${r.error || "无响应"}`);
  let data = null;
  try {
    data = JSON.parse(r.text);
  } catch {}
  if (r.status >= 400) {
    fail(`上传 ${asset.name} 失败：HTTP ${r.status} ${(data && data.message) || r.text.slice(0, 200)}`);
  }
  return data;
}

function publishRelease() {
  const assets = collectReleaseAssets();
  const existing = api("GET", `/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, { allow: [404] });
  let release = existing.status === 200 ? existing.data : null;
  const bodyText = releaseBody(assets);

  if (DRY_RUN) {
    ok(`[dry-run] Release ${TAG} ${release ? "已存在，将更新并重传 " : "将创建并上传 "}${assets.length} 个附件：${assets.map((a) => a.name).join(", ")}`);
    return { releaseId: release ? release.id : null, assets: assets.map((a) => a.name), dryRun: true };
  }

  if (release) {
    info(`Release ${TAG} 已存在（id=${release.id}），更新说明…`);
    release = api("PATCH", `/repos/${OWNER}/${REPO}/releases/${release.id}`, {
      json: { name: `Chaos X Code ${TAG}`, body: bodyText, draft: false, prerelease: false },
    }).data;
  } else {
    info(`创建 GitHub Release ${TAG}…`);
    release = api("POST", `/repos/${OWNER}/${REPO}/releases`, {
      json: {
        tag_name: TAG,
        target_commitish: "main",
        name: `Chaos X Code ${TAG}`,
        body: bodyText,
        draft: false,
        prerelease: false,
      },
    }).data;
  }
  if (!release || !release.id) fail("创建/更新 Release 失败");

  // 重新发布时移除同名旧附件
  const oldAssets = release.assets || [];
  for (const a of assets) {
    const dup = oldAssets.find((x) => x.name === a.name);
    if (dup) {
      info(`删除旧附件 ${a.name}（id=${dup.id}）`);
      api("DELETE", `/repos/${OWNER}/${REPO}/releases/assets/${dup.id}`);
    }
  }

  for (const a of assets) {
    info(`上传 ${a.name}（${a.sizeText}）…`);
    const up = uploadAsset(release.id, a);
    ok(`  ${a.name} → ${up && up.browser_download_url ? up.browser_download_url : "已上传"}`);
  }
  return { releaseId: release.id, htmlUrl: release.html_url, assets: assets.map((a) => a.name) };
}

/* ----------------------------- main ----------------------------- */

async function main() {
  const me = api("GET", "/user").data;
  info(`GitHub 身份：${me.login}（token scopes: ${me.login ? "有效" : "未知"}）`);
  if (me.login.toLowerCase() !== OWNER.toLowerCase()) {
    info(`注意：当前令牌用户 ${me.login} 与目标仓库所有者 ${OWNER} 不同，若为协作者也可继续。`);
  }
  ok(`目标仓库：https://github.com/${OWNER}/${REPO}，版本 ${TAG}`);

  let codeResult = { commitSha: null };
  if (!SKIP_CODE) {
    codeResult = await publishCode();
  } else {
    const ref = api("GET", `/repos/${OWNER}/${REPO}/git/ref/heads/main`, { allow: [404] });
    codeResult.commitSha = ref.data && ref.data.object ? ref.data.object.sha : null;
    info("已跳过代码提交（--skip-code）");
  }

  if (!SKIP_RELEASE) {
    ensureTag(codeResult.commitSha);
    const rel = publishRelease();
    console.log("\n✓ 发布完成");
    console.log("  仓库：https://github.com/" + OWNER + "/" + REPO);
    console.log("  Release：" + (rel.htmlUrl || "https://github.com/" + OWNER + "/" + REPO + "/releases/tag/" + TAG));
    console.log("  下载：" + "https://github.com/" + OWNER + "/" + REPO + "/releases/download/" + TAG + "/" + SETUP_NAME);
  } else {
    info("已跳过 Release 发布（--skip-release）");
  }
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
