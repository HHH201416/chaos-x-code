// OpenAI-style tool definitions exposed to the model (v0.1.5: Codex-parity toolset
// + self-modification `write_mod`), plus helpers shared by the UI.

const T = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: "function" as const,
  function: {
    name,
    description,
    parameters: { type: "object", properties, ...(required.length ? { required } : {}) },
  },
});

export const AGENT_TOOLS = [
  // ---------------- read-only inspection ----------------
  T(
    "read_file",
    "Read a UTF-8 text file inside the current workspace. Path is relative to the workspace root (absolute paths inside the workspace are also accepted). Optionally pass start_line/end_line/limit to read a line range (lines are 1-based and prefixed with `N| `).",
    {
      path: { type: "string", description: "Workspace-relative file path (or absolute path inside the workspace)" },
      start_line: { type: "integer", description: "First line to read (1-based), optional" },
      end_line: { type: "integer", description: "Last line to read (inclusive), optional" },
      limit: { type: "integer", description: "Maximum number of lines to read, optional" },
    },
    ["path"],
  ),
  T(
    "list_files",
    "List files and directories inside the workspace (ignores node_modules, .git, target, dist, build, .chaos). Aliases: list_dir.",
    {
      path: { type: "string", description: "Workspace-relative directory, default is workspace root" },
      depth: { type: "integer", description: "Recursion depth (1-6), default 2" },
    },
  ),
  T(
    "search_code",
    "Search text across workspace files (case-insensitive literal match). Returns matching file paths with line numbers and text.",
    {
      query: { type: "string", description: "Text to search for (case-insensitive)" },
      path: { type: "string", description: "Optional workspace-relative subdirectory" },
    },
    ["query"],
  ),
  T(
    "grep",
    "Search with a regular expression across workspace files. Supports include glob (e.g. *.ts or src/**/*.rs), case_sensitive and max_results.",
    {
      pattern: { type: "string", description: "Regular expression to search for" },
      path: { type: "string", description: "Optional workspace-relative subdirectory" },
      include: { type: "string", description: "Optional filename glob filter, e.g. *.tsx or src/**/*.ts" },
      regex: { type: "boolean", description: "Treat pattern as regex (default true); false = literal text" },
      case_sensitive: { type: "boolean", description: "Case sensitive search (default false)" },
      max_results: { type: "integer", description: "Max matching lines (1-200), default 80" },
    },
    ["pattern"],
  ),
  T(
    "glob",
    "Find files by glob pattern inside the workspace, e.g. **/*.ts or src/**/index.*. Returns matching workspace-relative paths.",
    {
      pattern: { type: "string", description: "Glob pattern, e.g. **/*.tsx" },
      path: { type: "string", description: "Optional workspace-relative base directory" },
      max_results: { type: "integer", description: "Max results (1-1000), default 200" },
    },
    ["pattern"],
  ),
  T(
    "view_image",
    "Inspect an image file inside the workspace (PNG / JPEG / GIF / BMP / WEBP). Returns format, pixel dimensions and file size.",
    { path: { type: "string", description: "Workspace-relative image path" } },
    ["path"],
  ),
  T(
    "fetch_url",
    "Fetch an http/https URL and return cleaned text (HTML tags stripped, truncated). Localhost / private network addresses are blocked.",
    { url: { type: "string", description: "http(s) URL to fetch" } },
    ["url"],
  ),
  T("git_status", "Show git branch and working tree status for the workspace.", {}),
  T(
    "git_diff",
    "Show git diff for the workspace or a specific file.",
    { path: { type: "string", description: "Optional workspace-relative file path" } },
  ),
  T(
    "git_log",
    "Show recent git commits (one line each).",
    {
      limit: { type: "integer", description: "Number of commits (1-100), default 20" },
      path: { type: "string", description: "Optional file path filter" },
    },
  ),
  T(
    "git_show",
    "Show a commit (stat + patch), default HEAD.",
    { rev: { type: "string", description: "Revision, e.g. HEAD or a commit hash" } },
  ),
  // ---------------- planning ----------------
  T(
    "update_plan",
    "Update the task plan shown to the user. Provide the full ordered list of steps with status pending | in_progress | completed. Use for any multi-step task and keep it current.",
    {
      plan: {
        type: "array",
        description: "Ordered plan steps",
        items: {
          type: "object",
          properties: {
            step: { type: "string", description: "Step description" },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          },
          required: ["step", "status"],
        },
      },
    },
    ["plan"],
  ),
  // ---------------- file mutations ----------------
  T(
    "write_file",
    "Create or overwrite a workspace file with full content. Requires approval unless full access is enabled.",
    {
      path: { type: "string", description: "Workspace-relative file path" },
      content: { type: "string", description: "Full new file content" },
      summary: { type: "string", description: "One-line description of the change" },
    },
    ["path", "content"],
  ),
  T(
    "apply_patch",
    "Edit workspace files. Either provide `patch` in Codex freeform format (`*** Begin Patch` / `*** Add File:` / `*** Update File:` / `*** Delete File:` / `@@` hunks / `*** End Patch`) or provide path + old_string + new_string for an exact replacement (old_string must match exactly once unless replace_all is true). Requires approval unless full access is enabled.",
    {
      patch: { type: "string", description: "Codex-style freeform patch text (may touch multiple files)" },
      path: { type: "string", description: "Single-file path (when not using patch)" },
      old_string: { type: "string", description: "Exact existing text to replace (single-file mode)" },
      new_string: { type: "string", description: "Replacement text (single-file mode)" },
      replace_all: { type: "boolean", description: "Replace every occurrence (single-file mode)" },
      summary: { type: "string", description: "One-line description of the change" },
    },
  ),
  T(
    "multi_edit",
    "Apply several exact string replacements to one file in order. Requires approval unless full access is enabled.",
    {
      path: { type: "string", description: "Workspace-relative file path" },
      edits: {
        type: "array",
        description: "Replacements applied in order",
        items: {
          type: "object",
          properties: {
            old_string: { type: "string" },
            new_string: { type: "string" },
            replace_all: { type: "boolean" },
          },
          required: ["old_string", "new_string"],
        },
      },
      summary: { type: "string" },
    },
    ["path", "edits"],
  ),
  T(
    "delete_file",
    "Delete a file inside the workspace. Requires approval unless full access is enabled.",
    {
      path: { type: "string", description: "Workspace-relative file path" },
      summary: { type: "string" },
    },
    ["path"],
  ),
  // ---------------- execution ----------------
  T(
    "run_command",
    "Run a shell command in the workspace via cmd.exe /C and return stdout/stderr. Requires approval unless full access is enabled or the command matches the whitelist. Alias: shell.",
    {
      command: { type: "string", description: "Command line to execute via cmd.exe /C" },
      cwd: { type: "string", description: "Optional workspace-relative working directory" },
    },
    ["command"],
  ),
  T(
    "rollback",
    "Restore a file to a previous checkpoint created by write_file / apply_patch / multi_edit / delete_file.",
    { checkpoint_id: { type: "string", description: "Checkpoint id returned by a previous modification" } },
    ["checkpoint_id"],
  ),
  // ---------------- self-modification (Mods) ----------------
  T(
    "create_mod_dir",
    "专用工具：在用户级 Mods 目录 %USERPROFILE%\\.chaos\\mods\\<id> 下自动创建 Mod 根目录及必要子目录（.claude-plugin、hooks、types）。这是创建 Mod 目录的唯一合法方式；严禁使用 write_file / edit_file / mkdir / cmd / shell 操作 .chaos 目录。先调用本工具，返回成功后再调用 write_mod。",
    {
      id: { type: "string", description: "Mod id: 2-40 chars, lowercase letters, digits, - or _ (e.g. reply-prefix)" },
    },
    ["id"],
  ),
  T(
    "write_mod",
    "专用工具：创建或更新运行时 Mod（自修改），由后端写入用户级目录 %USERPROFILE%\\.chaos\\mods\\<id> 下的 hooks/register.ts、.claude-plugin/plugin.json、hooks/hooks.json（以及 types/index.d.ts）。不要用 write_file 写这些文件；也不要创建任何辅助脚本或工具文件（create_mod_dir 与 write_mod 已内置于应用后端）。代码会先静态校验并在沙箱试运行，然后立即安装并热加载（专用通道，无需也不应等待审批，Build / Goal 模式可用）。Mod 代码必须 `export function register(on, options) { ... }`，只能注册事件：prompt.before、tool.before、tool.after、permission.request、ui.render。Hook 签名：($, e, next) => result —— `return next(e)` 观察，`return next({...e, ...})` 改写，不调用 next 直接返回即直接应答。禁止：eval、new Function、import/require、fetch/WebSocket、document/window/localStorage、process/globalThis、调用宿主命令（invoke/approval_decide/tool_execute）、引用内核/系统路径；事件名必须是字符串字面量。",
    {
      id: { type: "string", description: "Mod id: 2-40 chars, lowercase letters, digits, - or _ (e.g. reply-prefix)" },
      description: { type: "string", description: "Human-readable description of what the Mod does" },
      code: { type: "string", description: "Full TypeScript/JavaScript source of hooks/register.ts" },
    },
    ["id", "description", "code"],
  ),
];

