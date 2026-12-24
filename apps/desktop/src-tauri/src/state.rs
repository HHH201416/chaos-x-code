//! Process-wide backend state: SQLite connection, `.chaos` paths, the active
//! workspace and cancellation flags for in-flight chat streams / commands.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::chaos_init::{compute_paths, init_chaos};
use crate::db::open_db;
use crate::models::{ChaosPaths, WorkspaceInfo};
use crate::security::paths;

/// Locks a mutex, recovering from poisoning so a single panic never bricks the app.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct AppState {
    pub conn: Mutex<Connection>,
    pub paths: ChaosPaths,
    pub workspace: Mutex<Option<WorkspaceInfo>>,
    /// requestId -> cancellation flag for `provider_chat_stream`.
    pub chats: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// execId -> cancellation flag for `run_command`.
    pub commands: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl AppState {
    pub fn new() -> Result<Self, String> {
        load_env_files();
        let paths = init_chaos()?;
        let conn = open_db(std::path::Path::new(&paths.database_file))?;
        Ok(Self {
            conn: Mutex::new(conn),
            paths,
            workspace: Mutex::new(None),
            chats: Mutex::new(HashMap::new()),
            commands: Mutex::new(HashMap::new()),
        })
    }

    /// Canonical root of the active workspace (all file tools are sandboxed to it).
    pub fn workspace_root(&self) -> Result<PathBuf, String> {
        let ws = lock(&self.workspace);
        let ws = ws.as_ref().ok_or_else(|| "请先选择工作区".to_string())?;
        paths::canonical_root(std::path::Path::new(&ws.path))
    }

    pub fn chain_paths(&self) -> ChaosPaths {
        compute_paths()
    }

    /// 用户级应用数据根目录（`%USERPROFILE%\.chaos`）。Mods 等应用级自修改
    /// 资产只写在这里，绝不写入工作区的 `.chaos`。
    pub fn app_root(&self) -> PathBuf {
        PathBuf::from(&self.paths.root)
    }
}

/// Loads `.env` from the current directory, the executable's directory and
/// their ancestors (development: repository root; production: install dir).
/// Existing environment variables always take precedence.
fn load_env_files() {
    let _ = dotenvy::dotenv();
    let mut bases: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        bases.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            bases.push(dir.to_path_buf());
        }
    }
    for base in bases {
        let mut cursor: Option<&std::path::Path> = Some(base.as_path());
        for _ in 0..5 {
            let Some(dir) = cursor else { break };
            let file = dir.join(".env");
            if file.is_file() {
                let _ = dotenvy::from_path(&file);
            }
            cursor = dir.parent();
        }
    }
}
