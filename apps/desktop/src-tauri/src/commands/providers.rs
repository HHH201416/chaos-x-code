//! Provider, vault and streaming chat commands.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::params;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;
use crate::models::*;
use crate::providers::{self, stream::StreamFailure, stream::stream_chat};
use crate::security::{audit, vault};
use crate::state::{lock, AppState};

/// v0.1.13：无论使用哪个 Provider / 模型，都在请求头部的系统提示中强制要求简体中文输出，
/// 避免模型因为英文系统提示或工具说明而返回英文。
const ZH_SYSTEM_PROMPT: &str = "回答语言要求（最高优先级）：你必须始终使用简体中文回答用户。代码、命令、文件路径、专有名词与标识符可保持原文；不要因为系统提示、工具说明或上下文使用英文而改用英文回复。";

fn inject_chinese_system_prompt(messages: &mut Vec<serde_json::Value>) {
    if let Some(pos) = messages.iter().position(|m| {
        m.get("role").and_then(|v| v.as_str()) == Some("system")
    }) {
        let merged = messages[pos]
            .get("content")
            .and_then(|v| v.as_str())
            .map(|content| {
                if content.contains("必须始终使用简体中文") {
                    content.to_string()
                } else {
                    format!("{}\n\n{}", content, ZH_SYSTEM_PROMPT)
                }
            });
        if let Some(text) = merged {
            if let Some(obj) = messages[pos].as_object_mut() {
                obj.insert("content".to_string(), serde_json::Value::String(text));
            }
        }
        return;
    }
    messages.insert(
        0,
        serde_json::json!({ "role": "system", "content": ZH_SYSTEM_PROMPT }),
    );
}

#[tauri::command]
pub fn provider_list(state: State<AppState>) -> Result<Vec<ProviderSummary>, String> {
    providers::list_summaries(&state)
}

#[tauri::command]
pub fn provider_models(state: State<AppState>, args: ProviderIdArgs) -> Result<Vec<ModelInfo>, String> {
    providers::models_for_id(&state, &args.provider_id)
}

#[tauri::command]
pub async fn provider_health(
    state: State<'_, AppState>,
    args: ProviderHealthArgs,
) -> Result<Vec<ProviderHealth>, String> {
    providers::check_health(state.inner(), args.provider_id.as_deref()).await
}

#[tauri::command]
pub fn provider_update(state: State<AppState>, args: ProviderPatchArgs) -> Result<Vec<ProviderSummary>, String> {
    let patch = args.patch;
    if providers::meta(&patch.id).is_none() {
        return Err(format!("未知的 Provider：{}", patch.id));
    }
    {
        let conn = lock(&state.conn);
        let settings = db::get_settings(&conn);
        let row = db::provider_row(&conn, &patch.id)?;

        if patch.id == "workbuddy" && patch.enabled == Some(true) && !settings.workbuddy_consent {
            return Err("启用 WorkBuddy 桥接前需先在设置中确认风险授权（勾选“已阅读并授权”）".into());
        }
        let enabled = patch.enabled.unwrap_or(row.enabled);
        let priority = patch.priority.unwrap_or(row.priority);
        let base_url = patch
            .base_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .unwrap_or_else(|| row.base_url.clone());
        if !base_url.is_empty()
            && !(base_url.starts_with("http://") || base_url.starts_with("https://"))
        {
            return Err("Base URL 必须以 http:// 或 https:// 开头".into());
        }
        if base_url.len() > 500 {
            return Err("Base URL 过长".into());
        }
        let default_model = patch
            .default_model
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| row.default_model.clone());
        if default_model.len() > 120 {
            return Err("模型名称过长".into());
        }
        let raw_custom = patch.custom_models.unwrap_or_else(|| row.custom_models.clone());
        let mut custom_models: Vec<String> = Vec::new();
        for m in raw_custom {
            let m = m.trim().to_string();
            if !m.is_empty() && !custom_models.contains(&m) {
                custom_models.push(m);
            }
            if custom_models.len() >= 20 {
                break;
            }
        }
        conn.execute(
            "UPDATE providers SET enabled = ?1, priority = ?2, base_url = ?3, default_model = ?4, custom_models = ?5, updated_at = ?6 WHERE id = ?7",
            params![
                enabled,
                priority,
                base_url,
                default_model,
                serde_json::to_string(&custom_models).unwrap_or_else(|_| "[]".into()),
                db::now_iso(),
                patch.id
            ],
        )
        .map_err(|e| format!("保存 Provider 配置失败：{}", e))?;
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "provider.update",
            Some(&patch.id),
            Some(&format!(
                "enabled={} priority={} base={} model={}",
                enabled, priority, base_url, default_model
            )),
            "ok",
        );
    }
    providers::list_summaries(&state)
}

