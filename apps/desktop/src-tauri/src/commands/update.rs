//! GitHub Releases based update checker and silent self-updater.
//!
//! The public repository (not the dev source) is the single source of truth for
//! releases: `GET /repos/{owner}/{repo}/releases/latest`. No credentials are
//! required, and no local data is ever sent to GitHub.
//!
//! Self-update flow:
//!   1. `update_check` asks GitHub for the latest release and compares versions.
//!   2. `update_install` downloads `ChaosXCode_Setup_v*.exe` into
//!      `%LOCALAPPDATA%\ChaosXCode\updates`, verifies its SHA-256 against the
//!      release's `SHA256SUMS.txt`, then spawns a hidden PowerShell helper.
//!   3. The helper shows a centered in-place overlay ("Chaos X Code 正在安装更新，
//!      请稍后" / 新版本 vX), waits for this process to exit, runs the installer
//!      silently (`/S`, no wizard window), then launches the new build. The
//!      installer package never opens a visible installer window.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

const GITHUB_OWNER: &str = "HHH201416";
const GITHUB_REPO: &str = "chaos-x-code";
const RELEASES_PAGE: &str = "https://github.com/HHH201416/chaos-x-code/releases";
const ALLOWED_URL_PREFIX: &str = "https://github.com/HHH201416/chaos-x-code";
const MAX_INSTALLER_BYTES: u64 = 180 * 1024 * 1024;
const MAX_SUMS_BYTES: u64 = 256 * 1024;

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

#[derive(Deserialize)]
pub struct UpdateOpenArgs {
    pub url: String,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: Option<String>,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: Option<String>,
    size: Option<u64>,
    browser_download_url: Option<String>,
}

/// Parse a semver-ish tag (`v0.1.1`, `0.1.1-beta.1`) into numeric components.
fn version_parts(v: &str) -> Vec<u64> {
    let core = v
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    core.split('.')
        .map(|p| {
            p.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .unwrap_or(0)
        })
        .collect()
}

/// True when `latest` is strictly newer than `current`.
fn is_newer(latest: &str, current: &str) -> bool {
    let a = version_parts(latest);
    let b = version_parts(current);
    let len = a.len().max(b.len());
    for i in 0..len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    // Same numeric core: treat a plain release as newer than a pre-release of it.
    let pre_a = latest.contains('-');
    let pre_b = current.contains('-');
    pre_b && !pre_a
}

fn api_url() -> String {
    // Optional override for tests / private mirrors. Only http(s) allowed.
    if let Ok(custom) = std::env::var("CHAOS_UPDATE_API_URL") {
        let custom = custom.trim().to_string();
        if custom.starts_with("https://")
            || custom.starts_with("http://127.0.0.1")
            || custom.starts_with("http://localhost")
        {
            return custom;
        }
    }
    format!(
        "https://api.github.com/repos/{}/{}/releases/latest",
        GITHUB_OWNER, GITHUB_REPO
    )
}

fn friendly_error(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "连接 GitHub 超时，请检查网络或代理设置后重试".to_string()
    } else if e.is_connect() {
        "无法连接 GitHub（api.github.com），请检查网络或代理设置".to_string()
    } else if e.is_decode() {
        "GitHub 返回了无法解析的数据，请稍后重试".to_string()
    } else {
        format!("检查更新失败：{}", e)
    }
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

async fn fetch_latest(client: &reqwest::Client) -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let resp = client
        .get(api_url())
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| friendly_error(&e))?;

    let status = resp.status();
    if status.as_u16() == 404 {
        return Err("GitHub 仓库尚未发布任何 Release".to_string());
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        return Err("GitHub API 请求过于频繁，请稍后再试".to_string());
    }
    if !status.is_success() {
        return Err(format!("GitHub API 返回 HTTP {}", status.as_u16()));
    }

    let release: GitHubRelease = resp.json().await.map_err(|e| friendly_error(&e))?;
    let tag = release
        .tag_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("")
        .to_string();
    if tag.is_empty() {
        return Err("GitHub Release 缺少版本标签".to_string());
    }
    let latest_version = tag.trim_start_matches(['v', 'V']).to_string();
    let has_update = is_newer(&latest_version, &current_version);

    let release_url = release
        .html_url
        .as_deref()
        .map(str::trim)
        .filter(|u| u.starts_with(ALLOWED_URL_PREFIX))
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}/tag/{}", RELEASES_PAGE, tag));

    let assets = release
        .assets
        .into_iter()
        .filter_map(|a| {
            let name = a.name?;
            let url = a.browser_download_url?;
            if !url.starts_with(ALLOWED_URL_PREFIX) {
                return None;
            }
            Some(UpdateAsset {
                name,
                size: a.size.unwrap_or(0),
                download_url: url,
            })
        })
        .collect();

    Ok(UpdateInfo {
        current_version,
        latest_version,
        has_update,
        release_name: release.name.filter(|s| !s.trim().is_empty()),
        release_tag: tag,
        release_notes: release.body.unwrap_or_default(),
        release_url,
        published_at: release.published_at,
        assets,
        checked_at: crate::db::now_iso(),
        repo_url: format!("https://github.com/{}/{}", GITHUB_OWNER, GITHUB_REPO),
    })
}

