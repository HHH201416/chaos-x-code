//! SQLite persistence (settings, providers, projects, threads, messages, tool calls,
//! approvals, audit logs, tasks, checkpoints). Uses the Windows-provided winsqlite3.dll.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::models::{AppSettings, ProviderRow};

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  custom_models TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_opened_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  title TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  reasoning TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  created_at TEXT NOT NULL,
  reasoning_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  name TEXT NOT NULL,
  arguments TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT,
  error TEXT,
  approval_id TEXT,
  checkpoint_id TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  tool_call_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  path TEXT,
  command TEXT,
  diff TEXT,
  before_content TEXT,
  after_content TEXT,
  args_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  modified_args TEXT,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  result TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
  thread_id TEXT PRIMARY KEY,
  steps_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  due_at TEXT,
  completed INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT,
  project_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  thread_id TEXT,
  file_path TEXT NOT NULL,
  tool TEXT NOT NULL,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  before_content TEXT NOT NULL DEFAULT '',
  after_content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  restored INTEGER NOT NULL DEFAULT 0
);
"#;

pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据库目录失败：{}", e))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("打开 SQLite 数据库失败：{}", e))?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| e.to_string())?;
    conn.execute_batch(SCHEMA).map_err(|e| format!("初始化数据库表失败：{}", e))?;
    // Lightweight migrations for databases created by older versions.
    let _ = conn.execute("ALTER TABLE messages ADD COLUMN reasoning_ms INTEGER", []);
    seed(&conn)?;
    Ok(conn)
}

fn seed(conn: &Connection) -> Result<(), String> {
    let now = now_iso();
    let defaults = [
        ("deepseek", "DeepSeek", 1, 1, "https://api.deepseek.com/v1", "deepseek-chat"),
        ("codex", "Codex", 0, 2, "https://api.openai.com/v1", "gpt-5-codex"),
        ("dsh", "DSH", 0, 3, "", ""),
        ("workbuddy", "WorkBuddy", 0, 4, "", ""),
    ];
    for (id, name, enabled, priority, base_url, default_model) in defaults {
        conn.execute(
            "INSERT OR IGNORE INTO providers (id, name, enabled, priority, base_url, default_model, custom_models, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]', ?7)",
            params![id, name, enabled, priority, base_url, default_model, now],
        )
        .map_err(|e| e.to_string())?;
    }
    let d = AppSettings::default();
    let seeds: Vec<(&str, String)> = vec![
        ("approvalMode", d.approval_mode.clone()),
        ("chatMode", d.chat_mode.clone()),
        ("commandWhitelist", serde_json::to_string(&d.command_whitelist).unwrap_or_else(|_| "[]".into())),
        ("workspaceRestriction", d.workspace_restriction.to_string()),
        ("defaultProvider", d.default_provider.clone()),
        ("defaultModel", d.default_model.clone()),
        ("workbuddyConsent", d.workbuddy_consent.to_string()),
        ("networkHealthCheck", d.network_health_check.to_string()),
        ("fullAccess", d.full_access.to_string()),
        ("selfModifyAutoApply", d.self_modify_auto_apply.to_string()),
    ];
    for (k, v) in seeds {
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![k, v, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_iso()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_settings(conn: &Connection) -> AppSettings {
    let d = AppSettings::default();
    let b = |key: &str, def: bool| get_setting(conn, key).map(|v| v == "true").unwrap_or(def);
    let whitelist = get_setting(conn, "commandWhitelist")
        .and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok())
        .unwrap_or(d.command_whitelist.clone());
    let chat_mode = get_setting(conn, "chatMode")
        .filter(|m| matches!(m.as_str(), "ask" | "build" | "plan" | "goal"))
        .unwrap_or(d.chat_mode);
    AppSettings {
        approval_mode: get_setting(conn, "approvalMode").unwrap_or(d.approval_mode),
        chat_mode,
        command_whitelist: whitelist,
        workspace_restriction: true, // always enforced
        default_provider: get_setting(conn, "defaultProvider").unwrap_or(d.default_provider),
        default_model: get_setting(conn, "defaultModel").unwrap_or(d.default_model),
        last_workspace_id: get_setting(conn, "lastWorkspaceId").filter(|s| !s.is_empty()),
        workbuddy_consent: b("workbuddyConsent", d.workbuddy_consent),
        network_health_check: b("networkHealthCheck", d.network_health_check),
        full_access: b("fullAccess", d.full_access),
        self_modify_auto_apply: b("selfModifyAutoApply", d.self_modify_auto_apply),
    }
}

pub fn save_settings(conn: &Connection, s: &AppSettings) -> Result<(), String> {
    set_setting(conn, "approvalMode", &s.approval_mode)?;
    set_setting(conn, "chatMode", &s.chat_mode)?;
    set_setting(conn, "commandWhitelist", &serde_json::to_string(&s.command_whitelist).unwrap_or_else(|_| "[]".into()))?;
    set_setting(conn, "workspaceRestriction", "true")?;
    set_setting(conn, "defaultProvider", &s.default_provider)?;
    set_setting(conn, "defaultModel", &s.default_model)?;
    set_setting(conn, "lastWorkspaceId", s.last_workspace_id.as_deref().unwrap_or(""))?;
    set_setting(conn, "workbuddyConsent", if s.workbuddy_consent { "true" } else { "false" })?;
    set_setting(conn, "networkHealthCheck", if s.network_health_check { "true" } else { "false" })?;
    set_setting(conn, "fullAccess", if s.full_access { "true" } else { "false" })?;
    set_setting(conn, "selfModifyAutoApply", if s.self_modify_auto_apply { "true" } else { "false" })?;
    Ok(())
}

pub fn list_provider_rows(conn: &Connection) -> Result<Vec<ProviderRow>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, enabled, priority, base_url, default_model, custom_models FROM providers ORDER BY priority ASC, id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let custom: String = row.get(6)?;
            Ok(ProviderRow {
                id: row.get(0)?,
                name: row.get(1)?,
                enabled: row.get::<_, i64>(2)? != 0,
                priority: row.get(3)?,
                base_url: row.get(4)?,
                default_model: row.get(5)?,
                custom_models: serde_json::from_str(&custom).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn provider_row(conn: &Connection, id: &str) -> Result<ProviderRow, String> {
    list_provider_rows(conn)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("未知的 Provider：{}", id))
}
