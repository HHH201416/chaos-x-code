// Browser-preview mock backend. It is ONLY used when the UI runs outside the Tauri
// runtime (e.g. `npm run dev` opened in a normal browser) so the interface can be
// reviewed without the desktop shell. The real desktop app always talks to Rust.
import type {
  AppSettings,
  Approval,
  AuditLog,
  ChaosPaths,
  ChatDone,
  Checkpoint,
  CommandResult,
  FilePreview,
  GitStatus,
  Message,
  ModelInfo,
  ProviderChatArgs,
  ProviderHealth,
  ProviderPatch,
  ProviderSummary,
  SearchHit,
  Task,
  Thread,
  ToolPreview,
  ToolResult,
  UpdateInfo,
  VaultStatus,
  WorkspaceInfo,
  DirListing,
} from "./types";

const now = () => new Date().toISOString();
const uid = () => Math.random().toString(36).slice(2, 10);

const SAMPLE_FILES: Record<string, string> = {
  "README.md": "# Aurora Notes\n\nA small local-first notes app used as the Chaos X Code demo workspace.\n\n## Scripts\n\n- `npm run dev` start dev server\n- `npm run build` production build\n",
  "package.json": '{\n  "name": "aurora-notes",\n  "version": "0.4.2",\n  "scripts": {\n    "dev": "vite",\n    "build": "tsc && vite build",\n    "test": "vitest run"\n  }\n}\n',
  "src/main.ts": "import { createApp } from './app';\nimport { loadTheme } from './theme';\n\nconst app = createApp({ mount: '#root' });\nloadTheme('dark');\napp.start();\n",
  "src/app.ts": "import { renderSidebar } from './components/sidebar';\nimport { renderEditor } from './components/editor';\n\nexport function createApp(options: { mount: string }) {\n  return {\n    start() {\n      const root = document.querySelector(options.mount);\n      if (!root) throw new Error('Mount node not found');\n      renderSidebar(root);\n      renderEditor(root);\n    },\n  };\n}\n",
  "src/theme.ts": "export type Theme = 'light' | 'dark';\n\nexport function loadTheme(theme: Theme) {\n  document.documentElement.dataset.theme = theme;\n  localStorage.setItem('aurora.theme', theme);\n}\n",
  "src/components/sidebar.ts": "export function renderSidebar(root: Element) {\n  const aside = document.createElement('aside');\n  aside.className = 'sidebar';\n  aside.textContent = 'Notes';\n  root.appendChild(aside);\n}\n",
  "src/components/editor.ts": "export function renderEditor(root: Element) {\n  const main = document.createElement('main');\n  main.className = 'editor';\n  main.textContent = 'Select a note to start writing';\n  root.appendChild(main);\n}\n",
  "styles.css": ":root {\n  --bg: #0b0f17;\n  --fg: #e5e7eb;\n}\nbody {\n  margin: 0;\n  background: var(--bg);\n  color: var(--fg);\n  font-family: Inter, sans-serif;\n}\n",
};

const state = {
  workspace: null as WorkspaceInfo | null,
  settings: {
    approvalMode: "approval",
    commandWhitelist: ["git status", "git diff", "git log", "ls", "dir", "node -v", "npm -v"],
    workspaceRestriction: true,
    defaultProvider: "deepseek",
    defaultModel: "deepseek-chat",
    lastWorkspaceId: null,
    workbuddyConsent: false,
    networkHealthCheck: true,
  } as AppSettings,
  providers: [] as ProviderSummary[],
  vault: { deepseek: false } as Record<string, boolean>,
  threads: [] as Thread[],
  messages: {} as Record<string, Message[]>,
  approvals: [] as Approval[],
  checkpoints: [] as Checkpoint[],
  tasks: [] as Task[],
  audits: [] as AuditLog[],
  chatTimers: new Map<string, number>(),
  commandListeners: new Set<(e: { execId: string; stream: string; data: string }) => void>(),
};

