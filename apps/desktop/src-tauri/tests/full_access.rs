//! Chaos X Code v0.1.12 完全权限（解除工作区沙箱）行为测试。
//!
//! 验证三件事：
//! 1. 默认（未开启完全权限）：工作区沙箱强制生效，工作区外绝对路径、`../` 越界、
//!    工作区外 cwd 一律被拒绝或回退到工作区根。
//! 2. 完全权限：工作区外绝对路径、`../` 相对路径与工作区外 cwd 均可解析与读写，
//!    包括尚不存在的新文件（解析最近存在的祖先目录）。
//! 3. 完全权限仍保留的边界：任意位置的 `.chaos`、`kernel.lock.json` 与不可变内核
//!    文件写保护、涉及内核 / `.chaos` 的命令拦截仍然生效。

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use chaos_x_code_lib::db;
use chaos_x_code_lib::security::paths;
use chaos_x_code_lib::util::resolve_cwd;

static GLOBAL: Mutex<()> = Mutex::new(());

struct ResetUnrestricted;
impl Drop for ResetUnrestricted {
    fn drop(&mut self) {
        paths::set_unrestricted(false);
    }
}

struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup(tag: &str) -> (TempDir, PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!(
        "chaos-full-access-{}-{}",
        tag,
        uuid::Uuid::new_v4()
    ));
    let _ = fs::remove_dir_all(&base);
    let ws = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.txt"), b"outside-data").unwrap();
    (TempDir(base), ws, outside)
}

#[test]
fn restricted_mode_rejects_outside_paths_and_cwd() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    paths::set_unrestricted(false);
    let _reset = ResetUnrestricted;
    let (_tmp, ws, outside) = setup("restricted");
    let ws_canon = fs::canonicalize(&ws).unwrap();

    let outside_file = outside.join("secret.txt");
    let outside_str = outside_file.to_string_lossy().to_string();

    // 工作区外绝对路径被拒绝
    let err = paths::to_workspace_rel(&ws_canon, &outside_str).unwrap_err();
    assert!(err.contains("路径越界"), "unexpected: {err}");
    assert!(paths::resolve_in_workspace(&ws_canon, &outside_str).is_err());

    // ../ 越界被拒绝
    let err = paths::to_workspace_rel(&ws_canon, "../outside/secret.txt").unwrap_err();
    assert!(err.contains("路径越界"), "unexpected: {err}");
    assert!(paths::resolve_in_workspace(&ws_canon, "../outside/secret.txt").is_err());

    // 工作区外 cwd 回退到工作区根
    assert_eq!(resolve_cwd(&ws_canon, Some(&outside_str)), ws_canon);
    assert_eq!(resolve_cwd(&ws_canon, Some("../outside")), ws_canon);

    // 工作区内路径照常可用
    assert_eq!(paths::to_workspace_rel(&ws_canon, "src/main.ts").unwrap(), "src/main.ts");
    let inside = paths::resolve_in_workspace(&ws_canon, "src/new.txt").unwrap();
    assert!(inside.starts_with(&ws_canon));
}

#[test]
fn full_access_resolves_and_writes_outside_workspace() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let _reset = ResetUnrestricted;
    paths::set_unrestricted(true);
    let (_tmp, ws, outside) = setup("unrestricted");
    let ws_canon = fs::canonicalize(&ws).unwrap();
    let outside_canon = fs::canonicalize(&outside).unwrap();

    // 1) 工作区外绝对路径可读（to_workspace_rel 不再报越界）
    let secret = outside.join("secret.txt");
    let secret_str = secret.to_string_lossy().to_string();
    let rel = paths::to_workspace_rel(&ws_canon, &secret_str).unwrap();
    assert!(
        rel.to_ascii_lowercase().ends_with("/outside/secret.txt"),
        "unexpected rel: {rel}"
    );
    let resolved = paths::resolve_in_workspace(&ws_canon, &rel).unwrap();
    assert_eq!(
        fs::canonicalize(&resolved).unwrap(),
        fs::canonicalize(&secret).unwrap()
    );

    // 2) ../ 相对路径可解析到工作区之外
    let rel_dotdot = paths::to_workspace_rel(&ws_canon, "../outside/secret.txt").unwrap();
    assert_eq!(rel_dotdot, "../outside/secret.txt");
    let resolved = paths::resolve_in_workspace(&ws_canon, &rel_dotdot).unwrap();
    assert_eq!(
        fs::canonicalize(&resolved).unwrap(),
        fs::canonicalize(&secret).unwrap()
    );

    // 3) 工作区外新文件（不存在）可解析、可写
    let new_file = outside.join("nested").join("created.txt");
    let new_str = new_file.to_string_lossy().to_string();
    let rel_new = paths::to_workspace_rel(&ws_canon, &new_str).unwrap();
    let target = paths::resolve_in_workspace(&ws_canon, &rel_new).unwrap();
    assert!(!target.exists());
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(&target, b"written-outside").unwrap();
    assert_eq!(fs::read(&new_file).unwrap(), b"written-outside");

    // 4) 工作区外 cwd 被接受（绝对路径与相对 .. 路径）
    let cwd_abs = resolve_cwd(&ws_canon, Some(&outside.to_string_lossy()));
    assert_eq!(fs::canonicalize(&cwd_abs).unwrap(), outside_canon);
    let cwd_rel = resolve_cwd(&ws_canon, Some("../outside"));
    assert_eq!(fs::canonicalize(&cwd_rel).unwrap(), outside_canon);

    // 5) 关闭后立即恢复沙箱
    paths::set_unrestricted(false);
    assert!(paths::to_workspace_rel(&ws_canon, &secret_str).is_err());
    assert_eq!(resolve_cwd(&ws_canon, Some(&outside.to_string_lossy())), ws_canon);
}