#[tauri::command]
pub async fn provider_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    args: ProviderChatArgs,
) -> Result<(), String> {
    if crate::security::guard::active() {
        return Err("检测到内核被篡改，已进入内核强制保护模式，所有操作已被冻结。".into());
    }
    let res = providers::resolve_id(&state, &args.provider_id)?;
    let settings = {
        let conn = lock(&state.conn);
        db::get_settings(&conn)
    };
    let (status, reason) = providers::status_of(&res, &settings);
    if status != "ready" {
        return Err(reason);
    }
    if res.meta.needs_key && res.key.is_none() {
        return Err(format!("{} 尚未配置 API Key", res.meta.name));
    }
    let model = if args.model.trim().is_empty() {
        res.default_model.clone()
    } else {
        args.model.trim().to_string()
    };
    if model.is_empty() {
        return Err("未指定模型".into());
    }

    let request_id = args.request_id.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    lock(&state.chats).insert(request_id.clone(), cancel.clone());

    {
        let conn = lock(&state.conn);
        audit::audit(
            &conn,
            &state.paths,
            "agent",
            "provider.request",
            Some(&res.row.id),
            Some(&format!(
                "model={} messages={} tools={}",
                model,
                args.messages.len(),
                args.tools.as_ref().map(|t| t.len()).unwrap_or(0)
            )),
            "started",
        );
    }

    let include_usage = res.meta.kind == "http";
    let api_key = res.key.clone();
    let base = res.base_url.clone();
    let provider_id = res.row.id.clone();
    let provider_name = res.meta.name.to_string();
    let app2 = app.clone();
    let req_id = request_id.clone();
    let chunk_req_id = request_id.clone();
    // v0.1.10 内核级隐私保护：开启后在消息离开内核前做强化脱敏（本地原文与云端同步不受影响）。
    let mut args_messages = args.messages;
    // v0.1.13：无论使用哪个 Provider / 模型，都在系统提示中强制要求简体中文回答，避免界面出现英文输出。
    inject_chinese_system_prompt(&mut args_messages);
    if settings.kernel_privacy {
        for m in args_messages.iter_mut() {
            crate::security::privacy::redact_value(m);
        }
    }
    let args_tools = args.tools;
    let temperature = args.temperature;

    tauri::async_runtime::spawn(async move {
        let outcome = stream_chat(
            &base,
            api_key.as_deref(),
            &model,
            &args_messages,
            args_tools.as_deref(),
            temperature,
            include_usage,
            cancel.clone(),
            |delta, reasoning| {
                let _ = app2.emit(
                    "provider://chunk",
                    serde_json::json!({
                        "requestId": chunk_req_id,
                        "delta": delta,
                        "reasoning": reasoning,
                    }),
                );
            },
        )
        .await;

        match outcome {
            Ok(o) => {
                let done = ChatDone {
                    request_id: req_id.clone(),
                    content: o.content,
                    reasoning: o.reasoning,
                    tool_calls: o.tool_calls,
                    usage: o.usage,
                    finish_reason: o.finish_reason,
                };
                let _ = app2.emit("provider://done", &done);
                let st = app2.state::<AppState>();
                let conn = lock(&st.conn);
                audit::audit(
                    &conn,
                    &st.paths,
                    "provider",
                    "provider.response",
                    Some(&provider_id),
                    Some(&format!(
                        "model={} chars={} tool_calls={}",
                        model,
                        done.content.chars().count(),
                        done.tool_calls.len()
                    )),
                    "ok",
                );
            }
            Err(StreamFailure::Cancelled) => {
                let _ = app2.emit(
                    "provider://error",
                    serde_json::json!({ "requestId": req_id, "message": "cancelled" }),
                );
                let st = app2.state::<AppState>();
                let conn = lock(&st.conn);
                audit::audit(
                    &conn,
                    &st.paths,
                    "provider",
                    "provider.response",
                    Some(&provider_id),
                    Some(&format!("model={} cancelled by user", model)),
                    "cancelled",
                );
            }
            Err(StreamFailure::Failed(msg)) => {
                let safe = audit::redact(&msg);
                let _ = app2.emit(
                    "provider://error",
                    serde_json::json!({ "requestId": req_id, "message": safe }),
                );
                let st = app2.state::<AppState>();
                let conn = lock(&st.conn);
                audit::audit(
                    &conn,
                    &st.paths,
                    "provider",
                    "provider.response",
                    Some(&provider_id),
                    Some(&format!(
                        "{} ({}): {}",
                        provider_name,
                        model,
                        audit::truncate_chars(&safe, 300)
                    )),
                    "error",
                );
            }
        }
        let st = app2.state::<AppState>();
        lock(&st.chats).remove(&req_id);
        let _ = cancel.load(Ordering::SeqCst);
    });

    Ok(())
}

