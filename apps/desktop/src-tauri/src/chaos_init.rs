//! Global and project-level `.chaos` configuration bootstrap.

use chrono::Utc;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

use crate::models::{AppSettings, ChaosPaths};

pub const IGNORE_PATTERNS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".chaos",
    ".env",
    ".DS_Store",
];

pub fn compute_paths() -> ChaosPaths {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let root = home.join(".chaos");
    let s = |p: PathBuf| p.to_string_lossy().to_string();
    ChaosPaths {
        config_file: s(root.join("config.json")),
        providers_file: s(root.join("providers.json")),
        projects_file: s(root.join("projects.json")),
        logs_dir: s(root.join("logs")),
        cache_dir: s(root.join("cache")),
        vault_dir: s(root.join("vault")),
        themes_dir: s(root.join("themes")),
        sessions_dir: s(root.join("sessions")),
        database_file: s(root.join("chaos.db")),
        account_file: s(root.join("account.json")),
        sync_state_file: s(root.join("sync_state.json")),
        outbox_dir: s(root.join("outbox")),
        root: s(root),
        created: false,
    }
}

fn write_json_pretty(path: &Path, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(path, text).map_err(|e| format!("写入 {} 失败：{}", path.display(), e))
}

/// Creates `%USERPROFILE%\.chaos` with all sub-directories and default JSON files.
/// Returns paths with `created = true` when the config was created by this call.
pub fn init_chaos() -> Result<ChaosPaths, String> {
    let mut paths = compute_paths();
    let root = PathBuf::from(&paths.root);
    let existed = root.exists();
    let sync_dir = root.join("sync");
    for dir in [
        &paths.root,
        &paths.logs_dir,
        &paths.cache_dir,
        &paths.vault_dir,
        &paths.themes_dir,
        &paths.sessions_dir,
        &paths.outbox_dir,
    ] {
        fs::create_dir_all(dir).map_err(|e| format!("创建目录 {} 失败：{}", dir, e))?;
    }
    fs::create_dir_all(&sync_dir).map_err(|e| format!("创建同步目录失败：{}", e))?;

    let config_file = PathBuf::from(&paths.config_file);
    let mut created_config = false;
    if !config_file.exists() {
        let cfg = json!({
            "schemaVersion": 1,
            "app": "Chaos X Code",
            "version": env!("CARGO_PKG_VERSION"),
            "theme": "dark",
            "defaultProvider": "deepseek",
            "defaultModel": "deepseek-chat",
            "telemetry": false,
            "createdAt": Utc::now().to_rfc3339(),
        });
        write_json_pretty(&config_file, &cfg)?;
        created_config = true;
    }

    let providers_file = PathBuf::from(&paths.providers_file);
    if !providers_file.exists() {
        let providers = json!({
            "schemaVersion": 1,
            "providers": [
                { "id": "deepseek", "enabled": true, "credentialRef": "vault://deepseek" },
                { "id": "codex", "enabled": false, "credentialRef": "vault://codex" },
                { "id": "dsh", "enabled": false, "credentialRef": "vault://dsh" },
                { "id": "workbuddy", "enabled": false, "credentialRef": "vault://workbuddy" }
            ]
        });
        write_json_pretty(&providers_file, &providers)?;
    }

    let projects_file = PathBuf::from(&paths.projects_file);
    if !projects_file.exists() {
        write_json_pretty(&projects_file, &json!({ "schemaVersion": 1, "projects": [] }))?;
    }

    // v0.1.4: account + sync state + local cloud-sync mirror directory.
    let account_file = PathBuf::from(&paths.account_file);
    if !account_file.exists() {
        write_json_pretty(
            &account_file,
            &json!({
                "schemaVersion": 1,
                "account": null,
                "syncDir": sync_dir.to_string_lossy().to_string(),
                "syncEndpoint": ""
            }),
        )?;
    }
    let sync_state_file = PathBuf::from(&paths.sync_state_file);
    if !sync_state_file.exists() {
        let snapshot = sync_dir.join("snapshot.json");
        write_json_pretty(
            &sync_state_file,
            &json!({
                "schemaVersion": 1,
                "status": "idle",
                "lastSyncAt": null,
                "lastResult": null,
                "revision": 0,
                "syncedCounts": {},
                "snapshotPath": snapshot.to_string_lossy().to_string()
            }),
        )?;
    }

    paths.created = created_config || !existed;
    Ok(paths)
}

/// Creates `<workspace>/.chaos/project.json` and ensures `.chaos/` is git-ignored.
/// Returns true when project.json was newly created.
pub fn ensure_project_chaos(root: &Path, name: &str, settings: &AppSettings) -> Result<bool, String> {
    let chaos_dir = root.join(".chaos");
    fs::create_dir_all(&chaos_dir).map_err(|e| format!("创建项目 .chaos 目录失败：{}", e))?;
    let project_file = chaos_dir.join("project.json");
    let mut created = false;
    if !project_file.exists() {
        let content = json!({
            "schemaVersion": 1,
            "projectId": uuid::Uuid::new_v4().to_string(),
            "name": name,
            "createdAt": Utc::now().to_rfc3339(),
            "defaultProvider": settings.default_provider,
            "defaultModel": settings.default_model,
            "ignorePatterns": IGNORE_PATTERNS,
        });
        write_json_pretty(&project_file, &content)?;
        created = true;
    }
    // Keep project `.chaos` out of git without disturbing existing ignore rules.
    let gitignore = root.join(".gitignore");
    let existing = fs::read_to_string(&gitignore).unwrap_or_default();
    let has_entry = existing.lines().any(|l| {
        let t = l.trim();
        t == ".chaos" || t == ".chaos/" || t == "/.chaos" || t == "/.chaos/"
    });
    if !has_entry {
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        if !next.is_empty() {
            next.push('\n');
        }
        next.push_str("# Chaos X Code private project data\n.chaos/\n");
        fs::write(&gitignore, next).map_err(|e| format!("更新 .gitignore 失败：{}", e))?;
    }
    Ok(created)
}

/// Opens a `.chaos` sub-directory (or its parent) with the system file manager.
pub fn open_dir(paths: &ChaosPaths, which: &str) -> Result<(), String> {
    let target = match which {
        "root" => PathBuf::from(&paths.root),
        "logs" => PathBuf::from(&paths.logs_dir),
        "vault" => PathBuf::from(&paths.vault_dir),
        "cache" => PathBuf::from(&paths.cache_dir),
        "sessions" => PathBuf::from(&paths.sessions_dir),
        "themes" => PathBuf::from(&paths.themes_dir),
        other => {
            let p = PathBuf::from(other);
            if p.exists() {
                p
            } else {
                PathBuf::from(&paths.root)
            }
        }
    };
    fs::create_dir_all(&target).map_err(|e| format!("无法创建目录：{}", e))?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器：{}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&target).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(&target).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}
