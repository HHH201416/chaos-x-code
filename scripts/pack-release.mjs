#!/usr/bin/env node
/**
 * 打包产物整理与发布清单回填：
 *   1. 收集 Tauri 产出的安装包与主程序；
 *   2. 组装绿色版目录并压缩为 ChaosXCode-windows-x64.zip；
 *   3. 计算 SHA-256 / 大小，写出 release/SHA256SUMS.txt；
 *   4. 回填 packages/cli/release.json 与 website/download.js 的发布配置。
 *
 * 用法：node scripts/pack-release.mjs [--cdn-base <url>] [--github-owner <owner>]
 * 产物目录 release/ 已加入 .gitignore，不会进入版本库。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const VERSION = "0.1.13";
const GITHUB_OWNER_DEFAULT = "HHH201416";
// 华为云安装包镜像（与云同步同一台服务器 /releases）。写入 latest.json 的
// mirrors 字段，客户端更新器优先从镜像下载，失败/超时自动切换 GitHub 主线路。
const UPDATE_MIRRORS_DEFAULT = ["http://113.44.38.81:3100/releases"];
const SETUP_NAME = `ChaosXCode_Setup_v${VERSION}.exe`;
const ZIP_NAME = "ChaosXCode-windows-x64.zip";
const PORTABLE_DIR_NAME = "ChaosXCode-windows-x64";

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

function fail(message) {
  console.error("✗ " + message);
  process.exit(1);
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (c) => hash.update(c));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function human(bytes) {
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

function releaseDirName() {
  return path.join(ROOT, "apps", "desktop", "src-tauri", "target", "release");
}

/** 用系统自带 bsdtar 生成 zip（Windows 10 1803+ 自带 tar.exe 支持 zip）。 */
function createZip(workDir, folderName, zipPath) {
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  if (process.platform === "win32" && fs.existsSync(systemTar)) {
    const r = spawnSync(systemTar, ["-a", "-c", "-f", zipPath, "-C", workDir, folderName], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.status === 0 && fs.existsSync(zipPath)) return "tar.exe";
    console.warn("  tar.exe 打包失败，改用 PowerShell Compress-Archive：" + (r.stderr || "").trim());
  }
  const ps = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `Compress-Archive -Path ${JSON.stringify(path.join(workDir, folderName))} -DestinationPath ${JSON.stringify(zipPath)} -Force`,
    ],
    { encoding: "utf8", windowsHide: true }
  );
  if (ps.status !== 0 || !fs.existsSync(zipPath)) {
    fail("创建 zip 失败：" + (ps.stderr || ps.stdout || "").trim());
  }
  return "powershell Compress-Archive";
}