/// Check the latest GitHub Release and compare it with this build's version.
#[tauri::command]
pub async fn update_check() -> Result<UpdateInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("ChaosXCode/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{}", e))?;
    fetch_latest(&client).await
}

/// Open a Chaos X Code GitHub page in the user's default browser.
/// Only URLs under the project's GitHub namespace are accepted.
#[tauri::command]
pub fn update_open(args: UpdateOpenArgs) -> Result<(), String> {
    let url = args.url.trim().to_string();
    if !url.starts_with(ALLOWED_URL_PREFIX) {
        return Err("仅允许打开 Chaos X Code 的 GitHub 页面".to_string());
    }
    if url.len() > 512 || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接格式无效".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("无法打开浏览器：{}", e))?;
    }
    Ok(())
}

fn updates_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    Ok(base.join("ChaosXCode").join("updates"))
}

fn sanitize_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ChaosXCode_Setup.exe");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if cleaned.to_ascii_lowercase().ends_with(".exe") && cleaned.len() > 4 {
        cleaned
    } else {
        "ChaosXCode_Setup.exe".to_string()
    }
}

fn parse_sums(text: &str, file_name: &str) -> Option<String> {
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let name = parts.next().unwrap_or("").trim_start_matches('*');
        if name.eq_ignore_ascii_case(file_name)
            && hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{:02x}", b);
    }
    out
}

/// Read the expected SHA-256 for the installer from the release's SHA256SUMS.txt.
async fn fetch_expected_sha(
    client: &reqwest::Client,
    assets: &[UpdateAsset],
    installer_name: &str,
) -> Result<Option<String>, String> {
    let Some(sums) = assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"))
    else {
        return Ok(None);
    };
    let resp = client
        .get(&sums.download_url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("获取校验文件失败：{}", friendly_error(&e)))?;
    if !resp.status().is_success() {
        return Err(format!(
            "获取校验文件失败：HTTP {}",
            resp.status().as_u16()
        ));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("下载校验文件失败：{}", friendly_error(&e)))?;
    if bytes.len() as u64 > MAX_SUMS_BYTES {
        return Err("校验文件异常（体积过大），已取消更新".to_string());
    }
    let text = String::from_utf8_lossy(&bytes);
    match parse_sums(&text, installer_name) {
        Some(hash) => Ok(Some(hash)),
        None => Err("发布校验文件中未找到安装包记录，已取消更新".to_string()),
    }
}

