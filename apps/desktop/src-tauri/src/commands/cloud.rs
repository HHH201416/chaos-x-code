//! v0.1.6 真实云同步（华为云 `chaos-x-server` @ `http://113.44.38.81:3100`）。
//!
//! 设计要点：
//! - 登录后 access / refresh token 使用 AES-256-GCM 加密保存于
//!   `%USERPROFILE%\.chaos\cloud\session.json`，密钥在同目录 `session.key`；
//!   Token、密码、API Key 绝不写入日志、Git、导出文件或任何界面回显。
//! - 本地 SQLite 触发器（见 `db.rs`）把 12 类应用数据（projects / threads /
//!   messages / tool_calls / todos / plans / tasks / knowledge_notes / automations /
//!   settings / provider_metadata / checkpoints）的变更写入 `sync_outbox`，
//!   断网时继续记录，联网后按插入顺序批量 push（带 baseRevision）。
//! - pull 按 `sinceRevision` 增量分页；回放云端数据时关闭触发器避免回环。
//! - v0.1.9：已登录时每 10 秒后台静默拉取一次；登录 / 注册后立即全量同步并
//!   由前端重新加载全部数据（删除 `.chaos` 或换新设备登录即自动恢复）。
//! - 同一对象两端都改：push 返回 conflict，本地保留待解决状态，等待用户选择
//!   `local` / `remote` / `merge` 后再调用 `/api/sync/resolve`。
//! - 绝不包含：API Key、vault、`.env`、代码工作区文件、签名私钥。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use chrono::Utc;
use rand::rngs::OsRng;
use rand::RngCore;
use reqwest::Method;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex as AsyncMutex;

use crate::db;
use crate::models::*;
use crate::security::audit;
use crate::state::{lock, AppState};

/// 生产云同步服务地址（华为云）。测试可通过 `CHAOS_SYNC_BASE_URL` 覆盖。
pub const DEFAULT_CLOUD_BASE_URL: &str = "http://113.44.38.81:3100";

const CLOUD_DIR_NAME: &str = "cloud";
const SESSION_FILE: &str = "session.json";
const STATE_FILE: &str = "state.json";
const DEVICE_FILE: &str = "device.json";
const SESSION_KEY_FILE: &str = "session.key";

const MAX_PUSH_BATCH: usize = 500;
const MAX_PUSH_ROUNDS: usize = 24;
const PULL_PAGE_LIMIT: i64 = 500;
const MAX_PULL_PAGES: usize = 200;
/// 数据变更后自动同步的防抖间隔。
const SYNC_DEBOUNCE_MS: i64 = 5_000;

/// 全量应用数据集合（v0.1.9）：除 API Key / vault / .env / 私钥 / 代码工作区文件 /
/// 审批原文外，工作区、会话、消息、工具调用、待办、计划、任务、知识笔记、自动化、
/// 全部设置、服务商元数据与检查点元数据都参与同步。
const ALL_COLLECTIONS: &[&str] = &[
    "projects",
    "threads",
    "messages",
    "tool_calls",
    "todos",
    "plans",
    "tasks",
    "knowledge_notes",
    "automations",
    "settings",
    "provider_metadata",
    "checkpoints",
];

/// 已登录时后台自动增量拉取的间隔（即使本机没有待推送改动，也会定期拉取其他设备的修改）。
const AUTO_PULL_INTERVAL_MS: i64 = 10_000;

/// 串行化所有会修改同步状态的操作（手动同步、自动同步、冲突解决）。
static CLOUD_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn default_schema() -> u32 {
    1
}

fn cloud_dir(state: &AppState) -> PathBuf {
    state.app_root().join(CLOUD_DIR_NAME)
}

fn base_url() -> String {
    std::env::var("CHAOS_SYNC_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| DEFAULT_CLOUD_BASE_URL.to_string())
}

/* ============================ 文件与加密工具 ============================ */

fn read_json_file<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入 {} 失败：{}", path.display(), e))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("替换 {} 失败：{}", path.display(), e))
}

fn load_or_create_session_key(cloud_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(cloud_dir).map_err(|e| format!("创建云同步配置目录失败：{}", e))?;
    let key_path = cloud_dir.join(SESSION_KEY_FILE);
    if key_path.exists() {
        let raw = fs::read_to_string(&key_path).map_err(|e| format!("读取会话密钥失败：{}", e))?;
        let bytes = B64.decode(raw.trim()).map_err(|_| "会话密钥格式损坏".to_string())?;
        if bytes.len() != 32 {
            return Err("会话密钥长度无效".into());
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&bytes);
        return Ok(key);
    }
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    fs::write(&key_path, B64.encode(key)).map_err(|e| format!("写入会话密钥失败：{}", e))?;
    Ok(key)
}

