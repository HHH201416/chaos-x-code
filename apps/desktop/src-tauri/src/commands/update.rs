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

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const REPO_OWNER: &str = "HHH201416";
const REPO_NAME: &str = "chaos-x-code";
const RELEASES_PAGE: &str = "https://github.com/HHH201416/chaos-x-code/releases";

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

async fn fetch_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app.updater().map_err(|e| friendly_updater_error(&e))?;
    updater.check().await.map_err(|e| friendly_updater_error(&e))
}

/// Step 1 — check `latest.json` and compare versions.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, String> {
    let update = fetch_update(&app).await?;
    Ok(build_info(&app, update))
}

/// Step 2 — download the installer in-app, emitting progress, then verify the
/// signature and signed version. The verified bytes are cached for step 3.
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
    emit_progress(&app, "downloading", &version, 0, 0, 0.0, "正在后台下载安装包…");

    let app_cb = app.clone();
    let ver_cb = version.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut last_percent: i64 = -1;
    let app_done = app.clone();
    let ver_done = version.clone();

    let bytes = update
        .download(
            move |chunk_len, content_len| {
                downloaded += chunk_len as u64;
                let total = content_len.unwrap_or(0);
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
                    emit_progress(
                        &app_cb,
                        "downloading",
                        &ver_cb,
                        downloaded,
                        total,
                        percent,
                        "正在后台下载安装包…",
                    );
                }
            },
            move || {
                emit_progress(
                    &app_done,
                    "verifying",
                    &ver_done,
                    downloaded,
                    downloaded,
                    100.0,
                    "下载完成，正在校验签名与 SHA-256…",
                );
            },
        )
        .await
        .map_err(|e| {
            let msg = friendly_updater_error(&e);
            emit_progress(&app, "error", &version, downloaded, 0, 0.0, &msg);
            msg
        })?;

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
    use super::friendly_updater_error;

    #[test]
    fn maps_known_updater_errors_to_chinese() {
        let msg = friendly_updater_error(&tauri_plugin_updater::Error::ReleaseNotFound);
        assert!(msg.contains("latest.json"));
        let msg = friendly_updater_error(&tauri_plugin_updater::Error::EmptyEndpoints);
        assert!(msg.contains("更新地址"));
    }
}
