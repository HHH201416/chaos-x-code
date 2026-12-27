//! Chaos X Code v0.1.11 内核锁定行为集成验证。
//!
//! 与单元测试不同，这里在真实文件系统上、以真实 `icacls` / `attrib` / SQLite 验证：
//! 1. 内核完整性校验（`kernel.lock.json`）：完整副本通过；编辑任一内核文件、删除内核文件、
//!    清单损坏、清单包含非法路径均被拦截。
//! 2. 内核强制保护模式：安装目录文件被编辑 / 删除、数据目录文件被编辑、子目录被删除、
//!    数据目录被整体删除、`chaos.db` 被破坏或缺少核心表 → 巡检命中 → 锁存 → 未恢复时
//!    「重新校验」保持冻结 → 还原后「重新校验」解除；应用自身刷新 vault 基线不误报。
//! 3. 内核防篡改保护：`.chaos` 根目录上锁（断开继承、仅三主体、只读、隐藏只读标记绑定
//!    内核锁摘要）；标记被改、只读被清、继承被恢复、标记被删均检出失效；重新上锁自愈；
//!    解锁后恢复继承与可写状态。
//! 4. 内核级隐私保护：令牌 / 密码 / 邮箱 / 手机号 / 身份证 / 银行卡 / 本地用户名路径脱敏。
//!
//! 所有写操作都在系统临时目录或测试进程自身目录的临时文件上进行，不触碰真实 `.chaos`
//! 与内核源文件。由 `scripts/verify-kernel-lock.mjs`（或 `npm run verify:lock`）一键执行。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use chaos_x_code_lib::commands::mods::kernel_verify_inner;
use chaos_x_code_lib::models::{KernelStatus, KernelTamper};
use chaos_x_code_lib::security::{guard, privacy, tamper};

const DB_TABLES: &[&str] = &[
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

const DATA_FILES: &[&str] = &[
    "config.json",
    "providers.json",
    "projects.json",
    "account.json",
    "sync_state.json",
];

const DATA_DIRS: &[&str] = &[
    "vault",
    "logs",
    "cache",
    "themes",
    "sessions",
    "outbox",
    "sync",
    "cloud",
];

fn step(ok: bool, name: &str, detail: &str) {
    // 前置换行：libtest 在 --nocapture 下会先输出 `test <name> ... `（不换行），
    // 这样可保证步骤行始终从行首开始，便于验证脚本解析。
    println!(
        "\n[step] {} | {} | {}",
        if ok { "OK" } else { "FAIL" },
        name,
        detail
    );
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("无法定位仓库根目录")
        .to_path_buf()
}

fn tmp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "chaos-lock-verify-{}-{}",
        tag,
        uuid::Uuid::new_v4()
    ));
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
}

fn make_db(path: &Path) {
    let _ = fs::remove_file(path);
    let conn = rusqlite::Connection::open(path).unwrap();
    for t in DB_TABLES {
        conn.execute_batch(&format!("CREATE TABLE {} (id TEXT PRIMARY KEY)", t))
            .unwrap();
    }
}

fn make_data(root: &Path) {
    fs::create_dir_all(root).unwrap();
    for f in DATA_FILES {
        fs::write(root.join(f), b"{}").unwrap();
    }
    for d in DATA_DIRS {
        fs::create_dir_all(root.join(d)).unwrap();
    }
    fs::write(root.join("vault").join("master.key"), b"v1-key").unwrap();
    make_db(&root.join("chaos.db"));
}

fn has_reason(v: &[KernelTamper], needle: &str) -> bool {
    v.iter().any(|x| x.reason.contains(needle))
}

/// 进程级环境变量守卫：Drop 时恢复原值。
struct EnvGuard {
    key: &'static str,
    prev: Option<String>,
}

impl EnvGuard {
    fn set(key: &'static str, val: &str) -> Self {
        let prev = std::env::var(key).ok();
        std::env::set_var(key, val);
        Self { key, prev }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        match &self.prev {
            Some(v) => std::env::set_var(self.key, v),
            None => std::env::remove_var(self.key),
        }
    }
}

/// 临时文件守卫：在测试结束（含 panic 展开）时恢复原内容或删除。
struct FileRestore {
    path: PathBuf,
    prev: Option<Vec<u8>>,
}

