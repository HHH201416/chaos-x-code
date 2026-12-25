//! One-click, fully in-app update flow built on the official Tauri 2 updater
//! plugin (same model as AXIS):
//!
//!   1. `update_check` reads the release manifest `latest.json` from the
//!      configured endpoint (`releases/latest/download/latest.json`) and
//!      compares versions using the plugin's semver comparator.
//!   2. `update_download` streams the NSIS installer in the background while
//!      emitting `update://progress` events (percent / bytes / stage). The
//!      plugin verifies the minisign signature of the downloaded bytes and
//!      checks that the signature is bound to the announced version.
//!   3. `update_install` re-verifies the cached bytes, emits the installing
//!      stage and launches the installer silently (`/S /UPDATE /R`). The NSIS
//!      script installs without any wizard and relaunches the new build; the
//!      old process exits inside the plugin.
//!   4. `update_relaunch` is a fallback `app.restart()`.
//!
//! The signing private key never ships with the app — only the public key in
//! `tauri.conf.json` (`plugins.updater.pubkey`).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const REPO_OWNER: &str = "HHH201416";
const REPO_NAME: &str = "chaos-x-code";
const RELEASES_PAGE: &str = "https://github.com/HHH201416/chaos-x-code/releases";

/// 华为云备用下载源（与应用内云同步同一台服务器）。更新包始终使用 minisign
/// 官方公钥校验签名与版本绑定，任何线路返回的字节未通过校验都会被拒绝。
const DEFAULT_MIRROR_BASE: &str = "http://113.44.38.81:3100/releases";
const MIRROR_ENV: &str = "CHAOS_UPDATE_MIRROR_BASE";
/// 安装包大小上限（防止异常响应耗尽内存）：128 MB。
const MAX_INSTALLER_BYTES: u64 = 128 * 1024 * 1024;

/// 连接超时：避免 GitHub 资产域名被拦截/丢包时无限等待。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
/// 读取空闲超时：连接建立后 20 秒收不到任何字节即判定当前线路不可用并切换。
/// 之前卡在 0% 的根因正是旧实现没有任何超时（reqwest 默认永不超时）。
const READ_TIMEOUT: Duration = Duration::from_secs(20);
/// 检查更新（latest.json）总超时。
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
/// 单个线路完整下载的总超时（约 6.5 MB 安装包，240 秒覆盖 28 KB/s 以上的网络）。
const DOWNLOAD_TOTAL_TIMEOUT: Duration = Duration::from_secs(240);

#[derive(Default)]
pub struct UpdaterState {
    inner: Mutex<PendingUpdate>,
}

