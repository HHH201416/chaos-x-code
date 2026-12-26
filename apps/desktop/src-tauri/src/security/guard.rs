//! v0.1.11 内核强制保护模式：持续监控「安装目录」与「数据目录（`%USERPROFILE%\.chaos`）」。
//!
//! 监控规则（始终开启，不依赖任何设置开关）：
//! - **安装目录**（可执行文件所在目录）：启动时记录 `chaos-x-code.exe`、`WebView2Loader.dll`、
//!   `LICENSE.txt`、`icon.ico`、`uninstall.exe` 等存在文件的 SHA-256 基线；运行期间任一文件
//!   被删除、被编辑 / 替换，或安装目录缺失，立即判定为篡改。
//! - **数据目录**（`%USERPROFILE%\.chaos`）：启动时记录 `config.json` / `providers.json` /
//!   `projects.json` / `account.json` / `sync_state.json` 与 vault 文件的 SHA-256 基线，以及
//!   `vault / logs / cache / themes / sessions / outbox / sync / cloud` 等子目录；
//!   `chaos.db` 单独做文件头、核心表结构与 `PRAGMA quick_check` 完整性校验。
//!   应用自身写入 vault 后会调用 [`refresh_data_baseline`] 刷新数据基线，不会误报。
//!
//! 一旦检测到任何删除 / 编辑，立即进入「内核强制保护模式」并锁存（latch）：
//! 后台看门狗取消所有在途请求与命令、云端自动同步停止、前端收到
//! `kernel://force-lock` 事件后立即渲染全局锁定页面（与内核完整性校验失败页同款），
//! 所有界面操作被冻结。只有用户在锁定页点击「重新校验」且按基线复查全部通过，
//! 或者退出 / 重启应用，才会退出强制保护模式。

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::commands::mods::sha256_hex;
use crate::models::{ForceLockStatus, KernelTamper};

/// 安装目录中需要持续监控的文件（存在才纳入基线，开发构建时自动跳过未安装的文件）。
const INSTALL_WATCH_FILES: &[&str] = &[
    "chaos-x-code.exe",
    "WebView2Loader.dll",
    "LICENSE.txt",
    "icon.ico",
    "uninstall.exe",
];

/// 数据目录中由应用初始化创建、运行期间不再改写的 JSON 文件（纳入哈希基线）。
const DATA_WATCH_FILES: &[&str] = &[
    "config.json",
    "providers.json",
    "projects.json",
    "account.json",
    "sync_state.json",
];

/// 数据目录中要求始终存在的子目录（启动时存在的才纳入基线）。
const DATA_WATCH_DIRS: &[&str] = &["vault", "logs", "cache", "themes", "sessions", "outbox", "sync", "cloud"];

/// 核心数据库必须存在的表（缺失说明数据库被替换或结构被破坏）。
const DB_REQUIRED_TABLES: &[&str] = &[
    "settings",
    "providers",
    "projects",
    "threads",
    "messages",
    "tool_calls",
    "todos",
    "plans",
    "tasks",
    "knowledge_notes",
    "automations",
    "sync_outbox",
];

const FORCE_DETAIL: &str = "检测到内核被篡改，已进入内核强制保护模式：安装目录或数据目录的文件被删除 / 编辑，所有操作已冻结。请恢复被修改或删除的文件后点击「重新校验」，或退出应用。";

#[derive(Clone, Default)]
struct Baseline {
    install_dir: PathBuf,
    install_files: BTreeMap<PathBuf, String>,
    data_root: PathBuf,
    data_files: BTreeMap<PathBuf, String>,
    data_dirs: Vec<PathBuf>,
}

struct GuardState {
    baseline: Option<Baseline>,
    triggered_at: Option<String>,
    violations: Vec<KernelTamper>,
}

fn gs() -> &'static Mutex<GuardState> {
    static S: OnceLock<Mutex<GuardState>> = OnceLock::new();
    S.get_or_init(|| {
        Mutex::new(GuardState {
            baseline: None,
            triggered_at: None,
            violations: Vec::new(),
        })
    })
}

fn lock_state() -> MutexGuard<'static, GuardState> {
    gs().lock().unwrap_or_else(|e| e.into_inner())
}

fn sha(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|b| sha256_hex(&b))
}