impl FileRestore {
    fn write(path: PathBuf, data: &[u8]) -> Self {
        let prev = fs::read(&path).ok();
        fs::write(&path, data).unwrap();
        Self { path, prev }
    }
}

impl Drop for FileRestore {
    fn drop(&mut self) {
        match &self.prev {
            Some(v) => {
                let _ = fs::write(&self.path, v);
            }
            None => {
                let _ = fs::remove_file(&self.path);
            }
        }
    }
}

#[cfg(windows)]
fn tool(program: &str, args: &[&str]) -> String {
    use std::os::windows::process::CommandExt;
    match Command::new(program)
        .args(args)
        .creation_flags(0x0800_0000)
        .output()
    {
        Ok(o) => format!(
            "{}{}",
            String::from_utf8_lossy(&o.stdout),
            String::from_utf8_lossy(&o.stderr)
        ),
        Err(e) => format!("<执行 {} 失败：{}>", program, e),
    }
}

#[cfg(not(windows))]
fn tool(program: &str, _args: &[&str]) -> String {
    format!("<当前系统不支持 {}>", program)
}

// ---------------------------------------------------------------------------
// 1. 内核完整性校验（kernel.lock.json）
// ---------------------------------------------------------------------------

#[test]
fn kernel_verify_detects_tamper_missing_and_manifest_damage() {
    let repo = repo_root();
    let raw = fs::read_to_string(repo.join("kernel.lock.json")).expect("读取 kernel.lock.json 失败");
    let manifest: serde_json::Value =
        serde_json::from_str(&raw).expect("解析 kernel.lock.json 失败");
    let files = manifest["files"]
        .as_object()
        .expect("kernel.lock.json 缺少 files");
    let total = files.len();
    assert!(total >= 14, "内核锁应至少包含 14 个文件，实际 {}", total);

    let tmp = tmp_dir("kernel");
    let app = tmp.join("app");
    fs::create_dir_all(&app).unwrap();
    fs::write(app.join("kernel.lock.json"), &raw).unwrap();
    for rel in files.keys() {
        assert!(
            !rel.contains("..") && !rel.contains('\\') && !rel.contains(':'),
            "内核锁清单含非法路径：{}",
            rel
        );
        let dst = app.join(rel);
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        fs::copy(repo.join(rel), &dst).unwrap();
    }
    let env = EnvGuard::set("CHAOS_APP_ROOT", app.to_str().unwrap());

    // 过滤掉与本次临时副本无关的条目（例如真实 .chaos 的防篡改状态提示）。
    let our = |s: &KernelStatus| -> Vec<KernelTamper> {
        s.tampered
            .iter()
            .filter(|t| t.path != "%USERPROFILE%\\.chaos")
            .cloned()
            .collect()
    };

    // 1. 完整副本：通过
    let s = kernel_verify_inner();
    let t = our(&s);
    assert_eq!(s.checked, total as u32, "checked={} total={}", s.checked, total);
    assert!(s.manifest_present);
    assert!(t.is_empty(), "完整副本误报：{:?}", t);
    step(
        true,
        "内核锁完整副本校验通过",
        &format!("checked={}/{} · {}", s.checked, total, s.detail),
    );

    // 2. 编辑内核文件（追加一行注释）→ 哈希不一致
    let guard_rel = "apps/desktop/src-tauri/src/security/guard.rs";
    let expected_guard = files
        .get(guard_rel)
        .and_then(|v| v.as_str())
        .expect("清单缺少 guard.rs");
    let guard_path = app.join(guard_rel);
    let guard_orig = fs::read(&guard_path).unwrap();
    let mut edited = guard_orig.clone();
    edited.extend_from_slice(b"\n// tamper-test\n");
    fs::write(&guard_path, &edited).unwrap();
    let s = kernel_verify_inner();
    let t = our(&s);
    assert!(!s.ok, "编辑内核文件后应校验失败");
    let hit = t
        .iter()
        .find(|x| x.path == guard_rel)
        .expect("未检出 guard.rs 哈希不一致");
    assert!(
        hit.reason.contains("哈希与内核锁不一致")
            && hit.expected.eq_ignore_ascii_case(expected_guard)
            && hit.actual != hit.expected
            && hit.actual.len() == 64,
        "编辑内核文件后的条目不符合预期：{:?}",
        hit
    );
    step(
        true,
        "编辑内核文件 → 报「文件哈希与内核锁不一致」",
        &format!(
            "{}: {} ≠ {}",
            guard_rel,
            &expected_guard[..12],
            &hit.actual[..12]
        ),
    );
    fs::write(&guard_path, &guard_orig).unwrap();
    assert!(
        our(&kernel_verify_inner()).is_empty(),
        "还原内核文件后应通过"
    );

    // 3. 删除内核文件 → 缺失
    let runtime_rel = "apps/desktop/src/kernel/runtime.ts";
    let runtime_path = app.join(runtime_rel);
    let runtime_orig = fs::read(&runtime_path).unwrap();
    fs::remove_file(&runtime_path).unwrap();
    let s = kernel_verify_inner();
    let t = our(&s);
    assert!(!s.ok);
    assert!(
        t.iter()
            .any(|x| x.path == runtime_rel && x.reason.contains("受保护的内核文件缺失")),
        "未检出内核文件缺失：{:?}",
        t
    );
    step(
        true,
        "删除内核文件 → 报「受保护的内核文件缺失」",
        runtime_rel,
    );
    fs::write(&runtime_path, &runtime_orig).unwrap();
    assert!(our(&kernel_verify_inner()).is_empty());

    // 4. 内核锁清单损坏（非法 JSON）→ 直接拦截
    fs::write(app.join("kernel.lock.json"), "{ this is not valid json").unwrap();
    let s = kernel_verify_inner();
    let t = our(&s);
    assert!(!s.ok && s.manifest_present);
    let hit = t
        .iter()
        .find(|x| x.path == "kernel.lock.json" && x.reason.contains("内核锁清单损坏"))
        .expect("未检出内核锁清单损坏");
    step(
        true,
        "内核锁清单损坏 → 报「内核锁清单损坏」并阻止启动",
        &hit.reason,
    );

    // 5. 内核锁清单包含非法路径 → 拦截
    let illegal = serde_json::json!({"version": 1, "files": {"../outside.txt": "00"}});
    fs::write(app.join("kernel.lock.json"), illegal.to_string()).unwrap();
    let s = kernel_verify_inner();
    let t = our(&s);
    assert!(!s.ok);
    assert!(
        t.iter()
            .any(|x| x.path == "../outside.txt" && x.reason.contains("非法路径")),
        "未检出非法路径：{:?}",
        t
    );
    step(
        true,
        "内核锁清单包含非法路径 → 报「内核锁清单包含非法路径」",
        "../outside.txt",
    );

    // 还原清单，确认恢复通过后清理
    fs::write(app.join("kernel.lock.json"), &raw).unwrap();
    assert!(our(&kernel_verify_inner()).is_empty());
    drop(env);
    let _ = fs::remove_dir_all(&tmp);
}

