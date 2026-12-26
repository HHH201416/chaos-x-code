//! Mods backend (v0.1.6): static scanner (oxc AST), mod store under the
//! user-level `%USERPROFILE%\.chaos\mods` directory (never the workspace
//! `.chaos`), isolated git snapshot repository for undo, self-modification
//! circuit breaker and the immutable-kernel SHA-256 lock.
//!
//! Security model (enforced here, cannot be disabled by a mod):
//! * Every mod source is parsed and scanned before it can be saved. Dangerous
//!   constructs (eval, Function, dynamic import/require, host `invoke`, DOM /
//!   window access, network globals, process/fs globals, references to kernel
//!   or system paths) are rejected.
//! * The immutable kernel files (listed in `kernel.lock.json`) are hashed at
//!   startup (`kernel_verify`); a mismatch blocks the app in the UI.
//! * Mod files/directories can only be created through the dedicated backend
//!   tools `create_mod_dir` / `write_mod`; ordinary `write_file` and shell
//!   commands are rejected for `.chaos` paths.
//! * Self-modification goes through a dedicated pipeline (static scan +
//!   sandbox dry-run in the frontend) and never waits on the generic file
//!   approval card. It is frozen after 3 consecutive failures until the user
//!   manually resets the circuit.
//! * Every self-modification creates a git commit inside `.chaos\mods` so it
//!   can be rolled back with `/mod undo`.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_ast::visit::walk;
use oxc_ast::visit::Visit;
use oxc_parser::Parser;
use oxc_span::{SourceType, Span};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Digest;
use tauri::State;

use crate::db;
use crate::models::*;
use crate::state::AppState;

/// Events a mod may register hooks for.
pub const ALLOWED_EVENTS: &[&str] = &[
    "prompt.before",
    "tool.before",
    "tool.after",
    "permission.request",
    "ui.render",
];

const MAX_CODE_BYTES: usize = 200_000;
const ENTRY_REL: &str = "hooks/register.ts";
const TYPES_DTS: &str = r#"// Chaos X Code Mod API (auto-generated; do not edit)
export interface ModLogger {
  /** 写入 Mods 日志（显示在 设置 → Mods → 日志）。 */
  log(message: string): void;
}

export interface ModContext {
  /** 当前事件的 mod id。 */
  readonly modId: string;
  /** 写入 Mods 日志。 */
  log(message: string): void;
}

export type ModEvent =
  | "prompt.before"
  | "tool.before"
  | "tool.after"
  | "permission.request"
  | "ui.render";

/**
 * hook 形如 `($, e, next) => ...`：
 *  - 观察：`return next(e)`
 *  - 改写：`return next({ ...e, ... })`
 *  - 直接应答（不调用 next）：`return { ... }`
 *  - 前后包裹：在 `await next(e)` 前后执行逻辑
 */
export type ModHook<E = any, R = any> = (
  $: ModContext,
  e: E,
  next: (e?: any) => Promise<R> | R
) => Promise<R> | R;

export type ModMatcher = string | RegExp | ((e: any) => boolean) | undefined;

export interface OnFn {
  <E = any, R = any>(event: ModEvent, hook: ModHook<E, R>): void;
  <E = any, R = any>(event: ModEvent, matcher: ModMatcher, hook: ModHook<E, R>): void;
}

export interface ModOptions {
  readonly modId: string;
  readonly version: string;
  readonly appVersion: string;
}

export function register(on: OnFn, options: ModOptions): void;

// 事件负载约定：
//  prompt.before     : { text: string, threadId?: string } -> 返回 { text }
//  tool.before       : { name: string, args: any } -> 返回 { name, args } 或 { blocked: true, reason }
//  tool.after        : { name: string, args: any, ok: boolean, output: string, error?: string } -> 返回同结构
//  permission.request: { kind: string, title: string, detail: string, path?: string, command?: string }
//                      -> 返回 { decision: "ask" | "approve" | "deny", reason?: string }
//  ui.render         : { slot: string, text: string } -> 返回 { text }
"#;

// ---------------------------------------------------------------------------
// Paths & persisted state
// ---------------------------------------------------------------------------

/// 用户级 Mods 根目录：`<%USERPROFILE%>\.chaos\mods`。
/// 注意：`root` 是应用数据根 `.chaos`，不是工作区根目录。
pub fn mods_root(root: &Path) -> PathBuf {
    root.join("mods")
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct ModsState {
    #[serde(default)]
    enabled: HashMap<String, bool>,
    #[serde(default)]
    circuit: ModCircuitState,
}

fn state_file(root: &Path) -> PathBuf {
    mods_root(root).join(".mods-state.json")
}

fn read_state(root: &Path) -> ModsState {
    let file = state_file(root);
    match fs::read_to_string(&file) {
        Ok(raw) => serde_json::from_str::<ModsState>(&raw).unwrap_or_else(|_| ModsState {
            enabled: HashMap::new(),
            circuit: ModCircuitState::default(),
        }),
        Err(_) => ModsState {
            enabled: HashMap::new(),
            circuit: ModCircuitState::default(),
        },
    }
}

fn write_state(root: &Path, state: &ModsState) -> Result<(), String> {
    let dir = mods_root(root);
    fs::create_dir_all(&dir).map_err(|e| format!("创建 Mods 目录失败：{}", e))?;
    let raw = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(state_file(root), raw).map_err(|e| format!("保存 Mods 状态失败：{}", e))
}

pub fn circuit_state(root: &Path) -> ModCircuitState {
    read_state(root).circuit
}

fn append_log(root: &Path, level: &str, mod_id: Option<&str>, event: &str, message: &str) {
    let dir = mods_root(root);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let entry = ModLogEntry {
        at: db::now_iso(),
        level: level.to_string(),
        mod_id: mod_id.map(str::to_string),
        event: event.to_string(),
        message: message.chars().take(600).collect(),
    };
    if let Ok(mut line) = serde_json::to_string(&entry) {
        line.push('\n');
        let file = dir.join("mods.log");
        let _ = fs::OpenOptions::new().create(true).append(true).open(file).and_then(|mut f| {
            use std::io::Write;
            f.write_all(line.as_bytes())
        });
    }
}

// ---------------------------------------------------------------------------
// Static scanner (oxc parser + AST visitor)
// ---------------------------------------------------------------------------

struct Scanner<'a> {
    source: &'a str,
    issues: Vec<ModValidationIssue>,
    events: Vec<String>,
    exports_register: bool,
}

impl<'a> Scanner<'a> {
    fn line_col(&self, offset: u32) -> (u32, u32) {
        line_col(self.source, offset)
    }

