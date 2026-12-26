"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { fileURLToPath } = require("url");

const platform = require("./platform");
const { verifyFileSha256, formatSize } = require("./verify");

/** 计算绿色版 zip 的候选下载地址（按优先级）。 */
function candidateUrls(release) {
  const urls = [];
  const envUrl = (process.env.CHAOS_X_CODE_DOWNLOAD_URL || "").trim();
  if (envUrl) urls.push(envUrl);

  if (release.zipUrl) urls.push(release.zipUrl);

  if (release.cdnBase) {
    const base = String(release.cdnBase).replace(/\/+$/, "");
    urls.push(base + "/v" + release.version + "/" + release.zipName);
  }

  if (release.githubOwner) {
    urls.push(
      "https://github.com/" +
        release.githubOwner +
        "/" +
        release.githubRepo +
        "/releases/download/v" +
        release.version +
        "/" +
        release.zipName
    );
  }
  return Array.from(new Set(urls));
}

function windowsTar() {
  const root = process.env.SystemRoot || "C:\\Windows";
  const tar = path.join(root, "System32", "tar.exe");
  return fs.existsSync(tar) ? tar : "tar.exe";
}

function run(cmd, args) {
  return spawnSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true });
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/** 解压 zip 到 destDir（优先使用系统自带 tar，其次 PowerShell / unzip）。 */
function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const attempts = [];

  if (process.platform === "win32") {
    attempts.push({
      name: "tar.exe",
      cmd: windowsTar(),
      args: ["-xf", zipPath, "-C", destDir],
    });
    attempts.push({
      name: "Expand-Archive",
      cmd: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Expand-Archive -LiteralPath " + psQuote(zipPath) + " -DestinationPath " + psQuote(destDir) + " -Force",
      ],
    });
  } else {
    attempts.push({ name: "unzip", cmd: "unzip", args: ["-o", "-q", zipPath, "-d", destDir] });
    attempts.push({ name: "python3 -m zipfile", cmd: "python3", args: ["-m", "zipfile", "-e", zipPath, destDir] });
  }

  const failures = [];
  for (const attempt of attempts) {
    const result = run(attempt.cmd, attempt.args);
    if (!result.error && result.status === 0) return attempt.name;
    const detail = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 300);
    failures.push(attempt.name + ": " + (detail || "exit " + result.status));
  }
  throw new Error("解压绿色版失败（已尝试 " + failures.length + " 种方式）：\n  - " + failures.join("\n  - "));
}

/** 下载任意 http(s) 或 file:// 地址到本地文件，跟随最多 5 次重定向。 */
function downloadToFile(url, dest, options) {
  const opts = options || {};
  if (url.startsWith("file://")) {
    const src = fileURLToPath(url);
    fs.copyFileSync(src, dest);
    const size = fs.statSync(dest).size;
    if (opts.onProgress) opts.onProgress({ received: size, total: size, percent: 100 });
    return Promise.resolve();
  }

  const http = require("http");
  const https = require("https");
  let redirects = 0;

  return new Promise((resolve, reject) => {
    const start = (currentUrl) => {
      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch (_) {
        reject(new Error("下载地址格式无效：" + currentUrl));
        return;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        reject(new Error("不支持的下载协议：" + parsed.protocol));
        return;
      }
      const client = parsed.protocol === "https:" ? https : http;
      const req = client.get(
        parsed,
        {
          headers: {
            "User-Agent": "chaos-x-code-cli/" + (opts.version || "0.1.11"),
            Accept: "application/octet-stream, */*",
          },
          timeout: 45000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            redirects += 1;
            if (redirects > 5) {
              reject(new Error("重定向次数过多，下载中止"));
              return;
            }
            start(new URL(res.headers.location, currentUrl).toString());
            return;
          }
          if (status !== 200) {
            res.resume();
            const hint =
              status === 404
                ? "（文件不存在或尚未上传到下载源）"
                : status === 403
                  ? "（对象存储未开启公共读或签名已过期）"
                  : "";
            reject(new Error("下载失败：HTTP " + status + hint));
            return;
          }
          const total = Number(res.headers["content-length"] || 0);
          let received = 0;
          let lastTick = 0;
          const out = fs.createWriteStream(dest);
          res.on("data", (chunk) => {
            received += chunk.length;
            const now = Date.now();
            if (opts.onProgress && (now - lastTick > 200 || received === total)) {
              lastTick = now;
              const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
              opts.onProgress({ received, total, percent });
            }
          });
          res.on("error", (err) => {
            out.destroy();
            reject(new Error("下载中断：" + err.message));
          });
          res.pipe(out);
          out.on("error", (err) => reject(new Error("写入临时文件失败：" + err.message)));
          out.on("finish", () => {
            out.close(() => resolve());
          });
        }
      );
      req.on("timeout", () => {
        req.destroy(new Error("连接下载源超时（45 秒无响应）"));
      });
      req.on("error", (err) => reject(new Error("无法连接下载源：" + err.message)));
    };
    start(url);
  });
}

function rmQuiet(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}

