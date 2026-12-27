//! Shared text helpers (path normalization, diff stats, workspace-relative cwd).

use std::path::{Path, PathBuf};

/// Normalizes a workspace-relative path supplied by the frontend or the model:
/// trims whitespace, converts backslashes to forward slashes and strips
/// leading/trailing slashes.
pub fn normalize_rel(raw: &str) -> String {
    raw.trim().replace('\\', "/").trim_matches('/').trim().to_string()
}

/// Character-count truncation with an ellipsis (shared helper).
pub fn truncate(s: &str, max: usize) -> String {
    crate::security::audit::truncate_chars(s, max)
}

/// Line-based additions/deletions between two texts.
pub fn diff_stats(before: &str, after: &str) -> (i64, i64) {
    if before == after {
        return (0, 0);
    }
    use similar::{ChangeTag, TextDiff};
    let diff = TextDiff::from_lines(before, after);
    let mut add = 0i64;
    let mut del = 0i64;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => add += 1,
            ChangeTag::Delete => del += 1,
            ChangeTag::Equal => {}
        }
    }
    (add, del)
}

/// Resolves a working directory argument (relative to the workspace or an
/// absolute path). In the default sandboxed mode anything outside the workspace
/// falls back to root; with "完全权限" (v0.1.12) the workspace sandbox is lifted
/// and any existing directory is accepted.
pub fn resolve_cwd(root: &Path, raw: Option<&str>) -> PathBuf {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return root.to_path_buf();
    };
    let as_path = Path::new(raw);
    let candidate: Option<PathBuf> = if as_path.is_absolute() {
        std::fs::canonicalize(as_path).ok()
    } else {
        let rel = normalize_rel(raw);
        if rel.is_empty() {
            return root.to_path_buf();
        }
        crate::security::paths::resolve_in_workspace(root, &rel).ok()
    };
    match candidate {
        Some(p)
            if p.is_dir()
                && (crate::security::paths::unrestricted() || p.starts_with(root)) =>
        {
            p
        }
        _ => root.to_path_buf(),
    }
}
