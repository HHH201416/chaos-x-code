//! Agent tool layer: previews (approval creation), gated execution, approval
//! decisions, checkpoints and rollback. Every mutating action is recorded in
//! `tool_calls`, `approvals`, `checkpoints` and `audit_logs`.

use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use tauri::State;
use walkdir::WalkDir;

use crate::db;
use crate::models::*;
use crate::security::{audit, paths};
use crate::state::{lock, AppState};
use crate::util::{diff_stats, normalize_rel, resolve_cwd, truncate};

const APPROVAL_COLS: &str = "id, thread_id, tool_call_id, kind, title, detail, path, command, diff, before_content, after_content, status, modified_args, additions, deletions, created_at, decided_at";
const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;

fn map_approval(row: &rusqlite::Row) -> rusqlite::Result<Approval> {
    let modified: Option<String> = row.get(12)?;
    Ok(Approval {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        tool_call_id: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        detail: row.get(5)?,
        path: row.get(6)?,
        command: row.get(7)?,
        diff: row.get(8)?,
        before_content: row.get(9)?,
        after_content: row.get(10)?,
        status: row.get(11)?,
        modified_args: modified.as_deref().and_then(|s| serde_json::from_str(s).ok()),
        additions: row.get(13)?,
        deletions: row.get(14)?,
        created_at: row.get(15)?,
        decided_at: row.get(16)?,
    })
}

pub fn approval_by_id(conn: &Connection, id: &str) -> Result<Approval, String> {
    let sql = format!("SELECT {APPROVAL_COLS} FROM approvals WHERE id = ?1");
    conn.query_row(&sql, params![id], map_approval)
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "审批记录不存在".to_string())
}

fn status_label(status: &str) -> &'static str {
    match status {
        "pending" => "待审批",
        "approved" => "已批准",
        "modified" => "修改后已批准",
        "rejected" => "已拒绝",
        "used" => "已执行",
        _ => "未知",
    }
}

/// A command is auto-approved by the whitelist only when it is a single simple
/// command with no shell chaining/redirection operators.
fn is_whitelisted(cmd: &str, whitelist: &[String]) -> bool {
    if whitelist.is_empty() {
        return false;
    }
    let c = cmd.trim();
    if c.is_empty() {
        return false;
    }
    const OPERATORS: [&str; 9] = ["&&", "||", ";", "|", ">", "<", "`", "$(", "\n"];
    if OPERATORS.iter().any(|op| c.contains(op)) {
        return false;
    }
    whitelist.iter().any(|w| {
        let w = w.trim();
        if w.is_empty() {
            return false;
        }
        c == w
            || (c.starts_with(w) && c[w.len()..].starts_with(|ch: char| ch.is_whitespace()))
    })
}

/// Reads a workspace text file for editing; rejects binary and oversized files.
fn read_text_file(target: &Path) -> Result<String, String> {
    let meta = fs::metadata(target).map_err(|e| format!("读取文件失败：{}", e))?;
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err(format!(
            "文件过大（{} 字节，上限 {} 字节），请改用 run_command 处理",
            meta.len(),
            MAX_TEXT_FILE_BYTES
        ));
    }
    let bytes = fs::read(target).map_err(|e| format!("读取文件失败：{}", e))?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Err("目标文件是二进制文件，无法作为文本修改".into());
    }
    String::from_utf8(bytes).map_err(|_| "目标文件不是有效的 UTF-8 文本，无法安全修改".into())
}

/// Validates and applies an exact-snippet replacement on the given content.
pub fn apply_patch_text(before: &str, args: &Value) -> Result<String, String> {
    let old = args
        .get("old_string")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少参数 old_string".to_string())?;
    let new = args
        .get("new_string")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少参数 new_string".to_string())?;
    if old.is_empty() {
        return Err("old_string 不能为空；如需覆盖整个文件请使用 write_file".into());
    }
    let replace_all = args
        .get("replace_all")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let count = before.matches(old).count();
    if count == 0 {
        return Err("old_string 未在文件内容中找到，请先 read_file 确认最新内容后重试".into());
    }
    if count > 1 && !replace_all {
        return Err(format!(
            "old_string 在文件中出现 {} 次，请提供更多上下文使其唯一，或设置 replace_all=true",
            count
        ));
    }
    Ok(if replace_all {
        before.replace(old, new)
    } else {
        before.replacen(old, new, 1)
    })
}