    fn push(&mut self, rule: &str, message: &str, span: Span) {
        let (line, column) = self.line_col(span.start);
        self.issues.push(ModValidationIssue {
            severity: "error".into(),
            rule: rule.into(),
            message: message.into(),
            line: Some(line),
            column: Some(column),
        });
    }

    fn check_string(&mut self, value: &str, span: Span) {
        let lower = value.to_ascii_lowercase();
        let protected = [
            "src-tauri",
            "src/kernel",
            "kernel.lock.json",
            "apps/desktop/src",
            ".claude-plugin",
        ];
        if protected.iter().any(|p| lower.contains(p)) {
            self.push(
                "protected-path",
                "Mod 代码中禁止引用不可变内核 / 安全目录路径。",
                span,
            );
            return;
        }
        let system = [
            "system32",
            "c:\\windows",
            "c:/windows",
            "/etc/",
            "~/.ssh",
            "appdata\\roaming",
            "appdata/roaming",
            "\\startup",
            "/startup",
            "powershell",
            "cmd.exe",
        ];
        if system.iter().any(|p| lower.contains(p)) {
            self.push(
                "system-path",
                "Mod 代码中禁止引用系统目录或系统命令路径。",
                span,
            );
            return;
        }
        let bypass = [
            "approval_decide",
            "tool_execute",
            "tool_preview",
            "__tauri",
            "__invoke__",
        ];
        if bypass.iter().any(|p| lower.contains(p)) {
            self.push(
                "bypass-approval",
                "禁止在 Mod 中调用宿主命令或绕过审批门。",
                span,
            );
        }
    }
}