// ---------------------------------------------------------------------------
// 2. 内核强制保护模式（安装目录 / 数据目录）
// ---------------------------------------------------------------------------

#[test]
fn force_lock_lifecycle_on_install_and_data_dirs() {
    let tmp = tmp_dir("force");
    let data = tmp.join("data");
    let exe_dir = std::env::current_exe()
        .expect("current_exe")
        .parent()
        .expect("exe parent")
        .to_path_buf();

    // 在测试二进制所在目录放置两个受监控文件名（不触碰真实安装目录），结束时恢复。
    let lic = FileRestore::write(exe_dir.join("LICENSE.txt"), b"license-v1");
    let ico = FileRestore::write(exe_dir.join("icon.ico"), b"icon-v1");

    make_data(&data);
    guard::init(&data);

    assert!(!guard::active());
    assert!(!guard::status().active);
    assert!(
        guard::inspect(false).is_empty(),
        "基线不应有违规：{:?}",
        guard::inspect(false)
    );
    step(
        true,
        "启动基线：安装目录 + 数据目录（含 chaos.db）完整，强制保护未激活",
        "inspect 无违规",
    );

    // 1) 编辑安装目录文件 → 锁存
    fs::write(exe_dir.join("LICENSE.txt"), b"license-v1-tampered").unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "安装目录文件被编辑或替换"), "{:?}", v);
    let st = guard::engage(v);
    assert!(st.active && guard::active());
    assert!(st.triggered_at.is_some());
    assert!(
        st.detail.contains("检测到内核被篡改，已进入内核强制保护模式"),
        "{}",
        st.detail
    );
    // 未恢复时「重新校验」仍保持锁定
    let again = guard::recheck();
    assert!(again.active && guard::active(), "{:?}", again);
    // 还原后「重新校验」解除锁定
    fs::write(exe_dir.join("LICENSE.txt"), b"license-v1").unwrap();
    let released = guard::recheck();
    assert!(!released.active && !guard::active(), "{:?}", released);
    step(
        true,
        "编辑安装目录文件 → 巡检命中并锁存；未恢复时重新校验保持锁定；还原后解除",
        "LICENSE.txt",
    );

    // 2) 删除安装目录文件
    fs::remove_file(exe_dir.join("icon.ico")).unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "安装目录文件已被删除"), "{:?}", v);
    guard::engage(v);
    fs::write(exe_dir.join("icon.ico"), b"icon-v1").unwrap();
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "删除安装目录文件 → 报「安装目录文件已被删除」，还原后解除",
        "icon.ico",
    );

    // 3) 编辑数据目录文件 config.json
    fs::write(data.join("config.json"), b"{\"tampered\":true}").unwrap();
    let v = guard::inspect(true);
    assert!(has_reason(&v, "数据目录文件被编辑"), "{:?}", v);
    guard::engage(v);
    assert!(guard::active());
    fs::write(data.join("config.json"), b"{}").unwrap();
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "编辑数据目录 config.json → 巡检命中并锁存，还原后解除",
        "config.json",
    );

    // 4) 删除数据目录子目录
    fs::remove_dir_all(data.join("cache")).unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "数据目录子目录已被删除"), "{:?}", v);
    guard::engage(v);
    fs::create_dir_all(data.join("cache")).unwrap();
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "删除数据目录子目录 cache → 报「数据目录子目录已被删除」，重建后解除",
        "cache",
    );

    // 5) 破坏 chaos.db（非 SQLite 内容）
    fs::write(data.join("chaos.db"), b"this is not a sqlite database file").unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "数据库文件头无效"), "{:?}", v);
    guard::engage(v);
    let s = guard::recheck();
    assert!(s.active, "未恢复数据库时重新校验应保持锁定：{:?}", s);
    make_db(&data.join("chaos.db"));
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "覆盖 chaos.db 为非 SQLite 内容 → 报「数据库文件头无效」并锁存，重建后解除",
        "chaos.db",
    );

    // 6) chaos.db 缺少核心表
    {
        let conn = rusqlite::Connection::open(data.join("chaos.db")).unwrap();
        conn.execute_batch("DROP TABLE messages;").unwrap();
    }
    let v = guard::inspect(false);
    assert!(has_reason(&v, "数据库结构已被篡改"), "{:?}", v);
    guard::engage(v);
    make_db(&data.join("chaos.db"));
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "chaos.db 被删除核心表 messages → 报「数据库结构已被篡改」，重建后解除",
        "chaos.db",
    );

    // 7) 删除整个数据目录
    fs::remove_dir_all(&data).unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "已被删除或移动"), "{:?}", v);
    guard::engage(v);
    make_data(&data);
    let s = guard::recheck();
    assert!(!s.active, "{:?}", s);
    step(
        true,
        "删除整个数据目录 → 报「数据目录 %USERPROFILE%\\.chaos 已被删除或移动」，重建后解除",
        "data",
    );

    // 8) 应用自身刷新 vault 基线后不误报
    fs::write(data.join("vault").join("master.key"), b"v2-key").unwrap();
    let v = guard::inspect(false);
    assert!(has_reason(&v, "数据目录文件被编辑"), "{:?}", v);
    guard::refresh_data_baseline();
    assert!(
        guard::inspect(false).is_empty(),
        "刷新基线后仍误报：{:?}",
        guard::inspect(false)
    );
    step(
        true,
        "应用写入 vault 后调用 refresh_data_baseline → 不再误报",
        "vault/master.key",
    );

    // 清理全局状态并还原临时安装文件
    let empty = tmp.join("empty");
    fs::create_dir_all(&empty).unwrap();
    guard::init(&empty);
    assert!(!guard::active());
    drop(lic);
    drop(ico);
    let _ = fs::remove_dir_all(&tmp);
}

