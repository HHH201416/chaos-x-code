//! Workspace sandboxing helpers: every path must stay inside the active workspace
//! unless "完全权限（Full Access）" explicitly lifts the sandbox (v0.1.12).

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// v0.1.12 完全权限：解除工作区路径沙箱（仅 Build / Goal + full_access 时由设置同步开启）。
/// 内核文件与 `.chaos` 写保护、Mod iframe 沙箱、隐私 / 防篡改保护不受此开关影响。
static UNRESTRICTED: AtomicBool = AtomicBool::new(false);

pub fn unrestricted() -> bool {
    UNRESTRICTED.load(Ordering::Relaxed)
}

pub fn set_unrestricted(on: bool) {
    UNRESTRICTED.store(on, Ordering::Relaxed);
}

pub const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".chaos",
    ".next",
    ".turbo",
    "__pycache__",
    ".venv",
    "venv",
    ".idea",
    ".vscode",
];

pub fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

/// Hidden files are omitted from the tree, with a few useful exceptions.
pub fn is_ignored_file(name: &str) -> bool {
    if name.starts_with('.') {
        return !matches!(name, ".gitignore" | ".env.example" | ".editorconfig" | ".gitattributes");
    }
    if name.ends_with(".log") || name.ends_with(".lock") && name == "package-lock.json" && false {
        return true;
    }
    false
}

pub fn strip_verbatim(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p.to_path_buf()
}

pub fn canonical_root(root: &Path) -> Result<PathBuf, String> {
    let canon = fs::canonicalize(root).map_err(|e| format!("工作区不存在或无法访问：{}", e))?;
    if !canon.is_dir() {
        return Err("工作区路径不是文件夹".into());
    }
    Ok(canon)
}

pub fn relative_posix(root_canon: &Path, abs: &Path) -> String {
    match abs.strip_prefix(root_canon) {
        Ok(rel) => rel.components().filter_map(|c| c.as_os_str().to_str()).collect::<Vec<_>>().join("/"),
        Err(_) => abs.to_string_lossy().replace('\\', "/"),
    }
}

/// Cross-platform absolute/logical path cleanup: strips `\\?\`, normalizes
/// separators, resolves `.` / `..` lexically and keeps the drive/UNC prefix.
fn logical_abs(raw: &str) -> Option<String> {
    let s = raw.replace('\\', "/");
    let s = s
        .strip_prefix("//?/UNC/")
        .map(|r| format!("//{}", r))
        .or_else(|| s.strip_prefix("//?/").map(str::to_string))
        .unwrap_or(s);
    let (prefix, rest) = if s.len() >= 2 && s.as_bytes()[1] == b':' {
        (format!("{}:", s[..1].to_ascii_uppercase()), &s[2..])
    } else if let Some(r) = s.strip_prefix("//") {
        ("//".to_string(), r)
    } else {
        return None;
    };
    let mut segs: Vec<&str> = Vec::new();
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            other => segs.push(other),
        }
    }
    Some(if prefix == "//" {
        format!("//{}", segs.join("/"))
    } else if segs.is_empty() {
        format!("{}/", prefix)
    } else {
        format!("{}/{}", prefix, segs.join("/"))
    })
}

pub fn strip_verbatim_path(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    s.strip_prefix("//?/UNC/")
        .map(|r| format!("//{}", r))
        .or_else(|| s.strip_prefix("//?/").map(str::to_string))
        .unwrap_or(s)
}

