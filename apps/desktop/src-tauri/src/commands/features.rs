//! v0.1.4+ features: todos, knowledge notes and automations.
//! All data stays under `%USERPROFILE%\.chaos`; cloud sync lives in `commands::cloud`.

use rusqlite::{params, OptionalExtension};
use tauri::State;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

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
        .prepare("SELECT id, title, content, tags, created_at, updated_at FROM knowledge_notes ORDER BY updated_at DESC LIMIT 5000")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], note_from_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in tags {
        let t = raw.trim();
        if t.is_empty() {
            continue;
        }
        let t = if t.chars().count() > 32 {
            t.chars().take(32).collect::<String>()
        } else {
            t.to_string()
        };
        if !out.iter().any(|x| x == &t) {
            out.push(t);
        }
        if out.len() >= 20 {
            break;
        }
    }
    out
}

#[tauri::command]
pub fn knowledge_save(state: State<AppState>, args: KnowledgeSaveArgs) -> Result<KnowledgeNote, String> {
    let title = args.title.trim();
    if title.is_empty() {
        return Err("知识条目标题不能为空".into());
    }
    let conn = lock(&state.conn);
    let now = db::now_iso();
    let normalized_tags = args.tags.map(|t| normalize_tags(&t));
    let id = match args.id.filter(|s| !s.trim().is_empty()) {
        Some(id) => {
            let exists: Option<String> = conn
                .query_row("SELECT id FROM knowledge_notes WHERE id = ?1", params![id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            match exists {
                Some(_) => {
                    // v0.1.13：更新已有条目时一并持久化标签，保证知识库修改可随云同步上传。
                    match normalized_tags {
                        Some(tags) => {
                            let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
                            conn.execute(
                                "UPDATE knowledge_notes SET title = ?1, content = ?2, tags = ?3, updated_at = ?4 WHERE id = ?5",
                                params![audit::truncate_chars(title, 160), audit::truncate_chars(&args.content, 100_000), tags_json, now, id],
                            )
                            .map_err(|e| format!("保存知识条目失败：{}", e))?;
                        }
                        None => {
                            conn.execute(
                                "UPDATE knowledge_notes SET title = ?1, content = ?2, updated_at = ?3 WHERE id = ?4",
                                params![audit::truncate_chars(title, 160), audit::truncate_chars(&args.content, 100_000), now, id],
                            )
                            .map_err(|e| format!("保存知识条目失败：{}", e))?;
                        }
                    }
                    id
                }
                None => return Err("知识条目不存在".into()),
            }
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let tags = serde_json::to_string(&normalized_tags.unwrap_or_default()).unwrap_or_else(|_| "[]".into());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn priority_defaults_to_medium() {
        assert_eq!(normalize_priority("HIGH"), "medium");
        assert_eq!(normalize_priority(" high "), "high");
        assert_eq!(normalize_priority("low"), "low");
        assert_eq!(normalize_priority("weird"), "medium");
    }

    #[test]
    fn knowledge_tags_are_trimmed_and_deduped() {
        let got = normalize_tags(&[
            " 规范 ".into(),
            "".into(),
            "同步".into(),
            "规范".into(),
            "x".repeat(40),
        ]);
        assert_eq!(got.len(), 3);
        assert_eq!(got[0], "规范");
        assert_eq!(got[1], "同步");
        assert_eq!(got[2].chars().count(), 32);
        let many: Vec<String> = (0..25).map(|i| format!("tag-{i}")).collect();
        assert_eq!(normalize_tags(&many).len(), 20);
    }
}