/**
 * 在解压目录中定位主程序：支持绿色版 zip 直接平铺，或带一层/两层顶层目录
 * （发布脚本生成的 zip 顶层目录为 ChaosXCode-windows-x64/）。
 */
function locateExtractedExe(rootDir, exeName) {
  const direct = path.join(rootDir, exeName);
  if (fs.existsSync(direct)) return direct;
  let dirs = [];
  try {
    dirs = fs.readdirSync(rootDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return "";
  }
  for (const d of dirs) {
    const nested = path.join(rootDir, d.name, exeName);
    if (fs.existsSync(nested)) return nested;
  }
  for (const d of dirs) {
    let subDirs = [];
    try {
      subDirs = fs.readdirSync(path.join(rootDir, d.name), { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      continue;
    }
    for (const s of subDirs) {
      const deeper = path.join(rootDir, d.name, s.name, exeName);
      if (fs.existsSync(deeper)) return deeper;
    }
  }
  return "";
}

/**
 * 确保绿色版已就绪：缓存优先 → 下载 zip → SHA-256 校验 → 解压 → 写安装记录。
 * 返回 { exePath, fromCache, versionDir, sha256, url }。
 */
async function ensureBinary(release, options) {
  const opts = options || {};
  const log = opts.log || (() => {});
  const info = platform.detectPlatform();

  if (!info.supported && !opts.allowUnsupportedForTest) {
    const err = new Error(platform.unsupportedMessage(info));
    err.code = "UNSUPPORTED_PLATFORM";
    throw err;
  }

  const cached = platform.inspectCache(release);
  if (cached.usable && !opts.force) {
    log("使用本地缓存：" + cached.exePath);
    return {
      exePath: cached.exePath,
      fromCache: true,
      versionDir: cached.dir,
      sha256: cached.meta.zipSha256,
      url: cached.meta.sourceUrl || "",
    };
  }

  const urls = candidateUrls(release);
  if (urls.length === 0) {
    throw new Error(
      "发布清单未配置下载地址。\n" +
        "请在 packages/cli/release.json 填写 zipUrl / cdnBase / githubOwner，\n" +
        "或通过环境变量 CHAOS_X_CODE_DOWNLOAD_URL 指定绿色版 zip 地址后重试。"
    );
  }
  const expectedSha = String(release.zipSha256 || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
    throw new Error(
      "发布清单缺少有效的 zipSha256，出于安全考虑拒绝安装未校验的二进制。\n" +
        "请先在 packages/cli/release.json 回填 SHA-256（打包脚本会自动回填）。"
    );
  }

  const tmpZip = path.join(os.tmpdir(), "chaos-x-code-" + release.version + "-" + process.pid + "-" + Date.now() + ".zip");
  let url = "";
  let lastError = null;
  for (const candidate of urls) {
    log("下载绿色版：" + candidate);
    try {
      let lastPercent = -1;
      await downloadToFile(candidate, tmpZip, {
        version: release.version,
        onProgress: (p) => {
          if (!opts.onProgress) return;
          if (p.percent !== lastPercent) {
            lastPercent = p.percent;
            opts.onProgress(p);
          }
        },
      });
      url = candidate;
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      rmQuiet(tmpZip);
      log("下载源不可用：" + err.message);
    }
  }
  if (lastError) throw lastError;
  if (!url) throw new Error("所有下载源均不可用");

  const stat = fs.statSync(tmpZip);
  log("下载完成：" + formatSize(stat.size) + "，正在校验 SHA-256…");
  const verified = await verifyFileSha256(tmpZip, expectedSha);
  if (!verified.ok) {
    rmQuiet(tmpZip);
    throw new Error(
      "SHA-256 校验失败，已中止安装并删除临时文件。\n  期望：" + verified.expected + "\n  实际：" + verified.actual
    );
  }

  const finalDir = platform.versionDir(release);
  const stagingDir = finalDir + ".staging-" + process.pid;
  rmQuiet(stagingDir);
  try {
    const extractor = extractZip(tmpZip, stagingDir);
    log("已解压（" + extractor + "），正在写入安装目录…");
    const exeName = release.exeName || "chaos-x-code.exe";
    const extractedExe = locateExtractedExe(stagingDir, exeName);
    if (!extractedExe) {
      throw new Error("压缩包内容不完整：未找到 " + exeName);
    }
    // 把主程序所在目录（含 WebView2Loader.dll 等同级文件）作为安装目录，去掉 zip 顶层目录
    const sourceDir = path.dirname(extractedExe);
    rmQuiet(finalDir);
    fs.mkdirSync(path.dirname(finalDir), { recursive: true });
    fs.renameSync(sourceDir, finalDir);
    const meta = {
      version: release.version,
      zipSha256: expectedSha,
      zipSize: stat.size,
      sourceUrl: url,
      installedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(finalDir, "install.json"), JSON.stringify(meta, null, 2));
  } finally {
    rmQuiet(stagingDir);
    rmQuiet(tmpZip);
  }

  const exePath = path.join(finalDir, release.exeName || "chaos-x-code.exe");
  return { exePath, fromCache: false, versionDir: finalDir, sha256: expectedSha, url };
}

module.exports = { candidateUrls, extractZip, downloadToFile, ensureBinary };