#[tauri::command]
pub fn tool_preview(state: State<AppState>, args: ToolPreviewArgs) -> Result<ToolPreview, String> {
    let root = state.workspace_root()?;
    let conn = lock(&state.conn);
    let settings = db::get_settings(&conn);
    let mode = settings.approval_mode.as_str();
    let now = db::now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let name = args.name.as_str();
    let thread_id = if args.thread_id.trim().is_empty() {
        None
    } else {
        Some(args.thread_id.clone())
    };

    let (title, detail, path_opt, cmd_opt, before_opt, after_opt, additions, deletions, status): (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
        i64,
        &str,
    ) = match name {
        "run_command" => {
            if mode == "read-only" {
                return Err("当前处于只读模式，禁止执行命令。请切换到 Agent 模式。".into());
            }
            let command = args
                .args
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if command.is_empty() {
                return Err("缺少命令参数 command".into());
            }
            if command.len() > 4000 {
                return Err("命令过长（最多 4000 字符）".into());
            }
            let whitelisted = is_whitelisted(&command, &settings.command_whitelist);
            let auto = mode == "auto" || (mode == "approval" && whitelisted);
            let title = if mode == "auto" {
                "运行命令（自动模式已批准）"
            } else if mode == "approval" && whitelisted {
                "运行命令（白名单自动批准）"
            } else {
                "运行命令"
            };
            (
                title.to_string(),
                command.clone(),
                None,
                Some(command),
                None,
                None,
                0,
                0,
                if auto { "approved" } else { "pending" },
            )
        }
        "write_file" | "apply_patch" => {
            if mode == "read-only" {
                return Err("当前处于只读模式，禁止写入或修改文件。请切换到 Agent 模式。".into());
            }
            let rel_raw = args
                .args
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if rel_raw.is_empty() {
                return Err("缺少文件路径参数 path".into());
            }
            let rel = normalize_rel(rel_raw);
            let target = paths::resolve_in_workspace(&root, &rel)?;
            if target.is_dir() {
                return Err(format!("目标是目录，无法写入：{}", rel));
            }
            let before = if target.exists() {
                read_text_file(&target)?
            } else {
                String::new()
            };
            let after = if name == "write_file" {
                args.args
                    .get("content")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "缺少文件内容参数 content".to_string())?
                    .to_string()
            } else {
                apply_patch_text(&before, &args.args)?
            };
            let (add, del) = diff_stats(&before, &after);
            let summary = args
                .args
                .get("summary")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let detail = summary.unwrap_or_else(|| rel.clone());
            let title = if name == "write_file" { "写入文件" } else { "修改文件" };
            let status = if mode == "auto" { "approved" } else { "pending" };
            (
                title.to_string(),
                detail,
                Some(rel),
                None,
                Some(before),
                Some(after),
                add,
                del,
                status,
            )
        }
        other => return Err(format!("未知工具：{}", other)),
    };

    let args_json = serde_json::to_string(&args.args).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO approvals (id, thread_id, tool_call_id, kind, title, detail, path, command, diff, before_content, after_content, args_json, status, modified_args, additions, deletions, created_at, decided_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, NULL, ?13, ?14, ?15, ?16)",
        params![
            id,
            thread_id,
            args.tool_call_id,
            name,
            title,
            detail,
            path_opt,
            cmd_opt,
            before_opt,
            after_opt,
            args_json,
            status,
            additions,
            deletions,
            now,
            if status == "approved" { Some(now.clone()) } else { None }
        ],
    )
    .map_err(|e| format!("保存审批记录失败：{}", e))?;

    let tool_status = if status == "approved" { "approved" } else { "awaiting_approval" };
    conn.execute(
        "INSERT INTO tool_calls (id, thread_id, name, arguments, status, approval_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, arguments = excluded.arguments, status = excluded.status, approval_id = excluded.approval_id",
        params![args.tool_call_id, thread_id, name, args_json, tool_status, id, now],
    )
    .map_err(|e| format!("保存工具调用记录失败：{}", e))?;

    audit::audit(
        &conn,
        &state.paths,
        "agent",
        "approval.create",
        path_opt.as_deref().or(cmd_opt.as_deref()),
        Some(&format!("{}：{}", title, truncate(&detail, 200))),
        status,
    );

    let approval = approval_by_id(&conn, &id)?;
    Ok(ToolPreview {
        approval,
        effective_args: args.args,
    })
}

