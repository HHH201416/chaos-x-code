"use strict";

const crypto = require("crypto");
const fs = require("fs");

/** 流式计算文件 SHA-256（十六进制小写）。 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function normalizeHex(value) {
  return String(value || "").trim().toLowerCase();
}

/** 校验文件摘要；expected 为空或格式非法时返回 ok=false, reason="missing-expected"。 */
async function verifyFileSha256(file, expected) {
  const target = normalizeHex(expected);
  if (!/^[a-f0-9]{64}$/.test(target)) {
    return { ok: false, reason: "missing-expected", actual: "", expected: target };
  }
  const actual = await sha256File(file);
  return { ok: actual === target, reason: actual === target ? "ok" : "mismatch", actual, expected: target };
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}

module.exports = { sha256File, verifyFileSha256, normalizeHex, formatSize };