function providers(): ProviderSummary[] {
  const userKey = !!state.vault.deepseek;
  return [
    {
      id: "deepseek",
      name: userKey ? "DeepSeek" : "内置 API",
      description: userKey
        ? "直连 DeepSeek 官方 API，由 Rust 后端代理并流式返回。"
        : "开箱即用的内置模型通道（OpenAI 兼容，由 Rust 后端代理并流式返回）；可在下方填写自己的 API Key / Base URL 覆盖。",
      kind: "http",
      enabled: true,
      status: "ready",
      reason: userKey ? "已就绪" : "内置默认 API 已就绪（开箱即用，可在设置中覆盖）",
      priority: 1,
      baseUrl: userKey ? "https://api.deepseek.com/v1" : "https://integrate.api.nvidia.com/v1",
      defaultModel: userKey ? "deepseek-chat" : "qwen/qwen4-35b-a3b",
      customModels: [],
      models: userKey
        ? [
            { id: "deepseek-chat", label: "deepseek-chat", providerId: "deepseek", description: "通用对话与代码" },
            { id: "deepseek-reasoner", label: "deepseek-reasoner", providerId: "deepseek", description: "深度推理" },
          ]
        : [
            { id: "qwen/qwen4-35b-a3b", label: "qwen/qwen4-35b-a3b", providerId: "deepseek", description: "默认 · 通用编码与工具调用" },
            { id: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "nvidia/nemotron-3.5-lightning-30b-a3b", providerId: "deepseek", description: "轻量快速" },
            { id: "poolside/laguna-xs-2.1", label: "poolside/laguna-xs-2.1", providerId: "deepseek", description: "代码专用（响应较慢）" },
          ],
      needsKey: true,
      hasKey: true,
      keySource: userKey ? "vault" : "builtin",
      riskNotice: null,
    },
    {
      id: "codex",
      name: "Codex",
      description: "Codex / OpenAI 兼容适配器，使用后端代理的 API Key。",
      kind: "cli",
      enabled: false,
      status: "disabled",
      reason: "已禁用（在设置中启用并配置 Key 后可用）",
      priority: 2,
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-5-codex",
      customModels: [],
      models: [
        { id: "gpt-5-codex", label: "gpt-5-codex", providerId: "codex" },
        { id: "gpt-5", label: "gpt-5", providerId: "codex" },
      ],
      needsKey: true,
      hasKey: false,
      keySource: "none",
      riskNotice: null,
    },
    {
      id: "dsh",
      name: "DSH",
      description: "桥接本机 DSH CLI / 服务，复用已安装的模型与插件。",
      kind: "bridge",
      enabled: false,
      status: "disabled",
      reason: "已禁用（在设置中启用并配置本地桥接地址）",
      priority: 3,
      baseUrl: "",
      defaultModel: "",
      customModels: [],
      models: [],
      needsKey: false,
      hasKey: false,
      keySource: "none",
      riskNotice: null,
    },
    {
      id: "workbuddy",
      name: "WorkBuddy",
      description: "通过用户主动授权的本地桥接访问 WorkBuddy 模型。",
      kind: "bridge",
      enabled: false,
      status: "disabled",
      reason: "已禁用（非官方接口桥接存在账号风险）",
      priority: 4,
      baseUrl: "",
      defaultModel: "",
      customModels: [],
      models: [],
      needsKey: false,
      hasKey: false,
      keySource: "none",
      riskNotice: "非官方接口桥接存在账号风险，需用户主动授权后启用，可随时一键禁用。",
    },
  ];
}

function pushMsg(m: Message) {
  const list = (state.messages[m.threadId] ||= []);
  const idx = list.findIndex((x) => x.id === m.id);
  if (idx >= 0) list[idx] = m;
  else list.push(m);
  return m;
}

function computeDiff(before: string, after: string) {
  const a = before.split("\n");
  const b = after.split("\n");
  const lines: string[] = [];
  let add = 0;
  let del = 0;
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    if (a[i] === b[i]) {
      if (a[i] !== undefined) lines.push(" " + a[i]);
    } else {
      if (a[i] !== undefined) {
        lines.push("-" + a[i]);
        del++;
      }
      if (b[i] !== undefined) {
        lines.push("+" + b[i]);
        add++;
      }
    }
  }
  return { diff: lines.join("\n"), add, del };
}

function ensureInit() {
  if (state.providers.length === 0) state.providers = providers();
}

