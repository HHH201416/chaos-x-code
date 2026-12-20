//! Provider registry: credential resolution (vault -> env), status evaluation,
//! model aggregation, request dispatch and health checks.

pub mod stream;

use std::path::Path;
use std::time::{Duration, Instant};

use crate::db;
use crate::models::{
    AppSettings, ModelInfo, ProviderHealth, ProviderRow, ProviderSummary, VaultStatus,
};
use crate::security::audit::redact;
use crate::security::vault;
use crate::state::{lock, AppState};

#[derive(Clone, Copy, Debug)]
pub struct ProviderMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// "http" = direct HTTPS API, "bridge" = local OpenAI-compatible bridge.
    pub kind: &'static str,
    pub needs_key: bool,
    pub requires_consent: bool,
    pub risk_notice: Option<&'static str>,
}

const METAS: [ProviderMeta; 4] = [
    ProviderMeta {
        id: "deepseek",
        name: "DeepSeek",
        description: "直连 DeepSeek 官方 API，由 Rust 后端代理并流式返回（deepseek-chat / deepseek-reasoner）。",
        kind: "http",
        needs_key: true,
        requires_consent: false,
        risk_notice: None,
    },
    ProviderMeta {
        id: "codex",
        name: "Codex",
        description: "Codex / OpenAI 兼容适配器：填写 OpenAI 兼容 Base URL 与 Key 后由后端代理调用。",
        kind: "http",
        needs_key: true,
        requires_consent: false,
        risk_notice: None,
    },
    ProviderMeta {
        id: "dsh",
        name: "DSH",
        description: "桥接本机 DSH 服务：填写 OpenAI 兼容的本地桥接地址后即可复用其模型与插件。",
        kind: "bridge",
        needs_key: false,
        requires_consent: false,
        risk_notice: None,
    },
    ProviderMeta {
        id: "workbuddy",
        name: "WorkBuddy",
        description: "通过用户主动授权的本地桥接访问 WorkBuddy 模型（OpenAI 兼容桥接地址）。",
        kind: "bridge",
        needs_key: false,
        requires_consent: true,
        risk_notice: Some("非官方接口桥接存在账号风险，需用户主动授权后启用，可随时一键禁用；桥接不可用时自动回退 DeepSeek。"),
    },
];

pub fn meta(id: &str) -> Option<ProviderMeta> {
    METAS.iter().find(|m| m.id == id).copied()
}

fn meta_order(id: &str) -> usize {
    METAS.iter().position(|m| m.id == id).unwrap_or(99)
}

