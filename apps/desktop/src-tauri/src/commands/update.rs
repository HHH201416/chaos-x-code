//! GitHub Releases based update checker.
//!
//! The public repository (not the dev source) is the single source of truth for
//! releases: `GET /repos/{owner}/{repo}/releases/latest`. No credentials are
//! required, and the check never sends any local data to GitHub.

use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const GITHUB_OWNER: &str = "HHH201416";
const GITHUB_REPO: &str = "chaos-x-code";
const RELEASES_PAGE: &str = "https://github.com/HHH201416/chaos-x-code/releases";
const ALLOWED_URL_PREFIX: &str = "https://github.com/HHH201416/chaos-x-code";

#[derive(Serialize)]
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

/// Check the latest GitHub Release and compare it with this build's version.
#[tauri::command]
pub async fn update_check() -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let client = reqwest::Client::builder()
        .user_agent(format!("ChaosXCode/{}", current_version))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{}", e))?;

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
        .unwrap_or_else(|| {
            format!("{}/tag/{}", RELEASES_PAGE, tag)
        });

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

/// Open a Chaos X Code GitHub page in the user's default browser.
/// Only URLs under the project's GitHub namespace are accepted.
#[tauri::command]
pub fn update_open(url: String) -> Result<(), String> {
    let url = url.trim().to_string();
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

#[cfg(test)]
mod tests {
    use super::is_newer;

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
}
