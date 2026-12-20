//! OpenAI-compatible SSE streaming client shared by DeepSeek, Codex and the
//! local DSH / WorkBuddy bridge adapters. All requests are issued by Rust; the
//! API key never reaches the frontend.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};

use crate::models::{ToolCallAccum, Usage};
use crate::security::audit::redact;

pub struct StreamOutcome {
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCallAccum>,
    pub usage: Option<Usage>,
    pub finish_reason: Option<String>,
}

pub enum StreamFailure {
    Cancelled,
    Failed(String),
}

async fn wait_cancel(cancel: Arc<AtomicBool>) {
    loop {
        if cancel.load(Ordering::SeqCst) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

fn describe_reqwest(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        return "请求超时，请检查网络或 Provider 响应速度".into();
    }
    if e.is_connect() {
        return "无法连接 Provider 服务，请检查网络、代理或 Base URL".into();
    }
    redact(&e.to_string()).chars().take(300).collect()
}

#[allow(clippy::too_many_arguments)]
pub async fn stream_chat<F>(
    base_url: &str,
    api_key: Option<&str>,
    model: &str,
    messages: &[Value],
    tools: Option<&[Value]>,
    temperature: Option<f32>,
    include_usage_option: bool,
    cancel: Arc<AtomicBool>,
    mut on_delta: F,
) -> Result<StreamOutcome, StreamFailure>
where
    F: FnMut(&str, &str),
{
    if base_url.trim().is_empty() {
        return Err(StreamFailure::Failed("Provider 未配置 Base URL".into()));
    }
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    if include_usage_option {
        body["stream_options"] = json!({ "include_usage": true });
    }
    if let Some(t) = tools {
        if !t.is_empty() {
            body["tools"] = json!(t);
        }
    }
    if let Some(temp) = temperature {
        body["temperature"] = json!(temp);
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| StreamFailure::Failed(format!("初始化 HTTP 客户端失败：{}", e)))?;

    if cancel.load(Ordering::SeqCst) {
        return Err(StreamFailure::Cancelled);
    }
    let mut req = client
        .post(&url)
        .header(reqwest::header::ACCEPT, "text/event-stream")
        .json(&body);
    if let Some(k) = api_key {
        if !k.is_empty() {
            req = req.bearer_auth(k);
        }
    }
    let resp = tokio::select! {
        biased;
        r = req.send() => r,
        _ = wait_cancel(cancel.clone()) => return Err(StreamFailure::Cancelled),
    };
    let resp = match resp {
        Ok(r) => r,
        Err(e) => return Err(StreamFailure::Failed(describe_reqwest(&e))),
    };
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let snippet: String = redact(&text).chars().take(600).collect();
        let hint = match status.as_u16() {
            401 | 403 => "（API Key 无效或无权限）",
            404 => "（模型不存在，或 Base URL 缺少 /v1）",
            429 => "（请求过于频繁或额度不足）",
            _ => "",
        };
        return Err(StreamFailure::Failed(format!(
            "上游返回 HTTP {}{}：{}",
            status.as_u16(),
            hint,
            snippet.trim()
        )));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut out = StreamOutcome {
        content: String::new(),
        reasoning: String::new(),
        tool_calls: Vec::new(),
        usage: None,
        finish_reason: None,
    };
    let mut done = false;

    while !done {
        if cancel.load(Ordering::SeqCst) {
            return Err(StreamFailure::Cancelled);
        }
        let next = tokio::select! {
            biased;
            item = stream.next() => item,
            _ = wait_cancel(cancel.clone()) => return Err(StreamFailure::Cancelled),
        };
        match next {
            None => break,
            Some(Err(e)) => {
                return Err(StreamFailure::Failed(format!(
                    "读取流式响应失败：{}",
                    describe_reqwest(&e)
                )))
            }
            Some(Ok(bytes)) => {
                buf.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(pos) = buf.find('\n') {
                    let line: String = buf.drain(..=pos).collect();
                    let line = line.trim_end_matches(['\r', '\n']).trim();
                    if line.is_empty() || line.starts_with(':') {
                        continue;
                    }
                    let Some(data) = line.strip_prefix("data:") else {
                        continue;
                    };
                    let data = data.trim();
                    if data == "[DONE]" {
                        done = true;
                        break;
                    }
                    apply_chunk(data, &mut out, &mut on_delta)?;
                }
            }
        }
    }

    // Flush a trailing line that arrived without a final newline.
    if !done {
        let rest = buf.trim().to_string();
        if let Some(data) = rest.strip_prefix("data:") {
            let data = data.trim();
            if !data.is_empty() && data != "[DONE]" {
                let _ = apply_chunk(data, &mut out, &mut on_delta);
            }
        }
    }

    for tc in out.tool_calls.iter_mut() {
        if tc.id.trim().is_empty() {
            tc.id = format!("call_{}", uuid::Uuid::new_v4().simple());
        }
    }
    out.tool_calls.retain(|tc| !tc.name.trim().is_empty());
    Ok(out)
}

fn apply_chunk(data: &str, out: &mut StreamOutcome, on_delta: &mut impl FnMut(&str, &str)) -> Result<(), StreamFailure> {
    let Ok(v) = serde_json::from_str::<Value>(data) else {
        return Ok(());
    };
    if let Some(err) = v.get("error") {
        if !err.is_null() {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("上游返回错误");
            return Err(StreamFailure::Failed(format!(
                "Provider 错误：{}",
                redact(msg)
            )));
        }
    }
    if let Some(u) = v.get("usage").and_then(|u| u.as_object()) {
        let prompt = u.get("prompt_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
        let completion = u.get("completion_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
        if prompt > 0 || completion > 0 {
            let total = u
                .get("total_tokens")
                .and_then(|x| x.as_u64())
                .unwrap_or(prompt + completion);
            out.usage = Some(Usage {
                prompt_tokens: prompt,
                completion_tokens: completion,
                total_tokens: total,
            });
        }
    }
    let Some(choice) = v
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|a| a.first())
    else {
        return Ok(());
    };
    if let Some(fr) = choice.get("finish_reason").and_then(|f| f.as_str()) {
        if !fr.is_empty() {
            out.finish_reason = Some(fr.to_string());
        }
    }
    let Some(delta) = choice.get("delta") else {
        return Ok(());
    };

    let mut delta_content = String::new();
    if let Some(c) = delta.get("content").and_then(|c| c.as_str()) {
        delta_content.push_str(c);
    }
    let mut delta_reasoning = String::new();
    for key in ["reasoning_content", "reasoning"] {
        if let Some(r) = delta.get(key).and_then(|r| r.as_str()) {
            delta_reasoning.push_str(r);
        }
    }
    if !delta_content.is_empty() {
        out.content.push_str(&delta_content);
    }
    if !delta_reasoning.is_empty() {
        out.reasoning.push_str(&delta_reasoning);
    }
    if !delta_content.is_empty() || !delta_reasoning.is_empty() {
        on_delta(&delta_content, &delta_reasoning);
    }

    if let Some(tcs) = delta.get("tool_calls").and_then(|t| t.as_array()) {
        for (i, tc) in tcs.iter().enumerate() {
            let idx = tc
                .get("index")
                .and_then(|x| x.as_u64())
                .map(|x| x as usize)
                .unwrap_or(i);
            while out.tool_calls.len() <= idx {
                out.tool_calls.push(ToolCallAccum {
                    id: String::new(),
                    name: String::new(),
                    arguments: String::new(),
                });
            }
            let slot = &mut out.tool_calls[idx];
            if let Some(id) = tc.get("id").and_then(|x| x.as_str()) {
                if !id.is_empty() {
                    slot.id = id.to_string();
                }
            }
            if let Some(f) = tc.get("function") {
                if let Some(n) = f.get("name").and_then(|x| x.as_str()) {
                    if !n.is_empty() {
                        if slot.name.is_empty() {
                            slot.name = n.to_string();
                        } else if !slot.name.ends_with(n) {
                            slot.name.push_str(n);
                        }
                    }
                }
                if let Some(a) = f.get("arguments") {
                    if let Some(s) = a.as_str() {
                        slot.arguments.push_str(s);
                    } else if a.is_object() {
                        slot.arguments.push_str(&a.to_string());
                    }
                }
            }
        }
    }
    Ok(())
}
