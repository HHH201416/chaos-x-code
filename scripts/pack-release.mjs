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
const VERSION = "0.1.1";
const GITHUB_OWNER_DEFAULT = "HHH201416";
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
    zip: { name: ZIP_NAME, path: zipDest, size: zipStat.size, sha256: zipSha },
    portableDir,
    sumsFile: path.join(outDir, "SHA256SUMS.txt"),
  };
  fs.writeFileSync(path.join(outDir, "release-manifest.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log("\n发布产物已就绪：release/");
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
