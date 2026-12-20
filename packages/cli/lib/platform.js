"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

/** 仅支持 Windows x64（与安装包 / 绿色版一致）。 */
function detectPlatform() {
  const platform = process.platform;
  const arch = process.arch;
  return {
    platform,
    arch,
    supported: platform === "win32" && arch === "x64",
    label: platform + "-" + arch,
  };
}

function unsupportedMessage(platformInfo) {
  return (
    "Chaos X Code 目前仅支持 Windows x64，当前环境为 " +
    platformInfo.label +
    "。\n" +
    "可用替代方案：\n" +
    "  - agent 模式：设置 DEEPSEEK_API_KEY 环境变量后运行 `chaos-x-code agent`（跨平台无头终端模式）；\n" +
    "  - 桌面工作台：请在 Windows 10 1809+ (x64) 机器上安装。"
  );
}

function cacheRoot(release) {
  const dirName = (release && release.cacheDirName) || "ChaosXCode";
  let base;
  if (process.platform === "win32") {
    base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  } else if (process.platform === "darwin") {
    base = path.join(os.homedir(), "Library", "Application Support");
  } else {
    base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  }
  return path.join(base, dirName, "bin");
}

function versionDir(release) {
  return path.join(cacheRoot(release), "v" + release.version);
}

function binaryPath(release) {
  return path.join(versionDir(release), release.exeName || "chaos-x-code.exe");
}

function installMetaPath(release) {
  return path.join(versionDir(release), "install.json");
}

/** 判断缓存是否可用：exe 存在且安装记录的 sha256 与发布清单一致。 */
function inspectCache(release) {
  const exe = binaryPath(release);
  const metaPath = installMetaPath(release);
  const exists = fs.existsSync(exe);
  let meta = null;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch (_) {
    meta = null;
  }
  const expected = release.zipSha256 || "";
  const shaMatch = Boolean(meta && meta.zipSha256 && expected && meta.zipSha256 === expected);
  const size = exists ? fs.statSync(exe).size : 0;
  return {
    exePath: exe,
    dir: versionDir(release),
    exists: exists && size > 0,
    meta,
    shaMatch,
    usable: exists && size > 0 && shaMatch,
  };
}

module.exports = {
  detectPlatform,
  unsupportedMessage,
  cacheRoot,
  versionDir,
  binaryPath,
  installMetaPath,
  inspectCache,
};