fn snapshot_install(install_dir: &Path) -> (PathBuf, BTreeMap<PathBuf, String>) {
    let mut files = BTreeMap::new();
    for name in INSTALL_WATCH_FILES {
        let p = install_dir.join(name);
        if p.is_file() {
            if let Some(h) = sha(&p) {
                files.insert(p, h);
            }
        }
    }
    (install_dir.to_path_buf(), files)
}

fn snapshot_data(data_root: &Path) -> (BTreeMap<PathBuf, String>, Vec<PathBuf>) {
    let mut files = BTreeMap::new();
    for name in DATA_WATCH_FILES {
        let p = data_root.join(name);
        if p.is_file() {
            if let Some(h) = sha(&p) {
                files.insert(p, h);
            }
        }
    }
    // vault 目录内的文件（主密钥 / 加密密钥库）由应用写入后刷新基线。
    let vault = data_root.join("vault");
    if let Ok(rd) = fs::read_dir(&vault) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_file() {
                if let Some(h) = sha(&p) {
                    files.insert(p, h);
                }
            }
        }
    }
    let mut dirs = Vec::new();
    for name in DATA_WATCH_DIRS {
        let p = data_root.join(name);
        if p.is_dir() {
            dirs.push(p);
        }
    }
    (files, dirs)
}

fn snapshot(install_dir: &Path, data_root: &Path) -> Baseline {
    let (install_dir, install_files) = snapshot_install(install_dir);
    let (data_files, data_dirs) = snapshot_data(data_root);
    Baseline {
        install_dir,
        install_files,
        data_root: data_root.to_path_buf(),
        data_files,
        data_dirs,
    }
}

fn violation(
    path: impl Into<String>,
    expected: impl Into<String>,
    actual: impl Into<String>,
    reason: impl Into<String>,
) -> KernelTamper {
    KernelTamper {
        path: path.into(),
        expected: expected.into(),
        actual: actual.into(),
        reason: reason.into(),
    }
}

/// 数据库被其它连接短暂占用（locked / busy）属于瞬态，不当作篡改。
fn is_transient(msg: &str) -> bool {
    let l = msg.to_lowercase();
    l.contains("locked") || l.contains("busy")
}

fn check_db(root: &Path, deep: bool, out: &mut Vec<KernelTamper>) {
    let db = root.join("chaos.db");
    let db_s = db.to_string_lossy().to_string();
    match fs::metadata(&db) {
        Ok(m) if m.is_file() => {}
        _ => {
            out.push(violation(
                &db_s,
                "SQLite 数据库文件",
                "缺失",
                "数据目录核心数据库 chaos.db 已被删除",
            ));
            return;
        }
    }
    // 1) SQLite 文件头（16 字节魔数）
    let header_ok = fs::File::open(&db)
        .and_then(|mut f| {
            let mut buf = [0u8; 16];
            f.read_exact(&mut buf)?;
            Ok(buf == *b"SQLite format 3\0")
        })
        .unwrap_or(false);
    if !header_ok {
        out.push(violation(
            &db_s,
            "SQLite format 3",
            "-",
            "数据库文件头无效：chaos.db 已被编辑、损坏或替换",
        ));
        return;
    }
    // 2) 只读连接检查核心表结构，避免干扰主连接
    let conn = match Connection::open_with_flags(
        &db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(e) => {
            if is_transient(&e.to_string()) {
                return;
            }
            // 只读连接在极端情况下失败时，退回可读写只读查询（不执行任何写入）。
            match Connection::open_with_flags(
                &db,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                Ok(c) => c,
                Err(e2) => {
                    if is_transient(&e2.to_string()) {
                        return;
                    }
                    out.push(violation(
                        &db_s,
                        "可读取",
                        "打开失败",
                        format!("数据库文件无法读取（可能已被替换或锁定）：{}", e2),
                    ));
                    return;
                }
            }
        }
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let mut tables: BTreeSet<String> = BTreeSet::new();
    let listed = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .and_then(|mut st| {
            let rows = st.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()
        });
    match listed {
        Ok(list) => tables.extend(list),
        Err(e) => {
            if is_transient(&e.to_string()) {
                return;
            }
            out.push(violation(
                &db_s,
                "可查询",
                "失败",
                format!("数据库结构无法读取：{}", e),
            ));
            return;
        }
    }
    let missing: Vec<&str> = DB_REQUIRED_TABLES
        .iter()
        .copied()
        .filter(|t| !tables.contains(*t))
        .collect();
    if !missing.is_empty() {
        out.push(violation(
            &db_s,
            format!("核心数据表 {}", DB_REQUIRED_TABLES.len()),
            format!("缺少 {}", missing.join(", ")),
            "数据库结构已被篡改（缺少核心数据表）",
        ));
        return;
    }
    // 3) 深度校验：PRAGMA quick_check（快速但能发现被改写的页）
    if deep {
        match conn.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)) {
            Ok(v) if v.eq_ignore_ascii_case("ok") => {}
            Ok(v) => out.push(violation(
                &db_s,
                "ok",
                v.clone(),
                format!("数据库完整性校验失败（可能已被编辑或损坏）：{}", v),
            )),
            Err(e) => {
                if !is_transient(&e.to_string()) {
                    out.push(violation(
                        &db_s,
                        "ok",
                        "-",
                        format!("数据库完整性校验无法完成：{}", e),
                    ));
                }
            }
        }
    }
}

