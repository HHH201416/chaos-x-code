//! Workspace, filesystem tree, file preview and search commands.

use std::fs;
use std::io::Read;
use std::path::Path;

use rusqlite::params;
use tauri::State;
use walkdir::WalkDir;

use crate::chaos_init as chaos;
use crate::db;
use crate::models::*;
use crate::security::{audit, paths};
use crate::state::{lock, AppState};
use crate::util::{normalize_rel, truncate};

const MAX_PREVIEW_BYTES: u64 = 1024 * 1024;
const MAX_SEARCH_FILE_BYTES: u64 = 512 * 1024;
const MAX_SEARCH_HITS: usize = 80;

#[tauri::command]
pub fn app_info(state: State<AppState>) -> Result<AppInfo, String> {
    let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform,
        chaos_root: state.paths.root.clone(),
    })
}

#[tauri::command]
pub fn chaos_init(state: State<AppState>) -> Result<ChaosPaths, String> {
    // Idempotent: only creates missing directories / default files.
    let mut p = chaos::init_chaos()?;
    if p.root != state.paths.root {
        p.root = state.paths.root.clone();
    }
    Ok(p)
}

#[tauri::command]
pub fn chaos_get_paths(state: State<AppState>) -> Result<ChaosPaths, String> {
    Ok(state.paths.clone())
}

#[tauri::command]
pub fn chaos_open_dir(state: State<AppState>, args: WhichArgs) -> Result<(), String> {
    chaos::open_dir(&state.paths, args.which.trim())
}

#[tauri::command]
pub fn workspace_list(state: State<AppState>) -> Result<Vec<WorkspaceInfo>, String> {
    let conn = lock(&state.conn);
    let mut stmt = conn
        .prepare("SELECT id, name, path, last_opened_at FROM projects ORDER BY last_opened_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let path: String = row.get(2)?;
            Ok(WorkspaceInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                chaos_initialized: Path::new(&path).join(".chaos").join("project.json").exists(),
                path,
                opened_at: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn workspace_open(state: State<AppState>, args: PathArgs) -> Result<WorkspaceInfo, String> {
    let raw = args.path.trim();
    if raw.is_empty() {
        return Err("工作区路径不能为空".into());
    }
    let canon = paths::canonical_root(Path::new(raw))?;
    let ws_path = paths::strip_verbatim(&canon).to_string_lossy().to_string();
    let name = canon
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("workspace")
        .to_string();
    let now = db::now_iso();

    let (settings, created_project, ws) = {
        let conn = lock(&state.conn);
        let settings = db::get_settings(&conn);
        let created_project = chaos::ensure_project_chaos(&canon, &name, &settings)
            .map_err(|e| format!("初始化项目 .chaos 失败：{}", e))?;
        let new_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES (?1, ?2, ?3, ?4, ?4) \
             ON CONFLICT(path) DO UPDATE SET name = excluded.name, last_opened_at = excluded.last_opened_at",
            params![new_id, name, ws_path, now],
        )
        .map_err(|e| format!("保存工作区失败：{}", e))?;
        let id: String = conn
            .query_row("SELECT id FROM projects WHERE path = ?1", params![ws_path], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let _ = db::set_setting(&conn, "lastWorkspaceId", &id);
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "workspace.open",
            Some(&ws_path),
            Some(&format!(
                "project.json {}",
                if created_project { "created" } else { "reused" }
            )),
            "ok",
        );
        let ws = WorkspaceInfo {
            id,
            name,
            path: ws_path,
            opened_at: now,
            chaos_initialized: true,
        };
        (settings, created_project, ws)
    };
    let _ = settings;
    let _ = created_project;
    *lock(&state.workspace) = Some(ws.clone());
    Ok(ws)
}

#[tauri::command]
pub fn list_directory(state: State<AppState>, args: PathArgs) -> Result<DirListing, String> {
    let root = state.workspace_root()?;
    let rel = normalize_rel(&args.path);
    let dir = paths::resolve_in_workspace(&root, &rel)?;
    if !dir.is_dir() {
        return Err(format!("目录不存在：{}", if rel.is_empty() { "." } else { &rel }));
    }
    let mut entries: Vec<DirEntry> = Vec::new();
    let rd = fs::read_dir(&dir).map_err(|e| format!("读取目录失败：{}", e))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            // Symlinks are never followed from the tree; file APIs re-validate anyway.
            continue;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel, name)
        };
        if ft.is_dir() {
            if paths::is_ignored_dir(&name) {
                continue;
            }
            entries.push(DirEntry {
                name,
                path: child_rel,
                is_dir: true,
                size: None,
                ignored: false,
            });
        } else if ft.is_file() {
            if paths::is_ignored_file(&name) {
                continue;
            }
            let size = entry.metadata().ok().map(|m| m.len());
            entries.push(DirEntry {
                name,
                path: child_rel,
                is_dir: false,
                size,
                ignored: false,
            });
        }
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(DirListing { path: rel, entries })
}