/// Converts a user/agent supplied path (relative or absolute) into a clean
/// workspace-relative POSIX path. Absolute paths are accepted when they point
/// inside the workspace — this is what the model naturally produces when it
/// repeats the workspace root (e.g. `D:\AXI\entry\src`). Anything outside the
/// workspace is rejected with a precise message.
pub fn to_workspace_rel(root_canon: &Path, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let s = trimmed.replace('\\', "/");
    let looks_abs = s.starts_with('/')
        || (s.len() >= 2 && s.as_bytes()[1] == b':')
        || s.starts_with("//");
    if unrestricted() {
        // 完全权限：解除工作区沙箱。绝对路径保留为规范化后的绝对路径，
        // 相对路径（含 .. 越界）原样归一化，由 resolve_in_workspace 基于工作区解析。
        if looks_abs {
            if let Some(norm) = logical_abs(&s) {
                return Ok(norm);
            }
            return Ok(s);
        }
        let segs: Vec<&str> = s
            .split('/')
            .filter(|seg| !seg.is_empty() && *seg != ".")
            .collect();
        return Ok(segs.join("/"));
    }
    if !looks_abs {
        let mut segs: Vec<&str> = Vec::new();
        for seg in s.split('/') {
            match seg {
                "" | "." => {}
                ".." => return Err("路径越界：禁止使用 .. 访问工作区之外".into()),
                other => segs.push(other),
            }
        }
        return Ok(segs.join("/"));
    }
    let root_clean = strip_verbatim_path(root_canon);
    let root_clean = root_clean.trim_end_matches('/').to_string();
    let abs_clean = logical_abs(&s)
        .ok_or_else(|| format!("路径格式无效：{}（请使用工作区相对路径或工作区内的绝对路径）", trimmed))?;
    let abs_trim = abs_clean.trim_end_matches('/');
    let inside = abs_trim.len() >= root_clean.len()
        && abs_trim
            .get(..root_clean.len())
            .map(|p| p.eq_ignore_ascii_case(&root_clean))
            .unwrap_or(false)
        && (abs_trim.len() == root_clean.len() || abs_trim.as_bytes().get(root_clean.len()) == Some(&b'/'));
    if inside {
        let rel = abs_trim[root_clean.len()..].trim_matches('/');
        return Ok(rel.to_string());
    }
    Err(format!(
        "路径越界：{} 不在当前工作区 {} 内，请使用工作区内的路径",
        trimmed, root_clean
    ))
}

/// Returns a Chinese reason when a write target belongs to the immutable
/// kernel or protected app state (`.chaos/`), which neither the Agent nor a
/// mod may modify through file/command tools.
pub fn protected_write_reason(rel: &str) -> Option<&'static str> {
    let clean = rel.trim().replace('\\', "/");
    let clean = clean.trim_start_matches("./");
    let lower = clean.to_ascii_lowercase();
    // 完全权限下可传入工作区外的绝对路径：任意路径段中的 .chaos 均受保护。
    if lower == ".chaos"
        || lower.starts_with(".chaos/")
        || lower.split('/').any(|seg| seg == ".chaos")
    {
        return Some(
            ".chaos 是受保护的应用配置目录，禁止通过 write_file / mkdir / shell 操作；Mod 文件请使用专用工具 create_mod_dir 与 write_mod（用户级目录 %USERPROFILE%\\.chaos\\mods）",
        );
    }
    if lower == "kernel.lock.json"
        || lower == "apps/desktop/kernel.lock.json"
        || lower.ends_with("/kernel.lock.json")
    {
        return Some("内核哈希锁定清单 kernel.lock.json 受保护，不允许 Agent 或 Mod 修改");
    }
    const PROTECTED_FILES: &[&str] = &[
        "apps/desktop/src-tauri/src/main.rs",
        "apps/desktop/src-tauri/src/lib.rs",
        "apps/desktop/src-tauri/src/security/mod.rs",
        "apps/desktop/src-tauri/src/security/paths.rs",
        "apps/desktop/src-tauri/src/security/audit.rs",
        "apps/desktop/src-tauri/src/security/vault.rs",
        "apps/desktop/src-tauri/src/commands/agent.rs",
        "apps/desktop/src-tauri/src/commands/mods.rs",
        "apps/desktop/src-tauri/src/commands/update.rs",
    ];
    const PROTECTED_PREFIXES: &[&str] = &[
        "apps/desktop/src/kernel/",
        "apps/desktop/src-tauri/src/security/",
    ];
    if PROTECTED_FILES
        .iter()
        .any(|f| lower == *f || lower.ends_with(&format!("/{}", f)))
        || PROTECTED_PREFIXES
            .iter()
            .any(|p| lower.starts_with(p) || lower.contains(&format!("/{}", p)))
    {
        return Some(
            "不可变内核文件受保护（主进程入口 / 安全扫描器 / 审批门 / 沙箱），Agent 与 Mod 均不能修改",
        );
    }
    None
}

