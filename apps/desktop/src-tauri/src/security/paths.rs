//! Workspace sandboxing helpers: every path must stay inside the active workspace.

use std::fs;
use std::path::{Component, Path, PathBuf};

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

/// Normalizes a user/agent supplied relative path and rejects any escape attempt
/// (`..`, absolute paths, drive prefixes and symlinks pointing outside the workspace).
pub fn resolve_in_workspace(root_canon: &Path, rel: &str) -> Result<PathBuf, String> {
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