/// 按基线检查当前状态，返回全部违规项。
fn check_baseline(b: &Baseline, deep: bool) -> Vec<KernelTamper> {
    let mut out = Vec::new();

    // ---------- 安装目录 ----------
    if !b.install_dir.is_dir() {
        out.push(violation(
            b.install_dir.to_string_lossy().to_string(),
            "安装目录存在",
            "已删除或不可访问",
            "安装目录已被删除或移动",
        ));
    } else {
        for (p, expected) in &b.install_files {
            match sha(p) {
                Some(actual) if actual.eq_ignore_ascii_case(expected) => {}
                Some(actual) => out.push(violation(
                    p.to_string_lossy().to_string(),
                    expected.clone(),
                    actual,
                    "安装目录文件被编辑或替换（哈希与启动基线不一致）",
                )),
                None => out.push(violation(
                    p.to_string_lossy().to_string(),
                    expected.clone(),
                    "-",
                    "安装目录文件已被删除或无法读取",
                )),
            }
        }
    }

    // ---------- 数据目录 ----------
    if !b.data_root.is_dir() {
        out.push(violation(
            b.data_root.to_string_lossy().to_string(),
            "数据目录存在",
            "已删除或不可访问",
            "数据目录 %USERPROFILE%\\.chaos 已被删除或移动",
        ));
        return out;
    }
    for d in &b.data_dirs {
        if !d.is_dir() {
            out.push(violation(
                d.to_string_lossy().to_string(),
                "目录存在",
                "已删除",
                "数据目录子目录已被删除",
            ));
        }
    }
    for (p, expected) in &b.data_files {
        match sha(p) {
            Some(actual) if actual.eq_ignore_ascii_case(expected) => {}
            Some(actual) => out.push(violation(
                p.to_string_lossy().to_string(),
                expected.clone(),
                actual,
                "数据目录文件被编辑（哈希与启动基线不一致）",
            )),
            None => out.push(violation(
                p.to_string_lossy().to_string(),
                expected.clone(),
                "-",
                "数据目录文件已被删除或无法读取",
            )),
        }
    }
    check_db(&b.data_root, deep, &mut out);
    out
}

/// 初始化监控基线（应用启动时调用一次）。`data_root` 为 `%USERPROFILE%\.chaos`。
pub fn init(data_root: &Path) {
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_default();
    init_with(&install_dir, data_root);
}

fn init_with(install_dir: &Path, data_root: &Path) {
    let mut st = lock_state();
    st.baseline = Some(snapshot(install_dir, data_root));
    st.triggered_at = None;
    st.violations.clear();
}

/// 应用自身写入 vault 后刷新数据目录基线（不解除已锁存的强制保护状态）。
pub fn refresh_data_baseline() {
    let mut st = lock_state();
    let Some(b) = st.baseline.as_mut() else {
        return;
    };
    let (files, dirs) = snapshot_data(&b.data_root);
    b.data_files = files;
    b.data_dirs = dirs;
}