#[derive(Default)]
struct PendingUpdate {
    version: Option<String>,
    bytes: Option<Vec<u8>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub size: u64,
    pub download_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: Option<String>,
    pub release_tag: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: Option<String>,
    pub assets: Vec<UpdateAsset>,
    pub checked_at: String,
    pub repo_url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub stage: String,
    pub version: String,
    pub downloaded: u64,
    pub total: u64,
    pub percent: f64,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadResult {
    pub version: String,
    pub size: u64,
    pub verified: bool,
}

#[derive(serde::Deserialize)]
pub struct UpdateOpenArgs {
    pub url: String,
}

fn emit_progress(
    app: &AppHandle,
    stage: &str,
    version: &str,
    downloaded: u64,
    total: u64,
    percent: f64,
    message: &str,
) {
    let _ = app.emit(
        "update://progress",
        UpdateProgress {
            stage: stage.to_string(),
            version: version.to_string(),
            downloaded,
            total,
            percent,
            message: message.to_string(),
        },
    );
}

/// Translate updater plugin errors into clear, actionable Chinese messages.
fn friendly_updater_error(err: &tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error as E;
    match err {
        E::EmptyEndpoints => "更新配置缺少更新地址（endpoints），无法检查更新".to_string(),
        E::ReleaseNotFound => "未找到更新清单（latest.json），请稍后重试".to_string(),
        E::TargetNotFound(t) => format!("更新清单中没有适用于当前平台的安装包（{}）", t),
        E::TargetsNotFound(list) => format!(
            "更新清单中没有适用于 Windows x64 的安装包（候选：{}）",
            list.join(", ")
        ),
        E::Reqwest(e) => {
            if e.is_timeout() {
                "连接更新服务器超时，请检查网络或代理后重试".to_string()
            } else if e.is_connect() {
                "无法连接更新服务器（GitHub Releases），请检查网络或代理后重试".to_string()
            } else {
                format!("请求更新服务器失败：{}", e)
            }
        }
        E::Network(msg) => {
            if msg.to_ascii_lowercase().contains("status") {
                format!("下载安装包失败（{}），请稍后重试", msg)
            } else {
                format!("下载安装包中断：{}", msg)
            }
        }
        E::Minisign(_) | E::Base64(_) | E::SignatureUtf8(_) => {
            "更新签名校验失败：安装包与官方签名不匹配，已停止安装".to_string()
        }
        E::SignedVersionMismatch { signed, announced } => format!(
            "更新签名版本不匹配（签名 v{}，清单 v{}），已停止安装",
            signed, announced
        ),
        E::InsecureTransportProtocol => "更新地址必须使用 HTTPS，已拒绝不安全的更新源".to_string(),
        E::UnsupportedOs | E::UnsupportedArch => "当前系统或架构不支持应用内更新".to_string(),
        E::Io(e) => format!("读写更新文件失败（可能权限不足或被占用）：{}", e),
        other => format!("更新失败：{}", other),
    }
}

fn build_info(app: &AppHandle, update: Option<Update>) -> UpdateInfo {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let checked_at = crate::db::now_iso();
    match update {
        Some(u) => {
            let version = u.version.clone();
            let asset_name = format!("ChaosXCode_Setup_v{}.exe", version);
            let published = u
                .raw_json
                .get("pub_date")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| u.date.map(|d| d.to_string()));
            let _ = app;
            UpdateInfo {
                current_version: current,
                latest_version: version.clone(),
                has_update: true,
                release_name: Some(format!("Chaos X Code v{}", version)),
                release_tag: format!("v{}", version),
                release_notes: u.body.clone().unwrap_or_default(),
                release_url: format!("{}/tag/v{}", RELEASES_PAGE, version),
                published_at: published,
                assets: vec![UpdateAsset {
                    name: asset_name,
                    size: 0,
                    download_url: u.download_url.to_string(),
                }],
                checked_at,
                repo_url: format!("https://github.com/{}/{}", REPO_OWNER, REPO_NAME),
            }
        }
        None => UpdateInfo {
            current_version: current.clone(),
            latest_version: current.clone(),
            has_update: false,
            release_name: Some(format!("Chaos X Code v{}", current)),
            release_tag: format!("v{}", current),
            release_notes: String::new(),
            release_url: format!("{}/tag/v{}", RELEASES_PAGE, current),
            published_at: None,
            assets: Vec::new(),
            checked_at,
            repo_url: format!("https://github.com/{}/{}", REPO_OWNER, REPO_NAME),
        },
    }
}

/// Check `latest.json` with strict timeouts so a stalled network can never
/// leave the update UI spinning forever.
async fn fetch_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .configure_client(|builder| {
            builder
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(READ_TIMEOUT)
                .timeout(CHECK_TIMEOUT)
        })
        .build()
        .map_err(|e| friendly_updater_error(&e))?;
    updater.check().await.map_err(|e| friendly_updater_error(&e))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DownloadSource {
    label: String,
    url: String,
}

/// Stable identifier used by tests / logs to know which route succeeded.
#[cfg(test)]
impl DownloadSource {
    fn is_mirror(&self) -> bool {
        self.label.contains("镜像")
    }
}

