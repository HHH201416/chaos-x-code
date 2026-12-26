//! v0.1.10 内核级隐私保护：开启后在内核出口统一做强化脱敏。
//!
//! 覆盖面：
//! - 发往模型服务商的请求消息（含工具调用参数与工具返回内容），在进入网络前脱敏；
//! - 审计日志 / 日志文件 / 错误信息（`audit::redact` 会调用这里的强化规则）；
//! - 本地数据库原文、vault 与云端同步数据不经过这里，保持原样。
//!
//! 脱敏规则：PEM 私钥块、常见 Token（sk- / ghp_ / github_pat_ / AKIA / AIza / xoxb-）、
//! Bearer 令牌、password / secret / token / api_key 等键值对、邮箱、手机号、
//! 身份证号、银行卡号、以及本地用户名路径（`C:\Users\<name>`、`/home/<name>`）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

static ENABLED: AtomicBool = AtomicBool::new(false);

/// 由设置加载 / 保存路径同步到这里，供内核各出口快速读取。
pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::SeqCst);
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

struct Rules {
    private_key: Regex,
    token: Regex,
    bearer: Regex,
    kv_secret: Regex,
    email: Regex,
    phone: Regex,
    id_card: Regex,
    bank_card: Regex,
    win_user: Regex,
    unix_user: Regex,
    mac_user: Regex,
}

fn rules() -> &'static Rules {
    static R: OnceLock<Rules> = OnceLock::new();
    R.get_or_init(|| {
        let mk = |p: &str| Regex::new(p).expect("invalid privacy regex");
        Rules {
            private_key: mk(r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
            token: mk(
                r"(?:sk-(?:ant-|proj-)?[A-Za-z0-9_\-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{30,}|xox[baprs]-[A-Za-z0-9\-]{10,})",
            ),
            bearer: mk(r"(?i)(bearer\s+)[A-Za-z0-9._\-]{8,}"),
            kv_secret: mk(
                r#"(?i)((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?)([^"'\s,;}\]]{4,})"#,
            ),
            email: mk(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"),
            phone: mk(r"(^|[^\d])1[3-9]\d{9}([^\d]|$)"),
            id_card: mk(r"(^|[^\d])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])([^\d]|$)"),
            bank_card: mk(r"(^|[^\d])(?:\d[ \-]?){15,18}\d([^\d]|$)"),
            win_user: mk(r#"(?i)([A-Za-z]:\\Users\\)([^\\/\s"']+)"#),
            unix_user: mk(r#"(/home/)([^/\s"']+)"#),
            mac_user: mk(r#"(/Users/)([^/\s"']+)"#),
        }
    })
}

/// 对任意文本做强化脱敏，返回脱敏后的字符串。
pub fn redact_strong(input: &str) -> String {
    let r = rules();
    let mut out = r.private_key.replace_all(input, "[已脱敏:私钥]").to_string();
    out = r.token.replace_all(&out, "[已脱敏:令牌]").to_string();
    out = r.bearer.replace_all(&out, "${1}***").to_string();
    out = r.kv_secret.replace_all(&out, "${1}***").to_string();
    out = r.email.replace_all(&out, "[邮箱已脱敏]").to_string();
    // 身份证 18 位优先于手机号 / 银行卡，避免被按顺序拆成其它掩码。
    out = r.id_card.replace_all(&out, "${1}[身份证已脱敏]${3}").to_string();
    out = r.phone.replace_all(&out, "${1}[手机号已脱敏]${2}").to_string();
    out = r.bank_card.replace_all(&out, "${1}[银行卡已脱敏]${2}").to_string();
    out = r.win_user.replace_all(&out, "${1}<user>").to_string();
    out = r.unix_user.replace_all(&out, "${1}<user>").to_string();
    out = r.mac_user.replace_all(&out, "${1}<user>").to_string();
    out
}

/// 递归脱敏 JSON（用于发往模型服务商的消息数组）。
pub fn redact_value(v: &mut Value) {
    match v {
        Value::String(s) => {
            let r = redact_strong(s);
            if r != *s {
                *s = r;
            }
        }
        Value::Array(a) => {
            for x in a.iter_mut() {
                redact_value(x);
            }
        }
        Value::Object(o) => {
            for (_k, val) in o.iter_mut() {
                redact_value(val);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_secrets_and_personal_data() {
        let raw = "api_key=sk-abcdef1234567890 token: ghp_abcdefghijklmnopqrstuvwxyz0123 \
password=hunter2 bearer abcdef123456 mail me at andy@example.com phone 13812345678 \
id 110105199001011234 path C:\\Users\\Andy\\project /home/andy/app card 6222020200112233445 \
-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----";
        let out = redact_strong(raw);
        assert!(!out.contains("sk-abcdef"), "{out}");
        assert!(!out.contains("ghp_abc"), "{out}");
        assert!(!out.contains("hunter2"), "{out}");
        assert!(!out.contains("andy@example.com"), "{out}");
        assert!(!out.contains("13812345678"), "{out}");
        assert!(!out.contains("110105199001011234"), "{out}");
        assert!(!out.contains("6222020200112233445"), "{out}");
        assert!(!out.contains("Andy"), "{out}");
        assert!(!out.contains("MIIEow"), "{out}");
        assert!(out.contains("[已脱敏:私钥]"), "{out}");
        assert!(out.contains("C:\\Users\\<user>\\project"), "{out}");
        assert!(out.contains("/home/<user>/app"), "{out}");
    }

    #[test]
    fn keeps_plain_text_untouched() {
        let plain = "请帮我重构这个函数，保持接口不变，并补充单元测试。";
        assert_eq!(redact_strong(plain), plain);
    }

    #[test]
    fn redacts_nested_json_values() {
        let mut v = serde_json::json!({
            "role": "tool",
            "content": [{"type": "text", "text": "contact andy@example.com"}],
            "count": 3
        });
        redact_value(&mut v);
        assert_eq!(v["content"][0]["text"], "contact [邮箱已脱敏]");
        assert_eq!(v["count"], 3);
    }
}