/// 强制保护模式是否已激活（看门狗与命令入口据此冻结所有操作）。
pub fn active() -> bool {
    lock_state().triggered_at.is_some()
}

/// 当前状态快照，供 `kernel_force_status` 命令与前端事件使用。
pub fn status() -> ForceLockStatus {
    let st = lock_state();
    if let Some(at) = &st.triggered_at {
        ForceLockStatus {
            active: true,
            triggered_at: Some(at.clone()),
            violations: st.violations.clone(),
            detail: FORCE_DETAIL.to_string(),
        }
    } else {
        ForceLockStatus {
            active: false,
            triggered_at: None,
            violations: Vec::new(),
            detail: "内核强制保护模式未触发：安装目录与数据目录完整。".to_string(),
        }
    }
}

/// 看门狗调用：按基线巡检一次并返回违规列表（尚未锁存）。
pub fn inspect(deep: bool) -> Vec<KernelTamper> {
    let baseline = { lock_state().baseline.clone() };
    match baseline {
        Some(b) => check_baseline(&b, deep),
        None => Vec::new(),
    }
}

/// 锁存强制保护模式（第一次触发时间保持不变），返回最新状态。
pub fn engage(violations: Vec<KernelTamper>) -> ForceLockStatus {
    let mut st = lock_state();
    if st.triggered_at.is_none() {
        st.triggered_at = Some(crate::db::now_iso());
    }
    st.violations = violations;
    let at = st.triggered_at.clone();
    ForceLockStatus {
        active: true,
        triggered_at: at,
        violations: st.violations.clone(),
        detail: FORCE_DETAIL.to_string(),
    }
}