// ---------------------------------------------------------------------------
// 3. 内核防篡改保护（.chaos 根目录锁定）
// ---------------------------------------------------------------------------

#[test]
fn anti_tamper_lock_cycle_on_temp_dir() {
    let tmp = tmp_dir("tamper");
    let root = tmp.join(".chaos");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("chaos.db"), b"x").unwrap();
    let marker = root.join(".kernel-locked.json");
    let root_s = root.to_string_lossy().to_string();
    let marker_s = marker.to_string_lossy().to_string();

    assert!(!tamper::inspect(&root).locked);
    assert!(tamper::lock_intact(&root).is_err());
    step(
        true,
        "未开启防篡改保护：目录未锁定",
        "inspect.locked=false，lock_intact 返回失效",
    );

    // 上锁
    tamper::apply_lock(&root).unwrap();
    let info = tamper::inspect(&root);
    assert!(info.locked, "上锁后应显示已锁定：{}", info.detail);
    assert!(tamper::lock_intact(&root).is_ok());
    assert!(marker.is_file(), "缺少锁定标记 .kernel-locked.json");
    let rec: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&marker).unwrap()).unwrap();
    assert_eq!(rec["version"], 1);
    assert!(rec["root"]
        .as_str()
        .unwrap_or("")
        .eq_ignore_ascii_case(&root_s));
    let ksha = rec["kernelLockSha256"].as_str().unwrap_or("");
    assert_eq!(
        ksha.len(),
        64,
        "kernelLockSha256 应绑定 kernel.lock.json 摘要：{:?}",
        rec
    );

    let attr_root = tool("attrib", &[root_s.as_str()]);
    let head: String = attr_root
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(24)
        .collect();
    assert!(
        head.split_whitespace().any(|x| x == "R"),
        "根目录应带只读属性：{}",
        attr_root
    );
    let attr_marker = tool("attrib", &[marker_s.as_str()]);
    let head_m: String = attr_marker
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(24)
        .collect();
    assert!(
        head_m.contains('H') && head_m.contains('R'),
        "锁定标记应为隐藏 + 只读：{}",
        attr_marker
    );

    let acl = tool("icacls", &[root_s.as_str()]);
    assert!(!acl.contains("(I)"), "根目录权限继承应已断开：{}", acl);
    let lower = acl.to_lowercase();
    for bad in ["everyone:", "builtin\\users:", "authenticated users:"] {
        assert!(
            !lower.contains(bad),
            "根目录不应保留 {} 权限：{}",
            bad,
            acl
        );
    }
    let user_name = rec["user"].as_str().unwrap_or("");
    let sid_ok = rec["sid"]
        .as_str()
        .map(|x| x.starts_with("S-1-"))
        .unwrap_or(false)
        || (!user_name.is_empty() && acl.contains(user_name));
    assert!(
        sid_ok,
        "ACL 应包含当前用户主体：rec={:?} acl={}",
        rec, acl
    );
    step(
        true,
        "apply_lock：根目录只读 + 断开继承 + 仅当前用户/SYSTEM/Administrators + 隐藏只读锁定标记绑定内核锁摘要",
        "icacls / attrib 实测有效",
    );

    let relock = || {
        tamper::apply_lock(&root).unwrap();
        assert!(tamper::lock_intact(&root).is_ok(), "重新上锁后应完整有效");
    };

    // 1) 篡改锁定标记摘要
    let _ = tool("attrib", &["-H", "-R", marker_s.as_str()]);
    let mut v: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&marker).unwrap()).unwrap();
    v["kernelLockSha256"] = serde_json::json!("0".repeat(64));
    fs::write(&marker, serde_json::to_string_pretty(&v).unwrap()).unwrap();
    let err = tamper::lock_intact(&root).unwrap_err();
    assert!(err.contains("摘要不一致"), "{}", err);
    relock();
    step(
        true,
        "篡改锁定标记摘要 → lock_intact 检出失效，apply_lock 自动重锁恢复",
        &err,
    );

    // 2) 清除根目录只读属性
    let _ = tool("attrib", &["-R", root_s.as_str()]);
    let err = tamper::lock_intact(&root).unwrap_err();
    assert!(err.contains("只读属性"), "{}", err);
    relock();
    step(
        true,
        "清除根目录只读属性 → lock_intact 检出失效，apply_lock 自动重锁恢复",
        &err,
    );

    // 3) 重新开启权限继承
    let _ = tool("icacls", &[root_s.as_str(), "/inheritance:e"]);
    let err = tamper::lock_intact(&root).unwrap_err();
    assert!(err.contains("权限继承"), "{}", err);
    relock();
    step(
        true,
        "重新开启权限继承 → lock_intact 检出失效，apply_lock 自动重锁恢复",
        &err,
    );

    // 4) 删除锁定标记
    let _ = tool("attrib", &["-H", "-R", marker_s.as_str()]);
    fs::remove_file(&marker).unwrap();
    let err = tamper::lock_intact(&root).unwrap_err();
    assert!(err.contains("缺少锁定标记"), "{}", err);
    relock();
    step(
        true,
        "删除锁定标记 → lock_intact 检出失效，apply_lock 自动重锁恢复",
        &err,
    );

    // 5) 解锁恢复
    tamper::remove_lock(&root).unwrap();
    assert!(!marker.exists(), "解锁后应删除锁定标记");
    assert!(tamper::lock_intact(&root).is_err());
    assert!(!tamper::inspect(&root).locked);
    let attr_after = tool("attrib", &[root_s.as_str()]);
    let head_a: String = attr_after
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(24)
        .collect();
    assert!(
        !head_a.split_whitespace().any(|x| x == "R"),
        "解锁后应恢复可写：{}",
        attr_after
    );
    let acl_after = tool("icacls", &[root_s.as_str()]);
    assert!(
        acl_after.contains("(I)"),
        "解锁后应恢复权限继承：{}",
        acl_after
    );
    step(
        true,
        "remove_lock：删除标记、恢复可写与权限继承",
        "inspect.locked=false",
    );

    let _ = fs::remove_dir_all(&tmp);
}

