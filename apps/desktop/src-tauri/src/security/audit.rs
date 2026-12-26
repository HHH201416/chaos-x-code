//! Audit log, redaction and maintenance helpers (logs export / cache clean).

use chrono::Utc;
use regex::Regex;
use rusqlite::{params, Connection};
use std::fs;
use std::path::Path;

use crate::models::{AuditLog, ChaosPaths};

/// Masks credentials in any text that might end up in logs, errors or exports.
pub fn redact(input: &str) -> String {
    let mut out = input.to_string();
    let patterns = [
        (r"(?i)(bearer\s+)[A-Za-z0-9._\-]{6,}", "${1}***"),
        (r"sk-[A-Za-z0-9_\-]{6,}", "sk-***"),
        (r#"(?i)(api[_-]?key['"]?\s*[:=]\s*['"]?)[^'"\s,}]+"#, "${1}***"),
        (r#"(?i)(authorization['"]?\s*[:=]\s*['"]?)[^'"\s,}]+"#, "${1}***"),
        (r"(?i)([?&](?:key|token|secret)=)[^&\s]+", "${1}***"),
    ];
    for (pat, rep) in patterns {
        if let Ok(re) = Regex::new(pat) {
            out = re.replace_all(&out, rep).to_string();
        }
    }
    // v0.1.10 内核级隐私保护：开启后追加强化脱敏（邮箱、手机号、身份证、银行卡、本地用户名路径等）。
    if crate::security::privacy::enabled() {
        out = crate::security::privacy::redact_strong(&out);
    }
    // Also mask any concrete secret values known to the process environment.
    for var in ["DEEPSEEK_API_KEY", "CODEX_API_KEY", "OPENAI_API_KEY", "DSH_API_KEY", "WORKBUDDY_API_KEY"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if trimmed.len() >= 8 && out.contains(trimmed) {
                out = out.replace(trimmed, &format!("{}***", &trimmed[..3.min(trimmed.len())]));
            }
        }
    }
    out
}

pub fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut t: String = s.chars().take(max).collect();
        t.push('…');
        t
    }
}

pub fn log_line(paths: &ChaosPaths, level: &str, message: &str) {
    let dir = Path::new(&paths.logs_dir);
    let _ = fs::create_dir_all(dir);
    let line = format!("{} [{}] {}\n", Utc::now().to_rfc3339(), level, redact(message));
    let file = dir.join("chaos.log");
    use std::io::Write;
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// Writes an audit record to SQLite and appends a redacted line to the log file.
pub fn audit(
    conn: &Connection,
    paths: &ChaosPaths,
    actor: &str,
    action: &str,
    target: Option<&str>,
    detail: Option<&str>,
    result: &str,
) {
    let ts = Utc::now().to_rfc3339();
    let target_r = target.map(redact);
    let detail_r = detail.map(|d| truncate_chars(&redact(d), 500));
    let _ = conn.execute(
        "INSERT INTO audit_logs (ts, actor, action, target, detail, result) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![ts, actor, action, target_r, detail_r, result],
    );
    log_line(
        paths,
        "AUDIT",
        &format!(
            "{} action={} target={} result={} detail={}",
            actor,
            action,
            target_r.as_deref().unwrap_or("-"),
            result,
            detail_r.as_deref().unwrap_or("-")
        ),
    );
}

pub fn list_audit(conn: &Connection, limit: i64) -> Result<Vec<AuditLog>, String> {
    let mut stmt = conn
        .prepare("SELECT id, ts, actor, action, target, detail, result FROM audit_logs ORDER BY id DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit.clamp(1, 500)], |row| {
            Ok(AuditLog {
                id: row.get(0)?,
                ts: row.get(1)?,
                actor: row.get(2)?,
                action: row.get(3)?,
                target: row.get(4)?,
                detail: row.get(5)?,
                result: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Exports all redacted log files into a single timestamped text file.
pub fn export_logs(paths: &ChaosPaths) -> Result<String, String> {
    let logs_dir = Path::new(&paths.logs_dir);
    fs::create_dir_all(logs_dir).map_err(|e| e.to_string())?;
    let mut combined = String::new();
    combined.push_str(&format!("Chaos X Code v{} - redacted diagnostic log export\n", env!("CARGO_PKG_VERSION")));
    combined.push_str(&format!("Exported at: {}\n\n", Utc::now().to_rfc3339()));
    if let Ok(entries) = fs::read_dir(logs_dir) {
        let mut files: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
        files.sort();
        for file in files {
            let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("log");
            if name.starts_with("export-") || !name.ends_with(".log") {
                continue;
            }
            combined.push_str(&format!("===== {} =====\n", name));
            if let Ok(text) = fs::read_to_string(&file) {
                let limited: String = text.chars().rev().take(200_000).collect::<String>().chars().rev().collect();
                combined.push_str(&redact(&limited));
                combined.push('\n');
            }
        }
    }
    let out_name = format!("export-chaos-logs-{}.log", Utc::now().format("%Y%m%d-%H%M%S"));
    let out_path = logs_dir.join(out_name);
    fs::write(&out_path, combined).map_err(|e| format!("写入导出文件失败：{}", e))?;
    Ok(out_path.to_string_lossy().to_string())
}

/// Clears only the `.chaos/cache` directory and returns the number of bytes freed.
pub fn clear_cache(paths: &ChaosPaths) -> Result<u64, String> {
    let cache = Path::new(&paths.cache_dir);
    let root = fs::canonicalize(&paths.root).map_err(|e| e.to_string())?;
    if let Ok(canon) = fs::canonicalize(cache) {
        if !canon.starts_with(&root) {
            return Err("缓存目录不在 .chaos 根目录内，已拒绝清理".into());
        }
    }
    let mut bytes = 0u64;
    if cache.exists() {
        fn walk(dir: &Path, total: &mut u64) {
            if let Ok(rd) = fs::read_dir(dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        walk(&p, total);
                    } else if let Ok(m) = entry.metadata() {
                        *total += m.len();
                    }
                }
            }
        }
        walk(cache, &mut bytes);
        if cache.exists() {
            fs::remove_dir_all(cache).map_err(|e| format!("清理缓存失败：{}", e))?;
        }
    }
    fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    Ok(bytes)
}
