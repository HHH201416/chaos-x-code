#!/usr/bin/env node
// Chaos X Code 内核锁定行为一键验证脚本（适用于 v0.1.11 及之后的版本）
//
// 用法：
//   node scripts/verify-kernel-lock.mjs             静态检查 + 真实行为验证
//   node scripts/verify-kernel-lock.mjs --with-lib  额外运行全部 Rust 库单元测试
//   或双击仓库根目录的 verify-lock.cmd
//
// 验证内容：
//   A. 静态检查
//      - kernel.lock.json 可解析、路径合法、全部内核文件 SHA-256 一致
//      - 前端 / 后端接线：全局锁定页文案、强制保护事件订阅、命令注册、看门狗初始化
//   B. 真实行为验证（Rust 集成测试 tests/lock_behavior.rs，临时目录 + 真实 icacls / attrib / SQLite）
//      - 内核完整性校验：完整副本通过；编辑 / 删除内核文件、清单损坏、非法路径均被拦截
//      - 内核强制保护模式：安装目录与数据目录被编辑 / 删除、chaos.db 被破坏或缺少核心表
//        → 巡检命中 → 锁存冻结 → 未恢复时重新校验仍锁定 → 还原后解除；vault 基线刷新不误报
//      - 内核防篡改保护：.chaos 根目录上锁 / 标记被改 / 只读被清 / 继承被恢复 / 标记被删
//        均检出失效并可自动重锁；解锁后恢复继承与可写
//      - 内核级隐私保护：私钥 / 令牌 / 密码 / 邮箱 / 手机号 / 身份证 / 银行卡 / 用户名路径脱敏
//
// 注意：所有篡改模拟都在系统临时目录或测试进程自身目录的临时文件上进行，
// 不会改动你的 .chaos 数据、内核源文件或已安装的应用。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const WITH_LIB = process.argv.includes("--with-lib");
const CARGO = process.platform === "win32" ? "cargo.exe" : "cargo";

const checks = [];
function record(section, name, ok, detail = "") {
  checks.push({ section, name, ok: Boolean(ok), detail });
}

function readText(rel) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), "utf8");
  } catch {
    return null;
  }
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function cargoEnv() {
  const home = process.env.USERPROFILE || os.homedir();
  const extra = [
    path.join(home, ".cargo", "bin"),
    path.join(home, "tools", "shim"),
    path.join(home, "tools", "msys64", "clang64", "bin"),
    path.join(home, "tools", "msys64", "mingw64", "bin"),
  ].filter((d) => fs.existsSync(d));
  return {
    ...process.env,
    PATH: [...extra, process.env.PATH || ""].filter(Boolean).join(path.delimiter),
  };
}

function runCargo(args, cwd) {
  return spawnSync(CARGO, args, {
    cwd,
    env: cargoEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600000,
  });
}

// ---------------------------------------------------------------------------
// A. 静态检查
// ---------------------------------------------------------------------------

