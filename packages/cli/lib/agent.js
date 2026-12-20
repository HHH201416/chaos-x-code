"use strict";

/**
 * Chaos X Code —— 无头终端 Agent 模式（`chaos-x-code agent`）。
 *
 * 仅依赖 Node 18+ 内置模块：直接调用 DeepSeek 兼容的 /chat/completions 流式接口，
 * 在本机工作目录内执行只读工具，并在写文件 / 执行命令前请求人工批准。
 * 密钥只在当前进程内存中使用，来源可为环境变量、.env 或桌面端加密 vault。
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn, spawnSync } = require("child_process");

const config = require("./config");

const MAX_ROUNDS = 8;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOOL_OUTPUT = 12000;
const COMMAND_TIMEOUT_MS = 120000;

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  "dist",
  "build",
  "out",
  ".chaos",
  ".next",
  ".vite",
  "__pycache__",
  ".idea",
  ".vscode",
]);

/* --------------------------------- 工具定义 --------------------------------- */

const TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取工作区内文本文件内容。path 为相对工作区的路径。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "相对路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description: "列出工作区内的文件与目录（自动忽略 node_modules/.git/target/dist/build 等）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "起始相对目录，默认 ." },
          depth: { type: "integer", description: "递归深度 1-4，默认 2" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "在工作区文本文件中搜索关键字（不区分大小写），返回 文件:行号:内容。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键字" },
          path: { type: "string", description: "限定目录，默认 ." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "git_status",
      description: "查看当前工作区 git 状态（分支与变更文件）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "git_diff",
      description: "查看当前工作区未提交变更的 diff。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "限定路径，可选" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "写入或覆盖工作区内的文件（需要人工批准）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对路径" },
          content: { type: "string", description: "完整文件内容" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_patch",
      description: "对已有文件做精确字符串替换（需要人工批准）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对路径" },
          old_string: { type: "string", description: "要被替换的原文（必须唯一匹配）" },
          new_string: { type: "string", description: "替换后的文本" },
          replace_all: { type: "boolean", description: "是否替换全部匹配，默认 false" },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "在工作区执行终端命令并返回输出（需要人工批准）。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "要执行的命令" },
          cwd: { type: "string", description: "相对工作区的子目录，可选" },
        },
        required: ["command"],
      },
    },
  },
];

const TOOL_LABELS = {
  read_file: "读取文件",
  list_files: "列出文件",
  search_code: "搜索代码",
  git_status: "Git 状态",
  git_diff: "Git Diff",
  write_file: "写入文件",
  apply_patch: "修改文件",
  run_command: "运行命令",
};

function buildSystemPrompt(cwd) {
  return [
    "你是 Chaos X Code 的无头终端编码 Agent，运行在用户本机的命令行中。",
    "工作目录：" + cwd,
    "规则：",
    "1. 先使用工具了解真实情况，不要臆测文件内容或命令输出。",
    "2. 所有文件路径必须是工作区内的相对路径，禁止使用绝对路径或 .. 越界。",
    "3. write_file / apply_patch / run_command 会请求用户批准，被拒绝时请解释并给出替代方案。",
    "4. 回复使用简洁的中文，必要时给出 Markdown 代码块；不要输出多余的寒暄。",
    "5. 完成后用要点总结你做了哪些修改以及下一步建议。",
  ].join("\n");
}

/* --------------------------------- 通用辅助 --------------------------------- */

function makeColors(disabled) {
  const wrap = (code) => (text) => (disabled ? String(text) : "\u001b[" + code + "m" + text + "\u001b[0m");
  return {
    bold: wrap("1"),
    dim: wrap("2"),
    red: wrap("31"),
    green: wrap("32"),
    yellow: wrap("33"),
    blue: wrap("34"),
    cyan: wrap("36"),
  };
}

function truncate(text, max) {
  const s = String(text || "");
  if (s.length <= max) return s;
  return s.slice(0, max) + "\n…（已截断，共 " + s.length + " 字符）";
}

function countLines(text) {
  if (!text) return 0;
  return String(text).split(/\r?\n/).length;
}

function resolveInside(root, rel) {
  const input = String(rel || ".").trim();
  if (path.isAbsolute(input) || /^[A-Za-z]:/.test(input)) {
    throw new Error("只接受工作区内的相对路径：" + input);
  }
  const target = path.resolve(root, input);
  const relCheck = path.relative(root, target);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new Error("路径越界，已拒绝访问：" + input);
  }
  return target;
}