impl<'a> Visit<'a> for Scanner<'a> {
    fn visit_string_literal(&mut self, it: &StringLiteral<'a>) {
        self.check_string(it.value.as_str(), it.span);
        walk::walk_string_literal(self, it);
    }

    fn visit_import_declaration(&mut self, it: &ImportDeclaration<'a>) {
        self.push(
            "no-imports",
            "禁止导入外部模块：Mod 只能使用宿主提供的 register(on, options) API。",
            it.span,
        );
        // Do not descend: the module specifier is not user data worth re-scanning.
    }

    fn visit_import_expression(&mut self, it: &ImportExpression<'a>) {
        self.push(
            "no-dynamic-import",
            "禁止使用动态 import() 加载外部模块。",
            it.span,
        );
        walk::walk_import_expression(self, it);
    }

    fn visit_new_expression(&mut self, it: &NewExpression<'a>) {
        if let Expression::Identifier(id) = &it.callee {
            match id.name.as_str() {
                "Function" => self.push(
                    "no-function-constructor",
                    "禁止使用 new Function() 动态生成代码。",
                    it.span,
                ),
                "Worker" | "SharedWorker" => self.push(
                    "no-worker",
                    "禁止创建 Worker / 子线程执行外部代码。",
                    it.span,
                ),
                _ => {}
            }
        }
        walk::walk_new_expression(self, it);
    }

    fn visit_identifier_reference(&mut self, it: &IdentifierReference<'a>) {
        match it.name.as_str() {
            "eval" => self.push(
                "no-eval",
                "禁止使用 eval()：动态执行代码会绕过安全边界。",
                it.span,
            ),
            "Function" => self.push(
                "no-function-constructor",
                "禁止使用 Function 构造函数动态生成代码。",
                it.span,
            ),
            "require" => self.push(
                "no-require",
                "禁止使用 require 加载外部模块。",
                it.span,
            ),
            "process" => self.push(
                "no-process",
                "禁止访问 process 对象（沙箱外的运行时环境）。",
                it.span,
            ),
            "fetch" | "XMLHttpRequest" | "WebSocket" | "EventSource" => self.push(
                "no-network",
                "禁止在 Mod 中直接发起网络请求。",
                it.span,
            ),
            "Deno" | "Bun" | "globalThis" => self.push(
                "no-runtime-escape",
                "禁止访问运行时全局对象：Mod 只能使用宿主提供的 register/on API。",
                it.span,
            ),
            "document" | "window" | "parent" | "top" | "opener" | "frames" | "localStorage"
            | "sessionStorage" | "indexedDB" => self.push(
                "no-dom-access",
                "禁止访问页面 DOM / 存储 / 父窗口：Mod 只能通过事件钩子与界面交互。",
                it.span,
            ),
            "invoke" | "__TAURI_INTERNALS__" | "__TAURI__" | "approval_decide"
            | "tool_execute" | "tool_preview" | "mod_save" | "mod_delete" => self.push(
                "no-host-invoke",
                "禁止直接调用宿主命令或绕过审批门。",
                it.span,
            ),
            _ => {}
        }
        walk::walk_identifier_reference(self, it);
    }

    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        if let Expression::Identifier(id) = &it.callee {
            if id.name.as_str() == "on" {
                match it.arguments.first() {
                    Some(Argument::StringLiteral(name)) => {
                        let ev = name.value.as_str().to_string();
                        if !ALLOWED_EVENTS.contains(&ev.as_str()) {
                            self.push(
                                "unknown-event",
                                &format!(
                                    "未知事件 \"{}\"；可用事件：{}",
                                    ev,
                                    ALLOWED_EVENTS.join("、")
                                ),
                                name.span,
                            );
                        } else if !self.events.contains(&ev) {
                            self.events.push(ev);
                        }
                    }
                    Some(_) => self.push(
                        "event-name",
                        "事件名必须是字符串字面量（禁止动态拼接或变量传入）。",
                        it.span,
                    ),
                    None => self.push(
                        "event-name",
                        "on(event, hook) 缺少事件名参数。",
                        it.span,
                    ),
                }
            }
        }
        walk::walk_call_expression(self, it);
    }

    fn visit_export_named_declaration(&mut self, it: &ExportNamedDeclaration<'a>) {
        if let Some(decl) = &it.declaration {
            match decl {
                Declaration::FunctionDeclaration(f) => {
                    if let Some(id) = &f.id {
                        if id.name.as_str() == "register" {
                            self.exports_register = true;
                        }
                    }
                }
                Declaration::VariableDeclaration(v) => {
                    for d in &v.declarations {
                        if let BindingPatternKind::BindingIdentifier(b) = &d.id.kind {
                            if b.name.as_str() == "register" {
                                self.exports_register = true;
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        for spec in &it.specifiers {
            let local = match &spec.local {
                ModuleExportName::IdentifierReference(id) => Some(id.name.as_str()),
                ModuleExportName::IdentifierName(id) => Some(id.name.as_str()),
                ModuleExportName::StringLiteral(_) => None,
            };
            if local == Some("register") {
                self.exports_register = true;
            }
        }
        walk::walk_export_named_declaration(self, it);
    }
}

fn line_col(source: &str, offset: u32) -> (u32, u32) {
    let mut line = 1u32;
    let mut col = 1u32;
    let end = (offset as usize).min(source.len());
    for (idx, ch) in source.char_indices() {
        if idx >= end {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    (line, col)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = sha2::Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(out, "{:02x}", b);
    }
    out
}

/// Parses and statically scans mod source code.
pub fn validate_code(code: &str) -> ModValidation {
    let hash = sha256_hex(code.as_bytes());
    let mut issues: Vec<ModValidationIssue> = Vec::new();
    if code.trim().is_empty() {
        issues.push(ModValidationIssue {
            severity: "error".into(),
            rule: "empty".into(),
            message: "Mod 代码不能为空。".into(),
            line: None,
            column: None,
        });
        return ModValidation {
            ok: false,
            issues,
            events: Vec::new(),
            exports_register: false,
            hash,
        };
    }
    if code.len() > MAX_CODE_BYTES {
        issues.push(ModValidationIssue {
            severity: "error".into(),
            rule: "too-large".into(),
            message: format!("Mod 代码过大（{} 字节），上限为 {} 字节。", code.len(), MAX_CODE_BYTES),
            line: None,
            column: None,
        });
    }

    let allocator = Allocator::default();
    let source_type = SourceType::tsx();
    let ret = Parser::new(&allocator, code, source_type).parse();
    for err in &ret.errors {
        let (line, column) = err
            .labels
            .as_ref()
            .and_then(|l| l.first())
            .map(|l| line_col(code, l.offset() as u32))
            .map(|(a, b)| (Some(a), Some(b)))
            .unwrap_or((None, None));
        issues.push(ModValidationIssue {
            severity: "error".into(),
            rule: "syntax".into(),
            message: format!("语法错误：{}", err.message),
            line,
            column,
        });
    }

    let mut scanner = Scanner {
        source: code,
        issues: Vec::new(),
        events: Vec::new(),
        exports_register: false,
    };
    if ret.errors.is_empty() {
        scanner.visit_program(&ret.program);
        if !scanner.exports_register {
            scanner.issues.push(ModValidationIssue {
                severity: "error".into(),
                rule: "missing-register".into(),
                message: "缺少导出：必须导出 register(on, options) 函数（export function register…）。".into(),
                line: None,
                column: None,
            });
        }
    }
    issues.extend(scanner.issues);
    issues.sort_by(|a, b| {
        (a.line.unwrap_or(0), a.column.unwrap_or(0), a.rule.as_str())
            .cmp(&(b.line.unwrap_or(0), b.column.unwrap_or(0), b.rule.as_str()))
    });
    issues.dedup_by(|a, b| a.rule == b.rule && a.line == b.line && a.message == b.message);

    let ok = !issues.iter().any(|i| i.severity == "error");
    ModValidation {
        ok,
        issues,
        events: scanner.events,
        exports_register: scanner.exports_register || ret.errors.is_empty() && false,
        hash,
    }
}

// ---------------------------------------------------------------------------
// Mod store
// ---------------------------------------------------------------------------

fn valid_mod_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 40 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

fn ts_from_meta(meta: &fs::Metadata) -> String {
    let secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

fn read_mod_dir(root: &Path, dir: &Path, state: &ModsState) -> ModInfo {
    let id = dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let installed_at = dir.metadata().map(|m| ts_from_meta(&m)).unwrap_or_default();
    let mut info = ModInfo {
        id: id.clone(),
        name: id.clone(),
        description: String::new(),
        version: "1.0.0".into(),
        dir: dir.to_string_lossy().to_string(),
        entry: ENTRY_REL.into(),
        code: String::new(),
        enabled: state.enabled.get(&id).copied().unwrap_or(true),
        installed_at,
        updated_at: String::new(),
        hash: String::new(),
        signature: String::new(),
        source: "local".into(),
        error: None,
    };

    let plugin_path = dir.join(".claude-plugin").join("plugin.json");
    let plugin_raw = match fs::read_to_string(&plugin_path) {
        Ok(s) => s,
        Err(_) => {
            info.error = Some("缺少 .claude-plugin/plugin.json".into());
            return info;
        }
    };
    let plugin: Value = match serde_json::from_str(&plugin_raw) {
        Ok(v) => v,
        Err(e) => {
            info.error = Some(format!("plugin.json 解析失败：{}", e));
            return info;
        }
    };
    if let Some(v) = plugin.get("name").and_then(|v| v.as_str()) {
        if !v.trim().is_empty() {
            info.name = v.trim().to_string();
        }
    }
    if let Some(v) = plugin.get("description").and_then(|v| v.as_str()) {
        info.description = v.to_string();
    }
    if let Some(v) = plugin.get("version").and_then(|v| v.as_str()) {
        info.version = v.to_string();
    }
    if let Some(v) = plugin.get("installedAt").and_then(|v| v.as_str()) {
        info.installed_at = v.to_string();
    }
    if let Some(v) = plugin.get("updatedAt").and_then(|v| v.as_str()) {
        info.updated_at = v.to_string();
    }
    if let Some(v) = plugin.get("source").and_then(|v| v.as_str()) {
        info.source = v.to_string();
    }

    let mut entry_rel = ENTRY_REL.to_string();
    let hooks_path = dir.join("hooks").join("hooks.json");
    if let Ok(hooks_raw) = fs::read_to_string(&hooks_path) {
        if let Ok(hooks) = serde_json::from_str::<Value>(&hooks_raw) {
            if let Some(first) = hooks
                .get("modules")
                .and_then(|m| m.as_array())
                .and_then(|arr| arr.first())
                .and_then(|v| v.as_str())
            {
                if !first.trim().is_empty() {
                    entry_rel = first.trim().replace('\\', "/");
                }
            }
        }
    } else {
        // Tolerate hand-written mods without hooks.json.
        for candidate in ["hooks/register.ts", "hooks/register.js", "register.ts", "register.js"] {
            if dir.join(candidate).is_file() {
                entry_rel = candidate.to_string();
                break;
            }
        }
    }

    if entry_rel.contains("..") || entry_rel.starts_with('/') || entry_rel.contains(':') {
        info.error = Some("入口模块路径非法".into());
        info.entry = entry_rel;
        return info;
    }
    let entry_path = dir.join(&entry_rel);
    info.entry = entry_rel;
    let code = match fs::read_to_string(&entry_path) {
        Ok(c) => c,
        Err(_) => {
            info.error = Some(format!("缺少入口模块文件 {}", info.entry));
            return info;
        }
    };
    info.hash = sha256_hex(code.as_bytes());
    info.signature = sha256_hex(format!("{}:{}", id, info.hash).as_bytes());
    if info.updated_at.is_empty() {
        info.updated_at = entry_path
            .metadata()
            .map(|m| ts_from_meta(&m))
            .unwrap_or_else(|_| info.installed_at.clone());
    }
    info.code = code;
    info
}

fn list_mods_inner(root: &Path) -> Vec<ModInfo> {
    let dir = mods_root(root);
    let state = read_state(root);
    let mut mods: Vec<ModInfo> = Vec::new();
    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            mods.push(read_mod_dir(root, &path, &state));
        }
    }
    mods.sort_by(|a, b| a.id.cmp(&b.id));
    mods
}

fn list_signature(mods: &[ModInfo]) -> String {
    let mut acc = String::new();
    for m in mods {
        acc.push_str(&format!("{}:{}:{}:{}\n", m.id, m.hash, m.enabled, m.error.is_some()));
    }
    sha256_hex(acc.as_bytes())
}

fn git_available() -> bool {
    which::which("git").is_ok()
}

fn git_run(mods_root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(mods_root)
        .args(args)
        .output()
        .map_err(|e| format!("无法启动 git：{}", e))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn ensure_git_repo(root: &Path) -> Result<bool, String> {
    if !git_available() {
        return Ok(false);
    }
    let dir = mods_root(root);
    fs::create_dir_all(&dir).map_err(|e| format!("创建 Mods 目录失败：{}", e))?;
    if !dir.join(".git").exists() {
        let _ = git_run(&dir, &["init", "-q"]);
    }
    let _ = git_run(&dir, &["config", "user.name", "Chaos X Code Mods"]);
    let _ = git_run(&dir, &["config", "user.email", "mods@chaosxcode.local"]);
    let _ = git_run(&dir, &["config", "commit.gpgsign", "false"]);
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        let _ = fs::write(
            &ignore,
            "mods.log\n*.log\n.mods-state.json\nmod_state.json\n",
        );
    }
    Ok(true)
}

fn git_has_repo(root: &Path) -> bool {
    mods_root(root).join(".git").exists()
}

/// Commits all mod changes inside `.chaos/mods`; returns true when a commit was created.
fn git_commit(root: &Path, message: &str) -> Result<bool, String> {
    if !ensure_git_repo(root)? {
        return Ok(false);
    }
    let dir = mods_root(root);
    let _ = git_run(&dir, &["add", "-A"]);
    let status = Command::new("git")
        .arg("-C")
        .arg(&dir)
        .args(["status", "--porcelain"])
        .output()
        .map_err(|e| e.to_string())?;
    if String::from_utf8_lossy(&status.stdout).trim().is_empty() && dir.join(".git/HEAD").exists() {
        // Nothing changed; still create an initial commit if the repo is empty.
        let has_head = git_run(&dir, &["rev-parse", "--verify", "HEAD"]).is_ok();
        if has_head {
            return Ok(false);
        }
    }
    git_run(&dir, &["commit", "-q", "--no-verify", "-m", message])?;
    Ok(true)
}

pub fn read_mod_code(root: &Path, id: &str) -> Option<String> {
    if !valid_mod_id(id) {
        return None;
    }
    let dir = mods_root(root).join(id);
    fs::read_to_string(dir.join(ENTRY_REL))
        .or_else(|_| fs::read_to_string(dir.join("hooks").join("register.js")))
        .ok()
}

pub fn save_mod_inner(root: &Path, args: &ModSaveArgs) -> Result<ModInfo, String> {
    let id = args.id.trim().to_string();
    if !valid_mod_id(&id) {
        return Err(
            "Mod id 非法：仅允许 2-40 位小写字母、数字、- 和 _，且以字母或数字开头。".into(),
        );
    }
    let state = read_state(root);
    let source = args
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("user")
        .to_string();
    if state.circuit.frozen && source != "user" {
        return Err(
            "自修改功能已熔断（连续 3 次失败），请在 设置 → Mods → 自修改 中手动重置后再试。".into(),
        );
    }
    let validation = validate_code(&args.code);
    if !validation.ok {
        let detail: Vec<String> = validation
            .issues
            .iter()
            .filter(|i| i.severity == "error")
            .take(4)
            .map(|i| i.message.clone())
            .collect();
        return Err(format!("Mod 静态校验未通过：{}", detail.join("；")));
    }

    let dir = mods_root(root);
    let mod_dir = dir.join(&id);
    let now = db::now_iso();
    // Read existing metadata (preserve installedAt, enabled default, description).
    let existing = if mod_dir.is_dir() {
        Some(read_mod_dir(root, &mod_dir, &state))
    } else {
        None
    };
    let description = args
        .description
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| existing.as_ref().map(|m| m.description.clone()))
        .unwrap_or_else(|| "自定义 Mod".into());
    let installed_at = existing
        .as_ref()
        .map(|m| m.installed_at.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| now.clone());
    let name = existing
        .as_ref()
        .map(|m| m.name.clone())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| id.clone());

    let hooks_dir = mod_dir.join("hooks");
    let meta_dir = mod_dir.join(".claude-plugin");
    let types_dir = mod_dir.join("types");
    fs::create_dir_all(&hooks_dir).map_err(|e| format!("创建 Mod 目录失败：{}", e))?;
    fs::create_dir_all(&meta_dir).map_err(|e| format!("创建 Mod 元数据目录失败：{}", e))?;
    fs::create_dir_all(&types_dir).map_err(|e| format!("创建 Mod 类型目录失败：{}", e))?;

    fs::write(hooks_dir.join("register.ts"), &args.code)
        .map_err(|e| format!("写入 Mod 入口失败：{}", e))?;
    let plugin = serde_json::json!({
        "id": id,
        "name": name,
        "description": description,
        "version": "1.0.0",
        "entry": ENTRY_REL,
        "installedAt": installed_at,
        "updatedAt": now,
        "source": source,
        "events": validation.events,
    });
    fs::write(
        meta_dir.join("plugin.json"),
        serde_json::to_string_pretty(&plugin).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("写入 plugin.json 失败：{}", e))?;
    let hooks = serde_json::json!({
        "description": description,
        "modules": [ENTRY_REL],
        "events": validation.events,
    });
    fs::write(
        hooks_dir.join("hooks.json"),
        serde_json::to_string_pretty(&hooks).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("写入 hooks.json 失败：{}", e))?;
    fs::write(types_dir.join("index.d.ts"), TYPES_DTS)
        .map_err(|e| format!("写入类型声明失败：{}", e))?;

    let mut state = state;
    let enabled = args
        .enabled
        .or_else(|| existing.as_ref().map(|m| m.enabled))
        .unwrap_or(true);
    state.enabled.insert(id.clone(), enabled);
    write_state(root, &state)?;

    let info = read_mod_dir(root, &mod_dir, &state);
    let short = &validation.hash[..validation.hash.len().min(8)];
    let subject = format!("mod({}): save {}", id, short);
    let committed = git_commit(root, &subject)?;
    append_log(
        root,
        "info",
        Some(&id),
        if existing.is_some() { "mod.update" } else { "mod.create" },
        &format!(
            "{}（来源：{}，{} 字节，事件：{}，git 快照：{}）",
            if existing.is_some() { "更新 Mod" } else { "新建 Mod" },
            source,
            args.code.len(),
            if validation.events.is_empty() {
                "无钩子".to_string()
            } else {
                validation.events.join(",")
            },
            if committed { "已提交" } else if git_available() { "无变更" } else { "git 不可用" }
        ),
    );
    Ok(info)
}

// ---------------------------------------------------------------------------
// Tauri commands: mods
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn mod_list(state: State<AppState>) -> Result<ModList, String> {
    let root = state.app_root();
    let mods = list_mods_inner(&root);
    let st = read_state(&root);
    Ok(ModList {
        signature: list_signature(&mods),
        mods,
        mods_root: mods_root(&root).to_string_lossy().to_string(),
        circuit: st.circuit,
        git_available: git_available(),
    })
}

#[tauri::command]
pub fn mod_read(state: State<AppState>, args: ModIdArgs) -> Result<ModInfo, String> {
    let root = state.app_root();
    let id = args.id.trim();
    if !valid_mod_id(id) {
        return Err("Mod id 非法。".into());
    }
    let dir = mods_root(&root).join(id);
    if !dir.is_dir() {
        return Err(format!("Mod 不存在：{}", id));
    }
    Ok(read_mod_dir(&root, &dir, &read_state(&root)))
}

#[tauri::command]
pub fn mod_validate(args: ModValidateArgs) -> Result<ModValidation, String> {
    Ok(validate_code(&args.code))
}

#[tauri::command]
pub fn mod_save(state: State<AppState>, args: ModSaveArgs) -> Result<ModInfo, String> {
    let root = state.app_root();
    save_mod_inner(&root, &args)
}

#[tauri::command]
pub fn mod_delete(state: State<AppState>, args: ModIdArgs) -> Result<(), String> {
    let root = state.app_root();
    let id = args.id.trim();
    if !valid_mod_id(id) {
        return Err("Mod id 非法。".into());
    }
    let dir = mods_root(&root).join(id);
    if !dir.is_dir() {
        return Err(format!("Mod 不存在：{}", id));
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("删除 Mod 失败：{}", e))?;
    let mut st = read_state(&root);
    st.enabled.remove(id);
    write_state(&root, &st)?;
    let committed = git_commit(&root, &format!("mod({}): delete", id)).unwrap_or(false);
    append_log(
        &root,
        "info",
        Some(id),
        "mod.delete",
        &format!("删除 Mod（git 快照：{}）", if committed { "已提交" } else { "无" }),
    );
    Ok(())
}

#[tauri::command]
pub fn mod_set_enabled(
    state: State<AppState>,
    args: ModSetEnabledArgs,
) -> Result<ModInfo, String> {
    let root = state.app_root();
    let id = args.id.trim();
    if !valid_mod_id(id) {
        return Err("Mod id 非法。".into());
    }
    let dir = mods_root(&root).join(id);
    if !dir.is_dir() {
        return Err(format!("Mod 不存在：{}", id));
    }
    let mut st = read_state(&root);
    st.enabled.insert(id.to_string(), args.enabled);
    write_state(&root, &st)?;
    append_log(
        &root,
        "info",
        Some(id),
        "mod.toggle",
        if args.enabled { "启用 Mod" } else { "禁用 Mod" },
    );
    Ok(read_mod_dir(&root, &dir, &st))
}

#[tauri::command]
pub fn mod_record_failure(
    state: State<AppState>,
    args: ModRecordFailureArgs,
) -> Result<ModCircuitState, String> {
    let root = state.app_root();
    let mut st = read_state(&root);
    let threshold = if st.circuit.threshold == 0 { 3 } else { st.circuit.threshold };
    st.circuit.threshold = threshold;
    st.circuit.consecutive_failures = st.circuit.consecutive_failures.saturating_add(1);
    st.circuit.last_error = Some(args.error.chars().take(400).collect());
    if st.circuit.consecutive_failures >= threshold {
        st.circuit.frozen = true;
        st.circuit.frozen_at = Some(db::now_iso());
    }
    write_state(&root, &st)?;
    let origin = args.origin.clone().unwrap_or_else(|| "unknown".into());
    let stage = args.stage.clone().unwrap_or_else(|| "unknown".into());
    append_log(
        &root,
        if st.circuit.frozen { "error" } else { "warn" },
        Some(&origin),
        "selfmodify.failure",
        &format!(
            "{}/{} 失败（连续 {} 次{}）：{}",
            origin,
            stage,
            st.circuit.consecutive_failures,
            if st.circuit.frozen { "，已熔断自修改功能，需手动重置" } else { "" },
            args.error
        ),
    );
    Ok(st.circuit)
}

#[tauri::command]
pub fn mod_record_success(state: State<AppState>) -> Result<ModCircuitState, String> {
    let root = state.app_root();
    let mut st = read_state(&root);
    let changed = st.circuit.consecutive_failures > 0 || st.circuit.last_error.is_some();
    st.circuit.consecutive_failures = 0;
    st.circuit.last_error = None;
    if st.circuit.threshold == 0 {
        st.circuit.threshold = 3;
    }
    if changed {
        write_state(&root, &st)?;
        append_log(&root, "info", None, "selfmodify.success", "自修改成功，连续失败计数已清零");
    }
    Ok(st.circuit)
}

#[tauri::command]
pub fn mod_reset_circuit(state: State<AppState>) -> Result<ModCircuitState, String> {
    let root = state.app_root();
    let mut st = read_state(&root);
    st.circuit = ModCircuitState::default();
    write_state(&root, &st)?;
    append_log(&root, "info", None, "selfmodify.reset", "用户手动重置自修改熔断状态");
    Ok(st.circuit)
}

#[tauri::command]
pub fn mod_log(state: State<AppState>, args: ModLogArgs) -> Result<(), String> {
    let root = state.app_root();
    append_log(
        &root,
        args.level.as_deref().unwrap_or("info"),
        args.mod_id.as_deref(),
        &args.event,
        &args.message,
    );
    Ok(())
}

#[tauri::command]
pub fn mod_logs(state: State<AppState>, args: ModLogsArgs) -> Result<Vec<ModLogEntry>, String> {
    let root = state.app_root();
    let file = mods_root(&root).join("mods.log");
    let raw = match fs::read_to_string(&file) {
        Ok(s) => s,
        Err(_) => return Ok(Vec::new()),
    };
    let filter = args
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut out: Vec<ModLogEntry> = raw
        .lines()
        .filter_map(|l| serde_json::from_str::<ModLogEntry>(l).ok())
        .filter(|e| match filter {
            Some(id) => e.mod_id.as_deref() == Some(id),
            None => true,
        })
        .collect();
    let limit = args.limit.unwrap_or(200).clamp(1, 1000) as usize;
    if out.len() > limit {
        out = out.split_off(out.len() - limit);
    }
    Ok(out)
}

#[tauri::command]
pub fn mod_history(state: State<AppState>) -> Result<ModHistoryResult, String> {
    let root = state.app_root();
    if !git_has_repo(&root) {
        return Ok(ModHistoryResult {
            entries: Vec::new(),
            can_undo: false,
            git_available: git_available(),
        });
    }
    let dir = mods_root(&root);
    let raw = match git_run(&dir, &["log", "--format=%H%x1f%h%x1f%aI%x1f%s", "-n", "30"]) {
        Ok(s) => s,
        Err(_) => String::new(),
    };
    let entries: Vec<ModHistoryEntry> = raw
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\u{1f}');
            let hash = parts.next()?.to_string();
            let short = parts.next().unwrap_or("").to_string();
            let at = parts.next().unwrap_or("").to_string();
            let subject = parts.next().unwrap_or("").to_string();
            if hash.is_empty() {
                return None;
            }
            Some(ModHistoryEntry { hash, short, at, subject })
        })
        .collect();
    let can_undo = entries
        .first()
        .map(|e| e.subject.starts_with("mod("))
        .unwrap_or(false);
    Ok(ModHistoryResult {
        entries,
        can_undo,
        git_available: git_available(),
    })
}

#[tauri::command]
pub fn mod_rollback(state: State<AppState>, args: ModRollbackArgs) -> Result<String, String> {
    let root = state.app_root();
    if !git_has_repo(&root) {
        return Err("没有可回滚的 Mod 快照（.chaos/mods 尚未初始化 git 仓库或 git 不可用）。".into());
    }
    let dir = mods_root(&root);
    let target = args
        .commit
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "HEAD");
    if let Some(commit) = target {
        if commit.len() < 7 || !commit.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("提交哈希非法。".into());
        }
        let resolved = git_run(&dir, &["rev-parse", "--verify", &format!("{}^{{commit}}", commit)])
            .map_err(|_| format!("找不到快照提交：{}", commit))?;
        let resolved = resolved.trim().to_string();
        let res = git_run(&dir, &["revert", "--no-edit", &resolved]);
        if let Err(e) = res {
            let _ = git_run(&dir, &["revert", "--abort"]);
            return Err(format!("回滚失败（可能存在后续修改冲突，请先回滚更新的快照）：{}", e));
        }
        append_log(&root, "info", None, "mod.rollback", &format!("回滚到提交 {}", &resolved[..resolved.len().min(8)]));
        return Ok(format!("已回滚快照 {}", &resolved[..resolved.len().min(8)]));
    }
    // Default: revert the latest mod commit.
    let subject = git_run(&dir, &["log", "-1", "--format=%s"]).unwrap_or_default();
    if !subject.trim().starts_with("mod(") {
        return Err("没有可回滚的 Mod 变更（最近一次提交不是 Mod 保存）。".into());
    }
    let res = git_run(&dir, &["revert", "--no-edit", "HEAD"]);
    if let Err(e) = res {
        let _ = git_run(&dir, &["revert", "--abort"]);
        return Err(format!("回滚失败：{}", e));
    }
    append_log(&root, "info", None, "mod.rollback", "回滚最近一次 Mod 变更");
    Ok("已回滚最近一次 Mod 变更。".into())
}