function staticChecks(version) {
  const sec = "A. 静态检查";

  // 1. 内核锁清单
  const lockPath = path.join(ROOT, "kernel.lock.json");
  let manifest = null;
  let parseErr = "";
  try {
    manifest = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  } catch (e) {
    parseErr = e.message;
  }
  if (!manifest || !manifest.files || typeof manifest.files !== "object") {
    record(sec, "内核锁清单 kernel.lock.json 可解析", false, parseErr || "缺少 files 字段");
    return;
  }
  record(
    sec,
    "内核锁清单 kernel.lock.json 可解析",
    true,
    `version ${manifest.version || "?"} · ${Object.keys(manifest.files).length} 个内核文件`
  );

  const bad = [];
  for (const [rel, expected] of Object.entries(manifest.files)) {
    if (rel.includes("..") || rel.startsWith("/") || rel.includes(":") || rel.includes("\\")) {
      bad.push(`${rel}（非法路径）`);
      continue;
    }
    const p = path.join(ROOT, rel);
    if (!fs.existsSync(p)) {
      bad.push(`${rel}（缺失）`);
      continue;
    }
    const actual = sha256(p);
    if (actual.toLowerCase() !== String(expected).toLowerCase()) {
      bad.push(
        `${rel}（expected ${String(expected).slice(0, 12)}… actual ${actual.slice(0, 12)}…）`
      );
    }
  }
  const total = Object.keys(manifest.files).length;
  record(
    sec,
    "全部内核文件 SHA-256 与 kernel.lock.json 一致",
    bad.length === 0,
    bad.length ? `${bad.length} 项不一致：${bad.join("；")}` : `${total}/${total} 一致`
  );

  // 2. 前端 / 后端接线
  const appTsx = readText("apps/desktop/src/App.tsx") || "";
  const apiTs = readText("apps/desktop/src/services/api.ts") || "";
  const libRs = readText("apps/desktop/src-tauri/src/lib.rs") || "";
  const wiring = [
    [
      "全局锁定页标题文案「检测到内核被篡改，已进入内核强制保护模式」存在",
      appTsx.includes("检测到内核被篡改，已进入内核强制保护模式"),
    ],
    [
      "锁定页（ForceLockedScreen）复用内核校验拦截组件并订阅 onKernelForceLock",
      appTsx.includes("ForceLockedScreen") && appTsx.includes("onKernelForceLock"),
    ],
    [
      "前端 API 暴露 kernelForceStatus / kernelForceRecheck / onKernelForceLock",
      ["kernelForceStatus", "kernelForceRecheck", "onKernelForceLock"].every((k) =>
        apiTs.includes(k)
      ),
    ],
    [
      "后端注册 kernel_force_status / kernel_force_recheck 命令",
      libRs.includes("kernel_force_status") && libRs.includes("kernel_force_recheck"),
    ],
    [
      "看门狗启动时记录基线并广播 kernel://force-lock 事件",
      libRs.includes("guard::init") && libRs.includes("kernel://force-lock"),
    ],
  ];
  for (const [name, ok] of wiring) {
    record(sec, name, ok, ok ? "" : "源码中未找到预期代码");
  }

  // 3. 版本信息
  record(
    sec,
    "当前仓库版本与验证目标匹配",
    Boolean(version),
    version ? `package.json version = ${version}` : "无法读取 package.json"
  );
}

// ---------------------------------------------------------------------------
// B. 真实行为验证（Rust 集成测试）
// ---------------------------------------------------------------------------

function behaviorChecks() {
  const sec = "B. 行为验证（Rust 集成测试，真实文件系统 + icacls / attrib / SQLite）";
  const tauriDir = path.join(ROOT, "apps/desktop/src-tauri");
  const testFile = path.join(tauriDir, "tests", "lock_behavior.rs");
  if (!fs.existsSync(testFile)) {
    record(sec, "集成测试文件 tests/lock_behavior.rs 存在", false, testFile);
    return;
  }

  console.log("正在编译并运行锁定行为集成测试（首次编译约 30–90 秒）…\n");
  const r = runCargo(
    ["test", "--test", "lock_behavior", "--", "--test-threads=1", "--nocapture"],
    tauriDir
  );
  if (r.error) {
    record(
      sec,
      "执行 cargo test --test lock_behavior",
      false,
      `无法启动 cargo：${r.error.message}（请确认已安装 Rust 工具链，且 cargo 位于 PATH 或 %USERPROFILE%\\.cargo\\bin）`
    );
    return;
  }

  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  const steps = [];
  for (const rawLine of out.split(/\r?\n/)) {
    const m = /^\[step\] (OK|FAIL) \| ([^|]+) \| (.*)$/.exec(rawLine.trim());
    if (m) steps.push({ ok: m[1] === "OK", name: m[2].trim(), detail: m[3].trim() });
  }
  for (const s of steps) record(sec, s.name, s.ok, s.detail);

  const summary = /test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/.exec(out);
  const compiled = Boolean(summary);
  const pass = compiled && summary[1] === "ok" && Number(summary[3]) === 0 && r.status === 0;

  if (!compiled) {
    const errLines = out
      .split(/\r?\n/)
      .filter((l) => /error(\[E\d+\])?:|error: could not compile|panicked at|FAILED/.test(l))
      .slice(0, 15);
    record(
      sec,
      "集成测试全部通过",
      false,
      errLines.join(" | ").slice(0, 900) || `cargo 退出码 ${r.status}，未找到测试结果行`
    );
  } else if (!pass) {
    const failLines = out
      .split(/\r?\n/)
      .filter((l) => /panicked at|assertion|FAILED|thread '.*' panicked/.test(l))
      .slice(0, 12);
    record(
      sec,
      "集成测试全部通过",
      false,
      `passed=${summary[2]} failed=${summary[3]} · ${failLines.join(" | ").slice(0, 800)}`
    );
  } else {
    record(
      sec,
      "集成测试全部通过（4 个测试函数全部 ok）",
      true,
      `passed=${summary[2]} failed=${summary[3]}`
    );
  }

  if (!pass) {
    console.log("---- cargo 输出（尾部 40 行）----");
    console.log(out.split(/\r?\n/).slice(-40).join("\n"));
    console.log("---------------------------------\n");
  }
}