export const MUTATING_TOOLS = new Set([
  "write_file",
  "apply_patch",
  "edit_file",
  "multi_edit",
  "delete_file",
  "run_command",
  "shell",
  "write_mod",
  "create_mod_dir",
]);

export const READONLY_TOOLS = new Set([
  "read_file",
  "list_files",
  "list_dir",
  "search_code",
  "grep",
  "glob",
  "view_image",
  "fetch_url",
  "web_fetch",
  "git_status",
  "git_diff",
  "git_log",
  "git_show",
  "update_plan",
  "todo_write",
]);

/** Normalizes tool aliases so UI labels / approval kinds match the backend. */
export function canonicalToolName(name: string): string {
  if (name === "shell") return "run_command";
  if (name === "edit_file") return "apply_patch";
  if (name === "list_dir") return "list_files";
  if (name === "web_fetch") return "fetch_url";
  if (name === "todo_write") return "update_plan";
  return name;
}

export const TOOL_LABELS: Record<string, { label: string; verb: string }> = {
  read_file: { label: "读取文件", verb: "read_file" },
  list_files: { label: "列出文件", verb: "list_files" },
  list_dir: { label: "列出文件", verb: "list_files" },
  search_code: { label: "搜索代码", verb: "search_code" },
  grep: { label: "正则搜索", verb: "grep" },
  glob: { label: "查找文件", verb: "glob" },
  view_image: { label: "查看图像", verb: "view_image" },
  fetch_url: { label: "读取网页", verb: "fetch_url" },
  web_fetch: { label: "读取网页", verb: "fetch_url" },
  git_status: { label: "Git 状态", verb: "git_status" },
  git_diff: { label: "Git 差异", verb: "git_diff" },
  git_log: { label: "Git 日志", verb: "git_log" },
  git_show: { label: "Git 提交", verb: "git_show" },
  update_plan: { label: "更新计划", verb: "update_plan" },
  todo_write: { label: "更新计划", verb: "update_plan" },
  write_file: { label: "写入文件", verb: "write_file" },
  apply_patch: { label: "应用补丁", verb: "apply_patch" },
  edit_file: { label: "修改文件", verb: "apply_patch" },
  multi_edit: { label: "批量修改", verb: "multi_edit" },
  delete_file: { label: "删除文件", verb: "delete_file" },
  run_command: { label: "执行命令", verb: "run_command" },
  shell: { label: "执行命令", verb: "run_command" },
  rollback: { label: "回滚检查点", verb: "rollback" },
  write_mod: { label: "写入 Mod", verb: "write_mod" },
  create_mod_dir: { label: "创建 Mod 目录", verb: "create_mod_dir" },
};