// ---------------------------------------------------------------------------
// 4. 内核级隐私保护（出口脱敏）
// ---------------------------------------------------------------------------

#[test]
fn privacy_redaction_when_enabled() {
    privacy::set_enabled(false);
    assert!(!privacy::enabled());
    privacy::set_enabled(true);
    assert!(privacy::enabled());

    let raw = concat!(
        "api_key=sk-abcdef1234567890 token: ghp_abcdefghijklmnopqrstuvwxyz0123 ",
        "password=hunter2 bearer abcdef123456 mail me at andy@example.com ",
        "phone 13812345678 id 110105199001011234 ",
        "path C:\\Users\\Andy\\project /home/andy/app card 6222020200112233445 ",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----"
    );
    let out = privacy::redact_strong(raw);
    for bad in [
        "sk-abcdef",
        "ghp_abc",
        "hunter2",
        "abcdef123456",
        "andy@example.com",
        "13812345678",
        "110105199001011234",
        "6222020200112233445",
        "Andy",
        "MIIEow",
    ] {
        assert!(!out.contains(bad), "脱敏后仍含 {:?}：{}", bad, out);
    }
    assert!(out.contains("[已脱敏:私钥]"), "{out}");
    assert!(out.contains("[邮箱已脱敏]"), "{out}");
    assert!(out.contains("[手机号已脱敏]"), "{out}");
    assert!(out.contains("C:\\Users\\<user>\\project"), "{out}");
    assert!(out.contains("/home/<user>/app"), "{out}");

    let plain = "请帮我重构这个函数，保持接口不变。";
    assert_eq!(privacy::redact_strong(plain), plain);

    let mut v = serde_json::json!({
        "role": "tool",
        "content": [{"type": "text", "text": "contact andy@example.com key sk-abcdef1234567890"}],
        "count": 3
    });
    privacy::redact_value(&mut v);
    let t = v["content"][0]["text"].as_str().unwrap_or("");
    assert!(
        !t.contains("andy@example.com") && !t.contains("sk-abcdef"),
        "JSON 递归脱敏失败：{}",
        t
    );
    assert_eq!(v["count"], 3);

    step(
        true,
        "redact_strong 覆盖私钥/令牌/Bearer/密码键值/邮箱/手机/身份证/银行卡/本地用户名路径；redact_value 递归脱敏；普通文本不变",
        "全部掩码正确",
    );
    privacy::set_enabled(false);
}
