//! v0.1.10 内核防篡改保护：开启后锁定 `%USERPROFILE%\.chaos` 根目录。
//!
//! 锁定动作（Windows）：
//! 1. `icacls <root> /inheritance:r` 断开继承，只保留当前用户、SYSTEM、Administrators 的完全控制；
//! 2. `icacls <root> /remove:g Everyone Users Authenticated Users` 移除其他主体显式权限；
//! 3. `attrib +R <root>` 标记根目录为只读；
//! 4. 写入受保护的锁定标记 `.kernel-locked.json`（Hidden + ReadOnly），记录锁定时间、
//!    根目录路径与内核锁清单 `kernel.lock.json` 的 SHA-256。
//!
//! 解除时恢复权限继承、清除只读属性并删除锁定标记。启动时与运行中（每 3 秒）
//! 都会校验锁定是否完整：标记缺失 / 被改 / 根目录被解除只读 / 权限继承被重新开启 /
//! `kernel.lock.json` 摘要不一致，均视为锁定失效，内核完整性校验会直接拦截启动，
//! 后台看门狗也会自动重新上锁并通知前端重新校验。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard, OnceLock};

use serde::{Deserialize, Serialize};

const LOCK_FILE: &str = ".kernel-locked.json";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 串行化「保存设置 + 锁定/解锁 + 看门狗自愈」，避免关掉保护时被看门狗重新上锁。
pub fn guard() -> MutexGuard<'static, ()> {
    static G: OnceLock<Mutex<()>> = OnceLock::new();
    let m = G.get_or_init(|| Mutex::new(()));
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LockRecord {
    pub version: u32,
    pub locked_at: String,
    pub root: String,
    pub kernel_lock_sha256: String,
    pub user: String,
    pub sid: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProtectionInfo {
    pub locked: bool,
    pub root: String,
    pub detail: String,
}

fn lock_path(root: &Path) -> PathBuf {
    root.join(LOCK_FILE)
}

fn run_tool(program: &str, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("执行 {} 失败：{}", program, e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        let msg = format!("{}{}", stdout.trim(), stderr.trim());
        return Err(format!("{} 返回错误：{}", program, msg.trim()));
    }
    Ok(stdout)
}

fn icacls(args: &[String]) -> Result<String, String> {
    run_tool("icacls", args)
}

fn attrib(args: &[String]) -> Result<String, String> {
    run_tool("attrib", args)
}

fn s(v: &str) -> String {
    v.to_string()
}

fn current_user_sid() -> Option<String> {
    let out = run_tool("whoami", &[s("/user"), s("/fo"), s("csv"), s("/nh")]).ok()?;
    for part in out.split(',') {
        let t = part.trim().trim_matches('"').trim();
        if t.starts_with("S-1-") {
            return Some(t.to_string());
        }
    }
    None
}

fn current_user_name() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "user".to_string())
}

fn root_is_readonly(root: &Path) -> bool {
    let root_s = root.to_string_lossy().to_string();
    let out = match attrib(&[root_s]) {
        Ok(o) => o,
        Err(_) => return false,
    };
    let line = out.lines().next().unwrap_or("");
    // attrib 输出形如 `A    R  <path>`，保留前 24 个字符只看标志位。
    let head: String = line.chars().take(24).collect();
    head.split_whitespace().any(|t| t == "R")
}

/// 锁定 `root`（`%USERPROFILE%\.chaos`）。
pub fn apply_lock(root: &Path) -> Result<(), String> {
    if !root.is_dir() {
        return Err(format!("未找到根目录：{}", root.display()));
    }
    let root_s = root.to_string_lossy().to_string();
    let sid = current_user_sid();
    let user = current_user_name();
    let principal = sid.as_ref().map(|x| format!("*{}", x)).unwrap_or_else(|| user.clone());

    // 1) 断开继承 + 仅当前用户 / SYSTEM / Administrators 完全控制
    icacls(&[
        root_s.clone(),
        s("/inheritance:r"),
        s("/grant:r"),
        format!("{}:(OI)(CI)F", principal),
        s("/grant:r"),
        s("*S-1-5-18:(OI)(CI)F"),
        s("/grant:r"),
        s("*S-1-5-32-544:(OI)(CI)F"),
    ])?;
    // 2) 移除其他主体（Everyone / Users / Authenticated Users）的显式权限（不存在则忽略）
    let _ = icacls(&[
        root_s.clone(),
        s("/remove:g"),
        s("*S-1-1-0"),
        s("*S-1-5-32-545"),
        s("*S-1-5-11"),
    ]);
    // 3) 根目录只读
    let _ = attrib(&[s("+R"), root_s.clone()]);

    // 4) 写入受保护的锁定标记
    let rec = LockRecord {
        version: 1,
        locked_at: crate::db::now_iso(),
        root: root_s.clone(),
        kernel_lock_sha256: crate::commands::mods::current_kernel_manifest_sha256().unwrap_or_default(),
        user,
        sid,
    };
    let lp = lock_path(root);
    let lp_s = lp.to_string_lossy().to_string();
    let _ = attrib(&[s("-H"), s("-R"), lp_s.clone()]);
    let body = serde_json::to_string_pretty(&rec).map_err(|e| format!("生成锁定标记失败：{}", e))?;
    fs::write(&lp, body).map_err(|e| format!("写入锁定标记失败：{}", e))?;
    let _ = attrib(&[s("+H"), s("+R"), lp_s]);
    Ok(())
}

