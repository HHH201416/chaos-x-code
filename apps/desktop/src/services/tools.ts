// OpenAI-style tool definitions exposed to the model, plus helpers shared by the UI.

export const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file inside the current workspace. Path is relative to the workspace root.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Workspace-relative file path" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and directories inside the workspace (ignores node_modules, .git, target, dist, build, .chaos).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative directory, default is workspace root" },
          depth: { type: "integer", description: "Recursion depth (1-4), default 2" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "Search text across workspace files. Returns matching file paths with line numbers and text.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Text to search for (case-insensitive)" },
          path: { type: "string", description: "Optional workspace-relative subdirectory" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a workspace file with full content. Requires human approval before it is applied.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path" },
          content: { type: "string", description: "Full new file content" },
          summary: { type: "string", description: "One-line description of the change" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_patch",
      description: "Replace an exact snippet inside a workspace file. old_string must match exactly once unless replace_all is true. Requires human approval.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path" },
          old_string: { type: "string", description: "Exact existing text to replace" },
          new_string: { type: "string", description: "Replacement text" },
          replace_all: { type: "boolean", description: "Replace every occurrence" },
          summary: { type: "string", description: "One-line description of the change" },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the workspace and return stdout/stderr. Requires human approval unless the command matches the whitelist.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Command line to execute via cmd.exe /C" },
          cwd: { type: "string", description: "Optional workspace-relative working directory" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "git_status",
      description: "Show git branch and working tree status for the workspace.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "git_diff",
      description: "Show git diff for the workspace or a specific file.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Optional workspace-relative file path" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "rollback",
      description: "Restore a file to a previous checkpoint created by write_file/apply_patch.",
      parameters: {
        type: "object",
        properties: { checkpoint_id: { type: "string", description: "Checkpoint id returned by a previous modification" } },
        required: ["checkpoint_id"],
      },
    },
  },
];

export const MUTATING_TOOLS = new Set(["write_file", "apply_patch", "run_command"]);
export const READONLY_TOOLS = new Set(["read_file", "list_files", "search_code", "git_status", "git_diff"]);

export const TOOL_LABELS: Record<string, { label: string; verb: string }> = {
  read_file: { label: "读取文件", verb: "read_file" },
  list_files: { label: "列出文件", verb: "list_files" },
  search_code: { label: "搜索代码", verb: "search_code" },
  write_file: { label: "写入文件", verb: "write_file" },
  apply_patch: { label: "修改文件", verb: "apply_patch" },
  run_command: { label: "执行命令", verb: "run_command" },
  git_status: { label: "Git 状态", verb: "git_status" },
  git_diff: { label: "Git 差异", verb: "git_diff" },
  rollback: { label: "回滚检查点", verb: "rollback" },
};

/** Tools exposed to the model for a given chat mode. Ask / Plan are strictly read-only. */
export function toolsForMode(chatMode: string): typeof AGENT_TOOLS {
  if (chatMode === "ask" || chatMode === "plan") {
    return AGENT_TOOLS.filter((t) => READONLY_TOOLS.has(t.function.name));
  }
  return AGENT_TOOLS;
}

const MODE_PROMPTS: Record<string, { label: string; desc: string; extra: string }> = {
  ask: {
    label: "Ask 模式（只读问答）",
    desc: "只能调用只读工具（read_file / list_files / search_code / git_status / git_diff），禁止修改任何文件或执行命令。",
    extra: "直接、准确地回答用户的问题；如需查阅代码请调用只读工具。若用户要求修改文件，请说明切换到 Build 模式后即可执行。",
  },
  build: {
    label: "Build 模式（编码构建）",
    desc: "可调用全部工具；写入文件、修改文件与执行命令必须经用户人工审批后才会生效。",
    extra: "按需读取代码、提出并直接实施修改；修改前确保已充分理解现有实现。",
  },
  plan: {
    label: "Plan 模式（先规划不改文件）",
    desc: "只读调研，只能调用只读工具；禁止修改文件或执行命令。",
    extra: "先调研必要上下文，然后输出结构清晰的分步实施计划（目标、涉及文件、每一步改动、风险与验证方式），不要直接改代码。",
  },
  goal: {
    label: "Goal 模式（自主多步执行）",
    desc: "围绕用户目标自主多步执行，可持续调用工具直到目标完成；关键写入与命令仍需用户审批。",
    extra: "自主拆解目标并持续推进：先调研，再修改，再验证；遇到失败自行分析并修正；不要中途停下等待确认，直到目标达成或确实需要用户决策。",
  },
};

export function buildSystemPrompt(opts: {
  workspacePath: string | null;
  mode: string;
  platform: string;
  approvalMode: string;
  chatMode?: string;
}): string {
  const ws = opts.workspacePath || "(未选择工作区)";
  const cm = MODE_PROMPTS[opts.chatMode || "build"] || MODE_PROMPTS.build;
  return [
    "你是 Chaos X Code 内置的本地编程 Agent，运行在用户的 Windows 桌面上。",
    `当前工作区：${ws}`,
    `运行平台：${opts.platform}`,
    `当前对话模式：${cm.label} —— ${cm.desc}`,
    "",
    "工作准则：",
    "1. 先使用 read_file / list_files / search_code 了解真实代码，不要臆测不存在的文件或 API。",
    "2. 修改代码使用 apply_patch（精确替换）或 write_file（整文件写入）；每次修改都会生成 Diff 并由用户审批后才会落盘。",
    "3. 需要验证时使用 run_command 执行构建、测试或检查命令。",
    "4. 工具返回错误时，分析原因并修正后再继续；不要重复相同的失败调用。",
    "5. 路径一律使用相对于工作区的路径（例如 src/main.ts），禁止访问工作区之外的文件。",
    "6. 回答使用简体中文，简洁、直接、可执行；涉及代码时使用 Markdown 代码块并标注语言。",
    "7. 不要声称已经完成尚未通过工具执行的事情。",
    `8. 当前模式要求：${cm.extra}`,
  ].join("\n");
}