/// Download the latest installer, verify its SHA-256, then hand off to the
/// hidden updater helper. The app exits shortly afterwards; the helper keeps a
/// centered overlay visible while silently installing and then restarts the app.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    emit_progress(&app, "checking", "", 0, 0, 0.0, "正在获取最新版本信息…");

    let client = reqwest::Client::builder()
        .user_agent(format!("ChaosXCode/{}", current_version))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| {
            let msg = format!("初始化网络客户端失败：{}", e);
            emit_progress(&app, "error", "", 0, 0, 0.0, &msg);
            msg
        })?;

    let info = fetch_latest(&client).await.map_err(|e| {
        emit_progress(&app, "error", "", 0, 0, 0.0, &e);
        e
    })?;
    if !info.has_update {
        let msg = format!("当前版本 v{} 已是最新版本", current_version);
        emit_progress(&app, "error", &info.latest_version, 0, 0, 0.0, &msg);
        return Err(msg);
    }
    let version = info.latest_version.clone();

    let setup_asset = info
        .assets
        .iter()
        .find(|a| {
            let n = a.name.to_ascii_lowercase();
            n.starts_with("chaosxcode_setup_") && n.ends_with(".exe")
        })
        .cloned()
        .ok_or_else(|| {
            let msg = "最新 Release 中未找到 Windows 安装包（ChaosXCode_Setup_*.exe），请前往 GitHub Releases 手动下载".to_string();
            emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
            msg
        })?;
    if !setup_asset.download_url.starts_with(ALLOWED_URL_PREFIX) {
        let msg = "安装包下载地址不在允许的 GitHub 仓库范围内".to_string();
        emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
        return Err(msg);
    }

    let dir = updates_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新目录：{}", e))?;
    let file_name = sanitize_file_name(&setup_asset.name);
    let final_path = dir.join(&file_name);
    let part_path = dir.join(format!("{}.part", file_name));

    let expected_sha = match fetch_expected_sha(&client, &info.assets, &setup_asset.name).await {
        Ok(v) => v,
        Err(e) => {
            emit_progress(&app, "error", &version, 0, 0, 0.0, &e);
            return Err(e);
        }
    };

    emit_progress(
        &app,
        "downloading",
        &version,
        0,
        setup_asset.size,
        0.0,
        "正在下载安装包…",
    );

    let resp = client
        .get(&setup_asset.download_url)
        .header("Accept", "application/octet-stream")
        .send()
        .await
        .map_err(|e| {
            let msg = friendly_error(&e);
            emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
            msg
        })?;
    if !resp.status().is_success() {
        let msg = format!("下载安装包失败：HTTP {}", resp.status().as_u16());
        emit_progress(&app, "error", &version, 0, 0, 0.0, &msg);
        return Err(msg);
    }
    let total = resp.content_length().unwrap_or(setup_asset.size);

    let mut file = File::create(&part_path).map_err(|e| {
        let msg = format!("无法写入更新文件：{}", e);
        emit_progress(&app, "error", &version, 0, total, 0.0, &msg);
        msg
    })?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut stream = resp.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                let _ = fs::remove_file(&part_path);
                let msg = format!("下载安装包中断：{}", friendly_error(&e));
                emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
                return Err(msg);
            }
        };
        downloaded += chunk.len() as u64;
        if downloaded > MAX_INSTALLER_BYTES {
            drop(file);
            let _ = fs::remove_file(&part_path);
            let msg = "安装包超过允许的最大体积，已取消更新".to_string();
            emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
            return Err(msg);
        }
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&part_path);
            let msg = format!("写入安装包失败：{}", e);
            emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
            return Err(msg);
        }
        hasher.update(&chunk);
        if last_emit.elapsed() >= Duration::from_millis(120) {
            let percent = if total > 0 {
                (downloaded as f64 / total as f64 * 100.0).min(100.0)
            } else {
                0.0
            };
            emit_progress(
                &app,
                "downloading",
                &version,
                downloaded,
                total,
                percent,
                "正在下载安装包…",
            );
            last_emit = Instant::now();
        }
    }
    if let Err(e) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&part_path);
        let msg = format!("保存安装包失败：{}", e);
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
        return Err(msg);
    }
    drop(file);

    let actual_sha = hex_encode(&hasher.finalize());
    if let Some(expected) = expected_sha {
        emit_progress(
            &app,
            "verifying",
            &version,
            downloaded,
            downloaded.max(total),
            100.0,
            "正在校验安装包完整性…",
        );
        if !actual_sha.eq_ignore_ascii_case(&expected) {
            let _ = fs::remove_file(&part_path);
            let msg = "安装包 SHA-256 校验失败，已取消更新（请稍后重试或前往 GitHub Releases 手动下载）".to_string();
            emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
            return Err(msg);
        }
    }
    if downloaded < 100_000 {
        let _ = fs::remove_file(&part_path);
        let msg = "下载的安装包不完整，已取消更新".to_string();
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
        return Err(msg);
    }
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part_path, &final_path).map_err(|e| {
        let msg = format!("准备安装包失败：{}", e);
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
        msg
    })?;

    emit_progress(
        &app,
        "installing",
        &version,
        downloaded,
        downloaded.max(total),
        100.0,
        "正在后台静默安装，完成后将自动重启应用…",
    );

    let script_path = dir.join("apply-update.ps1");
    write_updater_script(&script_path).map_err(|e| {
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &e);
        e
    })?;
    let exe = std::env::current_exe().map_err(|e| {
        let msg = format!("无法定位当前程序路径：{}", e);
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &msg);
        msg
    })?;

    let version_label = format!("v{}", version);
    spawn_updater(
        &script_path.to_string_lossy(),
        &final_path.to_string_lossy(),
        &version_label,
        &exe.to_string_lossy(),
        &dir.to_string_lossy(),
    )
    .map_err(|e| {
        emit_progress(&app, "error", &version, downloaded, total, 0.0, &e);
        e
    })?;

    // Give the helper time to show its overlay, then quit so the installer can
    // replace the running executable without prompting or showing any window.
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(900)).await;
        app_handle.exit(0);
    });
    Ok(())
}