function redactSecrets(text, secrets) {
  let out = String(text || "");
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join("***");
  }
  return out.replace(/sk-[A-Za-z0-9_\-]{12,}/g, "sk-***").replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer ***");
}

/* --------------------------------- 工具实现 --------------------------------- */

function readTextFile(absPath) {
  const stat = fs.statSync(absPath);
  if (stat.isDirectory()) throw new Error("目标是目录而不是文件");
  if (stat.size > MAX_FILE_BYTES) throw new Error("文件过大（" + stat.size + " 字节），请使用 search_code 或 run_command 处理");
  const buf = fs.readFileSync(absPath);
  if (buf.includes(0)) throw new Error("二进制文件不支持预览");
  return buf.toString("utf8");
}

function walkFiles(root, startDir, depthLimit, maxEntries, onFile, onDir) {
  let entries = 0;
  const visit = (dir, depth) => {
    if (entries >= maxEntries) return;
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (entries >= maxEntries) return;
      if (d.isSymbolicLink()) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue;
        entries += 1;
        if (onDir) onDir(full, depth + 1);
        if (depth + 1 < depthLimit) visit(full, depth + 1);
      } else if (d.isFile()) {
        entries += 1;
        if (onFile) onFile(full);
      }
    }
  };
  visit(startDir, 0);
  return entries;
}

const READ_TOOLS = {
  read_file(root, args) {
    const abs = resolveInside(root, args.path);
    const text = readTextFile(abs);
    return truncate(text, 60000);
  },
  list_files(root, args) {
    const abs = resolveInside(root, args.path || ".");
    const depth = Math.min(4, Math.max(1, Number(args.depth) || 2));
    const lines = [];
    walkFiles(
      root,
      abs,
      depth,
      200,
      (full) => lines.push(path.relative(root, full).replace(/\\/g, "/")),
      (full) => lines.push(path.relative(root, full).replace(/\\/g, "/") + "/")
    );
    return lines.length ? lines.join("\n") : "（空目录或没有可列出的文件）";
  },
  search_code(root, args) {
    const query = String(args.query || "").trim();
    if (!query) throw new Error("query 不能为空");
    const abs = resolveInside(root, args.path || ".");
    const lower = query.toLowerCase();
    const hits = [];
    walkFiles(root, abs, 6, 4000, (full) => {
      if (hits.length >= 40) return;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (_) {
        return;
      }
      if (stat.size > 512 * 1024) return;
      let text;
      try {
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) return;
        text = buf.toString("utf8");
      } catch (_) {
        return;
      }
      const rows = text.split(/\r?\n/);
      for (let i = 0; i < rows.length && hits.length < 40; i += 1) {
        if (rows[i].toLowerCase().includes(lower)) {
          hits.push(path.relative(root, full).replace(/\\/g, "/") + ":" + (i + 1) + ":" + rows[i].trim().slice(0, 200));
        }
      }
    });
    return hits.length ? hits.join("\n") : "未找到匹配项：" + query;
  },
  git_status(root) {
    return runGit(root, ["status", "--short", "--branch"]) || "（git 无输出）";
  },
  git_diff(root, args) {
    const gitArgs = ["diff", "--no-color"];
    if (args.path) gitArgs.push("--", String(args.path));
    const out = runGit(root, gitArgs);
    return out ? truncate(out, 20000) : "（没有未提交的 diff）";
  },
};

function runGit(root, args) {
  const r = spawnSync("git", ["-C", root].concat(args), { encoding: "utf8", windowsHide: true });
  if (r.error) return "无法执行 git：" + r.error.message;
  const text = ((r.stdout || "") + (r.stderr || "")).trim();
  return text;
}

