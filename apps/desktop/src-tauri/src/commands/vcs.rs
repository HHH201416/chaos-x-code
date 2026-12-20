//! Git status / diff collection shared by the `git_*` commands and agent tools.

use std::path::Path;
use std::process::Command;

use tauri::State;

use crate::models::{GitDiffArgs, GitFile, GitStatus};
use crate::state::AppState;
use crate::util::normalize_rel;

/// Runs `git -C <root> <args...>` without spawning a console window.
pub fn run_git(root: &Path, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root);
    for a in args {
        cmd.arg(a);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("无法执行 git（请确认已安装 Git 并在 PATH 中）：{}", e))?;
    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

pub fn git_status_collect(root: &Path) -> GitStatus {
    match run_git(root, &["status", "--porcelain=v1", "-b"]) {
        Err(e) => GitStatus {
            is_repo: false,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            files: Vec::new(),
            error: Some(e),
        },
        Ok((ok, stdout, stderr)) => {
            if !ok && stdout.trim().is_empty() {
                let msg = if stderr.trim().is_empty() {
                    "当前工作区不是 Git 仓库".to_string()
                } else {
                    stderr.trim().to_string()
                };
                return GitStatus {
                    is_repo: false,
                    branch: String::new(),
                    ahead: 0,
                    behind: 0,
                    files: Vec::new(),
                    error: Some(msg),
                };
            }
            let mut branch = String::new();
            let mut ahead = 0i64;
            let mut behind = 0i64;
            let mut files: Vec<GitFile> = Vec::new();
            for line in stdout.lines() {
                if let Some(rest) = line.strip_prefix("## ") {
                    let rest = rest.trim();
                    if let Some(b) = rest.strip_prefix("No commits yet on ") {
                        branch = b.trim().to_string();
                        continue;
                    }
                    if rest.starts_with("HEAD (no branch)") {
                        branch = "HEAD".to_string();
                        continue;
                    }
                    let name_part = rest.split("...").next().unwrap_or(rest).trim();
                    branch = name_part.to_string();
                    if let Some(start) = rest.find('[') {
                        let end = rest.rfind(']').unwrap_or(rest.len());
                        if end > start {
                            let meta = &rest[start + 1..end];
                            for part in meta.split(',') {
                                let p = part.trim();
                                if let Some(n) = p.strip_prefix("ahead ") {
                                    ahead = n.trim().parse().unwrap_or(0);
                                } else if let Some(n) = p.strip_prefix("behind ") {
                                    behind = n.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                    continue;
                }
                let bytes = line.as_bytes();
                if bytes.len() < 4 {
                    continue;
                }
                let x = bytes[0] as char;
                let y = bytes[1] as char;
                let raw_path = line.get(3..).unwrap_or("").trim();
                let path = match raw_path.split_once(" -> ") {
                    Some((_, newp)) => newp.trim(),
                    None => raw_path,
                };
                let path = path.trim_matches('"').replace("\\", "/");
                if path.is_empty() {
                    continue;
                }
                let staged = x != ' ' && x != '?';
                let status = if x == '?' && y == '?' {
                    "?".to_string()
                } else {
                    format!("{}{}", x, y).trim().to_string()
                };
                files.push(GitFile { path, status, staged });
            }
            GitStatus {
                is_repo: true,
                branch: if branch.is_empty() { "HEAD".into() } else { branch },
                ahead,
                behind,
                files,
                error: None,
            }
        }
    }
}

pub fn git_diff_collect(root: &Path, rel: Option<&str>) -> Result<String, String> {
    let inside = run_git(root, &["rev-parse", "--is-inside-work-tree"])?;
    if !inside.0 || inside.1.trim() != "true" {
        let msg = if inside.2.trim().is_empty() {
            "当前工作区不是 Git 仓库".to_string()
        } else {
            inside.2.trim().to_string()
        };
        return Err(msg);
    }
    let rel = rel.map(normalize_rel).filter(|s| !s.is_empty());
    let mut args: Vec<&str> = vec!["diff", "HEAD"];
    if let Some(p) = rel.as_deref() {
        args.push("--");
        args.push(p);
    }
    let (ok, out, _err) = run_git(root, &args)?;
    if ok {
        return Ok(out);
    }
    // Repositories without any commit yet: fall back to the working-tree diff.
    let mut fallback: Vec<&str> = vec!["diff"];
    if let Some(p) = rel.as_deref() {
        fallback.push("--");
        fallback.push(p);
    }
    let (ok2, out2, err2) = run_git(root, &fallback)?;
    if ok2 {
        Ok(out2)
    } else {
        Err(format!("git diff 失败：{}", err2.trim()))
    }
}

#[tauri::command]
pub fn git_status(state: State<AppState>) -> Result<GitStatus, String> {
    let root = state.workspace_root()?;
    Ok(git_status_collect(&root))
}

#[tauri::command]
pub fn git_diff(state: State<AppState>, args: GitDiffArgs) -> Result<String, String> {
    let root = state.workspace_root()?;
    git_diff_collect(&root, args.path.as_deref())
}