fn spawn_updater(
    script: &str,
    setup: &str,
    version: &str,
    old_exe: &str,
    work_dir: &str,
) -> Result<(), String> {
    let pid = std::process::id().to_string();
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        script,
        "-ParentPid",
        &pid,
        "-Setup",
        setup,
        "-Version",
        version,
        "-OldExe",
        old_exe,
        "-WorkDir",
        work_dir,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the helper itself must stay invisible; its WPF
        // overlay is the only thing shown on screen.
        cmd.creation_flags(0x0800_0000);
    }
    cmd.spawn()
        .map_err(|e| format!("无法启动更新安装进程：{}", e))?;
    Ok(())
}

fn write_updater_script(path: &Path) -> Result<(), String> {
    // UTF-8 BOM so Windows PowerShell 5.1 reads the Chinese strings correctly.
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(UPDATER_PS1.as_bytes());
    fs::write(path, bytes).map_err(|e| format!("无法写入更新脚本：{}", e))
}

const UPDATER_PS1: &str = r##"param(
  [Parameter(Mandatory=$true)][int]$ParentPid,
  [Parameter(Mandatory=$true)][string]$Setup,
  [Parameter(Mandatory=$true)][string]$Version,
  [string]$OldExe = "",
  [string]$WorkDir = ""
)

$ErrorActionPreference = 'Stop'
$script:exitCode = -1
$script:proc = $null
$script:state = 'wait'
$script:deadline = (Get-Date).AddMinutes(12)
$script:parentPid = $ParentPid
$script:setupPath = $Setup
$script:versionText = $Version
$script:oldExe = $OldExe
$script:window = $null

try {
  Add-Type -AssemblyName PresentationFramework
  Add-Type -AssemblyName PresentationCore
  Add-Type -AssemblyName WindowsBase

  $window = New-Object System.Windows.Window
  $window.WindowStyle = 'None'
  $window.AllowsTransparency = $true
  $window.Background = [System.Windows.Media.Brushes]::Transparent
  $window.Topmost = $true
  $window.ResizeMode = 'NoResize'
  $window.Width = 580
  $window.Height = 236
  $window.WindowStartupLocation = 'CenterScreen'
  $window.ShowInTaskbar = $false
  $window.ShowActivated = $false
  $window.Title = 'Chaos X Code 更新'
  $window.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI, Segoe UI')

  $border = New-Object System.Windows.Controls.Border
  $border.CornerRadius = New-Object System.Windows.CornerRadius(18)
  $border.BorderThickness = New-Object System.Windows.Thickness(1)
  $border.BorderBrush = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(43, 58, 86))
  $border.Background = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(11, 15, 23))
  $border.Padding = New-Object System.Windows.Thickness(32, 26, 32, 24)
  $window.Content = $border

  $stack = New-Object System.Windows.Controls.StackPanel
  $stack.VerticalAlignment = 'Center'
  $stack.HorizontalAlignment = 'Center'
  $border.Child = $stack

  $brand = New-Object System.Windows.Controls.TextBlock
  $brand.Text = 'CHAOS X CODE'
  $brand.FontSize = 11
  $brand.FontWeight = 'SemiBold'
  $brand.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(96, 165, 250))
  $brand.HorizontalAlignment = 'Center'
  $brand.Margin = New-Object System.Windows.Thickness(0, 0, 0, 10)
  $stack.Children.Add($brand) | Out-Null

  $title = New-Object System.Windows.Controls.TextBlock
  $title.Text = 'Chaos X Code 正在安装更新，请稍后'
  $title.FontSize = 21
  $title.FontWeight = 'SemiBold'
  $title.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(241, 245, 249))
  $title.HorizontalAlignment = 'Center'
  $stack.Children.Add($title) | Out-Null

  $sub = New-Object System.Windows.Controls.TextBlock
  $sub.Text = '新版本 ' + $Version + ' · 全程静默安装，完成后将自动重启应用'
  $sub.FontSize = 12.5
  $sub.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(148, 163, 184))
  $sub.HorizontalAlignment = 'Center'
  $sub.Margin = New-Object System.Windows.Thickness(0, 9, 0, 20)
  $stack.Children.Add($sub) | Out-Null

  $bar = New-Object System.Windows.Controls.ProgressBar
  $bar.Height = 4
  $bar.Width = 440
  $bar.IsIndeterminate = $true
  $bar.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(59, 130, 246))
  $bar.Background = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(30, 41, 59))
  $bar.BorderThickness = New-Object System.Windows.Thickness(0)
  $stack.Children.Add($bar) | Out-Null

  $hint = New-Object System.Windows.Controls.TextBlock
  $hint.Text = '请稍候，安装过程不会显示安装向导'
  $hint.FontSize = 10.5
  $hint.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(100, 116, 139))
  $hint.HorizontalAlignment = 'Center'
  $hint.Margin = New-Object System.Windows.Thickness(0, 13, 0, 0)
  $stack.Children.Add($hint) | Out-Null

  $script:window = $window
  $timer = New-Object System.Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(220)
  $timer.Add_Tick({
    try {
      if ((Get-Date) -gt $script:deadline) {
        if ($script:proc -and (-not $script:proc.HasExited)) { try { $script:proc.Kill() } catch {} }
        $script:exitCode = 124
        $script:state = 'done'
        $script:window.Close()
        return
      }
      if ($script:state -eq 'wait') {
        $parent = Get-Process -Id $script:parentPid -ErrorAction SilentlyContinue
        if (-not $parent) {
          $script:state = 'install'
          $script:proc = Start-Process -FilePath $script:setupPath -ArgumentList '/S' -PassThru -WindowStyle Hidden
        }
      } elseif ($script:state -eq 'install') {
        if ($script:proc -and $script:proc.HasExited) {
          $script:exitCode = $script:proc.ExitCode
          $script:state = 'done'
          $script:window.Close()
        }
      }
    } catch {
      $script:exitCode = 1
      $script:state = 'done'
      if ($script:window) { try { $script:window.Close() } catch {} }
    }
  })
  $timer.Start()
  $window.ShowDialog() | Out-Null
  $timer.Stop()
  $window.Close()
} catch {
  $script:exitCode = 1
}