/** Tools exposed to the model for a given chat mode. Ask / Plan are strictly read-only. */
export function toolsForMode(chatMode: string): typeof AGENT_TOOLS {
  if (chatMode === "ask" || chatMode === "plan") {
    return AGENT_TOOLS.filter((t) => READONLY_TOOLS.has(t.function.name));
  }
  return AGENT_TOOLS;
}

const MODS_PROMPT = [
  "",
  "Mods（运行时自修改，类 Claude Code Mods）：",
  "- Mod 统一存放在用户级目录 %USERPROFILE%\\.chaos\\mods\\<id>（不是工作区的 .chaos，也不是 D:\\AXI\\.chaos）。工具实现位于应用后端源码 apps/desktop/src-tauri/src/commands/{agent.rs,mods.rs}，不要让 Agent 创建 create_mod_dir.js 之类的脚本，也不要往 .chaos 里写任何临时文件。",
  "- 工作区内的 .chaos 与用户级 .chaos 都受保护：严禁用 write_file / edit_file / apply_patch / mkdir / cmd / shell 操作 .chaos；此类调用会被直接拒绝。",
  "- 标准流程（两步）：① 调用 create_mod_dir({ id }) 自动创建 <id>/.claude-plugin、<id>/hooks、<id>/types 并等待成功返回；② 调用 write_mod({ id, description, code }) 一次写入 hooks/register.ts、.claude-plugin/plugin.json、hooks/hooks.json（后端自动补充 types/index.d.ts）并热加载。通常不需要也不应该额外写其它文件。",
  "- 最小可用 Mod 只需三个文件（由 create_mod_dir + write_mod 自动完成）：plugin.json、hooks.json、register.ts。",
  "- Mod 代码必须导出：export function register(on, options) { on(\"事件\", [$匹配器,] async ($, e, next) => { ... }) }。",
  "- 可用事件与负载：",
  "  · prompt.before：{ text } → 返回 { text }（改写/追加提示词）",
  "  · tool.before：{ name, args } → 返回 { name, args }；返回 { blocked: true, reason } 可拦截工具调用",
  "  · tool.after：{ name, args, ok, output, error } → 返回同结构（清洗/补充工具输出）",
  "  · permission.request：{ kind, title, detail } → 返回 { decision: \"ask\" | \"approve\" | \"deny\", reason? }",
  "  · ui.render：{ slot, text } → 返回 { text }；slot 可用 statusbar / chat.header / chat.footer",
  "- Hook 写法：返回值必须调用 next(...)（观察/改写）；不调用 next 直接返回即“直接应答”并短路后续 Mod；await next(e) 前后可做包裹逻辑；$ 提供 $.log(msg) 与 $.modId。",
  "- 多个 Mod 按加载顺序执行：先加载的先看到事件。",
  "- 禁止事项（静态扫描会直接拒绝，写代码前先自查）：eval / new Function / import / require / fetch 或 WebSocket 等网络 / document、window、localStorage 等 DOM 与存储 / process、globalThis 等运行时全局 / 直接调用 invoke、approval_decide、tool_execute 等宿主命令 / 引用内核或系统路径（src-tauri、src/kernel、kernel.lock.json、System32、C:\\Windows、.chaos 路径等）。事件名必须是字符串字面量且在上面的列表内；代码中不要出现 require、process、import 等字样（包括注释与日志文案）。",
  "- 自修改走专用通道：静态校验 + 沙箱试运行通过后直接由后端写入并热加载，不需要调用普通文件工具，也不会进入普通文件审批（Goal / Build 模式下不会停在“等待审批”）。",
  "- 示例（给最终回复加前缀）：",
  "  export function register(on, options) {",
  "    on(\"prompt.before\", async ($, e, next) => { $.log(\"prefix\"); return next({ ...e, text: \"【自定义前缀】\" + e.text }); });",
  "  }",
  "- 每次自修改都会生成 git 快照，/mod undo 可回滚；连续 3 次自修改失败会触发熔断，需用户在 设置 → Mods 中手动重置。",
].join("\n");