/// 解除对 `root` 的锁定，恢复权限继承与可写状态。
pub fn remove_lock(root: &Path) -> Result<(), String> {
    if !root.is_dir() {
        return Ok(());
    }
    let root_s = root.to_string_lossy().to_string();
    let lp = lock_path(root);
    let lp_s = lp.to_string_lossy().to_string();
    let _ = attrib(&[s("-H"), s("-R"), lp_s]);
    if lp.exists() {
        let _ = fs::remove_file(&lp);
    }
    let _ = attrib(&[s("-R"), root_s.clone()]);
    // 恢复继承：优先整体重置为父目录继承权限，失败时至少重新开启继承。
    let principal = current_user_sid()
        .map(|x| format!("*{}", x))
        .unwrap_or_else(current_user_name);
    if icacls(&[root_s.clone(), s("/reset")]).is_err() {
        let _ = icacls(&[root_s.clone(), s("/inheritance:e")]);
        let _ = icacls(&[root_s, s("/grant:r"), format!("{}:(OI)(CI)F", principal)]);
    }
    Ok(())
}

/// 校验锁定是否完整：标记、只读属性、权限继承、内核锁摘要。返回 Err 表示锁定已失效。
pub fn lock_intact(root: &Path) -> Result<(), String> {
    if !root.is_dir() {
        return Err("找不到 .chaos 根目录".to_string());
    }
    let lp = lock_path(root);
    if !lp.is_file() {
        return Err("缺少锁定标记 .kernel-locked.json（锁定已被解除）".to_string());
    }
    let raw = fs::read_to_string(&lp).map_err(|e| format!("锁定标记无法读取：{}", e))?;
    let rec: LockRecord = serde_json::from_str(&raw).map_err(|e| format!("锁定标记已损坏：{}", e))?;
    if rec.version != 1 {
        return Err(format!("锁定标记版本不受支持：{}", rec.version));
    }
    let root_s = root.to_string_lossy().to_string();
    if !rec.root.eq_ignore_ascii_case(&root_s) {
        return Err("锁定标记记录的不是当前 .chaos 根目录".to_string());
    }
    if !rec.kernel_lock_sha256.is_empty() {
        match crate::commands::mods::current_kernel_manifest_sha256() {
            Some(cur) if cur.eq_ignore_ascii_case(&rec.kernel_lock_sha256) => {}
            Some(_) => return Err("kernel.lock.json 与锁定时的摘要不一致（内核锁清单被替换）".to_string()),
            None => return Err("找不到 kernel.lock.json，无法验证内核锁摘要".to_string()),
        }
    }
    if !root_is_readonly(root) {
        return Err("根目录只读属性已被清除".to_string());
    }
    let acl = icacls(&[root_s]).map_err(|e| format!("无法读取根目录权限：{}", e))?;
    if acl.contains("(I)") {
        return Err("根目录权限继承已被重新开启".to_string());
    }
    let lower = acl.to_lowercase();
    for bad in ["everyone:", "builtin\\users:", "authenticated users:"] {
        if lower.contains(bad) {
            return Err(format!("根目录重新向 {} 授予了权限", bad.trim_end_matches(':')));
        }
    }
    Ok(())
}

/// 供设置页展示的当前锁定状态。
pub fn inspect(root: &Path) -> ProtectionInfo {
    let root_s = root.to_string_lossy().to_string();
    if !root.is_dir() {
        return ProtectionInfo { locked: false, root: root_s, detail: "未找到 .chaos 根目录".to_string() };
    }
    if !lock_path(root).exists() {
        return ProtectionInfo {
            locked: false,
            root: root_s,
            detail: "未锁定：内核防篡改保护未开启；开启后将移除继承权限、仅保留当前用户 / SYSTEM / 管理员，并将根目录设为只读。".to_string(),
        };
    }
    match lock_intact(root) {
        Ok(()) => ProtectionInfo {
            locked: true,
            root: root_s,
            detail: "已锁定 .chaos 根目录：权限继承已断开，仅当前用户 / SYSTEM / Administrators 可完全控制，目录只读，启动与运行期间每 3 秒持续校验。".to_string(),
        },
        Err(e) => ProtectionInfo {
            locked: false,
            root: root_s,
            detail: format!("锁定已失效：{}。看门狗与内核校验会自动重新上锁或拦截启动。", e),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_cycle_on_temp_dir() {
        let root = std::env::temp_dir().join(format!("chaos-lock-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("chaos.db"), b"x").unwrap();
        // 未锁定时
        assert!(!inspect(&root).locked);
        assert!(lock_intact(&root).is_err());
        // 上锁
        apply_lock(&root).unwrap();
        assert!(inspect(&root).locked, "{:?}", inspect(&root));
        assert!(lock_intact(&root).is_ok());
        // 应用仍可在根目录内创建 / 写入文件（目录只读只防外部修改属性，不阻断自身数据）
        fs::write(root.join("new-file.txt"), b"ok").unwrap();
        // 篡改锁定标记 → 检测失效
        let lp = lock_path(&root);
        let _ = attrib(&[s("-H"), s("-R"), lp.to_string_lossy().to_string()]);
        let mut rec: LockRecord = serde_json::from_str(&fs::read_to_string(&lp).unwrap()).unwrap();
        rec.kernel_lock_sha256 = "deadbeef".into();
        fs::write(&lp, serde_json::to_string(&rec).unwrap()).unwrap();
        assert!(lock_intact(&root).is_err());
        // 解锁恢复
        remove_lock(&root).unwrap();
        assert!(lock_intact(&root).is_err());
        assert!(!root_is_readonly(&root));
        let _ = fs::remove_dir_all(&root);
    }
}
