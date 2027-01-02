import { create } from "zustand";
import { api } from "../services/api";
import { buildSystemPrompt, MUTATING_TOOLS, toolsForMode } from "../services/tools";
import { gatePermission } from "../kernel/approvalGate";
import { modRuntime } from "../kernel/runtime";
import { testModInSandbox } from "../kernel/sandbox";
import type {
  AccountInfo,
  AppSettings,
  CloudResolveChoice,
  Approval,
  ApprovalMode,
  AuditLog,
  Automation,
  ChaosPaths,
  ChatDone,
  ChatMode,
  Checkpoint,
  DirEntry,
  FilePreview,
  GitStatus,
  KnowledgeNote,
  Message,
  ProviderPatch,
  ProviderSummary,
  SyncState,
  Task,
  TerminalApproval,
  TerminalRun,
  TerminalTab,
  Thread,
  ThreadToolCall,
  Toast,
  Todo,
  TodoPriority,
  ToolCallRecord,
  UpdateInfo,
  UpdateProgress,
  VaultStatus,
  WorkbenchTab,
  WorkspaceInfo,
} from "../services/types";

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

const now = () => new Date().toISOString();

const MODE_HINTS: Record<ChatMode, string> = {
  ask: "只读问答，不修改文件",
  build: "可调用工具，写入与命令需审批",
  plan: "先输出实施计划，不直接改文件",
  goal: "自主多步执行，关键操作仍需审批",
};

const readFlag = (key: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
};
const writeFlag = (key: string, value: boolean) => {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* ignore */
  }
};

interface ActiveDiff {
  key: string;
  title: string;
  path: string;
  original: string;
  modified: string;
  approvalId?: string;
  checkpointId?: string;
  additions: number;
  deletions: number;
  kind: "file" | "git" | "checkpoint";
}

interface RunCtx {
  threadId: string;
  taskId: string | null;
  requestId: string;
  assistantMsgId: string;
  content: string;
  reasoning: string;
  cancelled: boolean;
  pendingApprovalIds: string[];
  reasoningStart: number | null;
  reasoningMs: number | null;
}

interface AppState {
  ready: boolean;
  previewMode: boolean;
  appVersion: string;
  chaosPaths: ChaosPaths | null;

  // providers
  providers: ProviderSummary[];
  vault: Record<string, VaultStatus>;
  selectedProviderId: string;
  selectedModel: string;

  // workspace
  projects: WorkspaceInfo[];
  workspace: WorkspaceInfo | null;
  tree: Record<string, DirEntry[]>;
  treeLoading: Record<string, boolean>;
  expanded: Record<string, boolean>;

  // conversations
  threads: Thread[];
  activeThreadId: string | null;
  messages: Record<string, Message[]>;
  runningThreads: Record<string, string | null>; // threadId -> requestId
  waitingApprovals: Record<string, boolean>; // threadId -> waiting
  tasks: Task[];

  // agent artifacts
  approvals: Approval[];
  toolRecords: Record<string, ToolCallRecord>;
  checkpoints: Checkpoint[];
  audits: AuditLog[];

  // workbench
  activeTab: WorkbenchTab;
  activeDiff: ActiveDiff | null;
  preview: FilePreview | null;
  git: GitStatus | null;
  gitDiffText: string | null;
  gitDiffLoading: boolean;

  // terminal
  terminals: TerminalTab[];
  activeTerminalId: string | null;
  terminalApprovals: TerminalApproval[];

  // settings / ui
  settings: AppSettings;
  settingsModalOpen: boolean;
  /** v0.1.13：WorkBuddy 风格独立设置页（不再作为右侧工作台页签）。 */
  settingsPageOpen: boolean;
  settingsSection: string;
  draft: string;
  toasts: Toast[];
  tokens: { prompt: number; completion: number; context: number };
  sidebarCollapsed: boolean;
  workbenchCollapsed: boolean;

  // v0.1.4: todos / knowledge / automations / account & sync / resource center
  todos: Todo[];
  notes: KnowledgeNote[];
  automations: Automation[];
  account: AccountInfo | null;
  syncState: SyncState | null;
  syncBusy: boolean;
  resourceOpen: boolean;
  resourceTab: "board" | "knowledge" | "plugins" | "automations";
  accountModalOpen: boolean;

  // updates (GitHub Releases)
  updateInfo: UpdateInfo | null;
  updateChecking: boolean;
  updateError: string | null;
  updateModalOpen: boolean;
  updateInstalling: boolean;
  updateStage: "idle" | "checking" | "downloading" | "verifying" | "downloaded" | "installing" | "relaunching" | "error";
  updateDownloaded: number;
  updateTotal: number;
  updatePercent: number;
  updateInstallVersion: string;
  updateMessage: string;

  init: () => Promise<void>;
  setDraft: (v: string) => void;
  clearDiffView: () => void;
  toast: (kind: Toast["kind"], title: string, message?: string) => void;
  dismissToast: (id: string) => void;

  refreshProviders: () => Promise<void>;
  refreshVault: () => Promise<void>;
  selectModel: (providerId: string, model: string) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  saveProviderPatch: (patch: ProviderPatch) => Promise<void>;
  setVaultKey: (providerId: string, secret: string) => Promise<boolean>;
  clearVaultKey: (providerId: string) => Promise<void>;
  checkHealth: (providerId?: string) => Promise<void>;
  setSettingsModal: (open: boolean) => void;
  setSettingsPageOpen: (open: boolean) => void;
  setSettingsSection: (section: string) => void;
  openSettingsPage: (section?: string) => void;

