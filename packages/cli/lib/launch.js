"use strict";

const { spawn } = require("child_process");
const fs = require("fs");

/**
 * 启动桌面 GUI（分离进程，CLI 立即返回）。
 * 若设置 CHAOS_X_CODE_DRY_RUN=1，则只打印将要执行的命令，便于 CI / 验收。
 */
function launchGui(exePath, extraArgs, options) {
  const opts = options || {};
  if (!fs.existsSync(exePath)) {
    throw new Error("未找到可执行文件：" + exePath);
  }
  const args = Array.isArray(extraArgs) ? extraArgs.filter(Boolean) : [];
  if (opts.dryRun || process.env.CHAOS_X_CODE_DRY_RUN === "1") {
    return { dryRun: true, command: exePath + (args.length ? " " + args.join(" ") : ""), pid: 0 };
  }
  const child = spawn(exePath, args, {
    cwd: opts.cwd || process.cwd(),
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.unref();
  return { dryRun: false, command: exePath, pid: child.pid };
}

module.exports = { launchGui };
