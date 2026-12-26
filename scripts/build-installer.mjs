#!/usr/bin/env node
/**
 * 构建自定义深色玻璃风 NSIS 安装向导：
 *   apps/desktop/src-tauri/nsis/installer.nsi
 *     → apps/desktop/src-tauri/target/release/bundle/nsis/ChaosXCode_Setup_v0.1.0.exe
 *
 * 之后运行 `node scripts/pack-release.mjs`，即可把安装包、绿色版 zip、SHA-256
 * 与官网 / CLI 发布配置一并整理到 release/。
 *
 * 用法：
 *   node scripts/build-installer.mjs              # 先构建应用（内嵌前端）再编译安装包
 *   node scripts/build-installer.mjs --skip-app   # 直接使用已有 release exe 编译安装包
 *
 * makensis 查找顺序：
 *   1. 环境变量 MAKENSIS
 *   2. <仓库>/.tmp-nsis/bin/makensis.exe（需同级存在 share/nsis，脚本会自动从
 *      MSYS2 的 mingw64 安装目录复制搭建）
 *   3. 系统 PATH 中的 makensis
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const VERSION = "0.1.10";
const APP_EXE_NAME = "chaos-x-code.exe";
const SETUP_NAME = `ChaosXCode_Setup_v${VERSION}.exe`;

const tauriDir = path.join(ROOT, "apps", "desktop", "src-tauri");
const releaseDir = path.join(tauriDir, "target", "release");
const scriptPath = path.join(tauriDir, "nsis", "installer.nsi");
const outDir = path.join(releaseDir, "bundle", "nsis");
const outFile = path.join(outDir, SETUP_NAME);

function fail(msg) {
  console.error("✗ " + msg);
  process.exit(1);
}

/** NSIS 3 Unicode 编译器需要 UTF-8 BOM 才能正确解析中文脚本。 */
function ensureUtf8Bom(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return false;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf]));
  return true;
}

/** 搭建可执行的本地 NSIS 目录（bin/makensis.exe + share/nsis）。 */
function bootstrapLocalNsis() {
  const localRoot = path.join(ROOT, ".tmp-nsis");
  const localMk = path.join(localRoot, "bin", "makensis.exe");
  if (fs.existsSync(localMk) && fs.existsSync(path.join(localRoot, "share", "nsis", "Stubs"))) {
    return localMk;
  }
  const candidates = [
    process.env.MSYS2_MINGW64,
    "C:\\Users\\Andy\\tools\\msys64\\mingw64",
    "C:\\msys64\\mingw64",
  ].filter(Boolean);
  const src = candidates.find(
    (base) =>
      fs.existsSync(path.join(base, "bin", "makensis.exe")) &&
      fs.existsSync(path.join(base, "share", "nsis", "Stubs"))
  );
  if (!src) fail("未找到 NSIS（makensis 3.x）。请设置环境变量 MAKENSIS 指向 makensis.exe，或安装 MSYS2 的 mingw-w64-x86_64-nsis。");
  fs.mkdirSync(path.join(localRoot, "bin"), { recursive: true });
  fs.mkdirSync(path.join(localRoot, "share"), { recursive: true });
  fs.copyFileSync(path.join(src, "bin", "makensis.exe"), localMk);
  fs.cpSync(path.join(src, "share", "nsis"), path.join(localRoot, "share", "nsis"), { recursive: true });
  console.log("✓ 已从 " + src + " 复制 NSIS 3.x 到 .tmp-nsis/");
  return localMk;
}

function findMakensis() {
  if (process.env.MAKENSIS && fs.existsSync(process.env.MAKENSIS)) return process.env.MAKENSIS;
  return bootstrapLocalNsis();
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function main() {
  // 默认先构建应用（生产模式必须带 custom-protocol 内嵌前端），可用 --skip-app 跳过。
  if (!process.argv.includes("--skip-app")) {
    console.log("→ 先构建桌面应用（node scripts/build-app.mjs）");
    const build = spawnSync(process.execPath, [path.join(ROOT, "scripts", "build-app.mjs")], { stdio: "inherit" });
    if (build.error) fail("无法启动 build-app.mjs：" + build.error.message);
    if (build.status !== 0) fail("应用构建失败（退出码 " + build.status + "）");
    console.log("");
  }
  const makensis = findMakensis();
  const inputs = {
    APP_EXE: path.join(releaseDir, APP_EXE_NAME),
    WEBVIEW2_DLL: path.join(releaseDir, "WebView2Loader.dll"),
    LICENSE_FILE: path.join(ROOT, "LICENSE.txt"),
    ICON_FILE: path.join(ROOT, "branding", "icon.ico"),
    HEADER_BMP: path.join(ROOT, "branding", "installer-header.bmp"),
    SIDEBAR_BMP: path.join(ROOT, "branding", "installer-sidebar.bmp"),
  };
  for (const [key, file] of Object.entries(inputs)) {
    if (!fs.existsSync(file)) {
      fail(`缺少安装包输入文件 ${key}：${file}${key === "APP_EXE" ? "（请先执行 apps/desktop 的 release 构建）" : ""}`);
    }
  }
  if (!fs.existsSync(scriptPath)) fail("缺少 NSIS 脚本：" + scriptPath);
  if (ensureUtf8Bom(scriptPath)) console.log("✓ 已为 installer.nsi 补充 UTF-8 BOM");

  fs.mkdirSync(outDir, { recursive: true });
  if (fs.existsSync(outFile)) fs.unlinkSync(outFile);

  const args = [
    `/DAPP_VERSION=${VERSION}`,
    `/DAPP_EXE=${inputs.APP_EXE}`,
    `/DWEBVIEW2_DLL=${inputs.WEBVIEW2_DLL}`,
    `/DLICENSE_FILE=${inputs.LICENSE_FILE}`,
    `/DICON_FILE=${inputs.ICON_FILE}`,
    `/DHEADER_BMP=${inputs.HEADER_BMP}`,
    `/DSIDEBAR_BMP=${inputs.SIDEBAR_BMP}`,
    `/DOUT_FILE=${outFile}`,
    scriptPath,
  ];
  console.log("→ makensis " + scriptPath);
  const r = spawnSync(makensis, args, { encoding: "utf8", windowsHide: true, cwd: tauriDir });
  const log = ((r.stdout || "") + (r.stderr || "")).trim();
  if (log) console.log(log);
  if (r.error) fail("无法运行 makensis：" + r.error.message);
  if (r.status !== 0 || !fs.existsSync(outFile)) fail("makensis 编译失败（退出码 " + r.status + "）");

  const size = fs.statSync(outFile).size;
  console.log("\n✓ 安装包已生成：" + outFile);
  console.log("  大小：" + (size / 1024 / 1024).toFixed(2) + " MB（" + size + " 字节）");
  console.log("  SHA-256：" + sha256File(outFile));
  console.log("\n下一步：node scripts/pack-release.mjs   （整理 release/ 并回填 CLI 与官网配置）");
}

main();
