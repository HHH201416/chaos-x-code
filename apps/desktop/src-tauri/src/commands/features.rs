//! v0.1.4 commands: todos, knowledge notes, automations, local account and
//! cloud-sync mirror. All data stays under `%USERPROFILE%\.chaos`; secrets
//! (vault keys, `.env`, provider API keys) are never included in sync snapshots.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::State;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

fn read_json(path: &Path) -> Option<Value> {
    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入 {} 失败：{}", path.display(), e))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("替换 {} 失败：{}", path.display(), e))
}

/* ============================== todos ============================== */

fn todo_from_row(row: &rusqlite::Row) -> rusqlite::Result<Todo> {
    Ok(Todo {
        id: row.get(0)?,
        title: row.get(1)?,
        notes: row.get(2)?,
        priority: row.get(3)?,
        due_at: row.get(4)?,
        completed: row.get::<_, i64>(5)? != 0,
        thread_id: row.get(6)?,
        project_id: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

const TODO_COLS: &str = "id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at";

fn todo_by_id(conn: &rusqlite::Connection, id: &str) -> Result<Todo, String> {
    conn.query_row(
        &format!("SELECT {} FROM todos WHERE id = ?1", TODO_COLS),
        params![id],
        todo_from_row,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "待办不存在".to_string())
}

fn normalize_priority(p: &str) -> String {
    match p.trim() {
        "low" => "low".into(),
        "high" => "high".into(),
        _ => "medium".into(),
    }
}

fn clean_due(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

#[tauri::command]
pub fn todo_list(state: State<AppState>) -> Result<Vec<Todo>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM todos ORDER BY completed ASC, CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, updated_at DESC",
            TODO_COLS
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], todo_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn todo_create(state: State<AppState>, args: TodoCreateArgs) -> Result<Todo, String> {
    let title = args.title.trim();
    if title.is_empty() {
        return Err("待办标题不能为空".into());
    }
    let conn = lock(&state.conn);
    let id = uuid::Uuid::new_v4().to_string();
    let now = db::now_iso();
    let project_id = args.project_id.filter(|s| !s.trim().is_empty()).or_else(|| db::get_setting(&conn, "lastWorkspaceId"));
    conn.execute(
        "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?8)",
        params![
            id,
            audit::truncate_chars(title, 200),
            audit::truncate_chars(args.notes.as_deref().unwrap_or(""), 4000),
            normalize_priority(args.priority.as_deref().unwrap_or("medium")),
            clean_due(args.due_at),
            args.thread_id.filter(|s| !s.trim().is_empty()),
            project_id,
            now
        ],
    )
    .map_err(|e| format!("创建待办失败：{}", e))?;
    todo_by_id(&conn, &id)
}

#[tauri::command]
pub fn todo_update(state: State<AppState>, args: TodoUpdateArgs) -> Result<Todo, String> {
    let conn = lock(&state.conn);
    let cur = todo_by_id(&conn, &args.id)?;
    let title = args
        .title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or(cur.title);
    let notes = args.notes.unwrap_or(cur.notes);
    let priority = args.priority.map(|p| normalize_priority(&p)).unwrap_or(cur.priority);
    let due_at = match args.due_at {
        Some(v) => clean_due(Some(v)),
        None => cur.due_at,
    };
    let completed = args.completed.unwrap_or(cur.completed);
    let thread_id = match args.thread_id {
        Some(v) if v.trim().is_empty() => None,
        Some(v) => Some(v),
        None => cur.thread_id,
    };
    conn.execute(
        "UPDATE todos SET title = ?1, notes = ?2, priority = ?3, due_at = ?4, completed = ?5, thread_id = ?6, updated_at = ?7 WHERE id = ?8",
        params![
            audit::truncate_chars(&title, 200),
            audit::truncate_chars(&notes, 4000),
            priority,
            due_at,
            if completed { 1 } else { 0 },
            thread_id,
            db::now_iso(),
            args.id
        ],
    )
    .map_err(|e| format!("更新待办失败：{}", e))?;
    todo_by_id(&conn, &args.id)
}

#[tauri::command]
pub fn todo_delete(state: State<AppState>, args: IdArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    conn.execute("DELETE FROM todos WHERE id = ?1", params![args.id])
        .map_err(|e| format!("删除待办失败：{}", e))?;
    Ok(())
}

/* ============================ knowledge ============================ */

fn note_from_row(row: &rusqlite::Row) -> rusqlite::Result<KnowledgeNote> {
    let tags: String = row.get(3)?;
    Ok(KnowledgeNote {
        id: row.get(0)?,
        title: row.get(1)?,
        content: row.get(2)?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

#[tauri::command]
pub fn knowledge_list(state: State<AppState>) -> Result<Vec<KnowledgeNote>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, title, content, tags, created_at, updated_at FROM knowledge_notes ORDER BY updated_at DESC LIMIT 500")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], note_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn knowledge_save(state: State<AppState>, args: KnowledgeSaveArgs) -> Result<KnowledgeNote, String> {
    let title = args.title.trim();
    if title.is_empty() {
        return Err("知识条目标题不能为空".into());
    }
    let conn = lock(&state.conn);
    let now = db::now_iso();
    let id = match args.id.filter(|s| !s.trim().is_empty()) {
        Some(id) => {
            let exists: Option<String> = conn
                .query_row("SELECT id FROM knowledge_notes WHERE id = ?1", params![id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            match exists {
                Some(_) => {
                    conn.execute(
                        "UPDATE knowledge_notes SET title = ?1, content = ?2, updated_at = ?3 WHERE id = ?4",
                        params![audit::truncate_chars(title, 160), audit::truncate_chars(&args.content, 100_000), now, id],
                    )
                    .map_err(|e| format!("保存知识条目失败：{}", e))?;
                    id
                }
                None => return Err("知识条目不存在".into()),
            }
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let tags = serde_json::to_string(&args.tags.unwrap_or_default()).unwrap_or_else(|_| "[]".into());
            conn.execute(
                "INSERT INTO knowledge_notes (id, title, content, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id, audit::truncate_chars(title, 160), audit::truncate_chars(&args.content, 100_000), tags, now],
            )
            .map_err(|e| format!("保存知识条目失败：{}", e))?;
            id
        }
    };
    conn.query_row(
        "SELECT id, title, content, tags, created_at, updated_at FROM knowledge_notes WHERE id = ?1",
        params![id],
        note_from_row,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn knowledge_delete(state: State<AppState>, args: IdArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    conn.execute("DELETE FROM knowledge_notes WHERE id = ?1", params![args.id])
        .map_err(|e| format!("删除知识条目失败：{}", e))?;
    Ok(())
}

/* ============================ automations ============================ */

fn automation_from_row(row: &rusqlite::Row) -> rusqlite::Result<Automation> {
    Ok(Automation {
        id: row.get(0)?,
        name: row.get(1)?,
        prompt: row.get(2)?,
        interval_minutes: row.get(3)?,
        enabled: row.get::<_, i64>(4)? != 0,
        last_run_at: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn automation_by_id(conn: &rusqlite::Connection, id: &str) -> Result<Automation, String> {
    conn.query_row(
        "SELECT id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at FROM automations WHERE id = ?1",
        params![id],
        automation_from_row,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "自动化任务不存在".to_string())
}

#[tauri::command]
pub fn automation_list(state: State<AppState>) -> Result<Vec<Automation>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at FROM automations ORDER BY created_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], automation_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn automation_save(state: State<AppState>, args: AutomationSaveArgs) -> Result<Automation, String> {
    let name = args.name.trim();
    let prompt = args.prompt.trim();
    if name.is_empty() {
        return Err("自动化任务名称不能为空".into());
    }
    if prompt.is_empty() {
        return Err("自动化任务指令不能为空".into());
    }
    let interval = args.interval_minutes.unwrap_or(0).clamp(0, 60 * 24 * 7);
    let enabled = args.enabled.unwrap_or(true);
    let conn = lock(&state.conn);
    let now = db::now_iso();
    let id = match args.id.filter(|s| !s.trim().is_empty()) {
        Some(id) => {
            let cur = automation_by_id(&conn, &id)?;
            conn.execute(
                "UPDATE automations SET name = ?1, prompt = ?2, interval_minutes = ?3, enabled = ?4, updated_at = ?5 WHERE id = ?6",
                params![
                    audit::truncate_chars(name, 120),
                    audit::truncate_chars(prompt, 8000),
                    interval,
                    if enabled { 1 } else { 0 },
                    now,
                    id
                ],
            )
            .map_err(|e| format!("保存自动化任务失败：{}", e))?;
            let _ = cur;
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO automations (id, name, prompt, interval_minutes, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                params![
                    id,
                    audit::truncate_chars(name, 120),
                    audit::truncate_chars(prompt, 8000),
                    interval,
                    if enabled { 1 } else { 0 },
                    now
                ],
            )
            .map_err(|e| format!("保存自动化任务失败：{}", e))?;
            id
        }
    };
    automation_by_id(&conn, &id)
}

#[tauri::command]
pub fn automation_delete(state: State<AppState>, args: IdArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    conn.execute("DELETE FROM automations WHERE id = ?1", params![args.id])
        .map_err(|e| format!("删除自动化任务失败：{}", e))?;
    Ok(())
}

#[tauri::command]
pub fn automation_mark_run(state: State<AppState>, args: IdArgs) -> Result<Automation, String> {
    let conn = lock(&state.conn);
    let now = db::now_iso();
    conn.execute(
        "UPDATE automations SET last_run_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, args.id],
    )
    .map_err(|e| e.to_string())?;
    automation_by_id(&conn, &args.id)
}

/* ========================= account & cloud sync ========================= */

struct AccountFile {
    account: Option<Value>,
    sync_dir: String,
    sync_endpoint: String,
}

fn account_file_path(state: &AppState) -> PathBuf {
    PathBuf::from(&state.paths.account_file)
}

fn load_account_file(state: &AppState) -> AccountFile {
    let v = read_json(&account_file_path(state)).unwrap_or_else(|| json!({}));
    AccountFile {
        account: v.get("account").cloned().filter(|a| !a.is_null()),
        sync_dir: v
            .get("syncDir")
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| PathBuf::from(&state.paths.root).join("sync").to_string_lossy().to_string()),
        sync_endpoint: v.get("syncEndpoint").and_then(|x| x.as_str()).unwrap_or("").to_string(),
    }
}

fn save_account_file(state: &AppState, file: &AccountFile) -> Result<(), String> {
    let value = json!({
        "schemaVersion": 1,
        "account": file.account,
        "syncDir": file.sync_dir,
        "syncEndpoint": file.sync_endpoint,
    });
    write_json(&account_file_path(state), &value)
}

fn account_info(file: &AccountFile) -> AccountInfo {
    match &file.account {
        Some(a) => AccountInfo {
            id: a.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            email: a.get("email").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            display_name: a.get("displayName").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            created_at: a.get("createdAt").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            last_login_at: a.get("lastLoginAt").and_then(|v| v.as_str()).map(|s| s.to_string()),
            logged_in: a.get("loggedIn").and_then(|v| v.as_bool()).unwrap_or(false),
            sync_dir: file.sync_dir.clone(),
            sync_endpoint: file.sync_endpoint.clone(),
        },
        None => AccountInfo {
            id: String::new(),
            email: String::new(),
            display_name: String::new(),
            created_at: String::new(),
            last_login_at: None,
            logged_in: false,
            sync_dir: file.sync_dir.clone(),
            sync_endpoint: file.sync_endpoint.clone(),
        },
    }
}

fn hash_password(salt: &str, password: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(salt.as_bytes());
    hasher.update(b":");
    hasher.update(password.as_bytes());
    hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect::<String>()
}

fn valid_email(email: &str) -> bool {
    let e = email.trim();
    let mut parts = e.split('@');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(user), Some(domain), None) => !user.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.'),
        _ => false,
    }
}

#[tauri::command]
pub fn account_get(state: State<AppState>) -> Result<AccountInfo, String> {
    Ok(account_info(&load_account_file(&state)))
}

#[tauri::command]
pub fn account_register(state: State<AppState>, args: AccountAuthArgs) -> Result<AccountInfo, String> {
    let email = args.email.trim().to_lowercase();
    if !valid_email(&email) {
        return Err("请输入有效的邮箱地址".into());
    }
    if args.password.chars().count() < 6 {
        return Err("密码至少需要 6 位".into());
    }
    let mut file = load_account_file(&state);
    if file.account.is_some() {
        return Err("本机已存在账号，请直接登录（或先退出并清除本地账号）".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let salt = uuid::Uuid::new_v4().to_string();
    let display_name = args
        .display_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| email.split('@').next().unwrap_or("user").to_string());
    let now = db::now_iso();
    file.account = Some(json!({
        "id": id,
        "email": email,
        "displayName": audit::truncate_chars(&display_name, 60),
        "salt": salt,
        "passwordHash": hash_password(&salt, &args.password),
        "createdAt": now,
        "lastLoginAt": now,
        "loggedIn": true,
    }));
    save_account_file(&state, &file)?;
    {
        let conn = lock(&state.conn);
        audit::audit(&conn, &state.paths, "user", "account.register", Some(&email), None, "ok");
    }
    Ok(account_info(&file))
}

#[tauri::command]
pub fn account_login(state: State<AppState>, args: AccountAuthArgs) -> Result<AccountInfo, String> {
    let email = args.email.trim().to_lowercase();
    let mut file = load_account_file(&state);
    let Some(acc) = file.account.as_ref() else {
        return Err("本机尚未注册账号，请先注册".into());
    };
    let stored_email = acc.get("email").and_then(|v| v.as_str()).unwrap_or("");
    let salt = acc.get("salt").and_then(|v| v.as_str()).unwrap_or("");
    let hash = acc.get("passwordHash").and_then(|v| v.as_str()).unwrap_or("");
    if stored_email != email || hash_password(salt, &args.password) != hash {
        return Err("邮箱或密码不正确".into());
    }
    let now = db::now_iso();
    if let Some(obj) = file.account.as_mut().and_then(|a| a.as_object_mut()) {
        obj.insert("loggedIn".into(), Value::Bool(true));
        obj.insert("lastLoginAt".into(), Value::String(now));
    }
    save_account_file(&state, &file)?;
    {
        let conn = lock(&state.conn);
        audit::audit(&conn, &state.paths, "user", "account.login", Some(&email), None, "ok");
    }
    Ok(account_info(&file))
}

#[tauri::command]
pub fn account_logout(state: State<AppState>) -> Result<AccountInfo, String> {
    let mut file = load_account_file(&state);
    if let Some(obj) = file.account.as_mut().and_then(|a| a.as_object_mut()) {
        obj.insert("loggedIn".into(), Value::Bool(false));
    }
    save_account_file(&state, &file)?;
    {
        let conn = lock(&state.conn);
        audit::audit(&conn, &state.paths, "user", "account.logout", None, None, "ok");
    }
    Ok(account_info(&file))
}

#[tauri::command]
pub fn account_update_sync(state: State<AppState>, args: AccountSyncArgs) -> Result<AccountInfo, String> {
    let mut file = load_account_file(&state);
    if let Some(dir) = args.sync_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        file.sync_dir = dir;
    }
    if let Some(ep) = args.sync_endpoint {
        file.sync_endpoint = ep.trim().to_string();
    }
    save_account_file(&state, &file)?;
    Ok(account_info(&file))
}

fn sync_state_path(state: &AppState) -> PathBuf {
    PathBuf::from(&state.paths.sync_state_file)
}

fn read_sync_state(state: &AppState, file: &AccountFile) -> SyncState {
    let v = read_json(&sync_state_path(state)).unwrap_or_else(|| json!({}));
    let sync_dir = PathBuf::from(&file.sync_dir);
    SyncState {
        status: v.get("status").and_then(|x| x.as_str()).unwrap_or("idle").to_string(),
        last_sync_at: v.get("lastSyncAt").and_then(|x| x.as_str()).map(|s| s.to_string()),
        last_result: v.get("lastResult").and_then(|x| x.as_str()).map(|s| s.to_string()),
        revision: v.get("revision").and_then(|x| x.as_i64()).unwrap_or(0),
        synced_counts: v.get("syncedCounts").cloned().unwrap_or_else(|| json!({})),
        snapshot_path: v
            .get("snapshotPath")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| sync_dir.join("snapshot.json").to_string_lossy().to_string()),
        sync_dir: file.sync_dir.clone(),
    }
}

#[tauri::command]
pub fn sync_status(state: State<AppState>) -> Result<SyncState, String> {
    let file = load_account_file(&state);
    Ok(read_sync_state(&state, &file))
}

#[tauri::command]
pub fn sync_now(state: State<AppState>) -> Result<SyncResult, String> {
    let file = load_account_file(&state);
    let Some(acc) = file.account.as_ref() else {
        return Err("请先注册并登录账号后再同步".into());
    };
    if !acc.get("loggedIn").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err("账号未登录，请先登录后再同步".into());
    }
    let account_id = acc.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let email = acc.get("email").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let snapshot: Value;
    let counts: Value;
    {
        let conn = lock(&state.conn);
        let projects: Vec<Value> = {
            let mut stmt = conn.prepare("SELECT id, name, path, created_at, last_opened_at FROM projects ORDER BY created_at ASC").map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "path": r.get::<_, String>(2)?,
                        "createdAt": r.get::<_, String>(3)?,
                        "lastOpenedAt": r.get::<_, String>(4)?,
                    }))
                })
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };
        let threads: Vec<Value> = {
            let mut stmt = conn.prepare("SELECT id, project_id, title, provider_id, model, status, created_at, updated_at FROM threads ORDER BY created_at ASC").map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "projectId": r.get::<_, Option<String>>(1)?,
                        "title": r.get::<_, String>(2)?,
                        "providerId": r.get::<_, Option<String>>(3)?,
                        "model": r.get::<_, Option<String>>(4)?,
                        "status": r.get::<_, String>(5)?,
                        "createdAt": r.get::<_, String>(6)?,
                        "updatedAt": r.get::<_, String>(7)?,
                    }))
                })
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };
        let messages: Vec<Value> = {
            let mut stmt = conn.prepare("SELECT id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at FROM messages ORDER BY thread_id ASC, rowid ASC").map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?,
                        "threadId": r.get::<_, String>(1)?,
                        "role": r.get::<_, String>(2)?,
                        "content": r.get::<_, String>(3)?,
                        "reasoning": r.get::<_, Option<String>>(4)?,
                        "toolCalls": r.get::<_, Option<String>>(5).ok().flatten().and_then(|s| serde_json::from_str::<Value>(&s).ok()),
                        "toolCallId": r.get::<_, Option<String>>(6)?,
                        "createdAt": r.get::<_, String>(7)?,
                    }))
                })
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };
        let todos: Vec<Value> = {
            let mut stmt = conn
                .prepare(&format!("SELECT {} FROM todos ORDER BY created_at ASC", TODO_COLS))
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], todo_from_row).map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok())
                .map(|t| {
                    json!({
                        "id": t.id, "title": t.title, "notes": t.notes, "priority": t.priority,
                        "dueAt": t.due_at, "completed": t.completed, "threadId": t.thread_id,
                        "projectId": t.project_id, "createdAt": t.created_at, "updatedAt": t.updated_at,
                    })
                })
                .collect()
        };
        // Settings synced without any secret material; API keys only live in the vault.
        let settings_value = serde_json::to_value(db::get_settings(&conn)).unwrap_or_else(|_| json!({}));
        let prev = read_sync_state(&state, &file);
        let revision = prev.revision + 1;
        counts = json!({
            "projects": projects.len(),
            "threads": threads.len(),
            "messages": messages.len(),
            "todos": todos.len(),
            "settings": 1,
        });
        snapshot = json!({
            "schemaVersion": 1,
            "app": "Chaos X Code",
            "appVersion": env!("CARGO_PKG_VERSION"),
            "syncedAt": db::now_iso(),
            "revision": revision,
            "account": { "id": account_id, "email": email },
            "excluded": ["vault", "apiKeys", ".env", "workspaceFiles"],
            "data": {
                "projects": projects,
                "threads": threads,
                "messages": messages,
                "todos": todos,
                "settings": settings_value,
            }
        });
    }

    let target_dir = PathBuf::from(&file.sync_dir);
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建同步目录失败：{}", e))?;
    let snapshot_path = target_dir.join("snapshot.json");
    write_json(&snapshot_path, &snapshot)?;
    // Mirror a copy into the outbox as a durable "last pushed" record.
    let outbox = PathBuf::from(&state.paths.outbox_dir);
    let _ = fs::create_dir_all(&outbox);
    let _ = write_json(&outbox.join("last-sync.json"), &snapshot);

    let prev = read_sync_state(&state, &file);
    let now = db::now_iso();
    let message = if file.sync_endpoint.trim().is_empty() {
        format!("已同步到同步目录：{}（{}）", target_dir.display(), counts)
    } else {
        format!(
            "已写入同步目录：{}（{}）；云端端点 {} 仅为配置保留，本地镜像可用",
            target_dir.display(),
            counts,
            file.sync_endpoint
        )
    };
    let state_value = json!({
        "schemaVersion": 1,
        "status": "synced",
        "lastSyncAt": now,
        "lastResult": message,
        "revision": prev.revision + 1,
        "syncedCounts": counts,
        "snapshotPath": snapshot_path.to_string_lossy().to_string(),
    });
    write_json(&sync_state_path(&state), &state_value)?;
    {
        let conn = lock(&state.conn);
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "sync.push",
            Some(&snapshot_path.to_string_lossy()),
            Some(&format!("counts={}", counts)),
            "ok",
        );
    }
    Ok(SyncResult {
        ok: true,
        message,
        state: SyncState {
            status: "synced".into(),
            last_sync_at: Some(now),
            last_result: Some(state_value.get("lastResult").and_then(|v| v.as_str()).unwrap_or("").to_string()),
            revision: prev.revision + 1,
            synced_counts: counts,
            snapshot_path: snapshot_path.to_string_lossy().to_string(),
            sync_dir: file.sync_dir.clone(),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_is_salted_and_stable() {
        let a = hash_password("salt-a", "secret123");
        let b = hash_password("salt-b", "secret123");
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert_eq!(a, hash_password("salt-a", "secret123"));
    }

    #[test]
    fn email_validation() {
        assert!(valid_email("user@example.com"));
        assert!(!valid_email("user@"));
        assert!(!valid_email("@example.com"));
        assert!(!valid_email("user.example.com"));
        assert!(!valid_email("a@b@c.com"));
    }

    #[test]
    fn priority_defaults_to_medium() {
        assert_eq!(normalize_priority("HIGH"), "medium");
        assert_eq!(normalize_priority(" high "), "high");
        assert_eq!(normalize_priority("low"), "low");
        assert_eq!(normalize_priority("weird"), "medium");
    }
}
