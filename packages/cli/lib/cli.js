"use strict";

const fs = require("fs");
const path = require("path");
const pkg = require("../package.json");
const config = require("./config");
const platform = require("./platform");
const { candidateUrls, ensureBinary } = require("./download");
const { formatSize } = require("./verify");
const { launchGui } = require("./launch");

function makeColors(disabled) {
  const wrap = (code) => (text) => (disabled ? String(text) : "\u001b[" + code + "m" + text + "\u001b[0m");
  return { bold: wrap("1"), dim: wrap("2"), red: wrap("31"), green: wrap("32"), yellow: wrap("33"), cyan: wrap("36") };
}

function helpText(colors, release) {
  const c = colors;
  const bin = release.npmPackage || "chaos-x-code";
  return [
    c.bold("Chaos X Code") + " v" + pkg.version + c.dim(" · Windows 桌面 AI 编程工作台与终端 Agent"),
    "",
    c.cyan("用法"),
    "  " + bin + " [gui] [选项]            启动桌面工作台（首次运行自动下载并校验绿色版）",
    "  " + bin + " agent [提示词...] [选项]   以无头模式在终端中运行编码 Agent",
    "  " + bin + " --check [--download]      检查平台、缓存、下载源与密钥配置",
    "  " + bin + " --version                 显示版本号",
    "  " + bin + " --help                    显示本帮助",
    "",
    c.cyan("gui / 通用选项"),
    "  --force-download          忽略本地缓存，重新下载并校验绿色版",
    "  --dry-run                 只打印将要启动的程序路径，不真正启动 GUI",
    "  --check                   仅检查环境（可与 --download 组合先下载并校验）",
    "  --download                与 --check 搭配：执行下载 + SHA-256 校验 + 解压",
    "  --no-color                关闭彩色输出",
    "",
    c.cyan("agent 选项"),
    "  --dir <路径>              指定 Agent 的工作目录（默认当前目录）",
    "  --provider <id>           模型提供方：deepseek（默认）或 codex 兼容接口",
    "  --model <名称>            指定模型（默认读取 DEEPSEEK_MODEL 或 deepseek-chat）",
    "  --yes, -y                 自动批准写文件与执行命令（危险，仅用于受控环境）",
    "  --show-reasoning          显示推理模型的思考过程（deepseek-reasoner）",
    "  不传提示词且处于交互终端时，进入多轮对话模式（/clear 清空上下文，/exit 退出）",
    "",
    c.cyan("环境变量"),
    "  DEEPSEEK_API_KEY          模型密钥（也可写入 .env 或在桌面端设置页保存到加密 vault）",
    "  DEEPSEEK_BASE_URL         接口地址（默认 https://api.deepseek.com/v1）",
    "  DEEPSEEK_MODEL            默认模型（默认 deepseek-chat）",
    "  CHAOS_X_CODE_DOWNLOAD_URL 覆盖绿色版 zip 下载地址（便于内网 / 镜像 / 本地验收）",
    "  CHAOS_X_CODE_DRY_RUN=1    等同于 --dry-run",
    "",
    c.cyan("示例"),
    "  " + bin + "                                 启动桌面工作台",
    "  " + bin + " --check --download                预下载并校验绿色版",
    "  " + bin + " agent \"解释这个项目的目录结构\"    单次任务",
    "  " + bin + " agent                             交互式终端会话",
    "",
    c.dim("发布版本 v" + release.version + " · 绿色版 " + release.zipName + " · 仅支持 Windows x64（agent 模式跨平台可用）"),
  ].join("\n");
}

