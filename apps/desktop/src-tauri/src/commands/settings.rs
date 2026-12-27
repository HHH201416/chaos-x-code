//! Settings, audit log export and cache maintenance commands.

use tauri::State;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

#[tauri::command]
pub fn settings_get(state: State<AppState>) -> Result<AppSettings, String> {
    let conn = lock(&state.conn);
    let s = db::get_settings(&conn);
    crate::security::privacy::set_enabled(s.kernel_privacy);
    crate::security::paths::set_unrestricted(!s.workspace_restriction);
    Ok(s)
}

/// v0.1.10：设置页展示内核级隐私保护 / 内核防篡改保护（.chaos 根目录锁定）状态。
#[tauri::command]
pub fn kernel_protection_status(state: State<AppState>) -> Result<KernelProtectionStatus, String> {
    let _g = crate::security::tamper::guard();
    let conn = lock(&state.conn);
    let s = db::get_settings(&conn);
    let info = crate::security::tamper::inspect(std::path::Path::new(&state.paths.root));
    Ok(KernelProtectionStatus {
        privacy: s.kernel_privacy,
        anti_tamper: s.kernel_anti_tamper,
        locked: info.locked,
        root: info.root,
        detail: info.detail,
    })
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
    // v0.1.12: 完全权限同时解除工作区路径沙箱（workspace_restriction=false）；
    // 内核文件保护、.chaos 写保护、Mod 自修改边界与隐私 / 防篡改保护仍不可关闭。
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
    // v0.1.12：仅 Build / Goal + 完全权限时解除工作区沙箱；Ask / Plan 已强制 full_access=false。
    s.workspace_restriction = !s.full_access;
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
        let _guard = crate::security::tamper::guard();
        let conn = lock(&state.conn);
        let prev = db::get_settings(&conn);
        let root = std::path::PathBuf::from(&state.paths.root);
        db::save_settings(&conn, &s)?;
        // v0.1.10 内核防篡改保护：开启后锁定 .chaos 根目录，关闭后恢复权限继承与可写状态。
        let lock_res = if s.kernel_anti_tamper || prev.kernel_anti_tamper {
            if s.kernel_anti_tamper {
                crate::security::tamper::apply_lock(&root)
            } else {
                crate::security::tamper::remove_lock(&root)
            }
        } else {
            Ok(())
        };
        if let Err(e) = lock_res {
            // 回滚，避免界面状态与真实锁定状态不一致。
            let _ = db::save_settings(&conn, &prev);
            crate::security::privacy::set_enabled(prev.kernel_privacy);
            crate::security::paths::set_unrestricted(!prev.workspace_restriction);
            return Err(format!(
                "{}：{}",
                if s.kernel_anti_tamper { "开启内核防篡改保护失败" } else { "关闭内核防篡改保护失败" },
                e
            ));
        }
        crate::security::privacy::set_enabled(s.kernel_privacy);
        // v0.1.12：完全权限解除 / 恢复工作区沙箱，全局开关与前端审批策略同步。
        crate::security::paths::set_unrestricted(!s.workspace_restriction);
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "settings.update",
            None,
            Some(&format!(
                "mode={}/{} default={}/{} whitelist={} workbuddyConsent={} networkHealthCheck={} fullAccess={} workspaceRestriction={} selfModifyAutoApply={} kernelPrivacy={} kernelAntiTamper={}",
                s.chat_mode,
                s.approval_mode,
                s.default_provider,
                s.default_model,
                s.command_whitelist.len(),
                s.workbuddy_consent,
                s.network_health_check,
                s.full_access,
                s.workspace_restriction,
                s.self_modify_auto_apply,
                s.kernel_privacy,
                s.kernel_anti_tamper
            )),
            "ok",
        );
        if s.kernel_anti_tamper != prev.kernel_anti_tamper || s.kernel_privacy != prev.kernel_privacy {
            audit::audit(
                &conn,
                &state.paths,
                "user",
                "kernel.protection",
                Some(&state.paths.root),
                Some(&format!(
                    "kernelPrivacy={} kernelAntiTamper={} locked={}",
                    s.kernel_privacy,
                    s.kernel_anti_tamper,
                    crate::security::tamper::lock_intact(&root).is_ok()
                )),
                "ok",
            );
        }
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