  selectWorkspace: () => Promise<void>;
  openWorkspacePath: (path: string, silent?: boolean) => Promise<boolean>;
  loadDir: (path: string, force?: boolean) => Promise<void>;
  toggleDir: (path: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  openFile: (path: string) => Promise<void>;

  newThread: () => Promise<string>;
  selectThread: (id: string) => Promise<void>;
  deleteThread: (id: string) => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  stopRun: (threadId?: string) => Promise<void>;
  retryGeneration: (assistantMsgId: string) => Promise<void>;
  decideApproval: (approvalId: string, decision: Approval["status"], modifiedArgs?: Record<string, unknown>) => Promise<void>;

  setActiveTab: (tab: WorkbenchTab) => void;
  showApprovalDiff: (approvalId: string) => void;
  showCheckpoint: (checkpointId: string) => void;
  showGitDiff: (path?: string) => Promise<void>;
  rollbackCheckpoint: (checkpointId: string) => Promise<void>;
  refreshGit: () => Promise<void>;
  refreshCheckpoints: () => Promise<void>;

  newTerminal: () => void;
  closeTerminal: (id: string) => void;
  setActiveTerminal: (id: string) => void;
  terminalSubmit: (tabId: string, command: string) => Promise<void>;
  decideTerminalApproval: (approvalId: string, decision: "approved" | "rejected" | "modified", command?: string) => Promise<void>;
  cancelTerminalRun: (runId: string) => Promise<void>;

  exportLogs: () => Promise<void>;
  clearCache: () => Promise<void>;
  refreshAudits: () => Promise<void>;

  // v0.1.4 actions
  toggleSidebar: () => void;
  toggleWorkbench: () => void;
  setChatMode: (mode: ChatMode) => Promise<void>;
  renameThread: (id: string, title: string) => Promise<void>;
  refreshTodos: () => Promise<void>;
  createTodo: (input: { title: string; notes?: string; priority?: TodoPriority; dueAt?: string | null }) => Promise<void>;
  updateTodo: (id: string, patch: { title?: string; notes?: string; priority?: TodoPriority; dueAt?: string | null; completed?: boolean }) => Promise<void>;
  deleteTodo: (id: string) => Promise<void>;
  refreshKnowledge: () => Promise<void>;
  saveKnowledge: (input: { id?: string | null; title: string; content: string; tags?: string[] }) => Promise<KnowledgeNote | null>;
  deleteKnowledge: (id: string) => Promise<void>;
  refreshAutomations: () => Promise<void>;
  saveAutomation: (input: { id?: string | null; name: string; prompt: string; intervalMinutes?: number; enabled?: boolean }) => Promise<Automation | null>;
  deleteAutomation: (id: string) => Promise<void>;
  runAutomation: (id: string) => Promise<void>;
  runDueAutomations: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  registerAccount: (input: { email: string; password: string; displayName?: string }) => Promise<boolean>;
  loginAccount: (input: { email: string; password: string }) => Promise<boolean>;
  logoutAccount: () => Promise<void>;
  /** 真实执行 push（离线队列）+ pull（增量拉取）；silent=true 时不弹成功提示。 */
  syncNow: (opts?: { silent?: boolean }) => Promise<void>;
  /** 把本地 SQLite 中最新数据（含云端刚拉回的全量应用数据）重新加载到界面并恢复工作区 / 会话。 */
  syncHydrate: () => Promise<void>;
  resolveConflicts: (items: { collection: string; objectId: string; choice: CloudResolveChoice }[]) => Promise<boolean>;
  deleteCloudAccount: (password: string) => Promise<boolean>;
  exportCloudData: () => Promise<void>;
  openResource: (tab: "board" | "knowledge" | "plugins" | "automations") => void;
  closeResource: () => void;
  setAccountModalOpen: (open: boolean) => void;
  openWorkbenchTab: (tab: WorkbenchTab) => void;

  checkUpdate: (opts?: { silent?: boolean }) => Promise<UpdateInfo | null>;
  setUpdateModalOpen: (open: boolean) => void;
  openUpdateUrl: (url: string) => Promise<void>;
  startUpdateInstall: () => Promise<void>;
}

// Module-level coordination (not rendered)
const runs = new Map<string, RunCtx>(); // requestId -> ctx
let updateProgressBound = false;
let cloudStateBound = false;
const threadRun = new Map<string, RunCtx>(); // threadId -> ctx (active)
const approvalWaiters = new Map<string, { threadId: string; resolve: (r: { decision: Approval["status"]; modifiedArgs?: Record<string, unknown> }) => void }>();

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

let terminalOutputBound = false;

export const useApp = create<AppState>((set, get) => {
  const defaultSettings: AppSettings = {
    approvalMode: "approval",
    chatMode: "build",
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
  };

  const upsertApproval = (approval: Approval) => {
    set((s) => {
      const exists = s.approvals.some((a) => a.id === approval.id);
      return { approvals: exists ? s.approvals.map((a) => (a.id === approval.id ? approval : a)) : [approval, ...s.approvals] };
    });
  };

  const setRecord = (id: string, patch: Partial<ToolCallRecord>) => {
    set((s) => {
      const base: ToolCallRecord =
        s.toolRecords[id] ||
        {
          id,
          threadId: null,
          name: "",
          arguments: {},
          status: "pending",
          result: null,
          error: null,
          approvalId: null,
          checkpointId: null,
          createdAt: now(),
          finishedAt: null,
        };
      return { toolRecords: { ...s.toolRecords, [id]: { ...base, ...patch } } };
    });
  };

  const setTaskStatus = async (taskId: string | null, status: Task["status"]) => {
    if (!taskId) return;
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status, updatedAt: now() } : t)) }));
    try {
      const t = await api.taskUpdate({ id: taskId, status });
      set((s) => ({ tasks: s.tasks.map((x) => (x.id === t.id ? t : x)) }));
    } catch {
      /* task might have been removed; ignore */
    }
  };

  const updateThreadStatus = async (threadId: string, status: Thread["status"]) => {
    set((s) => ({ threads: s.threads.map((t) => (t.id === threadId ? { ...t, status, updatedAt: now() } : t)) }));
    try {
      await api.threadUpdate({ id: threadId, status });
    } catch {
      /* ignore */
    }
  };

  const buildProviderMessages = (threadId: string): unknown[] => {
    const s = get();
    const msgs = s.messages[threadId] || [];
    const sys = buildSystemPrompt({
      workspacePath: s.workspace?.path || null,
      mode: s.settings.chatMode,
      approvalMode: s.settings.approvalMode,
      chatMode: s.settings.chatMode,
      platform: "Windows x64",
    });
    const out: unknown[] = [{ role: "system", content: sys }];
    for (const m of msgs) {
      if (m.pending || m.error) continue;
      if (m.role === "user") out.push({ role: "user", content: m.content });
      else if (m.role === "assistant") {
        if (m.toolCalls && m.toolCalls.length > 0) {
          out.push({
            role: "assistant",
            content: m.content || "",
            tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: "function", function: { name: tc.function.name, arguments: tc.function.arguments } })),
          });
        } else if (m.content.trim()) {
          out.push({ role: "assistant", content: m.content });
        }
      } else if (m.role === "tool") {
        out.push({ role: "tool", tool_call_id: m.toolCallId || "", content: m.content });
      }
    }
    return out;
  };

  const appendMessage = async (m: Partial<Message> & { threadId: string; role: Message["role"]; content: string }): Promise<Message> => {
    const local: Message = {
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
    set((s) => ({ messages: { ...s.messages, [m.threadId]: [...(s.messages[m.threadId] || []), local] } }));
    try {
      const stored = await api.messageAppend({
        id: local.id,
        threadId: local.threadId,
        role: local.role,
        content: local.content,
        reasoning: local.reasoning,
        toolCalls: local.toolCalls,
        toolCallId: local.toolCallId,
      });
      return stored;
    } catch {
      return local;
    }
  };

  const patchMessage = async (threadId: string, id: string, patch: Partial<Message>) => {
    set((s) => ({
      messages: {
        ...s.messages,
        [threadId]: (s.messages[threadId] || []).map((m) => (m.id === id ? { ...m, ...patch } : m)),
      },
    }));
    try {
      await api.messageUpdate({
        id,
        threadId,
        content: patch.content,
        reasoning: patch.reasoning ?? undefined,
        toolCalls: patch.toolCalls ?? undefined,
        pending: patch.pending,
        error: patch.error,
        reasoningMs: patch.reasoningMs,
      });
    } catch {
      /* local-only update */
    }
  };

  const waitForApproval = (approvalId: string, threadId: string): Promise<{ decision: Approval["status"]; modifiedArgs?: Record<string, unknown> }> =>
    new Promise((resolve) => {
      approvalWaiters.set(approvalId, { threadId, resolve });
      const ctx = threadRun.get(threadId);
      if (ctx) ctx.pendingApprovalIds.push(approvalId);
    });

  const denyWaiter = (approvalId: string) => {
    const w = approvalWaiters.get(approvalId);
    if (w) {
      approvalWaiters.delete(approvalId);
      w.resolve({ decision: "rejected" });
    }
  };

  const executeTool = async (args: {
    threadId: string;
    toolCallId: string;
    name: string;
    toolArgs: Record<string, unknown>;
    approvalId?: string;
  }): Promise<{ output: string; ok: boolean }> => {
    setRecord(args.toolCallId, { status: "running", name: args.name, arguments: args.toolArgs, approvalId: args.approvalId ?? null, threadId: args.threadId });
    let result;
    try {
      result = await api.toolExecute({
        toolCallId: args.toolCallId,
        threadId: args.threadId,
        name: args.name,
        args: args.toolArgs,
        approvalId: args.approvalId,
      });
    } catch (e) {
      result = { ok: false, output: "", error: errMsg(e), checkpointId: null, approvalId: args.approvalId ?? null };
    }
    // tool.after hooks: mods may clean / enrich the tool output.
    let finalOk = result.ok;
    let finalOutput = result.output;
    let finalError = result.error;
    try {
      const after = await modRuntime.runEvent<Record<string, unknown>>("tool.after", {
        name: args.name,
        args: args.toolArgs,
        ok: result.ok,
        output: result.output,
        error: result.error ?? undefined,
      });
      if (after && typeof after === "object") {
        if (typeof after.ok === "boolean") finalOk = after.ok;
        if (typeof after.output === "string") finalOutput = after.output;
        if (typeof after.error === "string") finalError = after.error;
      }
    } catch {
      /* Mod hook failures never break the underlying tool result */
    }
    setRecord(args.toolCallId, {
      status: finalOk ? "ok" : "error",
      result: finalOk ? finalOutput : null,
      error: finalOk ? null : finalError || "执行失败",
      checkpointId: result.checkpointId,
      finishedAt: now(),
    });
    if (result.checkpointId) {
      await get().refreshCheckpoints();
      set((s) => (s.activeDiff ? { activeDiff: { ...s.activeDiff, checkpointId: result.checkpointId || undefined } } : {}));
    }
    if (
      args.name === "write_file" ||
      args.name === "apply_patch" ||
      args.name === "edit_file" ||
      args.name === "multi_edit" ||
      args.name === "delete_file" ||
      args.name === "run_command" ||
      args.name === "shell" ||
      args.name === "rollback"
    ) {
      void get().refreshGit();
      void get().refreshAudits();
    }
    if (args.name === "write_mod" && finalOk) {
      try {
        const mods = await import("./useMods");
        await mods.useMods.getState().refreshAndReload();
      } catch {
        /* mods store is best-effort */
      }
    }
    const text = finalOk ? finalOutput || "(无输出)" : `错误：${finalError || "执行失败"}`;
    return { output: text, ok: finalOk };
  };

  const handleToolCalls = async (ctx: RunCtx, toolCalls: ThreadToolCall[]) => {
    const s = get();
    const threadId = ctx.threadId;
    for (const tc of toolCalls) {
      if (ctx.cancelled) break;
      let name = tc.function.name;
      let toolArgs: Record<string, unknown> = {};
      try {
        toolArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        const msg = await appendMessage({ threadId, role: "tool", content: "工具参数不是合法 JSON，无法执行。", toolCallId: tc.id });
        void msg;
        setRecord(tc.id, { threadId, name, status: "error", error: "参数解析失败", arguments: {} });
        continue;
      }
      setRecord(tc.id, { threadId, name, arguments: toolArgs, status: "pending", createdAt: now() });

      // tool.before hooks: intercept / rewrite the call before preview & execution.
      try {
        const before = await modRuntime.runEvent<Record<string, unknown>>("tool.before", { name, args: toolArgs });
        if (before && typeof before === "object") {
          if (before.blocked === true) {
            const reason = typeof before.reason === "string" && before.reason.trim() ? before.reason : "Mod 阻止了该工具调用";
            setRecord(tc.id, { status: "rejected", error: `Mod 拦截：${reason}`, finishedAt: now() });
            await appendMessage({ threadId, role: "tool", content: `操作被 Mod 拦截：${reason}`, toolCallId: tc.id });
            continue;
          }
          if (typeof before.name === "string" && before.name.trim()) name = before.name.trim();
          if (before.args && typeof before.args === "object" && !Array.isArray(before.args)) {
            toolArgs = before.args as Record<string, unknown>;
          }
        }
      } catch {
        /* fail-open: hook failures are logged by the runtime */
      }
      setRecord(tc.id, { name, arguments: toolArgs });

      const mutating = MUTATING_TOOLS.has(name);
      if (!mutating) {
        const r = await executeTool({ threadId, toolCallId: tc.id, name, toolArgs });
        await appendMessage({ threadId, role: "tool", content: r.output, toolCallId: tc.id });
        continue;
      }

      const mode = get().settings.approvalMode;
      const chatMode = get().settings.chatMode;
      if (mode === "read-only" || chatMode === "ask" || chatMode === "plan") {
        const why =
          chatMode === "ask"
            ? "当前为 Ask 模式（只读问答），禁止修改文件或执行命令。请直接回答用户，或提示切换到 Build 模式。"
            : chatMode === "plan"
              ? "当前为 Plan 模式（先规划不改文件），禁止修改文件或执行命令。请输出实施计划，并提示切换到 Build 模式执行。"
              : "当前处于只读模式，禁止写入文件或执行命令。请先用只读工具分析并告知用户需要切换到 Build 模式。";
        setRecord(tc.id, { status: "rejected", error: chatMode === "ask" ? "Ask 模式已拒绝" : chatMode === "plan" ? "Plan 模式已拒绝" : "只读模式已拒绝", finishedAt: now() });
        await appendMessage({ threadId, role: "tool", content: `操作被拒绝：${why}`, toolCallId: tc.id });
        continue;
      }

      // 专用 Mod 工具 1：create_mod_dir 直接由后端在用户级 %USERPROFILE%\.chaos\mods\<id> 创建目录，
      // 不走普通文件审批、不依赖工作区 `.chaos`。
      if (name === "create_mod_dir") {
        const r = await executeTool({ threadId, toolCallId: tc.id, name, toolArgs });
        await appendMessage({ threadId, role: "tool", content: r.output, toolCallId: tc.id });
        continue;
      }

      // 专用 Mod 工具 2（自修改专用通道）：静态校验 + 沙箱试运行通过后直接写入并热加载，
      // 不进入普通文件审批、不等待审批卡（修复 Goal 模式下卡在“等待审批”的问题）。
      if (name === "write_mod") {
        const modId = String(toolArgs.id || toolArgs.modId || toolArgs.mod_id || toolArgs.name || "").trim() || "mod";
        const code = String(toolArgs.code || toolArgs.source || toolArgs.content || "");
        try {
          const validation = await api.modValidate(code);
          if (!validation.ok) {
            const msg =
              validation.issues
                .filter((i) => i.severity === "error")
                .map((i) => i.message)
                .join("；") || "代码未通过静态校验";
            throw new Error(`静态校验未通过：${msg}`);
          }
          const dry = await testModInSandbox(code, modId);
          if (!dry.ok) throw new Error(`沙箱试运行失败：${dry.error || "未知错误"}`);
        } catch (e) {
          const message = errMsg(e);
          await api.modRecordFailure({ origin: "agent", stage: "preflight", error: message }).catch(() => undefined);
          setRecord(tc.id, { status: "error", error: message, finishedAt: now() });
          await appendMessage({
            threadId,
            role: "tool",
            content: `Mod 自修改预检失败：${message}。请修正代码后重新调用 write_mod（不要改用 write_file / mkdir / shell 操作 .chaos）。`,
            toolCallId: tc.id,
          });
          continue;
        }
        const r = await executeTool({ threadId, toolCallId: tc.id, name, toolArgs });
        await appendMessage({ threadId, role: "tool", content: r.output, toolCallId: tc.id });
        continue;
      }

      // Preview + approval record (backend decides auto-approval by mode / whitelist)
      setRecord(tc.id, { status: "awaiting_approval" });
      let preview;
      try {
        preview = await api.toolPreview({ toolCallId: tc.id, threadId, name, args: toolArgs });
      } catch (e) {
        const message = errMsg(e);
        if (name === "write_mod") {
          await api.modRecordFailure({ origin: "agent", stage: "preview", error: message }).catch(() => undefined);
        }
        setRecord(tc.id, { status: "error", error: message, finishedAt: now() });
        await appendMessage({ threadId, role: "tool", content: `审批创建失败：${message}`, toolCallId: tc.id });
        continue;
      }
      let approval = preview.approval;
      upsertApproval(approval);
      let effectiveArgs = preview.effectiveArgs;
      let approvalId: string | undefined = approval.id;

      if (name !== "write_mod" && approval.kind !== "run_command" && approval.beforeContent !== null && approval.afterContent !== null) {
        set({
          activeDiff: {
            key: approval.id,
            title: approval.title,
            path: approval.path || "",
            original: approval.beforeContent,
            modified: approval.afterContent,
            approvalId: approval.id,
            additions: approval.additions,
            deletions: approval.deletions,
            kind: "file",
          },
          activeTab: "diff",
        });
      }

      // permission.request hooks: mods may approve or deny a pending request.
      let gateReason = "";
      if (approval.status === "pending" && modRuntime.isActive()) {
        const gate = await gatePermission({
          kind: approval.kind,
          title: approval.title,
          detail: approval.detail,
          path: approval.path,
          command: approval.command,
        });
        gateReason = gate.reason || "";
        if (gate.decision !== "ask") {
          try {
            const decided = await api.approvalDecide({
              approvalId: approval.id,
              decision: gate.decision === "approve" ? "approved" : "rejected",
            });
            approval = decided;
            upsertApproval(decided);
          } catch (e) {
            void e;
          }
        }
      }
      if (approval.status === "rejected") {
        setRecord(tc.id, { status: "rejected", error: "Mod 拒绝了该操作", finishedAt: now() });
        await appendMessage({
          threadId,
          role: "tool",
          content: `操作被 Mod 拒绝（permission.request）：${gateReason || approval.title}`,
          toolCallId: tc.id,
        });
        continue;
      }

      if (approval.status === "pending") {
        await updateThreadStatus(threadId, "waiting_approval");
        await setTaskStatus(ctx.taskId, "waiting_approval");
        set((st) => ({ waitingApprovals: { ...st.waitingApprovals, [threadId]: true } }));
        const decision = await waitForApproval(approval.id, threadId);
        set((st) => ({ waitingApprovals: { ...st.waitingApprovals, [threadId]: false } }));
        await setTaskStatus(ctx.taskId, "running");
        await updateThreadStatus(threadId, "running");
        if (ctx.cancelled || decision.decision === "rejected") {
          setRecord(tc.id, { status: "rejected", error: "用户拒绝", finishedAt: now() });
          await appendMessage({
            threadId,
            role: "tool",
            content: ctx.cancelled ? "操作已取消：用户停止了任务。" : "操作被拒绝：用户拒绝了该操作，未对工作区做任何修改。请调整方案或询问用户意见。",
            toolCallId: tc.id,
          });
          continue;
        }
        if (decision.decision === "modified" && decision.modifiedArgs) {
          effectiveArgs = { ...effectiveArgs, ...decision.modifiedArgs };
        }
      }

      if (ctx.cancelled) {
        setRecord(tc.id, { status: "rejected", error: "任务已取消", finishedAt: now() });
        await appendMessage({ threadId, role: "tool", content: "操作已取消：用户停止了任务。", toolCallId: tc.id });
        continue;
      }

      const r = await executeTool({ threadId, toolCallId: tc.id, name, toolArgs: effectiveArgs, approvalId });
      approvalId = undefined;
      await appendMessage({ threadId, role: "tool", content: r.output, toolCallId: tc.id });
    }
  };

  const runLoop = async (threadId: string, taskId: string | null) => {
    const state = get();
    const providerId = state.selectedProviderId;
    const model = state.selectedModel;
    let finalStatus: Task["status"] = "completed";

    // No hard cap on tool-call rounds: the agent keeps working until it finishes
    // its answer or the user stops it. Progress is unbounded by design.
    for (let iter = 0; ; iter++) {
      const cur = get();
      const messages = buildProviderMessages(threadId);
      // prompt.before hooks: rewrite the latest user prompt before sending.
      try {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i] as { role?: string; content?: unknown };
          if (m.role === "user" && typeof m.content === "string") {
            const rewritten = await modRuntime.runEvent<Record<string, unknown>>("prompt.before", {
              text: m.content,
              threadId,
            });
            if (rewritten && typeof rewritten.text === "string" && rewritten.text.length > 0) {
              m.content = rewritten.text;
            }
            break;
          }
        }
      } catch {
        /* fail-open */
      }
      const requestId = uid();
      const assistantMsgId = uid();
      await appendMessage({ id: assistantMsgId, threadId, role: "assistant", content: "", pending: true });
      const ctx: RunCtx = {
        threadId,
        taskId,
        requestId,
        assistantMsgId,
        content: "",
        reasoning: "",
        cancelled: false,
        pendingApprovalIds: [],
        reasoningStart: null,
        reasoningMs: null,
      };
      runs.set(requestId, ctx);
      threadRun.set(threadId, ctx);
      set((s) => ({ runningThreads: { ...s.runningThreads, [threadId]: requestId }, waitingApprovals: { ...s.waitingApprovals, [threadId]: false } }));

      let done: ChatDone | null = null;
      try {
        const chatModeNow = get().settings.chatMode;
        done = await api.providerChatStream({ requestId, providerId, model, messages, tools: toolsForMode(chatModeNow) }, (c) => {
          ctx.content += c.delta || "";
          ctx.reasoning += c.reasoning || "";
          if (c.reasoning && ctx.reasoningStart === null) ctx.reasoningStart = Date.now();
          if (!c.reasoning && c.delta && ctx.reasoning && ctx.reasoningMs === null) {
            ctx.reasoningMs = Math.max(1, Date.now() - ctx.reasoningStart!);
          }
          const threadIdLocal = ctx.threadId;
          const msgId = ctx.assistantMsgId;
          set((s) => ({
            messages: {
              ...s.messages,
              [threadIdLocal]: (s.messages[threadIdLocal] || []).map((m) =>
                m.id === msgId
                  ? { ...m, content: ctx.content, reasoning: ctx.reasoning || null, pending: true, reasoningMs: ctx.reasoningMs }
                  : m,
              ),
            },
          }));
        });
      } catch (e) {
        const cancelled = ctx.cancelled || errMsg(e) === "cancelled";
        await patchMessage(threadId, assistantMsgId, {
          content: ctx.content + (cancelled ? "\n\n*（已停止生成）*" : ctx.content ? `\n\n> 请求中断：${errMsg(e)}` : `请求失败：${errMsg(e)}`),
          reasoning: ctx.reasoning || null,
          pending: false,
          error: !cancelled,
        });
        if (!cancelled) {
          get().toast("error", "模型请求失败", errMsg(e));
        }
        runs.delete(requestId);
        threadRun.delete(threadId);
        set((s) => ({ runningThreads: { ...s.runningThreads, [threadId]: null } }));
        finalStatus = cancelled ? "cancelled" : "failed";
        await updateThreadStatus(threadId, cancelled ? "cancelled" : "failed");
        await setTaskStatus(taskId, finalStatus);
        return;
      }

      const tcList = done.toolCalls || [];
      if ((done.reasoning || ctx.reasoning) && ctx.reasoningMs === null && ctx.reasoningStart !== null) {
        ctx.reasoningMs = Math.max(1, Date.now() - ctx.reasoningStart);
      }
      await patchMessage(threadId, assistantMsgId, {
        content: done.content || ctx.content,
        reasoning: done.reasoning || ctx.reasoning || null,
        reasoningMs: ctx.reasoningMs,
        toolCalls: tcList.length
          ? tcList.map((tc) => ({ id: tc.id, type: "function" as const, function: { name: tc.name, arguments: tc.arguments } }))
          : null,
        pending: false,
      });
      if (done.usage) {
        set((s) => ({
          tokens: {
            prompt: s.tokens.prompt + (done!.usage?.promptTokens || 0),
            completion: s.tokens.completion + (done!.usage?.completionTokens || 0),
            context: done!.usage?.promptTokens || s.tokens.context,
          },
        }));
      }

      if (tcList.length > 0 && !ctx.cancelled) {
        runs.delete(requestId);
        await handleToolCalls(ctx, tcList.map((tc) => ({ id: tc.id, type: "function" as const, function: { name: tc.name, arguments: tc.arguments } })));
        threadRun.delete(threadId);
        set((s) => ({ runningThreads: { ...s.runningThreads, [threadId]: null } }));
        if (ctx.cancelled) {
          finalStatus = "cancelled";
          await updateThreadStatus(threadId, "cancelled");
          await setTaskStatus(taskId, "cancelled");
          return;
        }
        continue; // feed tool results back to the model
      }

      runs.delete(requestId);
      threadRun.delete(threadId);
      set((s) => ({ runningThreads: { ...s.runningThreads, [threadId]: null } }));
      if (ctx.cancelled) {
        finalStatus = "cancelled";
        await updateThreadStatus(threadId, "cancelled");
      } else {
        finalStatus = "completed";
        await updateThreadStatus(threadId, "completed");
      }
      await setTaskStatus(taskId, finalStatus);
      return;
    }
  };

  const terminalPatchRun = (runId: string, patch: Partial<TerminalRun>) => {
    set((s) => ({
      terminals: s.terminals.map((t) => ({
        ...t,
        runs: t.runs.map((r) => (r.id === runId ? { ...r, ...patch } : r)),
      })),
    }));
  };

  const runTerminalCommand = async (tabId: string, runId: string, command: string, cwd: string, approvalId?: string) => {
    const execId = runId;
    terminalPatchRun(runId, { status: "running", command, approvalId: approvalId ?? null });
    try {
      const res = await api.runCommand({ command, cwd, approvalId, execId, threadId: "terminal" });
      set((s) => ({
        terminals: s.terminals.map((t) => ({
          ...t,
          runs: t.runs.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  status: (res.exitCode === 0 || res.exitCode === null ? "done" : "error") as TerminalRun["status"],
                  output: r.output && r.output.length >= res.output.length ? r.output : res.output,
                  exitCode: res.exitCode,
                }
              : r,
          ),
        })),
      }));
      void get().refreshGit();
      void get().refreshAudits();
    } catch (e) {
      terminalPatchRun(runId, { status: "error", output: `执行失败：${errMsg(e)}\n`, exitCode: null });
    }
  };

  return {
    ready: false,
    previewMode: !api.isDesktop,
    appVersion: "0.1.13",
    chaosPaths: null,

    providers: [],
    vault: {},
    selectedProviderId: "deepseek",
    selectedModel: "deepseek-chat",

    projects: [],
    workspace: null,
    tree: {},
    treeLoading: {},
    expanded: {},

    threads: [],
    activeThreadId: null,
    messages: {},
    runningThreads: {},
    waitingApprovals: {},
    tasks: [],

    approvals: [],
    toolRecords: {},
    checkpoints: [],
    audits: [],

    activeTab: "files",
    activeDiff: null,
    preview: null,
    git: null,
    gitDiffText: null,
    gitDiffLoading: false,

    terminals: [],
    activeTerminalId: null,
    terminalApprovals: [],

    settings: defaultSettings,
    settingsModalOpen: false,
    settingsPageOpen: false,
    settingsSection: "general",
    draft: "",
    toasts: [],
    tokens: { prompt: 0, completion: 0, context: 0 },
    sidebarCollapsed: readFlag("chaos.ui.sidebarCollapsed", false),
    workbenchCollapsed: readFlag("chaos.ui.workbenchCollapsed", false),
    todos: [],
    notes: [],
    automations: [],
    account: null,
    syncState: null,
    syncBusy: false,
    resourceOpen: false,
    resourceTab: "board",
    accountModalOpen: false,

    updateInfo: null,
    updateChecking: false,
    updateError: null,
    updateModalOpen: false,
    updateInstalling: false,
    updateStage: "idle",
    updateDownloaded: 0,
    updateTotal: 0,
    updatePercent: 0,
    updateInstallVersion: "",
    updateMessage: "",

    setDraft: (v) => set({ draft: v }),
    clearDiffView: () => set({ activeDiff: null, gitDiffText: null }),

    init: async () => {
      if (!cloudStateBound) {
        cloudStateBound = true;
        // 后端自动同步（5 秒防抖 / 离线退避 / 冲突变化）推送的实时状态。
        api.onCloudState((next) => {
          set({ syncState: next });
          if (next.status === "logged_out") {
            void api
              .accountGet()
              .then((acc) => set({ account: acc }))
              .catch(() => undefined);
          }
        });
        // 后台定时拉取或其他设备写入后，后端通知前端立即把新数据加载到界面（无需手动点同步）。
        api.onCloudDataChanged(() => {
          void get().syncHydrate();
        });
      }
      if (!terminalOutputBound) {
        terminalOutputBound = true;
        api.onCommandOutput((e) => {
          set((s) => ({
            terminals: s.terminals.map((t) => ({
              ...t,
              runs: t.runs.map((r) => (r.id === e.execId ? { ...r, output: r.output + e.data } : r)),
            })),
          }));
        });
      }
      try {
        const [paths, settings, providers, vaultList, projects, threads, tasks, checkpoints, approvals, todos, notes, automations, account, syncState] = await Promise.all([
          api.chaosInit(),
          api.settingsGet(),
          api.providerList(),
          api.vaultStatus(),
          api.workspaceList(),
          api.threadList(),
          api.taskList(),
          api.checkpointList(),
          api.approvalList(),
          api.todoList().catch(() => [] as Todo[]),
          api.knowledgeList().catch(() => [] as KnowledgeNote[]),
          api.automationList().catch(() => [] as Automation[]),
          api.accountGet().catch(() => null),
          api.syncStatus().catch(() => null),
        ]);
        const vault: Record<string, VaultStatus> = {};
        vaultList.forEach((v) => (vault[v.providerId] = v));

        // pick provider: default -> first ready -> first
        let providerId = settings.defaultProvider || "deepseek";
        let prov = providers.find((p) => p.id === providerId);
        if (!prov || prov.status !== "ready") {
          const ready = providers.filter((p) => p.status === "ready").sort((a, b) => a.priority - b.priority)[0];
          if (ready) {
            providerId = ready.id;
            prov = ready;
          }
        }
        const model = prov ? (prov.models.some((m) => m.id === settings.defaultModel) ? settings.defaultModel : prov.defaultModel || prov.models[0]?.id || "") : "";
        const info = await api.appInfo().catch(() => ({ version: "0.1.13", platform: "windows-x64", chaosRoot: paths.root }));

        set({
          chaosPaths: paths,
          settings,
          providers,
          vault,
          projects,
          selectedProviderId: providerId,
          selectedModel: model,
          threads,
          tasks,
          checkpoints,
          approvals: approvals.filter((a) => a.status === "pending" || a.status === "approved"),
          todos,
          notes,
          automations,
          account,
          syncState,
          appVersion: info.version || "0.1.13",
          ready: true,
        });

        // Restore workspace
        const last = projects.find((p) => p.id === settings.lastWorkspaceId) || projects[0];
        if (last) {
          try {
            await get().openWorkspacePath(last.path);
          } catch {
            /* workspace folder may no longer exist */
          }
        }
        const firstThread = threads[0];
        if (firstThread) await get().selectThread(firstThread.id);
        void get().refreshAudits();
        // v0.1.6：已登录时启动自动校验登录态（GET /api/auth/me）并执行一次增量同步（push + pull）。
        if (get().account?.loggedIn) {
          void (async () => {
            try {
              const verified = await api.cloudMe();
              if (!verified.loggedIn) {
                set({ account: verified, syncState: await api.syncStatus().catch(() => null) });
                get().toast("warning", "云同步登录已失效", "请重新登录账号以继续同步");
                return;
              }
              set({ account: verified });
              await get().syncNow({ silent: true });
            } catch {
              /* 离线时保持本地状态，后台自动同步会继续按退避策略重试 */
            }
          })();
        }
        // 启动后静默检查 GitHub 新版本；不打断当前操作，仅记录状态与提示。
        window.setTimeout(() => {
          void get().checkUpdate({ silent: true });
        }, 1600);
      } catch (e) {
        set({ ready: true });
        get().toast("error", "初始化失败", errMsg(e));
      }
    },

    toast: (kind, title, message) => {
      const id = uid();
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, title, message }] }));
      window.setTimeout(() => get().dismissToast(id), kind === "error" ? 7000 : 4200);
    },
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    refreshProviders: async () => {
      const providers = await api.providerList();
      set({ providers });
      // Validate current selection; fall back to a ready provider if needed.
      const cur = get();
      let p = providers.find((x) => x.id === cur.selectedProviderId);
      if (!p || p.status !== "ready") {
        const ready = providers.filter((x) => x.status === "ready").sort((a, b) => a.priority - b.priority)[0];
        if (ready && ready.id !== cur.selectedProviderId) {
          const model = ready.models.some((m) => m.id === cur.selectedModel) ? cur.selectedModel : ready.defaultModel || ready.models[0]?.id || "";
          set({ selectedProviderId: ready.id, selectedModel: model });
          get().toast("info", "已切换 Provider", `当前 Provider 不可用，已降级到 ${ready.name} / ${model}`);
        } else if (ready && !ready.models.some((m) => m.id === cur.selectedModel)) {
          set({ selectedModel: ready.defaultModel || ready.models[0]?.id || "" });
        }
      }
    },
    refreshVault: async () => {
      const list = await api.vaultStatus();
      const vault: Record<string, VaultStatus> = {};
      list.forEach((v) => (vault[v.providerId] = v));
      set({ vault });
    },
    selectModel: async (providerId, model) => {
      set({ selectedProviderId: providerId, selectedModel: model });
      const s = get();
      const next = { ...s.settings, defaultProvider: providerId, defaultModel: model };
      set({ settings: next });
      try {
        await api.settingsSet(next);
      } catch {
        /* ignore */
      }
      const tid = s.activeThreadId;
      if (tid) {
        try {
          await api.threadUpdate({ id: tid, providerId, model });
          set((st) => ({ threads: st.threads.map((t) => (t.id === tid ? { ...t, providerId, model } : t)) }));
        } catch {
          /* ignore */
        }
      }
    },
    updateSettings: async (patch) => {
      const next = { ...get().settings, ...patch };
      if (next.chatMode === "ask" || next.chatMode === "plan") {
        next.approvalMode = "read-only";
        next.fullAccess = false;
      } else if (patch.chatMode || patch.fullAccess !== undefined || patch.approvalMode !== undefined) {
        next.fullAccess = !!next.fullAccess;
        next.approvalMode = next.fullAccess ? "full" : "approval";
      }
      // v0.1.12：完全权限解除工作区沙箱（后端按同一规则计算并持久化）。
      next.workspaceRestriction = !(next.fullAccess && (next.chatMode === "build" || next.chatMode === "goal"));
      set({ settings: next });
      try {
        await api.settingsSet(next);
      } catch (e) {
        get().toast("error", "保存设置失败", errMsg(e));
        // 后端已回滚（例如无法锁定 .chaos 根目录），以真实持久化状态为准。
        try {
          const actual = await api.settingsGet();
          set({ settings: actual });
        } catch {
          /* ignore */
        }
      }
      if (patch.workbuddyConsent !== undefined || patch.approvalMode !== undefined) {
        await get().refreshProviders().catch(() => {});
      }
    },
    saveProviderPatch: async (patch) => {
      try {
        const providers = await api.providerUpdate(patch);
        set({ providers });
        const cur = get();
        const p = providers.find((x) => x.id === cur.selectedProviderId);
        if (p && p.id === patch.id && p.status === "ready" && !p.models.some((m) => m.id === cur.selectedModel)) {
          const model = p.defaultModel || p.models[0]?.id || "";
          set({ selectedModel: model });
        }
        get().toast("success", "Provider 配置已保存");
        await get().refreshProviders();
      } catch (e) {
        get().toast("error", "保存 Provider 配置失败", errMsg(e));
      }
    },
    setVaultKey: async (providerId, secret) => {
      try {
        const st = await api.vaultSet(providerId, secret);
        set((s) => ({ vault: { ...s.vault, [providerId]: st } }));
        await get().refreshProviders();
        get().toast("success", "密钥已加密保存", "密钥由 Rust 后端使用 AES-256-GCM 加密存储，前端不再持有明文。");
        return st.configured;
      } catch (e) {
        get().toast("error", "保存密钥失败", errMsg(e));
        return false;
      }
    },
    clearVaultKey: async (providerId) => {
      try {
        const st = await api.vaultDelete(providerId);
        set((s) => ({ vault: { ...s.vault, [providerId]: st } }));
        await get().refreshProviders();
        get().toast("info", "密钥已清除");
      } catch (e) {
        get().toast("error", "清除密钥失败", errMsg(e));
      }
    },
    checkHealth: async (providerId) => {
      try {
        const list = await api.providerHealth(providerId);
        await get().refreshProviders();
        const okCount = list.filter((h) => h.ok).length;
        if (list.length === 1) {
          get().toast(list[0].ok ? "success" : "warning", `${list[0].id} 健康检查：${list[0].ok ? "可用" : "不可用"}`, `${list[0].message}${list[0].latencyMs !== null ? ` · ${list[0].latencyMs}ms` : ""}`);
        } else {
          get().toast("info", "健康检查完成", `${okCount}/${list.length} 个 Provider 可用`);
        }
      } catch (e) {
        get().toast("error", "健康检查失败", errMsg(e));
      }
    },
    setSettingsModal: (open) => set({ settingsModalOpen: open }),
    setSettingsPageOpen: (open) => set({ settingsPageOpen: open }),
    setSettingsSection: (section) => set({ settingsSection: section }),
    openSettingsPage: (section) => set({ settingsPageOpen: true, settingsSection: section || get().settingsSection || "general" }),

    selectWorkspace: async () => {
      const path = await api.pickWorkspaceDirectory();
      if (!path) return;
      await get().openWorkspacePath(path);
    },
    openWorkspacePath: async (path, silent) => {
      try {
        const ws = await api.workspaceOpen(path);
        const projects = await api.workspaceList();
        const nextSettings = { ...get().settings, lastWorkspaceId: ws.id };
        set({
          workspace: ws,
          projects,
          tree: {},
          expanded: {},
          preview: null,
          activeDiff: null,
          gitDiffText: null,
          settings: nextSettings,
        });
        void api.settingsSet(nextSettings).catch(() => {});
        await get().loadDir("");
        await get().refreshGit();
        await get().refreshCheckpoints();
        return true;
      } catch (e) {
        if (!silent) get().toast("error", "打开工作区失败", errMsg(e));
        return false;
      }
    },
    loadDir: async (path, force) => {
      const s = get();
      if (!s.workspace) return;
      if (s.tree[path] && !force) return;
      set((st) => ({ treeLoading: { ...st.treeLoading, [path]: true } }));
      try {
        const listing = await api.listDirectory(path);
        set((st) => ({ tree: { ...st.tree, [path]: listing.entries }, treeLoading: { ...st.treeLoading, [path]: false } }));
      } catch (e) {
        set((st) => ({ treeLoading: { ...st.treeLoading, [path]: false } }));
        get().toast("error", "读取目录失败", errMsg(e));
      }
    },
    toggleDir: async (path) => {
      const s = get();
      const open = !!s.expanded[path];
      set({ expanded: { ...s.expanded, [path]: !open } });
      if (!open) await get().loadDir(path);
    },
    refreshTree: async () => {
      const s = get();
      if (!s.workspace) return;
      const dirs = Object.keys(s.tree);
      await Promise.all(dirs.map((d) => get().loadDir(d, true)));
      if (dirs.length === 0) await get().loadDir("");
    },
    openFile: async (path) => {
      try {
        const file = await api.readFile(path);
        set({ preview: file, activeTab: "files", workbenchCollapsed: false });
        writeFlag("chaos.ui.workbenchCollapsed", false);
      } catch (e) {
        get().toast("error", "无法预览文件", errMsg(e));
      }
    },

    newThread: async () => {
      const s = get();
      try {
        const t = await api.threadCreate({
          projectId: s.workspace?.id ?? null,
          title: "新线程",
          providerId: s.selectedProviderId,
          model: s.selectedModel,
        });
        set((st) => ({ threads: [t, ...st.threads], activeThreadId: t.id, messages: { ...st.messages, [t.id]: [] }, activeTab: st.activeTab }));
        return t.id;
      } catch (e) {
        get().toast("error", "创建线程失败", errMsg(e));
        return "";
      }
    },
    selectThread: async (id) => {
      set({ activeThreadId: id });
      try {
        const [msgs, records] = await Promise.all([
          api.messageList(id),
          api.toolCallList(id).catch(() => [] as ToolCallRecord[]),
        ]);
        set((s) => {
          // Keep live in-memory records (possibly streaming) and backfill persisted ones
          // so historical tool cards show their real status, arguments and results.
          const merged = { ...s.toolRecords };
          for (const r of records) if (!merged[r.id]) merged[r.id] = r;
          return { messages: { ...s.messages, [id]: msgs }, toolRecords: merged };
        });
        const t = get().threads.find((x) => x.id === id);
        if (t?.providerId && t.providerId !== get().selectedProviderId) {
          const p = get().providers.find((x) => x.id === t.providerId);
          if (p && p.status === "ready" && t.model) {
            set({ selectedProviderId: t.providerId, selectedModel: t.model });
          }
        }
      } catch (e) {
        get().toast("error", "加载会话失败", errMsg(e));
      }
    },
    deleteThread: async (id) => {
      try {
        await api.threadDelete(id);
        const s = get();
        const remaining = s.threads.filter((t) => t.id !== id);
        const msgs = { ...s.messages };
        delete msgs[id];
        let active = s.activeThreadId;
        if (active === id) {
          active = remaining[0]?.id ?? null;
        }
        set({ threads: remaining, messages: msgs, activeThreadId: active });
        if (active) await get().selectThread(active);
      } catch (e) {
        get().toast("error", "删除线程失败", errMsg(e));
      }
    },

    sendMessage: async (text) => {
      const content = text.trim();
      if (!content) return;
      const s = get();
      if (s.runningThreads[s.activeThreadId || ""]) return;
      const prov = s.providers.find((p) => p.id === s.selectedProviderId);
      if (!prov || prov.status !== "ready") {
        get().toast("warning", "当前 Provider 不可用", prov ? prov.reason : "请先在设置中配置 Provider 与密钥");
        set({ settingsModalOpen: get().vault.deepseek?.configured ? false : true });
        return;
      }
      if (!s.selectedModel) {
        get().toast("warning", "请先选择模型");
        return;
      }
      let threadId = s.activeThreadId;
      if (!threadId) {
        threadId = await get().newThread();
        if (!threadId) return;
      }
      const thread = get().threads.find((t) => t.id === threadId);
      if (thread && (thread.title === "新线程" || !thread.title)) {
        const title = content.replace(/\s+/g, " ").slice(0, 26);
        try {
          const updated = await api.threadUpdate({ id: threadId, title, providerId: s.selectedProviderId, model: s.selectedModel });
          set((st) => ({ threads: st.threads.map((t) => (t.id === threadId ? updated : t)) }));
        } catch {
          /* ignore */
        }
      }
      await appendMessage({ threadId, role: "user", content });
      let taskId: string | null = null;
      try {
        const task = await api.taskCreate({ threadId, title: content.replace(/\s+/g, " ").slice(0, 40) });
        taskId = task.id;
        set((st) => ({ tasks: [task, ...st.tasks] }));
      } catch {
        /* task record is best-effort */
      }
      await updateThreadStatus(threadId, "running");
      await runLoop(threadId, taskId);
    },

    stopRun: async (threadId) => {
      const tid = threadId || get().activeThreadId || "";
      const ctx = threadRun.get(tid);
      if (!ctx) return;
      ctx.cancelled = true;
      // reject pending approvals for this thread
      [...approvalWaiters.entries()].forEach(([aid, w]) => {
        if (w.threadId === tid) denyWaiter(aid);
      });
      try {
        await api.providerCancel(ctx.requestId);
      } catch {
        /* already finished */
      }
      runs.delete(ctx.requestId);
      try {
        await api.commandCancel(ctx.requestId);
      } catch {
        /* ignore */
      }
    },

    retryGeneration: async (assistantMsgId) => {
      const s = get();
      const tid = s.activeThreadId;
      if (!tid) return;
      if (s.runningThreads[tid]) return;
      const list = s.messages[tid] || [];
      const idx = list.findIndex((m) => m.id === assistantMsgId);
      if (idx < 0) return;
      // Remove the assistant message and everything after it (keep the user prompt)
      const removed = list.slice(idx);
      for (const m of removed) {
        if (m.role === "assistant" && m.toolCalls?.length) {
          // nothing persisted for tool state beyond messages
        }
      }
      const kept = list.slice(0, idx);
      set({ messages: { ...s.messages, [tid]: kept } });
      try {
        if (api.isDesktop) {
          await api.messageDeleteFrom({ threadId: tid, fromMessageId: assistantMsgId });
        }
      } catch {
        /* ignore */
      }
      let taskId: string | null = null;
      try {
        const task = await api.taskCreate({ threadId: tid, title: "重试生成" });
        taskId = task.id;
        set((st) => ({ tasks: [task, ...st.tasks] }));
      } catch {
        /* ignore */
      }
      await updateThreadStatus(tid, "running");
      await runLoop(tid, taskId);
    },

    decideApproval: async (approvalId, decision, modifiedArgs) => {
      try {
        const updated = await api.approvalDecide({ approvalId, decision, modifiedArgs });
        upsertApproval(updated);
        const w = approvalWaiters.get(approvalId);
        if (w) {
          approvalWaiters.delete(approvalId);
          w.resolve({ decision: updated.status, modifiedArgs: modifiedArgs });
        }
        if (decision === "approved" || decision === "modified") {
          get().toast("success", decision === "modified" ? "已按修改后的参数批准" : "已批准", updated.path || updated.command || undefined);
        } else {
          get().toast("info", "已拒绝该操作");
        }
      } catch (e) {
        get().toast("error", "审批操作失败", errMsg(e));
      }
    },

    setActiveTab: (tab) => {
      // v0.1.13：设置改为独立页面，不再占用右侧工作台页签。
      if (tab === "settings") {
        set({ settingsPageOpen: true });
        return;
      }
      set({ activeTab: tab });
    },
    showApprovalDiff: (approvalId) => {
      const a = get().approvals.find((x) => x.id === approvalId);
      if (!a) return;
      if (a.kind === "run_command") {
        set({ activeTab: "terminal" });
        return;
      }
      set({
        activeTab: "diff",
        activeDiff: {
          key: a.id,
          title: a.title,
          path: a.path || "",
          original: a.beforeContent || "",
          modified: a.afterContent || "",
          approvalId: a.id,
          additions: a.additions,
          deletions: a.deletions,
          kind: "file",
        },
      });
    },
    showCheckpoint: (checkpointId) => {
      const cp = get().checkpoints.find((c) => c.id === checkpointId);
      if (!cp) return;
      set({
        activeTab: "diff",
        activeDiff: {
          key: cp.id,
          title: `${cp.restored ? "已回滚" : "已应用"} · ${cp.tool}`,
          path: cp.filePath,
          original: cp.beforeContent,
          modified: cp.afterContent,
          checkpointId: cp.id,
          additions: cp.additions,
          deletions: cp.deletions,
          kind: "checkpoint",
        },
      });
    },
    showGitDiff: async (path) => {
      set({ activeTab: "diff", gitDiffLoading: true });
      try {
        const text = await api.gitDiff(path);
        if (!text.trim()) {
          get().toast("info", "暂无 Git 差异", "工作区相对 HEAD 没有未提交的改动。");
          set({ gitDiffText: null, gitDiffLoading: false });
          return;
        }
        set({ gitDiffText: text, gitDiffLoading: false, activeDiff: null });
      } catch (e) {
        set({ gitDiffLoading: false });
        get().toast("error", "获取 Git Diff 失败", errMsg(e));
      }
    },
    rollbackCheckpoint: async (checkpointId) => {
      try {
        const r = await api.rollback({ mode: "checkpoint", checkpointId });
        if (r.ok) {
          get().toast("success", "已回滚", r.output);
          await get().refreshCheckpoints();
          await get().refreshGit();
          await get().refreshTree();
          const preview = get().preview;
          if (preview) {
            const cp = get().checkpoints.find((c) => c.id === checkpointId);
            if (cp && cp.filePath === preview.path) await get().openFile(preview.path);
          }
          await get().refreshAudits();
        } else {
          get().toast("error", "回滚失败", r.error || "未知错误");
        }
      } catch (e) {
        get().toast("error", "回滚失败", errMsg(e));
      }
    },
    refreshGit: async () => {
      const ws = get().workspace;
      if (!ws) return;
      try {
        const git = await api.gitStatus();
        set({ git });
      } catch {
        /* not a git repo or git missing */
      }
    },
    refreshCheckpoints: async () => {
      try {
        const checkpoints = await api.checkpointList();
        set({ checkpoints });
      } catch {
        /* ignore */
      }
    },

    newTerminal: () => {
      const s = get();
      const id = uid();
      const n = s.terminals.length + 1;
      const tab: TerminalTab = { id, title: `终端 ${n}`, runs: [] };
      set({ terminals: [...s.terminals, tab], activeTerminalId: id, activeTab: "terminal" });
    },
    closeTerminal: (id) => {
      const s = get();
      const remaining = s.terminals.filter((t) => t.id !== id);
      set({
        terminals: remaining,
        activeTerminalId: s.activeTerminalId === id ? remaining[remaining.length - 1]?.id ?? null : s.activeTerminalId,
        terminalApprovals: s.terminalApprovals.filter((a) => a.tabId !== id),
      });
    },
    setActiveTerminal: (id) => set({ activeTerminalId: id }),
    terminalSubmit: async (tabId, command) => {
      const cmd = command.trim();
      if (!cmd) return;
      const ws = get().workspace;
      if (!ws) {
        get().toast("warning", "请先选择工作区");
        return;
      }
      const runId = uid();
      const run: TerminalRun = {
        id: runId,
        approvalId: null,
        command: cmd,
        cwd: ws.path,
        status: "pending",
        output: "",
        exitCode: null,
        startedAt: Date.now(),
      };
      set((s) => ({
        terminals: s.terminals.map((t) => (t.id === tabId ? { ...t, runs: [...t.runs, run] } : t)),
      }));
      try {
        const preview = await api.toolPreview({ toolCallId: runId, threadId: "terminal", name: "run_command", args: { command: cmd } });
        const approval = preview.approval;
        upsertApproval(approval);
        set((s) => ({
          terminals: s.terminals.map((t) => (t.id === tabId ? { ...t, runs: t.runs.map((r) => (r.id === runId ? { ...r, approvalId: approval.id } : r)) } : t)),
        }));
        if (approval.status === "approved") {
          await runTerminalCommand(tabId, runId, cmd, ws.path, approval.id);
          if (approval.status === "approved") {
            // mark approval as consumed locally so the card disappears
            set((s) => ({ approvals: s.approvals.map((a) => (a.id === approval.id ? { ...a, status: "used" } : a)) }));
          }
        } else {
          set((s) => ({
            terminalApprovals: [
              ...s.terminalApprovals.filter((a) => a.approvalId !== approval.id),
              { approvalId: approval.id, runId, tabId, command: cmd, detail: approval.detail, status: "pending" },
            ],
          }));
        }
      } catch (e) {
        terminalPatchRun(runId, { status: "error", output: `无法创建命令审批：${errMsg(e)}\n` });
      }
    },
    decideTerminalApproval: async (approvalId, decision, command) => {
      const item = get().terminalApprovals.find((a) => a.approvalId === approvalId);
      if (!item) return;
      try {
        const modifiedArgs = decision === "modified" && command ? { command } : undefined;
        const updated = await api.approvalDecide({ approvalId, decision, modifiedArgs });
        upsertApproval(updated);
        set((s) => ({
          terminalApprovals: s.terminalApprovals.map((a) => (a.approvalId === approvalId ? { ...a, status: updated.status === "pending" ? "pending" : (updated.status as TerminalApproval["status"]) } : a)),
        }));
        if (decision === "rejected") {
          terminalPatchRun(item.runId, { status: "rejected", output: "已拒绝执行该命令。\n" });
        } else {
          const ws = get().workspace;
          const cmd = modifiedArgs?.command || item.command;
          await runTerminalCommand(item.tabId, item.runId, cmd, ws?.path || "", approvalId);
          set((s) => ({ approvals: s.approvals.map((a) => (a.id === approvalId ? { ...a, status: "used" } : a)) }));
        }
      } catch (e) {
        get().toast("error", "命令审批失败", errMsg(e));
      }
    },
    cancelTerminalRun: async (runId) => {
      try {
        await api.commandCancel(runId);
        terminalPatchRun(runId, { status: "error", output: "\n^C 已取消\n" });
      } catch (e) {
        get().toast("error", "取消命令失败", errMsg(e));
      }
    },

    exportLogs: async () => {
      try {
        const path = await api.logsExport();
        get().toast("success", "日志已导出（已脱敏）", path);
      } catch (e) {
        get().toast("error", "导出日志失败", errMsg(e));
      }
    },
    clearCache: async () => {
      try {
        const bytes = await api.cacheClear();
        get().toast("success", "缓存已清理", `已释放 ${(bytes / 1024).toFixed(1)} KB（不影响会话与检查点）`);
      } catch (e) {
        get().toast("error", "清理缓存失败", errMsg(e));
      }
    },
    refreshAudits: async () => {
      try {
        const audits = await api.auditList(80);
        set({ audits });
      } catch {
        /* ignore */
      }
    },

    toggleSidebar: () => {
      const next = !get().sidebarCollapsed;
      set({ sidebarCollapsed: next });
      writeFlag("chaos.ui.sidebarCollapsed", next);
    },
    toggleWorkbench: () => {
      const next = !get().workbenchCollapsed;
      set({ workbenchCollapsed: next });
      writeFlag("chaos.ui.workbenchCollapsed", next);
    },
    setChatMode: async (mode) => {
      const readOnly = mode === "ask" || mode === "plan";
      const fullAccess = readOnly ? false : !!get().settings.fullAccess;
      const approvalMode: ApprovalMode = readOnly ? "read-only" : fullAccess ? "full" : "approval";
      await get().updateSettings({ chatMode: mode, approvalMode, fullAccess });
      get().toast(
        "info",
        `已切换到 ${mode === "ask" ? "Ask" : mode === "build" ? "Build" : mode === "plan" ? "Plan" : "Goal"} 模式`,
        fullAccess ? `${MODE_HINTS[mode]}（完全权限：无需审批）` : MODE_HINTS[mode],
      );
    },
    renameThread: async (id, title) => {
      const next = title.trim();
      if (!next) return;
      try {
        const updated = await api.threadUpdate({ id, title: next });
        set((s) => ({ threads: s.threads.map((t) => (t.id === id ? { ...t, ...updated } : t)) }));
      } catch (e) {
        get().toast("error", "重命名会话失败", errMsg(e));
      }
    },

    refreshTodos: async () => {
      try {
        set({ todos: await api.todoList() });
      } catch {
        /* ignore */
      }
    },
    createTodo: async (input) => {
      const title = input.title.trim();
      if (!title) return;
      try {
        const todo = await api.todoCreate({
          title,
          notes: input.notes?.trim() || "",
          priority: input.priority || "medium",
          dueAt: input.dueAt || null,
          threadId: get().activeThreadId,
          projectId: get().workspace?.id || null,
        });
        set((s) => ({ todos: [todo, ...s.todos] }));
      } catch (e) {
        get().toast("error", "创建待办失败", errMsg(e));
      }
    },
    updateTodo: async (id, patch) => {
      try {
        const updated = await api.todoUpdate({ id, ...patch });
        set((s) => ({ todos: s.todos.map((t) => (t.id === id ? updated : t)) }));
      } catch (e) {
        get().toast("error", "更新待办失败", errMsg(e));
      }
    },
    deleteTodo: async (id) => {
      try {
        await api.todoDelete(id);
        set((s) => ({ todos: s.todos.filter((t) => t.id !== id) }));
      } catch (e) {
        get().toast("error", "删除待办失败", errMsg(e));
      }
    },

    refreshKnowledge: async () => {
      try {
        set({ notes: await api.knowledgeList() });
      } catch {
        /* ignore */
      }
    },
    saveKnowledge: async (input) => {
      const title = input.title.trim();
      if (!title) {
        get().toast("warning", "知识条目标题不能为空");
        return null;
      }
      try {
        const saved = await api.knowledgeSave({ id: input.id || null, title, content: input.content, tags: input.tags });
        set((s) => ({
          notes: s.notes.some((n) => n.id === saved.id) ? s.notes.map((n) => (n.id === saved.id ? saved : n)) : [saved, ...s.notes],
        }));
        get().toast("success", input.id ? "知识条目已更新" : "知识条目已保存");
        return saved;
      } catch (e) {
        get().toast("error", "保存知识条目失败", errMsg(e));
        return null;
      }
    },
    deleteKnowledge: async (id) => {
      try {
        await api.knowledgeDelete(id);
        set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }));
      } catch (e) {
        get().toast("error", "删除知识条目失败", errMsg(e));
      }
    },

    refreshAutomations: async () => {
      try {
        set({ automations: await api.automationList() });
      } catch {
        /* ignore */
      }
    },
    saveAutomation: async (input) => {
      if (!input.name.trim() || !input.prompt.trim()) {
        get().toast("warning", "请填写自动化任务名称与指令");
        return null;
      }
      try {
        const saved = await api.automationSave({
          id: input.id || null,
          name: input.name.trim(),
          prompt: input.prompt.trim(),
          intervalMinutes: input.intervalMinutes ?? 0,
          enabled: input.enabled ?? true,
        });
        set((s) => ({
          automations: s.automations.some((a) => a.id === saved.id) ? s.automations.map((a) => (a.id === saved.id ? saved : a)) : [saved, ...s.automations],
        }));
        get().toast("success", input.id ? "自动化任务已更新" : "自动化任务已创建");
        return saved;
      } catch (e) {
        get().toast("error", "保存自动化任务失败", errMsg(e));
        return null;
      }
    },
    deleteAutomation: async (id) => {
      try {
        await api.automationDelete(id);
        set((s) => ({ automations: s.automations.filter((a) => a.id !== id) }));
      } catch (e) {
        get().toast("error", "删除自动化任务失败", errMsg(e));
      }
    },
    runAutomation: async (id) => {
      const a = get().automations.find((x) => x.id === id);
      if (!a) return;
      if (Object.values(get().runningThreads).some(Boolean)) {
        get().toast("warning", "有任务正在运行", "请等待当前会话结束后再运行自动化任务");
        return;
      }
      try {
        const updated = await api.automationMarkRun(id);
        set((s) => ({ automations: s.automations.map((x) => (x.id === id ? updated : x)) }));
      } catch {
        /* mark is best-effort */
      }
      await get().newThread();
      await get().sendMessage(a.prompt);
    },
    runDueAutomations: async () => {
      const s = get();
      if (!s.ready || Object.values(s.runningThreads).some(Boolean)) return;
      const due = s.automations.find((a) => {
        if (!a.enabled || a.intervalMinutes <= 0) return false;
        if (!a.lastRunAt) return true;
        const last = Date.parse(a.lastRunAt);
        return !Number.isFinite(last) || Date.now() - last >= a.intervalMinutes * 60_000;
      });
      if (due) await get().runAutomation(due.id);
    },

    refreshAccount: async () => {
      try {
        const [account, syncState] = await Promise.all([api.accountGet(), api.syncStatus()]);
        set({ account, syncState });
      } catch {
        /* ignore */
      }
    },
    registerAccount: async (input) => {
      try {
        const account = await api.accountRegister(input);
        set({ account });
        get().toast("success", "注册成功", `已登录 ${account.email}，正在同步数据…`);
        await get().refreshAccount();
        // 登录后立即执行一次 push + pull；若云端已有该账号数据会自动全量恢复并刷新界面。
        await get().syncNow({ silent: true });
        if (get().syncState?.status === "synced") {
          get().toast("success", "云端同步完成", "云端数据已自动拉取到本机");
        }
        return true;
      } catch (e) {
        get().toast("error", "注册失败", errMsg(e));
        return false;
      }
    },
    loginAccount: async (input) => {
      try {
        const account = await api.accountLogin(input);
        set({ account });
        get().toast("success", "登录成功", `欢迎回来，${account.displayName || account.email}，正在自动恢复云端数据…`);
        await get().refreshAccount();
        // 登录后立即自动执行 push + pull：即使刚删除 .chaos / 换新设备，也会把云端全部对话与应用数据拉回并展示。
        await get().syncNow({ silent: true });
        if (get().syncState?.status === "synced") {
          get().toast("success", "云端数据已恢复", "已自动拉取全部对话与应用数据");
        }
        return true;
      } catch (e) {
        get().toast("error", "登录失败", errMsg(e));
        return false;
      }
    },
    logoutAccount: async () => {
      try {
        const account = await api.accountLogout();
        set({ account });
        await get().refreshAccount();
        get().toast("info", "已退出登录", "本地登录令牌已清除，本地数据与离线待同步队列保持不变");
      } catch (e) {
        get().toast("error", "退出登录失败", errMsg(e));
      }
    },
    syncNow: async (opts) => {
      if (get().syncBusy) return;
      set({ syncBusy: true });
      try {
        const res = await api.syncNow();
        set({ syncState: res.state });
        const st = res.state;
        // 云端有新对象应用到本机（首次登录恢复 / 其他设备修改 / 离线补同步）：立即刷新界面数据。
        if ((res.pulled || 0) > 0) {
          await get().syncHydrate();
        }
        if (st.status === "logged_out") {
          await get().refreshAccount();
          get().toast("warning", "登录已失效", res.message || "请重新登录云同步账号");
        } else if (st.status === "conflict") {
          get().toast("warning", "存在同步冲突", res.message || "请在“账号与云同步”中处理冲突");
        } else if (st.status === "offline") {
          if (!opts?.silent) get().toast("warning", "当前离线", res.message || "无法连接云同步服务器，本地修改已保存在离线队列，联网后会自动补同步");
        } else if (!res.ok) {
          get().toast("warning", "同步未完全成功", res.message);
        } else if (!opts?.silent) {
          get().toast("success", "同步完成", res.message);
        }
        await get().refreshAudits();
      } catch (e) {
        get().toast("error", "同步失败", errMsg(e));
        await get().refreshAccount();
      } finally {
        set({ syncBusy: false });
      }
    },
    syncHydrate: async () => {
      try {
        const [settings, providers, vaultList, projects, threads, tasks, checkpoints, approvals, todos, notes, automations] = await Promise.all([
          api.settingsGet(),
          api.providerList(),
          api.vaultStatus(),
          api.workspaceList(),
          api.threadList(),
          api.taskList(),
          api.checkpointList(),
          api.approvalList(),
          api.todoList().catch(() => [] as Todo[]),
          api.knowledgeList().catch(() => [] as KnowledgeNote[]),
          api.automationList().catch(() => [] as Automation[]),
        ]);
        const vault: Record<string, VaultStatus> = {};
        vaultList.forEach((v) => (vault[v.providerId] = v));
        const cur = get();
        let providerId = settings.defaultProvider || cur.selectedProviderId || "deepseek";
        let prov = providers.find((p) => p.id === providerId);
        if (!prov || prov.status !== "ready") {
          const ready = providers.filter((p) => p.status === "ready").sort((a, b) => a.priority - b.priority)[0];
          if (ready) {
            providerId = ready.id;
            prov = ready;
          }
        }
        const model = prov
          ? prov.models.some((m) => m.id === settings.defaultModel)
            ? settings.defaultModel
            : prov.defaultModel || prov.models[0]?.id || ""
          : cur.selectedModel;
        set({
          settings,
          providers,
          vault,
          projects,
          threads,
          tasks,
          checkpoints,
          approvals: approvals.filter((a) => a.status === "pending" || a.status === "approved"),
          todos,
          notes,
          automations,
          selectedProviderId: providerId,
          selectedModel: model,
        });

        // 恢复工作区：优先云端记录的 lastWorkspaceId，其次当前工作区，最后第一个工作区；路径不存在时自动尝试下一个。
        const running = Object.values(get().runningThreads).some(Boolean);
        const wsNow = get().workspace;
        const candidates: typeof projects = [];
        const pushCand = (p?: (typeof projects)[number]) => {
          if (p && !candidates.some((c) => c.path === p.path)) candidates.push(p);
        };
        pushCand(projects.find((p) => p.id === settings.lastWorkspaceId));
        if (wsNow) pushCand(projects.find((p) => p.path === wsNow.path));
        pushCand(projects[0]);
        const needOpen = !wsNow || !projects.some((p) => p.path === wsNow.path) || (candidates[0] && candidates[0].path !== wsNow.path);
        if (needOpen && candidates.length) {
          for (const cand of candidates) {
            const opened = await get().openWorkspacePath(cand.path, true);
            if (opened) break;
          }
        }

        // 恢复会话：当前会话仍存在且未在运行中则刷新消息；否则自动选中最近更新的会话。
        const st = get();
        const activeOk = !!st.activeThreadId && st.threads.some((t) => t.id === st.activeThreadId);
        if (!running) {
          if (activeOk && st.activeThreadId) await get().selectThread(st.activeThreadId);
          else if (st.threads[0]) await get().selectThread(st.threads[0].id);
        } else if (!activeOk && st.threads[0]) {
          set({ activeThreadId: st.threads[0].id });
        }
      } catch {
        /* 刷新失败时保留下一次同步再刷新 */
      }
    },
    resolveConflicts: async (items) => {
      if (!items.length) return false;
      set({ syncBusy: true });
      try {
        const res = await api.cloudResolve(items);
        set({ syncState: res.state });
        if (res.state.status === "logged_out") {
          await get().refreshAccount();
          get().toast("warning", "登录已失效", res.message || "请重新登录云同步账号");
        } else if (res.ok) {
          get().toast("success", "冲突已解决", res.message);
        } else {
          get().toast("warning", "冲突处理结果", res.message);
        }
        await get().syncHydrate();
        await get().refreshAudits();
        return res.ok;
      } catch (e) {
        get().toast("error", "解决冲突失败", errMsg(e));
        return false;
      } finally {
        set({ syncBusy: false });
      }
    },
    deleteCloudAccount: async (password) => {
      try {
        const account = await api.cloudDeleteAccount(password);
        set({ account });
        await get().refreshAccount();
        get().toast("success", "云端账号已删除", "云端个人数据已清除；本地数据仍保留在本机");
        return true;
      } catch (e) {
        get().toast("error", "删除账号失败", errMsg(e));
        return false;
      }
    },
    exportCloudData: async () => {
      try {
        const res = await api.cloudExport();
        get().toast("success", "已导出云端个人数据", res.path);
      } catch (e) {
        get().toast("error", "导出失败", errMsg(e));
      }
    },
    openResource: (tab) => set({ resourceOpen: true, resourceTab: tab }),
    closeResource: () => set({ resourceOpen: false }),
    setAccountModalOpen: (open) => set({ accountModalOpen: open }),
    openWorkbenchTab: (tab) => {
      if (tab === "settings") {
        set({ settingsPageOpen: true });
        return;
      }
      set({ activeTab: tab, workbenchCollapsed: false });
      writeFlag("chaos.ui.workbenchCollapsed", false);
    },

    checkUpdate: async (opts) => {
      if (get().updateChecking) return get().updateInfo;
      set({ updateChecking: true, updateError: null });
      try {
        const info = await api.updateCheck();
        set({ updateInfo: info, updateChecking: false, updateError: null });
        if (!opts?.silent) {
          if (info.hasUpdate) {
            set({ updateModalOpen: true });
          } else {
            get().toast("success", "当前已是最新版本", `当前 v${info.currentVersion} 已是最新版本`);
          }
        } else if (info.hasUpdate) {
          get().toast("info", `发现新版本 v${info.latestVersion}`, "点击顶部栏更新按钮，可在应用内一键下载、静默安装并自动重启");
        }
        return info;
      } catch (e) {
        const message = errMsg(e);
        set({ updateChecking: false, updateError: message });
        if (!opts?.silent) get().toast("error", "检查更新失败", message);
        return null;
      }
    },
    setUpdateModalOpen: (open) => set({ updateModalOpen: open }),
    openUpdateUrl: async (url) => {
      try {
        await api.updateOpen(url);
      } catch (e) {
        get().toast("error", "无法打开链接", errMsg(e));
      }
    },
    startUpdateInstall: async () => {
      const s = get();
      if (s.updateInstalling) return;
      const version = s.updateInfo?.latestVersion || s.updateInstallVersion || "";
      if (!version) {
        get().toast("error", "无法开始更新", "请先检查更新并获取最新版本信息");
        return;
      }
      set({
        updateInstalling: true,
        updateStage: "checking",
        updateDownloaded: 0,
        updateTotal: 0,
        updatePercent: 0,
        updateInstallVersion: version,
        updateMessage: "正在获取最新版本信息…",
        updateError: null,
        updateModalOpen: false,
      });
      if (!updateProgressBound) {
        updateProgressBound = true;
        api.onUpdateProgress((p: UpdateProgress) => {
          const cur = get();
          if (!cur.updateInstalling) return;
          if (p.stage === "error") {
            set({ updateError: p.message || "更新失败", updateStage: "error", updateMessage: p.message || "" });
            return;
          }
          set({
            updateStage: p.stage,
            updateDownloaded: p.downloaded,
            updateTotal: p.total,
            updatePercent: p.percent,
            updateInstallVersion: p.version || cur.updateInstallVersion,
            updateMessage: p.message || cur.updateMessage,
          });
        });
      }
      try {
        // 1) 应用内后台下载安装包（不跳转 GitHub）：华为云镜像优先、GitHub 兜底，
        //    所有线路都有连接 / 读取超时，并由 updater 插件校验签名与版本绑定
        const dl = await api.updateDownload();
        set({
          updateStage: "downloaded",
          updatePercent: 100,
          updateDownloaded: dl.size,
          updateTotal: dl.size,
          updateInstallVersion: dl.version || version,
          updateMessage: "签名与完整性校验通过，等待安装",
        });
        // 2) 静默安装：Windows 上插件启动 NSIS (/S /UPDATE /R) 后退出当前进程并自动重启新版本
        set({ updateStage: "installing" });
        await api.updateInstall();
        // 3) 非 Windows / 回退路径：安装返回后主动 relaunch
        set({ updateStage: "relaunching" });
        await api.updateRelaunch();
      } catch (e) {
        const raw = errMsg(e);
        const message = /channel closed|error sending request|window.*(closed|destroyed)|ipc/i.test(raw)
          ? "安装程序已接管更新，应用正在重启；若未自动重启，请手动重新打开 Chaos X Code。"
          : raw;
        set({
          updateInstalling: false,
          updateStage: "error",
          updateError: message,
          updateMessage: message,
          updateModalOpen: true,
        });
        get().toast("error", "更新失败", message);
      }
    },
  };
});