fn build_download_sources(
    file_name: &str,
    github_url: &str,
    manifest_mirrors: &[String],
    env_mirror: Option<&str>,
) -> Vec<DownloadSource> {
    let mut sources: Vec<DownloadSource> = Vec::new();
    let mut push = |label: &str, url: String| {
        let url = url.trim().trim_end_matches('/').to_string();
        if url.is_empty() || sources.iter().any(|s| s.url == url) {
            return;
        }
        sources.push(DownloadSource {
            label: label.to_string(),
            url,
        });
    };

    let mut bases: Vec<String> = Vec::new();
    for raw in manifest_mirrors {
        let base = raw.trim().trim_end_matches('/');
        if (base.starts_with("http://") || base.starts_with("https://")) && !bases.iter().any(|b| b == base) {
            bases.push(base.to_string());
        }
    }
    if bases.is_empty() {
        if let Some(env) = env_mirror {
            let base = env.trim().trim_end_matches('/');
            if (base.starts_with("http://") || base.starts_with("https://")) && !base.is_empty() {
                bases.push(base.to_string());
            }
        }
    }
    if bases.is_empty() {
        bases.push(DEFAULT_MIRROR_BASE.trim_end_matches('/').to_string());
    }
    for (idx, base) in bases.iter().enumerate() {
        let label = if idx == 0 { "华为云镜像" } else { "备用镜像" };
        push(label, format!("{}/{}", base, file_name));
    }
    // GitHub 原始资产地址作为最后兜底（部分网络会卡在 release-assets.githubusercontent.com）。
    push("GitHub 主线", github_url.to_string());
    sources
}

/// Build candidate download routes for this update: Huawei Cloud mirror first
/// (fast and reachable from mainland China), then the GitHub asset URL.
fn download_sources(update: &Update, version: &str) -> Vec<DownloadSource> {
    let file_name = format!("ChaosXCode_Setup_v{}.exe", version);
    let manifest_mirrors: Vec<String> = update
        .raw_json
        .get("mirrors")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let env_mirror = std::env::var(MIRROR_ENV).ok();
    build_download_sources(
        &file_name,
        update.download_url.as_str(),
        &manifest_mirrors,
        env_mirror.as_deref(),
    )
}

fn build_download_client(
    connect: Duration,
    read: Duration,
    total: Duration,
) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!(
            "ChaosXCode/{} (Windows NT 10.0; x64)",
            env!("CARGO_PKG_VERSION")
        ))
        .connect_timeout(connect)
        .read_timeout(read)
        .timeout(total)
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("初始化下载客户端失败：{}", e))
}

fn describe_download_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "连接或读取超时".to_string()
    } else if err.is_connect() {
        "无法连接服务器（网络不可达、被拦截或 DNS 解析失败）".to_string()
    } else if err.is_body() || err.is_decode() {
        format!("下载中断：{}", err)
    } else {
        format!("请求失败：{}", err)
    }
}

#[derive(Debug, Clone, Copy)]
struct DownloadTick {
    downloaded: u64,
    total: u64,
    percent: f64,
}

/// Stream one download URL with byte progress; never waits indefinitely
/// (connect / read-idle / total timeouts). Signature is verified by caller.
async fn download_stream<F: FnMut(DownloadTick)>(
    client: &reqwest::Client,
    url: &str,
    mut on_progress: F,
) -> Result<Vec<u8>, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|e| describe_download_error(&e))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("服务器返回 HTTP {}", status.as_u16()));
    }

    let total = response.content_length().unwrap_or(0);
    if total > MAX_INSTALLER_BYTES {
        return Err(format!(
            "安装包体积异常（{} 字节），已拒绝下载",
            total
        ));
    }
    let mut bytes: Vec<u8> = if total > 0 {
        Vec::with_capacity(total as usize)
    } else {
        Vec::new()
    };
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut last_percent: i64 = -1;

    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| describe_download_error(&e))?;
        downloaded += chunk.len() as u64;
        if downloaded > MAX_INSTALLER_BYTES {
            return Err("安装包体积超出上限，已停止下载".to_string());
        }
        bytes.extend_from_slice(&chunk);
        let percent = if total > 0 {
            (downloaded as f64 / total as f64 * 100.0).min(100.0)
        } else {
            0.0
        };
        let pct_int = percent as i64;
        if last_emit.elapsed() >= Duration::from_millis(90)
            || pct_int != last_percent
            || total == 0
        {
            last_emit = Instant::now();
            last_percent = pct_int;
            on_progress(DownloadTick {
                downloaded,
                total,
                percent,
            });
        }
    }
    if bytes.is_empty() {
        return Err("下载内容为空".to_string());
    }
    on_progress(DownloadTick {
        downloaded,
        total: total.max(downloaded),
        percent: 100.0,
    });
    Ok(bytes)
}

