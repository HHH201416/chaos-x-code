//! Agent tool layer: previews (approval creation), gated execution, approval
//! decisions, checkpoints, rollback and the expanded Codex-style toolset.
//! Every mutating action is recorded in `tool_calls`, `approvals`,
//! `checkpoints` and `audit_logs`.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::State;
use walkdir::WalkDir;

use crate::db;
use crate::models::*;
use crate::security::{audit, paths};
use crate::state::{lock, AppState};
use crate::util::{diff_stats, resolve_cwd, truncate};

const APPROVAL_COLS: &str = "id, thread_id, tool_call_id, kind, title, detail, path, command, diff, before_content, after_content, status, modified_args, additions, deletions, created_at, decided_at";
const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES: u64 = 512 * 1024;

/// Maps tool aliases to the canonical approval kind stored in `approvals`.
fn canonical_kind(name: &str) -> &str {
    match name {
        "shell" => "run_command",
        "edit_file" => "apply_patch",
        other => other,
    }
}

fn arg_str<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = args.get(*k).and_then(|v| v.as_str()) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    None
}

fn arg_usize(args: &Value, keys: &[&str]) -> Option<usize> {
    for k in keys {
        if let Some(n) = args.get(*k).and_then(|v| v.as_u64()) {
            return Some(n as usize);
        }
        if let Some(n) = args.get(*k).and_then(|v| v.as_i64()) {
            if n >= 0 {
                return Some(n as usize);
            }
        }
    }
    None
}

fn arg_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(|v| v.as_bool())
}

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
        c == w || (c.starts_with(w) && c[w.len()..].starts_with(|ch: char| ch.is_whitespace()))
    })
}

