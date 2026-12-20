"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const RELEASE_PATH = path.join(__dirname, "..", "release.json");

/** 读取打包时回填的发布清单（版本、zip 名称、SHA-256、下载地址）。 */
function loadRelease() {
  const raw = fs.readFileSync(RELEASE_PATH, "utf8");
  return JSON.parse(raw);
}

function chaosHome() {
  const home = os.homedir();
  return path.join(home, ".chaos");
}

/** 极简 .env 解析：只识别 KEY=VALUE，忽略注释与空行，去掉成对引号。 */
function parseEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (_) {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * 读取 .env：当前目录优先，其次向上 3 层，再读全局 ~/.chaos/.env。
 * 不修改 process.env，返回合并后的对象（后者优先级更低）。
 */
function readEnvChain(cwd) {
  const merged = {};
  const globalEnv = parseEnvFile(path.join(chaosHome(), ".env"));
  Object.assign(merged, globalEnv);

  let dir = path.resolve(cwd || process.cwd());
  const chain = [];
  for (let i = 0; i < 4; i += 1) {
    chain.push(path.join(dir, ".env"));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // 由远及近覆盖，保证 cwd 的 .env 优先级最高
  chain.reverse().forEach((file) => Object.assign(merged, parseEnvFile(file)));
  return merged;
}

/**
 * 从全局 vault 读取并解密凭据（与 Rust 端 AES-256-GCM 格式保持一致）：
 *   master.key : base64(32 字节密钥)
 *   vault.json : { entries: { <provider>: base64(nonce[12] || ciphertext || tag[16]) } }
 * 解密失败或不存在时返回 null，绝不打印密文或密钥。
 */
function readVaultSecret(provider) {
  try {
    const crypto = require("crypto");
    const vaultDir = path.join(chaosHome(), "vault");
    const keyText = fs.readFileSync(path.join(vaultDir, "master.key"), "utf8").trim();
    const key = Buffer.from(keyText, "base64");
    if (key.length !== 32) return null;

    const vault = JSON.parse(fs.readFileSync(path.join(vaultDir, "vault.json"), "utf8"));
    const entries = (vault && vault.entries) || {};
    const encoded = entries[provider];
    if (!encoded || typeof encoded !== "string") return null;

    const payload = Buffer.from(encoded, "base64");
    if (payload.length < 12 + 16) return null;
    const nonce = payload.subarray(0, 12);
    const tag = payload.subarray(payload.length - 16);
    const data = payload.subarray(12, payload.length - 16);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return plain.toString("utf8");
  } catch (_) {
    return null;
  }
}

/**
 * 解析某 Provider 的密钥来源与值（仅用于本机 CLI 进程内发起请求）。
 * 优先级：进程环境变量 > 项目/全局 .env > 桌面端加密 vault。
 */
function resolveProviderKey(provider, cwd) {
  const env = readEnvChain(cwd);
  const envNames = {
    deepseek: ["DEEPSEEK_API_KEY"],
    codex: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  }[provider] || [];

  for (const name of envNames) {
    if (process.env[name] && process.env[name].trim()) {
      return { value: process.env[name].trim(), source: "env:" + name };
    }
  }
  for (const name of envNames) {
    if (env[name] && env[name].trim()) {
      return { value: env[name].trim(), source: "dotenv:" + name };
    }
  }
  const vaultSecret = readVaultSecret(provider);
  if (vaultSecret && vaultSecret.trim()) {
    return { value: vaultSecret.trim(), source: "vault" };
  }
  return { value: "", source: "none" };
}

function resolveProviderBase(provider, cwd) {
  const env = readEnvChain(cwd);
  const defaults = {
    deepseek: "https://api.deepseek.com/v1",
    codex: "https://api.openai.com/v1",
  };
  const names = {
    deepseek: ["DEEPSEEK_BASE_URL"],
    codex: ["CODEX_BASE_URL", "OPENAI_BASE_URL"],
  }[provider] || [];
  let raw = "";
  for (const name of names) {
    raw = process.env[name] || env[name] || "";
    if (raw.trim()) break;
  }
  raw = raw.trim() || defaults[provider] || "";
  return normalizeBase(raw);
}

function normalizeBase(raw) {
  let base = String(raw || "").trim().replace(/\/+$/, "");
  base = base.replace(/\/chat\/completions$/i, "");
  if (!base) return "";
  if (!/^https?:\/\//i.test(base)) return "";
  if (!/\/v\d+($|\/)/.test(base.replace(/^https?:\/\/[^/]+/i, ""))) {
    base += "/v1";
  }
  return base;
}

function resolveProviderModel(provider, cwd) {
  const env = readEnvChain(cwd);
  if (provider === "deepseek") {
    return (process.env.DEEPSEEK_MODEL || env.DEEPSEEK_MODEL || "deepseek-chat").trim();
  }
  if (provider === "codex") {
    return (process.env.CODEX_MODEL || env.CODEX_MODEL || "gpt-5-codex").trim();
  }
  return "default";
}

module.exports = {
  loadRelease,
  chaosHome,
  parseEnvFile,
  readEnvChain,
  readVaultSecret,
  resolveProviderKey,
  resolveProviderBase,
  resolveProviderModel,
  normalizeBase,
};