#[tauri::command]
/// Lists persisted tool call records so historical tool cards keep their real
/// status, arguments and results after an app restart or thread switch.
pub fn tool_call_list(state: State<AppState>, args: ToolCallListArgs) -> Result<Vec<ToolCallRecord>, String> {
    let conn = lock(&state.conn);
    let filter = args.thread_id.filter(|s| !s.trim().is_empty());
    let sql = "SELECT id, thread_id, name, arguments, status, result, error, approval_id, checkpoint_id, created_at, finished_at FROM tool_calls";
    let map = |row: &rusqlite::Row| -> rusqlite::Result<ToolCallRecord> {
        let raw_args: String = row.get(3)?;
        Ok(ToolCallRecord {
            id: row.get(0)?,
            thread_id: row.get(1)?,
            name: row.get(2)?,
            arguments: serde_json::from_str(&raw_args).unwrap_or_else(|_| Value::Object(Default::default())),
            status: row.get(4)?,
            result: row.get(5)?,
            error: row.get(6)?,
            approval_id: row.get(7)?,
            checkpoint_id: row.get(8)?,
            created_at: row.get(9)?,
            finished_at: row.get(10)?,
        })
    };
    let mut out: Vec<ToolCallRecord> = Vec::new();
    if let Some(tid) = filter {
        let q = format!("{sql} WHERE thread_id = ?1 ORDER BY rowid ASC LIMIT 1000");
        let mut stmt = conn.prepare(&q).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![tid], map).map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    } else {
        let q = format!("{sql} ORDER BY rowid ASC LIMIT 1000");
        let mut stmt = conn.prepare(&q).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], map).map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn approval_list(state: State<AppState>, args: ApprovalListArgs) -> Result<Vec<Approval>, String> {
    let conn = lock(&state.conn);
    let filter = args.thread_id.filter(|s| !s.trim().is_empty());
    let mut out: Vec<Approval> = Vec::new();
    if let Some(tid) = filter {
        let sql = format!(
            "SELECT {APPROVAL_COLS} FROM approvals WHERE thread_id = ?1 ORDER BY rowid DESC LIMIT 300"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![tid], map_approval).map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    } else {
        let sql = format!("SELECT {APPROVAL_COLS} FROM approvals ORDER BY rowid DESC LIMIT 300");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], map_approval).map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn approval_decide(state: State<AppState>, args: ApprovalDecideArgs) -> Result<Approval, String> {
    let decision = args.decision.as_str();
    if !matches!(decision, "approved" | "rejected" | "modified") {
        return Err(format!("无效的审批决定：{}", decision));
    }
    let conn = lock(&state.conn);
    let cur = approval_by_id(&conn, &args.approval_id)?;
    if cur.status != "pending" {
        return Err(format!(
            "该审批已处理（当前状态：{}），不能重复决策",
            status_label(&cur.status)
        ));
    }

    let modified_json: Option<String> = if decision == "modified" {
        match &args.modified_args {
            Some(v) => Some(serde_json::to_string(v).map_err(|e| e.to_string())?),
            None => return Err("修改后批准需要提供 modifiedArgs".into()),
        }
    } else {
        None
    };

    let mut command = cur.command.clone();
    let mut detail = cur.detail.clone();
    let mut after = cur.after_content.clone();
    let mut additions = cur.additions;
    let mut deletions = cur.deletions;

    if decision == "modified" {
        let m = args
            .modified_args
            .as_ref()
            .ok_or_else(|| "修改后批准需要提供 modifiedArgs".to_string())?;
        if cur.kind == "run_command" {
            let c = m
                .get("command")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "修改后的命令不能为空".to_string())?;
            if c.len() > 4000 {
                return Err("修改后的命令过长".into());
            }
            command = Some(c.clone());
            detail = c;
        } else if matches!(cur.kind.as_str(), "write_file" | "apply_patch") {
            let c = m
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "修改后批准需要提供修改后的 content".to_string())?;
            let before = cur.before_content.clone().unwrap_or_default();
            if c == before {
                return Err("修改后的内容与原始内容相同，无需修改后批准".into());
            }
            let (a, d) = diff_stats(&before, c);
            after = Some(c.to_string());
            additions = a;
            deletions = d;
        } else {
            return Err("该审批类型不支持修改后批准".into());
        }
    }

    conn.execute(
        "UPDATE approvals SET status = ?1, modified_args = ?2, command = ?3, detail = ?4, after_content = ?5, additions = ?6, deletions = ?7, decided_at = ?8 WHERE id = ?9",
        params![
            decision,
            modified_json,
            command,
            detail,
            after,
            additions,
            deletions,
            db::now_iso(),
            args.approval_id
        ],
    )
    .map_err(|e| format!("保存审批决定失败：{}", e))?;

    if let Some(tcid) = &cur.tool_call_id {
        let st = match decision {
            "approved" => "approved",
            "modified" => "modified",
            _ => "rejected",
        };
        let _ = conn.execute(
            "UPDATE tool_calls SET status = ?1 WHERE id = ?2 AND thread_id IS ?3",
            params![st, tcid, cur.thread_id],
        );
    }

    audit::audit(
        &conn,
        &state.paths,
        "user",
        "approval.decide",
        cur.path.as_deref().or(cur.command.as_deref()),
        Some(&format!(
            "{} -> {}{}",
            cur.title,
            decision,
            if decision == "modified" {
                format!("（+{} -{}）", additions, deletions)
            } else {
                String::new()
            }
        )),
        decision,
    );

    approval_by_id(&conn, &args.approval_id)
}