async function main() {
  const tauriDir = path.join(ROOT, "apps", "desktop", "src-tauri");
  const releaseExe = path.join(tauriDir, "target", "release", "chaos-x-code.exe");
  const nsisDir = path.join(tauriDir, "target", "release", "bundle", "nsis");

  if (!fs.existsSync(releaseExe)) fail("未找到发布版主程序：" + releaseExe + "（请先运行 npm run tauri:build）");
  if (!fs.existsSync(nsisDir)) fail("未找到 NSIS 安装包目录：" + nsisDir);
  const installers = fs
    .readdirSync(nsisDir)
    .filter((f) => f.toLowerCase().endsWith(".exe"))
    .map((f) => path.join(nsisDir, f));
  if (!installers.length) fail("NSIS 安装包目录中没有 .exe：" + nsisDir);
  const installerSrc = installers.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];

  const outDir = path.join(ROOT, "release");
  fs.mkdirSync(outDir, { recursive: true });

  // 1. 安装包
  const setupDest = path.join(outDir, SETUP_NAME);
  fs.copyFileSync(installerSrc, setupDest);
  console.log("✓ 安装包：" + path.relative(ROOT, setupDest) + "（" + human(fs.statSync(setupDest).size) + "）");

  // 2. 绿色版目录
  const portableDir = path.join(outDir, PORTABLE_DIR_NAME);
  fs.rmSync(portableDir, { recursive: true, force: true });
  fs.mkdirSync(portableDir, { recursive: true });
  fs.copyFileSync(releaseExe, path.join(portableDir, "chaos-x-code.exe"));
  const webview2Loader = path.join(releaseDirName(), "WebView2Loader.dll");
  if (fs.existsSync(webview2Loader)) {
    fs.copyFileSync(webview2Loader, path.join(portableDir, "WebView2Loader.dll"));
  }
  fs.copyFileSync(path.join(ROOT, "LICENSE.txt"), path.join(portableDir, "LICENSE.txt"));
  const portableReadme = [
    "Chaos X Code v" + VERSION + " 绿色版（Windows x64）",
    "==================================================",
    "",
    "启动方式：双击 chaos-x-code.exe 即可运行，无需安装。",
    "需要 Windows 10 1809+ (x64) 与 Microsoft Edge WebView2 Runtime（Windows 11 已内置）。",
    "",
    "首次使用：",
    "  1. 点击右上角「设置」→「Provider 与密钥」，选择 DeepSeek 并粘贴 API Key 后保存；",
    "     密钥会由后端用 AES-256-GCM 加密写入 %USERPROFILE%\\.chaos\\vault\\，不会进入前端或日志。",
    "     也可以在 exe 同目录或工作区放置 .env：DEEPSEEK_API_KEY=sk-...（该文件不要提交到 git）。",
    "  2. 在左上角选择工作区目录，应用会自动创建 <工作区>\\.chaos\\project.json 并写入 .gitignore。",
    "  3. 在对话中描述任务；写入文件、修改文件与执行终端命令前都会弹出审批卡片，可批准 / 修改后批准 / 拒绝。",
    "",
    "数据目录：%USERPROFILE%\\.chaos\\（配置、会话、审计日志、加密 vault、缓存）；",
    "删除该目录即可完全重置状态（密钥与会话记录会一并丢失）。",
    "",
    "命令行无头模式（需要 Node.js 18+）：",
    "  npx chaos-x-code@latest                启动桌面工作台（会自动下载并校验绿色版）",
    "  npx chaos-x-code@latest agent \"任务\"   终端 Agent 模式",
    "",
    "校验：安装包与绿色版 zip 的 SHA-256 见发布页或 SHA256SUMS.txt。",
    "",
  ].join("\r\n");
  fs.writeFileSync(path.join(portableDir, "README.txt"), "\uFEFF" + portableReadme, "utf8");

  // 3. 压缩 zip
  const zipDest = path.join(outDir, ZIP_NAME);
  const zipper = createZip(outDir, PORTABLE_DIR_NAME, zipDest);
  const zipStat = fs.statSync(zipDest);
  console.log("✓ 绿色版：" + path.relative(ROOT, zipDest) + "（" + human(zipStat.size) + "，" + zipper + "）");

  // 4. 校验和
  const setupSha = await sha256File(setupDest);
  const zipSha = await sha256File(zipDest);
  const sums = [
    setupSha + "  " + SETUP_NAME,
    zipSha + "  " + ZIP_NAME,
    "",
  ].join("\n");
  fs.writeFileSync(path.join(outDir, "SHA256SUMS.txt"), sums, "utf8");
  console.log("✓ SHA256SUMS.txt");
  console.log("  " + SETUP_NAME + "  " + setupSha);
  console.log("  " + ZIP_NAME + "  " + zipSha);

  // 4.5 更新签名（minisign，绑定 app 版本）与 latest.json（Tauri updater 清单）
  //     私钥只从环境变量或本机用户目录读取，绝不写入仓库或 release/。
  const desktopDir = path.join(ROOT, "apps", "desktop");
  const tauriCli = path.join(desktopDir, "node_modules", "@tauri-apps", "cli", "tauri.js");
  if (!fs.existsSync(tauriCli)) fail("未找到 Tauri CLI：" + tauriCli + "（请先在 apps/desktop 执行 npm install）");
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const keyPath =
    argValue("--signing-key", "") ||
    process.env.TAURI_SIGNING_PRIVATE_KEY_PATH ||
    path.join(home, ".chaos-updater", "chaos-x-code.key");
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !fs.existsSync(keyPath)) {
    fail("找不到更新签名私钥：" + keyPath + "（请设置 TAURI_SIGNING_PRIVATE_KEY_PATH 或 TAURI_SIGNING_PRIVATE_KEY，私钥绝不能提交到仓库）");
  }
  const signEnv = { ...process.env };
  if (!signEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD) signEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  const signArgs = [tauriCli, "signer", "sign", "--app-version", VERSION];
  if (process.env.TAURI_SIGNING_PRIVATE_KEY) signArgs.push("-k", process.env.TAURI_SIGNING_PRIVATE_KEY);
  else signArgs.push("-f", keyPath);
  signArgs.push(setupDest);
  const signRes = spawnSync(process.execPath, signArgs, { cwd: desktopDir, env: signEnv, encoding: "utf8", windowsHide: true });
  const sigPath = setupDest + ".sig";
  if (signRes.status !== 0 || !fs.existsSync(sigPath)) {
    fail("签名安装包失败：" + String(signRes.stderr || signRes.stdout || signRes.error || "未知错误").trim());
  }
  const signature = fs.readFileSync(sigPath, "utf8").trim();
  if (!signature) fail("签名文件为空：" + sigPath);
  console.log("✓ 更新签名：" + path.basename(sigPath));

  const ownerForUrl = argValue("--github-owner", GITHUB_OWNER_DEFAULT);
  const downloadUrl = `https://github.com/${ownerForUrl}/chaos-x-code/releases/download/v${VERSION}/${SETUP_NAME}`;
  const updaterNotes = [
    `Chaos X Code v${VERSION}`,
    "",
    "· 云同步补全：知识库（knowledge_notes）、待办（todos）、自动化任务（automations）完整纳入 12 类全量同步，新增 / 编辑 / 完成 / 启用 / 删除均可跨设备同步并在登录后自动恢复。",
    "· 修复升级前历史数据不自动上传：启动时幂等回填既不在 outbox 也不在 sync_revisions 的本地知识库 / 待办 / 自动化等用户数据，不重复推送、不覆盖云端已有修订。",
    "· 修复知识库标签修改不保存：更新条目会持久化标签并随云同步上传；知识库展示上限提升到 5000 条。",
    "· 同步范围与集合标签统一为中文「知识库 / 待办 / 自动化任务」，账号面板与设置页明确展示全部 12 类同步数据。",
    "· 全新 WorkBuddy 风格界面：首页大字标题「Chaos X Code，我帮你」、8 大中文分类胶囊（创作文档 / 分析数据 / 代码开发 / 设计创意 / 生图生视频 / 金融服务 / 制作PPT / 深度研究）、圆角大输入卡与推荐任务，左侧栏重做为发现应用 / 新建任务 / 助理 / 专家技能·连接器 / 定时任务 / 资料库 / 发现 / 置顶 / 项目 / 今天。",
    "· 设置改为独立整页：左侧分类导航（通用 / 外观 / 系统设置 / 模型 / 工作区 / 账号与云同步 / 数据与安全 / Mods / 关于与更新），不再挤在右侧工作台页签；新增对话字号档位、代理模式、锁屏行为、链接打开方式等本机偏好。",
    "· 全中文界面与强制中文输出：模式名称改为问答 / 构建 / 规划 / 目标，接口与配置文案中文化；模型请求头部强制注入简体中文系统约束，任意 Provider / 模型均输出简体中文。",
  ].join("\n");
  const mirrorArg = argValue("--mirror-base", "");
  const mirrors = mirrorArg
    ? mirrorArg.split(",").map((s) => s.trim()).filter(Boolean)
    : UPDATE_MIRRORS_DEFAULT;
  const latest = {
    version: VERSION,
    notes: updaterNotes,
    pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    mirrors,
    platforms: {
      "windows-x86_64": {
        signature,
        url: downloadUrl,
      },
    },
  };
  const latestPath = path.join(outDir, "latest.json");
  fs.writeFileSync(latestPath, JSON.stringify(latest, null, 2) + "\n", "utf8");
  console.log("✓ latest.json（v" + VERSION + " → " + downloadUrl + "）");

  // 5. 回填 CLI release.json
  const cliReleasePath = path.join(ROOT, "packages", "cli", "release.json");
  const cliRelease = JSON.parse(fs.readFileSync(cliReleasePath, "utf8"));
  cliRelease.version = VERSION;
  cliRelease.zipName = ZIP_NAME;
  cliRelease.zipSize = zipStat.size;
  cliRelease.zipSha256 = zipSha;
  const cdnBase = argValue("--cdn-base", cliRelease.cdnBase || "");
  if (cdnBase) cliRelease.cdnBase = cdnBase.replace(/\/+$/, "");
  const ghOwner = argValue("--github-owner", cliRelease.githubOwner || GITHUB_OWNER_DEFAULT);
  if (ghOwner) cliRelease.githubOwner = ghOwner;
  fs.writeFileSync(cliReleasePath, JSON.stringify(cliRelease, null, 2) + "\n", "utf8");
  console.log("✓ 已回填 packages/cli/release.json");

  // 6. 回填官网 download.js
  const dlPath = path.join(ROOT, "website", "download.js");
  let js = fs.readFileSync(dlPath, "utf8");
  const setField = (key, value) => {
    const re = new RegExp("(\\b" + key + ":\\s*)(\"[^\"]*\"|\\d+)");
    if (!re.test(js)) fail("download.js 中找不到字段 " + key);
    js = js.replace(re, "$1" + JSON.stringify(value));
  };
  setField("version", VERSION);
  setField("setupName", SETUP_NAME);
  setField("zipName", ZIP_NAME);
  setField("setupSize", fs.statSync(setupDest).size);
  setField("zipSize", zipStat.size);
  setField("setupSha256", setupSha);
  setField("zipSha256", zipSha);
  if (cdnBase) setField("cdnBase", cdnBase.replace(/\/+$/, ""));
  if (ghOwner) setField("githubOwner", ghOwner);
  const setupUrlArg = argValue("--setup-url", "");
  const zipUrlArg = argValue("--zip-url", "");
  if (setupUrlArg) setField("setupUrl", setupUrlArg);
  if (zipUrlArg) setField("zipUrl", zipUrlArg);
  fs.writeFileSync(dlPath, js, "utf8");
  console.log("✓ 已回填 website/download.js");

  const summary = {
    version: VERSION,
    setup: { name: SETUP_NAME, path: setupDest, size: fs.statSync(setupDest).size, sha256: setupSha },
    signature: { name: SETUP_NAME + ".sig", path: sigPath, size: fs.statSync(sigPath).size },
    latest: { name: "latest.json", path: latestPath, url: downloadUrl },
    zip: { name: ZIP_NAME, path: zipDest, size: zipStat.size, sha256: zipSha },
    portableDir,
    sumsFile: path.join(outDir, "SHA256SUMS.txt"),
  };
  fs.writeFileSync(path.join(outDir, "release-manifest.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log("\n发布产物已就绪：release/（安装包、.sig、latest.json、绿色版 zip、SHA256SUMS.txt）");
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