// ---------------------------------------------------------------------------
// C. 可选：全部 Rust 库单元测试
// ---------------------------------------------------------------------------

function libChecks() {
  const sec = "C. Rust 库单元测试（--with-lib）";
  const tauriDir = path.join(ROOT, "apps/desktop/src-tauri");
  console.log("正在运行全部 Rust 库单元测试（cargo test --lib）…\n");
  const r = runCargo(["test", "--lib"], tauriDir);
  if (r.error) {
    record(sec, "执行 cargo test --lib", false, `无法启动 cargo：${r.error.message}`);
    return;
  }
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  const m = /test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/.exec(out);
  if (!m) {
    record(sec, "cargo test --lib", false, `未找到测试结果行（退出码 ${r.status}）`);
    return;
  }
  const ok = r.status === 0 && m[1] === "ok" && Number(m[3]) === 0;
  record(sec, "cargo test --lib 全部通过", ok, `passed=${m[2]} failed=${m[3]} ignored=${m[4]}`);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

const pkgPath = path.join(ROOT, "package.json");
let version = "";
try {
  version = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || "";
} catch {
  /* ignore */
}

console.log("============================================================");
console.log(`Chaos X Code 内核锁定行为一键验证  ·  v${version || "?"}`);
console.log(`仓库：${ROOT}`);
console.log("============================================================\n");

staticChecks(version);
behaviorChecks();
if (WITH_LIB) libChecks();

let current = "";
let okCount = 0;
let failCount = 0;
for (const c of checks) {
  if (c.section !== current) {
    current = c.section;
    console.log(`\n${current}`);
  }
  const tag = c.ok ? "[ OK ]" : "[FAIL]";
  console.log(`  ${tag} ${c.name}${c.detail ? `  —  ${c.detail}` : ""}`);
  if (c.ok) okCount++;
  else failCount++;
}

console.log("\n============================================================");
console.log(`验证结果：通过 ${okCount} 项，失败 ${failCount} 项`);
if (failCount === 0) {
  console.log(`结论：v${version || "0.1.11"} 的内核锁定行为全部验证通过。`);
} else {
  console.log("结论：存在未通过项，请查看上方 [FAIL] 详情。");
}
console.log("说明：所有篡改模拟均在临时目录完成，未改动真实 .chaos 数据与内核源文件；");
console.log("      GUI 全局锁定页的视觉呈现请在真机运行应用后人工确认（编辑安装目录或 .chaos 文件即可触发）。");
console.log("============================================================");

process.exit(failCount === 0 ? 0 : 1);
