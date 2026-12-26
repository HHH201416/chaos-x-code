// Unified frontend API. In the desktop app every call goes through Tauri invoke to
// Rust; outside Tauri (browser preview) a local mock implements the same surface.
import { call, isTauriRuntime, onEvent } from "./bridge";
import { mockApi } from "./mock";
import type {
  CloudAccount,
  CloudDevice,
  CloudExportResult,
  CloudHealth,
  CloudResolveChoice,
  AppSettings,
  Approval,
  AuditLog,
  Automation,
  ChaosPaths,
  KnowledgeNote,
  SyncResult,
  SyncState,
  Todo,
  TodoPriority,
  ChatDone,
  Checkpoint,
  CommandResult,
  DirListing,
  FilePreview,
  GitStatus,
  ForceLockStatus,
  KernelProtection,
  KernelStatus,
  Message,
  ModHistoryResult,
  ModInfo,
  ModList,
  ModLogEntry,
  ModValidation,
  PlanStep,
  UpdateDownloadResult,
  ModelInfo,
  ProviderChatArgs,
  ProviderHealth,
  ProviderPatch,
  ProviderSummary,
  SearchHit,
  Task,
  Thread,
  ThreadToolCall,
  ToolCallRecord,
  ToolPreview,
  ToolResult,
  UpdateInfo,
  UpdateProgress,
  VaultStatus,
  WorkspaceInfo,
} from "./types";

export const isDesktop = isTauriRuntime();

/** 华为云同步服务器地址（与 Rust 后端 DEFAULT_CLOUD_BASE_URL 保持一致）。 */
export const CLOUD_SERVER_URL = "http://113.44.38.81:3100";

type ProviderEvt =
  | { type: "chunk"; requestId: string; delta: string; reasoning?: string }
  | { type: "done"; requestId: string; done: ChatDone }
  | { type: "error"; requestId: string; message: string };

interface PendingChat {
  onChunk: (c: { delta: string; reasoning?: string }) => void;
  resolve: (d: ChatDone) => void;
  reject: (e: Error) => void;
  content: string;
  reasoning: string;
}

const pendingChats = new Map<string, PendingChat>();
const commandListeners = new Set<(e: { execId: string; stream: string; data: string }) => void>();
let providerListenerReady = false;
let commandListenerReady = false;

async function ensureProviderListener() {
  if (providerListenerReady || !isDesktop) return;
  providerListenerReady = true;
  // Rust emits camelCase payloads on these channels.
  await onEvent<{ requestId: string; delta: string; reasoning?: string }>("provider://chunk", (p) => {
    const h = pendingChats.get(p.requestId);
    if (!h) return;
    if (p.delta) h.content += p.delta;
    if (p.reasoning) h.reasoning += p.reasoning;
    h.onChunk({ delta: p.delta || "", reasoning: p.reasoning });
  });
  await onEvent<ChatDone>("provider://done", (p) => {
    const h = pendingChats.get(p.requestId);
    if (!h) return;
    pendingChats.delete(p.requestId);
    h.resolve(p);
  });
  await onEvent<{ requestId: string; message: string }>("provider://error", (p) => {
    const h = pendingChats.get(p.requestId);
    if (!h) return;
    pendingChats.delete(p.requestId);
    h.reject(new Error(p.message || "Provider 请求失败"));
  });
}

async function ensureCommandListener() {
  if (commandListenerReady || !isDesktop) return;
  commandListenerReady = true;
  await onEvent<{ execId: string; stream: string; data: string }>("command://output", (p) => {
    commandListeners.forEach((fn) => fn(p));
  });
}