$installed = $false
if ($script:exitCode -eq 0 -or $script:exitCode -eq 3010) {
  try {
    $installDir = (Get-ItemProperty -Path 'HKCU:\Software\ChaosXCode' -ErrorAction Stop).InstallDir
  } catch {
    $installDir = $null
  }
  if (-not $installDir) {
    $installDir = Join-Path $env:LOCALAPPDATA 'Programs\ChaosXCode'
  }
  $newExe = Join-Path $installDir 'chaos-x-code.exe'
  if (Test-Path -LiteralPath $newExe) {
    Start-Sleep -Milliseconds 350
    Start-Process -FilePath $newExe -WorkingDirectory $installDir
    $installed = $true
  }
}

if (-not $installed) {
  try {
    Add-Type -AssemblyName PresentationFramework
    $detail = if ($script:exitCode -eq -1) { '更新进程异常退出。' } else { '安装程序返回代码 ' + $script:exitCode + '。' }
    [System.Windows.MessageBox]::Show(
      "Chaos X Code 更新未能完成。`n`n" + $detail + "`n请稍后重试，或前往 GitHub Releases 手动下载最新安装包。",
      'Chaos X Code 更新',
      [System.Windows.MessageBoxButton]::OK,
      [System.Windows.MessageBoxImage]::Warning
    ) | Out-Null
  } catch {}
  if ($script:oldExe -and (Test-Path -LiteralPath $script:oldExe)) {
    try { Start-Process -FilePath $script:oldExe } catch {}
  }
}

try { Remove-Item -LiteralPath $script:setupPath -Force -ErrorAction SilentlyContinue } catch {}
try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch {}
"##;

#[cfg(test)]
mod tests {
    use super::{is_newer, parse_sums, sanitize_file_name};

    #[test]
    fn compares_versions() {
        assert!(is_newer("0.1.1", "0.1.0"));
        assert!(is_newer("v0.2.0", "0.1.9"));
        assert!(is_newer("1.0", "0.9.9"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.1.1"));
        assert!(!is_newer("0.1.0-beta.1", "0.1.0"));
        assert!(is_newer("0.1.0", "0.1.0-beta.1"));
    }

    #[test]
    fn parses_checksum_manifest() {
        let text = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  ChaosXCode_Setup_v0.1.3.exe
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *ChaosXCode-windows-x64.zip
";
        assert_eq!(
            parse_sums(text, "ChaosXCode_Setup_v0.1.3.exe").as_deref(),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );
        assert_eq!(
            parse_sums(text, "ChaosXCode-windows-x64.zip").as_deref(),
            Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
        );
        assert!(parse_sums(text, "missing.exe").is_none());
    }

    #[test]
    fn sanitizes_installer_file_names() {
        assert_eq!(
            sanitize_file_name("ChaosXCode_Setup_v0.1.3.exe"),
            "ChaosXCode_Setup_v0.1.3.exe"
        );
        assert_eq!(
            sanitize_file_name("..\\..\\evil name.exe"),
            "evilname.exe"
        );
        assert_eq!(sanitize_file_name("bad"), "ChaosXCode_Setup.exe");
    }
}
