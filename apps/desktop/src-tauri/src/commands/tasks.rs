//! Task queue commands (in-thread tasks and agent runs).

use rusqlite::params;
use tauri::State;

use crate::db;
use crate::models::*;
use crate::state::{lock, AppState};

const TASK_STATUSES: &[&str] = &[
    "queued",
    "running",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
];

fn task_from_row(row: &rusqlite::Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        title: row.get(2)?,
        status: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

#[tauri::command]
pub fn task_list(state: State<AppState>) -> Result<Vec<Task>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, thread_id, title, status, created_at, updated_at FROM tasks ORDER BY rowid DESC LIMIT 200")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], task_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn task_create(state: State<AppState>, args: TaskCreateArgs) -> Result<Task, String> {
    let conn = lock(&state.conn);
    let now = db::now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let title = {
        let t = args.title.trim();
        if t.is_empty() {
            "未命名任务".to_string()
        } else {
            audit::truncate_chars(t, 120)
        }
    };
    let thread_id = args.thread_id.filter(|s| !s.trim().is_empty());
    conn.execute(
        "INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at) VALUES (?1, ?2, ?3, 'running', ?4, ?4)",
        params![id, thread_id, title, now],
    )
    .map_err(|e| format!("创建任务失败：{}", e))?;
    task_get(&conn, &id)
}

fn task_get(conn: &rusqlite::Connection, id: &str) -> Result<Task, String> {
    conn.query_row(
        "SELECT id, thread_id, title, status, created_at, updated_at FROM tasks WHERE id = ?1",
        params![id],
        task_from_row,
    )
    .map_err(|_| "任务不存在".to_string())
}

#[tauri::command]
pub fn task_update(state: State<AppState>, args: TaskUpdateArgs) -> Result<Task, String> {
    let status = args.status.trim();
    if !TASK_STATUSES.contains(&status) {
        return Err(format!("无效的任务状态：{}", status));
    }
    let conn = lock(&state.conn);
    let changed = conn
        .execute(
            "UPDATE tasks SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status, db::now_iso(), args.id],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("任务不存在".into());
    }
    task_get(&conn, &args.id)
}

#[tauri::command]
pub fn task_cancel(state: State<AppState>, args: IdArgs) -> Result<Task, String> {
    let conn = lock(&state.conn);
    let changed = conn
        .execute(
            "UPDATE tasks SET status = 'cancelled', updated_at = ?1 WHERE id = ?2 AND status NOT IN ('completed', 'failed')",
            params![db::now_iso(), args.id],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        // Either unknown id or already finished; return the current row when it exists.
        if let Ok(t) = task_get(&conn, &args.id) {
            return Ok(t);
        }
        return Err("任务不存在".into());
    }
    task_get(&conn, &args.id)
}

use crate::security::audit;