function parseArgs(argv) {
  const out = {
    command: "",
    rest: [],
    flags: {
      help: false,
      version: false,
      check: false,
      download: false,
      forceDownload: false,
      dryRun: false,
      yes: false,
      noColor: false,
      showReasoning: false,
    },
    dir: "",
    model: "",
    provider: "",
    baseUrl: "",
    prompt: [],
  };

  let i = 0;
  // 第一个参数为子命令
  if (argv.length && !argv[0].startsWith("-")) {
    const first = argv[0].toLowerCase();
    if (first === "gui" || first === "agent" || first === "help") {
      out.command = first;
      i = 1;
    } else {
      out.command = "unknown";
      out.rest = argv;
      return out;
    }
  }
  if (!out.command) out.command = "gui";

  const needValue = (flag) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new Error("选项 " + flag + " 需要一个值");
    }
    i += 1;
    return value;
  };

  for (; i < argv.length; i += 1) {
    const token = argv[i];
    switch (token) {
      case "-h":
      case "--help":
        out.flags.help = true;
        break;
      case "-v":
      case "--version":
        out.flags.version = true;
        break;
      case "--check":
        out.flags.check = true;
        break;
      case "--download":
        out.flags.download = true;
        break;
      case "--force-download":
        out.flags.forceDownload = true;
        break;
      case "--dry-run":
        out.flags.dryRun = true;
        break;
      case "-y":
      case "--yes":
        out.flags.yes = true;
        break;
      case "--no-color":
        out.flags.noColor = true;
        break;
      case "--show-reasoning":
        out.flags.showReasoning = true;
        break;
      case "--dir":
      case "--cwd":
        out.dir = needValue(token);
        break;
      case "--model":
        out.model = needValue(token);
        break;
      case "--provider":
        out.provider = needValue(token);
        break;
      case "--base-url":
        out.baseUrl = needValue(token);
        break;
      default:
        if (out.command === "agent" && !token.startsWith("-")) {
          out.prompt.push(token);
        } else if (token.startsWith("-")) {
          throw new Error("未知选项：" + token);
        } else if (out.command === "gui") {
          throw new Error("未知参数：" + token);
        } else {
          out.prompt.push(token);
        }
    }
  }
  return out;
}

function makeProgressPrinter(colors) {
  let lastMilestone = -1;
  const isTty = Boolean(process.stdout.isTTY);
  return (p) => {
    if (isTty) {
      const size = p.total > 0 ? " " + formatSize(p.received) + " / " + formatSize(p.total) : " " + formatSize(p.received);
      process.stdout.write("\r  下载进度 " + String(p.percent).padStart(3, " ") + "%" + size + "   ");
    } else {
      const milestone = Math.floor(p.percent / 25) * 25;
      if (milestone > lastMilestone) {
        lastMilestone = milestone;
        console.log("  下载进度 " + milestone + "%");
      }
    }
  };
}

function finishProgress() {
  if (process.stdout.isTTY) process.stdout.write("\r" + " ".repeat(60) + "\r");
}

async function runCheck(args, release, colors) {
  const info = platform.detectPlatform();
  const cached = platform.inspectCache(release);
  const urls = candidateUrls(release);
  const keyInfo = config.resolveProviderKey("deepseek", process.cwd());

  console.log(colors.bold("Chaos X Code 环境检查"));
  console.log("  CLI 版本        : " + pkg.version + "（npm 包 " + pkg.name + "）");
  console.log("  Node.js         : " + process.version + "（" + info.label + "，" + (info.supported ? "支持桌面工作台" : "不支持桌面工作台") + "）");
  console.log("  发布版本        : v" + release.version);
  console.log("  绿色版          : " + release.zipName + (release.zipSize ? "（" + formatSize(release.zipSize) + "）" : "（大小未登记）"));
  console.log("  SHA-256         : " + (release.zipSha256 || colors.yellow("未回填")));
  console.log("  下载地址        : " + (urls.length ? urls[0] : colors.yellow("未配置（见 release.json）")));
  if (urls.length > 1) console.log("  备用地址        : " + urls.slice(1).join(" , "));
  console.log("  缓存目录        : " + platform.cacheRoot(release));
  console.log(
    "  本地缓存        : " +
      (cached.usable
        ? colors.green("可用") + " → " + cached.exePath
        : cached.exists
          ? colors.yellow("存在但校验记录不匹配，将重新下载")
          : "未安装（首次运行 gui 时自动下载）")
  );
  console.log(
    "  DeepSeek 密钥   : " +
      (keyInfo.value ? colors.green("已配置") + "（来源 " + keyInfo.source + "，值不回显）" : colors.yellow("未配置（CLI agent 模式需要；桌面端 v0.1.2+ 内置默认 API，可免配置使用）"))
  );
  console.log("  agent 模式      : 可用（跨平台，需要上述密钥）");

  if (!info.supported) {
    console.log("");
    console.log(colors.yellow(platform.unsupportedMessage(info)));
  }

  let ok = info.supported;
  if (!release.zipSha256 || !/^[a-f0-9]{64}$/i.test(release.zipSha256)) {
    console.log(colors.yellow("  提示            : release.json 尚未回填 zipSha256，gui 首次下载会被拒绝。"));
    ok = false;
  }

  if (args.flags.download) {
    console.log("");
    try {
      const result = await ensureBinary(release, {
        force: args.flags.forceDownload,
        log: (m) => console.log("  " + m),
        onProgress: makeProgressPrinter(colors),
      });
      finishProgress();
      console.log(colors.green("  ✓ 绿色版已就绪：" + result.exePath + (result.fromCache ? "（缓存命中）" : "（已下载并校验）")));
      ok = true;
    } catch (err) {
      finishProgress();
      console.log(colors.red("  ✗ 准备绿色版失败：" + err.message));
      ok = false;
    }
  }
  return ok ? 0 : 1;
}