// ---------------------------------------------------------------------------
// Agent helper: write_mod tool
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Dedicated mod tools: create_mod_dir + write_mod
// ---------------------------------------------------------------------------

/// `create_mod_dir` 专用工具：在用户级 `<app_root>/mods/<id>` 下自动创建
/// Mod 根目录与必要子目录（`.claude-plugin`、`hooks`、`types`）。
/// Agent 必须先调用本工具（或 write_mod），不得使用 write_file / mkdir 操作 `.chaos`。
pub fn create_mod_dir_inner(root: &Path, id: &str) -> Result<ModDirInfo, String> {
    let id = id.trim();
    if !valid_mod_id(id) {
        return Err(
            "Mod id 非法：仅允许 2-40 位小写字母、数字、- 和 _，且以字母或数字开头。".into(),
        );
    }
    let base = mods_root(root);
    let mod_dir = base.join(id);
    let existed = mod_dir.is_dir();
    fs::create_dir_all(&mod_dir).map_err(|e| format!("创建 Mod 根目录失败：{}", e))?;
    let required = [".claude-plugin", "hooks", "types"];
    for sub in required {
        fs::create_dir_all(mod_dir.join(sub))
            .map_err(|e| format!("创建 Mod 子目录 {} 失败：{}", sub, e))?;
    }
    ensure_git_repo(root)?;
    append_log(
        root,
        "info",
        Some(id),
        "mod.dir",
        &format!(
            "{} Mod 目录：{}（子目录：.claude-plugin、hooks、types）",
            if existed { "确认" } else { "创建" },
            mod_dir.display()
        ),
    );
    Ok(ModDirInfo {
        id: id.to_string(),
        path: mod_dir.to_string_lossy().to_string(),
        dirs: required.iter().map(|s| s.to_string()).collect(),
        created: !existed,
    })
}