/// Reads a workspace text file for editing; rejects binary and oversized files.
fn read_text_file(target: &Path) -> Result<String, String> {
    let meta = fs::metadata(target).map_err(|e| format!("读取文件失败：{}", e))?;
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err(format!(
            "文件过大（{} 字节，上限 {} 字节），请改用 run_command / read_file 分段处理",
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

fn exact_replace(before: &str, old: &str, new: &str, replace_all: bool) -> Result<String, String> {
    if old.is_empty() {
        return Err("old_string 不能为空；如需覆盖整个文件请使用 write_file".into());
    }
    let count = before.matches(old).count();
    if count == 0 {
        return Err("未找到要替换的 old_string：请先用 read_file 核对当前文件内容".into());
    }
    if count > 1 && !replace_all {
        return Err(format!(
            "old_string 在文件中出现 {} 次，请提供更长的唯一上下文，或设置 replace_all=true",
            count
        ));
    }
    Ok(if replace_all {
        before.replace(old, new)
    } else {
        before.replacen(old, new, 1)
    })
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
    let replace_all = args.get("replace_all").and_then(|v| v.as_bool()).unwrap_or(false);
    exact_replace(before, old, new, replace_all)
}

// ---------------------------------------------------------------------------
// Codex-style freeform patch (`*** Begin Patch` … `*** End Patch`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct RawPatchOp {
    action: String, // add | update | delete
    path: String,
    lines: Vec<String>,
}

fn parse_codex_patch(patch: &str) -> Result<Vec<RawPatchOp>, String> {
    let mut ops: Vec<RawPatchOp> = Vec::new();
    let mut cur: Option<RawPatchOp> = None;
    let mut started = false;
    for raw_line in patch.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed == "*** Begin Patch" {
            started = true;
            continue;
        }
        if trimmed == "*** End Patch" {
            break;
        }
        if !started {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("*** Add File:") {
            if let Some(c) = cur.take() {
                ops.push(c);
            }
            cur = Some(RawPatchOp { action: "add".into(), path: rest.trim().to_string(), lines: Vec::new() });
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("*** Update File:") {
            if let Some(c) = cur.take() {
                ops.push(c);
            }
            cur = Some(RawPatchOp { action: "update".into(), path: rest.trim().to_string(), lines: Vec::new() });
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("*** Delete File:") {
            if let Some(c) = cur.take() {
                ops.push(c);
            }
            cur = Some(RawPatchOp { action: "delete".into(), path: rest.trim().to_string(), lines: Vec::new() });
            continue;
        }
        if trimmed.starts_with("*** Move to:") {
            return Err("apply_patch 暂不支持 Move to；请使用 Delete File + Add File".into());
        }
        if trimmed.starts_with("*** End of File") {
            continue;
        }
        if let Some(c) = cur.as_mut() {
            c.lines.push(line.to_string());
        }
    }
    if let Some(c) = cur.take() {
        ops.push(c);
    }
    if !started {
        return Err("补丁格式无效：需要以 `*** Begin Patch` 开头、`*** End Patch` 结尾".into());
    }
    if ops.is_empty() {
        return Err("补丁中没有文件操作（Add File / Update File / Delete File）".into());
    }
    Ok(ops)
}

fn apply_update_hunks(before: &str, body: &[String]) -> Result<String, String> {
    let mut cur = before.replace("\r\n", "\n");
    let mut old_block: Vec<String> = Vec::new();
    let mut new_block: Vec<String> = Vec::new();

    fn flush(cur: &mut String, old: &mut Vec<String>, new: &mut Vec<String>) -> Result<(), String> {
        if old.is_empty() && new.is_empty() {
            return Ok(());
        }
        let old_s = old.join("\n");
        let new_s = new.join("\n");
        if old_s.is_empty() {
            return Err("补丁 hunk 缺少上下文（- / 空格 行），无法定位插入位置".into());
        }
        let Some(pos) = cur.find(&old_s) else {
            return Err(format!(
                "补丁上下文未匹配：{}",
                old.first().cloned().unwrap_or_default()
            ));
        };
        cur.replace_range(pos..pos + old_s.len(), &new_s);
        old.clear();
        new.clear();
        Ok(())
    }

    for line in body {
        if line.starts_with("@@") {
            flush(&mut cur, &mut old_block, &mut new_block)?;
            continue;
        }
        if let Some(r) = line.strip_prefix('+') {
            new_block.push(r.to_string());
        } else if let Some(r) = line.strip_prefix('-') {
            old_block.push(r.to_string());
        } else if let Some(r) = line.strip_prefix(' ') {
            old_block.push(r.to_string());
            new_block.push(r.to_string());
        } else if line.is_empty() {
            old_block.push(String::new());
            new_block.push(String::new());
        } else {
            return Err(format!("无法识别的补丁行：{}", truncate(line, 80)));
        }
    }
    flush(&mut cur, &mut old_block, &mut new_block)?;
    Ok(cur)
}

#[derive(Debug, Clone)]
struct PreparedFile {
    rel: String,
    before: String,
    after: String,
    deleted: bool,
    existed: bool,
}

/// Resolves the files a file-mutating tool would change and computes the
/// before/after contents. Shared by preview and execution.
fn prepare_file_ops(root: &Path, name: &str, args: &Value) -> Result<Vec<PreparedFile>, String> {
    let patch_text = if name == "apply_patch" {
        arg_str(args, &["patch", "input", "diff"])
    } else {
        None
    };

    if let Some(patch) = patch_text {
        let ops = parse_codex_patch(patch)?;
        let mut out: Vec<PreparedFile> = Vec::new();
        for op in ops {
            let rel = paths::to_workspace_rel(root, &op.path)?;
            if rel.is_empty() {
                return Err("补丁缺少文件路径".into());
            }
            if let Some(reason) = paths::protected_write_reason(&rel) {
                return Err(format!("{}（{}）", reason, rel));
            }
            let target = paths::resolve_in_workspace(root, &rel)?;
            if target.is_dir() {
                return Err(format!("目标是目录，无法应用补丁：{}", rel));
            }
            let existed = target.exists();
            let before = if existed { read_text_file(&target)? } else { String::new() };
            let after = match op.action.as_str() {
                "add" => {
                    let mut lines: Vec<String> = Vec::new();
                    for l in &op.lines {
                        let body = l.strip_prefix('+').unwrap_or(l);
                        lines.push(body.to_string());
                    }
                    if lines.is_empty() {
                        String::new()
                    } else {
                        let mut s = lines.join("\n");
                        s.push('\n');
                        s
                    }
                }
                "update" => {
                    if !existed {
                        return Err(format!("Update File 目标不存在：{}", rel));
                    }
                    apply_update_hunks(&before, &op.lines)?
                }
                "delete" => {
                    if !existed {
                        return Err(format!("Delete File 目标不存在：{}", rel));
                    }
                    String::new()
                }
                other => return Err(format!("未知补丁操作：{}", other)),
            };
            out.push(PreparedFile {
                rel,
                before,
                after,
                deleted: op.action == "delete",
                existed,
            });
        }
        if out.is_empty() {
            return Err("补丁没有产生任何文件变更".into());
        }
        return Ok(out);
    }

    let raw_path = arg_str(args, &["path", "file", "file_path", "target"])
        .ok_or_else(|| "缺少文件路径参数 path".to_string())?;
    let rel = paths::to_workspace_rel(root, raw_path)?;
    if rel.is_empty() {
        return Err("缺少文件路径参数 path".into());
    }
    if let Some(reason) = paths::protected_write_reason(&rel) {
        return Err(format!("{}（{}）", reason, rel));
    }
    let target = paths::resolve_in_workspace(root, &rel)?;
    if target.is_dir() {
        return Err(format!("目标是目录，无法写入：{}", rel));
    }
    let existed = target.exists();
    let before = if existed { read_text_file(&target)? } else { String::new() };

    let (after, deleted) = match name {
        "write_file" => {
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少文件内容参数 content".to_string())?;
            (content.to_string(), false)
        }
        "apply_patch" | "edit_file" => (apply_patch_text(&before, args)?, false),
        "multi_edit" => {
            let edits = args
                .get("edits")
                .or_else(|| args.get("changes"))
                .and_then(|v| v.as_array())
                .ok_or_else(|| "缺少参数 edits（修改列表）".to_string())?;
            if edits.is_empty() {
                return Err("edits 不能为空".into());
            }
            let mut cur = before.clone();
            for (i, e) in edits.iter().enumerate() {
                let old = e
                    .get("old_string")
                    .or_else(|| e.get("old"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("第 {} 项缺少 old_string", i + 1))?;
                let new = e
                    .get("new_string")
                    .or_else(|| e.get("new"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("第 {} 项缺少 new_string", i + 1))?;
                let all = e.get("replace_all").and_then(|v| v.as_bool()).unwrap_or(false);
                cur = exact_replace(&cur, old, new, all)
                    .map_err(|err| format!("第 {} 项修改失败：{}", i + 1, err))?;
            }
            (cur, false)
        }
        "delete_file" => {
            if !existed {
                return Err(format!("要删除的文件不存在：{}", rel));
            }
            (String::new(), true)
        }
        other => return Err(format!("未知工具：{}", other)),
    };

    Ok(vec![PreparedFile { rel, before, after, deleted, existed }])
}

// ---------------------------------------------------------------------------
// tool_preview
// ---------------------------------------------------------------------------

struct PreviewData {
    kind: String,
    title: String,
    detail: String,
    path: Option<String>,
    command: Option<String>,
    before: Option<String>,
    after: Option<String>,
    additions: i64,
    deletions: i64,
    status: String,
    effective_args: Value,
}

#[tauri::command]
pub fn tool_preview(state: State<AppState>, args: ToolPreviewArgs) -> Result<ToolPreview, String> {
    let root = state.workspace_root()?;
    let app_root = state.app_root();
    let conn = lock(&state.conn);
    let settings = db::get_settings(&conn);
    let mode = settings.approval_mode.as_str();
    let now = db::now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let name = args.name.as_str();
    let kind = canonical_kind(name).to_string();
    let thread_id = if args.thread_id.trim().is_empty() {
        None
    } else {
        Some(args.thread_id.clone())
    };
    let auto_status = |auto: bool| -> String {
        if auto { "approved".to_string() } else { "pending".to_string() }
    };

    let data: PreviewData = match kind.as_str() {
        "run_command" => {
            if mode == "read-only" {
                return Err("当前处于只读模式，禁止执行命令。请切换到 Build / Goal 模式。".into());
            }
            let command = arg_str(&args.args, &["command", "cmd", "script"])
                .ok_or_else(|| "缺少命令参数 command".to_string())?
                .to_string();
            if command.len() > 4000 {
                return Err("命令过长（最多 4000 字符）".into());
            }
            if let Some(reason) = paths::command_touches_protected(&command) {
                return Err(reason.to_string());
            }
            let cwd = arg_str(&args.args, &["cwd", "workdir", "working_dir"]).map(str::to_string);
            let whitelisted = is_whitelisted(&command, &settings.command_whitelist);
            let auto = mode == "auto" || mode == "full" || (mode == "approval" && whitelisted);
            let title = if mode == "full" || mode == "auto" {
                "运行命令（完全权限，无需审批）"
            } else if mode == "approval" && whitelisted {
                "运行命令（白名单自动批准）"
            } else {
                "运行命令"
            };
            let mut eff = json!({ "command": command });
            if let Some(c) = &cwd {
                eff["cwd"] = json!(c);
            }
            PreviewData {
                kind,
                title: title.to_string(),
                detail: command.clone(),
                path: None,
                command: Some(command),
                before: None,
                after: None,
                additions: 0,
                deletions: 0,
                status: auto_status(auto),
                effective_args: eff,
            }
        }
        "write_file" | "apply_patch" | "multi_edit" | "delete_file" => {
            if mode == "read-only" {
                return Err("当前处于只读模式，禁止写入或修改文件。请切换到 Build / Goal 模式。".into());
            }
            let files = prepare_file_ops(&root, name, &args.args)?;
            let total_add: i64 = files.iter().map(|f| diff_stats(&f.before, &f.after).0).sum();
            let total_del: i64 = files.iter().map(|f| diff_stats(&f.before, &f.after).1).sum();
            let summary = args
                .args
                .get("summary")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let first = &files[0];
            let detail = if files.len() > 1 {
                let mut names: Vec<String> = files.iter().map(|f| f.rel.clone()).collect();
                if names.len() > 6 {
                    names.truncate(6);
                    names.push(format!("等 {} 个文件", files.len()));
                }
                summary.unwrap_or_else(|| format!("{} 个文件：{}", files.len(), names.join(", ")))
            } else {
                summary.unwrap_or_else(|| first.rel.clone())
            };
            let title = match kind.as_str() {
                "write_file" => "写入文件",
                "multi_edit" => "批量修改文件",
                "delete_file" => "删除文件",
                _ => {
                    if arg_str(&args.args, &["patch", "input", "diff"]).is_some() {
                        if files.len() > 1 { "应用补丁（多文件）" } else { "修改文件" }
                    } else {
                        "修改文件"
                    }
                }
            };
            let auto = mode == "auto" || mode == "full";
            PreviewData {
                kind,
                title: title.to_string(),
                detail,
                path: Some(first.rel.clone()),
                command: None,
                before: Some(first.before.clone()),
                after: Some(first.after.clone()),
                additions: total_add,
                deletions: total_del,
                status: auto_status(auto),
                effective_args: args.args.clone(),
            }
        }
        "create_mod_dir" => {
            if mode == "read-only" {
                return Err(
                    "当前处于只读模式，禁止创建 Mod 目录。请切换到 Build / Goal 模式。".into(),
                );
            }
            let id = arg_str(&args.args, &["id", "mod_id", "modId", "name"])
                .ok_or_else(|| "缺少参数 id（Mod 标识：2-40 位小写字母、数字、- 或 _）".to_string())?;
            let path = crate::commands::mods::mods_root(&app_root).join(id);
            PreviewData {
                kind,
                title: "创建 Mod 目录（专用工具，无需审批）".to_string(),
                detail: format!("{}（自动创建 .claude-plugin、hooks、types 子目录）", id),
                path: Some(path.to_string_lossy().to_string()),
                command: None,
                before: None,
                after: None,
                additions: 0,
                deletions: 0,
                status: auto_status(true),
                effective_args: args.args.clone(),
            }
        }
        "write_mod" => {
            if mode == "read-only" {
                return Err(
                    "当前处于只读模式，禁止自修改（写入 Mod）。请切换到 Build / Goal 模式。".into(),
                );
            }
            let id = arg_str(&args.args, &["id", "mod_id", "modId", "name"])
                .ok_or_else(|| "缺少参数 id（Mod 标识：2-40 位小写字母、数字、- 或 _）".to_string())?;
            let code = arg_str(&args.args, &["code", "source", "content"])
                .ok_or_else(|| "缺少参数 code（Mod 源码）".to_string())?;
            let description = arg_str(&args.args, &["description", "summary"]).unwrap_or("");
            let circuit = crate::commands::mods::circuit_state(&app_root);
            if circuit.frozen {
                return Err(
                    "自修改功能已熔断（连续 3 次失败），请在 设置 → Mods → 自修改 中手动重置后再试。".into(),
                );
            }
            let validation = crate::commands::mods::validate_code(code);
            if !validation.ok {
                let detail: Vec<String> = validation
                    .issues
                    .iter()
                    .filter(|i| i.severity == "error")
                    .take(4)
                    .map(|i| i.message.clone())
                    .collect();
                return Err(format!("Mod 静态校验未通过：{}", detail.join("；")));
            }
            // 自修改走专用通道（静态校验 + 沙箱试运行 + git 快照），不再混入普通文件审批。
            let existing = crate::commands::mods::read_mod_code(&app_root, id).unwrap_or_default();
            let (add, del) = diff_stats(&existing, code);
            let title = "安装 Mod（专用自修改通道，无需审批）";
            let detail = format!(
                "{}：{}（{} 字节；事件：{}）",
                id,
                if description.is_empty() { "未命名 Mod" } else { description },
                code.len(),
                if validation.events.is_empty() {
                    "无钩子".to_string()
                } else {
                    validation.events.join("、")
                }
            );
            PreviewData {
                kind,
                title: title.to_string(),
                detail,
                path: Some(
                    crate::commands::mods::mods_root(&app_root)
                        .join(id)
                        .to_string_lossy()
                        .to_string(),
                ),
                command: None,
                before: Some(existing),
                after: Some(code.to_string()),
                additions: add,
                deletions: del,
                status: auto_status(true),
                effective_args: args.args.clone(),
            }
        }
        other => return Err(format!("未知或不允许审批的工具：{}", other)),
    };

    let args_json = serde_json::to_string(&args.args).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO approvals (id, thread_id, tool_call_id, kind, title, detail, path, command, diff, before_content, after_content, args_json, status, modified_args, additions, deletions, created_at, decided_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, NULL, ?13, ?14, ?15, ?16)",
        params![
            id,
            thread_id,
            args.tool_call_id,
            data.kind,
            data.title,
            data.detail,
            data.path,
            data.command,
            data.before,
            data.after,
            args_json,
            data.status,
            data.additions,
            data.deletions,
            now,
            if data.status == "approved" { Some(now.clone()) } else { None }
        ],
    )
    .map_err(|e| format!("保存审批记录失败：{}", e))?;

    let tool_status = if data.status == "approved" { "approved" } else { "awaiting_approval" };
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
        data.path.as_deref().or(data.command.as_deref()),
        Some(&format!("{}：{}", data.title, truncate(&data.detail, 200))),
        &data.status,
    );

    let approval = approval_by_id(&conn, &id)?;
    Ok(ToolPreview {
        approval,
        effective_args: data.effective_args,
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
            if let Some(reason) = paths::command_touches_protected(&c) {
                return Err(reason.to_string());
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
            if let Some(rel) = cur.path.as_deref() {
                if let Some(reason) = paths::protected_write_reason(rel) {
                    return Err(reason.to_string());
                }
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
pub async fn tool_execute(state: State<'_, AppState>, args: ToolExecuteArgs) -> Result<ToolResult, String> {
    if crate::security::guard::active() {
        return Err("检测到内核被篡改，已进入内核强制保护模式，所有操作已被冻结。".into());
    }
    let root = state.workspace_root()?;
    let app_root = state.app_root();
    let name = args.name.clone();
    let args_str = serde_json::to_string(&args.args).unwrap_or_else(|_| "{}".into());
    {
        let conn = lock(&state.conn);
        let _ = conn.execute(
            "INSERT INTO tool_calls (id, thread_id, name, arguments, status, approval_id, created_at) VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6) \
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, arguments = excluded.arguments, status = 'running', approval_id = COALESCE(excluded.approval_id, tool_calls.approval_id)",
            params![args.tool_call_id, args.thread_id, name, args_str, args.approval_id, db::now_iso()],
        );
    }

    let res: Result<ToolResult, String> = match name.as_str() {
        "fetch_url" | "web_fetch" => tool_fetch_url(&args.args).await,
        _ => {
            let conn = lock(&state.conn);
            match name.as_str() {
                "read_file" => tool_read_file(&args.args, &root),
                "list_files" | "list_dir" => tool_list_files(&args.args, &root),
                "search_code" => tool_search_code(&args.args, &root),
                "grep" => tool_grep(&args.args, &root),
                "glob" => tool_glob(&args.args, &root),
                "view_image" => tool_view_image(&args.args, &root),
                "git_status" => tool_git_status(&root),
                "git_diff" => tool_git_diff(&args.args, &root),
                "git_log" => tool_git_log(&args.args, &root),
                "git_show" => tool_git_show(&args.args, &root),
                "update_plan" | "todo_write" => tool_update_plan(&conn, &args),
                "rollback" => {
                    let cid = args
                        .args
                        .get("checkpoint_id")
                        .or_else(|| args.args.get("checkpointId"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "缺少 checkpoint_id".to_string())?;
                    rollback_checkpoint(&conn, &state, &root, &cid)
                }
                "write_file" | "apply_patch" | "edit_file" | "multi_edit" | "delete_file" => {
                    tool_write(&conn, &state, &root, &args)
                }
                "run_command" | "shell" => tool_run_command(&conn, &state, &root, &args),
                "create_mod_dir" => {
                    let id = arg_str(&args.args, &["id", "mod_id", "modId", "name"])
                        .ok_or_else(|| "缺少参数 id（Mod 标识：2-40 位小写字母、数字、- 或 _）".to_string())?;
                    match crate::commands::mods::create_mod_dir_inner(&app_root, id) {
                        Ok(info) => Ok(ToolResult {
                            ok: true,
                            output: format!(
                                "Mod 目录已就绪：{}（{}；子目录：{}）。请继续调用 write_mod 写入 register.ts / plugin.json / hooks.json。",
                                info.path,
                                if info.created { "新建" } else { "已存在" },
                                info.dirs.join("、")
                            ),
                            error: None,
                            checkpoint_id: None,
                            approval_id: None,
                        }),
                        Err(e) => Err(e),
                    }
                }
                "write_mod" => {
                    let id = arg_str(&args.args, &["id", "mod_id", "modId", "name"])
                        .ok_or_else(|| "缺少参数 id".to_string())?;
                    let code = arg_str(&args.args, &["code", "source", "content"])
                        .ok_or_else(|| "缺少参数 code".to_string())?;
                    let description = arg_str(&args.args, &["description", "summary"]).unwrap_or("");
                    match crate::commands::mods::save_agent_mod(&app_root, id, description, code) {
                        Ok(info) => {
                            crate::commands::mods::record_agent_success(&app_root);
                            Ok(ToolResult {
                                ok: true,
                                output: format!(
                                    "已安装并启用 Mod「{}」（id={}，{} 字节，目录：{}）。已写入 register.ts / plugin.json / hooks.json 并触发热加载，可在 设置 → Mods 中查看、禁用或回滚。",
                                    info.name,
                                    info.id,
                                    info.code.len(),
                                    info.dir
                                ),
                                error: None,
                                checkpoint_id: None,
                                approval_id: None,
                            })
                        }
                        Err(e) => {
                            crate::commands::mods::record_agent_failure(&app_root, "save", &e);
                            Err(e)
                        }
                    }
                }
                other => Err(format!("未知工具：{}", other)),
            }
        }
    };

    let finished = db::now_iso();
    let conn = lock(&state.conn);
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

// ---------------------------------------------------------------------------
// Read-only inspection tools
// ---------------------------------------------------------------------------

fn tool_read_file(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let raw = arg_str(args, &["path", "file", "file_path", "target"])
        .ok_or_else(|| "缺少参数 path".to_string())?;
    let rel = paths::to_workspace_rel(root, raw)?;
    if rel.is_empty() {
        return Err("缺少参数 path".into());
    }
    let target = paths::resolve_in_workspace(root, &rel)?;
    if !target.exists() {
        return Err(format!("文件不存在：{}", rel));
    }
    if !target.is_file() {
        return Err(format!("不是文件：{}（如需列目录请使用 list_files）", rel));
    }
    let bytes = fs::read(&target).map_err(|e| format!("读取文件失败：{}", e))?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Err(format!("{} 是二进制文件（图像可用 view_image 查看）", rel));
    }
    let total = bytes.len();
    let text = String::from_utf8_lossy(&bytes).to_string();
    let lines: Vec<&str> = text.lines().collect();
    let start = arg_usize(args, &["start_line", "startLine", "offset"]).map(|n| n.max(1));
    let end = arg_usize(args, &["end_line", "endLine"]).map(|n| n.max(1));
    let limit = arg_usize(args, &["limit", "max_lines", "maxLines"]);

    let body = if start.is_some() || end.is_some() || limit.is_some() {
        let s = start.unwrap_or(1);
        let mut e = end.unwrap_or(lines.len().max(1));
        if let Some(l) = limit {
            e = e.min(s + l.saturating_sub(1));
        }
        let s0 = s.min(lines.len() + 1);
        let e0 = e.min(lines.len());
        if s0 > e0 || lines.is_empty() {
            format!("（行范围 {}-{} 超出文件范围：共 {} 行）", s, e, lines.len())
        } else {
            let mut out = String::new();
            for (i, line) in lines[s0 - 1..e0].iter().enumerate() {
                out.push_str(&format!("{}| {}\n", s0 + i, truncate(line, 1000)));
            }
            out.push_str(&format!("（第 {}-{} 行 / 共 {} 行，{} 字节）", s0, e0, lines.len(), total));
            out
        }
    } else if text.len() > 120_000 {
        format!(
            "{}\n…（已截断，仅返回前 120000 字节，文件共 {} 字节；可用 start_line / end_line 分段读取）",
            truncate(&text, 120_000),
            total
        )
    } else {
        text
    };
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
    let raw = arg_str(args, &["path", "dir", "directory", "target"]).unwrap_or("");
    let rel = paths::to_workspace_rel(root, raw)?;
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        paths::resolve_in_workspace(root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("目录不存在：{}", if rel.is_empty() { "." } else { &rel }));
    }
    let depth = arg_usize(args, &["depth", "max_depth", "maxDepth"]).unwrap_or(2).clamp(1, 6);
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
    lines.sort();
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

fn resolve_search_base(root: &Path, args: &Value) -> Result<PathBuf, String> {
    let raw = arg_str(args, &["path", "dir", "directory"]).unwrap_or("");
    let rel = paths::to_workspace_rel(root, raw)?;
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        paths::resolve_in_workspace(root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("搜索目录不存在：{}", if rel.is_empty() { "." } else { &rel }));
    }
    Ok(base)
}

fn tool_search_code(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let query = arg_str(args, &["query", "pattern", "text", "keyword"])
        .ok_or_else(|| "缺少参数 query".to_string())?;
    if query.chars().count() > 200 {
        return Err("搜索关键词过长".into());
    }
    let base = resolve_search_base(root, args)?;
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
        if meta.len() > MAX_SEARCH_FILE_BYTES {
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

fn tool_grep(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let pattern = arg_str(args, &["pattern", "query", "regex", "text"])
        .ok_or_else(|| "缺少参数 pattern".to_string())?;
    if pattern.chars().count() > 400 {
        return Err("搜索模式过长（最多 400 字符）".into());
    }
    let base = resolve_search_base(root, args)?;
    let use_regex = arg_bool(args, "regex").unwrap_or(true);
    let case_sensitive = arg_bool(args, "case_sensitive")
        .or_else(|| arg_bool(args, "caseSensitive"))
        .unwrap_or(false);
    let source = if use_regex { pattern.to_string() } else { regex::escape(pattern) };
    let re = regex::RegexBuilder::new(&source)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("正则表达式无效：{}", e))?;
    let include = arg_str(args, &["include", "glob", "filter"]).map(|s| s.to_ascii_lowercase());
    let include_pat = match &include {
        Some(p) => Some(glob::Pattern::new(p).map_err(|e| format!("include 通配符无效：{}", e))?),
        None => None,
    };
    let max = arg_usize(args, &["max_results", "maxResults", "limit"]).unwrap_or(80).clamp(1, 200);

    let mut out: Vec<String> = Vec::new();
    'outer: for entry in walk_filtered(&base) {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let relp = paths::relative_posix(root, entry.path());
        if let Some(pat) = &include_pat {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let rel_l = relp.to_ascii_lowercase();
            let matched = if include.as_deref().unwrap_or("").contains('/') {
                pat.matches(&rel_l)
            } else {
                pat.matches(&name)
            };
            if !matched {
                continue;
            }
        }
        let Ok(bytes) = fs::read(entry.path()) else { continue };
        if bytes.iter().take(4096).any(|b| *b == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                out.push(format!("{}:{}: {}", relp, i + 1, truncate(line.trim(), 240)));
                if out.len() >= max {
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

fn tool_glob(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let pattern = arg_str(args, &["pattern", "glob", "query"])
        .ok_or_else(|| "缺少参数 pattern（例如 **/*.ts 或 src/**/*.rs）".to_string())?;
    let raw_path = arg_str(args, &["path", "dir", "directory"]).unwrap_or("");
    let rel = paths::to_workspace_rel(root, raw_path)?;
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        paths::resolve_in_workspace(root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("目录不存在：{}", if rel.is_empty() { "." } else { &rel }));
    }
    let pat_lower = pattern.replace('\\', "/").to_ascii_lowercase();
    let pat = glob::Pattern::new(&pat_lower).map_err(|e| format!("glob 模式无效：{}", e))?;
    let has_slash = pat_lower.contains('/');
    let limit = arg_usize(args, &["max_results", "maxResults", "limit"]).unwrap_or(200).clamp(1, 1000);
    let mut out: Vec<String> = Vec::new();
    for entry in walk_filtered(&base) {
        if !entry.file_type().is_file() {
            continue;
        }
        let relp = paths::relative_posix(root, entry.path());
        let target = if has_slash {
            relp.to_ascii_lowercase()
        } else {
            entry.file_name().to_string_lossy().to_ascii_lowercase()
        };
        if pat.matches(&target) {
            out.push(relp);
            if out.len() >= limit {
                break;
            }
        }
    }
    out.sort();
    out.dedup();
    if out.is_empty() {
        return Ok(ToolResult::ok(format!("未找到匹配 {} 的文件", pattern)));
    }
    Ok(ToolResult::ok(out.join("\n")))
}

fn read_u16_le(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 2).map(|s| u16::from_le_bytes([s[0], s[1]]) as u32)
}
fn read_u16_be(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 2).map(|s| u16::from_be_bytes([s[0], s[1]]) as u32)
}
fn read_u32_be(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}
fn read_i32_le(b: &[u8], off: usize) -> Option<i32> {
    b.get(off..off + 4).map(|s| i32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn image_dimensions(bytes: &[u8]) -> Option<(String, u32, u32)> {
    if bytes.len() >= 24 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        let w = read_u32_be(bytes, 16)?;
        let h = read_u32_be(bytes, 20)?;
        return Some(("PNG".into(), w, h));
    }
    if bytes.len() >= 10 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Some(("GIF".into(), read_u16_le(bytes, 6)?, read_u16_le(bytes, 8)?));
    }
    if bytes.len() >= 26 && bytes.starts_with(b"BM") {
        let w = read_i32_le(bytes, 18)?.unsigned_abs();
        let h = read_i32_le(bytes, 22)?.unsigned_abs();
        return Some(("BMP".into(), w, h));
    }
    if bytes.len() >= 4 && bytes.starts_with(&[0xFF, 0xD8]) {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                i += 2;
                continue;
            }
            let Some(seg_len) = read_u16_be(bytes, i + 2) else { break };
            if seg_len < 2 {
                break;
            }
            let is_sof = matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF);
            if is_sof {
                let h = read_u16_be(bytes, i + 5)?;
                let w = read_u16_be(bytes, i + 7)?;
                return Some(("JPEG".into(), w, h));
            }
            i += 2 + seg_len as usize;
        }
        return Some(("JPEG".into(), 0, 0));
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some(("WEBP".into(), 0, 0));
    }
    None
}

fn tool_view_image(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let raw = arg_str(args, &["path", "file", "image"]).ok_or_else(|| "缺少参数 path".to_string())?;
    let rel = paths::to_workspace_rel(root, raw)?;
    if rel.is_empty() {
        return Err("缺少参数 path".into());
    }
    let target = paths::resolve_in_workspace(root, &rel)?;
    if !target.is_file() {
        return Err(format!("图像不存在：{}", rel));
    }
    let meta = fs::metadata(&target).map_err(|e| format!("读取图像信息失败：{}", e))?;
    let mut head = vec![0u8; (meta.len().min(262_144)) as usize];
    {
        use std::io::Read as _;
        let mut f = fs::File::open(&target).map_err(|e| format!("打开图像失败：{}", e))?;
        let mut filled = 0usize;
        while filled < head.len() {
            match f.read(&mut head[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) => return Err(format!("读取图像失败：{}", e)),
            }
        }
        head.truncate(filled);
    }
    let Some((format, w, h)) = image_dimensions(&head) else {
        return Err(format!("无法识别为受支持的图像格式（PNG / JPEG / GIF / BMP / WEBP）：{}", rel));
    };
    let dims = if w > 0 && h > 0 { format!("{}×{}", w, h) } else { "未知尺寸".to_string() };
    Ok(ToolResult::ok(format!(
        "已检查图像：{}\n格式：{}\n尺寸：{}\n大小：{} 字节\n（当前文本模型仅接收图像元数据，不会看到像素内容）",
        rel,
        format,
        dims,
        meta.len()
    )))
}

fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len() / 2);
    let mut in_tag = false;
    let mut skip_until: Option<&'static str> = None;
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if let Some(end_tag) = skip_until {
            if lower[i..].starts_with(end_tag) {
                i += end_tag.len();
                skip_until = None;
            } else {
                i += 1;
            }
            continue;
        }
        let c = bytes[i] as char;
        if c == '<' {
            if lower[i..].starts_with("<script") {
                skip_until = Some("</script>");
                i += 1;
                continue;
            }
            if lower[i..].starts_with("<style") {
                skip_until = Some("</style>");
                i += 1;
                continue;
            }
            in_tag = true;
            if lower[i..].starts_with("<br") || lower[i..].starts_with("</p") || lower[i..].starts_with("</div") || lower[i..].starts_with("</li") || lower[i..].starts_with("</h") {
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if c == '>' && in_tag {
            in_tag = false;
            i += 1;
            continue;
        }
        if !in_tag {
            out.push(c);
        }
        i += 1;
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    let mut cleaned: Vec<String> = Vec::new();
    let mut blank = false;
    for line in out.lines() {
        let t = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if t.is_empty() {
            if !blank {
                cleaned.push(String::new());
            }
            blank = true;
        } else {
            cleaned.push(t);
            blank = false;
        }
    }
    cleaned.join("\n").trim().to_string()
}

async fn tool_fetch_url(args: &Value) -> Result<ToolResult, String> {
    let raw = arg_str(args, &["url", "uri"]).ok_or_else(|| "缺少参数 url".to_string())?;
    let url = reqwest::Url::parse(raw).map_err(|e| format!("URL 无效：{}", e))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("fetch_url 仅支持 http / https 链接".into());
    }
    let host = url.host_str().unwrap_or("").trim_matches(['[', ']']).to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "0.0.0.0"
        || host == "::1"
        || host == "::"
    {
        return Err("出于安全考虑，禁止访问本机或内网地址".into());
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast(),
            std::net::IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || v6.is_unique_local() || v6.is_unicast_link_local(),
        };
        if blocked {
            return Err("出于安全考虑，禁止访问本机或内网地址".into());
        }
    }
    let client = reqwest::Client::builder()
        .user_agent(format!("ChaosXCode/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{}", e))?;
    let resp = client
        .get(url.clone())
        .header("Accept", "text/html,application/json,text/plain,*/*")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "请求网页超时（15 秒）".to_string()
            } else if e.is_connect() {
                "无法连接目标站点，请检查 URL 或网络".to_string()
            } else {
                format!("请求网页失败：{}", e)
            }
        })?;
    let status = resp.status();
    let ctype = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp.bytes().await.map_err(|e| format!("读取网页内容失败：{}", e))?;
    let truncated_bytes = bytes.len() > 400_000;
    let slice = &bytes[..bytes.len().min(400_000)];
    let text = String::from_utf8_lossy(slice);
    let cleaned = if ctype.to_ascii_lowercase().contains("html") {
        strip_html(&text)
    } else {
        text.to_string()
    };
    let body = truncate(cleaned.trim(), 12_000);
    Ok(ToolResult::ok(format!(
        "URL: {}\nHTTP {}{}\nContent-Type: {}\n\n{}",
        url,
        status.as_u16(),
        if truncated_bytes { "（响应过大，已截断）" } else { "" },
        if ctype.is_empty() { "未知" } else { &ctype },
        if body.is_empty() { "(无文本内容)" } else { &body }
    )))
}

// ---------------------------------------------------------------------------
// Git tools
// ---------------------------------------------------------------------------

fn tool_git_status(root: &Path) -> Result<ToolResult, String> {
    let st = crate::commands::vcs::git_status_collect(root);
    if !st.is_repo {
        return Ok(ToolResult::err(st.error.unwrap_or_else(|| "当前工作区不是 Git 仓库".into())));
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
    let raw = arg_str(args, &["path", "file"]);
    let rel = match raw {
        Some(r) => {
            let rel = paths::to_workspace_rel(root, r)?;
            if rel.is_empty() { None } else { Some(rel) }
        }
        None => None,
    };
    let diff = crate::commands::vcs::git_diff_collect(root, rel.as_deref())?;
    if diff.trim().is_empty() {
        return Ok(ToolResult::ok("未检测到相对 HEAD 的差异（未跟踪的新文件不会出现在 git diff 中）"));
    }
    Ok(ToolResult::ok(truncate(&diff, 30_000)))
}

fn tool_git_log(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let limit = arg_usize(args, &["limit", "count", "n"]).unwrap_or(20).clamp(1, 100);
    let n = limit.to_string();
    let rel = match arg_str(args, &["path", "file"]) {
        Some(r) => {
            let rel = paths::to_workspace_rel(root, r)?;
            if rel.is_empty() { None } else { Some(rel) }
        }
        None => None,
    };
    let mut git_args: Vec<&str> = vec!["log", "--oneline", "--decorate", "-n", &n];
    if let Some(p) = &rel {
        git_args.push("--");
        git_args.push(p.as_str());
    }
    let (ok, out, err) = crate::commands::vcs::run_git(root, &git_args)?;
    if !ok {
        return Ok(ToolResult::err(if err.trim().is_empty() { "git log 执行失败（可能尚无提交）".into() } else { err.trim().to_string() }));
    }
    if out.trim().is_empty() {
        return Ok(ToolResult::ok("尚无提交记录"));
    }
    Ok(ToolResult::ok(truncate(out.trim(), 12_000)))
}

fn tool_git_show(args: &Value, root: &Path) -> Result<ToolResult, String> {
    let rev = arg_str(args, &["rev", "ref", "commit"]).unwrap_or("HEAD");
    if rev.starts_with('-') || rev.len() > 120 || rev.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("无效的修订版本参数 rev".into());
    }
    let (ok, out, err) = crate::commands::vcs::run_git(root, &["show", "--stat", "--patch", "--no-color", rev])?;
    if !ok {
        return Ok(ToolResult::err(if err.trim().is_empty() { "git show 执行失败".into() } else { err.trim().to_string() }));
    }
    Ok(ToolResult::ok(truncate(&out, 30_000)))
}

// ---------------------------------------------------------------------------
// Plan tracking (`update_plan` / `todo_write`)
// ---------------------------------------------------------------------------

fn normalize_plan_status(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "completed" | "complete" | "done" | "finished" => "completed".into(),
        "in_progress" | "inprogress" | "active" | "running" | "doing" => "in_progress".into(),
        _ => "pending".into(),
    }
}

fn plan_items_from_value(v: &Value, depth: usize) -> Option<Vec<Value>> {
    if depth > 4 {
        return None;
    }
    match v {
        Value::Array(items) => Some(items.clone()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            let parsed: Value = serde_json::from_str(t).ok()?;
            plan_items_from_value(&parsed, depth + 1)
        }
        Value::Object(o) => {
            for k in ["plan", "steps", "todos", "items"] {
                if let Some(inner) = o.get(k) {
                    if let Some(items) = plan_items_from_value(inner, depth + 1) {
                        return Some(items);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn tool_update_plan(conn: &Connection, args: &ToolExecuteArgs) -> Result<ToolResult, String> {
    // 兼容模型把 plan 作为 JSON 字符串、嵌套对象 `{ "plan": [...] }` 或多层转义字符串传入。
    let raw = args
        .args
        .get("plan")
        .or_else(|| args.args.get("todos"))
        .or_else(|| args.args.get("steps"))
        .or_else(|| args.args.get("items"))
        .ok_or_else(|| "缺少参数 plan（步骤数组）".to_string())?;
    let items = plan_items_from_value(raw, 0)
        .ok_or_else(|| "参数 plan 不是有效的步骤数组（请传入 [{ step, status }] 数组）".to_string())?;
    let mut steps: Vec<PlanStep> = Vec::new();
    for item in items.iter().take(40) {
        let (step, status) = if let Some(s) = item.as_str() {
            (s.trim().to_string(), "pending".to_string())
        } else if let Some(o) = item.as_object() {
            let text = ["step", "title", "content", "text", "task"]
                .iter()
                .find_map(|k| o.get(*k).and_then(|v| v.as_str()))
                .unwrap_or("")
                .trim()
                .to_string();
            let st = o
                .get("status")
                .and_then(|v| v.as_str())
                .map(normalize_plan_status)
                .unwrap_or_else(|| "pending".into());
            (text, st)
        } else {
            continue;
        };
        if step.is_empty() {
            continue;
        }
        steps.push(PlanStep { step: truncate(&step, 200), status });
    }
    if steps.is_empty() {
        return Err("计划为空：请至少提供一个步骤".into());
    }
    let thread_key = if args.thread_id.trim().is_empty() || args.thread_id == "terminal" {
        "default".to_string()
    } else {
        args.thread_id.clone()
    };
    let json_text = serde_json::to_string(&steps).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO plans (thread_id, steps_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(thread_id) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at",
        params![thread_key, json_text, db::now_iso()],
    )
    .map_err(|e| format!("保存计划失败：{}", e))?;
    let mut out = format!("计划已更新（{} 步）：", steps.len());
    for s in &steps {
        let mark = match s.status.as_str() {
            "completed" => "[x]",
            "in_progress" => "[~]",
            _ => "[ ]",
        };
        out.push_str(&format!("\n- {} {}", mark, s.step));
    }
    Ok(ToolResult::ok(out))
}

#[tauri::command]
pub fn plan_get(state: State<AppState>, args: PlanGetArgs) -> Result<Vec<PlanStep>, String> {
    let conn = lock(&state.conn);
    let raw: Option<String> = conn
        .query_row(
            "SELECT steps_json FROM plans WHERE thread_id = ?1",
            params![args.thread_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(raw
        .and_then(|s| serde_json::from_str::<Vec<PlanStep>>(&s).ok())
        .unwrap_or_default())
}

// ---------------------------------------------------------------------------
// File mutations
// ---------------------------------------------------------------------------

fn line_count(s: &str) -> i64 {
    if s.is_empty() { 0 } else { s.lines().count() as i64 }
}

fn tool_write(
    conn: &Connection,
    state: &AppState,
    root: &Path,
    args: &ToolExecuteArgs,
) -> Result<ToolResult, String> {
    let kind = canonical_kind(&args.name);
    let aid = args
        .approval_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "该操作需要人工审批，缺少 approvalId".to_string())?;
    let ap = approval_by_id(conn, &aid)?;
    if ap.kind != kind {
        return Err("审批类型与工具不匹配".into());
    }
    match ap.status.as_str() {
        "approved" | "modified" => {}
        "used" => return Err("该审批已被使用，不能重复执行".into()),
        "pending" => return Err("操作尚未获得批准，不能执行".into()),
        _ => return Err("操作已被拒绝，不能执行".into()),
    }

    let mut files = prepare_file_ops(root, &args.name, &args.args)?;
    // "修改后批准" sends the user's edited content in args.content. It only
    // applies to single-file operations; multi-file patches are never editable.
    if let Some(edited) = args.args.get("content").and_then(|v| v.as_str()) {
        if files.len() > 1 {
            return Err("多文件补丁不支持修改后批准；请拒绝后让 Agent 调整补丁".into());
        }
        if kind == "write_file" || kind == "apply_patch" || kind == "multi_edit" {
            if kind == "apply_patch" && arg_str(&args.args, &["patch", "input", "diff"]).is_some() {
                // Freeform patch with edited content: replace the single file's result.
                files[0].after = edited.to_string();
            } else {
                files[0].after = edited.to_string();
            }
        }
    }

    let now = db::now_iso();
    let thread_id = if args.thread_id == "terminal" || args.thread_id.trim().is_empty() {
        None
    } else {
        Some(args.thread_id.clone())
    };
    let mut first_cp: Option<String> = None;
    let mut total_add = 0i64;
    let mut total_del = 0i64;
    let mut done_names: Vec<String> = Vec::new();

    for f in &mut files {
        let target = paths::resolve_in_workspace(root, &f.rel)?;
        let (additions, deletions) = diff_stats(&f.before, &f.after);
        if f.deleted {
            if target.exists() {
                fs::remove_file(&target).map_err(|e| format!("删除文件失败：{}", e))?;
            }
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
            }
            fs::write(&target, f.after.as_bytes()).map_err(|e| format!("写入文件失败：{}", e))?;
        }
        let cp_id = uuid::Uuid::new_v4().to_string();
        let after_opt: Option<String> = if f.deleted { None } else { Some(f.after.clone()) };
        conn.execute(
            "INSERT INTO checkpoints (id, thread_id, file_path, tool, additions, deletions, before_content, after_content, created_at, restored) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)",
            params![cp_id, thread_id, f.rel, args.name, additions, deletions, f.before, after_opt, now],
        )
        .map_err(|e| format!("保存检查点失败：{}", e))?;
        if first_cp.is_none() {
            first_cp = Some(cp_id);
        }
        total_add += additions;
        total_del += deletions;
        done_names.push(f.rel.clone());
    }

    let _ = conn.execute("UPDATE approvals SET status = 'used' WHERE id = ?1", params![aid]);
    let verb = match kind {
        "write_file" => "写入",
        "delete_file" => "删除",
        "multi_edit" => "批量修改",
        _ => "修改",
    };
    let primary = done_names.first().cloned().unwrap_or_default();
    let audit_action = match kind {
        "write_file" => "file.write",
        "delete_file" => "file.delete",
        "multi_edit" => "file.multi_edit",
        _ => "file.apply_patch",
    };
    audit::audit(
        conn,
        &state.paths,
        "tool",
        audit_action,
        Some(&primary),
        Some(&format!(
            "files={} +{} -{} approval={} checkpoint={}",
            done_names.len(),
            total_add,
            total_del,
            aid,
            first_cp.as_deref().unwrap_or("")
        )),
        "ok",
    );
    let cp = first_cp.clone().unwrap_or_default();
    let file_desc = if done_names.len() > 1 {
        format!("{} 等 {} 个文件", primary, done_names.len())
    } else {
        primary
    };
    Ok(ToolResult {
        ok: true,
        output: format!(
            "已{} {}（+{} -{} 行）。检查点 ID：{}，可用 rollback 工具回滚。",
            verb, file_desc, total_add, total_del, cp
        ),
        error: None,
        checkpoint_id: first_cp,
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
        .or_else(|| arg_str(&args.args, &["command", "cmd"]).map(str::to_string))
        .ok_or_else(|| "缺少命令内容".to_string())?;
    if let Some(reason) = paths::command_touches_protected(&cmd) {
        return Err(reason.to_string());
    }
    let cwd_raw = arg_str(&args.args, &["cwd", "workdir", "working_dir"]);
    let cwd = resolve_cwd(root, cwd_raw);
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
    let code_txt = outcome.exit_code.map(|c| c.to_string()).unwrap_or_else(|| "null".into());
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
    if let Some(reason) = paths::protected_write_reason(&cp.file_path) {
        return Err(reason.to_string());
    }
    // v0.1.12：完全权限下检查点允许位于工作区之外（不再经过 safe_join 的相对路径限制）。
    let target = if paths::unrestricted() {
        paths::resolve_in_workspace(root, &cp.file_path)?
    } else {
        let t = paths::safe_join(root, &cp.file_path)?;
        if t.exists() {
            let canon = fs::canonicalize(&t).map_err(|e| format!("无法解析目标路径：{}", e))?;
            if !canon.starts_with(root) {
                return Err("路径越界：检查点目标位于工作区之外".into());
            }
        }
        t
    };
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
    }
    let before = cp.before_content.clone();
    if before.is_empty() {
        // 新创建的文件（修改前不存在或为空）：回滚时删除。
        let _ = fs::remove_file(&target);
    } else {
        fs::write(&target, before.as_bytes()).map_err(|e| format!("回滚写入失败：{}", e))?;
    }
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
            let rel = match args.path {
                Some(p) => {
                    let r = paths::to_workspace_rel(&root, &p)?;
                    if r.is_empty() { None } else { Some(r) }
                }
                None => None,
            };
            let spec = rel.clone().unwrap_or_else(|| ".".to_string());
            if let Some(r) = &rel {
                if let Some(reason) = paths::protected_write_reason(r) {
                    return Err(reason.to_string());
                }
            }
            let (mut ok, out, mut err) = crate::commands::vcs::run_git(&root, &["restore", "--source=HEAD", "--", &spec])?;
            if !ok {
                let second = crate::commands::vcs::run_git(&root, &["checkout", "--", &spec])?;
                ok = second.0;
                err = second.2;
            }
            if !ok {
                let msg = if err.trim().is_empty() {
                    "回滚失败（目标可能未被 Git 跟踪）".to_string()
                } else {
                    err.trim().to_string()
                };
                audit::audit(&conn, &state.paths, "user", "rollback.git", Some(&spec), Some(&truncate(&msg, 200)), "error");
                return Ok(ToolResult::err(msg));
            }
            let _ = out;
            audit::audit(&conn, &state.paths, "user", "rollback.git", Some(&spec), Some("git restore --source=HEAD"), "ok");
            Ok(ToolResult::ok(format!(
                "已将 {} 回滚到 HEAD 版本（未跟踪的新文件不受影响）。",
                if spec == "." { "工作区已跟踪文件" } else { &spec }
            )))
        }
        other => Err(format!("不支持的回滚模式：{}", other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_patch_updates_and_adds_files() {
        let patch = "*** Begin Patch\n*** Add File: hello.txt\n+hello\n+world\n*** Update File: a.txt\n@@\n line1\n-old\n+new\n line3\n*** Delete File: gone.txt\n*** End Patch\n";
        let ops = parse_codex_patch(patch).unwrap();
        assert_eq!(ops.len(), 3);
        assert_eq!(ops[0].action, "add");
        let updated = apply_update_hunks("line1\nold\nline3\n", &ops[1].lines).unwrap();
        assert_eq!(updated, "line1\nnew\nline3\n");
    }

    #[test]
    fn exact_replace_requires_unique_match() {
        assert!(exact_replace("a a", "a", "b", false).is_err());
        assert_eq!(exact_replace("a a", "a", "b", true).unwrap(), "b b");
        assert_eq!(exact_replace("x y", "y", "z", false).unwrap(), "x z");
    }

    #[test]
    fn html_stripping_removes_tags_and_scripts() {
        let html = "<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; world</p></body></html>";
        let text = strip_html(html);
        assert!(text.contains("Title"));
        assert!(text.contains("Hello & world"));
        assert!(!text.contains("alert"));
        assert!(!text.contains("color"));
    }

    #[test]
    fn image_dimensions_reads_png_header() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        png.extend_from_slice(&[0u8; 8]);
        png.extend_from_slice(&800u32.to_be_bytes());
        png.extend_from_slice(&600u32.to_be_bytes());
        let (fmt, w, h) = image_dimensions(&png).unwrap();
        assert_eq!((fmt.as_str(), w, h), ("PNG", 800, 600));
    }
}