// ---------------------------------------------------------------------------
// tool_execute
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn tool_execute(state: State<AppState>, args: ToolExecuteArgs) -> Result<ToolResult, String> {
    let root = state.workspace_root()?;
    let conn = lock(&state.conn);
    let name = args.name.as_str();
    let args_str = serde_json::to_string(&args.args).unwrap_or_else(|_| "{}".into());
    let _ = conn.execute(
        "INSERT INTO tool_calls (id, thread_id, name, arguments, status, approval_id, created_at) VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6) \
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, arguments = excluded.arguments, status = 'running', approval_id = COALESCE(excluded.approval_id, tool_calls.approval_id)",
        params![args.tool_call_id, args.thread_id, name, args_str, args.approval_id, db::now_iso()],
    );

    let res: Result<ToolResult, String> = match name {
        "read_file" => tool_read_file(&args.args, &root),
        "list_files" => tool_list_files(&args.args, &root),
        "search_code" => tool_search_code(&args.args, &root),
        "git_status" => tool_git_status(&root),
        "git_diff" => tool_git_diff(&args.args, &root),
        "rollback" => {
            let cid = args
                .args
                .get("checkpoint_id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少 checkpoint_id".to_string())?;
            rollback_checkpoint(&conn, &state, &root, &cid)
        }
        "write_file" | "apply_patch" => tool_write(&conn, &state, &root, &args),
        "run_command" => tool_run_command(&conn, &state, &root, &args),
        other => Err(format!("未知工具：{}", other)),
    };

    let finished = db::now_iso();
    match &res {
        Ok(r) if r.ok => {
            let _ = conn.execute(
                "UPDATE tool_calls SET status = 'ok', result = ?1, error = NULL, checkpoint_id = ?2, finished_at = ?3 WHERE id = ?4",
                params![truncate(&r.output, 4000), r.checkpoint_id, finished, args.tool_call_id],
            );
        }
        Ok(r) => {
            let msg = r.error.clone().unwrap_or_else(|| "执行失败".to_string());
            let _ = conn.execute(
                "UPDATE tool_calls SET status = 'error', error = ?1, finished_at = ?2 WHERE id = ?3",
                params![truncate(&msg, 500), finished, args.tool_call_id],
            );
        }
        Err(e) => {
            let _ = conn.execute(
                "UPDATE tool_calls SET status = 'error', error = ?1, finished_at = ?2 WHERE id = ?3",
                params![truncate(e, 500), finished, args.tool_call_id],
            );
        }
    }
    res
}