#[tauri::command]
pub fn create_mod_dir(state: State<AppState>, args: ModIdArgs) -> Result<ModDirInfo, String> {
    create_mod_dir_inner(&state.app_root(), &args.id)
}

/// Saves a mod produced by the agent (source = "agent"). Enforces the
/// static scanner and the circuit breaker. Used by `tool_execute("write_mod")`.
/// Writes `hooks/register.ts`, `.claude-plugin/plugin.json`, `hooks/hooks.json`
/// and `types/index.d.ts` under the user-level `.chaos/mods/<id>` directory.
pub fn save_agent_mod(root: &Path, id: &str, description: &str, code: &str) -> Result<ModInfo, String> {
    let args = ModSaveArgs {
        id: id.to_string(),
        description: Some(description.to_string()),
        code: code.to_string(),
        enabled: Some(true),
        source: Some("agent".into()),
    };
    save_mod_inner(root, &args)
}

pub fn record_agent_failure(root: &Path, stage: &str, error: &str) {
    let mut st = read_state(root);
    let threshold = if st.circuit.threshold == 0 { 3 } else { st.circuit.threshold };
    st.circuit.threshold = threshold;
    st.circuit.consecutive_failures = st.circuit.consecutive_failures.saturating_add(1);
    st.circuit.last_error = Some(error.chars().take(400).collect());
    if st.circuit.consecutive_failures >= threshold {
        st.circuit.frozen = true;
        st.circuit.frozen_at = Some(db::now_iso());
    }
    let _ = write_state(root, &st);
    append_log(
        root,
        if st.circuit.frozen { "error" } else { "warn" },
        Some("agent"),
        "selfmodify.failure",
        &format!(
            "agent/{} 失败（连续 {} 次{}）：{}",
            stage,
            st.circuit.consecutive_failures,
            if st.circuit.frozen { "，已熔断自修改功能，需手动重置" } else { "" },
            error
        ),
    );
}

