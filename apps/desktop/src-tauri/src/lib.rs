//! Chaos X Code backend crate: `.chaos` bootstrap, SQLite persistence, encrypted
//! vault, workspace sandbox, provider proxy, agent tools and shell execution.

pub mod chaos_init;
pub mod commands;
pub mod db;
pub mod models;
pub mod providers;
pub mod security;
pub mod state;
pub mod util;

use tauri::Manager;

use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = AppState::new().expect("初始化 Chaos X Code 失败：无法创建 .chaos 或打开数据库");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(|app| {
            // Keep a typed handle so the window can be focused after launch.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title("Chaos X Code");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // workspace / chaos
            commands::workspace::app_info,
            commands::workspace::chaos_init,
            commands::workspace::chaos_get_paths,
            commands::workspace::chaos_open_dir,
            commands::workspace::workspace_list,
            commands::workspace::workspace_open,
            commands::workspace::list_directory,
            commands::workspace::read_file,
            commands::workspace::search_code,
            // providers / vault
            commands::providers::provider_list,
            commands::providers::provider_models,
            commands::providers::provider_health,
            commands::providers::provider_update,
            commands::providers::provider_chat_stream,
            commands::providers::provider_cancel,
            commands::providers::vault_status,
            commands::providers::vault_set,
            commands::providers::vault_delete,
            // threads / messages
            commands::threads::thread_list,
            commands::threads::thread_create,
            commands::threads::thread_update,
            commands::threads::thread_delete,
            commands::threads::message_list,
            commands::threads::message_append,
            commands::threads::message_update,
            commands::threads::message_delete_from,
            // agent tools / approvals / checkpoints
            commands::agent::tool_preview,
            commands::agent::tool_execute,
            commands::agent::approval_list,
            commands::agent::approval_decide,
            commands::agent::checkpoint_list,
            commands::agent::rollback,
            // terminal
            commands::terminal::run_command,
            commands::terminal::command_cancel,
            // git
            commands::vcs::git_status,
            commands::vcs::git_diff,
            // tasks
            commands::tasks::task_create,
            commands::tasks::task_update,
            commands::tasks::task_list,
            commands::tasks::task_cancel,
            // settings / maintenance
            commands::settings::settings_get,
            commands::settings::settings_set,
            commands::settings::audit_list,
            commands::settings::logs_export,
            commands::settings::cache_clear,
            // updates (GitHub Releases)
            commands::update::update_check,
            commands::update::update_open,
            commands::update::update_install,
        ])
        .run(tauri::generate_context!())
        .expect("Chaos X Code 运行时错误");
}