/// Step 1 — check `latest.json` and compare versions.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, String> {
    let update = fetch_update(&app).await?;
    Ok(build_info(&app, update))
}

/// Step 2 — download the installer in-app with multi-route failover and strict
/// timeouts, emitting progress, then verify the minisign signature and signed
/// version. The verified bytes are cached for step 3.
#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<UpdateDownloadResult, String> {
    emit_progress(&app, "checking", "", 0, 0, 0.0, "正在获取最新版本信息…");
    let update = match fetch_update(&app).await {
        Ok(Some(u)) => u,
        Ok(None) => {
            let msg = "当前已是最新版本，无需下载更新".to_string();
            emit_progress(&app, "error", "", 0, 0, 0.0, &msg);
            return Err(msg);
        }
        Err(e) => {
            emit_progress(&app, "error", "", 0, 0, 0.0, &e);
            return Err(e);
        }
    };
    let version = update.version.clone();
    let sources = download_sources(&update, &version);
    let client = match build_download_client(CONNECT_TIMEOUT, READ_TIMEOUT, DOWNLOAD_TOTAL_TIMEOUT) {
        Ok(c) => c,
        Err(e) => {
            emit_progress(&app, "error", &version, 0, 0, 0.0, &e);
            return Err(e);
        }
    };

    let mut verified: Option<Vec<u8>> = None;
    let mut failures: Vec<String> = Vec::new();
    let source_count = sources.len();

    for (idx, source) in sources.iter().enumerate() {
        let start_msg = format!("正在通过{}下载安装包…", source.label);
        emit_progress(&app, "downloading", &version, 0, 0, 0.0, &start_msg);

        let app_cb = app.clone();
        let ver_cb = version.clone();
        let label_cb = source.label.clone();
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_percent: i64 = -1;

        let result = download_stream(&client, &source.url, |tick| {
            let pct_int = tick.percent as i64;
            if last_emit.elapsed() >= Duration::from_millis(90)
                || pct_int != last_percent
                || tick.total == 0
            {
                last_emit = Instant::now();
                last_percent = pct_int;
                emit_progress(
                    &app_cb,
                    "downloading",
                    &ver_cb,
                    tick.downloaded,
                    tick.total,
                    tick.percent,
                    &format!("正在通过{}下载安装包…", label_cb),
                );
            }
        })
        .await;

        match result {
            Ok(bytes) => {
                let size = bytes.len() as u64;
                emit_progress(
                    &app,
                    "verifying",
                    &version,
                    size,
                    size,
                    100.0,
                    "下载完成，正在校验官方签名与版本绑定…",
                );
                match update.verify(&bytes) {
                    Ok(()) => {
                        verified = Some(bytes);
                        break;
                    }
                    Err(e) => {
                        let reason = format!(
                            "{}下载的安装包未通过签名校验：{}",
                            source.label,
                            friendly_updater_error(&e)
                        );
                        failures.push(reason.clone());
                        let has_next = idx + 1 < source_count;
                        let retry_msg = if has_next {
                            format!("{}校验未通过，正在切换备用线路…", source.label)
                        } else {
                            reason
                        };
                        emit_progress(&app, "downloading", &version, 0, 0, 0.0, &retry_msg);
                    }
                }
            }
            Err(err) => {
                let reason = format!("{}下载失败：{}", source.label, err);
                failures.push(reason.clone());
                if idx + 1 < source_count {
                    emit_progress(
                        &app,
                        "downloading",
                        &version,
                        0,
                        0,
                        0.0,
                        &format!("{}不可用，正在切换备用线路…", source.label),
                    );
                }
            }
        }
    }

    let bytes = match verified {
        Some(b) => b,
        None => {
            let detail = failures.join("；");
            let msg = format!("更新下载失败（已尝试 {} 条线路）：{}", source_count, detail);
            emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
            return Err(msg);
        }
    };

    let size = bytes.len() as u64;
    {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "更新状态已损坏，请重启应用".to_string())?;
        guard.version = Some(version.clone());
        guard.bytes = Some(bytes);
    }
    emit_progress(
        &app,
        "downloaded",
        &version,
        size,
        size,
        100.0,
        "签名与完整性校验通过，等待安装",
    );
    Ok(UpdateDownloadResult {
        version,
        size,
        verified: true,
    })
}