export const api = {
  isDesktop,

  // ---------- chaos / app ----------
  chaosInit(): Promise<ChaosPaths> {
    return isDesktop ? call("chaos_init") : mockApi.chaosInit();
  },
  chaosGetPaths(): Promise<ChaosPaths> {
    return isDesktop ? call("chaos_get_paths") : mockApi.chaosInit();
  },
  chaosOpenDir(which: string): Promise<void> {
    return isDesktop ? call("chaos_open_dir", { which }) : mockApi.chaosOpenDir(which);
  },
  appInfo(): Promise<{ version: string; platform: string; chaosRoot: string }> {
    return isDesktop ? call("app_info") : mockApi.appInfo();
  },

  // ---------- updates (GitHub Releases) ----------
  updateCheck(): Promise<UpdateInfo> {
    return isDesktop ? call("update_check") : mockApi.updateCheck();
  },
  updateOpen(url: string): Promise<void> {
    return isDesktop ? call("update_open", { url }) : mockApi.updateOpen(url);
  },
  /** Downloads + verifies the installer in-app (emits `update://progress`). */
  updateDownload(): Promise<UpdateDownloadResult> {
    return isDesktop ? call("update_download") : mockApi.updateDownload();
  },
  /** Re-verifies cached bytes and hands off to the silent NSIS installer. */
  updateInstall(): Promise<void> {
    return isDesktop ? call("update_install") : mockApi.updateInstall();
  },
  /** Fallback relaunch when installation returns without exiting the process. */
  updateRelaunch(): Promise<void> {
    return isDesktop ? call("update_relaunch") : mockApi.updateRelaunch();
  },
  onUpdateProgress(handler: (p: UpdateProgress) => void): () => void {
    if (!isDesktop) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<UpdateProgress>("update://progress", (p) => handler(p)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  },

  // ---------- workspace ----------
  workspaceList(): Promise<WorkspaceInfo[]> {
    return isDesktop ? call("workspace_list") : mockApi.workspaceList();
  },
  workspaceOpen(path: string): Promise<WorkspaceInfo> {
    return isDesktop ? call("workspace_open", { path }) : mockApi.workspaceOpen(path);
  },
  async pickWorkspaceDirectory(): Promise<string | null> {
    if (!isDesktop) return "D:\\Projects\\aurora-notes";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: "选择工作区文件夹" });
    return typeof picked === "string" ? picked : null;
  },
  listDirectory(path: string): Promise<DirListing> {
    return isDesktop ? call("list_directory", { path }) : mockApi.listDirectory(path);
  },
  readFile(path: string): Promise<FilePreview> {
    return isDesktop ? call("read_file", { path }) : mockApi.readFile(path);
  },
  searchCode(query: string, path?: string): Promise<SearchHit[]> {
    return isDesktop ? call("search_code", { query, path }) : mockApi.searchCode(query);
  },

  // ---------- providers ----------
  providerList(): Promise<ProviderSummary[]> {
    return isDesktop ? call("provider_list") : mockApi.providerList();
  },
  providerModels(providerId: string): Promise<ModelInfo[]> {
    return isDesktop ? call("provider_models", { providerId }) : mockApi.providerModels(providerId);
  },
  providerHealth(providerId?: string): Promise<ProviderHealth[]> {
    return isDesktop ? call("provider_health", { providerId: providerId ?? null }) : mockApi.providerHealth(providerId);
  },
  providerUpdate(patch: ProviderPatch): Promise<ProviderSummary[]> {
    return isDesktop ? call("provider_update", { patch }) : mockApi.providerUpdate(patch);
  },
  async providerChatStream(args: ProviderChatArgs, onChunk: (c: { delta: string; reasoning?: string }) => void): Promise<ChatDone> {
    if (!isDesktop) return mockApi.providerChatStream(args, onChunk);
    await ensureProviderListener();
    return new Promise<ChatDone>((resolve, reject) => {
      pendingChats.set(args.requestId, { onChunk, resolve, reject, content: "", reasoning: "" });
      call("provider_chat_stream", args).catch((e) => {
        pendingChats.delete(args.requestId);
        reject(new Error(String(e)));
      });
    });
  },
  async providerCancel(requestId: string): Promise<void> {
    if (!isDesktop) {
      await mockApi.providerCancel(requestId);
      const h = pendingChats.get(requestId);
      if (h) {
        pendingChats.delete(requestId);
        h.reject(new Error("cancelled"));
      }
      return;
    }
    await call("provider_cancel", { requestId });
    const h = pendingChats.get(requestId);
    if (h) {
      pendingChats.delete(requestId);
      h.reject(new Error("cancelled"));
    }
  },

  // ---------- vault ----------
  vaultStatus(): Promise<VaultStatus[]> {
    return isDesktop ? call("vault_status") : mockApi.vaultStatus();
  },
  vaultSet(providerId: string, secret: string): Promise<VaultStatus> {
    return isDesktop ? call("vault_set", { providerId, secret }) : mockApi.vaultSet(providerId, secret);
  },
  vaultDelete(providerId: string): Promise<VaultStatus> {
    return isDesktop ? call("vault_delete", { providerId }) : mockApi.vaultDelete(providerId);
  },

  // ---------- threads & messages ----------
  threadList(): Promise<Thread[]> {
    return isDesktop ? call("thread_list") : mockApi.threadList();
  },
  threadCreate(args: { projectId?: string | null; title?: string; providerId?: string | null; model?: string | null }): Promise<Thread> {
    return isDesktop ? call("thread_create", args) : mockApi.threadCreate({ projectId: args.projectId ?? undefined, title: args.title, providerId: args.providerId ?? undefined, model: args.model ?? undefined });
  },
  threadUpdate(args: { id: string; title?: string; providerId?: string; model?: string; status?: Thread["status"] }): Promise<Thread> {
    return isDesktop ? call("thread_update", args) : mockApi.threadUpdate(args);
  },
  threadDelete(id: string): Promise<void> {
    return isDesktop ? call("thread_delete", { id }) : mockApi.threadDelete(id);
  },
  messageList(threadId: string): Promise<Message[]> {
    return isDesktop ? call("message_list", { threadId }) : mockApi.messageList(threadId);
  },
  messageAppend(m: Partial<Message> & { threadId: string; role: Message["role"]; content: string }): Promise<Message> {
    return isDesktop ? call("message_append", { message: m }) : mockApi.messageAppend(m);
  },
  messageUpdate(args: { id: string; threadId: string; content?: string; reasoning?: string; toolCalls?: ThreadToolCall[]; pending?: boolean; error?: boolean; reasoningMs?: number | null }): Promise<void> {
    return isDesktop ? call("message_update", args) : mockApi.messageUpdate(args);
  },
  messageDeleteFrom(args: { threadId: string; fromMessageId: string }): Promise<void> {
    return isDesktop ? call("message_delete_from", args) : mockApi.messageDeleteFrom(args);
  },

  // ---------- agent tools & approvals ----------
  toolPreview(args: { toolCallId: string; threadId: string; name: string; args: Record<string, unknown> }): Promise<ToolPreview> {
    return isDesktop ? call("tool_preview", args) : mockApi.toolPreview(args);
  },
  toolExecute(args: { toolCallId: string; threadId: string; name: string; args: Record<string, unknown>; approvalId?: string }): Promise<ToolResult> {
    return isDesktop ? call("tool_execute", args) : mockApi.toolExecute(args);
  },
  approvalList(threadId?: string): Promise<Approval[]> {
    return isDesktop ? call("approval_list", { threadId: threadId ?? null }) : mockApi.approvalList(threadId);
  },
  toolCallList(threadId?: string): Promise<ToolCallRecord[]> {
    return isDesktop ? call("tool_call_list", { threadId: threadId ?? null }) : mockApi.toolCallList(threadId);
  },
  approvalDecide(args: { approvalId: string; decision: Approval["status"]; modifiedArgs?: Record<string, unknown> }): Promise<Approval> {
    return isDesktop ? call("approval_decide", args) : mockApi.approvalDecide(args);
  },

  // ---------- commands / terminal ----------
  runCommand(args: { command: string; cwd?: string; approvalId?: string; execId: string; threadId?: string }): Promise<CommandResult> {
    return isDesktop ? call("run_command", args) : mockApi.runCommand(args);
  },
  commandCancel(execId: string): Promise<void> {
    return isDesktop ? call("command_cancel", { execId }) : mockApi.commandCancel(execId);
  },
  onCommandOutput(handler: (e: { execId: string; stream: string; data: string }) => void): () => void {
    if (isDesktop) {
      void ensureCommandListener();
      commandListeners.add(handler);
      return () => commandListeners.delete(handler);
    }
    return () => {};
  },

  // ---------- git / checkpoints ----------
  gitStatus(): Promise<GitStatus> {
    return isDesktop ? call("git_status") : mockApi.gitStatus();
  },
  gitDiff(path?: string): Promise<string> {
    return isDesktop ? call("git_diff", { path: path ?? null }) : mockApi.gitDiff(path);
  },
  rollback(args: { mode: "checkpoint" | "git"; checkpointId?: string; path?: string }): Promise<ToolResult> {
    return isDesktop ? call("rollback", args) : mockApi.rollback(args);
  },
  checkpointList(): Promise<Checkpoint[]> {
    return isDesktop ? call("checkpoint_list") : mockApi.checkpointList();
  },

  // ---------- tasks ----------
  taskCreate(args: { threadId?: string | null; title: string }): Promise<Task> {
    return isDesktop ? call("task_create", args) : mockApi.taskCreate({ threadId: args.threadId ?? undefined, title: args.title });
  },
  taskUpdate(args: { id: string; status: Task["status"] }): Promise<Task> {
    return isDesktop ? call("task_update", args) : mockApi.taskUpdate(args);
  },
  taskList(): Promise<Task[]> {
    return isDesktop ? call("task_list") : mockApi.taskList();
  },
  taskCancel(id: string): Promise<Task> {
    return isDesktop ? call("task_cancel", { id }) : mockApi.taskCancel({ id });
  },

  // ---------- settings / maintenance ----------
  settingsGet(): Promise<AppSettings> {
    return isDesktop ? call("settings_get") : mockApi.settingsGet();
  },
  settingsSet(settings: AppSettings): Promise<AppSettings> {
    return isDesktop ? call("settings_set", { settings }) : mockApi.settingsSet({ settings });
  },
  // ---------- v0.1.5: plan / Mods / kernel lock ----------
  planGet(threadId: string): Promise<PlanStep[]> {
    return isDesktop ? call("plan_get", { threadId }) : mockApi.planGet(threadId);
  },
  modList(): Promise<ModList> {
    return isDesktop ? call("mod_list") : mockApi.modList();
  },
  modRead(id: string): Promise<ModInfo> {
    return isDesktop ? call("mod_read", { id }) : mockApi.modRead(id);
  },
  modValidate(code: string): Promise<ModValidation> {
    return isDesktop ? call("mod_validate", { code }) : mockApi.modValidate(code);
  },
  modSave(args: { id: string; description?: string; code: string; enabled?: boolean; source?: string }): Promise<ModInfo> {
    return isDesktop ? call("mod_save", args) : mockApi.modSave(args);
  },
  modDelete(id: string): Promise<void> {
    return isDesktop ? call("mod_delete", { id }) : mockApi.modDelete(id);
  },
  modSetEnabled(id: string, enabled: boolean): Promise<ModInfo> {
    return isDesktop ? call("mod_set_enabled", { id, enabled }) : mockApi.modSetEnabled(id, enabled);
  },
  modRecordFailure(args: { origin?: string; stage?: string; error: string }): Promise<{ consecutiveFailures: number; frozen: boolean; frozenAt: string | null; lastError: string | null; threshold: number }> {
    return isDesktop ? call("mod_record_failure", args) : mockApi.modRecordFailure(args);
  },
  modRecordSuccess(): Promise<{ consecutiveFailures: number; frozen: boolean; frozenAt: string | null; lastError: string | null; threshold: number }> {
    return isDesktop ? call("mod_record_success") : mockApi.modRecordSuccess();
  },
  modResetCircuit(): Promise<{ consecutiveFailures: number; frozen: boolean; frozenAt: string | null; lastError: string | null; threshold: number }> {
    return isDesktop ? call("mod_reset_circuit") : mockApi.modResetCircuit();
  },
  modLog(args: { level?: string; modId?: string; event: string; message: string }): Promise<void> {
    return isDesktop ? call("mod_log", args) : mockApi.modLog(args);
  },
  modLogs(args: { limit?: number; id?: string } = {}): Promise<ModLogEntry[]> {
    return isDesktop ? call("mod_logs", { limit: args.limit ?? null, id: args.id ?? null }) : mockApi.modLogs(args);
  },
  modHistory(): Promise<ModHistoryResult> {
    return isDesktop ? call("mod_history") : mockApi.modHistory();
  },
  modRollback(commit?: string): Promise<string> {
    return isDesktop ? call("mod_rollback", { commit: commit ?? null }) : mockApi.modRollback(commit);
  },
  kernelVerify(): Promise<KernelStatus> {
    return isDesktop ? call("kernel_verify") : mockApi.kernelVerify();
  },
  /** v0.1.10：内核级隐私保护与内核防篡改保护（.chaos 根目录锁定）状态。 */
  kernelProtectionStatus(): Promise<KernelProtection> {
    return isDesktop ? call("kernel_protection_status") : mockApi.kernelProtectionStatus();
  },
  /** v0.1.11：内核强制保护模式状态（安装目录 / 数据目录被删除或编辑时激活）。 */
  kernelForceStatus(): Promise<ForceLockStatus> {
    return isDesktop ? call("kernel_force_status") : mockApi.kernelForceStatus();
  },
  /** v0.1.11：锁定页「重新校验」——按启动基线复查，全部恢复才解除全局锁定。 */
  kernelForceRecheck(): Promise<ForceLockStatus> {
    return isDesktop ? call("kernel_force_recheck") : mockApi.kernelForceRecheck();
  },
  /** 订阅内核强制保护模式事件（看门狗检测到删除 / 编辑后立即锁存并广播）。 */
  onKernelForceLock(handler: (payload: ForceLockStatus) => void): () => void {
    if (!isDesktop) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<ForceLockStatus>("kernel://force-lock", (p) => handler(p)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  },
  /** 订阅防篡改看门狗事件（根目录锁定被破坏并自动恢复/失败时触发，前端据此重新校验内核）。 */
  onKernelProtection(handler: (payload: { restored: boolean; reason?: string; detail?: string }) => void): () => void {
    if (!isDesktop) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<{ restored: boolean; reason?: string; detail?: string }>("kernel://protection", (p) => handler(p)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  },
  // ---------- v0.1.4: todos / knowledge / automations ----------
  todoList(): Promise<Todo[]> {
    return isDesktop ? call("todo_list") : mockApi.todoList();
  },
  todoCreate(args: { title: string; notes?: string; priority?: TodoPriority; dueAt?: string | null; threadId?: string | null; projectId?: string | null }): Promise<Todo> {
    return isDesktop ? call("todo_create", args) : mockApi.todoCreate(args);
  },
  todoUpdate(args: { id: string; title?: string; notes?: string; priority?: TodoPriority; dueAt?: string | null; completed?: boolean; threadId?: string | null }): Promise<Todo> {
    return isDesktop ? call("todo_update", args) : mockApi.todoUpdate(args);
  },
  todoDelete(id: string): Promise<void> {
    return isDesktop ? call("todo_delete", { id }) : mockApi.todoDelete(id);
  },
  knowledgeList(): Promise<KnowledgeNote[]> {
    return isDesktop ? call("knowledge_list") : mockApi.knowledgeList();
  },
  knowledgeSave(args: { id?: string | null; title: string; content: string; tags?: string[] }): Promise<KnowledgeNote> {
    return isDesktop ? call("knowledge_save", args) : mockApi.knowledgeSave(args);
  },
  knowledgeDelete(id: string): Promise<void> {
    return isDesktop ? call("knowledge_delete", { id }) : mockApi.knowledgeDelete(id);
  },
  automationList(): Promise<Automation[]> {
    return isDesktop ? call("automation_list") : mockApi.automationList();
  },
  automationSave(args: { id?: string | null; name: string; prompt: string; intervalMinutes?: number; enabled?: boolean }): Promise<Automation> {
    return isDesktop ? call("automation_save", args) : mockApi.automationSave(args);
  },
  automationDelete(id: string): Promise<void> {
    return isDesktop ? call("automation_delete", { id }) : mockApi.automationDelete(id);
  },
  automationMarkRun(id: string): Promise<Automation> {
    return isDesktop ? call("automation_mark_run", { id }) : mockApi.automationMarkRun(id);
  },

  // ---------- 账号与云同步（真实华为云 chaos-x-server @ 113.44.38.81:3100） ----------
  cloudHealth(): Promise<CloudHealth> {
    return isDesktop ? call("cloud_health") : mockApi.cloudHealth();
  },
  /** 读取本机登录态（Token 加密保存在 %USERPROFILE%\.chaos\cloud\session.json，不回显）。 */
  accountGet(): Promise<CloudAccount> {
    return isDesktop ? call("account_get") : mockApi.accountGet();
  },
  accountRegister(args: { email: string; password: string; displayName?: string }): Promise<CloudAccount> {
    return isDesktop ? call("account_register", args) : mockApi.accountRegister(args);
  },
  accountLogin(args: { email: string; password: string }): Promise<CloudAccount> {
    return isDesktop ? call("account_login", args) : mockApi.accountLogin(args);
  },
  accountLogout(): Promise<CloudAccount> {
    return isDesktop ? call("account_logout") : mockApi.accountLogout();
  },
  /** GET /api/auth/me：启动时校验登录态并刷新账号资料。 */
  cloudMe(): Promise<CloudAccount> {
    return isDesktop ? call("cloud_me") : mockApi.cloudMe();
  },
  cloudRefresh(): Promise<CloudAccount> {
    return isDesktop ? call("cloud_refresh") : mockApi.cloudRefresh();
  },
  cloudDevices(): Promise<CloudDevice[]> {
    return isDesktop ? call("cloud_devices") : mockApi.cloudDevices();
  },
  cloudDeviceRegister(): Promise<CloudDevice> {
    return isDesktop ? call("cloud_device_register") : mockApi.cloudDeviceRegister();
  },
  cloudDeviceRemove(id: string): Promise<void> {
    return isDesktop ? call("cloud_device_remove", { id }) : mockApi.cloudDeviceRemove(id);
  },
  syncStatus(): Promise<SyncState> {
    return isDesktop ? call("sync_status") : mockApi.syncStatus();
  },
  /** 真实执行 push（离线队列）+ pull（增量拉取）。 */
  syncNow(): Promise<SyncResult> {
    return isDesktop ? call("sync_now") : mockApi.syncNow();
  },
  /** 解决冲突：choice = local（保留本地）/ remote（保留云端）/ merge（合并）。 */
  cloudResolve(items: { collection: string; objectId: string; choice: CloudResolveChoice }[]): Promise<SyncResult> {
    return isDesktop ? call("cloud_resolve", { items }) : mockApi.cloudResolve(items);
  },
  cloudDeleteAccount(password: string): Promise<CloudAccount> {
    return isDesktop ? call("cloud_delete_account", { password }) : mockApi.cloudDeleteAccount(password);
  },
  cloudExport(): Promise<CloudExportResult> {
    return isDesktop ? call("cloud_export") : mockApi.cloudExport();
  },
  /** 订阅后端主动推送的同步状态（5 秒防抖自动同步 / 离线退避 / 冲突变化）。 */
  onCloudState(handler: (state: SyncState) => void): () => void {
    if (!isDesktop) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<SyncState>("cloud://sync-state", (s) => handler(s)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  },
  /** 订阅后端“自动同步拉取到了云端新数据”事件，用于立即刷新界面（无需用户手动操作）。 */
  onCloudDataChanged(handler: (payload: { pulled: number; revision: number; source?: string }) => void): () => void {
    if (!isDesktop) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onEvent<{ pulled: number; revision: number; source?: string }>("cloud://data-changed", (p) => handler(p)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  },

  auditList(limit = 50): Promise<AuditLog[]> {
    return isDesktop ? call("audit_list", { limit }) : mockApi.auditList(limit);
  },
  logsExport(): Promise<string> {
    return isDesktop ? call("logs_export") : mockApi.logsExport();
  },
  cacheClear(): Promise<number> {
    return isDesktop ? call("cache_clear") : mockApi.cacheClear();
  },
};
