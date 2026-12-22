//! Serializable data models shared with the frontend (camelCase on the wire).

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChaosPaths {
    pub root: String,
    pub config_file: String,
    pub providers_file: String,
    pub projects_file: String,
    pub logs_dir: String,
    pub cache_dir: String,
    pub vault_dir: String,
    pub themes_dir: String,
    pub sessions_dir: String,
    pub database_file: String,
    pub account_file: String,
    pub sync_state_file: String,
    pub outbox_dir: String,
    pub created: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub platform: String,
    pub chaos_root: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub opened_at: String,
    pub chaos_initialized: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub ignored: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub entries: Vec<DirEntry>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    pub name: String,
    pub content: String,
    pub size: u64,
    pub language: String,
    pub binary: bool,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: String,
    pub ahead: i64,
    pub behind: i64,
    pub files: Vec<GitFile>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    pub provider_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub enabled: bool,
    pub status: String,
    pub reason: String,
    pub priority: i64,
    pub base_url: String,
    pub default_model: String,
    pub custom_models: Vec<String>,
    pub models: Vec<ModelInfo>,
    pub needs_key: bool,
    pub has_key: bool,
    pub key_source: String,
    pub risk_notice: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHealth {
    pub id: String,
    pub ok: bool,
    pub status: String,
    pub message: String,
    pub latency_ms: Option<u64>,
    pub checked_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub provider_id: String,
    pub configured: bool,
    pub source: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallFunction {
    pub name: String,
    pub arguments: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ThreadToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub function: ToolCallFunction,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub thread_id: String,
    pub role: String,
    pub content: String,
    pub reasoning: Option<String>,
    pub tool_calls: Option<Vec<ThreadToolCall>>,
    pub tool_call_id: Option<String>,
    pub created_at: String,
    pub reasoning_ms: Option<i64>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MessageInput {
    pub id: Option<String>,
    pub thread_id: String,
    pub role: String,
    pub content: String,
    pub reasoning: Option<String>,
    pub tool_calls: Option<Vec<ThreadToolCall>>,
    pub tool_call_id: Option<String>,
    pub created_at: Option<String>,
    pub reasoning_ms: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallAccum {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatDone {
    pub request_id: String,
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCallAccum>,
    pub usage: Option<Usage>,
    pub finish_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderChatArgs {
    pub request_id: String,
    pub provider_id: String,
    pub model: String,
    pub messages: Vec<Value>,
    pub tools: Option<Vec<Value>>,
    pub temperature: Option<f32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub thread_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub path: Option<String>,
    pub command: Option<String>,
    pub diff: Option<String>,
    pub before_content: Option<String>,
    pub after_content: Option<String>,
    pub status: String,
    pub modified_args: Option<Value>,
    pub additions: i64,
    pub deletions: i64,
    pub created_at: String,
    pub decided_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolPreview {
    pub approval: Approval,
    pub effective_args: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub ok: bool,
    pub output: String,
    pub error: Option<String>,
    pub checkpoint_id: Option<String>,
    pub approval_id: Option<String>,
}

impl ToolResult {
    pub fn ok(output: impl Into<String>) -> Self {
        Self {
            ok: true,
            output: output.into(),
            error: None,
            checkpoint_id: None,
            approval_id: None,
        }
    }
    pub fn err(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            output: String::new(),
            error: Some(error.into()),
            checkpoint_id: None,
            approval_id: None,
        }
    }
}

/// Persisted execution record of a single tool call (mirrors the `tool_calls` table).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRecord {
    pub id: String,
    pub thread_id: Option<String>,
    pub name: String,
    pub arguments: Value,
    pub status: String,
    pub result: Option<String>,
    pub error: Option<String>,
    pub approval_id: Option<String>,
    pub checkpoint_id: Option<String>,
    pub created_at: String,
    pub finished_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallListArgs {
    pub thread_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: String,
    pub thread_id: Option<String>,
    pub file_path: String,
    pub tool: String,
    pub additions: i64,
    pub deletions: i64,
    pub before_content: String,
    pub after_content: String,
    pub created_at: String,
    pub restored: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub exec_id: String,
    pub approval_id: Option<String>,
    pub exit_code: Option<i32>,
    pub output: String,
    pub duration_ms: u64,
    pub cancelled: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutputEvent {
    pub exec_id: String,
    pub stream: String,
    pub data: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub thread_id: Option<String>,
    pub title: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AuditLog {
    pub id: i64,
    pub ts: String,
    pub actor: String,
    pub action: String,
    pub target: Option<String>,
    pub detail: Option<String>,
    pub result: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub approval_mode: String,
    #[serde(default = "default_chat_mode")]
    pub chat_mode: String,
    pub command_whitelist: Vec<String>,
    pub workspace_restriction: bool,
    pub default_provider: String,
    pub default_model: String,
    pub last_workspace_id: Option<String>,
    pub workbuddy_consent: bool,
    pub network_health_check: bool,
}

pub fn default_chat_mode() -> String {
    "build".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            approval_mode: "approval".into(),
            chat_mode: "build".into(),
            command_whitelist: vec![
                "git status".into(),
                "git diff".into(),
                "git log".into(),
                "ls".into(),
                "dir".into(),
                "node -v".into(),
                "npm -v".into(),
            ],
            workspace_restriction: true,
            default_provider: "deepseek".into(),
            default_model: "deepseek-chat".into(),
            last_workspace_id: None,
            workbuddy_consent: false,
            network_health_check: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPatch {
    pub id: String,
    pub enabled: Option<bool>,
    pub priority: Option<i64>,
    pub base_url: Option<String>,
    pub default_model: Option<String>,
    pub custom_models: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRow {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub priority: i64,
    pub base_url: String,
    pub default_model: String,
    pub custom_models: Vec<String>,
}

// ---------- command argument structs ----------
#[derive(Deserialize)]
pub struct WhichArgs {
    pub which: String,
}
#[derive(Deserialize)]
pub struct PathArgs {
    pub path: String,
}
#[derive(Deserialize)]
pub struct IdArgs {
    pub id: String,
}
#[derive(Deserialize)]
pub struct SearchArgs {
    pub query: String,
    pub path: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileArgs {
    pub path: String,
    pub content: String,
    pub approval_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPatchArgs {
    pub path: String,
    pub old_string: String,
    pub new_string: String,
    pub replace_all: Option<bool>,
    pub approval_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunCommandArgs {
    pub command: String,
    pub cwd: Option<String>,
    pub approval_id: Option<String>,
    pub exec_id: String,
    pub thread_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecIdArgs {
    pub exec_id: String,
}
#[derive(Deserialize)]
pub struct GitDiffArgs {
    pub path: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackArgs {
    pub mode: String,
    pub checkpoint_id: Option<String>,
    pub path: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderIdArgs {
    pub provider_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestIdArgs {
    pub request_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHealthArgs {
    pub provider_id: Option<String>,
}
#[derive(Deserialize)]
pub struct ProviderPatchArgs {
    pub patch: ProviderPatch,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSetArgs {
    pub provider_id: String,
    pub secret: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadCreateArgs {
    pub project_id: Option<String>,
    pub title: Option<String>,
    pub provider_id: Option<String>,
    pub model: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadUpdateArgs {
    pub id: String,
    pub title: Option<String>,
    pub provider_id: Option<String>,
    pub model: Option<String>,
    pub status: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadIdArgs {
    pub thread_id: String,
}
#[derive(Deserialize)]
pub struct MessageAppendArgs {
    pub message: MessageInput,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageUpdateArgs {
    pub id: String,
    pub thread_id: String,
    pub content: Option<String>,
    pub reasoning: Option<String>,
    pub tool_calls: Option<Vec<ThreadToolCall>>,
    pub pending: Option<bool>,
    pub error: Option<bool>,
    pub reasoning_ms: Option<i64>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDeleteFromArgs {
    pub thread_id: String,
    pub from_message_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolPreviewArgs {
    pub tool_call_id: String,
    pub thread_id: String,
    pub name: String,
    pub args: Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecuteArgs {
    pub tool_call_id: String,
    pub thread_id: String,
    pub name: String,
    pub args: Value,
    pub approval_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalListArgs {
    pub thread_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalDecideArgs {
    pub approval_id: String,
    pub decision: String,
    pub modified_args: Option<Value>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCreateArgs {
    pub thread_id: Option<String>,
    pub title: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskUpdateArgs {
    pub id: String,
    pub status: String,
}
#[derive(Deserialize)]
pub struct SettingsSetArgs {
    pub settings: AppSettings,
}
#[derive(Deserialize)]
pub struct AuditListArgs {
    pub limit: Option<i64>,
}


// ---------- v0.1.4: todos / knowledge / automations / account & sync ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub notes: String,
    pub priority: String,
    pub due_at: Option<String>,
    pub completed: bool,
    pub thread_id: Option<String>,
    pub project_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoCreateArgs {
    pub title: String,
    pub notes: Option<String>,
    pub priority: Option<String>,
    pub due_at: Option<String>,
    pub thread_id: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoUpdateArgs {
    pub id: String,
    pub title: Option<String>,
    pub notes: Option<String>,
    pub priority: Option<String>,
    pub due_at: Option<String>,
    pub completed: Option<bool>,
    pub thread_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeNote {
    pub id: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSaveArgs {
    pub id: Option<String>,
    pub title: String,
    pub content: String,
    pub tags: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub interval_minutes: i64,
    pub enabled: bool,
    pub last_run_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationSaveArgs {
    pub id: Option<String>,
    pub name: String,
    pub prompt: String,
    pub interval_minutes: Option<i64>,
    pub enabled: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub created_at: String,
    pub last_login_at: Option<String>,
    pub logged_in: bool,
    pub sync_dir: String,
    pub sync_endpoint: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountAuthArgs {
    pub email: String,
    pub password: String,
    pub display_name: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    pub status: String,
    pub last_sync_at: Option<String>,
    pub last_result: Option<String>,
    pub revision: i64,
    pub synced_counts: serde_json::Value,
    pub snapshot_path: String,
    pub sync_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSyncArgs {
    pub sync_dir: Option<String>,
    pub sync_endpoint: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub ok: bool,
    pub message: String,
    pub state: SyncState,
}