fn tool_read_file(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let rel = normalize_rel(args.get("path").and_then(|v| v.as_str()).unwrap_or(""));
    if rel.is_empty() {
        return Err("缺少参数 path".into());
    }
    let target = paths::resolve_in_workspace(root, &rel)?;
    if !target.exists() {
        return Err(format!("文件不存在：{}", rel));
    }
    if !target.is_file() {
        return Err(format!("不是文件：{}", rel));
    }
    let meta = fs::metadata(&target).map_err(|e| e.to_string())?;
    let bytes = fs::read(&target).map_err(|e| format!("读取文件失败：{}", e))?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Err(format!("{} 是二进制文件，无法读取为文本", rel));
    }
    let total = bytes.len();
    let text = String::from_utf8_lossy(&bytes).to_string();
    let limit = 120_000usize;
    let body = if text.len() > limit {
        format!(
            "{}\n…（已截断，仅返回前 {limit} 字节，文件共 {total} 字节）",
            truncate(&text, limit)
        )
    } else {
        text
    };
    let _ = meta;
    Ok(ToolResult::ok(body))
}

fn walk_filtered(base: &Path) -> impl Iterator<Item = walkdir::DirEntry> {
    WalkDir::new(base)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            if e.file_type().is_symlink() {
                return false;
            }
            if e.file_type().is_dir() {
                !paths::is_ignored_dir(&name)
            } else {
                !paths::is_ignored_file(&name)
            }
        })
        .flatten()
}

fn tool_list_files(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let rel = normalize_rel(args.get("path").and_then(|v| v.as_str()).unwrap_or(""));
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        paths::resolve_in_workspace(root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("目录不存在：{}", rel));
    }
    let depth = args
        .get("depth")
        .and_then(|v| v.as_u64())
        .unwrap_or(2)
        .clamp(1, 4) as usize;
    let mut lines: Vec<String> = Vec::new();
    let mut truncated = false;
    for entry in WalkDir::new(&base)
        .min_depth(1)
        .max_depth(depth)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            if e.file_type().is_symlink() {
                return false;
            }
            if e.file_type().is_dir() {
                !paths::is_ignored_dir(&name)
            } else {
                !paths::is_ignored_file(&name)
            }
        })
        .flatten()
    {
        if entry.depth() == 0 || entry.file_type().is_symlink() {
            continue;
        }
        let relp = paths::relative_posix(root, entry.path());
        if relp.is_empty() {
            continue;
        }
        if entry.file_type().is_dir() {
            lines.push(format!("{}/", relp));
        } else if entry.file_type().is_file() {
            lines.push(relp);
        }
        if lines.len() >= 250 {
            truncated = true;
            break;
        }
    }
    let mut out = if lines.is_empty() {
        "（空目录）".to_string()
    } else {
        lines.join("\n")
    };
    if truncated {
        out.push_str("\n…（条目过多，已截断）");
    }
    Ok(ToolResult::ok(out))
}

fn tool_search_code(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim();
    if query.is_empty() {
        return Err("缺少参数 query".into());
    }
    if query.chars().count() > 200 {
        return Err("搜索关键词过长".into());
    }
    let rel = normalize_rel(args.get("path").and_then(|v| v.as_str()).unwrap_or(""));
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        paths::resolve_in_workspace(root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("搜索目录不存在：{}", rel));
    }
    let re = regex::RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;
    let mut out: Vec<String> = Vec::new();
    'outer: for entry in walk_filtered(&base) {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > 512 * 1024 {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else { continue };
        if bytes.iter().take(4096).any(|b| *b == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let relp = paths::relative_posix(root, entry.path());
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                out.push(format!("{}:{}: {}", relp, i + 1, truncate(line.trim(), 240)));
                if out.len() >= 60 {
                    break 'outer;
                }
            }
        }
    }
    if out.is_empty() {
        return Ok(ToolResult::ok("未找到匹配项"));
    }
    Ok(ToolResult::ok(out.join("\n")))
}

