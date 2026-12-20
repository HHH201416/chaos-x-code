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

export function buildSystemPrompt(opts: {
  workspacePath: string | null;
  mode: string;
  platform: string;
  approvalMode: string;
}): string {
  const ws = opts.workspacePath || "(未选择工作区)";
  const modeDesc =
    opts.approvalMode === "read-only"
      ? "只读模式：只能调用只读工具，任何写入或命令都会被拒绝。"
      : opts.approvalMode === "auto"
        ? "自动模式：工具调用会被自动批准执行，但仍会记录审计日志。"
        : "审批模式：写入文件、修改文件和运行命令需要用户人工审批后才生效。";
  return [
    "你是 Chaos X Code 内置的本地编程 Agent，运行在用户的 Windows 桌面上。",
    `当前工作区：${ws}`,
    `运行平台：${opts.platform}`,
    `当前操作模式：${opts.mode}（${modeDesc}）`,
    "",
    "工作准则：",
    "1. 先使用 read_file / list_files / search_code 了解真实代码，不要臆测不存在的文件或 API。",
    "2. 修改代码使用 apply_patch（精确替换）或 write_file（整文件写入）；每次修改都会生成 Diff 并由用户审批后才会落盘。",
    "3. 需要验证时使用 run_command 执行构建、测试或检查命令。",
    "4. 工具返回错误时，分析原因并修正后再继续；不要重复相同的失败调用。",
    "5. 路径一律使用相对于工作区的路径（例如 src/main.ts），禁止访问工作区之外的文件。",
    "6. 回答使用简体中文，简洁、直接、可执行；涉及代码时使用 Markdown 代码块并标注语言。",
    "7. 不要声称已经完成尚未通过工具执行的事情。",
  ].join("\n");
}