/// 锁定页「重新校验」：按启动基线复查；全部恢复才解除强制保护模式。
pub fn recheck() -> ForceLockStatus {
    let violations = inspect(true);
    let mut st = lock_state();
    if violations.is_empty() {
        st.triggered_at = None;
        st.violations.clear();
        return ForceLockStatus {
            active: false,
            triggered_at: None,
            violations: Vec::new(),
            detail: "校验通过：安装目录与数据目录完整，已退出内核强制保护模式。".to_string(),
        };
    }
    if st.triggered_at.is_none() {
        st.triggered_at = Some(crate::db::now_iso());
    }
    st.violations = violations;
    ForceLockStatus {
        active: true,
        triggered_at: st.triggered_at.clone(),
        violations: st.violations.clone(),
        detail: FORCE_DETAIL.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_install(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("chaos-x-code.exe"), b"MZ-fake-exe-v1").unwrap();
        fs::write(dir.join("LICENSE.txt"), b"license").unwrap();
    }

    fn make_db(path: &Path) {
        let conn = Connection::open(path).unwrap();
        for t in DB_REQUIRED_TABLES {
            conn.execute_batch(&format!("CREATE TABLE {} (id TEXT PRIMARY KEY)", t))
                .unwrap();
        }
    }

    fn make_data(root: &Path) {
        fs::create_dir_all(root).unwrap();
        for name in DATA_WATCH_FILES {
            fs::write(root.join(name), b"{}").unwrap();
        }
        for d in DATA_WATCH_DIRS {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        make_db(&root.join("chaos.db"));
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("chaos-guard-{}-{}", tag, uuid::Uuid::new_v4()));
        let _ = fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn detects_install_and_data_dir_deletion_or_edit() {
        let tmp = tmp_dir("check");
        let install = tmp.join("install");
        let data = tmp.join("data");
        make_install(&install);
        make_data(&data);

        let b = snapshot(&install, &data);
        assert_eq!(b.install_files.len(), 2);
        assert!(b.data_dirs.len() >= 7);
        assert!(check_baseline(&b, true).is_empty(), "{:?}", check_baseline(&b, true));

        // 编辑安装目录文件（主程序被改写）
        fs::write(install.join("chaos-x-code.exe"), b"MZ-tampered").unwrap();
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("安装目录文件被编辑")),
            "{:?}",
            v
        );
        fs::write(install.join("chaos-x-code.exe"), b"MZ-fake-exe-v1").unwrap();
        assert!(check_baseline(&b, true).is_empty());

        // 删除安装目录文件
        fs::remove_file(install.join("LICENSE.txt")).unwrap();
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("安装目录文件已被删除")),
            "{:?}",
            v
        );
        fs::write(install.join("LICENSE.txt"), b"license").unwrap();

        // 编辑数据目录文件（config.json 被外部改写）
        fs::write(data.join("config.json"), b"{\"tampered\":true}").unwrap();
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("数据目录文件被编辑")),
            "{:?}",
            v
        );
        fs::write(data.join("config.json"), b"{}").unwrap();
        assert!(check_baseline(&b, true).is_empty());

        // 删除数据目录子目录
        fs::remove_dir_all(data.join("vault")).unwrap();
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("数据目录子目录已被删除")),
            "{:?}",
            v
        );
        fs::create_dir_all(data.join("vault")).unwrap();
        assert!(check_baseline(&b, true).is_empty());

        // 编辑数据库（覆盖为垃圾内容 → 文件头无效）
        fs::write(data.join("chaos.db"), b"this is not a sqlite database file").unwrap();
        let v = check_baseline(&b, true);
        assert!(v.iter().any(|x| x.reason.contains("数据库")), "{:?}", v);

        // 删除数据目录
        fs::remove_dir_all(&data).unwrap();
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("数据目录 %USERPROFILE%")),
            "{:?}",
            v
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wal_database_readonly_check_works_while_writer_open() {
        let tmp = tmp_dir("wal");
        fs::create_dir_all(&tmp).unwrap();
        let dbp = tmp.join("chaos.db");
        let main = Connection::open(&dbp).unwrap();
        main.execute_batch("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;")
            .unwrap();
        for t in DB_REQUIRED_TABLES {
            main.execute_batch(&format!("CREATE TABLE {} (id TEXT PRIMARY KEY)", t))
                .unwrap();
        }
        main.execute_batch("INSERT INTO settings (id) VALUES ('x');").unwrap();

        // 主连接仍打开且处于 WAL 模式时，只读巡检不能误报
        let mut out = Vec::new();
        check_db(&tmp, true, &mut out);
        assert!(out.is_empty(), "WAL 只读巡检误报：{:?}", out);

        // 主连接继续写入（未 checkpoint，数据还在 -wal 中）时也不能误报
        main.execute_batch("INSERT INTO settings (id) VALUES ('y');").unwrap();
        let mut out = Vec::new();
        check_db(&tmp, true, &mut out);
        assert!(out.is_empty(), "WAL 写入期间误报：{:?}", out);

        drop(main);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detects_missing_core_tables_in_database() {
        let tmp = tmp_dir("tables");
        let install = tmp.join("install");
        let data = tmp.join("data");
        make_install(&install);
        make_data(&data);
        let b = snapshot(&install, &data);
        // 用合法 SQLite 但缺少核心表替换数据库
        let conn = Connection::open(&data.join("chaos.db")).unwrap();
        conn.execute_batch("DROP TABLE messages;").unwrap();
        drop(conn);
        let v = check_baseline(&b, true);
        assert!(
            v.iter().any(|x| x.reason.contains("数据库结构已被篡改")),
            "{:?}",
            v
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn force_lock_latches_until_recheck_passes() {
        let tmp = tmp_dir("latch");
        let install = tmp.join("install");
        let data = tmp.join("data");
        make_install(&install);
        make_data(&data);
        init_with(&install, &data);
        assert!(!active());

        // 启动时完整 → 无违规
        assert!(inspect(true).is_empty());

        // 篡改安装目录文件 → 巡检发现并锁存
        fs::write(install.join("chaos-x-code.exe"), b"MZ-tampered").unwrap();
        let v = inspect(true);
        assert!(!v.is_empty());
        let s = engage(v);
        assert!(s.active && active(), "{:?}", s);

        // 未恢复时「重新校验」仍保持锁定
        let s = recheck();
        assert!(s.active && active(), "{:?}", s);

        // 恢复文件后「重新校验」解除锁定
        fs::write(install.join("chaos-x-code.exe"), b"MZ-fake-exe-v1").unwrap();
        let s = recheck();
        assert!(!s.active && !active(), "{:?}", s);

        // 清理全局状态，避免影响其他测试
        {
            let mut st = lock_state();
            st.baseline = None;
            st.triggered_at = None;
            st.violations.clear();
        }
        let _ = fs::remove_dir_all(&tmp);
    }
}