fn tool_git_status(root: &Path) -> Result<ToolResult, String> {
    let st = crate::commands::vcs::git_status_collect(root);
    if !st.is_repo {
        return Ok(ToolResult::err(
            st.error.unwrap_or_else(|| "当前工作区不是 Git 仓库".into()),
        ));
    }
    let mut lines = vec![format!("On branch {}", st.branch)];
    if st.ahead > 0 || st.behind > 0 {
        lines.push(format!("ahead {}, behind {}", st.ahead, st.behind));
    }
    if st.files.is_empty() {
        lines.push("工作区干净，没有未提交改动".into());
    } else {
        for f in &st.files {
            lines.push(format!("{:<3} {}{}", f.status, f.path, if f.staged { "  (staged)" } else { "" }));
        }
    }
    Ok(ToolResult::ok(lines.join("\n")))
}

fn tool_git_diff(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let rel = args
        .get("path")
        .and_then(|v| v.as_str())
        .map(normalize_rel)
        .filter(|s| !s.is_empty());
    let diff = crate::commands::vcs::git_diff_collect(root, rel.as_deref())?;
    if diff.trim().is_empty() {
        return Ok(ToolResult::ok("未检测到相对 HEAD 的差异（未跟踪的新文件不会出现在 git diff 中）"));
    }
    Ok(ToolResult::ok(truncate(&diff, 30_000)))
}

fn tool_write(
    conn: &Connection,
    state: &AppState,
    root: &Path,
    args: &ToolExecuteArgs,
) -> Result<ToolResult, String> {
    let aid = args
        .approval_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "该操作需要人工审批，缺少 approvalId".to_string())?;
    let ap = approval_by_id(conn, &aid)?;
    if ap.kind != args.name {
        return Err("审批类型与工具不匹配".into());
    }
    match ap.status.as_str() {
        "approved" | "modified" => {}
        "used" => return Err("该审批已被使用，不能重复执行".into()),
        "pending" => return Err("操作尚未获得批准，不能执行".into()),
        _ => return Err("操作已被拒绝，不能执行".into()),
    }

    let rel_from_args = args
        .args
        .get("path")
        .and_then(|v| v.as_str())
        .map(normalize_rel)
        .filter(|s| !s.is_empty());
    let rel = rel_from_args
        .or_else(|| ap.path.clone().map(|s| normalize_rel(&s)))
        .ok_or_else(|| "缺少文件路径".to_string())?;
    let target = paths::resolve_in_workspace(root, &rel)?;
    if target.is_dir() {
        return Err(format!("目标是目录，无法写入：{}", rel));
    }
    let before = if target.exists() {
        read_text_file(&target)?
    } else {
        String::new()
    };
    let after: String = if args.name == "write_file" {
        match args.args.get("content").and_then(|v| v.as_str()) {
            Some(c) => c.to_string(),
            None => ap
                .after_content
                .clone()
                .ok_or_else(|| "缺少文件内容参数 content".to_string())?,
        }
    } else if let Some(c) = args.args.get("content").and_then(|v| v.as_str()) {
        // Modified-approval path: the user edited the resulting content directly.
        c.to_string()
    } else {
        apply_patch_text(&before, &args.args)?
    };
    let (additions, deletions) = diff_stats(&before, &after);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
    }
    fs::write(&target, after.as_bytes()).map_err(|e| format!("写入文件失败：{}", e))?;
    let file_path = paths::relative_posix(root, &target);
    let cp_id = uuid::Uuid::new_v4().to_string();
    let now = db::now_iso();
    let thread_id = if args.thread_id == "terminal" || args.thread_id.trim().is_empty() {
        None
    } else {
        Some(args.thread_id.clone())
    };
    conn.execute(
        "INSERT INTO checkpoints (id, thread_id, file_path, tool, additions, deletions, before_content, after_content, created_at, restored) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)",
        params![cp_id, thread_id, file_path, args.name, additions, deletions, before, after, now],
    )
    .map_err(|e| format!("保存检查点失败：{}", e))?;
    let _ = conn.execute("UPDATE approvals SET status = 'used' WHERE id = ?1", params![aid]);
    audit::audit(
        conn,
        &state.paths,
        "tool",
        if args.name == "write_file" { "file.write" } else { "file.apply_patch" },
        Some(&file_path),
        Some(&format!(
            "+{} -{} approval={} checkpoint={}",
            additions, deletions, aid, cp_id
        )),
        "ok",
    );
    Ok(ToolResult {
        ok: true,
        output: format!(
            "已{} {}（+{} -{} 行），修改已写入工作区。检查点 ID：{}，可用 rollback 工具回滚。",
            if args.name == "write_file" { "写入" } else { "修改" },
            file_path,
            additions,
            deletions,
            cp_id
        ),
        error: None,
        checkpoint_id: Some(cp_id),
        approval_id: Some(aid),
    })
}