/// Step 3 — verify the cached bytes once more and hand off to the silent NSIS
/// installer. On Windows the plugin launches the installer and exits this
/// process; the installer relaunches the freshly installed build.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<(), String> {
    let (version, bytes) = {
        let guard = state
            .inner
            .lock()
            .map_err(|_| "更新状态已损坏，请重启应用".to_string())?;
        match (&guard.version, &guard.bytes) {
            (Some(v), Some(b)) => (v.clone(), b.clone()),
            _ => {
                let msg = "尚未下载更新安装包，请先点击检查更新并下载".to_string();
                emit_progress(&app, "error", "", 0, 0, 0.0, &msg);
                return Err(msg);
            }
        }
    };

    emit_progress(
        &app,
        "installing",
        &version,
        bytes.len() as u64,
        bytes.len() as u64,
        100.0,
        "正在后台静默安装更新，完成后将自动重启…",
    );

    let update = match fetch_update(&app).await {
        Ok(Some(u)) => u,
        Ok(None) => {
            let msg = "当前已是最新版本，无需安装更新".to_string();
            emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
            return Err(msg);
        }
        Err(e) => {
            emit_progress(&app, "error", &version, 0, 0, 0.0, &e);
            return Err(e);
        }
    };
    if update.version != version {
        let msg = format!(
            "更新版本已变化（已下载 v{}，最新为 v{}），请重新检查更新",
            version, update.version
        );
        emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
        return Err(msg);
    }

    // Defensive re-verification before executing anything: minisign signature +
    // signed-version binding. Never install bytes that fail verification.
    if let Err(e) = update.verify(&bytes) {
        let msg = friendly_updater_error(&e);
        emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
        return Err(msg);
    }

    // Let the renderer paint the "正在安装更新…" state before handing off.
    tokio::time::sleep(Duration::from_millis(450)).await;

    match update.install(&bytes) {
        Ok(()) => {
            // Non-Windows platforms return here; the caller then invokes relaunch.
            emit_progress(
                &app,
                "relaunching",
                &version,
                bytes.len() as u64,
                bytes.len() as u64,
                100.0,
                "安装完成，正在重启应用…",
            );
            Ok(())
        }
        Err(e) => {
            let msg = friendly_updater_error(&e);
            emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
            Err(msg)
        }
    }
}

/// Step 4 — fallback relaunch (the Windows NSIS installer relaunches itself
/// via `/R`; this is used if installation returned without exiting).
#[tauri::command]
pub fn update_relaunch(app: AppHandle) -> Result<(), String> {
    app.restart();
}