async function runGui(args, release, colors) {
  if (!platform.detectPlatform().supported) {
    console.error(colors.red(platform.unsupportedMessage(platform.detectPlatform())));
    return 1;
  }
  const log = (msg) => console.log(colors.dim("· ") + msg);
  let binary;
  try {
    binary = await ensureBinary(release, {
      force: args.flags.forceDownload,
      log,
      onProgress: makeProgressPrinter(colors),
    });
    finishProgress();
  } catch (err) {
    finishProgress();
    console.error(colors.red("准备绿色版失败：" + err.message));
    return 1;
  }
  try {
    const launched = launchGui(binary.exePath, [], { dryRun: args.flags.dryRun, cwd: process.cwd() });
    if (launched.dryRun) {
      console.log("（dry-run）将启动：" + launched.command);
    } else {
      console.log(colors.green("✓ 已启动 Chaos X Code 桌面工作台") + colors.dim("（进程 " + launched.pid + "）"));
    }
    return 0;
  } catch (err) {
    console.error(colors.red("启动桌面工作台失败：" + err.message));
    return 1;
  }
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error("\u001b[31m" + err.message + "\u001b[0m");
    console.error("运行 chaos-x-code --help 查看用法。");
    return 2;
  }

  const colors = makeColors(args.flags.noColor || !process.stdout.isTTY);
  const release = config.loadRelease();

  if (args.command === "unknown") {
    console.error(colors.red("未知命令：" + args.rest.join(" ")));
    console.error("运行 chaos-x-code --help 查看可用命令。");
    return 2;
  }
  if (args.command === "help" || (args.flags.help && args.command !== "agent")) {
    console.log(helpText(colors, release));
    return 0;
  }
  if (args.flags.version) {
    console.log("chaos-x-code " + pkg.version + "（发布版本 v" + release.version + "）");
    return 0;
  }

  if (args.command === "agent") {
    if (args.flags.help) {
      console.log(helpText(colors, release));
      return 0;
    }
    const { runAgent } = require("./agent");
    return runAgent(args.prompt, {
      cwd: args.dir || process.cwd(),
      model: args.model,
      provider: args.provider,
      baseUrl: args.baseUrl,
      yes: args.flags.yes,
      noColor: args.flags.noColor || !process.stdout.isTTY,
      showReasoning: args.flags.showReasoning,
    });
  }

  // gui 模式
  if (args.flags.help) {
    console.log(helpText(colors, release));
    return 0;
  }
  if (args.flags.check) {
    return runCheck(args, release, colors);
  }
  return runGui(args, release, colors);
}

module.exports = { main, parseArgs, helpText };
