//! Thread and message persistence commands.

use rusqlite::{params, OptionalExtension};
use tauri::State;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

fn thread_from_row(row: &rusqlite::Row) -> rusqlite::Result<Thread> {
    Ok(Thread {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        provider_id: row.get(3)?,
        model: row.get(4)?,
        status: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn message_from_row(row: &rusqlite::Row) -> rusqlite::Result<Message> {
    let tool_calls: Option<String> = row.get(5)?;
    Ok(Message {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        reasoning: row.get(4)?,
        tool_calls: tool_calls.and_then(|s| serde_json::from_str::<Vec<ThreadToolCall>>(&s).ok()),
        tool_call_id: row.get(6)?,
        created_at: row.get(7)?,
        reasoning_ms: row.get(8)?,
    })
}

fn thread_by_id(conn: &rusqlite::Connection, id: &str) -> Result<Thread, String> {
    conn.query_row(
        "SELECT id, project_id, title, provider_id, model, status, created_at, updated_at FROM threads WHERE id = ?1",
        params![id],
        thread_from_row,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "线程不存在".to_string())
}

#[tauri::command]
pub fn thread_list(state: State<AppState>) -> Result<Vec<Thread>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, project_id, title, provider_id, model, status, created_at, updated_at FROM threads ORDER BY updated_at DESC, rowid DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], thread_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn thread_create(state: State<AppState>, args: ThreadCreateArgs) -> Result<Thread, String> {
    let conn = lock(&state.conn);
    let now = db::now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let title = args
        .title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "新线程".to_string());
    let provider_id = args
        .provider_id
        .filter(|p| !p.trim().is_empty())
        .or_else(|| db::get_setting(&conn, "defaultProvider"));
    let model = args
        .model
        .filter(|m| !m.trim().is_empty())
        .or_else(|| db::get_setting(&conn, "defaultModel"));
    conn.execute(
        "INSERT INTO threads (id, project_id, title, provider_id, model, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'idle', ?6, ?6)",
        params![id, args.project_id, title, provider_id, model, now],
    )
    .map_err(|e| format!("创建线程失败：{}", e))?;
    thread_by_id(&conn, &id)
}

#[tauri::command]
pub fn thread_update(state: State<AppState>, args: ThreadUpdateArgs) -> Result<Thread, String> {
    let conn = lock(&state.conn);
    let cur = thread_by_id(&conn, &args.id)?;
    let title = args.title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).unwrap_or(cur.title);
    let provider_id = args.provider_id.or(cur.provider_id);
    let model = args.model.or(cur.model);
    let status = args
        .status
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(cur.status);
    conn.execute(
        "UPDATE threads SET title = ?1, provider_id = ?2, model = ?3, status = ?4, updated_at = ?5 WHERE id = ?6",
        params![title, provider_id, model, status, db::now_iso(), args.id],
    )
    .map_err(|e| format!("更新线程失败：{}", e))?;
    thread_by_id(&conn, &args.id)
}

#[tauri::command]
pub fn thread_delete(state: State<AppState>, args: IdArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    conn.execute("DELETE FROM messages WHERE thread_id = ?1", params![args.id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM threads WHERE id = ?1", params![args.id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM approvals WHERE thread_id = ?1", params![args.id])
        .map_err(|e| e.to_string())?;
    audit::audit(&conn, &state.paths, "user", "thread.delete", Some(&args.id), None, "ok");
    Ok(())
}

#[tauri::command]
pub fn message_list(state: State<AppState>, args: ThreadIdArgs) -> Result<Vec<Message>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at, reasoning_ms FROM messages WHERE thread_id = ?1 ORDER BY rowid ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![args.thread_id], message_from_row)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn message_append(state: State<AppState>, args: MessageAppendArgs) -> Result<Message, String> {
    let conn = lock(&state.conn);
    let m = args.message;
    let id = m
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let created_at = m
        .created_at
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(db::now_iso);
    let reasoning = m.reasoning.filter(|r| !r.is_empty());
    let tool_calls = match &m.tool_calls {
        Some(tc) if !tc.is_empty() => Some(serde_json::to_string(tc).map_err(|e| e.to_string())?),
        _ => None,
    };
    // Guard against runaway tool output bloating the database.
    let content = audit::truncate_chars(&m.content, 200_000);
    conn.execute(
        "INSERT INTO messages (id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at, reasoning_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
         ON CONFLICT(id) DO UPDATE SET content = excluded.content, reasoning = excluded.reasoning, tool_calls = excluded.tool_calls, tool_call_id = excluded.tool_call_id, reasoning_ms = COALESCE(excluded.reasoning_ms, messages.reasoning_ms)",
        params![id, m.thread_id, m.role, content, reasoning, tool_calls, m.tool_call_id, created_at, m.reasoning_ms],
    )
    .map_err(|e| format!("保存消息失败：{}", e))?;
    let _ = conn.execute(
        "UPDATE threads SET updated_at = ?1 WHERE id = ?2",
        params![db::now_iso(), m.thread_id],
    );
    conn.query_row(
        "SELECT id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at, reasoning_ms FROM messages WHERE id = ?1",
        params![id],
        message_from_row,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn message_update(state: State<AppState>, args: MessageUpdateArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    let cur: Option<(String, Option<String>, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT content, reasoning, tool_calls, reasoning_ms FROM messages WHERE id = ?1 AND thread_id = ?2",
            params![args.id, args.thread_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((cur_content, cur_reasoning, cur_tool_calls, cur_reasoning_ms)) = cur else {
        return Ok(());
    };
    let content = args
        .content
        .map(|c| audit::truncate_chars(&c, 200_000))
        .unwrap_or(cur_content);
    let reasoning = match args.reasoning {
        Some(r) => Some(r),
        None => cur_reasoning,
    };
    let tool_calls = match args.tool_calls {
        Some(tc) => {
            if tc.is_empty() {
                None
            } else {
                Some(serde_json::to_string(&tc).map_err(|e| e.to_string())?)
            }
        }
        None => cur_tool_calls,
    };
    let reasoning_ms = args.reasoning_ms.or(cur_reasoning_ms);
    conn.execute(
        "UPDATE messages SET content = ?1, reasoning = ?2, tool_calls = ?3, reasoning_ms = ?4 WHERE id = ?5",
        params![content, reasoning, tool_calls, reasoning_ms, args.id],
    )
    .map_err(|e| format!("更新消息失败：{}", e))?;
    let _ = conn.execute(
        "UPDATE threads SET updated_at = ?1 WHERE id = ?2",
        params![db::now_iso(), args.thread_id],
    );
    Ok(())
}

#[tauri::command]
pub fn message_delete_from(state: State<AppState>, args: MessageDeleteFromArgs) -> Result<(), String> {
    let conn = lock(&state.conn);
    let rowid: Option<i64> = conn
        .query_row(
            "SELECT rowid FROM messages WHERE id = ?1 AND thread_id = ?2",
            params![args.from_message_id, args.thread_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(rid) = rowid {
        conn.execute(
            "DELETE FROM messages WHERE thread_id = ?1 AND rowid >= ?2",
            params![args.thread_id, rid],
        )
        .map_err(|e| format!("删除消息失败：{}", e))?;
        let _ = conn.execute(
            "UPDATE threads SET updated_at = ?1 WHERE id = ?2",
            params![db::now_iso(), args.thread_id],
        );
    }
    Ok(())
}