/// Commands must never touch the immutable kernel or protected mod/kernel
/// files. Read-only inspection is available through read_file / list_files /
/// grep instead, so any command referencing these targets is rejected.
pub fn command_touches_protected(cmd: &str) -> Option<&'static str> {
    let lower = cmd.to_ascii_lowercase().replace('\\', "/");
    // 任何命令都不得操作 .chaos（含工作区与用户级目录）；Mod 只能走 create_mod_dir / write_mod。
    if lower.contains(".chaos") {
        return Some(
            "命令不得操作 .chaos 目录（受保护）；创建 Mod 请使用专用工具 create_mod_dir 与 write_mod，不要用 mkdir / cmd / shell 写入 .chaos",
        );
    }
    const TARGETS: &[&str] = &[
        "src/kernel/",
        "src-tauri/src/security",
        "commands/agent.rs",
        "commands/mods.rs",
        "commands/update.rs",
        "src-tauri/src/lib.rs",
        "src-tauri/src/main.rs",
        "kernel.lock.json",
        ".chaos/mods",
        "apps/desktop/src-tauri",
        "apps/desktop/src/kernel",
    ];
    if TARGETS.iter().any(|t| lower.contains(t)) {
        return Some("命令涉及不可变内核或受保护目录，已拒绝执行；如需查看请使用 read_file / list_files / grep");
    }
    None
}

/// Normalizes a user/agent supplied relative path and rejects any escape attempt
/// (`..`, absolute paths outside the workspace, drive prefixes and symlinks
/// pointing outside the workspace). Absolute paths inside the workspace are
/// accepted and converted to relative paths.
pub fn resolve_in_workspace(root_canon: &Path, rel: &str) -> Result<PathBuf, String> {
    if unrestricted() {
        return resolve_unrestricted(root_canon, rel);
    }
    let rel = to_workspace_rel(root_canon, rel)?;
    let normalized = rel.trim().replace('\\', "/");
    if normalized.starts_with('/') {
        return Err("路径越界：只允许工作区内的相对路径".into());
    }
    let mut segments: Vec<String> = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("路径越界：禁止使用 .. 访问工作区之外".into());
        }
        if seg.contains(':') {
            return Err("路径越界：禁止使用盘符绝对路径".into());
        }
        segments.push(seg.to_string());
    }
    let target = if segments.is_empty() {
        root_canon.to_path_buf()
    } else {
        let mut p = root_canon.to_path_buf();
        for s in &segments {
            p.push(s);
        }
        p
    };

    if target.exists() {
        let canon = fs::canonicalize(&target).map_err(|e| format!("无法解析路径：{}", e))?;
        if !canon.starts_with(root_canon) {
            return Err("路径越界：符号链接指向工作区之外".into());
        }
        return Ok(canon);
    }

    // Target does not exist yet (e.g. a new file): validate the nearest existing ancestor.
    let mut ancestor = target.parent().map(|p| p.to_path_buf());
    while let Some(a) = ancestor.clone() {
        if a.exists() {
            let canon = fs::canonicalize(&a).map_err(|e| format!("无法解析路径：{}", e))?;
            if !canon.starts_with(root_canon) {
                return Err("路径越界：目标位置位于工作区之外".into());
            }
            break;
        }
        ancestor = a.parent().map(|p| p.to_path_buf());
    }
    // Reject Windows reparse points in any existing component.
    let mut probe = root_canon.to_path_buf();
    for s in &segments {
        probe.push(s);
        if probe.exists() {
            if let Ok(meta) = fs::symlink_metadata(&probe) {
                if meta.file_type().is_symlink() {
                    let canon = fs::canonicalize(&probe).map_err(|e| format!("无法解析路径：{}", e))?;
                    if !canon.starts_with(root_canon) {
                        return Err("路径越界：符号链接指向工作区之外".into());
                    }
                }
            }
        }
    }
    Ok(target)
}