pub fn record_agent_success(root: &Path) {
    let mut st = read_state(root);
    if st.circuit.consecutive_failures > 0 || st.circuit.last_error.is_some() {
        st.circuit.consecutive_failures = 0;
        st.circuit.last_error = None;
        let _ = write_state(root, &st);
    }
    append_log(root, "info", Some("agent"), "selfmodify.success", "自修改成功，连续失败计数已清零");
}

// ---------------------------------------------------------------------------
// Immutable kernel lock (SHA-256)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
struct KernelManifest {
    #[serde(default)]
    version: u32,
    #[serde(default, rename = "generatedAt")]
    generated_at: String,
    #[serde(default)]
    algorithm: String,
    #[serde(default)]
    files: BTreeMap<String, String>,
}

fn app_root_candidates() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if let Ok(env_root) = std::env::var("CHAOS_APP_ROOT") {
        let t = env_root.trim();
        if !t.is_empty() {
            out.push(PathBuf::from(t));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if let Some(anc) = cwd.ancestors().take(5).find(|d| d.join("kernel.lock.json").is_file()) {
            out.push(anc.to_path_buf());
        }
        out.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(anc) = dir.ancestors().take(5).find(|d| d.join("kernel.lock.json").is_file()) {
                out.push(anc.to_path_buf());
            }
        }
    }
    // Compile-time repository root (development builds).
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(repo) = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
    {
        out.push(repo.to_path_buf());
    }
    out
}