fn tool_run_command(
    conn: &Connection,
    state: &AppState,
    root: &Path,
    args: &ToolExecuteArgs,
) -> Result<ToolResult, String> {
    let aid = args
        .approval_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "运行命令需要人工审批，缺少 approvalId".to_string())?;
    let ap = approval_by_id(conn, &aid)?;
    if ap.kind != "run_command" {
        return Err("审批类型不是命令执行".into());
    }
    match ap.status.as_str() {
        "approved" | "modified" => {}
        "used" => return Err("该命令审批已被使用，不能重复执行".into()),
        "pending" => return Err("命令尚未获得批准，不能执行".into()),
        _ => return Err("命令已被拒绝，未执行".into()),
    }
    let cmd = ap
        .command
        .clone()
        .filter(|c| !c.trim().is_empty())
        .or_else(|| {
            args.args
                .get("command")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .ok_or_else(|| "缺少命令内容".to_string())?;
    let cwd = resolve_cwd(root, args.args.get("cwd").and_then(|v| v.as_str()));
    let outcome = crate::commands::terminal::exec_shell_sync(&cmd, &cwd);
    let _ = conn.execute("UPDATE approvals SET status = 'used' WHERE id = ?1", params![aid]);
    let result_label = if outcome.error.is_some() {
        "error"
    } else if outcome.exit_code == Some(0) {
        "ok"
    } else {
        "failed"
    };
    audit::audit(
        conn,
        &state.paths,
        "tool",
        "command.run",
        Some(&truncate(&cmd, 200)),
        Some(&format!(
            "exit={:?} duration={}ms approval={}",
            outcome.exit_code, outcome.duration_ms, aid
        )),
        result_label,
    );
    if let Some(err) = outcome.error {
        return Ok(ToolResult::err(format!("命令启动失败：{}", err)));
    }
    let body = truncate(&outcome.output, 30_000);
    let code_txt = outcome
        .exit_code
        .map(|c| c.to_string())
        .unwrap_or_else(|| "null".into());
    let text = format!(
        "$ {}\n{}\n[exit code: {}]",
        cmd,
        if body.trim().is_empty() { "(无输出)" } else { body.trim_end() },
        code_txt
    );
    Ok(ToolResult {
        ok: true,
        output: text,
        error: None,
        checkpoint_id: None,
        approval_id: Some(aid),
    })
}

// ---------------------------------------------------------------------------
// checkpoints & rollback
// ---------------------------------------------------------------------------

fn map_checkpoint(row: &rusqlite::Row) -> rusqlite::Result<Checkpoint> {
    Ok(Checkpoint {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        file_path: row.get(2)?,
        tool: row.get(3)?,
        additions: row.get(4)?,
        deletions: row.get(5)?,
        before_content: row.get(6)?,
        after_content: row.get(7)?,
        created_at: row.get(8)?,
        restored: row.get::<_, i64>(9)? != 0,
    })
}

fn checkpoint_by_id(conn: &Connection, id: &str) -> Result<Checkpoint, String> {
    conn.query_row(
        "SELECT id, thread_id, file_path, tool, additions, deletions, before_content, after_content, created_at, restored FROM checkpoints WHERE id = ?1",
        params![id],
        map_checkpoint,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "检查点不存在".to_string())
}

#[tauri::command]
pub fn checkpoint_list(state: State<AppState>) -> Result<Vec<Checkpoint>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, thread_id, file_path, tool, additions, deletions, before_content, after_content, created_at, restored FROM checkpoints ORDER BY rowid DESC LIMIT 200")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], map_checkpoint).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn rollback_checkpoint(
    conn: &Connection,
    state: &AppState,
    root: &Path,
    checkpoint_id: &str,
) -> Result<ToolResult, String> {
    let cp = checkpoint_by_id(conn, checkpoint_id)?;
    let target = paths::safe_join(root, &cp.file_path)?;
    if target.exists() {
        let canon = fs::canonicalize(&target).map_err(|e| format!("无法解析目标路径：{}", e))?;
        if !canon.starts_with(root) {
            return Err("路径越界：检查点目标位于工作区之外".into());
        }
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
    }
    fs::write(&target, cp.before_content.as_bytes()).map_err(|e| format!("回滚写入失败：{}", e))?;
    conn.execute("UPDATE checkpoints SET restored = 1 WHERE id = ?1", params![checkpoint_id])
        .map_err(|e| e.to_string())?;
    audit::audit(
        conn,
        &state.paths,
        "user",
        "rollback.checkpoint",
        Some(&cp.file_path),
        Some(&format!(
            "tool={} undo +{} -{} checkpoint={}",
            cp.tool, cp.additions, cp.deletions, checkpoint_id
        )),
        "ok",
    );
    Ok(ToolResult {
        ok: true,
        output: format!(
            "已回滚 {} 到修改前内容（撤销 +{} -{}）。",
            cp.file_path, cp.additions, cp.deletions
        ),
        error: None,
        checkpoint_id: Some(checkpoint_id.to_string()),
        approval_id: None,
    })
}

