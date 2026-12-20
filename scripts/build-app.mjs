#!/usr/bin/env node
/**
 * 构建 Chaos X Code 桌面应用（生产模式）：
 *   1. 清空 apps/desktop/dist
 *   2. tsc --noEmit && vite build（生成前端静态资源）
 *   3. cargo build --release --features custom-protocol
 *      → apps/desktop/src-tauri/target/release/chaos-x-code.exe
 *
 * 关键：必须启用 `custom-protocol` 特性，Tauri 才会把 dist 内嵌进 exe，
 * 而不是在运行时访问 http://127.0.0.1:1420（否则会出现“127.0.0.1 拒绝连接”）。
 *
 * 用法：
 *   node scripts/build-app.mjs [--skip-frontend]
 *
 * 说明：本脚本不依赖 npm 脚本转发，直接调用本地 tsc / vite / cargo；
 * 如本机 cargo 不在 PATH，可设置环境变量 CARGO 指向 cargo.exe。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const desktopDir = path.join(ROOT, "apps", "desktop");
const distDir = path.join(desktopDir, "dist");
const tauriDir = path.join(desktopDir, "src-tauri");
const args = process.argv.slice(2);
const skipFrontend = args.includes("--skip-frontend");

/** 解析根目录 git-ignored 的 `.env`（仅 KEY=VALUE，不展开变量，不打印内容）。 */
function loadDotEnv() {
  const file = path.join(ROOT, ".env");
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * 内置默认 API（编译期注入 Rust 后端，用于“免配置开箱即用”）：
 * 优先读取进程环境变量 CHAOS_BUILTIN_*，其次读取 `.env` 中的 CHAOS_BUILTIN_*。
 * 真实凭据只进入编译产物，不写入源码、日志或仓库。
 */
function withBuiltinApi(env) {
  const dotenv = loadDotEnv();
  const pick = (name) => {
    const v = (process.env[name] ?? "").trim() || (dotenv[name] ?? "").trim();
    if (v) env[name] = v;
  };
  pick("CHAOS_BUILTIN_API_KEY");
  pick("CHAOS_BUILTIN_BASE_URL");
  pick("CHAOS_BUILTIN_MODEL");
  if (env.CHAOS_BUILTIN_API_KEY) {
    console.log(
      "  内置默认 API：已注入（Base URL=" +
        (env.CHAOS_BUILTIN_BASE_URL || "默认") +
        "，模型=" +
        (env.CHAOS_BUILTIN_MODEL || "默认") +
        "，Key=已提供）"
    );
  } else {
    console.log("  内置默认 API：未提供 CHAOS_BUILTIN_API_KEY（发布版将需要用户自行配置 Key）");
  }
  return env;
}

function fail(msg) {
  console.error("✗ " + msg);
  process.exit(1);
}

function step(msg) {
  console.log("\n▶ " + msg);
}

/** 清理 dist：优先用系统命令删除，避免受管环境下 Node 批量删除保护。 */
function cleanDist() {
  if (!fs.existsSync(distDir)) return;
  try {
    fs.rmSync(distDir, { recursive: true, force: true });
    return;
  } catch {
    // fall through to OS command
  }
  const comspec = process.env.ComSpec || "cmd.exe";
  const r = spawnSync(comspec, ["/c", "rmdir", "/s", "/q", distDir], { stdio: "ignore" });
  if (fs.existsSync(distDir)) {
    fail("无法清理旧的前端产物目录：" + distDir + (r.error ? "（" + r.error.message + "）" : ""));
  }
}

/** 让 cargo 在精简 PATH 环境（IDE、CI、受管终端）中也能找到。 */
function buildEnv() {
  const env = { ...process.env };
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const sep = path.delimiter;
  const extras = [
    process.env.CARGO_HOME && path.join(process.env.CARGO_HOME, "bin"),
    home && path.join(home, ".cargo", "bin"),
    home && path.join(home, "tools", "shim"),
    home && path.join(home, "tools", "msys64", "mingw64", "bin"),
  ].filter((p) => p && fs.existsSync(p));
  env.PATH = [...extras, env.PATH || ""].join(sep);
  return env;
}

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", ...opts });
  if (r.error) fail("无法启动 " + cmd + "：" + r.error.message);
  if (r.status !== 0) fail(cmd + " 失败（退出码 " + r.status + "）");
}

function main() {
  if (!skipFrontend) {
    step("清理旧的前端产物 dist/");
    cleanDist();

    step("TypeScript 类型检查（tsc --noEmit）");
    run(process.execPath, [path.join(desktopDir, "node_modules", "typescript", "bin", "tsc"), "--noEmit"], { cwd: desktopDir });

    step("构建前端（vite build）");
    run(process.execPath, [path.join(desktopDir, "node_modules", "vite", "bin", "vite.js"), "build"], { cwd: desktopDir });
  } else {
    console.log("（跳过前端构建）");
  }

  const indexHtml = path.join(distDir, "index.html");
  if (!fs.existsSync(indexHtml)) fail("前端产物缺失：" + indexHtml);
  const assetsDir = path.join(distDir, "assets");
  const assets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  if (!assets.some((f) => f.endsWith(".js"))) fail("dist/assets 中没有 JS 产物，请重新构建前端");

  step("准备内置默认 API 配置（如提供）并检查工具链");
  const cargoEnv = withBuiltinApi(buildEnv());

  step("编译 Rust 发布版（cargo build --release --features custom-protocol）");
  const cargo = process.env.CARGO || "cargo";
  run(cargo, ["build", "--release", "--features", "custom-protocol"], { cwd: tauriDir, env: cargoEnv });

  const exePath = path.join(tauriDir, "target", "release", "chaos-x-code.exe");
  if (!fs.existsSync(exePath)) fail("未生成发布版主程序：" + exePath);

  const stat = fs.statSync(exePath);
  const cargoToml = fs.readFileSync(path.join(tauriDir, "Cargo.toml"), "utf8");
  const version = (cargoToml.match(/^\s*version\s*=\s*"([^"]+)"/m) || [])[1] || "?";
  console.log("\n✓ 发布版主程序已生成：" + exePath);
  console.log("  版本：" + version + "  大小：" + (stat.size / 1024 / 1024).toFixed(2) + " MB（" + stat.size + " 字节）");
  console.log("  前端资源已通过 custom-protocol 内嵌，运行时无需本地开发服务器。");
  console.log("\n下一步：node scripts/build-installer.mjs --skip-app   或直接 npm run release");
}

main();