/** 产生写操作的预览描述（供审批时展示）。 */
function describeMutation(name, root, args) {
  if (name === "write_file") {
    const abs = resolveInside(root, args.path);
    const existed = fs.existsSync(abs);
    const before = existed ? fs.readFileSync(abs, "utf8") : "";
    const content = String(args.content || "");
    return {
      title: (existed ? "覆盖文件" : "新建文件") + "：" + args.path,
      detail:
        "路径：" + args.path + "\n" +
        "大小：" + Buffer.byteLength(content, "utf8") + " 字节 / " + countLines(content) + " 行" +
        (existed ? "（原 " + countLines(before) + " 行）" : "（新文件）") + "\n" +
        previewSnippet(content),
      execute() {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
        return "已写入 " + args.path + "（" + countLines(content) + " 行）";
      },
    };
  }
  if (name === "apply_patch") {
    const abs = resolveInside(root, args.path);
    if (!fs.existsSync(abs)) throw new Error("文件不存在，无法修改：" + args.path);
    const before = fs.readFileSync(abs, "utf8");
    const oldStr = String(args.old_string || "");
    const newStr = String(args.new_string || "");
    if (!oldStr) throw new Error("old_string 不能为空");
    const parts = before.split(oldStr);
    const matches = parts.length - 1;
    if (matches === 0) throw new Error("未找到要替换的原文（old_string）");
    if (matches > 1 && !args.replace_all) throw new Error("old_string 匹配到 " + matches + " 处，请提供更多上下文或设置 replace_all");
    const after = args.replace_all ? parts.join(newStr) : before.replace(oldStr, () => newStr);
    return {
      title: "修改文件：" + args.path,
      detail:
        "路径：" + args.path + "\n替换：" + matches + " 处（" + countLines(oldStr) + " 行 → " + countLines(newStr) + " 行）\n" +
        "--- 原文 ---\n" + truncate(oldStr, 700) + "\n+++ 新文 +++\n" + truncate(newStr, 700),
      execute() {
        fs.writeFileSync(abs, after, "utf8");
        return "已修改 " + args.path + "（替换 " + matches + " 处，现共 " + countLines(after) + " 行）";
      },
    };
  }
  if (name === "run_command") {
    const command = String(args.command || "").trim();
    if (!command) throw new Error("command 不能为空");
    const cwd = resolveInside(root, args.cwd || ".");
    return {
      title: "运行命令",
      detail: "命令：" + command + "\n目录：" + cwd,
      execute() {
        return runShell(command, cwd);
      },
    };
  }
  throw new Error("未知工具：" + name);
}

function previewSnippet(content) {
  const text = String(content || "");
  const lines = text.split(/\r?\n/);
  const head = lines.slice(0, 14).map((l, i) => String(i + 1).padStart(3, " ") + " │ " + l);
  if (lines.length > 14) head.push("    │ … 其余 " + (lines.length - 14) + " 行");
  return head.join("\n");
}

function runShell(command, cwd) {
  const started = Date.now();
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const ms = Date.now() - started;
  let out = "";
  if (result.error) {
    return "命令执行失败：" + result.error.message + "（" + ms + "ms）";
  }
  out += result.stdout || "";
  if (result.stderr) out += (out && !out.endsWith("\n") ? "\n" : "") + result.stderr;
  const code = result.status === null ? "timeout/terminated" : result.status;
  return "(exit code: " + code + ", " + ms + "ms)\n" + truncate(out.trim() || "（无输出）", MAX_TOOL_OUTPUT);
}

/* --------------------------------- 流式请求 --------------------------------- */

async function streamChat(options) {
  const { baseUrl, apiKey, model, messages, onDelta, onReasoning, signal } = options;
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        model,
        messages,
        tools: TOOL_SCHEMAS,
        tool_choice: "auto",
        stream: true,
        temperature: 0.2,
      }),
      signal,
    });
  } catch (err) {
    const reason = err && err.cause && err.cause.message ? err.cause.message : err.message;
    throw new Error("无法连接模型服务（" + url + "）：" + reason);
  }

  if (!response.ok) {
    let body = "";
    try {
      body = await response.text();
    } catch (_) {
      body = "";
    }
    let detail = body.slice(0, 300);
    try {
      const parsed = JSON.parse(body);
      detail = (parsed.error && (parsed.error.message || parsed.error)) || detail;
    } catch (_) {
      /* keep raw */
    }
    const hints = {
      401: "API Key 无效或未授权，请检查 DEEPSEEK_API_KEY 或设置页中的密钥。",
      402: "账户余额不足，请前往 DeepSeek 开放平台充值。",
      404: "接口地址或模型不存在，请检查 Base URL 与模型名。",
      429: "请求过于频繁或达到限额，请稍后重试。",
    };
    const hint = hints[response.status] ? hints[response.status] + " " : "";
    throw new Error("模型服务返回 HTTP " + response.status + "：" + hint + String(detail || "").slice(0, 200));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let content = "";
  let reasoning = "";
  let finishReason = "";
  const toolCalls = [];
  let usage = null;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (_) {
      return;
    }
    if (payload.usage) usage = payload.usage;
    const choice = payload.choices && payload.choices[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || {};
    const think = delta.reasoning_content || delta.reasoning;
    if (think) {
      reasoning += think;
      if (onReasoning) onReasoning(think);
    }
    if (delta.content) {
      content += delta.content;
      if (onDelta) onDelta(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : toolCalls.length;
        if (!toolCalls[idx]) toolCalls[idx] = { id: "", type: "function", function: { name: "", arguments: "" } };
        const slot = toolCalls[idx];
        if (tc.id) slot.id = tc.id;
        if (tc.function) {
          if (tc.function.name) slot.function.name += tc.function.name;
          if (tc.function.arguments) slot.function.arguments += tc.function.arguments;
        }
      }
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      handleLine(line);
    }
  }
  if (buffer.trim()) handleLine(buffer);

  const calls = toolCalls.filter(Boolean).map((c) => ({
    id: c.id || "call_" + Math.random().toString(36).slice(2, 10),
    type: "function",
    function: { name: c.function.name, arguments: c.function.arguments || "{}" },
  }));

  return { content, reasoning, toolCalls: calls, finishReason, usage };
}