/// v0.1.12 完全权限：把工作区相对路径或任意绝对路径解析为绝对路径，不限制在
/// 工作区内。路径的 `.chaos` / 内核文件写保护由 `protected_write_reason` 与
/// `command_touches_protected` 独立负责。
fn resolve_unrestricted(root_canon: &Path, raw: &str) -> Result<PathBuf, String> {
    let s = raw.trim().trim_matches('"').replace('\\', "/");
    if s.is_empty() {
        return Ok(root_canon.to_path_buf());
    }
    let root_clean = strip_verbatim_path(root_canon);
    let root_clean = root_clean.trim_end_matches('/');
    let looks_abs =
        s.starts_with('/') || s.starts_with("//") || (s.len() >= 2 && s.as_bytes()[1] == b':');
    let joined = if looks_abs {
        s
    } else {
        format!("{}/{}", root_clean, s)
    };
    let cleaned = logical_abs(&joined).unwrap_or(joined);
    let target = PathBuf::from(cleaned);
    if target.exists() {
        if let Ok(canon) = fs::canonicalize(&target) {
            return Ok(strip_verbatim(&canon));
        }
        return Ok(target);
    }
    // 目标尚不存在（新文件 / 新目录）：解析最近存在的祖先，再拼回缺失片段。
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut probe = target.clone();
    while !probe.exists() {
        let Some(name) = probe.file_name() else { break };
        missing.push(name.to_os_string());
        let Some(parent) = probe.parent() else { break };
        if parent == probe {
            break;
        }
        probe = parent.to_path_buf();
    }
    if probe.exists() {
        let mut base = fs::canonicalize(&probe)
            .map(|p| strip_verbatim(&p))
            .unwrap_or(probe);
        for part in missing.into_iter().rev() {
            base.push(part);
        }
        return Ok(base);
    }
    Ok(target)
}

/// Validates a relative path without requiring it to exist (used for rollback of deleted files).
pub fn safe_join(root_canon: &Path, rel: &str) -> Result<PathBuf, String> {
    let normalized = rel.trim().replace('\\', "/");
    if normalized.starts_with('/') {
        return Err("路径越界".into());
    }
    let mut p = root_canon.to_path_buf();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') || !Path::new(seg).components().all(|c| matches!(c, Component::Normal(_))) {
            return Err("路径越界".into());
        }
        p.push(seg);
    }
    Ok(p)
}

pub fn language_for_path(path: &str) -> String {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let lang = match ext.as_str() {
        "ts" | "mts" | "cts" | "tsx" => "typescript",
        "js" | "mjs" | "cjs" | "jsx" => "javascript",
        "json" | "jsonc" => "json",
        "css" | "scss" | "less" => "css",
        "html" | "htm" | "vue" => "html",
        "md" | "markdown" => "markdown",
        "rs" => "rust",
        "toml" | "ini" | "conf" => "ini",
        "yml" | "yaml" => "yaml",
        "py" => "python",
        "sh" | "bash" => "shell",
        "ps1" => "powershell",
        "sql" => "sql",
        "xml" | "svg" => "xml",
        "c" | "h" => "c",
        "cpp" | "cc" | "cxx" | "hpp" => "cpp",
        "go" => "go",
        "java" => "java",
        _ => "plaintext",
    };
    lang.to_string()
}