#[tauri::command]
pub fn read_file(state: State<AppState>, args: PathArgs) -> Result<FilePreview, String> {
    let root = state.workspace_root()?;
    let rel = normalize_rel(&args.path);
    if rel.is_empty() {
        return Err("缺少文件路径".into());
    }
    let target = paths::resolve_in_workspace(&root, &rel)?;
    let meta = fs::metadata(&target).map_err(|e| format!("文件不存在或无法访问：{}", e))?;
    if !meta.is_file() {
        return Err("目标不是文件".into());
    }
    let size = meta.len();
    let read_len = size.min(MAX_PREVIEW_BYTES) as usize;
    let mut buf = vec![0u8; read_len];
    {
        let mut f = fs::File::open(&target).map_err(|e| format!("打开文件失败：{}", e))?;
        let mut filled = 0usize;
        while filled < read_len {
            match f.read(&mut buf[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) => return Err(format!("读取文件失败：{}", e)),
            }
        }
        buf.truncate(filled);
    }
    let binary = buf.iter().take(8192).any(|b| *b == 0);
    let truncated = size > MAX_PREVIEW_BYTES;
    let content = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&buf).to_string()
    };
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&rel)
        .to_string();
    let relative = paths::relative_posix(&root, &target);
    let language = paths::language_for_path(&relative);
    Ok(FilePreview {
        path: if relative.is_empty() { rel } else { relative },
        name,
        content,
        size,
        language,
        binary,
        truncated,
    })
}

#[tauri::command]
pub fn search_code(state: State<AppState>, args: SearchArgs) -> Result<Vec<SearchHit>, String> {
    let root = state.workspace_root()?;
    let query = args.query.trim();
    if query.is_empty() {
        return Err("搜索关键词不能为空".into());
    }
    if query.chars().count() > 200 {
        return Err("搜索关键词过长（最多 200 个字符）".into());
    }
    let rel = args.path.as_deref().map(normalize_rel).unwrap_or_default();
    let base = if rel.is_empty() {
        root.clone()
    } else {
        paths::resolve_in_workspace(&root, &rel)?
    };
    if !base.is_dir() {
        return Err(format!("搜索目录不存在：{}", rel));
    }
    let re = regex::RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;

    let walker = WalkDir::new(&base).into_iter().filter_entry(|e| {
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
    });

    let mut hits: Vec<SearchHit> = Vec::new();
    'outer: for entry in walker.flatten() {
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
        let rel_path = paths::relative_posix(&root, entry.path());
        for (i, line) in text.lines().enumerate() {
            if re.is_match(line) {
                hits.push(SearchHit {
                    path: rel_path.clone(),
                    line: i + 1,
                    text: truncate(line.trim(), 240),
                });
                if hits.len() >= MAX_SEARCH_HITS {
                    break 'outer;
                }
            }
        }
    }
    Ok(hits)
}