/* --------------------------------- 审批交互 --------------------------------- */

function createApprover(opts) {
  const { yes, interactive, colors, ask } = opts;
  let approveAll = Boolean(yes);
  return async function approve(toolName, preview) {
    if (approveAll) return true;
    console.log("");
    console.log(colors.yellow("┌─ 需要审批 · " + preview.title));
    String(preview.detail || "")
      .split(/\r?\n/)
      .forEach((line) => console.log(colors.yellow("│ ") + line));
    console.log(colors.yellow("└─"));
    if (!ask) {
      console.log(colors.dim("（非交互环境且未指定 --yes，已自动拒绝）"));
      return false;
    }
    for (;;) {
      const answer = (await ask("批准执行？[y]批准 / [n]拒绝 / [a]本次会话全部批准：")).trim().toLowerCase();
      if (answer === "y" || answer === "yes") return true;
      if (answer === "a" || answer === "all") {
        approveAll = true;
        return true;
      }
      if (answer === "n" || answer === "no" || answer === "") return false;
      console.log("请输入 y、n 或 a。");
    }
  };
}

/* --------------------------------- 主流程 --------------------------------- */

async function runAgent(argv, options) {
  const opts = options || {};
  const colors = makeColors(Boolean(opts.noColor) || !process.stdout.isTTY);
  const cwd = path.resolve(opts.cwd || process.cwd());
  const provider = (opts.provider || "deepseek").toLowerCase();
  if (provider !== "deepseek" && provider !== "codex") {
    console.error(colors.red("agent 模式目前仅支持 deepseek / codex 兼容接口，收到：" + provider));
    return 2;
  }

  const keyInfo = config.resolveProviderKey(provider, cwd);
  if (!keyInfo.value) {
    console.error(colors.red("未找到模型 API Key。可以通过以下任一方式配置（不需要本命令行参数）："));
    console.error("  1. 环境变量：set DEEPSEEK_API_KEY=sk-...");
    console.error("  2. 工作区 .env 文件：DEEPSEEK_API_KEY=sk-...");
    console.error("  3. 在桌面端「设置 → 密钥」中保存（写入加密 vault）后重试");
    return 2;
  }
  const baseUrl = opts.baseUrl || config.resolveProviderBase(provider, cwd);
  const model = opts.model || config.resolveProviderModel(provider, cwd);
  const secrets = [keyInfo.value];
  const safe = (text) => redactSecrets(text, secrets);

  console.log(colors.bold("Chaos X Code") + colors.dim(" · 无头终端 Agent"));
  console.log(colors.dim("Provider: " + provider + " · 模型: " + model + " · 接口: " + baseUrl));
  console.log(colors.dim("密钥来源: " + keyInfo.source + " · 工作目录: " + cwd));
  if (!opts.yes) console.log(colors.dim("写文件与执行命令前会请求你的批准；使用 --yes 可自动批准（谨慎）。"));
  console.log("");

  const messages = [{ role: "system", content: buildSystemPrompt(cwd) }];
  let askFn = opts.ask || null;
  let rl = null;

  // 需要人工输入时复用同一个 readline 实例（审批与交互输入共用）
  const ensureAsk = () => {
    if (!askFn && process.stdin.isTTY && process.stdout.isTTY) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      askFn = (q) => new Promise((resolve) => rl.question(q, resolve));
    }
    return askFn;
  };
  const ask = ensureAsk();
  const approve = createApprover({ yes: Boolean(opts.yes), interactive: Boolean(ask), colors, ask });

  const runTurn = async (userText) => {
    messages.push({ role: "user", content: userText });
    let round = 0;
    while (round < MAX_ROUNDS) {
      round += 1;
      process.stdout.write(colors.cyan("● ") + colors.bold("Chaos Agent") + "\n");
      let printed = false;
      let reasoningShown = false;
      let result;
      try {
        result = await streamChat({
          baseUrl,
          apiKey: keyInfo.value,
          model,
          messages,
          onDelta: (delta) => {
            if (!printed) {
              printed = true;
              if (reasoningShown) process.stdout.write("\n");
            }
            process.stdout.write(delta);
          },
          onReasoning: (delta) => {
            if (opts.showReasoning) {
              reasoningShown = true;
              process.stdout.write(colors.dim(delta));
            }
          },
        });
      } catch (err) {
        if (printed) process.stdout.write("\n");
        console.error(colors.red("请求失败：" + safe(err.message)));
        return false;
      }
      if (printed) process.stdout.write("\n");
      if (reasoningShown && !printed) process.stdout.write("\n");

      const assistantMsg = {
        role: "assistant",
        content: result.content || "",
      };
      if (result.toolCalls.length) assistantMsg.tool_calls = result.toolCalls;
      messages.push(assistantMsg);

      if (!result.toolCalls.length) {
        // 最终答复
        console.log("");
        return true;
      }

      for (const call of result.toolCalls) {
        const name = call.function.name;
        let args = {};
        let parseError = "";
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch (_) {
          parseError = "工具参数不是合法 JSON：" + String(call.function.arguments).slice(0, 200);
        }
        const label = TOOL_LABELS[name] || name;
        let output = "";
        let ok = true;
        if (parseError) {
          ok = false;
          output = parseError;
        } else if (READ_TOOLS[name]) {
          console.log(colors.dim("  ↳ " + label + " " + summarizeArgs(name, args)));
          try {
            output = await Promise.resolve(READ_TOOLS[name](cwd, args));
          } catch (err) {
            ok = false;
            output = "工具执行失败：" + err.message;
          }
        } else if (name === "write_file" || name === "apply_patch" || name === "run_command") {
          try {
            const preview = describeMutation(name, cwd, args);
            const approved = await approve(name, preview);
            if (!approved) {
              ok = false;
              output = "用户拒绝执行该操作。请说明原因或提供替代方案，不要假设操作已执行。";
              console.log(colors.red("  ✗ 已拒绝：" + preview.title));
            } else {
              output = preview.execute();
              console.log(colors.green("  ✓ " + preview.title + " → " + String(output).split(/\r?\n/)[0]));
            }
          } catch (err) {
            ok = false;
            output = "工具执行失败：" + err.message;
          }
        } else {
          ok = false;
          output = "未知工具：" + name;
        }

        const safeOut = safe(truncate(String(output), MAX_TOOL_OUTPUT));
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: ok ? safeOut : "ERROR: " + safeOut,
        });
      }
    }
    console.log(colors.yellow("已达到单轮最大工具调用次数（" + MAX_ROUNDS + "），停止执行。"));
    return true;
  };

  let finalCode = 0;
  try {
    if (argv && argv.length) {
      const ok = await runTurn(argv.join(" "));
      if (!ok) finalCode = 1;
    } else if (process.stdin.isTTY && ask) {
      // 交互式 REPL
      console.log(colors.dim("交互模式：直接输入任务，/clear 清空上下文，/exit 退出。"));
      for (;;) {
        const input = (await ask(colors.cyan("› "))).trim();
        if (!input) continue;
        if (input === "/exit" || input === "/quit" || input === "exit") break;
        if (input === "/clear") {
          messages.length = 1;
          console.log(colors.dim("已清空对话上下文。"));
          continue;
        }
        if (input === "/help") {
          console.log("  /clear  清空上下文\n  /exit   退出\n  其余输入将作为任务发送给 Agent");
          continue;
        }
        await runTurn(input);
        console.log("");
      }
    } else {
      console.error(colors.red("未提供提示词。用法：chaos-x-code agent \"你的任务描述\""));
      finalCode = 2;
    }
  } finally {
    if (rl) rl.close();
  }
  return finalCode;
}

function summarizeArgs(name, args) {
  if (name === "read_file" || name === "write_file" || name === "apply_patch") return String(args.path || "");
  if (name === "list_files") return String(args.path || ".");
  if (name === "search_code") return "\"" + String(args.query || "") + "\"";
  return "";
}

module.exports = { runAgent };