fn find_kernel_root() -> (Option<PathBuf>, Option<PathBuf>) {
    let candidates = app_root_candidates();
    for cand in &candidates {
        let lock = cand.join("kernel.lock.json");
        if lock.is_file() {
            return (Some(cand.clone()), Some(lock));
        }
    }
    let fallback = candidates.into_iter().find(|d| d.is_dir());
    (fallback, None)
}

pub fn kernel_verify_inner() -> KernelStatus {
    let checked_at = db::now_iso();
    let (root, lock_path) = find_kernel_root();
    let Some(root) = root else {
        return KernelStatus {
            ok: true,
            checked: 0,
            tampered: Vec::new(),
            manifest_present: false,
            app_root: None,
            checked_at,
            detail: "未定位到应用目录，跳过内核哈希校验。".into(),
        };
    };
    let app_root = Some(root.to_string_lossy().to_string());
    let Some(lock_path) = lock_path else {
        return KernelStatus {
            ok: true,
            checked: 0,
            tampered: Vec::new(),
            manifest_present: false,
            app_root,
            checked_at,
            detail: "未找到 kernel.lock.json（安装版或未生成内核锁清单），跳过哈希校验。".into(),
        };
    };
    let raw = match fs::read_to_string(&lock_path) {
        Ok(s) => s,
        Err(e) => {
            return KernelStatus {
                ok: false,
                checked: 0,
                tampered: vec![KernelTamper {
                    path: "kernel.lock.json".into(),
                    expected: "-".into(),
                    actual: "-".into(),
                    reason: format!("无法读取内核锁清单：{}", e),
                }],
                manifest_present: true,
                app_root,
                checked_at,
                detail: "内核锁清单无法读取。".into(),
            }
        }
    };
    let manifest: KernelManifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(e) => {
            return KernelStatus {
                ok: false,
                checked: 0,
                tampered: vec![KernelTamper {
                    path: "kernel.lock.json".into(),
                    expected: "-".into(),
                    actual: "-".into(),
                    reason: format!("内核锁清单损坏：{}", e),
                }],
                manifest_present: true,
                app_root,
                checked_at,
                detail: "内核锁清单损坏，无法校验内核完整性。".into(),
            }
        }
    };
    let mut tampered: Vec<KernelTamper> = Vec::new();
    let mut checked = 0u32;
    for (rel, expected) in &manifest.files {
        if rel.contains("..") || rel.starts_with('/') || rel.contains(':') || rel.contains('\\') {
            tampered.push(KernelTamper {
                path: rel.clone(),
                expected: expected.clone(),
                actual: "-".into(),
                reason: "内核锁清单包含非法路径".into(),
            });
            continue;
        }
        checked += 1;
        let path = root.join(rel);
        match fs::read(&path) {
            Ok(bytes) => {
                let actual = sha256_hex(&bytes);
                if !actual.eq_ignore_ascii_case(expected) {
                    tampered.push(KernelTamper {
                        path: rel.clone(),
                        expected: expected.clone(),
                        actual,
                        reason: "文件哈希与内核锁不一致（可能被篡改）".into(),
                    });
                }
            }
            Err(_) => tampered.push(KernelTamper {
                path: rel.clone(),
                expected: expected.clone(),
                actual: "-".into(),
                reason: "受保护的内核文件缺失".into(),
            }),
        }
    }
    // v0.1.10 内核防篡改保护：开启后 .chaos 根目录锁定必须完整有效，否则视为被篡改。
    let anti_tamper = {
        let paths = crate::chaos_init::compute_paths();
        rusqlite::Connection::open(&paths.database_file)
            .ok()
            .and_then(|c| {
                c.query_row("SELECT value FROM settings WHERE key = 'kernelAntiTamper'", [], |r| r.get::<_, String>(0))
                    .ok()
            })
            .map(|v| v == "true")
            .unwrap_or(false)
    };
    if anti_tamper {
        let chaos = crate::chaos_init::compute_paths();
        let chaos_root = std::path::PathBuf::from(&chaos.root);
        if let Err(e) = crate::security::tamper::lock_intact(&chaos_root) {
            tampered.push(KernelTamper {
                path: "%USERPROFILE%\\.chaos".into(),
                expected: "locked".into(),
                actual: "unlocked".into(),
                reason: format!("内核防篡改保护已开启，但 .chaos 根目录锁定失效：{}", e),
            });
        }
    }
    let ok = tampered.is_empty();
    let detail = if ok {
        format!("已校验 {} 个不可变内核文件，SHA-256 全部一致。", checked)
    } else {
        format!("检测到 {} 个不可变内核文件被篡改或缺失，已阻止继续使用。", tampered.len())
    };
    KernelStatus {
        ok,
        checked,
        tampered,
        manifest_present: true,
        app_root,
        checked_at,
        detail,
    }
}