fn env_first(keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Ok(v) = std::env::var(k) {
            let t = v.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

/// Looks up a credential: encrypted vault first, then process environment / `.env`.
fn key_for(id: &str, vault_dir: &Path) -> (Option<String>, String) {
    if let Ok(Some(k)) = vault::vault_get(vault_dir, id) {
        let t = k.trim().to_string();
        if !t.is_empty() {
            return (Some(t), "vault".to_string());
        }
    }
    let env_keys: &[&str] = match id {
        "deepseek" => &["DEEPSEEK_API_KEY"],
        "codex" => &["CODEX_API_KEY", "OPENAI_API_KEY"],
        "dsh" => &["DSH_API_KEY"],
        "workbuddy" => &["WORKBUDDY_API_KEY"],
        _ => &[],
    };
    match env_first(env_keys) {
        Some(k) => (Some(k), "env".to_string()),
        None => (None, "none".to_string()),
    }
}

fn env_base(id: &str) -> Option<String> {
    match id {
        "deepseek" => env_first(&["DEEPSEEK_BASE_URL"]),
        "codex" => env_first(&["CODEX_BASE_URL"]),
        "dsh" => env_first(&["DSH_BRIDGE_URL"]),
        "workbuddy" => env_first(&["WORKBUDDY_BRIDGE_URL"]),
        _ => None,
    }
}

fn env_model(id: &str) -> Option<String> {
    match id {
        "deepseek" => env_first(&["DEEPSEEK_MODEL"]),
        "codex" => env_first(&["CODEX_MODEL"]),
        "dsh" => env_first(&["DSH_MODEL"]),
        "workbuddy" => env_first(&["WORKBUDDY_MODEL"]),
        _ => None,
    }
}

/// Returns the OpenAI-compatible API base. A bare host gets `/v1` appended;
/// explicit paths (e.g. `.../v1`, proxies) are kept as-is.
pub fn api_base(raw: &str) -> String {
    let mut b = raw.trim().trim_end_matches('/').to_string();
    if b.is_empty() {
        return b;
    }
    for suffix in ["/chat/completions", "/completions", "/models"] {
        if let Some(stripped) = b.strip_suffix(suffix) {
            b = stripped.trim_end_matches('/').to_string();
        }
    }
    let after_scheme = b.split("://").nth(1).unwrap_or(&b);
    let path_part = after_scheme
        .split_once('/')
        .map(|(_, p)| p.trim_matches('/'))
        .unwrap_or("");
    if path_part.is_empty() {
        b.push_str("/v1");
    }
    b
}

#[derive(Clone, Debug)]
pub struct Resolved {
    pub meta: ProviderMeta,
    pub row: ProviderRow,
    pub key: Option<String>,
    pub key_source: String,
    /// Raw configured base (shown in the settings UI).
    pub display_base: String,
    /// Normalized OpenAI-compatible API base (used for requests).
    pub base_url: String,
    pub default_model: String,
    pub custom_models: Vec<String>,
}

pub fn resolve_row(row: &ProviderRow, state: &AppState) -> Resolved {
    let (key, key_source) = key_for(&row.id, Path::new(&state.paths.vault_dir));
    let row_base = row.base_url.trim().to_string();
    let raw_base = match row.id.as_str() {
        // An explicit DEEPSEEK_BASE_URL in the environment overrides the seeded default.
        "deepseek" => env_base("deepseek").unwrap_or_else(|| row_base.clone()),
        _ => {
            if !row_base.is_empty() {
                row_base.clone()
            } else {
                env_base(&row.id).unwrap_or_default()
            }
        }
    };
    let row_model = row.default_model.trim().to_string();
    let env_m = env_model(&row.id);
    let default_model = match row.id.as_str() {
        "deepseek" => env_m
            .or_else(|| (!row_model.is_empty()).then(|| row_model.clone()))
            .unwrap_or_else(|| "deepseek-chat".to_string()),
        _ => {
            if !row_model.is_empty() {
                row_model.clone()
            } else if let Some(m) = env_m {
                m
            } else if row.id == "codex" {
                "gpt-5-codex".to_string()
            } else {
                "default".to_string()
            }
        }
    };
    Resolved {
        meta: meta(&row.id).unwrap_or(METAS[0]),
        row: row.clone(),
        key,
        key_source,
        display_base: raw_base.clone(),
        base_url: api_base(&raw_base),
        default_model,
        custom_models: row.custom_models.clone(),
    }
}

pub fn resolve_id(state: &AppState, id: &str) -> Result<Resolved, String> {
    if meta(id).is_none() {
        return Err(format!("未知的 Provider：{}", id));
    }
    let row = {
        let conn = lock(&state.conn);
        db::provider_row(&conn, id)?
    };
    Ok(resolve_row(&row, state))
}

/// Evaluates availability of a provider from local configuration only.
pub fn status_of(res: &Resolved, settings: &AppSettings) -> (String, String) {
    if !res.row.enabled {
        return ("disabled".into(), "已禁用（在设置中启用并配置后可用）".into());
    }
    if res.meta.requires_consent && !settings.workbuddy_consent {
        return (
            "unavailable".into(),
            "启用 WorkBuddy 桥接前需先在设置中确认风险授权".into(),
        );
    }
    if res.meta.kind == "bridge" && res.base_url.is_empty() {
        return (
            "unavailable".into(),
            "未配置本地桥接地址（请在设置中填写 OpenAI 兼容桥接 Base URL）".into(),
        );
    }
    if res.base_url.is_empty() {
        return ("unavailable".into(), "未配置 Base URL".into());
    }
    if res.meta.needs_key && res.key.is_none() {
        let hint = if res.row.id == "deepseek" {
            "未配置 DeepSeek API Key（可在设置中填写，或写入 .env 的 DEEPSEEK_API_KEY）"
        } else {
            "未配置 API Key（可在设置中填写，或写入环境变量）"
        };
        return ("needs_key".into(), hint.into());
    }
    ("ready".into(), "已就绪".into())
}

pub fn models_for(res: &Resolved) -> Vec<ModelInfo> {
    let mut list: Vec<ModelInfo> = Vec::new();
    let pid = res.row.id.clone();
    let push = |list: &mut Vec<ModelInfo>, id: &str, desc: Option<&str>| {
        let id = id.trim();
        if id.is_empty() || list.iter().any(|m| m.id == id) {
            return;
        }
        list.push(ModelInfo {
            id: id.to_string(),
            label: id.to_string(),
            provider_id: pid.clone(),
            description: desc.map(|s| s.to_string()),
        });
    };
    match res.row.id.as_str() {
        "deepseek" => {
            push(&mut list, "deepseek-chat", Some("通用对话与代码"));
            push(&mut list, "deepseek-reasoner", Some("深度推理"));
        }
        "codex" => {
            push(&mut list, "gpt-5-codex", Some("Codex 专用编码模型"));
            push(&mut list, "gpt-5", Some("通用推理"));
            push(&mut list, "o4-mini", Some("轻量快速"));
        }
        _ => {
            let desc = if res.default_model == "default" {
                Some("桥接服务默认模型（可在设置中修改）")
            } else {
                Some("桥接默认模型")
            };
            push(&mut list, &res.default_model, desc);
        }
    }
    let dm = res.default_model.clone();
    push(&mut list, &dm, None);
    for m in &res.custom_models {
        push(&mut list, m, Some("自定义模型"));
    }
    list
}

pub fn summary_of(res: &Resolved, settings: &AppSettings) -> ProviderSummary {
    let (status, reason) = status_of(res, settings);
    ProviderSummary {
        id: res.row.id.clone(),
        name: res.meta.name.to_string(),
        description: res.meta.description.to_string(),
        kind: res.meta.kind.to_string(),
        enabled: res.row.enabled,
        status,
        reason,
        priority: res.row.priority,
        base_url: res.display_base.clone(),
        default_model: res.default_model.clone(),
        custom_models: res.custom_models.clone(),
        models: models_for(res),
        needs_key: res.meta.needs_key,
        has_key: res.key.is_some(),
        key_source: res.key_source.clone(),
        risk_notice: res.meta.risk_notice.map(|s| s.to_string()),
    }
}

pub fn list_summaries(state: &AppState) -> Result<Vec<ProviderSummary>, String> {
    let (rows, settings) = {
        let conn = lock(&state.conn);
        (db::list_provider_rows(&conn)?, db::get_settings(&conn))
    };
    let mut out: Vec<ProviderSummary> = rows
        .iter()
        .filter(|r| meta(&r.id).is_some())
        .map(|r| summary_of(&resolve_row(r, state), &settings))
        .collect();
    out.sort_by(|a, b| {
        a.priority
            .cmp(&b.priority)
            .then_with(|| meta_order(&a.id).cmp(&meta_order(&b.id)))
    });
    Ok(out)
}

pub fn models_for_id(state: &AppState, id: &str) -> Result<Vec<ModelInfo>, String> {
    let res = resolve_id(state, id)?;
    Ok(models_for(&res))
}

pub fn vault_statuses(state: &AppState) -> Vec<VaultStatus> {
    let vault_dir = Path::new(&state.paths.vault_dir);
    METAS
        .iter()
        .map(|m| {
            let (key, source) = key_for(m.id, vault_dir);
            VaultStatus {
                provider_id: m.id.to_string(),
                configured: key.is_some(),
                source,
            }
        })
        .collect()
}

fn short_err(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "请求超时".into()
    } else if e.is_connect() {
        "无法连接（检查网络、代理或 Base URL）".into()
    } else {
        redact(&e.to_string()).chars().take(200).collect()
    }
}

/// Local status evaluation plus an optional live `GET /models` probe.
pub async fn check_health(state: &AppState, provider_id: Option<&str>) -> Result<Vec<ProviderHealth>, String> {
    let (settings, targets) = {
        let conn = lock(&state.conn);
        let settings = db::get_settings(&conn);
        let rows = db::list_provider_rows(&conn)?;
        let mut list: Vec<(Resolved, String, String)> = Vec::new();
        for row in rows.iter() {
            if meta(&row.id).is_none() {
                continue;
            }
            if let Some(pid) = provider_id {
                if row.id != pid {
                    continue;
                }
            }
            let res = resolve_row(row, state);
            let (st, reason) = status_of(&res, &settings);
            list.push((res, st, reason));
        }
        if let Some(pid) = provider_id {
            if list.is_empty() {
                return Err(format!("未知的 Provider：{}", pid));
            }
        }
        (settings, list)
    };

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;

    let mut out: Vec<ProviderHealth> = Vec::new();
    for (res, status, reason) in targets {
        let checked_at = db::now_iso();
        if status != "ready" {
            out.push(ProviderHealth {
                id: res.row.id.clone(),
                ok: false,
                status,
                message: reason,
                latency_ms: None,
                checked_at,
            });
            continue;
        }
        if !settings.network_health_check {
            out.push(ProviderHealth {
                id: res.row.id.clone(),
                ok: true,
                status: "ready".into(),
                message: "本地配置检查通过（已关闭网络健康检查）".into(),
                latency_ms: None,
                checked_at,
            });
            continue;
        }
        let url = format!("{}/models", res.base_url.trim_end_matches('/'));
        let start = Instant::now();
        let mut req = client.get(&url);
        if let Some(k) = res.key.as_deref() {
            req = req.bearer_auth(k);
        }
        let (ok, status_str, message) = match req.send().await {
            Ok(resp) => {
                let code = resp.status();
                if code.is_success() {
                    (true, "ready".to_string(), format!("连接正常（HTTP {}）", code.as_u16()))
                } else {
                    let text = resp.text().await.unwrap_or_default();
                    let snippet: String = redact(&text).chars().take(160).collect();
                    (
                        false,
                        "error".to_string(),
                        format!("健康检查失败：HTTP {} {}", code.as_u16(), snippet.trim()),
                    )
                }
            }
            Err(e) => (false, "error".to_string(), format!("健康检查失败：{}", short_err(&e))),
        };
        out.push(ProviderHealth {
            id: res.row.id.clone(),
            ok,
            status: status_str,
            message,
            latency_ms: Some(start.elapsed().as_millis() as u64),
            checked_at,
        });
    }
    Ok(out)
}