fn encrypt_secret(cloud_dir: &Path, plaintext: &str) -> Result<String, String> {
    let key = load_or_create_session_key(cloud_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化加密器失败".to_string())?;
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_bytes())
        .map_err(|_| "加密会话令牌失败".to_string())?;
    let mut payload = Vec::with_capacity(12 + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    Ok(B64.encode(payload))
}

fn decrypt_secret(cloud_dir: &Path, encoded: &str) -> Result<String, String> {
    let key = load_or_create_session_key(cloud_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化解密器失败".to_string())?;
    let payload = B64.decode(encoded.trim()).map_err(|_| "会话令牌数据损坏".to_string())?;
    if payload.len() < 13 {
        return Err("会话令牌数据损坏".into());
    }
    let (nonce_bytes, ct) = payload.split_at(12);
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ct)
        .map_err(|_| "解密会话令牌失败".to_string())?;
    String::from_utf8(plain).map_err(|_| "会话令牌不是有效文本".to_string())
}

/* ============================ 本地会话 / 设备 / 状态文件 ============================ */

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SessionAccount {
    #[serde(default)]
    id: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    #[serde(default = "default_schema")]
    schema_version: u32,
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    account: Option<SessionAccount>,
    /// AES-256-GCM 加密后的 access token（base64），绝不落明文。
    #[serde(default)]
    access_token_enc: Option<String>,
    /// AES-256-GCM 加密后的 refresh token（base64），绝不落明文。
    #[serde(default)]
    refresh_token_enc: Option<String>,
    #[serde(default)]
    logged_in: bool,
    #[serde(default)]
    updated_at: Option<String>,
}

impl Default for SessionFile {
    fn default() -> Self {
        Self {
            schema_version: 1,
            base_url: String::new(),
            account: None,
            access_token_enc: None,
            refresh_token_enc: None,
            logged_in: false,
            updated_at: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct DeviceFile {
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    platform: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct StateFile {
    #[serde(default = "default_schema")]
    schema_version: u32,
    /// logged_out | syncing | synced | offline | conflict
    #[serde(default)]
    status: String,
    #[serde(default)]
    last_sync_at: Option<String>,
    #[serde(default)]
    last_result: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
    /// 已拉取到的服务端 revision 游标（增量 pull 的 sinceRevision）。
    #[serde(default)]
    revision: i64,
    #[serde(default)]
    conflicts: Vec<CloudConflict>,
    #[serde(default)]
    last_attempt_at: Option<String>,
    /// 同步账本所属账号：切换账号时重置游标与冲突。
    #[serde(default)]
    account_id: Option<String>,
    #[serde(default)]
    consecutive_failures: u32,
    /// 下次允许自动重试的时间（毫秒时间戳，指数退避）。
    #[serde(default)]
    next_retry_ms: i64,
}

impl Default for StateFile {
    fn default() -> Self {
        Self {
            schema_version: 1,
            status: "logged_out".into(),
            last_sync_at: None,
            last_result: None,
            last_error: None,
            revision: 0,
            conflicts: Vec::new(),
            last_attempt_at: None,
            account_id: None,
            consecutive_failures: 0,
            next_retry_ms: 0,
        }
    }
}

fn load_session(cloud_dir: &Path) -> SessionFile {
    read_json_file::<SessionFile>(&cloud_dir.join(SESSION_FILE)).unwrap_or_default()
}

fn save_session(cloud_dir: &Path, session: &SessionFile) -> Result<(), String> {
    let v = serde_json::to_value(session).map_err(|e| e.to_string())?;
    write_json_atomic(&cloud_dir.join(SESSION_FILE), &v)
}

fn load_state(cloud_dir: &Path) -> StateFile {
    let mut st = read_json_file::<StateFile>(&cloud_dir.join(STATE_FILE)).unwrap_or_default();
    if st.status.is_empty() {
        st.status = "logged_out".into();
    }
    st
}

fn save_state(cloud_dir: &Path, st: &StateFile) -> Result<(), String> {
    let v = serde_json::to_value(st).map_err(|e| e.to_string())?;
    write_json_atomic(&cloud_dir.join(STATE_FILE), &v)
}

fn default_device_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(v) = std::env::var(key) {
            let t = v.trim();
            if !t.is_empty() {
                return t.chars().take(60).collect();
            }
        }
    }
    "Windows 设备".to_string()
}

fn load_or_create_device(cloud_dir: &Path) -> Result<DeviceFile, String> {
    let path = cloud_dir.join(DEVICE_FILE);
    let mut d = read_json_file::<DeviceFile>(&path).unwrap_or_default();
    let mut dirty = !path.exists();
    if d.device_id.trim().is_empty() {
        d.device_id = uuid::Uuid::new_v4().to_string();
        dirty = true;
    }
    if d.device_name.trim().is_empty() {
        d.device_name = default_device_name();
        dirty = true;
    }
    if d.platform.trim().is_empty() {
        d.platform = std::env::consts::OS.to_string();
        dirty = true;
    }
    if dirty {
        let v = serde_json::to_value(&d).map_err(|e| e.to_string())?;
        write_json_atomic(&path, &v)?;
    }
    Ok(d)
}

fn save_device(cloud_dir: &Path, d: &DeviceFile) -> Result<(), String> {
    let v = serde_json::to_value(d).map_err(|e| e.to_string())?;
    write_json_atomic(&cloud_dir.join(DEVICE_FILE), &v)
}

fn session_logged_in(s: &SessionFile) -> bool {
    s.logged_in
        && s.account.as_ref().map(|a| !a.id.is_empty()).unwrap_or(false)
        && (s.access_token_enc.is_some() || s.refresh_token_enc.is_some())
}

fn backoff_ms(failures: u32) -> i64 {
    5_000i64.saturating_mul(1i64 << failures.min(4)).min(60_000)
}

fn account_view(cloud_dir: &Path) -> CloudAccount {
    let session = load_session(cloud_dir);
    let device = load_or_create_device(cloud_dir).unwrap_or_default();
    let logged_in = session_logged_in(&session);
    let acc = session.account.clone().unwrap_or_default();
    CloudAccount {
        id: acc.id,
        email: acc.email,
        display_name: acc.display_name,
        username: acc.username,
        created_at: acc.created_at,
        logged_in,
        base_url: base_url(),
        device_id: device.device_id,
        device_name: device.device_name,
    }
}

/* ============================ HTTP 客户端 ============================ */

#[derive(Debug, Clone, PartialEq)]
enum ApiErrorKind {
    Offline,
    Auth,
    Http,
}

#[derive(Debug, Clone)]
struct ApiError {
    kind: ApiErrorKind,
    status: Option<u16>,
    code: String,
    message: String,
}

impl ApiError {
    fn auth(code: &str, message: &str) -> Self {
        Self {
            kind: ApiErrorKind::Auth,
            status: Some(401),
            code: code.to_string(),
            message: message.to_string(),
        }
    }
    fn http(code: &str, message: String) -> Self {
        Self {
            kind: ApiErrorKind::Http,
            status: None,
            code: code.to_string(),
            message,
        }
    }
}

struct Api {
    base: String,
    client: reqwest::Client,
}

impl Api {
    fn new(base: &str) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .user_agent(format!("ChaosXCode/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("初始化网络客户端失败：{}", e))?;
        Ok(Self {
            base: base.trim_end_matches('/').to_string(),
            client,
        })
    }

    async fn send(&self, method: Method, path: &str, bearer: Option<&str>, body: Option<&Value>) -> Result<Value, ApiError> {
        let url = format!("{}{}", self.base, path);
        let mut req = self.client.request(method, &url);
        if let Some(token) = bearer {
            req = req.bearer_auth(token);
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        let resp = req.send().await.map_err(|e| {
            let detail = if e.is_timeout() {
                "请求超时".to_string()
            } else if e.is_connect() {
                "连接失败".to_string()
            } else {
                "网络不可用".to_string()
            };
            ApiError {
                kind: ApiErrorKind::Offline,
                status: None,
                code: "OFFLINE".into(),
                message: format!("无法连接云同步服务器（{}，{}）", self.base, detail),
            }
        })?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if status.is_success() {
            if value.is_null() {
                return Ok(json!({}));
            }
            return Ok(value);
        }
        let code = value
            .pointer("/error/code")
            .and_then(|v| v.as_str())
            .unwrap_or("HTTP_ERROR")
            .to_string();
        let message = value
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("服务器返回错误（HTTP {}）", status.as_u16()));
        let kind = if status.as_u16() == 401 {
            ApiErrorKind::Auth
        } else {
            ApiErrorKind::Http
        };
        Err(ApiError {
            kind,
            status: Some(status.as_u16()),
            code,
            message,
        })
    }
}

/* ============================ 同步引擎（会话 + 请求） ============================ */

struct SyncEngine {
    cloud_dir: PathBuf,
    base: String,
    device: DeviceFile,
    session: SessionFile,
    api: Api,
    access_token: Option<String>,
    refresh_token: Option<String>,
}

impl SyncEngine {
    fn load(cloud_dir: &Path) -> Result<Self, String> {
        let base = base_url();
        let device = load_or_create_device(cloud_dir)?;
        let mut session = load_session(cloud_dir);
        // 上次异常退出可能遗留 syncing 状态，启动加载时归一化。
        let mut st = load_state(cloud_dir);
        if st.status == "syncing" {
            st.status = "synced".into();
            let _ = save_state(cloud_dir, &st);
        }
        let access = session
            .access_token_enc
            .as_deref()
            .and_then(|e| decrypt_secret(cloud_dir, e).ok());
        let refresh = session
            .refresh_token_enc
            .as_deref()
            .and_then(|e| decrypt_secret(cloud_dir, e).ok());
        if session.logged_in && access.is_none() && refresh.is_none() {
            session.logged_in = false;
        }
        let api = Api::new(&base)?;
        Ok(Self {
            cloud_dir: cloud_dir.to_path_buf(),
            base,
            device,
            session,
            api,
            access_token: access,
            refresh_token: refresh,
        })
    }

    fn is_logged_in(&self) -> bool {
        self.session.logged_in
            && self.session.account.as_ref().map(|a| !a.id.is_empty()).unwrap_or(false)
            && (self.access_token.is_some() || self.refresh_token.is_some())
    }

    /// 保存登录会话（令牌加密落盘），并在切换账号时重置同步游标。
    fn store_session(&mut self, resp: &Value) -> Result<(), String> {
        let user = resp.get("user").cloned().unwrap_or(Value::Null);
        let access = val_str(resp, "accessToken");
        let refresh = val_str(resp, "refreshToken");
        if val_str(&user, "id").is_empty() || access.is_empty() || refresh.is_empty() {
            return Err("服务器返回的登录凭据不完整".into());
        }
        let display_name = {
            let dn = val_str(&user, "displayName");
            if dn.is_empty() {
                val_str(&user, "username")
            } else {
                dn
            }
        };
        let account = SessionAccount {
            id: val_str(&user, "id"),
            email: val_str(&user, "email"),
            display_name,
            username: val_str(&user, "username"),
            created_at: val_str(&user, "createdAt"),
        };
        self.session.schema_version = 1;
        self.session.base_url = self.base.clone();
        self.session.account = Some(account.clone());
        self.session.access_token_enc = Some(encrypt_secret(&self.cloud_dir, &access)?);
        self.session.refresh_token_enc = Some(encrypt_secret(&self.cloud_dir, &refresh)?);
        self.session.logged_in = true;
        self.session.updated_at = Some(db::now_iso());
        save_session(&self.cloud_dir, &self.session)?;
        self.access_token = Some(access);
        self.refresh_token = Some(refresh);

        // 切换账号时重置拉取游标与冲突记录；离线 outbox 与本地数据保持不动。
        let mut st = load_state(&self.cloud_dir);
        if st.account_id.as_deref() != Some(account.id.as_str()) {
            st.account_id = Some(account.id.clone());
            st.revision = 0;
            st.conflicts.clear();
            st.status = "synced".into();
            st.last_error = None;
            st.last_result = None;
            st.consecutive_failures = 0;
            st.next_retry_ms = 0;
            let _ = save_state(&self.cloud_dir, &st);
        }
        Ok(())
    }

    /// 清除本地令牌（退出登录 / 令牌失效 / 删除账号），不删除任何本地业务数据。
    fn clear_login(&mut self) {
        self.session.logged_in = false;
        self.session.access_token_enc = None;
        self.session.refresh_token_enc = None;
        self.session.updated_at = Some(db::now_iso());
        self.access_token = None;
        self.refresh_token = None;
        let _ = save_session(&self.cloud_dir, &self.session);
        let mut st = load_state(&self.cloud_dir);
        st.status = "logged_out".into();
        st.last_result = None;
        let _ = save_state(&self.cloud_dir, &st);
    }

    async fn refresh_tokens(&mut self) -> Result<(), ApiError> {
        let Some(refresh) = self.refresh_token.clone() else {
            return Err(ApiError::auth("SESSION_EXPIRED", "登录已失效，请重新登录"));
        };
        let body = json!({ "refreshToken": refresh, "deviceId": self.device.device_id });
        match self.api.send(Method::POST, "/api/auth/refresh", None, Some(&body)).await {
            Ok(v) => {
                self.store_session(&v).map_err(|e| ApiError::http("STORE_SESSION_FAILED", e))?;
                Ok(())
            }
            Err(e) if e.kind == ApiErrorKind::Auth => {
                self.clear_login();
                Err(ApiError::auth("SESSION_EXPIRED", "登录已失效，请重新登录"))
            }
            Err(e) => Err(e),
        }
    }

    /// 带鉴权的 JSON 请求：access token 过期（401）时自动 refresh 并重试一次。
    async fn auth_json(&mut self, method: Method, path: &str, body: Option<Value>) -> Result<Value, ApiError> {
        if self.access_token.is_none() {
            self.refresh_tokens().await?;
        }
        let access = self.access_token.clone().unwrap_or_default();
        match self.api.send(method.clone(), path, Some(&access), body.as_ref()).await {
            Err(e) if e.kind == ApiErrorKind::Auth && e.code != "ACCOUNT_DISABLED" => {
                self.refresh_tokens().await?;
                let access2 = self.access_token.clone().unwrap_or_default();
                self.api.send(method, path, Some(&access2), body.as_ref()).await
            }
            other => other,
        }
    }

    async fn register_device_on_server(&mut self) -> Result<CloudDevice, ApiError> {
        let body = json!({
            "deviceId": self.device.device_id,
            "deviceName": self.device.device_name,
            "platform": self.device.platform,
        });
        let resp = self.auth_json(Method::POST, "/api/devices/register", Some(body)).await?;
        let d = resp.get("device").cloned().unwrap_or(Value::Null);
        let new_id = val_str(&d, "id");
        if !new_id.is_empty() && new_id != self.device.device_id {
            // 设备 id 已被其他账号占用时服务端会重新分配，这里同步更新本地设备 id。
            self.device.device_id = new_id.clone();
            let _ = save_device(&self.cloud_dir, &self.device);
        }
        Ok(CloudDevice {
            id: new_id,
            device_name: val_str(&d, "deviceName"),
            platform: val_str(&d, "platform"),
            last_seen_at: val_str(&d, "lastSeenAt"),
            created_at: val_str(&d, "createdAt"),
            current: true,
        })
    }

    /// 同步失败统一收尾：更新状态（离线 / 登录失效 / 服务端错误）并返回结果。
    fn fail_result(
        &mut self,
        conn: &Mutex<Connection>,
        st: &mut StateFile,
        err: ApiError,
        emit: Option<&(dyn Fn(&SyncState) + Send + Sync)>,
    ) -> SyncResult {
        st.last_attempt_at = Some(db::now_iso());
        let message = match err.kind {
            ApiErrorKind::Offline => {
                st.status = "offline".into();
                st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                st.next_retry_ms = now_ms() + backoff_ms(st.consecutive_failures);
                format!(
                    "无法连接云同步服务器（{}），本地修改已保存在离线队列，联网后会自动补同步",
                    self.base
                )
            }
            ApiErrorKind::Auth => {
                let msg = if err.code == "ACCOUNT_DISABLED" {
                    "账号不存在或已注销，请重新登录".to_string()
                } else {
                    err.message.clone()
                };
                self.clear_login();
                st.status = "logged_out".into();
                st.consecutive_failures = 0;
                st.next_retry_ms = 0;
                msg
            }
            ApiErrorKind::Http => {
                st.status = if st.conflicts.is_empty() { "synced".into() } else { "conflict".into() };
                st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                st.next_retry_ms = now_ms() + backoff_ms(st.consecutive_failures);
                format!("云同步失败：{}", err.message)
            }
        };
        st.last_error = Some(message.clone());
        let _ = save_state(&self.cloud_dir, st);
        let view = emit_current(conn, &self.cloud_dir, emit);
        SyncResult {
            ok: false,
            message,
            state: view,
            pulled: 0,
            pushed: 0,
        }
    }
}

fn emit_current(
    conn: &Mutex<Connection>,
    cloud_dir: &Path,
    emit: Option<&(dyn Fn(&SyncState) + Send + Sync)>,
) -> SyncState {
    let view = {
        let c = lock(conn);
        build_sync_state(&c, cloud_dir)
    };
    if let Some(f) = emit {
        f(&view);
    }
    view
}

fn build_sync_state(conn: &Connection, cloud_dir: &Path) -> SyncState {
    let session = load_session(cloud_dir);
    let device = load_or_create_device(cloud_dir).unwrap_or_default();
    let st = load_state(cloud_dir);
    let logged_in = session_logged_in(&session);
    let pending = pending_outbox_count(conn).unwrap_or(0);
    let counts = compute_synced_counts(conn);
    let status = if !logged_in {
        "logged_out".to_string()
    } else if !st.conflicts.is_empty() {
        "conflict".to_string()
    } else if st.status == "offline" {
        "offline".to_string()
    } else if st.status == "syncing" {
        "syncing".to_string()
    } else {
        "synced".to_string()
    };
    SyncState {
        status,
        last_sync_at: st.last_sync_at,
        last_result: st.last_result,
        last_error: st.last_error,
        revision: st.revision,
        synced_counts: counts,
        pending_outbox: pending,
        conflicts: if logged_in { st.conflicts } else { Vec::new() },
        base_url: base_url(),
        device_id: device.device_id,
        device_name: device.device_name,
        account_id: if logged_in {
            session.account.map(|a| a.id)
        } else {
            None
        },
        last_attempt_at: st.last_attempt_at,
    }
}

/* ============================ 值解析辅助 ============================ */

fn val_str(v: &Value, key: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    match v.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn val_i64(v: &Value, key: &str, default: i64) -> i64 {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(default),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(default),
        _ => default,
    }
}

fn val_bool(v: &Value, key: &str, default: bool) -> bool {
    match v.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(Value::String(s)) => matches!(s.as_str(), "true" | "1" | "yes"),
        _ => default,
    }
}

fn is_known_collection(c: &str) -> bool {
    ALL_COLLECTIONS.contains(&c)
}

/* ============================ outbox / 账本 ============================ */

#[derive(Debug, Clone)]
struct PushedRef {
    collection: String,
    object_id: String,
    op: String,
    payload_json: Option<String>,
    updated_at: String,
}

#[derive(Debug, Default)]
struct PushStats {
    applied: usize,
    unchanged: usize,
    conflicts: usize,
    rejected: usize,
    errors: Vec<String>,
}

#[derive(Debug, Default)]
struct PullStats {
    applied: usize,
    skipped: usize,
    conflicts_seen: usize,
    errors: Vec<String>,
}

#[derive(Debug, Default)]
struct ResolveStats {
    resolved: usize,
    rejected: usize,
    errors: Vec<String>,
}

fn pending_outbox_count(conn: &Connection) -> Result<i64, String> {
    conn.query_row("SELECT COUNT(*) FROM sync_outbox", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

fn latest_outbox_ms(conn: &Connection) -> i64 {
    let text: Option<String> = conn
        .query_row("SELECT MAX(updated_at) FROM sync_outbox", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    text.and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

fn compute_synced_counts(conn: &Connection) -> Value {
    let mut counts = serde_json::Map::new();
    for c in ALL_COLLECTIONS {
        counts.insert((*c).to_string(), json!(0));
    }
    if let Ok(mut stmt) = conn.prepare("SELECT collection, COUNT(*) FROM sync_revisions WHERE deleted = 0 GROUP BY collection") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))) {
            for (collection, n) in rows.flatten() {
                counts.insert(collection, json!(n));
            }
        }
    }
    Value::Object(counts)
}

fn upsert_sync_revision(
    conn: &Connection,
    collection: &str,
    object_id: &str,
    revision: i64,
    updated_at: &str,
    deleted: bool,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO sync_revisions (collection, object_id, revision, updated_at, deleted) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(collection, object_id) DO UPDATE SET
           revision = MAX(sync_revisions.revision, excluded.revision),
           updated_at = excluded.updated_at,
           deleted = excluded.deleted",
        params![collection, object_id, revision, updated_at, if deleted { 1 } else { 0 }],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// 仅在 outbox 行自推送以来未被本地再次修改时删除；否则保留并更新 base_revision。
fn settle_outbox(conn: &Connection, p: &PushedRef, new_base: Option<i64>) -> Result<bool, String> {
    let n = conn
        .execute(
            "DELETE FROM sync_outbox WHERE collection = ?1 AND object_id = ?2 AND updated_at = ?3 AND op = ?4 AND COALESCE(payload_json, '') = ?5",
            params![
                p.collection,
                p.object_id,
                p.updated_at,
                p.op,
                p.payload_json.as_deref().unwrap_or("")
            ],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        if let Some(rev) = new_base {
            // 推送期间本地又有新修改：保留 outbox，并以最新服务端 revision 作为新基线。
            conn.execute(
                "UPDATE sync_outbox SET base_revision = ?1, last_error = NULL WHERE collection = ?2 AND object_id = ?3",
                params![rev, p.collection, p.object_id],
            )
            .map_err(|e| e.to_string())?;
        }
        return Ok(false);
    }
    Ok(true)
}

fn collect_push_batch(conn: &Connection, limit: usize) -> Result<(Vec<Value>, Vec<PushedRef>, Vec<String>), String> {
    let rows: Vec<(String, String, String, Option<String>, Option<i64>, String)> = {
        let mut stmt = conn
            .prepare("SELECT collection, object_id, op, payload_json, base_revision, updated_at FROM sync_outbox ORDER BY id ASC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map(params![limit as i64], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
            })
            .map_err(|e| e.to_string())?;
        mapped.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    let mut objects = Vec::new();
    let mut refs = Vec::new();
    let mut errors = Vec::new();
    for (collection, object_id, op, payload_json, base_revision, updated_at) in rows {
        if op == "delete" {
            objects.push(json!({
                "collection": collection,
                "objectId": object_id,
                "deleted": true,
                "baseRevision": base_revision,
                "updatedAt": updated_at,
            }));
        } else {
            let parsed: Option<Value> = payload_json
                .as_deref()
                .and_then(|p| serde_json::from_str::<Value>(p).ok())
                .filter(|v| v.is_object());
            let Some(payload) = parsed else {
                let _ = conn.execute(
                    "DELETE FROM sync_outbox WHERE collection = ?1 AND object_id = ?2",
                    params![collection, object_id],
                );
                errors.push(format!("本地对象 {}/{} 的同步数据无效，已跳过", collection, object_id));
                continue;
            };
            objects.push(json!({
                "collection": collection,
                "objectId": object_id,
                "deleted": false,
                "payload": payload,
                "baseRevision": base_revision,
                "updatedAt": updated_at,
            }));
        }
        refs.push(PushedRef {
            collection,
            object_id,
            op,
            payload_json,
            updated_at,
        });
    }
    Ok((objects, refs, errors))
}

fn upsert_conflict(conflicts: &mut Vec<CloudConflict>, conflict: CloudConflict) {
    if let Some(existing) = conflicts
        .iter_mut()
        .find(|c| c.collection == conflict.collection && c.object_id == conflict.object_id)
    {
        *existing = conflict;
    } else {
        conflicts.push(conflict);
    }
}

fn local_conflict_value(conn: &Connection, collection: &str, object_id: &str, client: &Value) -> Value {
    let row: Option<(String, Option<String>, Option<i64>, String)> = conn
        .query_row(
            "SELECT op, payload_json, base_revision, updated_at FROM sync_outbox WHERE collection = ?1 AND object_id = ?2",
            params![collection, object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .ok()
        .flatten();
    match row {
        Some((op, payload_json, base_rev, updated_at)) => {
            let deleted = op == "delete";
            let payload = if deleted {
                Value::Null
            } else {
                payload_json
                    .as_deref()
                    .and_then(|p| serde_json::from_str::<Value>(p).ok())
                    .unwrap_or(Value::Null)
            };
            json!({
                "deleted": deleted,
                "payload": payload,
                "baseRevision": base_rev,
                "updatedAt": updated_at,
            })
        }
        None => json!({
            "deleted": client.get("deleted").and_then(|v| v.as_bool()).unwrap_or(false),
            "payload": client.get("payload").cloned().unwrap_or(Value::Null),
            "baseRevision": client.get("baseRevision").cloned().unwrap_or(Value::Null),
            "updatedAt": client.get("updatedAt").cloned().unwrap_or(Value::Null),
        }),
    }
}

/// 处理 `/api/sync/push` 的返回：applied / unchanged 落账并清 outbox，
/// conflicts 记录到状态文件并保留本地待同步数据，rejected 记录错误并移除。
fn apply_push_result(conn: &Connection, st: &mut StateFile, pushed: &[PushedRef], resp: &Value) -> Result<PushStats, String> {
    let mut stats = PushStats::default();
    let now = db::now_iso();
    for key in ["applied", "unchanged"] {
        if let Some(arr) = resp.get(key).and_then(|v| v.as_array()) {
            for it in arr {
                let collection = val_str(it, "collection");
                let object_id = val_str(it, "objectId");
                if collection.is_empty() || object_id.is_empty() {
                    continue;
                }
                let revision = val_i64(it, "revision", 0);
                let updated = {
                    let u = val_str(it, "updatedAt");
                    if u.is_empty() {
                        now.clone()
                    } else {
                        u
                    }
                };
                let deleted = val_bool(it, "deleted", false);
                upsert_sync_revision(conn, &collection, &object_id, revision, &updated, deleted)?;
                if let Some(p) = pushed
                    .iter()
                    .find(|p| p.collection == collection && p.object_id == object_id)
                {
                    settle_outbox(conn, p, Some(revision))?;
                }
                if key == "applied" {
                    stats.applied += 1;
                } else {
                    stats.unchanged += 1;
                }
            }
        }
    }
    if let Some(arr) = resp.get("conflicts").and_then(|v| v.as_array()) {
        for it in arr {
            let collection = val_str(it, "collection");
            let object_id = val_str(it, "objectId");
            if collection.is_empty() || object_id.is_empty() {
                continue;
            }
            let server = it.get("server").cloned().unwrap_or(Value::Null);
            let client = it.get("client").cloned().unwrap_or(Value::Null);
            let local = local_conflict_value(conn, &collection, &object_id, &client);
            upsert_conflict(
                &mut st.conflicts,
                CloudConflict {
                    collection,
                    object_id,
                    detected_at: now.clone(),
                    server,
                    local,
                },
            );
            if let Some(p) = pushed
                .iter()
                .find(|p| p.collection == val_str(it, "collection") && p.object_id == val_str(it, "objectId"))
            {
                let _ = conn.execute(
                    "UPDATE sync_outbox SET last_error = 'conflict' WHERE collection = ?1 AND object_id = ?2 AND updated_at = ?3",
                    params![p.collection, p.object_id, p.updated_at],
                );
            }
            stats.conflicts += 1;
        }
    }
    if let Some(arr) = resp.get("rejected").and_then(|v| v.as_array()) {
        for it in arr {
            let collection = val_str(it, "collection");
            let object_id = val_str(it, "objectId");
            let message = {
                let m = val_str(it, "message");
                if m.is_empty() {
                    "服务器拒绝同步该对象".to_string()
                } else {
                    m
                }
            };
            if let Some(p) = pushed
                .iter()
                .find(|p| p.collection == collection && p.object_id == object_id)
            {
                // 服务端明确拒绝（如敏感字段 / 非法集合）：不再无限重试，保留本地数据并记录错误。
                settle_outbox(conn, p, None)?;
            }
            stats.rejected += 1;
            stats.errors.push(format!("{} {}：{}", collection, object_id, message));
        }
    }
    Ok(stats)
}

/* ============================ 云端对象回放到本地 ============================ */

/// 在关闭同步触发器的前提下执行一段本地写入并包在事务里。
fn with_applying<T>(conn: &Connection, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    conn.execute("UPDATE sync_apply_guard SET applying = 1 WHERE id = 1", [])
        .map_err(|e| format!("打开同步回放保护失败：{}", e))?;
    let result = match conn.unchecked_transaction() {
        Ok(tx) => {
            let r = f(&tx);
            match r {
                Ok(v) => tx.commit().map(|_| v).map_err(|e| format!("提交同步数据失败：{}", e)),
                Err(e) => {
                    let _ = tx.rollback();
                    Err(e)
                }
            }
        }
        Err(e) => Err(format!("开启本地事务失败：{}", e)),
    };
    let reset = conn.execute("UPDATE sync_apply_guard SET applying = 0 WHERE id = 1", []);
    match (result, reset) {
        (Ok(v), Ok(_)) => Ok(v),
        (Ok(_), Err(e)) => Err(format!("关闭同步回放保护失败：{}", e)),
        (Err(e), _) => Err(e),
    }
}

fn delete_local_object(conn: &Connection, collection: &str, object_id: &str) -> Result<(), String> {
    match collection {
        "projects" => {
            conn.execute("DELETE FROM projects WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "threads" => {
            conn.execute("DELETE FROM threads WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "messages" => {
            conn.execute("DELETE FROM messages WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "tool_calls" => {
            conn.execute("DELETE FROM tool_calls WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "todos" => {
            conn.execute("DELETE FROM todos WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "plans" => {
            conn.execute("DELETE FROM plans WHERE thread_id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "tasks" => {
            conn.execute("DELETE FROM tasks WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "knowledge_notes" => {
            conn.execute("DELETE FROM knowledge_notes WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "automations" => {
            conn.execute("DELETE FROM automations WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "settings" => {
            conn.execute("DELETE FROM settings WHERE key = ?1", params![object_id])
                .map_err(|e| e.to_string())?;
        }
        "provider_metadata" => {
            conn.execute("DELETE FROM providers WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        "checkpoints" => {
            conn.execute("DELETE FROM checkpoints WHERE id = ?1", params![object_id]).map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    Ok(())
}

fn upsert_local_object(
    conn: &Connection,
    collection: &str,
    object_id: &str,
    payload: &Value,
    updated_at: &str,
) -> Result<(), String> {
    if !payload.is_object() {
        return Err("payload 不是 JSON 对象".into());
    }
    match collection {
        "projects" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let path = val_str(payload, "path");
            if path.trim().is_empty() {
                return Err("project 缺少 path".into());
            }
            let name = {
                let v = val_str(payload, "name");
                if v.is_empty() { "未命名工作区".to_string() } else { v }
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let opened = {
                let v = val_str(payload, "lastOpenedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            // projects.path 唯一：若本机已用另一个 id 打开了同一路径，先移除旧记录避免约束冲突。
            conn.execute("DELETE FROM projects WHERE path = ?1 AND id <> ?2", params![path, id])
                .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path,
                   created_at = excluded.created_at, last_opened_at = excluded.last_opened_at",
                params![id, name, path, created, opened],
            )
            .map_err(|e| e.to_string())?;
        }
        "threads" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let title = {
                let v = val_str(payload, "title");
                if v.is_empty() { "新会话".to_string() } else { v }
            };
            let status = {
                let v = val_str(payload, "status");
                if v.is_empty() { "idle".to_string() } else { v }
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let updated = {
                let v = val_str(payload, "updatedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO threads (id, project_id, title, provider_id, model, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, title = excluded.title,
                   provider_id = excluded.provider_id, model = excluded.model, status = excluded.status,
                   created_at = excluded.created_at, updated_at = excluded.updated_at",
                params![
                    id,
                    opt_str(payload, "projectId"),
                    title,
                    opt_str(payload, "providerId"),
                    opt_str(payload, "model"),
                    status,
                    created,
                    updated
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "messages" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let thread_id = val_str(payload, "threadId");
            if thread_id.is_empty() {
                return Err("message 缺少 threadId".into());
            }
            let role = {
                let v = val_str(payload, "role");
                if v.is_empty() { "assistant".to_string() } else { v }
            };
            let content = val_str(payload, "content");
            let reasoning = opt_str(payload, "reasoning");
            let tool_calls: Option<String> = match payload.get("toolCalls") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.to_string()),
            };
            let tool_call_id = opt_str(payload, "toolCallId");
            let reasoning_ms: Option<i64> = match payload.get("reasoningMs") {
                Some(Value::Number(n)) => n.as_i64(),
                Some(Value::String(s)) => s.parse::<i64>().ok(),
                _ => None,
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO messages (id, thread_id, role, content, reasoning, tool_calls, tool_call_id, reasoning_ms, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, role = excluded.role,
                   content = excluded.content, reasoning = excluded.reasoning, tool_calls = excluded.tool_calls,
                   tool_call_id = excluded.tool_call_id, reasoning_ms = excluded.reasoning_ms,
                   created_at = excluded.created_at",
                params![id, thread_id, role, content, reasoning, tool_calls, tool_call_id, reasoning_ms, created],
            )
            .map_err(|e| e.to_string())?;
        }
        "tool_calls" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let name = val_str(payload, "name");
            let arguments = match payload.get("arguments") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => "{}".to_string(),
                Some(other) => other.to_string(),
            };
            let status = {
                let v = val_str(payload, "status");
                if v.is_empty() { "done".to_string() } else { v }
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO tool_calls (id, thread_id, name, arguments, status, result, error, approval_id, checkpoint_id, created_at, finished_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, name = excluded.name,
                   arguments = excluded.arguments, status = excluded.status, result = excluded.result,
                   error = excluded.error, approval_id = excluded.approval_id, checkpoint_id = excluded.checkpoint_id,
                   created_at = excluded.created_at, finished_at = excluded.finished_at",
                params![
                    id,
                    opt_str(payload, "threadId"),
                    name,
                    arguments,
                    status,
                    opt_str(payload, "result"),
                    opt_str(payload, "error"),
                    opt_str(payload, "approvalId"),
                    opt_str(payload, "checkpointId"),
                    created,
                    opt_str(payload, "finishedAt")
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "plans" => {
            let thread_id = {
                let v = val_str(payload, "threadId");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            if thread_id.is_empty() {
                return Err("plan 缺少 threadId".into());
            }
            let steps = match payload.get("stepsJson") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(_)) => payload.get("stepsJson").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                Some(Value::Null) | None => match payload.get("steps") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(_)) => payload.get("steps").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                    _ => "[]".into(),
                },
                Some(other) => other.to_string(),
            };
            conn.execute(
                "INSERT INTO plans (thread_id, steps_json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(thread_id) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at",
                params![thread_id, steps, updated_at],
            )
            .map_err(|e| e.to_string())?;
        }
        "tasks" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let title = val_str(payload, "title");
            let status = {
                let v = val_str(payload, "status");
                if v.is_empty() { "completed".to_string() } else { v }
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let updated = {
                let v = val_str(payload, "updatedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, title = excluded.title,
                   status = excluded.status, created_at = excluded.created_at, updated_at = excluded.updated_at",
                params![id, opt_str(payload, "threadId"), title, status, created, updated],
            )
            .map_err(|e| e.to_string())?;
        }
        "knowledge_notes" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let title = val_str(payload, "title");
            let content = val_str(payload, "content");
            let tags = match payload.get("tags") {
                Some(Value::String(s)) => if s.trim().is_empty() { "[]".to_string() } else { s.clone() },
                Some(Value::Array(_)) => payload.get("tags").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                _ => "[]".to_string(),
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let updated = {
                let v = val_str(payload, "updatedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO knowledge_notes (id, title, content, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
                   tags = excluded.tags, created_at = excluded.created_at, updated_at = excluded.updated_at",
                params![id, title, content, tags, created, updated],
            )
            .map_err(|e| e.to_string())?;
        }
        "automations" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let name = val_str(payload, "name");
            let prompt = val_str(payload, "prompt");
            let interval = val_i64(payload, "intervalMinutes", 0);
            let enabled = if val_bool(payload, "enabled", true) { 1 } else { 0 };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let updated = {
                let v = val_str(payload, "updatedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO automations (id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, prompt = excluded.prompt,
                   interval_minutes = excluded.interval_minutes, enabled = excluded.enabled,
                   last_run_at = excluded.last_run_at, created_at = excluded.created_at, updated_at = excluded.updated_at",
                params![id, name, prompt, interval, enabled, opt_str(payload, "lastRunAt"), created, updated],
            )
            .map_err(|e| e.to_string())?;
        }
        "todos" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let priority = match val_str(payload, "priority").as_str() {
                "low" => "low",
                "high" => "high",
                _ => "medium",
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            let updated = {
                let v = val_str(payload, "updatedAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            conn.execute(
                "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET title = excluded.title, notes = excluded.notes,
                   priority = excluded.priority, due_at = excluded.due_at, completed = excluded.completed,
                   thread_id = excluded.thread_id, project_id = excluded.project_id,
                   created_at = excluded.created_at, updated_at = excluded.updated_at",
                params![
                    id,
                    val_str(payload, "title"),
                    val_str(payload, "notes"),
                    priority,
                    opt_str(payload, "dueAt"),
                    if val_bool(payload, "completed", false) { 1 } else { 0 },
                    opt_str(payload, "threadId"),
                    opt_str(payload, "projectId"),
                    created,
                    updated
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "settings" => {
            let key = {
                let k = val_str(payload, "key");
                if k.is_empty() { object_id.to_string() } else { k }
            };
            let value = match payload.get("value") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => {
                    return delete_local_object(conn, collection, object_id);
                }
                Some(other) => other.to_string(),
            };
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, value, updated_at],
            )
            .map_err(|e| e.to_string())?;
        }
        "provider_metadata" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let name = {
                let v = val_str(payload, "name");
                if v.is_empty() { id.clone() } else { v }
            };
            let custom_models = match payload.get("customModels") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(_)) => payload.get("customModels").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                _ => "[]".to_string(),
            };
            // 注意：这里只写元数据，API Key 始终只存在于本机加密 vault 中。
            conn.execute(
                "INSERT INTO providers (id, name, enabled, priority, base_url, default_model, custom_models, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, enabled = excluded.enabled,
                   priority = excluded.priority, base_url = excluded.base_url,
                   default_model = excluded.default_model, custom_models = excluded.custom_models,
                   updated_at = excluded.updated_at",
                params![
                    id,
                    name,
                    if val_bool(payload, "enabled", true) { 1 } else { 0 },
                    val_i64(payload, "priority", 100),
                    val_str(payload, "baseUrl"),
                    val_str(payload, "defaultModel"),
                    custom_models,
                    updated_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        "checkpoints" => {
            let id = {
                let v = val_str(payload, "id");
                if v.is_empty() { object_id.to_string() } else { v }
            };
            let file_path = val_str(payload, "filePath");
            if file_path.is_empty() {
                return Err("checkpoint 缺少 filePath".into());
            }
            let tool = {
                let v = val_str(payload, "tool");
                if v.is_empty() { "write_file".to_string() } else { v }
            };
            let created = {
                let v = val_str(payload, "createdAt");
                if v.is_empty() { updated_at.to_string() } else { v }
            };
            // 只同步检查点元数据（不含文件内容 before/after），避免把代码内容带上云端。
            conn.execute(
                "INSERT INTO checkpoints (id, thread_id, file_path, tool, additions, deletions, created_at, restored)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, file_path = excluded.file_path,
                   tool = excluded.tool, additions = excluded.additions, deletions = excluded.deletions,
                   created_at = excluded.created_at, restored = excluded.restored",
                params![
                    id,
                    opt_str(payload, "threadId"),
                    file_path,
                    tool,
                    val_i64(payload, "additions", 0),
                    val_i64(payload, "deletions", 0),
                    created,
                    if val_bool(payload, "restored", false) { 1 } else { 0 }
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        _ => return Err(format!("未知的同步集合：{}", collection)),
    }
    Ok(())
}

fn apply_remote_object(
    conn: &Connection,
    collection: &str,
    object_id: &str,
    deleted: bool,
    payload: &Value,
    updated_at: &str,
) -> Result<(), String> {
    if deleted {
        delete_local_object(conn, collection, object_id)
    } else {
        upsert_local_object(conn, collection, object_id, payload, updated_at)
    }
}

fn apply_pull_objects(conn: &Connection, st: &mut StateFile, objects: &[Value]) -> Result<PullStats, String> {
    let mut stats = PullStats::default();
    let now = db::now_iso();
    let mut pending_ops: Vec<(String, String, i64, String, bool, Value)> = Vec::new();
    for obj in objects {
        let collection = val_str(obj, "collection");
        let object_id = val_str(obj, "objectId");
        let revision = val_i64(obj, "revision", 0);
        let updated_at = {
            let u = val_str(obj, "updatedAt");
            if u.is_empty() { now.clone() } else { u }
        };
        let deleted = val_bool(obj, "deleted", false);
        let payload = obj.get("payload").cloned().unwrap_or(Value::Null);
        if collection.is_empty() || object_id.is_empty() || revision <= 0 {
            continue;
        }
        if !is_known_collection(&collection) {
            stats.skipped += 1;
            continue;
        }
        // 未解决冲突的对象：保留本地数据，仅刷新服务端快照，等用户选择后再落地。
        if let Some(c) = st
            .conflicts
            .iter_mut()
            .find(|c| c.collection == collection && c.object_id == object_id)
        {
            c.server = json!({
                "revision": revision,
                "updatedAt": updated_at,
                "deleted": deleted,
                "payload": if deleted { Value::Null } else { payload },
            });
            stats.conflicts_seen += 1;
            continue;
        }
        let local_rev: Option<i64> = conn
            .query_row(
                "SELECT revision FROM sync_revisions WHERE collection = ?1 AND object_id = ?2",
                params![collection, object_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(lr) = local_rev {
            if lr >= revision {
                stats.skipped += 1;
                continue;
            }
        }
        pending_ops.push((collection, object_id, revision, updated_at, deleted, payload));
    }
    if pending_ops.is_empty() {
        return Ok(stats);
    }
    let mut applied = 0usize;
    let mut apply_errors: Vec<String> = Vec::new();
    with_applying(conn, |c| {
        for (collection, object_id, revision, updated_at, deleted, payload) in &pending_ops {
            match apply_remote_object(c, collection, object_id, *deleted, payload, updated_at) {
                Ok(()) => {
                    upsert_sync_revision(c, collection, object_id, *revision, updated_at, *deleted)?;
                    applied += 1;
                }
                Err(e) => apply_errors.push(format!("应用云端对象 {}/{} 失败：{}", collection, object_id, e)),
            }
        }
        Ok(())
    })?;
    stats.applied = applied;
    stats.errors.extend(apply_errors);
    Ok(stats)
}

/// 冲突「合并」策略：对象逐字段合并，本地非空字段优先，云端补全本地缺失或为空的字段。
fn merge_payloads(local: &Value, server: &Value) -> Value {
    fn is_empty_value(v: &Value) -> bool {
        match v {
            Value::Null => true,
            Value::String(s) => s.is_empty(),
            Value::Array(a) => a.is_empty(),
            Value::Object(o) => o.is_empty(),
            _ => false,
        }
    }
    match (local, server) {
        (Value::Object(l), Value::Object(s)) => {
            let mut out = serde_json::Map::new();
            for (k, lv) in l {
                match s.get(k) {
                    Some(sv) => {
                        out.insert(k.clone(), merge_payloads(lv, sv));
                    }
                    None => {
                        out.insert(k.clone(), lv.clone());
                    }
                }
            }
            for (k, sv) in s {
                if !l.contains_key(k) {
                    out.insert(k.clone(), sv.clone());
                }
            }
            Value::Object(out)
        }
        (Value::Array(_), _) => local.clone(),
        _ => {
            if is_empty_value(local) && !is_empty_value(server) {
                server.clone()
            } else {
                local.clone()
            }
        }
    }
}

fn apply_resolve_result(
    conn: &Connection,
    st: &mut StateFile,
    pushed: &[PushedRef],
    resp: &Value,
) -> Result<ResolveStats, String> {
    let mut stats = ResolveStats::default();
    let resolved = resp.get("resolved").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let rejected = resp.get("rejected").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let now = db::now_iso();
    let mut applied_keys: Vec<(String, String, i64)> = Vec::new();
    let mut apply_errors: Vec<String> = Vec::new();
    with_applying(conn, |c| {
        for r in &resolved {
            let collection = val_str(r, "collection");
            let object_id = val_str(r, "objectId");
            if collection.is_empty() || object_id.is_empty() {
                continue;
            }
            let revision = val_i64(r, "revision", 0);
            let updated_at = {
                let u = val_str(r, "updatedAt");
                if u.is_empty() { now.clone() } else { u }
            };
            let deleted = val_bool(r, "deleted", false);
            let payload = r.get("payload").cloned().unwrap_or(Value::Null);
            match apply_remote_object(c, &collection, &object_id, deleted, &payload, &updated_at) {
                Ok(()) => {
                    upsert_sync_revision(c, &collection, &object_id, revision, &updated_at, deleted)?;
                    applied_keys.push((collection, object_id, revision));
                }
                Err(e) => apply_errors.push(format!("应用冲突解决结果 {}/{} 失败：{}", collection, object_id, e)),
            }
        }
        Ok(())
    })?;
    for (collection, object_id, revision) in &applied_keys {
        // 以本地 outbox 作为“解决后的本地状态”，未变化则清理，期间又有修改则继续排队。
        let pushed_local: Option<PushedRef> = pushed
            .iter()
            .find(|p| p.collection == *collection && p.object_id == *object_id)
            .cloned();
        if let Some(p) = pushed_local {
            settle_outbox(conn, &p, Some(*revision))?;
        } else {
            conn.execute(
                "DELETE FROM sync_outbox WHERE collection = ?1 AND object_id = ?2",
                params![collection, object_id],
            )
            .map_err(|e| e.to_string())?;
        }
        st.conflicts
            .retain(|c| !(c.collection == *collection && c.object_id == *object_id));
    }
    stats.resolved = applied_keys.len();
    stats.errors.extend(apply_errors);
    for r in &rejected {
        let collection = val_str(r, "collection");
        let object_id = val_str(r, "objectId");
        let message = {
            let m = val_str(r, "message");
            if m.is_empty() { "服务器拒绝".to_string() } else { m }
        };
        stats.rejected += 1;
        stats.errors.push(format!("{} {}：{}", collection, object_id, message));
    }
    Ok(stats)
}

/* ============================ 同步编排 ============================ */

pub(crate) async fn sync_now_core(
    conn: &Mutex<Connection>,
    cloud_dir: &Path,
    emit: Option<&(dyn Fn(&SyncState) + Send + Sync)>,
) -> Result<SyncResult, String> {
    let _guard = CLOUD_LOCK.lock().await;
    sync_now_locked(conn, cloud_dir, emit, false).await
}

async fn sync_now_locked(
    conn: &Mutex<Connection>,
    cloud_dir: &Path,
    emit: Option<&(dyn Fn(&SyncState) + Send + Sync)>,
    quiet_start: bool,
) -> Result<SyncResult, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    let mut st = load_state(cloud_dir);
    st.status = "syncing".into();
    st.last_attempt_at = Some(db::now_iso());
    st.last_error = None;
    save_state(cloud_dir, &st)?;
    if !quiet_start {
        emit_current(conn, cloud_dir, emit);
    }

    let mut pushed_total = 0usize;
    let mut unchanged_total = 0usize;
    let mut pulled_total = 0usize;
    let mut errors: Vec<String> = Vec::new();

    // ---------------- push：按 outbox 插入顺序批量上传 ----------------
    for _round in 0..MAX_PUSH_ROUNDS {
        let (objects, refs, collect_errors) = {
            let c = lock(conn);
            collect_push_batch(&c, MAX_PUSH_BATCH)?
        };
        errors.extend(collect_errors);
        if objects.is_empty() {
            break;
        }
        let batch_len = refs.len();
        let body = json!({ "deviceId": engine.device.device_id, "objects": objects });
        let resp = match engine.auth_json(Method::POST, "/api/sync/push", Some(body)).await {
            Ok(v) => v,
            Err(e) => return Ok(engine.fail_result(conn, &mut st, e, emit)),
        };
        let stats = {
            let c = lock(conn);
            apply_push_result(&c, &mut st, &refs, &resp)?
        };
        pushed_total += stats.applied;
        unchanged_total += stats.unchanged;
        errors.extend(stats.errors);
        // 本轮没有任何进展（例如全部进入冲突等待用户处理）→ 结束 push 阶段。
        if stats.applied + stats.unchanged + stats.rejected == 0 {
            break;
        }
        if batch_len < MAX_PUSH_BATCH {
            break;
        }
    }

    // ---------------- pull：按 sinceRevision 增量分页拉取 ----------------
    let mut cursor = st.revision;
    for _page in 0..MAX_PULL_PAGES {
        let path = format!(
            "/api/sync/pull?sinceRevision={}&limit={}&deviceId={}",
            cursor, PULL_PAGE_LIMIT, engine.device.device_id
        );
        let resp = match engine.auth_json(Method::GET, &path, None).await {
            Ok(v) => v,
            Err(e) => return Ok(engine.fail_result(conn, &mut st, e, emit)),
        };
        let objects = resp.get("objects").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let has_more = val_bool(&resp, "hasMore", false);
        let server_rev = val_i64(&resp, "revision", cursor);
        let next_cursor = if has_more {
            objects
                .iter()
                .filter_map(|o| o.get("revision").and_then(|v| v.as_i64()))
                .max()
                .unwrap_or(server_rev)
                .max(cursor)
        } else {
            server_rev.max(cursor)
        };
        let stats = {
            let c = lock(conn);
            let s = apply_pull_objects(&c, &mut st, &objects)?;
            st.revision = next_cursor;
            s
        };
        pulled_total += stats.applied;
        errors.extend(stats.errors);
        save_state(cloud_dir, &st)?;
        if !has_more {
            break;
        }
        if next_cursor <= cursor {
            // 服务端仍有数据但游标无法前进，避免死循环。
            break;
        }
        cursor = next_cursor;
    }

    if engine.is_logged_in() {
        st.status = if st.conflicts.is_empty() { "synced".into() } else { "conflict".into() };
    } else {
        st.status = "logged_out".into();
    }
    st.last_attempt_at = Some(db::now_iso());
    st.consecutive_failures = 0;
    st.next_retry_ms = 0;
    st.last_error = if errors.is_empty() {
        None
    } else {
        Some(errors.join("；"))
    };

    let now = db::now_iso();
    let message = {
        let c = lock(conn);
        let total: i64 = compute_synced_counts(&c)
            .as_object()
            .map(|m| m.values().filter_map(|v| v.as_i64()).sum())
            .unwrap_or(0);
        let mut msg = if st.conflicts.is_empty() {
            format!(
                "同步完成：推送 {} 项、确认 {} 项、拉取 {} 项；本机共有 {} 个已同步对象",
                pushed_total, unchanged_total, pulled_total, total
            )
        } else {
            format!(
                "同步完成，但有 {} 个对象存在冲突需要处理（推送 {} 项、拉取 {} 项）",
                st.conflicts.len(),
                pushed_total,
                pulled_total
            )
        };
        if !errors.is_empty() {
            msg.push_str(&format!("；另有 {} 项未能同步：{}", errors.len(), errors.join("；")));
        }
        msg
    };
    st.last_sync_at = Some(now);
    st.last_result = Some(message.clone());
    save_state(cloud_dir, &st)?;
    let sync_view = emit_current(conn, cloud_dir, emit);
    Ok(SyncResult {
        ok: st.conflicts.is_empty() && st.last_error.is_none(),
        message,
        state: sync_view,
        pulled: pulled_total,
        pushed: pushed_total,
    })
}

async fn resolve_conflicts_core(
    conn: &Mutex<Connection>,
    cloud_dir: &Path,
    items: &[CloudResolveItem],
    emit: Option<&(dyn Fn(&SyncState) + Send + Sync)>,
) -> Result<SyncResult, String> {
    let _guard = CLOUD_LOCK.lock().await;
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    if items.is_empty() {
        return Err("请选择要处理的冲突".into());
    }
    let mut st = load_state(cloud_dir);
    let mut req_items: Vec<Value> = Vec::new();
    let mut refs: Vec<PushedRef> = Vec::new();
    let mut local_errors: Vec<String> = Vec::new();
    {
        let c = lock(conn);
        for item in items {
            let Some(conflict) = st
                .conflicts
                .iter()
                .find(|c| c.collection == item.collection && c.object_id == item.object_id)
                .cloned()
            else {
                local_errors.push(format!("未找到冲突记录：{} / {}", item.collection, item.object_id));
                continue;
            };
            let choice = item.choice.trim().to_string();
            if !matches!(choice.as_str(), "local" | "remote" | "merge") {
                local_errors.push(format!("无效的解决方式：{}", item.choice));
                continue;
            }
            let outbox_row: Option<(String, Option<String>, Option<i64>, String)> = c
                .query_row(
                    "SELECT op, payload_json, base_revision, updated_at FROM sync_outbox WHERE collection = ?1 AND object_id = ?2",
                    params![item.collection, item.object_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let local_deleted = outbox_row
                .as_ref()
                .map(|r| r.0 == "delete")
                .unwrap_or_else(|| val_bool(&conflict.local, "deleted", false));
            let local_payload: Value = outbox_row
                .as_ref()
                .and_then(|r| r.1.as_deref())
                .and_then(|p| serde_json::from_str::<Value>(p).ok())
                .unwrap_or_else(|| conflict.local.get("payload").cloned().unwrap_or(Value::Null));
            if let Some(r) = &outbox_row {
                refs.push(PushedRef {
                    collection: item.collection.clone(),
                    object_id: item.object_id.clone(),
                    op: r.0.clone(),
                    payload_json: r.1.clone(),
                    updated_at: r.3.clone(),
                });
            }
            let mut req = json!({
                "collection": item.collection,
                "objectId": item.object_id,
                "choice": choice,
            });
            if choice == "local" {
                req["deleted"] = Value::Bool(local_deleted);
                req["payload"] = if local_deleted { Value::Null } else { local_payload };
            } else if choice == "merge" {
                let (merged_deleted, merged_payload) = if local_deleted {
                    (true, Value::Null)
                } else {
                    let server_deleted = val_bool(&conflict.server, "deleted", false);
                    let server_payload = conflict.server.get("payload").cloned().unwrap_or(Value::Null);
                    if !server_deleted && server_payload.is_object() && local_payload.is_object() {
                        (false, merge_payloads(&local_payload, &server_payload))
                    } else {
                        (false, local_payload)
                    }
                };
                req["deleted"] = Value::Bool(merged_deleted);
                req["payload"] = if merged_deleted { Value::Null } else { merged_payload };
            }
            req_items.push(req);
        }
    }
    if req_items.is_empty() {
        let message = if local_errors.is_empty() {
            "没有可处理的冲突".to_string()
        } else {
            local_errors.join("；")
        };
        let view = emit_current(conn, cloud_dir, emit);
        return Ok(SyncResult {
            ok: false,
            message,
            state: view,
            pulled: 0,
            pushed: 0,
        });
    }

    st.status = "syncing".into();
    st.last_attempt_at = Some(db::now_iso());
    save_state(cloud_dir, &st)?;
    emit_current(conn, cloud_dir, emit);

    let body = json!({ "deviceId": engine.device.device_id, "items": req_items });
    let resp = match engine.auth_json(Method::POST, "/api/sync/resolve", Some(body)).await {
        Ok(v) => v,
        Err(e) => return Ok(engine.fail_result(conn, &mut st, e, emit)),
    };
    let now = db::now_iso();
    let stats = {
        let c = lock(conn);
        apply_resolve_result(&c, &mut st, &refs, &resp)?
    };
    local_errors.extend(stats.errors.clone());
    st.status = if st.conflicts.is_empty() { "synced".into() } else { "conflict".into() };
    st.last_attempt_at = Some(now.clone());
    if st.conflicts.is_empty() {
        st.last_sync_at = Some(now.clone());
    }
    st.consecutive_failures = 0;
    st.next_retry_ms = 0;
    st.last_error = if local_errors.is_empty() {
        None
    } else {
        Some(local_errors.join("；"))
    };
    let message = if st.conflicts.is_empty() && stats.resolved > 0 {
        format!("已解决 {} 个冲突，云端与本地已一致", stats.resolved)
    } else if stats.resolved > 0 {
        format!("已解决 {} 个冲突，仍有 {} 个冲突待处理", stats.resolved, st.conflicts.len())
    } else {
        format!(
            "冲突未能解决：{}",
            local_errors.first().cloned().unwrap_or_else(|| "服务端拒绝".into())
        )
    };
    st.last_result = Some(message.clone());
    save_state(cloud_dir, &st)?;
    let view = emit_current(conn, cloud_dir, emit);
    Ok(SyncResult {
        ok: st.conflicts.is_empty() && local_errors.is_empty(),
        message,
        state: view,
        pulled: 0,
        pushed: stats.resolved,
    })
}

/* ============================ 账号操作实现 ============================ */

fn validate_email(email: &str) -> bool {
    let e = email.trim();
    if e.len() < 5 || e.len() > 254 {
        return false;
    }
    let mut parts = e.split('@');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(user), Some(domain), None) => {
            !user.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !user.chars().any(|c| c.is_whitespace())
                && !domain.chars().any(|c| c.is_whitespace())
        }
        _ => false,
    }
}

async fn register_account(cloud_dir: &Path, args: &CloudAuthArgs) -> Result<CloudAccount, String> {
    let email = args.email.trim().to_lowercase();
    if !validate_email(&email) {
        return Err("请输入有效的邮箱地址".into());
    }
    let password = &args.password;
    let plen = password.chars().count();
    if !(6..=128).contains(&plen) {
        return Err("密码长度需为 6-128 位".into());
    }
    let display_name = args
        .display_name
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| email.split('@').next().unwrap_or("user").to_string());
    let mut engine = SyncEngine::load(cloud_dir)?;
    let body = json!({
        "email": email,
        "password": password,
        "displayName": audit::truncate_chars(&display_name, 60),
        "deviceId": engine.device.device_id,
    });
    let resp = engine
        .api
        .send(Method::POST, "/api/auth/register", None, Some(&body))
        .await
        .map_err(|e| e.message)?;
    engine.store_session(&resp)?;
    let _ = engine.register_device_on_server().await;
    Ok(account_view(cloud_dir))
}

async fn login_account(cloud_dir: &Path, args: &CloudAuthArgs) -> Result<CloudAccount, String> {
    let email = args.email.trim().to_lowercase();
    if email.is_empty() || args.password.is_empty() {
        return Err("请输入邮箱和密码".into());
    }
    let mut engine = SyncEngine::load(cloud_dir)?;
    let body = json!({
        "email": email,
        "password": args.password,
        "deviceId": engine.device.device_id,
    });
    let resp = engine
        .api
        .send(Method::POST, "/api/auth/login", None, Some(&body))
        .await
        .map_err(|e| e.message)?;
    engine.store_session(&resp)?;
    let _ = engine.register_device_on_server().await;
    Ok(account_view(cloud_dir))
}

async fn logout_account(cloud_dir: &Path) -> Result<CloudAccount, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if let Some(refresh) = engine.refresh_token.clone() {
        // 通知服务端吊销 refresh token；离线时忽略失败，本地照样清除令牌。
        let body = json!({ "refreshToken": refresh });
        let _ = tokio::time::timeout(
            Duration::from_secs(3),
            engine.api.send(Method::POST, "/api/auth/logout", None, Some(&body)),
        )
        .await;
    }
    engine.clear_login();
    Ok(account_view(cloud_dir))
}

async fn refresh_account(cloud_dir: &Path) -> Result<CloudAccount, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("尚未登录云同步账号".into());
    }
    engine.refresh_tokens().await.map_err(|e| e.message)?;
    Ok(account_view(cloud_dir))
}

async fn me_account(cloud_dir: &Path) -> Result<CloudAccount, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Ok(account_view(cloud_dir));
    }
    match engine.auth_json(Method::GET, "/api/auth/me", None).await {
        Ok(resp) => {
            let user = resp.get("user").cloned().unwrap_or(Value::Null);
            if !val_str(&user, "id").is_empty() {
                if let Some(acc) = engine.session.account.as_mut() {
                    let email = val_str(&user, "email");
                    if !email.is_empty() {
                        acc.email = email;
                    }
                    let dn = val_str(&user, "displayName");
                    acc.display_name = if dn.is_empty() { val_str(&user, "username") } else { dn };
                    acc.username = val_str(&user, "username");
                    if acc.created_at.is_empty() {
                        acc.created_at = val_str(&user, "createdAt");
                    }
                }
                let _ = save_session(cloud_dir, &engine.session);
                let _ = engine.register_device_on_server().await;
            }
            Ok(account_view(cloud_dir))
        }
        Err(e) if e.kind == ApiErrorKind::Auth => {
            engine.clear_login();
            Ok(account_view(cloud_dir))
        }
        Err(_) => Ok(account_view(cloud_dir)),
    }
}

async fn list_devices_core(cloud_dir: &Path) -> Result<Vec<CloudDevice>, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    let resp = engine
        .auth_json(Method::GET, "/api/devices", None)
        .await
        .map_err(|e| e.message)?;
    let current_id = engine.device.device_id.clone();
    let mut out = Vec::new();
    if let Some(arr) = resp.get("devices").and_then(|v| v.as_array()) {
        for d in arr {
            let id = val_str(d, "id");
            out.push(CloudDevice {
                current: !id.is_empty() && id == current_id,
                id,
                device_name: val_str(d, "deviceName"),
                platform: val_str(d, "platform"),
                last_seen_at: val_str(d, "lastSeenAt"),
                created_at: val_str(d, "createdAt"),
            });
        }
    }
    Ok(out)
}

async fn register_device_core(cloud_dir: &Path) -> Result<CloudDevice, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    engine.register_device_on_server().await.map_err(|e| e.message)
}

async fn remove_device_core(cloud_dir: &Path, id: &str) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() || id.contains('/') || id.contains('?') || id.contains(' ') {
        return Err("设备 ID 无效".into());
    }
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    engine
        .auth_json(Method::DELETE, &format!("/api/devices/{}", id), None)
        .await
        .map_err(|e| e.message)?;
    Ok(())
}

async fn delete_account_core(conn: &Mutex<Connection>, cloud_dir: &Path, password: &str) -> Result<CloudAccount, String> {
    if password.is_empty() {
        return Err("请输入当前密码以确认删除账号".into());
    }
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    engine
        .auth_json(Method::DELETE, "/api/account", Some(json!({ "password": password })))
        .await
        .map_err(|e| e.message)?;
    // 云端账号已删除：清除本地同步账本与登录态，但保留本地业务数据。
    {
        let c = lock(conn);
        c.execute("DELETE FROM sync_outbox", []).map_err(|e| e.to_string())?;
        c.execute("DELETE FROM sync_revisions", []).map_err(|e| e.to_string())?;
    }
    let now = db::now_iso();
    engine.session.logged_in = false;
    engine.session.access_token_enc = None;
    engine.session.refresh_token_enc = None;
    engine.session.account = None;
    engine.session.updated_at = Some(now.clone());
    save_session(cloud_dir, &engine.session)?;
    let mut st = load_state(cloud_dir);
    st.status = "logged_out".into();
    st.revision = 0;
    st.conflicts.clear();
    st.account_id = None;
    st.last_result = Some("云端账号已删除，本地数据保留".into());
    st.last_error = None;
    st.consecutive_failures = 0;
    st.next_retry_ms = 0;
    st.last_attempt_at = Some(now);
    save_state(cloud_dir, &st)?;
    Ok(account_view(cloud_dir))
}

async fn export_account_core(cloud_dir: &Path, export_dir: &Path) -> Result<CloudExportResult, String> {
    let mut engine = SyncEngine::load(cloud_dir)?;
    if !engine.is_logged_in() {
        return Err("请先登录云同步账号".into());
    }
    let data = engine
        .auth_json(Method::GET, "/api/account/export", None)
        .await
        .map_err(|e| e.message)?;
    fs::create_dir_all(export_dir).map_err(|e| format!("创建导出目录失败：{}", e))?;
    let stamp = Utc::now().format("%Y%m%d-%H%M%S");
    let path = export_dir.join(format!("cloud-export-{}.json", stamp));
    let text = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    fs::write(&path, &text).map_err(|e| format!("写入导出文件失败：{}", e))?;
    Ok(CloudExportResult {
        path: path.to_string_lossy().to_string(),
        bytes: text.len(),
    })
}

/* ============================ 自动同步（5 秒防抖 + 指数退避） ============================ */

/// 由 `lib.rs` 在应用启动后调用：后台循环检查离线 outbox，满足防抖条件后自动同步。
pub fn spawn_auto_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        loop {
            auto_sync_tick(&app).await;
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
}

fn parse_iso_ms(text: Option<&str>) -> i64 {
    text.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

async fn auto_sync_tick(app: &AppHandle) {
    // v0.1.11 内核强制保护模式：全局冻结，停止一切云端自动同步与拉取。
    if crate::security::guard::active() {
        return;
    }
    let state = app.state::<AppState>();
    let cloud_dir = cloud_dir(&state);
    let engine = match SyncEngine::load(&cloud_dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    if !engine.is_logged_in() {
        return;
    }
    drop(engine);
    let st = load_state(&cloud_dir);
    let now = now_ms();
    if st.next_retry_ms > now {
        return;
    }
    let (pending, latest_ms) = {
        let c = lock(&state.conn);
        (pending_outbox_count(&c).unwrap_or(0), latest_outbox_ms(&c))
    };
    let last_sync_ms = parse_iso_ms(st.last_sync_at.as_deref());
    // 无本地待推送修改时，也定期拉取其他设备写入的云端修改（WPS / 钉钉式自动同步）。
    let due_pull = st.conflicts.is_empty() && now - last_sync_ms >= AUTO_PULL_INTERVAL_MS;
    if pending <= 0 && !due_pull {
        return;
    }
    let quiet_start = pending <= 0;
    if pending > 0 {
        // 待同步对象全部处于未解决冲突中：保持现状，等用户选择解决方案。
        if !st.conflicts.is_empty() {
            let c = lock(&state.conn);
            let rows: Vec<(String, String)> = c
                .prepare("SELECT collection, object_id FROM sync_outbox")
                .and_then(|mut s| {
                    s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                        .and_then(|m| m.collect::<Result<Vec<_>, _>>())
                })
                .unwrap_or_default();
            let all_conflicted = !rows.is_empty()
                && rows
                    .iter()
                    .all(|(col, oid)| st.conflicts.iter().any(|c| c.collection == *col && c.object_id == *oid));
            if all_conflicted {
                return;
            }
        }
        // 5 秒防抖：最近一次本地修改后至少静置 5 秒再自动推送。
        if latest_ms > 0 && now - latest_ms < SYNC_DEBOUNCE_MS {
            return;
        }
    }
    let guard = match CLOUD_LOCK.try_lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let emit = move |s: &SyncState| {
        let _ = app.emit("cloud://sync-state", s);
    };
    if let Ok(res) = sync_now_locked(&state.conn, &cloud_dir, Some(&emit), quiet_start).await {
        if res.pulled > 0 {
            let _ = app.emit(
                "cloud://data-changed",
                json!({ "pulled": res.pulled, "revision": res.state.revision, "source": "auto" }),
            );
        }
    }
    drop(guard);
}

/* ============================ Tauri 命令 ============================ */

fn audit_cloud(state: &AppState, action: &str, target: Option<&str>, detail: Option<&str>, result: &str) {
    let conn = lock(&state.conn);
    audit::audit(&conn, &state.paths, "cloud", action, target, detail, result);
}

#[tauri::command]
pub async fn cloud_health() -> CloudHealth {
    let base = base_url();
    let started = Instant::now();
    let result: Result<Value, String> = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|e| format!("初始化网络客户端失败：{}", e))?;
        let resp = client
            .get(format!("{}/api/health", base))
            .send()
            .await
            .map_err(|e| format!("无法连接云同步服务器（{}）", if e.is_timeout() { "请求超时" } else { "网络不可用" }))?;
        let status = resp.status();
        let v: Value = resp.json().await.map_err(|e| format!("响应解析失败：{}", e))?;
        if !status.is_success() {
            return Err(format!("服务器返回异常状态（HTTP {}）", status.as_u16()));
        }
        Ok(v)
    }
    .await;
    match result {
        Ok(v) => CloudHealth {
            ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
            base_url: base,
            version: val_str(&v, "version"),
            latency_ms: started.elapsed().as_millis() as i64,
            message: "云同步服务器运行正常".into(),
        },
        Err(message) => CloudHealth {
            ok: false,
            base_url: base,
            version: String::new(),
            latency_ms: started.elapsed().as_millis() as i64,
            message,
        },
    }
}

#[tauri::command]
pub fn account_get(state: State<AppState>) -> Result<CloudAccount, String> {
    Ok(account_view(&cloud_dir(&state)))
}

#[tauri::command]
pub async fn account_register(state: State<'_, AppState>, args: CloudAuthArgs) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    let email = args.email.clone();
    let res = register_account(&dir, &args).await;
    audit_cloud(
        &state,
        "account.register",
        Some(&email),
        Some(if res.is_ok() { "registered" } else { "failed" }),
        if res.is_ok() { "ok" } else { "error" },
    );
    res
}

#[tauri::command]
pub async fn account_login(state: State<'_, AppState>, args: CloudAuthArgs) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    let email = args.email.clone();
    let res = login_account(&dir, &args).await;
    audit_cloud(
        &state,
        "account.login",
        Some(&email),
        Some(if res.is_ok() { "logged_in" } else { "failed" }),
        if res.is_ok() { "ok" } else { "error" },
    );
    res
}

#[tauri::command]
pub async fn account_logout(state: State<'_, AppState>) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    let res = logout_account(&dir).await;
    audit_cloud(&state, "account.logout", None, None, "ok");
    res
}

#[tauri::command]
pub async fn cloud_me(state: State<'_, AppState>) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    me_account(&dir).await
}

#[tauri::command]
pub async fn cloud_refresh(state: State<'_, AppState>) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    refresh_account(&dir).await
}

#[tauri::command]
pub async fn cloud_register_device(state: State<'_, AppState>) -> Result<CloudDevice, String> {
    let dir = cloud_dir(&state);
    register_device_core(&dir).await
}

#[tauri::command]
pub async fn cloud_devices(state: State<'_, AppState>) -> Result<Vec<CloudDevice>, String> {
    let dir = cloud_dir(&state);
    list_devices_core(&dir).await
}

#[tauri::command]
pub async fn cloud_device_remove(state: State<'_, AppState>, args: IdArgs) -> Result<(), String> {
    let dir = cloud_dir(&state);
    remove_device_core(&dir, &args.id).await
}

#[tauri::command]
pub fn sync_status(state: State<AppState>) -> Result<SyncState, String> {
    let c = lock(&state.conn);
    Ok(build_sync_state(&c, &cloud_dir(&state)))
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, state: State<'_, AppState>) -> Result<SyncResult, String> {
    let dir = cloud_dir(&state);
    let emit = move |s: &SyncState| {
        let _ = app.emit("cloud://sync-state", s);
    };
    let res = sync_now_core(&state.conn, &dir, Some(&emit)).await;
    let (target, detail, result) = match &res {
        Ok(r) => (Some("sync".to_string()), Some(r.state.status.clone()), if r.ok { "ok" } else { "partial" }),
        Err(e) => (Some("sync".to_string()), Some(e.clone()), "error"),
    };
    audit_cloud(&state, "sync.run", target.as_deref(), detail.as_deref(), result);
    res
}

#[tauri::command]
pub async fn cloud_resolve(
    app: AppHandle,
    state: State<'_, AppState>,
    args: CloudResolveArgs,
) -> Result<SyncResult, String> {
    let dir = cloud_dir(&state);
    let emit = move |s: &SyncState| {
        let _ = app.emit("cloud://sync-state", s);
    };
    let res = resolve_conflicts_core(&state.conn, &dir, &args.items, Some(&emit)).await;
    let (detail, result) = match &res {
        Ok(r) => (Some(r.message.clone()), if r.ok { "ok" } else { "partial" }),
        Err(e) => (Some(e.clone()), "error"),
    };
    audit_cloud(&state, "sync.resolve", Some("conflicts"), detail.as_deref(), result);
    res
}

#[tauri::command]
pub async fn cloud_delete_account(state: State<'_, AppState>, args: CloudDeleteArgs) -> Result<CloudAccount, String> {
    let dir = cloud_dir(&state);
    let res = delete_account_core(&state.conn, &dir, &args.password).await;
    audit_cloud(
        &state,
        "account.delete",
        None,
        Some(if res.is_ok() { "cloud account deleted" } else { "failed" }),
        if res.is_ok() { "ok" } else { "error" },
    );
    res
}

#[tauri::command]
pub async fn cloud_export(state: State<'_, AppState>) -> Result<CloudExportResult, String> {
    let dir = cloud_dir(&state);
    let export_dir = state.app_root().join("exports");
    let res = export_account_core(&dir, &export_dir).await;
    match &res {
        Ok(r) => audit_cloud(&state, "account.export", Some(&r.path), None, "ok"),
        Err(e) => audit_cloud(&state, "account.export", None, Some(e), "error"),
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("chaos-cloud-test-{}-{}", tag, uuid::Uuid::new_v4()));
        let _ = fs::create_dir_all(&p);
        p
    }

    fn open_temp_db(dir: &Path) -> Connection {
        db::open_db(&dir.join("chaos.db")).expect("open temp db")
    }

    #[test]
    fn session_tokens_are_encrypted_at_rest() {
        let dir = temp_dir("crypto");
        let enc1 = encrypt_secret(&dir, "access-token-abc").unwrap();
        let enc2 = encrypt_secret(&dir, "access-token-abc").unwrap();
        assert_ne!(enc1, enc2, "随机 nonce 应让密文不同");
        assert!(!enc1.contains("access-token-abc"));
        assert_eq!(decrypt_secret(&dir, &enc1).unwrap(), "access-token-abc");
        assert!(dir.join(SESSION_KEY_FILE).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn outbox_push_applied_clears_queue_and_pull_applies_remote() {
        let dir = temp_dir("outbox");
        let conn = open_temp_db(&dir);
        // 种子数据不进入 outbox（apply guard 保护首次建库）
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);

        conn.execute(
            "INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES ('p1','Demo','D:/demo','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO threads (id, project_id, title, provider_id, model, status, created_at, updated_at) VALUES ('t1','p1','线程','deepseek','deepseek-chat','idle','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at) VALUES ('m1','t1','user','你好',NULL,NULL,NULL,'2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES ('d1','待办','', 'high', NULL, 0, NULL, 'p1','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE settings SET value = 'goal', updated_at = '2026-01-01T00:00:00Z' WHERE key = 'chatMode'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE settings SET value = 'full', updated_at = '2026-01-01T00:00:00Z' WHERE key = 'approvalMode'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE providers SET enabled = 1, default_model = 'deepseek-reasoner', updated_at = '2026-01-01T00:00:00Z' WHERE id = 'deepseek'",
            [],
        )
        .unwrap();
        // v0.1.9：全部应用设置都参与同步（含 approvalMode）：
        // projects / threads / messages / todos / chatMode / approvalMode / provider_metadata = 7
        assert_eq!(pending_outbox_count(&conn).unwrap(), 7);

        let (objects, refs, errs) = collect_push_batch(&conn, 100).unwrap();
        assert!(errs.is_empty());
        assert_eq!(objects.len(), 7);
        let setting_ids: Vec<&str> = objects
            .iter()
            .filter(|o| o["collection"] == "settings")
            .filter_map(|o| o["objectId"].as_str())
            .collect();
        assert!(setting_ids.contains(&"chatMode") && setting_ids.contains(&"approvalMode"));
        let serialized = serde_json::to_string(&objects).unwrap();
        assert!(!serialized.contains("apiKey"));
        assert!(!serialized.contains("api_key"));
        // 所有 provider_metadata 载荷只包含元数据字段
        let prov = objects.iter().find(|o| o["collection"] == "provider_metadata").unwrap();
        let prov_text = serde_json::to_string(prov).unwrap();
        for forbidden in ["key\"", "secret", "token", "password"] {
            assert!(!prov_text.to_ascii_lowercase().contains(&forbidden.to_ascii_lowercase()), "载荷不应包含 {}", forbidden);
        }

        let mut st = StateFile {
            account_id: Some("u1".into()),
            status: "synced".into(),
            ..Default::default()
        };
        let resp = json!({
            "revision": 7,
            "applied": [
                {"collection":"projects","objectId":"p1","revision":1,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"threads","objectId":"t1","revision":2,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"messages","objectId":"m1","revision":3,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"todos","objectId":"d1","revision":4,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"settings","objectId":"chatMode","revision":5,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"provider_metadata","objectId":"deepseek","revision":6,"updatedAt":"2026-01-01T00:00:01Z","deleted":false},
                {"collection":"settings","objectId":"approvalMode","revision":7,"updatedAt":"2026-01-01T00:00:01Z","deleted":false}
            ],
            "unchanged": [], "conflicts": [], "rejected": []
        });
        let stats = apply_push_result(&conn, &mut st, &refs, &resp).unwrap();
        assert_eq!(stats.applied, 7);
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);

        // 远端设备新增数据 + 修改待办 + 删除对象 + 全部设置项
        let remote = vec![
            json!({"collection":"projects","objectId":"p2","revision":7,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"id":"p2","name":"远端项目","path":"D:/remote","createdAt":"2026-01-02T00:00:00Z","lastOpenedAt":"2026-01-02T00:00:00Z"}}),
            json!({"collection":"threads","objectId":"t2","revision":8,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"id":"t2","projectId":"p2","title":"远端线程","providerId":"deepseek","model":"deepseek-chat","status":"idle","createdAt":"2026-01-02T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}}),
            json!({"collection":"messages","objectId":"m2","revision":9,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"id":"m2","threadId":"t2","role":"assistant","content":"来自云端","reasoning":"思考","toolCalls":[{"id":"c1"}],"toolCallId":null,"createdAt":"2026-01-02T00:00:00Z"}}),
            json!({"collection":"todos","objectId":"d1","revision":10,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"id":"d1","title":"远端改过的待办","notes":"n","priority":"low","dueAt":null,"completed":true,"threadId":"t1","projectId":"p1","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}}),
            json!({"collection":"settings","objectId":"approvalMode","revision":11,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"key":"approvalMode","value":"read-only"}}),
            json!({"collection":"settings","objectId":"fullAccess","revision":12,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"key":"fullAccess","value":"true"}}),
            json!({"collection":"checkpoints","objectId":"cp-old","revision":13,"updatedAt":"2026-01-02T00:00:00Z","deleted":true,"payload":null}),
            json!({"collection":"provider_metadata","objectId":"deepseek","revision":14,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{"id":"deepseek","name":"DeepSeek","enabled":true,"priority":1,"baseUrl":"https://api.deepseek.com/v1","defaultModel":"deepseek-chat","customModels":[]}}),
            json!({"collection":"unknown","objectId":"x","revision":15,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":{}}),
        ];
        let pull = apply_pull_objects(&conn, &mut st, &remote).unwrap();
        assert!(pull.errors.is_empty(), "{:?}", pull.errors);
        assert_eq!(pull.applied, 8); // p2 t2 m2 d1 approvalMode fullAccess provider_metadata + 删除 cp-old
        assert_eq!(pull.skipped, 1); // 仅 unknown 集合被跳过
        // 回放不产生 outbox 回环
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);
        let title: String = conn.query_row("SELECT title FROM todos WHERE id = 'd1'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, "远端改过的待办");
        let approval: String = conn.query_row("SELECT value FROM settings WHERE key='approvalMode'", [], |r| r.get(0)).unwrap();
        assert_eq!(approval, "read-only", "v0.1.9 起全部设置项纳入同步");
        let full: String = conn.query_row("SELECT value FROM settings WHERE key='fullAccess'", [], |r| r.get(0)).unwrap();
        assert_eq!(full, "true");
        let msg_content: String = conn.query_row("SELECT content FROM messages WHERE id='m2'", [], |r| r.get(0)).unwrap();
        assert_eq!(msg_content, "来自云端");
        let tool_calls: Option<String> = conn.query_row("SELECT tool_calls FROM messages WHERE id='m2'", [], |r| r.get(0)).unwrap();
        assert!(tool_calls.unwrap_or_default().contains("c1"));
        // 再次拉取相同对象应全部跳过
        let again = apply_pull_objects(&conn, &mut st, &remote).unwrap();
        assert_eq!(again.applied, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_is_recorded_kept_in_queue_and_resolvable() {
        let dir = temp_dir("conflict");
        let conn = open_temp_db(&dir);
        conn.execute(
            "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES ('d1','初始','', 'medium', NULL, 0, NULL, NULL, '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let (objects, refs, _) = collect_push_batch(&conn, 10).unwrap();
        assert_eq!(objects.len(), 1);
        let mut st = StateFile {
            account_id: Some("u1".into()),
            status: "synced".into(),
            ..Default::default()
        };
        let applied = json!({
            "revision": 1,
            "applied": [{"collection":"todos","objectId":"d1","revision":1,"updatedAt":"2026-01-01T00:00:01Z","deleted":false}],
            "unchanged": [], "conflicts": [], "rejected": []
        });
        apply_push_result(&conn, &mut st, &refs, &applied).unwrap();
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);

        // 本地修改（基于 revision=1）
        conn.execute(
            "UPDATE todos SET title = '本地修改', updated_at = '2026-01-02T00:00:00Z' WHERE id = 'd1'",
            [],
        )
        .unwrap();
        let (objects2, refs2, _) = collect_push_batch(&conn, 10).unwrap();
        assert_eq!(objects2[0]["baseRevision"], 1);
        assert_eq!(objects2[0]["payload"]["title"], "本地修改");
        let conflict_resp = json!({
            "revision": 2,
            "applied": [], "unchanged": [], "rejected": [],
            "conflicts": [{
                "collection":"todos","objectId":"d1",
                "server":{"revision":2,"updatedAt":"2026-01-02T00:00:01Z","deleted":false,"deviceId":"other","payload":{"id":"d1","title":"云端修改","notes":"","priority":"medium","dueAt":null,"completed":false,"threadId":null,"projectId":null,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:01Z"}},
                "client":{"baseRevision":1,"updatedAt":"2026-01-02T00:00:00Z","deleted":false,"payload":objects2[0]["payload"].clone()}
            }]
        });
        let cstats = apply_push_result(&conn, &mut st, &refs2, &conflict_resp).unwrap();
        assert_eq!(cstats.conflicts, 1);
        assert_eq!(st.conflicts.len(), 1);
        assert_eq!(st.conflicts[0].local["payload"]["title"], "本地修改");
        assert_eq!(st.conflicts[0].server["payload"]["title"], "云端修改");
        assert_eq!(pending_outbox_count(&conn).unwrap(), 1, "冲突期间保留本地待同步数据");

        // pull 到达同一对象：不覆盖本地数据，只刷新 server 快照
        let pull = apply_pull_objects(
            &conn,
            &mut st,
            &[json!({"collection":"todos","objectId":"d1","revision":2,"updatedAt":"2026-01-02T00:00:01Z","deleted":false,"payload":{"id":"d1","title":"云端修改"}})],
        )
        .unwrap();
        assert_eq!(pull.applied, 0);
        assert_eq!(pull.conflicts_seen, 1);
        assert_eq!(st.conflicts[0].server["revision"], 2);
        let local_title: String = conn.query_row("SELECT title FROM todos WHERE id='d1'", [], |r| r.get(0)).unwrap();
        assert_eq!(local_title, "本地修改");

        // 合并策略：本地非空字段优先，云端补全缺失 / 空值
        let merged = merge_payloads(&st.conflicts[0].local["payload"], &st.conflicts[0].server["payload"]);
        assert_eq!(merged["title"], "本地修改");
        assert_eq!(merged["completed"], false);
        let m = merge_payloads(
            &json!({"a":"local","b":"","d":null,"arr":["x"]}),
            &json!({"a":"server","b":"server-b","c":"server-c","d":"server-d","arr":["y","z"]}),
        );
        assert_eq!(m["a"], "local");
        assert_eq!(m["b"], "server-b");
        assert_eq!(m["c"], "server-c");
        assert_eq!(m["d"], "server-d");
        assert_eq!(m["arr"][0], "x");

        // resolve 保留本地 → 服务端接受并返回 resolved
        let resolve_resp = json!({
            "revision": 3,
            "resolved": [{"collection":"todos","objectId":"d1","choice":"local","revision":3,"updatedAt":"2026-01-03T00:00:00Z","deleted":false,"payload":{"id":"d1","title":"本地修改","notes":"","priority":"medium","dueAt":null,"completed":false,"threadId":null,"projectId":null,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}}],
            "rejected": []
        });
        let rstats = apply_resolve_result(&conn, &mut st, &refs2, &resolve_resp).unwrap();
        assert_eq!(rstats.resolved, 1);
        assert!(rstats.errors.is_empty());
        assert!(st.conflicts.is_empty());
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);
        let rev: i64 = conn
            .query_row(
                "SELECT revision FROM sync_revisions WHERE collection='todos' AND object_id='d1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rev, 3);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejected_objects_are_dropped_with_error_and_outbox_edits_during_push_survive() {
        let dir = temp_dir("reject");
        let conn = open_temp_db(&dir);
        conn.execute(
            "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES ('d1','待办','', 'medium', NULL, 0, NULL, NULL, '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let (_objects, refs, _) = collect_push_batch(&conn, 10).unwrap();
        let mut st = StateFile::default();
        // 推送期间本地又修改了同一对象：updated_at 变化
        conn.execute(
            "UPDATE todos SET title = '推送期间的新修改', updated_at = '2026-01-05T00:00:00Z' WHERE id = 'd1'",
            [],
        )
        .unwrap();
        let applied = json!({
            "revision": 1,
            "applied": [{"collection":"todos","objectId":"d1","revision":1,"updatedAt":"2026-01-01T00:00:02Z","deleted":false}],
            "unchanged": [], "conflicts": [], "rejected": []
        });
        let stats = apply_push_result(&conn, &mut st, &refs, &applied).unwrap();
        assert_eq!(stats.applied, 1);
        // 新修改仍在 outbox，且 base_revision 被推进到服务端最新 revision
        assert_eq!(pending_outbox_count(&conn).unwrap(), 1);
        let (base, payload): (Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT base_revision, payload_json FROM sync_outbox WHERE collection='todos' AND object_id='d1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(base, Some(1));
        assert!(payload.unwrap_or_default().contains("推送期间的新修改"));

        // 服务端拒绝：丢弃 outbox 行并记录中文错误
        let (_objects2, refs2, _) = collect_push_batch(&conn, 10).unwrap();
        let rejected_resp = json!({
            "revision": 2,
            "applied": [], "unchanged": [], "conflicts": [],
            "rejected": [{"collection":"todos","objectId":"d1","code":"FORBIDDEN_FIELD","message":"云端同步禁止包含敏感字段：token"}]
        });
        let rstats = apply_push_result(&conn, &mut st, &refs2, &rejected_resp).unwrap();
        assert_eq!(rstats.rejected, 1);
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);
        assert!(rstats.errors[0].contains("FORBIDDEN_FIELD") == false);
        assert!(rstats.errors[0].contains("敏感字段"));
        let _ = fs::remove_dir_all(&dir);
    }


    #[test]
    fn fresh_database_restores_all_app_data_from_pull() {
        let src_dir = temp_dir("restore-src");
        let src = open_temp_db(&src_dir);
        src.execute(
            "INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES ('p1','全量恢复项目','D:/restore','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO threads (id, project_id, title, provider_id, model, status, created_at, updated_at) VALUES ('t1','p1','全量恢复会话','deepseek','deepseek-chat','idle','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO messages (id, thread_id, role, content, reasoning, tool_calls, tool_call_id, reasoning_ms, created_at) VALUES ('m1','t1','assistant','回答正文','思考过程','[{\"id\":\"c1\",\"name\":\"read_file\"}]',NULL,1200,'2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO tool_calls (id, thread_id, name, arguments, status, result, error, approval_id, checkpoint_id, created_at, finished_at) VALUES ('c1','t1','read_file','{\"path\":\"src/main.ts\"}','done','ok',NULL,'ap1','cp1','2026-01-01T00:00:00Z','2026-01-01T00:00:01Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES ('d1','恢复待办','备注','high',NULL,1,'t1','p1','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO plans (thread_id, steps_json, updated_at) VALUES ('t1','[{\"title\":\"步骤一\",\"status\":\"completed\"}]','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at) VALUES ('k1','t1','恢复任务','completed','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO knowledge_notes (id, title, content, tags, created_at, updated_at) VALUES ('n1','恢复笔记','笔记正文','[\"恢复\"]','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO automations (id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at) VALUES ('a1','恢复自动化','每日总结',60,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "UPDATE settings SET value = 'auto', updated_at = '2026-01-01T00:00:00Z' WHERE key = 'approvalMode'",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('lastWorkspaceId','p1','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        src.execute(
            "UPDATE providers SET enabled = 1, default_model = 'deepseek-reasoner', updated_at = '2026-01-01T00:00:00Z' WHERE id = 'deepseek'",
            [],
        )
        .unwrap();

        let (objects, _refs, errs) = collect_push_batch(&src, 500).unwrap();
        assert!(errs.is_empty());
        assert_eq!(objects.len(), 12, "应覆盖 12 类全量应用数据：{:?}", objects.iter().map(|o| format!("{}/{}", o["collection"], o["objectId"])).collect::<Vec<_>>());
        let pull_objects: Vec<Value> = objects
            .iter()
            .enumerate()
            .map(|(i, o)| {
                json!({
                    "collection": o["collection"],
                    "objectId": o["objectId"],
                    "revision": (i as i64) + 1,
                    "updatedAt": "2026-02-01T00:00:00Z",
                    "deleted": o["deleted"].as_bool().unwrap_or(false),
                    "payload": o.get("payload").cloned().unwrap_or(Value::Null),
                })
            })
            .collect();

        // 等价于“删除 .chaos 后重新建库、登录同一账号从云端拉回全部数据”
        let dst_dir = temp_dir("restore-dst");
        let dst = open_temp_db(&dst_dir);
        let mut st = StateFile {
            account_id: Some("u-restore".into()),
            status: "synced".into(),
            ..Default::default()
        };
        let stats = apply_pull_objects(&dst, &mut st, &pull_objects).unwrap();
        assert!(stats.errors.is_empty(), "{:?}", stats.errors);
        assert_eq!(stats.applied, pull_objects.len());
        assert_eq!(stats.skipped, 0);
        assert_eq!(pending_outbox_count(&dst).unwrap(), 0, "云端回放不得触发 outbox");

        let q = |sql: &str| -> String { dst.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(q("SELECT name FROM projects WHERE id='p1'"), "全量恢复项目");
        assert_eq!(q("SELECT title FROM threads WHERE id='t1'"), "全量恢复会话");
        assert_eq!(q("SELECT content FROM messages WHERE id='m1'"), "回答正文");
        assert_eq!(q("SELECT reasoning FROM messages WHERE id='m1'"), "思考过程");
        assert_eq!(dst.query_row("SELECT reasoning_ms FROM messages WHERE id='m1'", [], |r| r.get::<_, Option<i64>>(0)).unwrap(), Some(1200));
        assert!(q("SELECT tool_calls FROM messages WHERE id='m1'").contains("read_file"));
        assert_eq!(q("SELECT name FROM tool_calls WHERE id='c1'"), "read_file");
        assert_eq!(q("SELECT status FROM tool_calls WHERE id='c1'"), "done");
        assert_eq!(q("SELECT result FROM tool_calls WHERE id='c1'"), "ok");
        assert_eq!(q("SELECT title FROM todos WHERE id='d1'"), "恢复待办");
        assert_eq!(dst.query_row("SELECT completed FROM todos WHERE id='d1'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert!(q("SELECT steps_json FROM plans WHERE thread_id='t1'").contains("步骤一"));
        assert_eq!(q("SELECT title FROM tasks WHERE id='k1'"), "恢复任务");
        assert_eq!(q("SELECT content FROM knowledge_notes WHERE id='n1'"), "笔记正文");
        assert_eq!(q("SELECT name FROM automations WHERE id='a1'"), "恢复自动化");
        assert_eq!(dst.query_row("SELECT interval_minutes FROM automations WHERE id='a1'", [], |r| r.get::<_, i64>(0)).unwrap(), 60);
        assert_eq!(q("SELECT value FROM settings WHERE key='approvalMode'"), "auto");
        assert_eq!(q("SELECT value FROM settings WHERE key='lastWorkspaceId'"), "p1");
        assert_eq!(q("SELECT default_model FROM providers WHERE id='deepseek'"), "deepseek-reasoner");
        let counts = compute_synced_counts(&dst);
        assert_eq!(counts["projects"], 1);
        assert_eq!(counts["tool_calls"], 1);
        assert_eq!(counts["knowledge_notes"], 1);
        assert_eq!(counts["automations"], 1);

        let _ = fs::remove_dir_all(&src_dir);
        let _ = fs::remove_dir_all(&dst_dir);
    }

    #[tokio::test]
    async fn live_cloud_roundtrip() {
        if std::env::var("CHAOS_LIVE_CLOUD_TEST").ok().as_deref() != Some("1") {
            eprintln!("跳过真实云端集成测试（设置 CHAOS_LIVE_CLOUD_TEST=1 启用）");
            return;
        }
        let root = temp_dir("live");
        let dir_a = root.join("a");
        let dir_b = root.join("b");
        let cloud_a = root.join("cloud-a");
        let cloud_b = root.join("cloud-b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();
        let conn_a = Mutex::new(open_temp_db(&dir_a));
        let conn_b = Mutex::new(open_temp_db(&dir_b));
        let email = format!("rust-live-{}@example.com", &uuid::Uuid::new_v4().to_string()[..8]);
        let password = "LiveTest#2026";

        // ---------- 设备 A 注册 ----------
        let register_args = CloudAuthArgs {
            email: email.clone(),
            password: password.into(),
            display_name: Some("Rust 集成测试".into()),
        };
        let acc_a = register_account(&cloud_a, &register_args).await.expect("注册失败");
        assert!(acc_a.logged_in);
        assert_eq!(acc_a.base_url, base_url());
        assert_eq!(acc_a.email, email);
        {
            let sess = read_json_file::<SessionFile>(&cloud_a.join(SESSION_FILE)).expect("session.json");
            let enc = sess.access_token_enc.clone().expect("access token 应已保存");
            let raw = decrypt_secret(&cloud_a, &enc).expect("解密 access token");
            assert!(!enc.starts_with("eyJ"), "落盘必须是密文");
            assert!(raw.starts_with("eyJ"), "解密后应为 JWT");
            let text = fs::read_to_string(cloud_a.join(SESSION_FILE)).unwrap();
            assert!(!text.contains(&raw), "session.json 不得包含明文 access token");
            let refresh_enc = sess.refresh_token_enc.clone().expect("refresh token 应已保存");
            let refresh_raw = decrypt_secret(&cloud_a, &refresh_enc).unwrap();
            assert!(!text.contains(&refresh_raw), "session.json 不得包含明文 refresh token");
            assert!(!text.contains("\"accessToken\""), "不得存在明文 accessToken 字段");
        }

        // ---------- 设备 A 本地写入并同步 ----------
        {
            let c = conn_a.lock().unwrap();
            c.execute("INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES ('proj-rust-1','Rust 项目','D:/rust-demo','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO threads (id, project_id, title, provider_id, model, status, created_at, updated_at) VALUES ('thread-rust-1','proj-rust-1','Rust 线程','deepseek','deepseek-chat','idle','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO messages (id, thread_id, role, content, reasoning, tool_calls, tool_call_id, created_at) VALUES ('msg-rust-1','thread-rust-1','user','你好，云同步','',NULL,NULL,'2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at) VALUES ('todo-rust-1','云端待办','', 'high', NULL, 0, NULL, 'proj-rust-1','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("UPDATE settings SET value = 'build', updated_at = '2026-01-01T00:00:00Z' WHERE key = 'chatMode'", []).unwrap();
            c.execute("UPDATE settings SET value = 'true', updated_at = '2026-01-01T00:00:00Z' WHERE key = 'fullAccess'", []).unwrap();
            c.execute("INSERT INTO settings (key, value, updated_at) VALUES ('lastWorkspaceId','proj-rust-1','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO tool_calls (id, thread_id, name, arguments, status, result, error, approval_id, checkpoint_id, created_at, finished_at) VALUES ('tc-rust-1','thread-rust-1','write_file','{\"path\":\"a.txt\"}','done','ok',NULL,NULL,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:01Z')", []).unwrap();
            c.execute("INSERT INTO plans (thread_id, steps_json, updated_at) VALUES ('thread-rust-1','[{\"title\":\"步骤一\",\"status\":\"completed\"}]','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO tasks (id, thread_id, title, status, created_at, updated_at) VALUES ('task-rust-1','thread-rust-1','完成任务','completed','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO knowledge_notes (id, title, content, tags, created_at, updated_at) VALUES ('note-rust-1','云端笔记','笔记正文','[\"rust\"]','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
            c.execute("INSERT INTO automations (id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at) VALUES ('auto-rust-1','每日总结','总结今天的进展',60,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')", []).unwrap();
        }
        let res_a = sync_now_core(&conn_a, &cloud_a, None).await.expect("同步 A 失败");
        assert!(res_a.ok, "{}", res_a.message);
        assert!(res_a.pushed >= 12, "A 应推送全量应用数据，实际 {}", res_a.pushed);
        assert_eq!(res_a.state.status, "synced");
        assert_eq!(res_a.state.pending_outbox, 0);
        assert!(res_a.state.synced_counts["projects"].as_i64().unwrap_or(0) >= 1);
        assert!(res_a.state.synced_counts["messages"].as_i64().unwrap_or(0) >= 1);

        // ---------- 设备 B 登录同一账号并拉取 ----------
        let login_args = CloudAuthArgs {
            email: email.clone(),
            password: password.into(),
            display_name: None,
        };
        let acc_b = login_account(&cloud_b, &login_args).await.expect("B 登录失败");
        assert!(acc_b.logged_in);
        assert_ne!(acc_a.device_id, acc_b.device_id, "两台设备应有不同设备 ID");
        let res_b = sync_now_core(&conn_b, &cloud_b, None).await.expect("同步 B 失败");
        assert!(res_b.ok, "{}", res_b.message);
        {
            let c = conn_b.lock().unwrap();
            let title: String = c.query_row("SELECT title FROM threads WHERE id='thread-rust-1'", [], |r| r.get(0)).unwrap();
            assert_eq!(title, "Rust 线程");
            let content: String = c.query_row("SELECT content FROM messages WHERE id='msg-rust-1'", [], |r| r.get(0)).unwrap();
            assert_eq!(content, "你好，云同步");
            let todo: String = c.query_row("SELECT title FROM todos WHERE id='todo-rust-1'", [], |r| r.get(0)).unwrap();
            assert_eq!(todo, "云端待办");
            let mode: String = c.query_row("SELECT value FROM settings WHERE key='chatMode'", [], |r| r.get(0)).unwrap();
            assert_eq!(mode, "build");
            // 新设备（空库）登录即可拉回全部应用数据，无需手动操作
            assert_eq!(c.query_row::<String, _, _>("SELECT name FROM tool_calls WHERE id='tc-rust-1'", [], |r| r.get(0)).unwrap(), "write_file");
            assert!(c.query_row::<String, _, _>("SELECT steps_json FROM plans WHERE thread_id='thread-rust-1'", [], |r| r.get(0)).unwrap().contains("步骤一"));
            assert_eq!(c.query_row::<String, _, _>("SELECT title FROM tasks WHERE id='task-rust-1'", [], |r| r.get(0)).unwrap(), "完成任务");
            assert_eq!(c.query_row::<String, _, _>("SELECT content FROM knowledge_notes WHERE id='note-rust-1'", [], |r| r.get(0)).unwrap(), "笔记正文");
            assert_eq!(c.query_row::<String, _, _>("SELECT name FROM automations WHERE id='auto-rust-1'", [], |r| r.get(0)).unwrap(), "每日总结");
            assert_eq!(c.query_row::<String, _, _>("SELECT value FROM settings WHERE key='fullAccess'", [], |r| r.get(0)).unwrap(), "true");
            assert_eq!(c.query_row::<String, _, _>("SELECT value FROM settings WHERE key='lastWorkspaceId'", [], |r| r.get(0)).unwrap(), "proj-rust-1");
            assert_eq!(pending_outbox_count(&c).unwrap(), 0, "拉取回放不得产生 outbox 回环");
        }

        // ---------- 两台设备修改同一对象 → 冲突 → 解决 ----------
        {
            let c = conn_a.lock().unwrap();
            c.execute("UPDATE todos SET title = 'A 的修改', updated_at = '2026-01-02T00:00:00Z' WHERE id = 'todo-rust-1'", []).unwrap();
        }
        let res_a2 = sync_now_core(&conn_a, &cloud_a, None).await.unwrap();
        assert!(res_a2.ok, "{}", res_a2.message);
        {
            let c = conn_b.lock().unwrap();
            c.execute("UPDATE todos SET title = 'B 的修改', updated_at = '2026-01-02T00:00:01Z' WHERE id = 'todo-rust-1'", []).unwrap();
        }
        let res_b2 = sync_now_core(&conn_b, &cloud_b, None).await.unwrap();
        assert!(!res_b2.state.conflicts.is_empty(), "应检测到冲突：{}", res_b2.message);
        assert_eq!(res_b2.state.status, "conflict");
        assert_eq!(res_b2.state.conflicts[0].collection, "todos");
        assert_eq!(res_b2.state.conflicts[0].object_id, "todo-rust-1");
        assert_eq!(res_b2.state.conflicts[0].local["payload"]["title"], "B 的修改");
        assert_eq!(res_b2.state.conflicts[0].server["payload"]["title"], "A 的修改");
        assert!(res_b2.state.pending_outbox >= 1, "冲突期间本地修改不应丢失");

        let resolve = resolve_conflicts_core(
            &conn_b,
            &cloud_b,
            &[CloudResolveItem {
                collection: "todos".into(),
                object_id: "todo-rust-1".into(),
                choice: "local".into(),
            }],
            None,
        )
        .await
        .unwrap();
        assert!(resolve.ok, "{}", resolve.message);
        assert!(resolve.state.conflicts.is_empty());
        assert_eq!(resolve.state.status, "synced");

        let res_a3 = sync_now_core(&conn_a, &cloud_a, None).await.unwrap();
        assert!(res_a3.ok, "{}", res_a3.message);
        let title_a: String = {
            let c = conn_a.lock().unwrap();
            c.query_row("SELECT title FROM todos WHERE id='todo-rust-1'", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(title_a, "B 的修改");

        // ---------- 设备列表 / 导出 ----------
        let devices = list_devices_core(&cloud_a).await.expect("设备列表失败");
        assert!(devices.len() >= 2, "两台设备都应登记");
        assert!(devices.iter().any(|d| d.current && d.id == acc_a.device_id));
        let export_dir = root.join("exports");
        let exported = export_account_core(&cloud_a, &export_dir).await.expect("导出失败");
        assert!(Path::new(&exported.path).exists());
        assert!(exported.bytes > 20);
        let exported_text = fs::read_to_string(&exported.path).unwrap();
        assert!(exported_text.contains("thread-rust-1"));

        // ---------- 离线队列：断网修改 → 恢复后自动补同步 ----------
        std::env::set_var("CHAOS_SYNC_BASE_URL", "http://127.0.0.1:9");
        {
            let c = conn_a.lock().unwrap();
            c.execute("UPDATE todos SET title = '离线修改', updated_at = '2026-01-03T00:00:00Z' WHERE id = 'todo-rust-1'", []).unwrap();
        }
        let offline = sync_now_core(&conn_a, &cloud_a, None).await.unwrap();
        assert!(!offline.ok);
        assert_eq!(offline.state.status, "offline");
        assert!(offline.state.pending_outbox >= 1);
        assert!(offline.state.last_error.as_deref().unwrap_or("").contains("离线"));
        std::env::remove_var("CHAOS_SYNC_BASE_URL");
        let recovered = sync_now_core(&conn_a, &cloud_a, None).await.unwrap();
        assert!(recovered.ok, "{}", recovered.message);
        assert_eq!(recovered.state.pending_outbox, 0);
        let res_b4 = sync_now_core(&conn_b, &cloud_b, None).await.unwrap();
        assert!(res_b4.ok, "{}", res_b4.message);
        let title_b: String = {
            let c = conn_b.lock().unwrap();
            c.query_row("SELECT title FROM todos WHERE id='todo-rust-1'", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(title_b, "离线修改");

        // ---------- 退出登录：清除本地令牌，refresh 失效，本地数据保留 ----------
        let sess_before = load_session(&cloud_a);
        let raw_refresh = decrypt_secret(&cloud_a, &sess_before.refresh_token_enc.clone().unwrap()).unwrap();
        let logged_out = logout_account(&cloud_a).await.unwrap();
        assert!(!logged_out.logged_in);
        let s_after = load_session(&cloud_a);
        assert!(s_after.access_token_enc.is_none() && s_after.refresh_token_enc.is_none());
        assert!(!s_after.logged_in);
        let still: i64 = {
            let c = conn_a.lock().unwrap();
            c.query_row("SELECT COUNT(*) FROM todos WHERE id='todo-rust-1'", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(still, 1, "退出登录不得删除本地数据");
        let api = Api::new(&base_url()).unwrap();
        let refresh_after_logout = api
            .send(Method::POST, "/api/auth/refresh", None, Some(&json!({"refreshToken": raw_refresh})))
            .await;
        assert!(refresh_after_logout.is_err(), "退出登录后旧 refresh token 必须失效");
        assert_eq!(refresh_after_logout.err().unwrap().code, "REFRESH_INVALID");

        // ---------- 退出登录不会删除云端账号与数据：全新设备（等价删除 .chaos）登录即可全量恢复 ----------
        let dir_c = root.join("c");
        let cloud_c = root.join("cloud-c");
        fs::create_dir_all(&dir_c).unwrap();
        let conn_c = Mutex::new(open_temp_db(&dir_c));
        let acc_c = login_account(&cloud_c, &login_args).await.expect("退出登录后账号应仍可登录");
        assert!(acc_c.logged_in);
        let res_c = sync_now_core(&conn_c, &cloud_c, None).await.expect("新设备登录后自动拉取失败");
        assert!(res_c.ok, "{}", res_c.message);
        assert!(res_c.pulled >= 12, "新设备应自动拉回全部应用数据，实际 {}", res_c.pulled);
        {
            let c = conn_c.lock().unwrap();
            assert_eq!(c.query_row::<String, _, _>("SELECT title FROM threads WHERE id='thread-rust-1'", [], |r| r.get(0)).unwrap(), "Rust 线程");
            assert_eq!(c.query_row::<String, _, _>("SELECT content FROM messages WHERE id='msg-rust-1'", [], |r| r.get(0)).unwrap(), "你好，云同步");
            assert_eq!(c.query_row::<String, _, _>("SELECT title FROM todos WHERE id='todo-rust-1'", [], |r| r.get(0)).unwrap(), "离线修改");
            assert_eq!(c.query_row::<String, _, _>("SELECT name FROM tool_calls WHERE id='tc-rust-1'", [], |r| r.get(0)).unwrap(), "write_file");
            assert_eq!(c.query_row::<String, _, _>("SELECT content FROM knowledge_notes WHERE id='note-rust-1'", [], |r| r.get(0)).unwrap(), "笔记正文");
            assert_eq!(c.query_row::<String, _, _>("SELECT value FROM settings WHERE key='fullAccess'", [], |r| r.get(0)).unwrap(), "true");
            assert_eq!(pending_outbox_count(&c).unwrap(), 0);
        }

        // ---------- 删除账号：需密码；删除后不能登录，本地数据保留 ----------
        let bad_delete = delete_account_core(&conn_b, &cloud_b, "wrong-password").await;
        assert!(bad_delete.is_err());
        let deleted = delete_account_core(&conn_b, &cloud_b, password).await.expect("删除账号失败");
        assert!(!deleted.logged_in);
        assert_eq!(pending_outbox_count(&conn_b.lock().unwrap()).unwrap(), 0);
        let relogin = login_account(&cloud_b, &login_args).await;
        assert!(relogin.is_err(), "已注销账号不能再次登录");
        // A 重新登录后同步：服务端账号已注销 → 本地登录态被清除
        let _ = login_account(&cloud_a, &login_args).await.expect_err("已注销账号不能登录");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_local_rows_are_backfilled_into_outbox() {
        let dir = temp_dir("backfill");
        let conn = open_temp_db(&dir);
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);

        // 模拟 v0.1.9 之前创建的本地数据：当时没有对应同步触发器，因此行存在但 outbox 为空。
        conn.execute("UPDATE sync_apply_guard SET applying = 1 WHERE id = 1", []).unwrap();
        conn.execute(
            "INSERT INTO todos (id, title, notes, priority, due_at, completed, thread_id, project_id, created_at, updated_at)
             VALUES ('legacy-todo','升级前待办','备注','high','2026-02-01T00:00:00Z',0,'t-legacy','p-legacy','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO knowledge_notes (id, title, content, tags, created_at, updated_at)
             VALUES ('legacy-note','升级前知识库','历史沉淀内容','[\"规范\",\"同步\"]','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO automations (id, name, prompt, interval_minutes, enabled, last_run_at, created_at, updated_at)
             VALUES ('legacy-auto','升级前自动化','每天汇总待办',60,1,NULL,'2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute("UPDATE sync_apply_guard SET applying = 0 WHERE id = 1", []).unwrap();
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0, "回填保护期间不应产生 outbox");

        db::backfill_sync_outbox(&conn).unwrap();
        let mut collections: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT collection FROM sync_outbox ORDER BY collection")
                .unwrap();
            stmt.query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        collections.sort();
        assert_eq!(collections, vec!["automations", "knowledge_notes", "todos"]);

        let (objects, _refs, errors) = collect_push_batch(&conn, 100).unwrap();
        assert!(errors.is_empty());
        assert_eq!(objects.len(), 3);
        let note = objects
            .iter()
            .find(|o| o["collection"] == "knowledge_notes")
            .expect("应包含知识库对象");
        assert_eq!(note["payload"]["title"], "升级前知识库");
        assert_eq!(note["payload"]["content"], "历史沉淀内容");
        let todo = objects
            .iter()
            .find(|o| o["collection"] == "todos")
            .expect("应包含待办对象");
        assert_eq!(todo["payload"]["title"], "升级前待办");
        assert_eq!(todo["payload"]["completed"], false);
        let auto = objects
            .iter()
            .find(|o| o["collection"] == "automations")
            .expect("应包含自动化对象");
        assert_eq!(auto["payload"]["name"], "升级前自动化");
        assert_eq!(auto["payload"]["intervalMinutes"], 60);
        assert_eq!(auto["payload"]["enabled"], true);

        // 幂等：重复调用不会生成重复的 outbox 行。
        db::backfill_sync_outbox(&conn).unwrap();
        assert_eq!(pending_outbox_count(&conn).unwrap(), 3);

        // 已同步过的对象不得再次回填（防止覆盖云端更新）。
        conn.execute("DELETE FROM sync_outbox", []).unwrap();
        for (col, id) in [
            ("todos", "legacy-todo"),
            ("knowledge_notes", "legacy-note"),
            ("automations", "legacy-auto"),
        ] {
            upsert_sync_revision(&conn, col, id, 7, "2026-01-03T00:00:00Z", false).unwrap();
        }
        db::backfill_sync_outbox(&conn).unwrap();
        assert_eq!(pending_outbox_count(&conn).unwrap(), 0);
        drop(conn);

        // 再次启动打开数据库时同样保持幂等。
        let conn2 = open_temp_db(&dir);
        assert_eq!(pending_outbox_count(&conn2).unwrap(), 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
