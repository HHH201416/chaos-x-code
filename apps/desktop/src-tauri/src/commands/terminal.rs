//! Sandboxed shell execution: process spawning with live output streaming,
//! cancellation and exit-code capture. Used by the terminal and `run_command`.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::params;
use tauri::{AppHandle, Emitter, State};

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};
use crate::util::resolve_cwd;

pub struct ExecOutcome {
    pub exit_code: Option<i32>,
    pub output: String,
    pub cancelled: bool,
    pub error: Option<String>,
    pub duration_ms: u64,
}

type OutputCb = Arc<dyn Fn(&str, &str) + Send + Sync>;

fn shell_command(command: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd");
        c.arg("/D").arg("/C").raw_arg(command);
        c
    }
    #[cfg(not(windows))]
    {
        let mut c = Command::new("sh");
        c.arg("-c").arg(command);
        c
    }
}

fn exec_inner(
    command: &str,
    cwd: &Path,
    cancel: Option<Arc<AtomicBool>>,
    cb: Option<OutputCb>,
) -> ExecOutcome {
    let start = Instant::now();
    let mut cmd = shell_command(command);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return ExecOutcome {
                exit_code: None,
                output: String::new(),
                cancelled: false,
                error: Some(e.to_string()),
                duration_ms: start.elapsed().as_millis() as u64,
            }
        }
    };

    let combined: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let spawn_reader = |pipe: Option<Box<dyn Read + Send>>,
                        stream: &'static str,
                        combined: Arc<Mutex<String>>,
                        cb: Option<OutputCb>|
     -> Option<std::thread::JoinHandle<()>> {
        let mut pipe = pipe?;
        Some(std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        if let Ok(mut guard) = combined.lock() {
                            if guard.len() < 400_000 {
                                guard.push_str(&text);
                            }
                        }
                        if let Some(f) = &cb {
                            f(stream, &text);
                        }
                    }
                }
            }
        }))
    };

    let out_handle = spawn_reader(
        child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
        "stdout",
        combined.clone(),
        cb.clone(),
    );
    let err_handle = spawn_reader(
        child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
        "stderr",
        combined.clone(),
        cb.clone(),
    );

    let (exit_code, cancelled) = loop {
        match child.try_wait() {
            Ok(Some(status)) => break (status.code(), false),
            Ok(None) => {
                if cancel
                    .as_ref()
                    .map(|f| f.load(Ordering::SeqCst))
                    .unwrap_or(false)
                {
                    let _ = child.kill();
                    let _ = child.wait();
                    break (None, true);
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break (None, false);
            }
        }
    };
    if let Some(h) = out_handle {
        let _ = h.join();
    }
    if let Some(h) = err_handle {
        let _ = h.join();
    }
    let output = combined.lock().map(|g| g.clone()).unwrap_or_default();
    ExecOutcome {
        exit_code,
        output,
        cancelled,
        error: None,
        duration_ms: start.elapsed().as_millis() as u64,
    }
}

/// Runs a command to completion (used by the agent `run_command` tool).
pub fn exec_shell_sync(command: &str, cwd: &Path) -> ExecOutcome {
    exec_inner(command, cwd, None, None)
}

/// Runs a command while forwarding each output chunk to `on_output`.
pub fn exec_shell_streaming<F>(command: &str, cwd: &Path, cancel: Option<Arc<AtomicBool>>, on_output: F) -> ExecOutcome
where
    F: Fn(&str, &str) + Send + Sync + 'static,
{
    exec_inner(command, cwd, cancel, Some(Arc::new(on_output)))
}

#[tauri::command]
pub async fn run_command(
    app: AppHandle,
    state: State<'_, AppState>,
    args: RunCommandArgs,
) -> Result<CommandResult, String> {
    if crate::security::guard::active() {
        return Err("检测到内核被篡改，已进入内核强制保护模式，所有操作已被冻结。".into());
    }
    let root = state.workspace_root()?;

    // Every command must reference a human/auto approved `run_command` approval.
    let (cmd, approval_id) = {
        let conn = lock(&state.conn);
        let aid = args
            .approval_id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "缺少审批 ID：命令必须先通过审批".to_string())?;
        let ap = crate::commands::agent::approval_by_id(&conn, &aid)?;
        if ap.kind != "run_command" {
            return Err("审批类型不匹配：不是命令执行审批".into());
        }
        match ap.status.as_str() {
            "approved" | "modified" => {}
            "used" => return Err("该命令审批已被使用，不能重复执行".into()),
            "pending" => return Err("命令尚未获得批准".into()),
            _ => return Err("命令已被拒绝，未执行".into()),
        }
        let cmd = ap
            .command
            .clone()
            .filter(|c| !c.trim().is_empty())
            .unwrap_or_else(|| args.command.trim().to_string());
        if cmd.trim().is_empty() {
            return Err("命令内容为空".into());
        }
        (cmd, aid)
    };

    let cwd = resolve_cwd(&root, args.cwd.as_deref());
    let cancel = Arc::new(AtomicBool::new(false));
    lock(&state.commands).insert(args.exec_id.clone(), cancel.clone());

    let app2 = app.clone();
    let exec_id = args.exec_id.clone();
    let cmd_for_thread = cmd.clone();
    let cwd_for_thread = cwd.clone();
    let cancel_for_thread = cancel.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        exec_shell_streaming(
            &cmd_for_thread,
            &cwd_for_thread,
            Some(cancel_for_thread),
            move |stream, data| {
                let _ = app2.emit(
                    "command://output",
                    serde_json::json!({ "execId": exec_id, "stream": stream, "data": data }),
                );
            },
        )
    })
    .await
    .map_err(|e| format!("命令执行任务失败：{}", e))?;

    lock(&state.commands).remove(&args.exec_id);

    {
        let conn = lock(&state.conn);
        let _ = conn.execute(
            "UPDATE approvals SET status = 'used' WHERE id = ?1",
            params![approval_id],
        );
        audit::audit(
            &conn,
            &state.paths,
            "terminal",
            "command.run",
            Some(&audit::truncate_chars(&cmd, 200)),
            Some(&format!(
                "exit={:?} cancelled={} duration={}ms",
                outcome.exit_code, outcome.cancelled, outcome.duration_ms
            )),
            if outcome.cancelled {
                "cancelled"
            } else if outcome.error.is_some() {
                "error"
            } else if outcome.exit_code == Some(0) {
                "ok"
            } else {
                "failed"
            },
        );
    }

    if let Some(err) = outcome.error {
        return Err(format!("命令启动失败：{}", err));
    }

    Ok(CommandResult {
        exec_id: args.exec_id,
        approval_id: Some(approval_id),
        exit_code: outcome.exit_code,
        output: outcome.output,
        duration_ms: outcome.duration_ms,
        cancelled: outcome.cancelled,
    })
}

#[tauri::command]
pub fn command_cancel(state: State<AppState>, args: ExecIdArgs) -> Result<(), String> {
    let commands = lock(&state.commands);
    if let Some(flag) = commands.get(&args.exec_id) {
        flag.store(true, Ordering::SeqCst);
    }
    let _ = db::now_iso();
    Ok(())
}
