//! Settings, audit log export and cache maintenance commands.

use tauri::State;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

#[tauri::command]
pub fn settings_get(state: State<AppState>) -> Result<AppSettings, String> {
    let conn = lock(&state.conn);
    Ok(db::get_settings(&conn))
}

#[tauri::command]
pub fn settings_set(state: State<AppState>, args: SettingsSetArgs) -> Result<AppSettings, String> {
    let mut s = args.settings;
    s.chat_mode = match s.chat_mode.trim() {
        "ask" => "ask".to_string(),
        "build" => "build".to_string(),
        "plan" => "plan".to_string(),
        "goal" => "goal".to_string(),
        other => return Err(format!("无效的对话模式：{}", other)),
    };
    // Mode determines the effective approval policy:
    // Ask / Plan are strictly read-only; Build / Goal require approval for writes
    // & commands unless the user explicitly enables "完全权限" (full access).
    // Even in full access, the kernel file protection, workspace sandbox and
    // mod self-modification boundaries cannot be disabled.
    s.approval_mode = match s.chat_mode.as_str() {
        "ask" | "plan" => {
            s.full_access = false;
            "read-only".to_string()
        }
        _ => {
            if s.full_access {
                "full".to_string()
            } else {
                "approval".to_string()
            }
        }
    };
    s.workspace_restriction = true; // sandbox is always enforced
    let mut wl: Vec<String> = Vec::new();
    for w in s.command_whitelist {
        let w = w.trim().to_string();
        if !w.is_empty() && w.len() <= 200 && !wl.contains(&w) {
            wl.push(w);
        }
        if wl.len() >= 100 {
            break;
        }
    }
    s.command_whitelist = wl;
    s.default_provider = if s.default_provider.trim().is_empty() {
        "deepseek".to_string()
    } else {
        s.default_provider.trim().to_string()
    };
    s.default_model = s.default_model.trim().to_string();
    {
        let conn = lock(&state.conn);
        db::save_settings(&conn, &s)?;
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "settings.update",
            None,
            Some(&format!(
                "mode={}/{} default={}/{} whitelist={} workbuddyConsent={} networkHealthCheck={} fullAccess={} selfModifyAutoApply={}",
                s.chat_mode,
                s.approval_mode,
                s.default_provider,
                s.default_model,
                s.command_whitelist.len(),
                s.workbuddy_consent,
                s.network_health_check,
                s.full_access,
                s.self_modify_auto_apply
            )),
            "ok",
        );
        Ok(db::get_settings(&conn))
    }
}

#[tauri::command]
pub fn audit_list(state: State<AppState>, args: AuditListArgs) -> Result<Vec<AuditLog>, String> {
    let limit = args.limit.unwrap_or(50).clamp(1, 500);
    let conn = lock(&state.conn);
    audit::list_audit(&conn, limit)
}

#[tauri::command]
pub fn logs_export(state: State<AppState>) -> Result<String, String> {
    let path = audit::export_logs(&state.paths)?;
    let conn = lock(&state.conn);
    audit::audit(&conn, &state.paths, "user", "logs.export", Some(&path), None, "ok");
    Ok(path)
}

#[tauri::command]
pub fn cache_clear(state: State<AppState>) -> Result<u64, String> {
    let bytes = audit::clear_cache(&state.paths)?;
    let conn = lock(&state.conn);
    audit::audit(
        &conn,
        &state.paths,
        "user",
        "cache.clear",
        Some(&state.paths.cache_dir),
        Some(&format!("freed_bytes={}", bytes)),
        "ok",
    );
    Ok(bytes)
}