#[test]
fn full_access_keeps_kernel_and_chaos_write_protection() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let _reset = ResetUnrestricted;
    paths::set_unrestricted(true);

    // .chaos：工作区外绝对路径 / 相对路径中的任意 .chaos 段均被拒绝写入
    assert!(paths::protected_write_reason("C:/Users/Andy/.chaos/config.json").is_some());
    assert!(paths::protected_write_reason("C:\\Users\\Andy\\.chaos\\mods\\x\\register.ts").is_some());
    assert!(paths::protected_write_reason("../.chaos/chaos.db").is_some());
    assert!(paths::protected_write_reason(".chaos/account.json").is_some());

    // 不可变内核文件：绝对路径与相对路径均受保护
    assert!(paths::protected_write_reason(
        "D:/project/chaos-x-code/apps/desktop/src-tauri/src/security/paths.rs"
    )
    .is_some());
    assert!(paths::protected_write_reason(
        "D:/project/chaos-x-code/apps/desktop/src-tauri/src/lib.rs"
    )
    .is_some());
    assert!(paths::protected_write_reason(
        "D:/project/chaos-x-code/apps/desktop/src/kernel/sandbox.ts"
    )
    .is_some());
    assert!(paths::protected_write_reason("D:/repo/kernel.lock.json").is_some());

    // 普通工作区外文件可写（无保护原因）
    assert!(paths::protected_write_reason("C:/Users/Andy/Documents/note.txt").is_none());
    assert!(paths::protected_write_reason("../outside/secret.txt").is_none());
    assert!(paths::protected_write_reason("src/main.ts").is_none());

    // 命令：涉及 .chaos / 内核目录仍被拒绝；普通工作区外目录可执行
    assert!(paths::command_touches_protected(
        "cmd /c echo x > C:\\Users\\Andy\\.chaos\\config.json"
    )
    .is_some());
    assert!(paths::command_touches_protected(
        "powershell Remove-Item D:\\project\\chaos-x-code\\apps\\desktop\\src\\kernel\\runtime.ts"
    )
    .is_some());
    assert!(paths::command_touches_protected("dir C:\\Windows").is_none());
    assert!(paths::command_touches_protected("node --version").is_none());
}

#[test]
fn settings_derive_workspace_restriction_from_full_access() {
    let _g = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "chaos-full-access-db-{}",
        uuid::Uuid::new_v4()
    )));
    fs::create_dir_all(&tmp.0).unwrap();
    let conn = db::open_db(&tmp.0.join("chaos.db")).unwrap();

    // 默认：非完全权限 → 沙箱启用
    let mut s = db::get_settings(&conn);
    assert!(!s.full_access);
    assert!(s.workspace_restriction);

    // Build + 完全权限 → 持久化 workspaceRestriction=false，读回解除沙箱
    s.chat_mode = "build".into();
    s.approval_mode = "full".into();
    s.full_access = true;
    s.workspace_restriction = false;
    db::save_settings(&conn, &s).unwrap();
    let loaded = db::get_settings(&conn);
    assert!(loaded.full_access);
    assert!(!loaded.workspace_restriction);

    // 关闭完全权限 → 读回强制恢复沙箱
    s.full_access = false;
    s.approval_mode = "approval".into();
    s.workspace_restriction = true;
    db::save_settings(&conn, &s).unwrap();
    let loaded = db::get_settings(&conn);
    assert!(!loaded.full_access);
    assert!(loaded.workspace_restriction);

    // 即使数据库里残留 workspaceRestriction=false：Ask / Plan 或未开完全权限也必须恢复沙箱
    db::save_settings(&conn, &s).unwrap();
    db::set_setting(&conn, "workspaceRestriction", "false").unwrap();
    let loaded = db::get_settings(&conn);
    assert!(loaded.workspace_restriction);
    db::set_setting(&conn, "workspaceRestriction", "false").unwrap();
    db::set_setting(&conn, "fullAccess", "true").unwrap();
    db::set_setting(&conn, "chatMode", "ask").unwrap();
    let loaded = db::get_settings(&conn);
    assert!(loaded.workspace_restriction, "Ask must keep sandbox even with fullAccess=true");
}
