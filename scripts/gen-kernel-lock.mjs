#!/usr/bin/env node
/**
 * 生成不可变内核锁清单 kernel.lock.json：
 *   - 主进程入口：apps/desktop/src-tauri/src/{main.rs,lib.rs}
 *   - 安全扫描器 / 审批与工具执行器：apps/desktop/src-tauri/src/commands/{mods.rs,agent.rs}
 *   - 安全检查模块：apps/desktop/src-tauri/src/security/**
 *   - 前端内核（审批门 / Mod 运行时 / 沙箱）：apps/desktop/src/kernel/**
 *
 * 应用启动时由 Rust 后端 kernel_verify 逐文件比对 SHA-256；任一文件被改动则
 * 拒绝启动并在界面列出篡改文件。修改上述受保护文件后必须重新运行本脚本。
 *
 * 用法：node scripts/gen-kernel-lock.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const explicit = [
  "apps/desktop/src-tauri/src/main.rs",
  "apps/desktop/src-tauri/src/lib.rs",
  "apps/desktop/src-tauri/src/commands/mods.rs",
  "apps/desktop/src-tauri/src/commands/agent.rs",
];
const dirs = ["apps/desktop/src-tauri/src/security", "apps/desktop/src/kernel"];

const absFiles = [
  ...explicit.map((rel) => path.join(ROOT, rel)),
  ...dirs.flatMap((rel) => walk(path.join(ROOT, rel))),
];

const files = {};
for (const abs of absFiles.sort()) {
  if (!fs.existsSync(abs)) {
    console.error("✗ 缺少内核文件：" + abs);
    process.exit(1);
  }
  const rel = path.relative(ROOT, abs).split(path.sep).join("/");
  const hash = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  files[rel] = hash;
}

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  algorithm: "sha256",
  files,
};
const outPath = path.join(ROOT, "kernel.lock.json");
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`✓ 已写入 kernel.lock.json（${Object.keys(files).length} 个不可变内核文件）`);
for (const [rel, hash] of Object.entries(files)) {
  console.log("  " + hash.slice(0, 12) + "  " + rel);
}