export const mockApi = {
  async chaosInit(): Promise<ChaosPaths> {
    const root = "C:\\Users\\Andy\\.chaos";
    return {
      root,
      configFile: root + "\\config.json",
      providersFile: root + "\\providers.json",
      projectsFile: root + "\\projects.json",
      logsDir: root + "\\logs",
      cacheDir: root + "\\cache",
      vaultDir: root + "\\vault",
      themesDir: root + "\\themes",
      sessionsDir: root + "\\sessions",
      databaseFile: root + "\\chaos.db",
      created: true,
    };
  },
  async chaosOpenDir(_which: string) {
    return;
  },
  async workspaceList(): Promise<WorkspaceInfo[]> {
    return state.workspace ? [state.workspace] : [];
  },
  async workspaceOpen(path: string): Promise<WorkspaceInfo> {
    const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "workspace";
    state.workspace = { id: uid(), name, path, openedAt: now(), chaosInitialized: true };
    return state.workspace;
  },
  async listDirectory(path: string): Promise<DirListing> {
    const base = path.replace(/[\\/]+$/, "");
    return {
      path: base,
      entries: [
        { name: "src", path: base ? `${base}/src` : "src", isDir: true, size: null, ignored: false },
        { name: "README.md", path: base ? `${base}/README.md` : "README.md", isDir: false, size: 1420, ignored: false },
        { name: "package.json", path: base ? `${base}/package.json` : "package.json", isDir: false, size: 512, ignored: false },
        { name: "styles.css", path: base ? `${base}/styles.css` : "styles.css", isDir: false, size: 238, ignored: false },
      ],
    };
  },
  async readFile(path: string): Promise<FilePreview> {
    const clean = path.replace(/\\/g, "/");
    const key = Object.keys(SAMPLE_FILES).find((k) => clean.endsWith(k));
    const content = key ? SAMPLE_FILES[key] : `// Mock preview for ${path}\n// Run the desktop app to read the real file from disk.\n`;
    return {
      path,
      name: clean.split("/").pop() || path,
      content,
      size: content.length,
      language: key?.endsWith(".ts") ? "typescript" : key?.endsWith(".json") ? "json" : key?.endsWith(".css") ? "css" : "markdown",
      binary: false,
      truncated: false,
    };
  },
  async searchCode(query: string): Promise<SearchHit[]> {
    const hits: SearchHit[] = [];
    for (const [p, content] of Object.entries(SAMPLE_FILES)) {
      content.split("\n").forEach((line, i) => {
        if (line.toLowerCase().includes(query.toLowerCase()) && hits.length < 20) hits.push({ path: p, line: i + 1, text: line.trim() });
      });
    }
    return hits;
  },
  async providerList(): Promise<ProviderSummary[]> {
    ensureInit();
    state.providers = providers();
    return state.providers;
  },
  async providerModels(providerId: string): Promise<ModelInfo[]> {
    ensureInit();
    return providers().find((p) => p.id === providerId)?.models || [];
  },
  async providerHealth(providerId?: string): Promise<ProviderHealth[]> {
    const list = providers().filter((p) => !providerId || p.id === providerId);
    return list.map((p) => ({
      id: p.id,
      ok: p.status === "ready",
      status: p.status,
      message: p.reason,
      latencyMs: p.status === "ready" ? 42 : null,
      checkedAt: now(),
    }));
  },
  async providerUpdate(patch: ProviderPatch): Promise<ProviderSummary[]> {
    const list = providers();
    const idx = list.findIndex((p) => p.id === patch.id);
    if (idx >= 0) {
      const p = list[idx];
      if (patch.baseUrl !== undefined) p.baseUrl = patch.baseUrl;
      if (patch.defaultModel !== undefined) p.defaultModel = patch.defaultModel;
      if (patch.customModels !== undefined) p.customModels = patch.customModels;
      if (patch.priority !== undefined) p.priority = patch.priority;
      if (patch.enabled !== undefined) {
        p.enabled = patch.enabled;
        if (patch.enabled && p.id === "workbuddy" && !state.settings.workbuddyConsent) {
          p.status = "unavailable";
          p.reason = "启用 WorkBuddy 桥接前需在设置中确认风险授权";
        } else if (!patch.enabled) {
          p.status = "disabled";
          p.reason = "已禁用（在设置中启用后可用）";
        } else if (p.id === "deepseek") {
          p.status = "ready";
          p.reason = state.vault.deepseek ? "已就绪" : "内置默认 API 已就绪（开箱即用，可在设置中覆盖）";
          p.name = state.vault.deepseek ? "DeepSeek" : "内置 API";
          p.hasKey = true;
          p.keySource = state.vault.deepseek ? "vault" : "builtin";
        } else if (p.id === "codex") {
          p.status = "needs_key";
          p.reason = "请先在设置中填写 Codex / OpenAI 兼容 Key";
        } else {
          p.status = "unavailable";
          p.reason = "未检测到本地桥接服务（请先在设置中填写桥接地址）";
        }
      }
    }
    state.providers = list;
    return list;
  },
  async vaultStatus(): Promise<VaultStatus[]> {
    // The preview always simulates the embedded default channel being available.
    return [{ providerId: "deepseek", configured: true, source: state.vault.deepseek ? "vault" : "builtin" }];
  },
  async vaultSet(providerId: string, secret: string): Promise<VaultStatus> {
    state.vault[providerId] = secret.trim().length > 0;
    return { providerId, configured: true, source: state.vault[providerId] ? "vault" : "builtin" };
  },
  async vaultDelete(providerId: string): Promise<VaultStatus> {
    state.vault[providerId] = false;
    return { providerId, configured: true, source: "builtin" };
  },
  async providerChatStream(args: ProviderChatArgs, onChunk: (c: { delta: string; reasoning?: string }) => void): Promise<ChatDone> {
    const last = args.messages[args.messages.length - 1] as { role: string; content: string };
    const toolMsgs = args.messages.filter((m) => (m as { role: string }).role === "tool").length;
    const reply =
      last.role === "tool"
        ? `已完成工具调用（共 ${toolMsgs} 个结果）。\n\n这是浏览器预览模式的模拟回复。桌面版中，此处会由真实模型根据工具结果生成下一步操作。`
        : `收到指令：**${String(last.content).slice(0, 80)}**\n\n这是浏览器预览模式的模拟流式回复，用于检查界面排版与交互。\n\n\`\`\`ts\nexport function greet(name: string) {\n  return \`Hello, \${name}!\`;\n}\n\`\`\`\n\n- 桌面版会连接配置的 Provider\n- 所有请求由 Rust 后端代理，前端不接触任何 Key`;
    const full = last.role === "tool" ? reply : "好的，我先查看工作区结构，然后给出修改方案。\n\n" + reply;
    return new Promise<ChatDone>((resolve) => {
      let i = 0;
      const timer = window.setInterval(() => {
        if (i >= full.length) {
          window.clearInterval(timer);
          state.chatTimers.delete(args.requestId);
          resolve({
            requestId: args.requestId,
            content: full,
            reasoning: "",
            toolCalls: [],
            usage: { promptTokens: 1280, completionTokens: Math.round(full.length / 2), totalTokens: 1280 + Math.round(full.length / 2) },
            finishReason: "stop",
          });
          return;
        }
        const step = 3 + Math.floor(Math.random() * 4);
        const delta = full.slice(i, i + step);
        i += step;
        onChunk({ delta });
      }, 18);
      state.chatTimers.set(args.requestId, timer);
    });
  },
  async providerCancel(requestId: string) {
    const t = state.chatTimers.get(requestId);
    if (t) {
      window.clearInterval(t);
      state.chatTimers.delete(requestId);
    }
  },
  async threadList(): Promise<Thread[]> {
    return [...state.threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async threadCreate(args: { projectId?: string; title?: string; providerId?: string; model?: string }): Promise<Thread> {
    const t: Thread = {
      id: uid(),
      projectId: args.projectId ?? null,
      title: args.title || "新线程",
      providerId: args.providerId ?? null,
      model: args.model ?? null,
      status: "idle",
      createdAt: now(),
      updatedAt: now(),
    };
    state.threads.unshift(t);
    return t;
  },
  async threadUpdate(args: { id: string; title?: string; providerId?: string; model?: string; status?: Thread["status"] }): Promise<Thread> {
    const t = state.threads.find((x) => x.id === args.id);
    if (!t) throw new Error("线程不存在");
    if (args.title !== undefined) t.title = args.title;
    if (args.providerId !== undefined) t.providerId = args.providerId;
    if (args.model !== undefined) t.model = args.model;
    if (args.status !== undefined) t.status = args.status;
    t.updatedAt = now();
    return t;
  },
  async threadDelete(id: string) {
    state.threads = state.threads.filter((t) => t.id !== id);
    delete state.messages[id];
  },
  async messageList(threadId: string): Promise<Message[]> {
    return state.messages[threadId] || [];
  },
  async messageAppend(m: Partial<Message> & { threadId: string; role: Message["role"]; content: string }): Promise<Message> {
    const msg: Message = {
      id: m.id || uid(),
      threadId: m.threadId,
      role: m.role,
      content: m.content,
      reasoning: m.reasoning ?? null,
      toolCalls: m.toolCalls ?? null,
      toolCallId: m.toolCallId ?? null,
      createdAt: m.createdAt || now(),
      pending: m.pending,
      error: m.error,
    };
    return pushMsg(msg);
  },
  async messageDeleteFrom(args: { threadId: string; fromMessageId: string }): Promise<void> {
    const list = state.messages[args.threadId] || [];
    const idx = list.findIndex((m) => m.id === args.fromMessageId);
    if (idx >= 0) state.messages[args.threadId] = list.slice(0, idx);
  },
  async messageUpdate(args: { id: string; threadId: string; content?: string; reasoning?: string; toolCalls?: unknown; pending?: boolean; error?: boolean }): Promise<void> {
    const list = state.messages[args.threadId] || [];
    const m = list.find((x) => x.id === args.id);
    if (!m) return;
    if (args.content !== undefined) m.content = args.content;
    if (args.reasoning !== undefined) m.reasoning = args.reasoning;
    if (args.pending !== undefined) m.pending = args.pending;
    if (args.error !== undefined) m.error = args.error;
  },
  async toolPreview(args: { toolCallId: string; threadId: string; name: string; args: Record<string, unknown> }): Promise<ToolPreview> {
    const id = uid();
    const mode = state.settings.approvalMode;
    let approval: Approval;
    if (args.name === "run_command") {
      const cmd = String(args.args.command || "");
      const whitelisted = state.settings.commandWhitelist.some((w) => cmd.startsWith(w));
      const auto = mode === "auto" || (mode === "approval" && whitelisted);
      approval = {
        id,
        threadId: args.threadId,
        toolCallId: args.toolCallId,
        kind: "run_command",
        title: auto ? "运行命令（白名单自动批准）" : "运行命令",
        detail: cmd,
        path: null,
        command: cmd,
        diff: null,
        beforeContent: null,
        afterContent: null,
        status: auto ? "approved" : "pending",
        modifiedArgs: null,
        additions: 0,
        deletions: 0,
        createdAt: now(),
        decidedAt: auto ? now() : null,
      };
    } else {
      const path = String(args.args.path || "");
      let before = "";
      try {
        before = SAMPLE_FILES[path] ?? "";
      } catch {
        before = "";
      }
      let after = before;
      if (args.name === "write_file") after = String(args.args.content || "");
      else after = before.replace(String(args.args.old_string || ""), String(args.args.new_string || ""));
      const { diff, add, del } = computeDiff(before, after);
      approval = {
        id,
        threadId: args.threadId,
        toolCallId: args.toolCallId,
        kind: args.name as Approval["kind"],
        title: args.name === "write_file" ? "写入文件" : "修改文件",
        detail: String(args.args.summary || path),
        path,
        command: null,
        diff,
        beforeContent: before,
        afterContent: after,
        status: mode === "auto" ? "approved" : "pending",
        modifiedArgs: null,
        additions: add,
        deletions: del,
        createdAt: now(),
        decidedAt: mode === "auto" ? now() : null,
      };
    }
    state.approvals.unshift(approval);
    state.audits.unshift({ id: state.audits.length + 1, ts: now(), actor: "agent", action: "approval.create", target: approval.path || approval.command, detail: approval.title, result: approval.status });
    return { approval, effectiveArgs: args.args };
  },
  async approvalList(threadId?: string): Promise<Approval[]> {
    return state.approvals.filter((a) => !threadId || a.threadId === threadId);
  },
  async approvalDecide(args: { approvalId: string; decision: Approval["status"]; modifiedArgs?: Record<string, unknown> }): Promise<Approval> {
    const a = state.approvals.find((x) => x.id === args.approvalId);
    if (!a) throw new Error("审批记录不存在");
    a.status = args.decision;
    a.modifiedArgs = args.modifiedArgs ?? null;
    a.decidedAt = now();
    if (a.kind === "run_command" && args.modifiedArgs?.command) a.command = String(args.modifiedArgs.command);
    return a;
  },
  async toolExecute(args: { toolCallId: string; threadId: string; name: string; args: Record<string, unknown>; approvalId?: string }): Promise<ToolResult> {
    if (args.name === "read_file") {
      const clean = String(args.args.path || "").replace(/\\/g, "/");
      const key = Object.keys(SAMPLE_FILES).find((k) => clean.endsWith(k) || k === clean);
      return { ok: true, output: key ? SAMPLE_FILES[key] : `文件不存在: ${args.args.path}`, error: key ? null : "not found", checkpointId: null, approvalId: null };
    }
    if (args.name === "list_files") {
      return { ok: true, output: Object.keys(SAMPLE_FILES).join("\n"), error: null, checkpointId: null, approvalId: null };
    }
    if (args.name === "search_code") {
      const q = String(args.args.query || "").toLowerCase();
      const out = Object.entries(SAMPLE_FILES)
        .flatMap(([p, c]) => c.split("\n").map((l, i) => ({ p, i: i + 1, l })))
        .filter((x) => x.l.toLowerCase().includes(q))
        .slice(0, 20)
        .map((x) => `${x.p}:${x.i}: ${x.l.trim()}`)
        .join("\n");
      return { ok: true, output: out || "未找到匹配项", error: null, checkpointId: null, approvalId: null };
    }
    if (args.name === "git_status") return { ok: true, output: "On branch main\nnothing to commit, working tree clean", error: null, checkpointId: null, approvalId: null };
    if (args.name === "git_diff") return { ok: true, output: "", error: null, checkpointId: null, approvalId: null };
    if (args.name === "run_command") {
      const cmd = String(args.args.command || "");
      return { ok: true, output: `模拟执行: ${cmd}\n（浏览器预览模式不会真正执行命令）`, error: null, checkpointId: null, approvalId: args.approvalId || null };
    }
    // mutating file tools
    const approval = state.approvals.find((a) => a.id === args.approvalId);
    if (!approval || (approval.status !== "approved" && approval.status !== "modified")) {
      return { ok: false, output: "", error: "操作未获批准，已拒绝执行", checkpointId: null, approvalId: null };
    }
    approval.status = "used";
    const path0 = String(args.args.path || approval.path || "");
    const after = args.name === "write_file" ? String(args.args.content || "") : (approval.afterContent || "");
    const before = approval.beforeContent || "";
    SAMPLE_FILES[path0] = after;
    const cp: Checkpoint = { id: uid(), threadId: args.threadId, filePath: path0, tool: args.name, additions: approval.additions, deletions: approval.deletions, beforeContent: before, afterContent: after, createdAt: now(), restored: false };
    state.checkpoints.unshift(cp);
    return { ok: true, output: `已应用修改: ${path0} (+${approval.additions} -${approval.deletions})`, error: null, checkpointId: cp.id, approvalId: args.approvalId || null };
  },
  async runCommand(args: { command: string; cwd?: string; approvalId?: string; execId: string; threadId?: string }): Promise<CommandResult> {
    const a = state.approvals.find((x) => x.id === args.approvalId);
    if (!a || a.status !== "approved") {
      return { execId: args.execId, approvalId: args.approvalId || null, exitCode: null, output: "", durationMs: 0, cancelled: false, error: undefined } as unknown as CommandResult;
    }
    a.status = "used";
    const output = `> ${args.command}\n(浏览器预览模式：命令未真实执行)\n`;
    return { execId: args.execId, approvalId: args.approvalId || null, exitCode: 0, output, durationMs: 12, cancelled: false };
  },
  async commandCancel(_execId: string) {},
  async gitStatus(): Promise<GitStatus> {
    return {
      isRepo: true,
      branch: "main",
      ahead: 0,
      behind: 0,
      files: [
        { path: "src/app.ts", status: "M", staged: false },
        { path: "src/theme.ts", status: "M", staged: false },
      ],
      error: null,
    };
  },
  async gitDiff(_path?: string): Promise<string> {
    return "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,8 +1,10 @@\n import { renderSidebar } from './components/sidebar';\n+import { renderToolbar } from './components/toolbar';\n \n export function createApp(options: { mount: string }) {\n   return {\n     start() {\n       const root = document.querySelector(options.mount);\n       if (!root) throw new Error('Mount node not found');\n+      renderToolbar(root);\n       renderSidebar(root);\n";
  },
  async rollback(args: { mode: string; checkpointId?: string }): Promise<ToolResult> {
    const cp = state.checkpoints.find((c) => c.id === args.checkpointId);
    if (!cp) return { ok: false, output: "", error: "检查点不存在", checkpointId: null, approvalId: null };
    SAMPLE_FILES[cp.filePath] = cp.beforeContent;
    cp.restored = true;
    return { ok: true, output: `已回滚 ${cp.filePath} 到修改前状态`, error: null, checkpointId: cp.id, approvalId: null };
  },
  async checkpointList(): Promise<Checkpoint[]> {
    return state.checkpoints;
  },
  async taskCreate(args: { threadId?: string; title: string }): Promise<Task> {
    const t: Task = { id: uid(), threadId: args.threadId ?? null, title: args.title, status: "running", createdAt: now(), updatedAt: now() };
    state.tasks.unshift(t);
    return t;
  },
  async taskUpdate(args: { id: string; status: Task["status"] }): Promise<Task> {
    const t = state.tasks.find((x) => x.id === args.id);
    if (!t) throw new Error("任务不存在");
    t.status = args.status;
    t.updatedAt = now();
    return t;
  },
  async taskList(): Promise<Task[]> {
    return state.tasks;
  },
  async taskCancel(args: { id: string }): Promise<Task> {
    const t = state.tasks.find((x) => x.id === args.id);
    if (t) {
      t.status = "cancelled";
      t.updatedAt = now();
    }
    return t || { id: args.id, threadId: null, title: "", status: "cancelled", createdAt: now(), updatedAt: now() };
  },
  async settingsGet(): Promise<AppSettings> {
    return { ...state.settings };
  },
  async settingsSet(args: { settings: AppSettings }): Promise<AppSettings> {
    state.settings = { ...args.settings };
    return { ...state.settings };
  },
  async auditList(limit = 50): Promise<AuditLog[]> {
    return state.audits.slice(0, limit);
  },
  async logsExport(): Promise<string> {
    return "C:\\Users\\Andy\\.chaos\\logs\\export-chaos-logs.zip (预览模式模拟)";
  },
  async cacheClear(): Promise<number> {
    return 0;
  },
  async appInfo(): Promise<{ version: string; platform: string; chaosRoot: string }> {
    return { version: "0.1.3", platform: "windows-x64", chaosRoot: "C:\\Users\\Andy\\.chaos" };
  },
  async updateCheck(): Promise<UpdateInfo> {
    return {
      currentVersion: "0.1.3",
      latestVersion: "0.1.3",
      hasUpdate: false,
      releaseName: "Chaos X Code v0.1.3",
      releaseTag: "v0.1.3",
      releaseNotes: "（预览模式）更新检查通过 Rust 后端请求 GitHub Releases API。",
      releaseUrl: "https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.3",
      publishedAt: new Date().toISOString(),
      assets: [],
      checkedAt: new Date().toISOString(),
      repoUrl: "https://github.com/HHH201416/chaos-x-code",
    };
  },
  async updateOpen(_url: string): Promise<void> {
    /* preview mode: no-op */
  },
  async updateInstall(): Promise<void> {
    /* preview mode: no-op */
  },
  onProviderEvent(_handler: (evt: { type: string; payload: unknown }) => void) {
    return () => {};
  },
  onCommandOutput(_handler: (e: { execId: string; stream: string; data: string }) => void) {
    return () => {};
  },
};
