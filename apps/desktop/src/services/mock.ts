// Browser-preview mock backend. It is ONLY used when the UI runs outside the Tauri
// runtime (e.g. `npm run dev` opened in a normal browser) so the interface can be
// reviewed without the desktop shell. The real desktop app always talks to Rust.
import type {
  CloudAccount,
  CloudConflict,
  CloudDevice,
  CloudExportResult,
  CloudHealth,
  CloudResolveChoice,
  AppSettings,
  Approval,
  Automation,
  KnowledgeNote,
  ForceLockStatus,
  KernelProtection,
  KernelStatus,
  ModCircuitState,
  ModHistoryEntry,
  ModHistoryResult,
  ModInfo,
  ModList,
  ModLogEntry,
  ModValidation,
  PlanStep,
  SyncResult,
  SyncState,
  Todo,
  UpdateDownloadResult,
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
  ToolCallRecord,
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
    chatMode: "build" as const,
    commandWhitelist: ["git status", "git diff", "git log", "ls", "dir", "node -v", "npm -v"],
    workspaceRestriction: true,
    defaultProvider: "deepseek",
    defaultModel: "deepseek-chat",
    lastWorkspaceId: null,
    workbuddyConsent: false,
    networkHealthCheck: true,
    fullAccess: false,
    selfModifyAutoApply: false,
    kernelPrivacy: false,
    kernelAntiTamper: false,
  } as AppSettings,
  plans: {} as Record<string, PlanStep[]>,
  mods: [] as ModInfo[],
  modLogs: [] as ModLogEntry[],
  modHistory: [] as ModHistoryEntry[],
  modCircuit: { consecutiveFailures: 0, frozen: false, frozenAt: null, lastError: null, threshold: 3 } as ModCircuitState,
  providers: [] as ProviderSummary[],
  vault: { deepseek: false } as Record<string, boolean>,
  threads: [] as Thread[],
  messages: {} as Record<string, Message[]>,
  approvals: [] as Approval[],
  toolRecords: {} as Record<string, ToolCallRecord>,
  checkpoints: [] as Checkpoint[],
  tasks: [] as Task[],
  todos: [] as Todo[],
  notes: [] as KnowledgeNote[],
  automations: [] as Automation[],
  account: null as CloudAccount | null,
  cloudAccounts: [] as (CloudAccount & { password: string })[],
  cloudDevices: [] as CloudDevice[],
  sync: {
    status: "logged_out",
    lastSyncAt: null,
    lastResult: null,
    lastError: null,
    revision: 0,
    syncedCounts: {},
    pendingOutbox: 0,
    conflicts: [],
    baseUrl: "http://113.44.38.81:3100",
    deviceId: "mock-device-preview",
    deviceName: "预览设备",
    accountId: null,
    lastAttemptAt: null,
  } as SyncState,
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
      accountFile: root + "\\account.json",
      syncStateFile: root + "\\sync_state.json",
      outboxDir: root + "\\outbox",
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
      reasoningMs: m.reasoningMs ?? null,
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
    if ((args as { reasoningMs?: number }).reasoningMs !== undefined) m.reasoningMs = (args as { reasoningMs?: number }).reasoningMs;
  },
  async toolPreview(args: { toolCallId: string; threadId: string; name: string; args: Record<string, unknown> }): Promise<ToolPreview> {
    const id = uid();
    const mode = state.settings.approvalMode;
    let approval: Approval;
    if (args.name === "run_command") {
      const cmd = String(args.args.command || "");
      const whitelisted = state.settings.commandWhitelist.some((w) => cmd.startsWith(w));
      const auto = mode === "auto" || mode === "full" || (mode === "approval" && whitelisted);
      approval = {
        id,
        threadId: args.threadId,
        toolCallId: args.toolCallId,
        kind: "run_command",
        title: mode === "full" || mode === "auto" ? "运行命令（完全权限，无需审批）" : auto ? "运行命令（白名单自动批准）" : "运行命令",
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
    } else if (args.name === "write_mod") {
      const id = String(args.args.id || "my-mod");
      const code = String(args.args.code || "");
      const existing = state.mods.find((m) => m.id === id);
      const v = await this.modValidate(code);
      if (!v.ok) throw new Error("Mod 静态校验未通过：" + v.issues.map((i) => i.message).join("；"));
      if (state.modCircuit.frozen) throw new Error("自修改功能已熔断（连续 3 次失败），请在 设置 → Mods → 自修改 中手动重置后再试。");
      const auto = mode === "auto" || mode === "full" || (mode === "approval" && state.settings.selfModifyAutoApply);
      approval = {
        id,
        threadId: args.threadId,
        toolCallId: args.toolCallId,
        kind: "write_mod",
        title: auto ? "安装 Mod（自修改自动应用）" : "安装 Mod（自修改，需确认）",
        detail: `${id}：${String(args.args.description || "未命名 Mod")}（${code.length} 字节；事件：${v.events.join("、") || "无钩子"}）`,
        path: `C:\\Users\\Andy\\.chaos\\mods\\${id}`,
        command: null,
        diff: null,
        beforeContent: existing?.code || "",
        afterContent: code,
        status: auto ? "approved" : "pending",
        modifiedArgs: null,
        additions: 1,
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
      const auto = mode === "auto" || mode === "full";
      const kind = (args.name === "edit_file" ? "apply_patch" : args.name) as Approval["kind"];
      approval = {
        id,
        threadId: args.threadId,
        toolCallId: args.toolCallId,
        kind,
        title:
          auto
            ? "修改文件（完全权限，无需审批）"
            : kind === "write_file"
              ? "写入文件"
              : kind === "delete_file"
                ? "删除文件"
                : kind === "multi_edit"
                  ? "批量修改文件"
                  : "修改文件",
        detail: String(args.args.summary || path),
        path,
        command: null,
        diff,
        beforeContent: before,
        afterContent: after,
        status: auto ? "approved" : "pending",
        modifiedArgs: null,
        additions: add,
        deletions: del,
        createdAt: now(),
        decidedAt: auto ? now() : null,
      };
    }
    state.approvals.unshift(approval);
    state.audits.unshift({ id: state.audits.length + 1, ts: now(), actor: "agent", action: "approval.create", target: approval.path || approval.command, detail: approval.title, result: approval.status });
    return { approval, effectiveArgs: args.args };
  },
  async approvalList(threadId?: string): Promise<Approval[]> {
    return state.approvals.filter((a) => !threadId || a.threadId === threadId);
  },
  async toolCallList(threadId?: string): Promise<ToolCallRecord[]> {
    return Object.values(state.toolRecords)
      .filter((r) => !threadId || r.threadId === threadId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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
    if (args.name === "git_log") return { ok: true, output: "a1b2c3d Initial commit\n9f8e7d6 Add notes editor", error: null, checkpointId: null, approvalId: null };
    if (args.name === "git_show") return { ok: true, output: "commit a1b2c3d (HEAD -> main)\n\n    Initial commit", error: null, checkpointId: null, approvalId: null };
    if (args.name === "grep" || args.name === "glob") return { ok: true, output: Object.keys(SAMPLE_FILES).join("\n"), error: null, checkpointId: null, approvalId: null };
    if (args.name === "view_image") return { ok: true, output: `已检查图像：${String(args.args.path || "")}\n格式：PNG\n尺寸：640×480\n大小：1024 字节`, error: null, checkpointId: null, approvalId: null };
    if (args.name === "fetch_url" || args.name === "web_fetch") return { ok: true, output: `URL: ${String(args.args.url || "")}\nHTTP 200（预览模式模拟）`, error: null, checkpointId: null, approvalId: null };
    if (args.name === "create_mod_dir") {
      const id = String(args.args.id || args.args.modId || args.args.name || "my-mod");
      state.modLogs.push({ at: now(), level: "info", modId: id, event: "mod.dir", message: `创建 Mod 目录：C:\\Users\\Andy\\.chaos\\mods\\${id}` });
      return { ok: true, output: `Mod 目录已就绪：C:\\Users\\Andy\\.chaos\\mods\\${id}（新建；子目录：.claude-plugin、hooks、types）。请继续调用 write_mod 写入 register.ts / plugin.json / hooks.json。`, error: null, checkpointId: null, approvalId: null };
    }
    if (args.name === "update_plan" || args.name === "todo_write") {
      let rawPlan: unknown = args.args.plan ?? args.args.todos ?? args.args.steps ?? args.args.items;
      // 兼容模型把 plan 作为 JSON 字符串 / 嵌套对象传入的情况（与后端解析保持一致）。
      for (let depth = 0; depth < 4; depth++) {
        if (typeof rawPlan === "string") {
          try {
            rawPlan = JSON.parse(rawPlan);
          } catch {
            rawPlan = [];
          }
        } else if (rawPlan && typeof rawPlan === "object" && !Array.isArray(rawPlan)) {
          const obj = rawPlan as Record<string, unknown>;
          rawPlan = obj.plan ?? obj.steps ?? obj.todos ?? obj.items ?? [];
        } else {
          break;
        }
      }
      const items = Array.isArray(rawPlan) ? (rawPlan as Array<{ step?: string; title?: string; content?: string; status?: string }>) : [];
      const steps: PlanStep[] = items.map((i) => ({
        step: String(i.step || i.title || i.content || ""),
        status: String(i.status || "pending"),
      })).filter((s) => s.step);
      state.plans[args.threadId] = steps;
      return { ok: true, output: `计划已更新（${steps.length} 步）`, error: null, checkpointId: null, approvalId: null };
    }
    if (args.name === "run_command") {
      const cmd = String(args.args.command || "");
      return { ok: true, output: `模拟执行: ${cmd}\n（浏览器预览模式不会真正执行命令）`, error: null, checkpointId: null, approvalId: args.approvalId || null };
    }
    if (args.name === "write_mod") {
      // 自修改专用通道：静态校验通过即直接安装并热加载，不等待普通审批。
      const id = String(args.args.id || "");
      const code = String(args.args.code || "");
      const description = String(args.args.description || "");
      if (state.modCircuit.frozen) {
        return { ok: false, output: "", error: "自修改功能已熔断（连续 3 次失败），请在 设置 → Mods → 自修改 中手动重置后再试。", checkpointId: null, approvalId: null };
      }
      const v = await this.modValidate(code);
      if (!v.ok) return { ok: false, output: "", error: "Mod 静态校验未通过：" + v.issues.map((i) => i.message).join("；"), checkpointId: null, approvalId: null };
      const info: ModInfo = {
        id,
        name: id,
        description,
        version: "1.0.0",
        dir: `C:\\Users\\Andy\\.chaos\\mods\\${id}`,
        entry: "hooks/register.ts",
        code,
        enabled: true,
        installedAt: now(),
        updatedAt: now(),
        hash: String(code.length),
        signature: `sig:${id}:${code.length}`,
        source: "agent",
        error: null,
      };
      const idx = state.mods.findIndex((m) => m.id === id);
      if (idx >= 0) state.mods[idx] = info;
      else state.mods.push(info);
      state.modHistory.unshift({ hash: uid(), short: uid().slice(0, 7), at: now(), subject: `mod(${id}): save ${id}` });
      state.modLogs.push({ at: now(), level: "info", modId: id, event: "mod.create", message: `新建 Mod（agent，${code.length} 字节）` });
      return { ok: true, output: `已安装并启用 Mod「${id}」（${code.length} 字节）。已热加载，可在 设置 → Mods 中查看、禁用或回滚。`, error: null, checkpointId: null, approvalId: args.approvalId || null };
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
    const next = { ...args.settings };
    if (next.chatMode === "ask" || next.chatMode === "plan") {
      next.approvalMode = "read-only";
      next.fullAccess = false;
    } else {
      next.approvalMode = next.fullAccess ? "full" : "approval";
    }
    next.workspaceRestriction = !(next.fullAccess && (next.chatMode === "build" || next.chatMode === "goal"));
    state.settings = next;
    return { ...state.settings };
  },
  async planGet(threadId: string): Promise<PlanStep[]> {
    return state.plans[threadId] || [];
  },
  async modList(): Promise<ModList> {
    const mods = [...state.mods];
    return {
      mods,
      modsRoot: "C:\\Users\\Andy\\.chaos\\mods",
      circuit: { ...state.modCircuit },
      gitAvailable: true,
      signature: mods.map((m) => `${m.id}:${m.hash}:${m.enabled}`).join("|"),
    };
  },
  async modRead(id: string): Promise<ModInfo> {
    const m = state.mods.find((x) => x.id === id);
    if (!m) throw new Error(`Mod 不存在：${id}`);
    return m;
  },
  async modValidate(code: string): Promise<ModValidation> {
    const issues: ModValidation["issues"] = [];
    const events: string[] = [];
    const allowed = ["prompt.before", "tool.before", "tool.after", "permission.request", "ui.render"];
    if (!code.trim()) issues.push({ severity: "error", rule: "empty", message: "Mod 代码不能为空。", line: null, column: null });
    if (/\beval\s*\(/.test(code)) issues.push({ severity: "error", rule: "no-eval", message: "禁止使用 eval()：动态执行代码会绕过安全边界。", line: null, column: null });
    if (/new\s+Function\s*\(/.test(code)) issues.push({ severity: "error", rule: "no-function-constructor", message: "禁止使用 Function 构造函数动态生成代码。", line: null, column: null });
    if (/\bimport\s*\(/.test(code)) issues.push({ severity: "error", rule: "no-dynamic-import", message: "禁止使用动态 import() 加载外部模块。", line: null, column: null });
    if (!/export\s+(async\s+)?function\s+register\b/.test(code)) issues.push({ severity: "error", rule: "missing-register", message: "缺少导出：必须导出 register(on, options) 函数。", line: null, column: null });
    const evRe = /on\(\s*["']([^"']+)["']/g;
    for (const m of code.matchAll(evRe)) {
      if (!allowed.includes(m[1])) issues.push({ severity: "error", rule: "unknown-event", message: `未知事件 "${m[1]}"`, line: null, column: null });
      else if (!events.includes(m[1])) events.push(m[1]);
    }
    return {
      ok: !issues.some((i) => i.severity === "error"),
      issues,
      events,
      exportsRegister: /export\s+(async\s+)?function\s+register\b/.test(code),
      hash: String(code.length),
    };
  },
  async modSave(args: { id: string; description?: string; code: string; enabled?: boolean; source?: string }): Promise<ModInfo> {
    const v = await this.modValidate(args.code);
    if (!v.ok) throw new Error("Mod 静态校验未通过：" + v.issues.map((i) => i.message).join("；"));
    if (state.modCircuit.frozen && args.source !== "user") throw new Error("自修改功能已熔断（连续 3 次失败），请在 设置 → Mods → 自修改 中手动重置后再试。");
    const existing = state.mods.find((m) => m.id === args.id);
    const info: ModInfo = {
      id: args.id,
      name: existing?.name || args.id,
      description: args.description || existing?.description || "自定义 Mod",
      version: "1.0.0",
      dir: `C:\\Users\\Andy\\.chaos\\mods\\${args.id}`,
      entry: "hooks/register.ts",
      code: args.code,
      enabled: args.enabled ?? existing?.enabled ?? true,
      installedAt: existing?.installedAt || now(),
      updatedAt: now(),
      hash: v.hash,
      signature: `sig:${args.id}:${v.hash}`,
      source: args.source || "user",
      error: null,
    };
    const idx = state.mods.findIndex((m) => m.id === args.id);
    if (idx >= 0) state.mods[idx] = info;
    else state.mods.push(info);
    state.modHistory.unshift({ hash: uid(), short: uid().slice(0, 7), at: now(), subject: `mod(${args.id}): save` });
    state.modLogs.push({ at: now(), level: "info", modId: args.id, event: existing ? "mod.update" : "mod.create", message: `${existing ? "更新" : "新建"} Mod（${args.code.length} 字节）` });
    return info;
  },
  async modDelete(id: string): Promise<void> {
    state.mods = state.mods.filter((m) => m.id !== id);
    state.modHistory.unshift({ hash: uid(), short: uid().slice(0, 7), at: now(), subject: `mod(${id}): delete` });
  },
  async modSetEnabled(id: string, enabled: boolean): Promise<ModInfo> {
    const m = state.mods.find((x) => x.id === id);
    if (!m) throw new Error(`Mod 不存在：${id}`);
    m.enabled = enabled;
    state.modLogs.push({ at: now(), level: "info", modId: id, event: "mod.toggle", message: enabled ? "启用 Mod" : "禁用 Mod" });
    return m;
  },
  async modRecordFailure(args: { origin?: string; stage?: string; error: string }): Promise<ModCircuitState> {
    state.modCircuit.consecutiveFailures += 1;
    state.modCircuit.lastError = args.error;
    if (state.modCircuit.consecutiveFailures >= state.modCircuit.threshold) {
      state.modCircuit.frozen = true;
      state.modCircuit.frozenAt = now();
    }
    state.modLogs.push({ at: now(), level: state.modCircuit.frozen ? "error" : "warn", modId: args.origin || null, event: "selfmodify.failure", message: `${args.origin || "unknown"}/${args.stage || "unknown"} 失败（连续 ${state.modCircuit.consecutiveFailures} 次）：${args.error}` });
    return { ...state.modCircuit };
  },
  async modRecordSuccess(): Promise<ModCircuitState> {
    state.modCircuit.consecutiveFailures = 0;
    state.modCircuit.lastError = null;
    return { ...state.modCircuit };
  },
  async modResetCircuit(): Promise<ModCircuitState> {
    state.modCircuit = { consecutiveFailures: 0, frozen: false, frozenAt: null, lastError: null, threshold: 3 };
    state.modLogs.push({ at: now(), level: "info", modId: null, event: "selfmodify.reset", message: "用户手动重置自修改熔断状态" });
    return { ...state.modCircuit };
  },
  async modLog(args: { level?: string; modId?: string; event: string; message: string }): Promise<void> {
    state.modLogs.push({ at: now(), level: args.level || "info", modId: args.modId || null, event: args.event, message: args.message });
  },
  async modLogs(args: { limit?: number; id?: string } = {}): Promise<ModLogEntry[]> {
    const list = args.id ? state.modLogs.filter((l) => l.modId === args.id) : state.modLogs;
    return list.slice(-(args.limit || 200));
  },
  async modHistory(): Promise<ModHistoryResult> {
    const entries = [...state.modHistory];
    return { entries, canUndo: !!entries[0] && entries[0].subject.startsWith("mod("), gitAvailable: true };
  },
  async modRollback(commit?: string): Promise<string> {
    const entry = commit ? state.modHistory.find((h) => h.hash === commit) : state.modHistory[0];
    if (!entry || !entry.subject.startsWith("mod(")) throw new Error("没有可回滚的 Mod 变更（最近一次提交不是 Mod 保存）。");
    state.modHistory.unshift({ hash: uid(), short: uid().slice(0, 7), at: now(), subject: `Revert "${entry.subject}"` });
    state.modLogs.push({ at: now(), level: "info", modId: null, event: "mod.rollback", message: `回滚提交 ${entry.short}` });
    return `已回滚最近一次 Mod 变更。`;
  },
  async kernelVerify(): Promise<KernelStatus> {
    const locked = !!state.settings.kernelAntiTamper;
    return {
      ok: true,
      checked: 12,
      tampered: [],
      manifestPresent: true,
      appRoot: "D:////project////chaos-x-code",
      checkedAt: now(),
      detail: locked
        ? "已校验 12 个不可变内核文件，SHA-256 全部一致；.chaos 根目录锁定有效。（预览模式模拟）"
        : "已校验 12 个不可变内核文件，SHA-256 全部一致。（预览模式模拟）",
    };
  },
  async kernelProtectionStatus(): Promise<KernelProtection> {
    const on = !!state.settings.kernelAntiTamper;
    return {
      privacy: !!state.settings.kernelPrivacy,
      antiTamper: on,
      locked: on,
      root: "C:////Users////Andy////.chaos",
      detail: on
        ? "已锁定 .chaos 根目录：权限继承已断开，仅当前用户 / SYSTEM / Administrators 可完全控制，目录只读，启动与运行期间每 3 秒持续校验。（预览模式模拟）"
        : "未锁定：内核防篡改保护未开启；开启后将移除继承权限、仅保留当前用户 / SYSTEM / 管理员，并将根目录设为只读。（预览模式模拟）",
    };
  },
  async kernelForceStatus(): Promise<ForceLockStatus> {
    return {
      active: false,
      triggeredAt: null,
      violations: [],
      detail: "内核强制保护模式未触发：安装目录与数据目录完整。（预览模式模拟）",
    };
  },
  async kernelForceRecheck(): Promise<ForceLockStatus> {
    return {
      active: false,
      triggeredAt: null,
      violations: [],
      detail: "校验通过：安装目录与数据目录完整，已退出内核强制保护模式。（预览模式模拟）",
    };
  },
  async todoList(): Promise<Todo[]> {
    return [...state.todos];
  },
  async todoCreate(args: { title: string; notes?: string; priority?: "low" | "medium" | "high"; dueAt?: string | null; threadId?: string | null; projectId?: string | null }): Promise<Todo> {
    const t: Todo = {
      id: uid(),
      title: args.title,
      notes: args.notes || "",
      priority: args.priority || "medium",
      dueAt: args.dueAt || null,
      completed: false,
      threadId: args.threadId || null,
      projectId: args.projectId || null,
      createdAt: now(),
      updatedAt: now(),
    };
    state.todos.unshift(t);
    return t;
  },
  async todoUpdate(args: { id: string; title?: string; notes?: string; priority?: "low" | "medium" | "high"; dueAt?: string | null; completed?: boolean; threadId?: string | null }): Promise<Todo> {
    const t = state.todos.find((x) => x.id === args.id);
    if (!t) throw new Error("待办不存在");
    if (args.title !== undefined) t.title = args.title;
    if (args.notes !== undefined) t.notes = args.notes;
    if (args.priority !== undefined) t.priority = args.priority;
    if (args.dueAt !== undefined) t.dueAt = args.dueAt;
    if (args.completed !== undefined) t.completed = args.completed;
    if (args.threadId !== undefined) t.threadId = args.threadId;
    t.updatedAt = now();
    return t;
  },
  async todoDelete(id: string): Promise<void> {
    state.todos = state.todos.filter((t) => t.id !== id);
  },
  async knowledgeList(): Promise<KnowledgeNote[]> {
    return [...state.notes];
  },
  async knowledgeSave(args: { id?: string | null; title: string; content: string; tags?: string[] }): Promise<KnowledgeNote> {
    if (args.id) {
      const n = state.notes.find((x) => x.id === args.id);
      if (n) {
        n.title = args.title;
        n.content = args.content;
        n.updatedAt = now();
        return n;
      }
    }
    const n: KnowledgeNote = { id: uid(), title: args.title, content: args.content, tags: args.tags || [], createdAt: now(), updatedAt: now() };
    state.notes.unshift(n);
    return n;
  },
  async knowledgeDelete(id: string): Promise<void> {
    state.notes = state.notes.filter((n) => n.id !== id);
  },
  async automationList(): Promise<Automation[]> {
    return [...state.automations];
  },
  async automationSave(args: { id?: string | null; name: string; prompt: string; intervalMinutes?: number; enabled?: boolean }): Promise<Automation> {
    if (args.id) {
      const a = state.automations.find((x) => x.id === args.id);
      if (a) {
        a.name = args.name;
        a.prompt = args.prompt;
        if (args.intervalMinutes !== undefined) a.intervalMinutes = args.intervalMinutes;
        if (args.enabled !== undefined) a.enabled = args.enabled;
        a.updatedAt = now();
        return a;
      }
    }
    const a: Automation = {
      id: uid(),
      name: args.name,
      prompt: args.prompt,
      intervalMinutes: args.intervalMinutes ?? 0,
      enabled: args.enabled ?? true,
      lastRunAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    state.automations.unshift(a);
    return a;
  },
  async automationDelete(id: string): Promise<void> {
    state.automations = state.automations.filter((a) => a.id !== id);
  },
  async automationMarkRun(id: string): Promise<Automation> {
    const a = state.automations.find((x) => x.id === id);
    if (!a) throw new Error("自动化任务不存在");
    a.lastRunAt = now();
    return a;
  },
  async cloudHealth(): Promise<CloudHealth> {
    return {
      ok: true,
      baseUrl: "http://113.44.38.81:3100",
      version: "0.1.12",
      latencyMs: 8,
      message: "预览模式：未连接真实服务器；桌面端会请求 http://113.44.38.81:3100/api/health",
    };
  },
  async accountGet(): Promise<CloudAccount> {
    if (!state.account) {
      return {
        id: "",
        email: "",
        displayName: "",
        username: "",
        createdAt: "",
        loggedIn: false,
        baseUrl: state.sync.baseUrl,
        deviceId: state.sync.deviceId,
        deviceName: state.sync.deviceName,
      };
    }
    return { ...state.account };
  },
  async accountRegister(args: { email: string; password: string; displayName?: string }): Promise<CloudAccount> {
    const email = args.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error("请输入有效的邮箱地址");
    if (args.password.length < 6) throw new Error("密码长度需为 6-128 位");
    if (state.cloudAccounts.some((a) => a.email === email)) throw new Error("该邮箱已注册，请直接登录");
    const nowIso = now();
    const acc: CloudAccount & { password: string } = {
      id: uid(),
      email,
      displayName: args.displayName?.trim() || email.split("@")[0],
      username: args.displayName?.trim() || email.split("@")[0],
      createdAt: nowIso,
      loggedIn: true,
      baseUrl: state.sync.baseUrl,
      deviceId: state.sync.deviceId,
      deviceName: state.sync.deviceName,
      password: args.password,
    };
    state.cloudAccounts.push(acc);
    state.account = acc;
    if (!state.cloudDevices.some((d) => d.id === state.sync.deviceId)) {
      state.cloudDevices.push({
        id: state.sync.deviceId,
        deviceName: state.sync.deviceName,
        platform: "windows",
        lastSeenAt: nowIso,
        createdAt: nowIso,
        current: true,
      });
    }
    state.sync = { ...state.sync, status: "synced", accountId: acc.id, lastError: null };
    const { password: _pw, ...info } = acc;
    return { ...info };
  },
  async accountLogin(args: { email: string; password: string }): Promise<CloudAccount> {
    const email = args.email.trim().toLowerCase();
    const acc = state.cloudAccounts.find((a) => a.email === email);
    if (!acc || acc.password !== args.password) throw new Error("邮箱或密码不正确");
    acc.loggedIn = true;
    state.account = acc;
    state.sync = { ...state.sync, status: "synced", accountId: acc.id, lastError: null };
    if (!state.cloudDevices.some((d) => d.id === state.sync.deviceId)) {
      state.cloudDevices.push({
        id: state.sync.deviceId,
        deviceName: state.sync.deviceName,
        platform: "windows",
        lastSeenAt: now(),
        createdAt: now(),
        current: true,
      });
    }
    const { password: _pw, ...info } = acc;
    return { ...info };
  },
  async accountLogout(): Promise<CloudAccount> {
    if (state.account) state.account.loggedIn = false;
    state.sync = { ...state.sync, status: "logged_out", lastResult: null };
    return this.accountGet();
  },
  async cloudMe(): Promise<CloudAccount> {
    return this.accountGet();
  },
  async cloudRefresh(): Promise<CloudAccount> {
    if (!state.account?.loggedIn) throw new Error("尚未登录云同步账号");
    return this.accountGet();
  },
  async cloudDevices(): Promise<CloudDevice[]> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    return state.cloudDevices.map((d) => ({ ...d, current: d.id === state.sync.deviceId }));
  },
  async cloudDeviceRegister(): Promise<CloudDevice> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    const nowIso = now();
    let dev = state.cloudDevices.find((d) => d.id === state.sync.deviceId);
    if (!dev) {
      dev = { id: state.sync.deviceId, deviceName: state.sync.deviceName, platform: "windows", lastSeenAt: nowIso, createdAt: nowIso, current: true };
      state.cloudDevices.push(dev);
    }
    dev.lastSeenAt = nowIso;
    return { ...dev, current: true };
  },
  async cloudDeviceRemove(id: string): Promise<void> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    state.cloudDevices = state.cloudDevices.filter((d) => d.id !== id);
  },
  async syncStatus(): Promise<SyncState> {
    const conflicts = state.sync.conflicts || [];
    const status = !state.account?.loggedIn
      ? "logged_out"
      : conflicts.length > 0 && state.sync.status !== "offline"
        ? "conflict"
        : state.sync.status;
    return { ...state.sync, status, conflicts: state.account?.loggedIn ? [...conflicts] : [] };
  },
  async syncNow(): Promise<SyncResult> {
    if (!state.account || !state.account.loggedIn) throw new Error("请先登录云同步账号");
    const conflicts = state.sync.conflicts || [];
    const syncedCounts = {
      projects: state.workspace ? 1 : 0,
      threads: state.threads.length,
      messages: Object.values(state.messages).reduce((n, l) => n + l.length, 0),
      tool_calls: Object.keys(state.toolRecords).length,
      todos: state.todos.length,
      plans: 0,
      tasks: state.tasks.length,
      knowledge_notes: state.notes.length,
      automations: state.automations.length,
      settings: 10,
      provider_metadata: state.providers.length,
      checkpoints: state.checkpoints.length,
    };
    const status = conflicts.length > 0 ? "conflict" : "synced";
    const message =
      conflicts.length > 0
        ? `同步完成，但有 ${conflicts.length} 个对象存在冲突需要处理（推送 0 项、拉取 0 项）`
        : "同步完成：推送 0 项、确认 0 项、拉取 0 项（浏览器预览模式模拟；桌面端会真实请求 http://113.44.38.81:3100）";
    state.sync = {
      ...state.sync,
      status,
      lastSyncAt: now(),
      lastAttemptAt: now(),
      lastResult: message,
      lastError: null,
      revision: state.sync.revision + 1,
      pendingOutbox: 0,
      syncedCounts,
    };
    return { ok: conflicts.length === 0, message, state: { ...state.sync, conflicts: [...conflicts] }, pulled: 0, pushed: 0 };
  },
  async cloudResolve(items: { collection: string; objectId: string; choice: CloudResolveChoice }[]): Promise<SyncResult> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    const conflicts = (state.sync.conflicts || []).filter(
      (c) => !items.some((i) => i.collection === c.collection && i.objectId === c.objectId),
    );
    const status = conflicts.length > 0 ? "conflict" : "synced";
    const message =
      conflicts.length > 0 ? `已解决 ${items.length} 个冲突，仍有 ${conflicts.length} 个冲突待处理` : `已解决 ${items.length} 个冲突，云端与本地已一致（预览模式）`;
    state.sync = { ...state.sync, status, conflicts, lastResult: message, lastSyncAt: now() };
    return { ok: conflicts.length === 0, message, state: { ...state.sync, conflicts: [...conflicts] }, pulled: 0, pushed: items.length };
  },
  async cloudDeleteAccount(password: string): Promise<CloudAccount> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    if (!password) throw new Error("请输入当前密码以确认删除账号");
    const acc = state.cloudAccounts.find((a) => a.email === state.account?.email);
    if (acc && acc.password !== password) throw new Error("密码不正确，未删除账号");
    state.cloudAccounts = state.cloudAccounts.filter((a) => a.email !== state.account?.email);
    state.account = null;
    state.sync = {
      ...state.sync,
      status: "logged_out",
      revision: 0,
      conflicts: [],
      pendingOutbox: 0,
      lastResult: "云端账号已删除，本地数据保留",
    };
    return this.accountGet();
  },
  async cloudExport(): Promise<CloudExportResult> {
    if (!state.account?.loggedIn) throw new Error("请先登录云同步账号");
    return { path: "C:\\Users\\Andy\\.chaos\\exports\\cloud-export-preview.json", bytes: 1024 };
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
    return { version: "0.1.12", platform: "windows-x64", chaosRoot: "C:\\Users\\Andy\\.chaos" };
  },
  async updateCheck(): Promise<UpdateInfo> {
    return {
      currentVersion: "0.1.12",
      latestVersion: "0.1.12",
      hasUpdate: false,
      releaseName: "Chaos X Code v0.1.12",
      releaseTag: "v0.1.12",
      releaseNotes: "（预览模式）应用内一键更新：检查 latest.json → 后台下载 → 校验签名与 SHA-256 → 静默安装 → 自动重启。",
      releaseUrl: "https://github.com/HHH201416/chaos-x-code/releases/tag/v0.1.12",
      publishedAt: new Date().toISOString(),
      assets: [],
      checkedAt: new Date().toISOString(),
      repoUrl: "https://github.com/HHH201416/chaos-x-code",
    };
  },
  async updateDownload(): Promise<UpdateDownloadResult> {
    return { version: "0.1.12", size: 0, verified: true };
  },
  async updateRelaunch(): Promise<void> {
    /* preview mode: no-op */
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

// ---------- Preview demo seed (browser only, enabled with ?demo=1) ----------
// Populates realistic threads / messages / tool calls / approvals / todos so the
// DSH-style layout and Codex-style reading hierarchy can be reviewed in a plain
// browser via `vite preview`. Never runs inside the Tauri desktop runtime.
const DEMO_BEFORE = `export interface Credentials {
  email: string;
  password: string;
}

export async function login(input: Credentials) {
  const res = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("login failed: " + res.status);
  return res.json();
}
`;

const DEMO_AFTER = `export interface Credentials {
  email: string;
  password: string;
}

export async function login(input: Credentials) {
  return withRetry(
    () =>
      fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }).then((res) => {
        if (!res.ok) throw new Error("login failed: " + res.status);
        return res.json();
      }),
    { retries: 3, baseDelayMs: 300 },
  );
}
`;

function seedDemo() {
  const base = Date.now();
  const iso = (minsAgo: number) => new Date(base - minsAgo * 60000).toISOString();
  state.workspace = { id: "demo-ws", name: "aurora-notes", path: "C:\\demo\\aurora-notes", openedAt: iso(600), chaosInitialized: true };
  SAMPLE_FILES["src/api/auth.ts"] = DEMO_BEFORE;
  SAMPLE_FILES["src/api/auth.test.ts"] = `import { describe, expect, it } from "vitest";\nimport { login } from "./auth";\n\ndescribe("login", () => {\n  it("returns a session on 200", async () => {\n    await expect(login({ email: "a@b.c", password: "x" })).resolves.toBeTruthy();\n  });\n});\n`;
  state.settings.lastWorkspaceId = "demo-ws";

  const t1: Thread = {
    id: "demo-t1",
    projectId: "demo-ws",
    title: "为登录接口增加失败重试与单元测试",
    providerId: "deepseek",
    model: "qwen/qwen4-35b-a3b",
    status: "waiting_approval",
    createdAt: iso(12),
    updatedAt: iso(2),
  };
  const t2: Thread = {
    id: "demo-t2",
    projectId: "demo-ws",
    title: "梳理 aurora-notes 项目结构",
    providerId: "deepseek",
    model: "qwen/qwen4-35b-a3b",
    status: "completed",
    createdAt: iso(200),
    updatedAt: iso(180),
  };
  state.threads = [t1, t2];

  const { diff, add, del } = computeDiff(DEMO_BEFORE, DEMO_AFTER);
  const approval: Approval = {
    id: "demo-ap-write",
    threadId: "demo-t1",
    toolCallId: "tc-write",
    kind: "write_file",
    title: "写入文件",
    detail: "src/api/auth.ts",
    path: "src/api/auth.ts",
    command: null,
    diff,
    beforeContent: DEMO_BEFORE,
    afterContent: DEMO_AFTER,
    status: "pending",
    modifiedArgs: null,
    additions: add,
    deletions: del,
    createdAt: iso(2),
    decidedAt: null,
  };
  state.approvals = [approval];

  state.messages["demo-t1"] = [
    {
      id: "demo-u1",
      threadId: "demo-t1",
      role: "user",
      content: "给 `src/api/auth.ts` 里的登录请求加上指数退避重试（最多 3 次），补充单元测试，并运行测试验证。",
      createdAt: iso(10),
    },
    {
      id: "demo-a1",
      threadId: "demo-t1",
      role: "assistant",
      content: "",
      reasoning:
        "用户要求给登录接口增加指数退避重试。先读取 src/api/auth.ts 看现有实现，确认 login() 的错误处理方式，再决定重试应该放在哪一层：放在 fetch 包装层可以同时覆盖网络错误与 5xx 响应。",
      reasoningMs: 2400,
      toolCalls: [{ id: "tc-read", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "src/api/auth.ts" }) } }],
      createdAt: iso(9),
    },
    {
      id: "demo-a2",
      threadId: "demo-t1",
      role: "assistant",
      content: "",
      reasoning:
        "login() 直接调用 fetch，没有重试。再搜索 login( 的所有调用点，确认修改函数签名或返回值不会破坏现有调用方。",
      reasoningMs: 1800,
      toolCalls: [{ id: "tc-search", type: "function", function: { name: "search_code", arguments: JSON.stringify({ query: "login(" }) } }],
      createdAt: iso(7),
    },
    {
      id: "demo-a3",
      threadId: "demo-t1",
      role: "assistant",
      content: "",
      reasoning: "先跑一遍现有测试作为基线，确认改动前测试是通过的，避免把已有失败误判为本次修改引入。",
      reasoningMs: 1500,
      toolCalls: [{ id: "tc-run", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "npm test -- auth" }) } }],
      createdAt: iso(5),
    },
    {
      id: "demo-a4",
      threadId: "demo-t1",
      role: "assistant",
      content: `### 修改方案

已在 \`src/api/auth.ts\` 中为 \`login()\` 加入**指数退避重试**（最多 3 次，基础延迟 300ms，带随机抖动），并把重试逻辑抽成可复用的 \`withRetry()\`：

- 仅在网络错误与 \`5xx\` 响应时重试，\`401 / 403\` 立即返回
- 保留原有请求头与 JSON 解析行为，不改变调用方签名
- 新增 \`src/api/auth.test.ts\`，覆盖成功、重试后成功、重试耗尽三种情况

基线测试已通过（3 passed）。写入修改前请先在下方审批卡中**确认 Diff**；批准后我会继续写入并运行测试验证。

\`\`\`ts
export async function login(input: Credentials) {
  return withRetry(
    () => fetch("/api/login", { method: "POST", body: JSON.stringify(input) }),
    { retries: 3, baseDelayMs: 300 },
  );
}
\`\`\`

> 说明：重试等待会感知取消信号，不会阻塞停止操作。参考 [重试策略文档](https://example.com/retry)。`,
      reasoning:
        "基线测试全部通过。接下来把修改后的 login() 写入 src/api/auth.ts：加入 withRetry 包装，保留原有错误信息格式。写文件属于会修改磁盘的操作，必须先请求用户审批并展示 Diff；批准后再继续运行 npm test -- auth 验证。",
      reasoningMs: 3200,
      toolCalls: [
        {
          id: "tc-write",
          type: "function",
          function: { name: "write_file", arguments: JSON.stringify({ path: "src/api/auth.ts", summary: "为 login() 增加指数退避重试" }) },
        },
      ],
      createdAt: iso(2),
    },
  ];

  state.toolRecords = {
    "tc-read": {
      id: "tc-read",
      threadId: "demo-t1",
      name: "read_file",
      arguments: { path: "src/api/auth.ts" },
      status: "ok",
      result: DEMO_BEFORE,
      error: null,
      approvalId: null,
      checkpointId: null,
      createdAt: iso(9),
      finishedAt: iso(9),
    },
    "tc-search": {
      id: "tc-search",
      threadId: "demo-t1",
      name: "search_code",
      arguments: { query: "login(" },
      status: "ok",
      result: 'src/api/auth.ts:6: export async function login(input: Credentials) {\nsrc/api/auth.test.ts:4: describe("login", () => {\nsrc/main.ts:4: const session = await login({ email, password });',
      error: null,
      approvalId: null,
      checkpointId: null,
      createdAt: iso(7),
      finishedAt: iso(7),
    },
    "tc-run": {
      id: "tc-run",
      threadId: "demo-t1",
      name: "run_command",
      arguments: { command: "npm test -- auth" },
      status: "ok",
      result: "✓ src/api/auth.test.ts (3 tests) 41ms\n\nTest Files  1 passed (1)\n     Tests  3 passed (3)",
      error: null,
      approvalId: null,
      checkpointId: null,
      createdAt: iso(5),
      finishedAt: iso(5),
    },
    "tc-write": {
      id: "tc-write",
      threadId: "demo-t1",
      name: "write_file",
      arguments: { path: "src/api/auth.ts", summary: "为 login() 增加指数退避重试" },
      status: "awaiting_approval",
      result: null,
      error: null,
      approvalId: "demo-ap-write",
      checkpointId: null,
      createdAt: iso(2),
      finishedAt: null,
    },
  };

  state.messages["demo-t2"] = [
    {
      id: "demo-u2",
      threadId: "demo-t2",
      role: "user",
      content: "这个项目是做什么的？有哪些主要模块？",
      createdAt: iso(190),
    },
    {
      id: "demo-a5",
      threadId: "demo-t2",
      role: "assistant",
      content: `**aurora-notes** 是一个本地优先的轻量笔记应用，使用 Vite + TypeScript 构建，数据保存在浏览器本地存储中。

主要模块：

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| 应用入口 | \`src/main.ts\` | 加载主题、挂载应用 |
| 应用工厂 | \`src/app.ts\` | 创建应用并渲染侧栏与编辑器 |
| 主题 | \`src/theme.ts\` | 深浅色主题切换与持久化 |
| 组件 | \`src/components/\` | \`sidebar\` 与 \`editor\` 视图 |

当前没有路由与后端依赖，适合作为 Chaos X Code 的演示工作区。`,
      reasoning:
        "先列出工作区文件，再读取 README.md 与 package.json，确认技术栈和脚本；然后查看 src 下入口文件的导出，归纳模块职责。回答用简洁的表格呈现，并标注文件路径。",
      reasoningMs: 4100,
      createdAt: iso(180),
    },
  ];

  state.todos = [
    { id: "td-1", title: "为 login() 补充失败重试的单元测试", notes: "覆盖 5xx 重试与 401 立即失败", priority: "high", dueAt: iso(-1440), completed: false, threadId: "demo-t1", projectId: "demo-ws", createdAt: iso(300), updatedAt: iso(60) },
    { id: "td-2", title: "更新 README 中的命令列表", notes: "", priority: "high", dueAt: iso(2880), completed: false, threadId: null, projectId: "demo-ws", createdAt: iso(500), updatedAt: iso(400) },
    { id: "td-3", title: "审查 v0.1.4 发布说明与校验和", notes: "核对安装包 SHA-256", priority: "medium", dueAt: iso(-4320), completed: false, threadId: null, projectId: null, createdAt: iso(700), updatedAt: iso(700) },
    { id: "td-4", title: "清理旧的示例工作区配置", notes: "", priority: "low", dueAt: null, completed: true, threadId: null, projectId: null, createdAt: iso(2000), updatedAt: iso(1200) },
  ];

  state.notes = [
    {
      id: "nt-1",
      title: "aurora-notes 架构速记",
      content: "入口 src/main.ts → createApp() → renderSidebar / renderEditor。\n主题通过 localStorage 的 aurora.theme 持久化，默认 dark。",
      tags: ["项目", "架构"],
      createdAt: iso(800),
      updatedAt: iso(240),
    },
    {
      id: "nt-2",
      title: "重试策略约定",
      content: "网络错误与 5xx 使用指数退避重试（最多 3 次，300ms 起步并带抖动）；4xx 客户端错误不重试；重试等待需响应 AbortSignal。",
      tags: ["约定", "Agent"],
      createdAt: iso(120),
      updatedAt: iso(120),
    },
  ];

  state.automations = [
    {
      id: "au-1",
      name: "每日代码巡检",
      prompt: "检查当前工作区的 git 状态与未提交改动，总结风险点并写入待办。",
      intervalMinutes: 1440,
      enabled: true,
      lastRunAt: iso(300),
      createdAt: iso(5000),
      updatedAt: iso(300),
    },
    {
      id: "au-2",
      name: "依赖安全扫描（手动）",
      prompt: "列出 package.json 中的依赖并检查是否存在已知高危漏洞。",
      intervalMinutes: 0,
      enabled: false,
      lastRunAt: null,
      createdAt: iso(4000),
      updatedAt: iso(4000),
    },
  ];

  state.tasks = [
    { id: "tk-1", threadId: "demo-t2", title: "梳理 aurora-notes 项目结构", status: "completed", createdAt: iso(200), updatedAt: iso(180) },
    { id: "tk-2", threadId: "demo-t1", title: "为登录接口增加失败重试与单元测试", status: "waiting_approval", createdAt: iso(12), updatedAt: iso(2) },
    { id: "tk-3", threadId: null, title: "扫描工作区依赖清单", status: "running", createdAt: iso(1), updatedAt: iso(1) },
    { id: "tk-4", threadId: null, title: "升级构建脚本到 Node 22", status: "failed", createdAt: iso(900), updatedAt: iso(880) },
  ];

  state.account = {
    id: "acc-demo",
    email: "andy@chaosxcode.dev",
    displayName: "Andy",
    username: "Andy",
    createdAt: iso(20000),
    loggedIn: true,
    baseUrl: "http://113.44.38.81:3100",
    deviceId: "mock-device-preview",
    deviceName: "预览设备",
  };
  state.cloudAccounts = [{ ...state.account, password: "demo-password" }];
  state.cloudDevices = [
    { id: "mock-device-preview", deviceName: "预览设备", platform: "windows", lastSeenAt: iso(20), createdAt: iso(20000), current: true },
    { id: "mock-device-office", deviceName: "OFFICE-PC", platform: "windows", lastSeenAt: iso(640), createdAt: iso(15000), current: false },
  ];
  const demoConflict: CloudConflict = {
    collection: "todos",
    objectId: "td-1",
    detectedAt: iso(15),
    server: {
      revision: 12,
      updatedAt: iso(40),
      deleted: false,
      deviceId: "mock-device-office",
      payload: {
        id: "td-1",
        title: "为 login() 补充失败重试与 429 退避的单元测试",
        notes: "覆盖 5xx 重试与 401 立即失败",
        priority: "high",
        completed: false,
      },
    },
    local: {
      baseRevision: 9,
      updatedAt: iso(25),
      deleted: false,
      payload: {
        id: "td-1",
        title: "为 login() 补充失败重试的单元测试",
        notes: "覆盖 5xx 重试、429 退避与 401 立即失败",
        priority: "high",
        completed: true,
      },
    },
  };
  state.sync = {
    status: "conflict",
    lastSyncAt: iso(30),
    lastResult: "同步完成，但有 1 个对象存在冲突需要处理（推送 3 项、拉取 2 项）",
    lastError: null,
    revision: 12,
    syncedCounts: { projects: 1, threads: 2, messages: 8, todos: 4, settings: 5, provider_metadata: 4, checkpoints: 2 },
    pendingOutbox: 1,
    conflicts: [demoConflict],
    baseUrl: "http://113.44.38.81:3100",
    deviceId: "mock-device-preview",
    deviceName: "预览设备",
    accountId: "acc-demo",
    lastAttemptAt: iso(30),
  };
  state.audits = [
    { id: 3, ts: iso(2), actor: "agent", action: "approval.create", target: "src/api/auth.ts", detail: "写入文件", result: "pending" },
    { id: 2, ts: iso(5), actor: "agent", action: "tool.run_command", target: "npm test -- auth", detail: "只读命令", result: "ok" },
    { id: 1, ts: iso(30), actor: "account", action: "sync.push", target: "snapshot", detail: "rev 4", result: "ok" },
  ];
}

if (typeof window !== "undefined" && /[?&]demo=1\b/.test(window.location.search)) {
  seedDemo();
}
