// Shared domain types for Chaos X Code. Keep in sync with src-tauri/src/models.rs

export type ProviderId = "deepseek" | "codex" | "dsh" | "workbuddy";
export type ApprovalMode = "approval" | "read-only" | "auto" | "full";
export type ChatMode = "ask" | "build" | "plan" | "goal";
export type WorkbenchTab = "files" | "diff" | "terminal" | "todos" | "settings" | "preview";

export interface ModelInfo {
  id: string;
  label: string;
  providerId: string;
  description?: string;
}

export type ProviderStatus = "ready" | "needs_key" | "unavailable" | "error" | "disabled";

export interface ProviderSummary {
  id: string;
  name: string;
  description: string;
  kind: "http" | "cli" | "bridge";
  enabled: boolean;
  status: ProviderStatus;
  reason: string;
  priority: number;
  baseUrl: string;
  defaultModel: string;
  customModels: string[];
  models: ModelInfo[];
  needsKey: boolean;
  hasKey: boolean;
  keySource: "vault" | "env" | "builtin" | "none";
  riskNotice: string | null;
}

export interface ProviderHealth {
  id: string;
  ok: boolean;
  status: ProviderStatus;
  message: string;
  latencyMs: number | null;
  checkedAt: string;
}

export interface VaultStatus {
  providerId: string;
  configured: boolean;
  source: "vault" | "env" | "builtin" | "none";
}

export interface ChaosPaths {
  root: string;
  configFile: string;
  providersFile: string;
  projectsFile: string;
  logsDir: string;
  cacheDir: string;
  vaultDir: string;
  themesDir: string;
  sessionsDir: string;
  databaseFile: string;
  accountFile?: string;
  syncStateFile?: string;
  outboxDir?: string;
  created: boolean;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  path: string;
  openedAt: string;
  chaosInitialized: boolean;
}

export interface DirEntry {
  name: string;
  path: string; // relative to workspace root, POSIX separators
  isDir: boolean;
  size: number | null;
  ignored: boolean;
}

export interface DirListing {
  path: string;
  entries: DirEntry[];
}

