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

use tauri::{Emitter, Manager};

use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = AppState::new().expect("初始化 Chaos X Code 失败：无法创建 .chaos 或打开数据库");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(commands::update::UpdaterState::default())
        .manage(state)
        .setup(|app| {
            // Keep a typed handle so the window can be focused after launch.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title("Chaos X Code");
            }
            // v0.1.6：后台自动云同步（5 秒防抖 + 离线队列 + 指数退避）。
            commands::cloud::spawn_auto_sync(app.handle().clone());
            // v0.1.10：内核级隐私保护 / 内核防篡改保护（.chaos 根目录锁定）+ 3 秒看门狗。
            {
                let st = app.state::<AppState>();
                let s0 = {
                    let conn = crate::state::lock(&st.conn);
                    crate::db::get_settings(&conn)
                };
                crate::security::privacy::set_enabled(s0.kernel_privacy);
                if s0.kernel_anti_tamper {
                    let root = std::path::PathBuf::from(&st.paths.root);
                    let _ = crate::security::tamper::apply_lock(&root);
                }
            }
            let watch = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(3));
                let st = watch.state::<AppState>();
                let _g = crate::security::tamper::guard();
                let (enabled, privacy) = {
                    let conn = crate::state::lock(&st.conn);
                    let s = crate::db::get_settings(&conn);
                    (s.kernel_anti_tamper, s.kernel_privacy)
                };
                crate::security::privacy::set_enabled(privacy);
                if !enabled {
                    continue;
                }
                let root = std::path::PathBuf::from(&st.paths.root);
                if let Err(reason) = crate::security::tamper::lock_intact(&root) {
                    let restored = crate::security::tamper::apply_lock(&root);
                    let _ = watch.emit(
                        "kernel://protection",
                        serde_json::json!({
                            "restored": restored.is_ok(),
                            "reason": reason,
                            "detail": restored.err().unwrap_or_default(),
                        }),
                    );
                }
            });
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
            commands::agent::tool_call_list,
            commands::agent::approval_decide,
            commands::agent::checkpoint_list,
            commands::agent::rollback,
            commands::agent::plan_get,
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
            // updates (Tauri updater plugin + latest.json)
            commands::update::update_check,
            commands::update::update_download,
            commands::update::update_install,
            commands::update::update_relaunch,
            commands::update::update_open,
            // v0.1.4: todos / knowledge / automations
            commands::features::todo_list,
            commands::features::todo_create,
            commands::features::todo_update,
            commands::features::todo_delete,
            commands::features::knowledge_list,
            commands::features::knowledge_save,
            commands::features::knowledge_delete,
            commands::features::automation_list,
            commands::features::automation_save,
            commands::features::automation_delete,
            commands::features::automation_mark_run,
            // mods runtime + immutable kernel lock (v0.1.5)
            commands::mods::mod_list,
            commands::mods::mod_read,
            commands::mods::mod_validate,
            commands::mods::mod_save,
            commands::mods::create_mod_dir,
            commands::mods::mod_delete,
            commands::mods::mod_set_enabled,
            commands::mods::mod_record_failure,
            commands::mods::mod_record_success,
            commands::mods::mod_reset_circuit,
            commands::mods::mod_log,
            commands::mods::mod_logs,
            commands::mods::mod_history,
            commands::mods::mod_rollback,
            commands::mods::kernel_verify,
            commands::settings::kernel_protection_status,
            // 真实云同步（v0.1.6：华为云 chaos-x-server @ 113.44.38.81:3100）
            commands::cloud::cloud_health,
            commands::cloud::account_get,
            commands::cloud::account_register,
            commands::cloud::account_login,
            commands::cloud::account_logout,
            commands::cloud::cloud_me,
            commands::cloud::cloud_refresh,
            commands::cloud::cloud_register_device,
            commands::cloud::cloud_devices,
            commands::cloud::cloud_device_remove,
            commands::cloud::sync_status,
            commands::cloud::sync_now,
            commands::cloud::cloud_resolve,
            commands::cloud::cloud_delete_account,
            commands::cloud::cloud_export,
        ])
        .run(tauri::generate_context!())
        .expect("Chaos X Code 运行时错误");
}