#[tauri::command]
pub fn rollback(state: State<AppState>, args: RollbackArgs) -> Result<ToolResult, String> {
    let root = state.workspace_root()?;
    let conn = lock(&state.conn);
    match args.mode.as_str() {
        "checkpoint" => {
            let cid = args
                .checkpoint_id
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "缺少 checkpointId".to_string())?;
            rollback_checkpoint(&conn, &state, &root, &cid)
        }
        "git" => {
            let rel = args
                .path
                .map(|p| normalize_rel(&p))
                .filter(|s| !s.is_empty());
            let spec = rel.clone().unwrap_or_else(|| ".".to_string());
            if spec.contains("..") {
                return Err("路径越界".into());
            }
            // Make sure the target stays inside the workspace before asking git to restore it.
            if rel.is_some() {
                paths::safe_join(&root, &spec)?;
            }
            let (ok, out, err) = crate::commands::vcs::run_git(
                &root,
                &["restore", "--source=HEAD", "--", &spec],
            )?;
            let (ok, out, err) = if ok {
                (ok, out, err)
            } else {
                crate::commands::vcs::run_git(&root, &["checkout", "--", &spec])?
            };
            if !ok {
                let msg = if err.trim().is_empty() {
                    "回滚失败（目标可能未被 Git 跟踪）".to_string()
                } else {
                    err.trim().to_string()
                };
                audit::audit(
                    &conn,
                    &state.paths,
                    "user",
                    "rollback.git",
                    Some(&spec),
                    Some(&truncate(&msg, 200)),
                    "error",
                );
                return Ok(ToolResult::err(msg));
            }
            let _ = out;
            audit::audit(
                &conn,
                &state.paths,
                "user",
                "rollback.git",
                Some(&spec),
                Some("git restore --source=HEAD"),
                "ok",
            );
            Ok(ToolResult::ok(format!(
                "已将 {} 回滚到 HEAD 版本（未跟踪的新文件不受影响）。",
                if spec == "." { "工作区已跟踪文件" } else { &spec }
            )))
        }
        other => Err(format!("不支持的回滚模式：{}", other)),
    }
}