export interface FilePreview {
  path: string;
  name: string;
  content: string;
  size: number;
  language: string;
  binary: boolean;
  truncated: boolean;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface GitFile {
  path: string;
  status: string;
  staged: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  error: string | null;
}

export interface Thread {
  id: string;
  projectId: string | null;
  title: string;
  providerId: string | null;
  model: string | null;
  status: "idle" | "running" | "waiting_approval" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

export interface ThreadToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Message {
  id: string;
  threadId: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  reasoning?: string | null;
  toolCalls?: ThreadToolCall[] | null;
  toolCallId?: string | null;
  createdAt: string;
  pending?: boolean;
  error?: boolean;
  reasoningMs?: number | null;
  usage?: { promptTokens: number; completionTokens: number } | null;
}

export interface ProviderChatArgs {
  requestId: string;
  providerId: string;
  model: string;
  messages: unknown[];
  tools?: unknown[];
  temperature?: number;
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ToolCallAccum {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatDone {
  requestId: string;
  content: string;
  reasoning: string;
  toolCalls: ToolCallAccum[];
  usage: ChatUsage | null;
  finishReason: string | null;
}

export type ApprovalKind = "write_file" | "apply_patch" | "run_command" | "multi_edit" | "delete_file" | "write_mod";
export type ApprovalDecision = "approved" | "rejected" | "modified";

export interface Approval {
  id: string;
  threadId: string | null;
  toolCallId: string | null;
  kind: ApprovalKind;
  title: string;
  detail: string;
  path: string | null;
  command: string | null;
  diff: string | null;
  beforeContent: string | null;
  afterContent: string | null;
  status: "pending" | ApprovalDecision | "used";
  modifiedArgs: Record<string, unknown> | null;
  additions: number;
  deletions: number;
  createdAt: string;
  decidedAt: string | null;
}

export interface ToolPreview {
  approval: Approval;
  effectiveArgs: Record<string, unknown>;
}

export type ToolCallStatus = "pending" | "awaiting_approval" | "running" | "ok" | "error" | "rejected";

export interface ToolCallRecord {
  id: string;
  threadId: string | null;
  name: string;
  arguments: Record<string, unknown>;
  status: ToolCallStatus;
  result: string | null;
  error: string | null;
  approvalId: string | null;
  checkpointId: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  error: string | null;
  checkpointId: string | null;
  approvalId: string | null;
}

export interface Checkpoint {
  id: string;
  threadId: string | null;
  filePath: string;
  tool: string;
  additions: number;
  deletions: number;
  beforeContent: string;
  afterContent: string;
  createdAt: string;
  restored: boolean;
}

export interface CommandResult {
  execId: string;
  approvalId: string | null;
  exitCode: number | null;
  output: string;
  durationMs: number;
  cancelled: boolean;
}

export interface CommandOutputEvent {
  execId: string;
  stream: "stdout" | "stderr" | "system";
  data: string;
}

export interface Task {
  id: string;
  threadId: string | null;
  title: string;
  status: "running" | "waiting_approval" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: number;
  ts: string;
  actor: string;
  action: string;
  target: string | null;
  detail: string | null;
  result: string | null;
}

export interface AppSettings {
  approvalMode: ApprovalMode;
  chatMode: ChatMode;
  commandWhitelist: string[];
  workspaceRestriction: boolean;
  defaultProvider: string;
  defaultModel: string;
  lastWorkspaceId: string | null;
  workbuddyConsent: boolean;
  networkHealthCheck: boolean;
  /** v0.1.5: full access — Build/Goal runs writes & commands without any approval. */
  fullAccess: boolean;
  /** v0.1.5: self-modification (write_mod) auto-apply without confirmation. */
  selfModifyAutoApply: boolean;
  /** v0.1.10: kernel-level privacy protection — redact outbound model requests & logs. */
  kernelPrivacy: boolean;
  /** v0.1.10: kernel anti-tamper protection — locks %USERPROFILE%\.chaos root folder. */
  kernelAntiTamper: boolean;
}

/** v0.1.10 kernel protection status shown in Settings. */
export interface KernelProtection {
  privacy: boolean;
  antiTamper: boolean;
  locked: boolean;
  root: string;
  detail: string;
}

export interface ProviderPatch {
  id: string;
  enabled?: boolean;
  priority?: number;
  baseUrl?: string;
  defaultModel?: string;
  customModels?: string[];
}

export interface TerminalRun {
  id: string;
  approvalId: string | null;
  command: string;
  cwd: string;
  status: "pending" | "running" | "done" | "rejected" | "error";
  output: string;
  exitCode: number | null;
  startedAt: number;
}

export interface TerminalTab {
  id: string;
  title: string;
  runs: TerminalRun[];
}

export interface TerminalApproval {
  approvalId: string;
  runId: string;
  tabId: string;
  command: string;
  detail: string;
  status: "pending" | "approved" | "rejected" | "modified";
}

export interface UpdateAsset {
  name: string;
  size: number;
  downloadUrl: string;
}

export interface UpdateProgress {
  stage: "checking" | "downloading" | "verifying" | "downloaded" | "installing" | "relaunching" | "error";
  version: string;
  downloaded: number;
  total: number;
  percent: number;
  message: string;
}

export interface UpdateDownloadResult {
  version: string;
  size: number;
  verified: boolean;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string | null;
  releaseTag: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string | null;
  assets: UpdateAsset[];
  checkedAt: string;
  repoUrl: string;
}

export interface Toast {
  id: string;
  kind: "info" | "success" | "error" | "warning";
  title: string;
  message?: string;
}


// ---------- v0.1.4: todos / knowledge / automations / account & sync ----------

export type TodoPriority = "low" | "medium" | "high";

export interface Todo {
  id: string;
  title: string;
  notes: string;
  priority: TodoPriority;
  dueAt: string | null;
  completed: boolean;
  threadId: string | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Automation {
  id: string;
  name: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// v0.1.6: 真实云同步（华为云 chaos-x-server @ http://113.44.38.81:3100）
export interface CloudAccount {
  id: string;
  email: string;
  displayName: string;
  username: string;
  createdAt: string;
  loggedIn: boolean;
  baseUrl: string;
  deviceId: string;
  deviceName: string;
}
/** 兼容旧命名（等价于 CloudAccount）。 */
export type AccountInfo = CloudAccount;

export type CloudResolveChoice = "local" | "remote" | "merge";

export interface CloudConflictSide {
  revision?: number | null;
  updatedAt?: string | null;
  deleted?: boolean;
  deviceId?: string | null;
  payload: Record<string, unknown> | null;
}

export interface CloudConflict {
  collection: string;
  objectId: string;
  detectedAt: string;
  /** 服务端当前对象：{ revision, updatedAt, deleted, payload } */
  server: CloudConflictSide;
  /** 本地待推送对象：{ payload, updatedAt, deleted, baseRevision } */
  local: CloudConflictSide & { baseRevision?: number | null };
}

export interface SyncState {
  /** logged_out | syncing | synced | offline | conflict */
  status: "logged_out" | "syncing" | "synced" | "offline" | "conflict" | string;
  lastSyncAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  revision: number;
  syncedCounts: Record<string, number>;
  pendingOutbox: number;
  conflicts: CloudConflict[];
  baseUrl: string;
  deviceId: string;
  deviceName: string;
  accountId: string | null;
  lastAttemptAt: string | null;
}

export interface SyncResult {
  ok: boolean;
  message: string;
  state: SyncState;
  /** 本次同步从云端实际应用到本机的对象数（>0 表示需要刷新界面数据）。 */
  pulled: number;
  /** 本次同步成功上传到云端的对象数。 */
  pushed: number;
}

export interface CloudDevice {
  id: string;
  deviceName: string;
  platform: string;
  lastSeenAt: string;
  createdAt: string;
  current: boolean;
}

export interface CloudHealth {
  ok: boolean;
  baseUrl: string;
  version: string;
  latencyMs: number;
  message: string;
}

export interface CloudExportResult {
  path: string;
  bytes: number;
}

// ---------- v0.1.5: plan, Mods runtime & immutable kernel lock ----------

export interface PlanStep {
  step: string;
  status: "pending" | "in_progress" | "completed" | string;
}

export interface ModValidationIssue {
  severity: "error" | "warning" | string;
  rule: string;
  message: string;
  line: number | null;
  column: number | null;
}

export interface ModValidation {
  ok: boolean;
  issues: ModValidationIssue[];
  events: string[];
  exportsRegister: boolean;
  hash: string;
}

export interface ModInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  dir: string;
  entry: string;
  code: string;
  enabled: boolean;
  installedAt: string;
  updatedAt: string;
  hash: string;
  signature: string;
  source: string;
  error: string | null;
}

export interface ModCircuitState {
  consecutiveFailures: number;
  frozen: boolean;
  frozenAt: string | null;
  lastError: string | null;
  threshold: number;
}

export interface ModList {
  mods: ModInfo[];
  modsRoot: string;
  circuit: ModCircuitState;
  gitAvailable: boolean;
  signature: string;
}

export interface ModHistoryEntry {
  hash: string;
  short: string;
  at: string;
  subject: string;
}

export interface ModHistoryResult {
  entries: ModHistoryEntry[];
  canUndo: boolean;
  gitAvailable: boolean;
}

export interface ModLogEntry {
  at: string;
  level: string;
  modId: string | null;
  event: string;
  message: string;
}

export interface KernelTamper {
  path: string;
  expected: string;
  actual: string;
  reason: string;
}

export interface KernelStatus {
  ok: boolean;
  checked: number;
  tampered: KernelTamper[];
  manifestPresent: boolean;
  appRoot: string | null;
  checkedAt: string;
  detail: string;
}

/** v0.1.11 内核强制保护模式：安装目录 / 数据目录被删除或编辑时激活，全局冻结所有操作。 */
export interface ForceLockStatus {
  active: boolean;
  triggeredAt: string | null;
  violations: KernelTamper[];
  detail: string;
}