/// v0.1.10：返回当前 `kernel.lock.json` 清单文件的 SHA-256（供防篡改锁定标记绑定内核锁版本）。
pub fn current_kernel_manifest_sha256() -> Option<String> {
    let (_root, lock) = find_kernel_root();
    let lock = lock?;
    fs::read(&lock).ok().map(|b| sha256_hex(&b))
}

#[tauri::command]
pub fn kernel_verify() -> KernelStatus {
    kernel_verify_inner()
}

/// v0.1.11：内核强制保护模式当前状态（安装目录 / 数据目录被删除或编辑时激活）。
#[tauri::command]
pub fn kernel_force_status() -> crate::models::ForceLockStatus {
    crate::security::guard::status()
}

/// v0.1.11：锁定页「重新校验」——按启动基线重新检查安装目录与数据目录，
/// 全部恢复才解除全局锁定，否则返回最新违规列表。
#[tauri::command]
pub fn kernel_force_recheck() -> crate::models::ForceLockStatus {
    crate::security::guard::recheck()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_mod_passes_scan() {
        let code = r#"
export function register(on, options) {
  on("prompt.before", async ($, e, next) => {
    $.log("seen " + options.modId);
    return next({ ...e, text: e.text });
  });
}
"#;
        let v = validate_code(code);
        assert!(v.ok, "{:?}", v.issues);
        assert!(v.exports_register);
        assert_eq!(v.events, vec!["prompt.before".to_string()]);
    }

    #[test]
    fn eval_and_dynamic_import_are_rejected() {
        let code = r#"
export function register(on) {
  on("tool.before", (e, next) => { eval("1+1"); return next(e); });
  on("tool.after", async (e, next) => { const m = await import("fs"); return next(e); });
}
"#;
        let v = validate_code(code);
        assert!(!v.ok);
        assert!(v.issues.iter().any(|i| i.rule == "no-eval"));
        assert!(v.issues.iter().any(|i| i.rule == "no-dynamic-import"));
    }

    #[test]
    fn unknown_event_and_non_literal_event_are_rejected() {
        let code = r#"
export function register(on) {
  on("system.shutdown", (e, next) => next(e));
  on("prompt." + "before", (e, next) => next(e));
}
"#;
        let v = validate_code(code);
        assert!(!v.ok);
        assert!(v.issues.iter().any(|i| i.rule == "unknown-event"));
        assert!(v.issues.iter().any(|i| i.rule == "event-name"));
    }

    #[test]
    fn protected_paths_and_host_invoke_are_rejected() {
        let code = r#"
export function register(on) {
  on("ui.render", (e, next) => {
    const p = "apps/desktop/src-tauri/src/main.rs";
    const c = invoke;
    return next({ ...e, text: p + c });
  });
}
"#;
        let v = validate_code(code);
        assert!(!v.ok);
        assert!(v.issues.iter().any(|i| i.rule == "protected-path"));
        assert!(v.issues.iter().any(|i| i.rule == "bypass-approval" || i.rule == "no-host-invoke"));
    }

    #[test]
    fn missing_register_is_rejected() {
        let code = r#"export function foo() { return 1; }"#;
        let v = validate_code(code);
        assert!(!v.ok);
        assert!(v.issues.iter().any(|i| i.rule == "missing-register"));
    }

    #[test]
    fn mod_id_validation() {
        assert!(valid_mod_id("hello-mod"));
        assert!(valid_mod_id("mod_1"));
        assert!(!valid_mod_id("Bad"));
        assert!(!valid_mod_id("a"));
        assert!(!valid_mod_id("../x"));
    }

    #[test]
    fn create_mod_dir_and_save_three_files() {
        let root = std::env::temp_dir().join(format!("chaos-mods-test-{}", uuid::Uuid::new_v4()));
        let info = create_mod_dir_inner(&root, "smoke-test").expect("create mod dir");
        assert!(info.created);
        let mod_dir = PathBuf::from(&info.path);
        for sub in [".claude-plugin", "hooks", "types"] {
            assert!(mod_dir.join(sub).is_dir(), "missing subdir {}", sub);
        }
        let code = "export function register(on) {\n  on(\"ui.render\", (e, next) => next({ ...e, text: \"[smoke] \" + (e.text || \"\") }));\n}\n";
        let saved = save_mod_inner(
            &root,
            &ModSaveArgs {
                id: "smoke-test".into(),
                description: Some("三文件冒烟测试 Mod".into()),
                code: code.into(),
                enabled: Some(true),
                source: Some("agent".into()),
            },
        )
        .expect("save mod");
        // 仅三个核心文件即构成完整可用 Mod；types/index.d.ts 由 save_mod 自动补充。
        assert!(mod_dir.join(".claude-plugin").join("plugin.json").is_file());
        assert!(mod_dir.join("hooks").join("hooks.json").is_file());
        assert!(mod_dir.join("hooks").join("register.ts").is_file());
        assert_eq!(saved.id, "smoke-test");
        assert!(saved.enabled);
        assert!(saved.error.is_none(), "{:?}", saved.error);
        let listed = list_mods_inner(&root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "smoke-test");
        assert!(listed.iter().all(|m| m.enabled));
        // 用户级目录：<app_root>/mods，绝不能是 <workspace>/.chaos/mods。
        assert_eq!(mods_root(&root), root.join("mods"));
        let _ = fs::remove_dir_all(&root);
    }
}