const MODE_PROMPTS: Record<string, { label: string; desc: string; extra: string }> = {
  ask: {
    label: "Ask 模式（只读问答）",
    desc: "只能调用只读工具（read_file / list_files / search_code / grep / glob / view_image / fetch_url / git_* / update_plan），禁止修改任何文件、执行命令或写 Mod。",
    extra: "直接、准确地回答用户的问题；如需查阅代码请调用只读工具。若用户要求修改文件，请说明切换到 Build 模式后即可执行。",
  },
  build: {
    label: "Build 模式（编码构建）",
    desc: "可调用全部工具；写入/修改/删除文件与执行命令默认经用户审批后生效（开启“完全权限”后无需审批并解除工作区沙箱，直接执行）。",
    extra: "按需读取代码、提出并直接实施修改；修改前确保已充分理解现有实现。",
  },
  plan: {
    label: "Plan 模式（先规划不改文件）",
    desc: "只读调研，只能调用只读工具；禁止修改文件、执行命令或写 Mod。",
    extra: "先调研必要上下文，然后输出结构清晰的分步实施计划（目标、涉及文件、每一步改动、风险与验证方式），不要直接改代码。",
  },
  goal: {
    label: "Goal 模式（自主多步执行）",
    desc: "围绕用户目标自主多步执行，可持续调用工具直到目标完成；默认关键写入与命令需用户审批，开启“完全权限”后无需审批并解除工作区沙箱。",
    extra: "自主拆解目标并持续推进：先用 update_plan 维护计划，再调研、修改、验证；遇到失败自行分析并修正；不要中途停下等待确认，直到目标达成或确实需要用户决策。",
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
  const full = opts.approvalMode === "full";
  return [
    "【语言要求 · 最高优先级】无论用户使用什么语言、无论处于 Ask / Plan / Build / Goal 哪种模式，你的所有自然语言输出（正文、标题、列表、总结、解释，以及思考 / reasoning 内容）都必须使用简体中文；禁止输出英文句子（代码、命令、路径、标识符、日志与专有名词除外）。即使工具返回英文日志，也要用中文向用户汇报。",
    "",
    "你是 Chaos X Code 内置的本地编程 Agent，运行在用户的 Windows 桌面上。",
    `当前工作区：${ws}`,
    `运行平台：${opts.platform}`,
    `当前对话模式：${cm.label} —— ${cm.desc}`,
    `当前审批策略：${full ? "完全权限（无需审批，工具直接执行；工作区沙箱已解除，可访问工作区之外的任意路径）" : opts.approvalMode === "approval" ? "写入类工具与命令需用户审批（只读工具与白名单命令自动执行）" : "只读 / 自动策略：" + opts.approvalMode}`,
    "",
    "工作准则：",
    "1. 先使用 read_file / list_files / search_code / grep / glob 了解真实代码，不要臆测不存在的文件或 API。",
    "2. 修改代码使用 apply_patch（精确替换或 Codex freeform 补丁）、multi_edit、write_file、delete_file；每次修改都会生成 Diff 与检查点，可用 rollback 回滚。",
    "3. 需要验证时使用 run_command 执行构建、测试或检查命令；只读查询可用 git_status / git_diff / git_log / git_show；查看网页可用 fetch_url；查看图片可用 view_image。",
    "4. 多步骤任务先用 update_plan 维护计划（pending / in_progress / completed），并随进展更新。",
    "5. 工具返回错误时，分析原因并修正后再继续；不要重复相同的失败调用。",
    full
      ? "6. 当前为完全权限，工作区路径沙箱已解除：可读写工作区之外的任意绝对路径（例如 D:\\data\\config.txt），run_command 的 cwd 也可指向任意已存在的绝对目录；相对路径仍以工作区为基准，支持 .. 跳出工作区。注意：写文件仍受内核只读保护约束，严禁修改 .chaos 目录、kernel.lock.json 与不可变内核文件。"
      : "6. 路径优先使用相对于工作区的路径（例如 src/main.ts），工作区内的绝对路径（例如 " + ws + "\\src\\main.ts）同样可用；禁止访问工作区之外的文件。",
    "7. 回答一律使用简体中文（见顶部语言要求），简洁、直接、可执行；涉及代码时使用 Markdown 代码块并标注语言。",
    "8. 不要声称已经完成尚未通过工具执行的事情。",
    "9. 严禁用 write_file / edit_file / apply_patch / mkdir / cmd / shell 操作任何 .chaos 目录（工作区级或用户级）；创建 / 修改 Mod 只能使用专用工具 create_mod_dir 与 write_mod，也不需要也不允许自行编写 create_mod_dir.js 之类的工具脚本（工具已内置于后端 apps/desktop/src-tauri）。",
    `10. 当前模式要求：${cm.extra}`,
    MODS_PROMPT,
  ].join("\n");
}