/// Open a Chaos X Code GitHub page in the user's default browser (secondary
/// "view on GitHub" link only; updates never require leaving the app).
#[tauri::command]
pub fn update_open(args: UpdateOpenArgs) -> Result<(), String> {
    let url = args.url.trim().to_string();
    let allowed = format!("https://github.com/{}/{}", REPO_OWNER, REPO_NAME);
    if !url.starts_with(&allowed) {
        return Err("仅允许打开 Chaos X Code 的 GitHub 页面".to_string());
    }
    if url.len() > 512 || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接格式无效".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn maps_known_updater_errors_to_chinese() {
        let msg = friendly_updater_error(&tauri_plugin_updater::Error::ReleaseNotFound);
        assert!(msg.contains("latest.json"));
        let msg = friendly_updater_error(&tauri_plugin_updater::Error::EmptyEndpoints);
        assert!(msg.contains("更新地址"));
    }

    #[test]
    fn download_sources_prefer_mirror_then_github() {
        let sources = build_download_sources(
            "ChaosXCode_Setup_v0.1.7.exe",
            "https://github.com/HHH201416/chaos-x-code/releases/download/v0.1.7/ChaosXCode_Setup_v0.1.7.exe",
            &["http://113.44.38.81:3100/releases/".to_string()],
            Some("http://ignored.example/mirror"),
        );
        assert_eq!(sources.len(), 2);
        assert!(sources[0].is_mirror());
        assert_eq!(
            sources[0].url,
            "http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.7.exe"
        );
        assert_eq!(sources[1].label, "GitHub 主线");
        assert!(sources[1].url.starts_with("https://github.com/"));

        // 清单未提供镜像时使用环境变量覆盖；都没有时回落到内置华为云镜像。
        let from_env = build_download_sources(
            "ChaosXCode_Setup_v0.1.7.exe",
            "https://github.com/a/b",
            &[],
            Some("https://mirror.example/rel/"),
        );
        assert_eq!(from_env[0].url, "https://mirror.example/rel/ChaosXCode_Setup_v0.1.7.exe");
        let from_default = build_download_sources("ChaosXCode_Setup_v0.1.7.exe", "https://github.com/a/b", &[], None);
        assert_eq!(
            from_default[0].url,
            "http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.7.exe"
        );
        // 相同 URL 不重复尝试。
        let dedup = build_download_sources(
            "ChaosXCode_Setup_v0.1.7.exe",
            "http://113.44.38.81:3100/releases/ChaosXCode_Setup_v0.1.7.exe",
            &["http://113.44.38.81:3100/releases".to_string()],
            None,
        );
        assert_eq!(dedup.len(), 1);
    }

    fn spawn_once_server(body: &'static [u8], stall: std::time::Duration) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                if !stall.is_zero() {
                    thread::sleep(stall);
                    return;
                }
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(body);
                let _ = stream.flush();
            }
        });
        format!("http://{}/ChaosXCode_Setup_test.exe", addr)
    }

    #[tokio::test]
    async fn download_stream_reports_progress_and_returns_bytes() {
        let url = spawn_once_server(b"hello-update-bytes", Duration::ZERO);
        let client = build_download_client(
            Duration::from_secs(2),
            Duration::from_secs(2),
            Duration::from_secs(5),
        )
        .expect("client");
        let mut ticks: Vec<DownloadTick> = Vec::new();
        let bytes = download_stream(&client, &url, |tick| ticks.push(tick))
            .await
            .expect("download ok");
        assert_eq!(bytes, b"hello-update-bytes");
        assert!(!ticks.is_empty());
        let last = ticks.last().copied().unwrap();
        assert_eq!(last.downloaded, 18);
        assert_eq!(last.total, 18);
        assert!(last.percent >= 100.0);
    }

    #[tokio::test]
    async fn download_stream_times_out_instead_of_hanging_forever() {
        let url = spawn_once_server(b"", Duration::from_millis(1500));
        let client = build_download_client(
            Duration::from_millis(400),
            Duration::from_millis(250),
            Duration::from_secs(5),
        )
        .expect("client");
        let started = Instant::now();
        let err = download_stream(&client, &url, |_| {})
            .await
            .expect_err("stalled server must time out");
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_millis(1200),
            "should abort on read timeout, took {:?}",
            elapsed
        );
        assert!(err.contains("超时"), "unexpected error: {}", err);
    }
}