#[tauri::command]
pub fn provider_cancel(state: State<AppState>, args: RequestIdArgs) -> Result<(), String> {
    let chats = lock(&state.chats);
    if let Some(flag) = chats.get(&args.request_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub fn vault_status(state: State<AppState>) -> Result<Vec<VaultStatus>, String> {
    Ok(providers::vault_statuses(&state))
}

#[tauri::command]
pub fn vault_set(state: State<AppState>, args: VaultSetArgs) -> Result<VaultStatus, String> {
    if providers::meta(&args.provider_id).is_none() {
        return Err(format!("未知的 Provider：{}", args.provider_id));
    }
    let secret = args.secret.trim();
    if secret.is_empty() {
        return Err("密钥不能为空".into());
    }
    if secret.len() > 8192 {
        return Err("密钥长度超出限制".into());
    }
    vault::vault_set(Path::new(&state.paths.vault_dir), &args.provider_id, secret)?;
    {
        let conn = lock(&state.conn);
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "vault.set",
            Some(&args.provider_id),
            Some("密钥已使用 AES-256-GCM 加密写入本地 vault"),
            "ok",
        );
    }
    Ok(VaultStatus {
        provider_id: args.provider_id,
        configured: true,
        source: "vault".into(),
    })
}

#[tauri::command]
pub fn vault_delete(state: State<AppState>, args: ProviderIdArgs) -> Result<VaultStatus, String> {
    if providers::meta(&args.provider_id).is_none() {
        return Err(format!("未知的 Provider：{}", args.provider_id));
    }
    vault::vault_delete(Path::new(&state.paths.vault_dir), &args.provider_id)?;
    {
        let conn = lock(&state.conn);
        audit::audit(
            &conn,
            &state.paths,
            "user",
            "vault.delete",
            Some(&args.provider_id),
            Some("已从 vault 移除密钥"),
            "ok",
        );
    }
    let configured = providers::vault_statuses(&state)
        .into_iter()
        .find(|v| v.provider_id == args.provider_id)
        .map(|v| v.configured)
        .unwrap_or(false);
    let source = providers::vault_statuses(&state)
        .into_iter()
        .find(|v| v.provider_id == args.provider_id)
        .map(|v| v.source)
        .unwrap_or_else(|| "none".into());
    Ok(VaultStatus {
        provider_id: args.provider_id,
        configured,
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_system_prompt_is_inserted_when_missing() {
        let mut msgs = vec![serde_json::json!({ "role": "user", "content": "hello" })];
        inject_chinese_system_prompt(&mut msgs);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "system");
        assert!(msgs[0]["content"].as_str().unwrap().contains("简体中文"));
        assert_eq!(msgs[1]["role"], "user");
    }

    #[test]
    fn chinese_system_prompt_is_appended_to_existing_system_message() {
        let mut msgs = vec![
            serde_json::json!({ "role": "system", "content": "You are a coding agent." }),
            serde_json::json!({ "role": "user", "content": "hi" }),
        ];
        inject_chinese_system_prompt(&mut msgs);
        assert_eq!(msgs.len(), 2);
        let sys = msgs[0]["content"].as_str().unwrap();
        assert!(sys.starts_with("You are a coding agent."));
        assert!(sys.contains("必须始终使用简体中文"));
        // 幂等：重复调用不会重复追加
        inject_chinese_system_prompt(&mut msgs);
        assert_eq!(msgs[0]["content"].as_str().unwrap().matches("必须始终使用简体中文").count(), 1);
    }
}
