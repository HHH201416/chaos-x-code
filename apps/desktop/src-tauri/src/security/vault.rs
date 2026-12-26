//! Encrypted credential vault: AES-256-GCM with a per-user random master key.
//! Secrets never leave the backend in plaintext and are never written to logs.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use rand::rngs::OsRng;
use rand::RngCore;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

const KEY_FILE: &str = "master.key";
const VAULT_FILE: &str = "vault.json";

fn load_or_create_master_key(vault_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(vault_dir).map_err(|e| format!("创建 vault 目录失败：{}", e))?;
    let key_path = vault_dir.join(KEY_FILE);
    if key_path.exists() {
        let raw = fs::read_to_string(&key_path).map_err(|e| format!("读取主密钥失败：{}", e))?;
        let bytes = B64.decode(raw.trim()).map_err(|_| "主密钥格式损坏".to_string())?;
        if bytes.len() != 32 {
            return Err("主密钥长度无效".into());
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&bytes);
        return Ok(key);
    }
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    fs::write(&key_path, B64.encode(key)).map_err(|e| format!("写入主密钥失败：{}", e))?;
    // v0.1.11：应用自身写入 vault 属于合法变更，刷新强制保护模式的数据目录基线。
    crate::security::guard::refresh_data_baseline();
    Ok(key)
}

fn load_vault(vault_dir: &Path) -> BTreeMap<String, String> {
    let path = vault_dir.join(VAULT_FILE);
    let Ok(text) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    if let Some(entries) = value.get("entries").and_then(|e| e.as_object()) {
        for (k, v) in entries {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    out
}

fn save_vault(vault_dir: &Path, entries: &BTreeMap<String, String>) -> Result<(), String> {
    fs::create_dir_all(vault_dir).map_err(|e| e.to_string())?;
    let value = serde_json::json!({ "schemaVersion": 1, "cipher": "AES-256-GCM", "entries": entries });
    let text = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
    fs::write(vault_dir.join(VAULT_FILE), text).map_err(|e| format!("写入 vault 失败：{}", e))?;
    crate::security::guard::refresh_data_baseline();
    Ok(())
}

pub fn vault_has(vault_dir: &Path, provider: &str) -> bool {
    load_vault(vault_dir).contains_key(provider)
}

pub fn vault_set(vault_dir: &Path, provider: &str, secret: &str) -> Result<(), String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err("密钥不能为空".into());
    }
    let key = load_or_create_master_key(vault_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化加密器失败".to_string())?;
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), secret.as_bytes())
        .map_err(|_| "加密密钥失败".to_string())?;
    let mut payload = Vec::with_capacity(12 + ciphertext.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&ciphertext);
    let mut entries = load_vault(vault_dir);
    entries.insert(provider.to_string(), B64.encode(payload));
    save_vault(vault_dir, &entries)
}

pub fn vault_get(vault_dir: &Path, provider: &str) -> Result<Option<String>, String> {
    let entries = load_vault(vault_dir);
    let Some(encoded) = entries.get(provider) else {
        return Ok(None);
    };
    let key = load_or_create_master_key(vault_dir)?;
    crate::security::guard::refresh_data_baseline();
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化解密器失败".to_string())?;
    let payload = B64.decode(encoded).map_err(|_| "密钥数据损坏".to_string())?;
    if payload.len() < 13 {
        return Err("密钥数据损坏".into());
    }
    let (nonce_bytes, ct) = payload.split_at(12);
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ct)
        .map_err(|_| "解密密钥失败（主密钥可能已更换）".to_string())?;
    String::from_utf8(plain).map(Some).map_err(|_| "密钥数据不是有效文本".to_string())
}

pub fn vault_delete(vault_dir: &Path, provider: &str) -> Result<(), String> {
    let mut entries = load_vault(vault_dir);
    if entries.remove(provider).is_some() {
        save_vault(vault_dir, &entries)?;
    }
    Ok(())
}
