'use strict';
/**
 * Chaos X Code 云端同步服务（Express + SQLite）。
 *
 * 接口：
 *   POST   /api/auth/register        注册并返回 access / refresh token
 *   POST   /api/auth/login           登录
 *   POST   /api/auth/refresh         轮换 refresh token，签发新的 access token
 *   POST   /api/auth/logout          注销（吊销 refresh token）
 *   GET    /api/auth/me              当前用户
 *   GET    /api/health               健康检查
 *   POST   /api/devices/register     注册 / 更新设备
 *   GET    /api/devices              设备列表
 *   DELETE /api/devices/:id          删除设备
 *   POST   /api/sync/push            推送本地变更（LWW 默认；baseRevision 过期返回 conflict）
 *   GET    /api/sync/pull?sinceRevision=xxx  增量拉取
 *   POST   /api/sync/resolve         冲突解决（local / remote / merge）
 *   DELETE /api/account              删除账号（需密码）
 *   GET    /api/account/export       导出个人数据
 *
 * 日志脱敏：只记录方法、路径（不含 query）、状态码、耗时与用户 id 前缀，
 * 绝不打印请求体、Authorization、密码、Token 或 API Key。
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db } = require('./db');

const SERVICE_NAME = 'chaos-x-server';
const SERVICE_VERSION = '0.1.11';
const PORT = Number.parseInt(process.env.PORT || '3100', 10);
const ACCESS_TTL_SECONDS = Math.min(Math.max(Number.parseInt(process.env.ACCESS_TOKEN_TTL_SECONDS || '900', 10) || 900, 300), 1800);
const REFRESH_TTL_DAYS = Number.parseInt(process.env.REFRESH_TOKEN_TTL_DAYS || '30', 10) || 30;
const BCRYPT_ROUNDS = 10;
const MAX_OBJECTS_PER_PUSH = 500;
const PULL_PAGE_DEFAULT = 500;
const PULL_PAGE_MAX = 1000;

const COLLECTIONS = new Set([
  'projects',
  'threads',
  'messages',
  'tool_calls',
  'todos',
  'plans',
  'tasks',
  'knowledge_notes',
  'automations',
  'settings',
  'provider_metadata',
  'checkpoints',
]);

const JWT_SECRET = (() => {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') {
    // 生产环境拒绝使用弱密钥启动。
    console.error('[fatal] JWT_SECRET 未配置或长度不足 32 字节，拒绝启动。请检查 server/.env');
    process.exit(1);
  }
  return crypto.randomBytes(48).toString('hex');
})();

const dbPath = process.env.CHAOS_DB_PATH
  ? path.resolve(process.env.CHAOS_DB_PATH)
  : path.join(__dirname, 'data', 'chaos.db');

// 更新安装包镜像目录（/releases/ChaosXCode_Setup_v<version>.exe）。
// 仅存放公开发布的安装包，不包含任何用户数据或密钥。
const releasesDir = path.join(__dirname, 'releases');

/* ------------------------------ 工具函数 ------------------------------ */

const nowIso = () => new Date().toISOString();

function fail(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.username,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validEmail(email) {
  if (typeof email !== 'string') return false;
  const e = email.trim();
  if (e.length < 5 || e.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}

function str(v, max = 200) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 云端同步绝对不收敏感字段：只在“键名”上做拦截，不扫描文本内容
 * （消息正文可能正常讨论 API Key 等概念）。
 */
const FORBIDDEN_KEYS = new Set([
  'apikey',
  'password',
  'passwd',
  'passwordhash',
  'secret',
  'clientsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'privatekey',
  'signingkey',
  'masterkey',
  'vault',
  'env',
  'dotenv',
  'credential',
  'credentials',
]);

function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[_\-\s.]/g, '');
}

function findForbiddenKey(value, depth = 0) {
  if (depth > 24) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(normalizeKey(k))) return k;
      const hit = findForbiddenKey(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function safeLog(line) {
  // 统一出口：过滤控制字符，避免日志注入。
  const clean = String(line).replace(/[\r\n]/g, ' ');
  console.log(clean);
}

/* ------------------------------ Token ------------------------------ */

function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, typ: 'access', email: user.email },
    JWT_SECRET,
    { expiresIn: ACCESS_TTL_SECONDS, issuer: SERVICE_NAME, audience: 'chaos-x-code' },
  );
}

function issueRefreshToken(userId, deviceId) {
  const raw = crypto.randomBytes(48).toString('base64url');
  const hash = sha256Hex(raw);
  const now = new Date();
  const expires = new Date(now.getTime() + REFRESH_TTL_DAYS * 24 * 3600 * 1000);
  db.prepare(
    'INSERT INTO refresh_tokens (id, user_id, token_hash, device_id, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)',
  ).run(crypto.randomUUID(), userId, hash, deviceId || null, expires.toISOString(), now.toISOString());
  return raw;
}

function issueSession(user, deviceId) {
  return {
    user: publicUser(user),
    accessToken: signAccessToken(user),
    refreshToken: issueRefreshToken(user.id, deviceId),
    tokenType: 'Bearer',
    expiresIn: ACCESS_TTL_SECONDS,
  };
}

function revokeRefreshToken(raw) {
  if (typeof raw !== 'string' || raw.length < 16) return 0;
  const hash = sha256Hex(raw);
  const info = db
    .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .run(nowIso(), hash);
  return info.changes;
}

/* ------------------------------ 鉴权中间件 ------------------------------ */

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return fail(res, 401, 'UNAUTHORIZED', '未登录或缺少访问令牌');
  let payload;
  try {
    payload = jwt.verify(match[1], JWT_SECRET, { issuer: SERVICE_NAME, audience: 'chaos-x-code' });
  } catch (e) {
    if (e && e.name === 'TokenExpiredError') {
      return fail(res, 401, 'TOKEN_EXPIRED', '登录已过期，请重新登录或刷新令牌');
    }
    return fail(res, 401, 'UNAUTHORIZED', '访问令牌无效');
  }
  if (!payload || payload.typ !== 'access' || typeof payload.sub !== 'string') {
    return fail(res, 401, 'UNAUTHORIZED', '访问令牌无效');
  }
  const user = db
    .prepare('SELECT id, username, email, created_at, updated_at, deleted_at FROM users WHERE id = ?')
    .get(payload.sub);
  if (!user || user.deleted_at) return fail(res, 401, 'ACCOUNT_DISABLED', '账号不存在或已注销');
  req.user = user;
  next();
}

/* ------------------------------ 同步辅助 ------------------------------ */

function getMeta(userId) {
  let meta = db.prepare('SELECT user_id, last_revision, updated_at FROM sync_meta WHERE user_id = ?').get(userId);
  if (!meta) {
    db.prepare('INSERT INTO sync_meta (user_id, last_revision, updated_at) VALUES (?, 0, ?)').run(userId, nowIso());
    meta = { user_id: userId, last_revision: 0, updated_at: nowIso() };
  }
  return meta;
}

function parsePayload(json) {
  if (typeof json !== 'string' || !json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function safeDeviceId(v) {
  const s = str(v, 80);
  return /^[A-Za-z0-9_-]{8,80}$/.test(s) ? s : '';
}

function touchDevice(userId, deviceId) {
  if (!deviceId) return;
  try {
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ? AND user_id = ?').run(nowIso(), deviceId, userId);
  } catch {
    /* ignore */
  }
}

function exportedObject(row) {
  return {
    collection: row.collection,
    objectId: row.object_id,
    revision: row.revision,
    updatedAt: row.updated_at,
    deleted: !!row.deleted,
    deviceId: row.device_id || null,
    payload: row.deleted ? null : parsePayload(row.payload_json),
  };
}

/* ------------------------------ 应用 ------------------------------ */

const app = express();
app.disable('x-powered-by');

// 访问日志（必须在最前面，但只记录安全字段）。
app.use((req, res, next) => {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const uid = req.user && req.user.id ? String(req.user.id).slice(0, 8) : '-';
    safeLog(`[${nowIso()}] ${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(1)}ms uid=${uid}`);
  });
  next();
});

const corsOrigin = process.env.CORS_ORIGIN || '*';
app.use(
  cors({
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  }),
);
app.use(express.json({ limit: '8mb' }));

/* ============================== 健康检查 ============================== */

app.get('/api/health', (_req, res) => {
  let dbOk = false;
  try {
    db.prepare('SELECT 1 AS ok').get();
    dbOk = true;
  } catch {
    dbOk = false;
  }
  res.json({
    ok: dbOk,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    db: dbOk ? 'ok' : 'error',
    time: nowIso(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

/* ============================== 账号认证 ============================== */

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName = str(body.displayName || body.username || '', 60) || email.split('@')[0] || 'user';
    if (!validEmail(email)) return fail(res, 400, 'INVALID_EMAIL', '请输入有效的邮箱地址');
    if (password.length < 6 || password.length > 128) return fail(res, 400, 'INVALID_PASSWORD', '密码长度需为 6-128 位');

    const existing = db.prepare('SELECT id, deleted_at FROM users WHERE email = ?').get(email);
    if (existing) {
      return fail(res, 409, 'EMAIL_TAKEN', existing.deleted_at ? '该邮箱已注销，不能重复注册' : '该邮箱已注册，请直接登录');
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const id = crypto.randomUUID();
    const now = nowIso();
    db.prepare(
      'INSERT INTO users (id, username, email, password_hash, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    ).run(id, displayName, email, hash, now, now);
    db.prepare('INSERT INTO sync_meta (user_id, last_revision, updated_at) VALUES (?, 0, ?)').run(id, now);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const session = issueSession(user, safeDeviceId(body.deviceId));
    return res.status(201).json(session);
  } catch (e) {
    next(e);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return fail(res, 400, 'INVALID_INPUT', '请输入邮箱和密码');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const hash = user ? user.password_hash : '$2a$10$CwTycUXWue0Thq9StjUM0uJ8bQe0kM2G9n1e5V6Qkq0Fk0dQ9yQe2';
    const ok = await bcrypt.compare(password, hash);
    if (!user || !ok || user.deleted_at) return fail(res, 401, 'INVALID_CREDENTIALS', '邮箱或密码不正确');
    db.prepare('UPDATE users SET updated_at = ? WHERE id = ?').run(nowIso(), user.id);
    const session = issueSession(user, safeDeviceId(body.deviceId));
    return res.json(session);
  } catch (e) {
    next(e);
  }
});

app.post('/api/auth/refresh', (req, res) => {
  const body = req.body || {};
  const raw = typeof body.refreshToken === 'string' ? body.refreshToken : '';
  if (!raw) return fail(res, 400, 'INVALID_INPUT', '缺少 refreshToken');
  const hash = sha256Hex(raw);
  const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash);
  if (!row || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) {
    return fail(res, 401, 'REFRESH_INVALID', '登录已失效，请重新登录');
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user || user.deleted_at) return fail(res, 401, 'ACCOUNT_DISABLED', '账号不存在或已注销');
  // refresh token 轮换：旧 token 立即吊销。
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?').run(nowIso(), row.id);
  const session = issueSession(user, body.deviceId ? safeDeviceId(body.deviceId) : row.device_id);
  return res.json(session);
});

app.post('/api/auth/logout', (req, res) => {
  const body = req.body || {};
  const revoked = revokeRefreshToken(body.refreshToken);
  res.json({ ok: true, revoked: revoked > 0 });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/* ============================== 设备 ============================== */

app.post('/api/devices/register', requireAuth, (req, res) => {
  const body = req.body || {};
  const userId = req.user.id;
  const deviceName = str(body.deviceName || body.name || '未命名设备', 80) || '未命名设备';
  const platform = str(body.platform || '', 60);
  const now = nowIso();
  let id = safeDeviceId(body.deviceId);
  if (!id) id = crypto.randomUUID();
  const existing = db.prepare('SELECT id, user_id FROM devices WHERE id = ?').get(id);
  if (existing && existing.user_id !== userId) {
    // 设备 id 已被其他账号占用：重新分配，避免串号。
    id = crypto.randomUUID();
  }
  if (existing && existing.user_id === userId) {
    db.prepare('UPDATE devices SET device_name = ?, platform = ?, last_seen_at = ? WHERE id = ?').run(deviceName, platform, now, id);
  } else {
    db.prepare('INSERT INTO devices (id, user_id, device_name, platform, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      userId,
      deviceName,
      platform,
      now,
      now,
    );
  }
  const device = db.prepare('SELECT id, device_name, platform, last_seen_at, created_at FROM devices WHERE id = ?').get(id);
  res.json({
    device: {
      id: device.id,
      deviceName: device.device_name,
      platform: device.platform,
      lastSeenAt: device.last_seen_at,
      createdAt: device.created_at,
    },
  });
});

app.get('/api/devices', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT id, device_name, platform, last_seen_at, created_at FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC')
    .all(req.user.id);
  res.json({
    devices: rows.map((d) => ({
      id: d.id,
      deviceName: d.device_name,
      platform: d.platform,
      lastSeenAt: d.last_seen_at,
      createdAt: d.created_at,
    })),
  });
});

app.delete('/api/devices/:id', requireAuth, (req, res) => {
  const id = str(req.params.id, 80);
  const info = db.prepare('DELETE FROM devices WHERE id = ? AND user_id = ?').run(id, req.user.id);
  if (info.changes === 0) return fail(res, 404, 'DEVICE_NOT_FOUND', '设备不存在');
  res.json({ ok: true });
});

/* ============================== 同步：push ============================== */

const pushTransaction = db.transaction((userId, deviceId, items) => {
  const meta = getMeta(userId);
  let rev = meta.last_revision;
  const bump = () => {
    rev += 1;
    return rev;
  };
  const now = nowIso();
  const selectStmt = db.prepare(
    'SELECT revision, updated_at, deleted, device_id, payload_json FROM sync_objects WHERE user_id = ? AND collection = ? AND object_id = ?',
  );
  const insertStmt = db.prepare(
    'INSERT INTO sync_objects (id, user_id, collection, object_id, revision, updated_at, deleted, device_id, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const updateStmt = db.prepare(
    'UPDATE sync_objects SET revision = ?, updated_at = ?, deleted = ?, device_id = ?, payload_json = ? WHERE user_id = ? AND collection = ? AND object_id = ?',
  );

  const applied = [];
  const unchanged = [];
  const conflicts = [];
  const rejected = [];

  for (const item of items) {
    const collection = item.collection;
    const objectId = typeof item.objectId === 'string' ? item.objectId.trim() : '';
    const deleted = item.deleted === true;
    const payload = deleted ? null : item.payload;
    if (!COLLECTIONS.has(collection) || !objectId) {
      rejected.push({ collection, objectId, code: 'INVALID_OBJECT', message: '集合不在白名单或 objectId 为空' });
      continue;
    }
    if (!deleted && !isPlainObject(payload)) {
      rejected.push({ collection, objectId, code: 'INVALID_PAYLOAD', message: 'payload 必须是 JSON 对象' });
      continue;
    }
    const badKey = deleted ? null : findForbiddenKey(payload);
    if (badKey) {
      rejected.push({ collection, objectId, code: 'FORBIDDEN_FIELD', message: `云端同步禁止包含敏感字段：${badKey}` });
      continue;
    }
    const payloadJson = deleted ? null : JSON.stringify(payload);
    const existing = selectStmt.get(userId, collection, objectId);
    const baseRevision = Number.isInteger(item.baseRevision) ? item.baseRevision : null;

    if (!existing) {
      const next = bump();
      insertStmt.run(crypto.randomUUID(), userId, collection, objectId, next, now, deleted ? 1 : 0, deviceId || null, payloadJson);
      applied.push({ collection, objectId, revision: next, updatedAt: now, deleted });
      continue;
    }

    const same =
      !!existing.deleted === deleted &&
      (deleted || existing.payload_json === payloadJson);
    if (same) {
      unchanged.push({
        collection,
        objectId,
        revision: existing.revision,
        updatedAt: existing.updated_at,
        deleted: !!existing.deleted,
      });
      continue;
    }

    // 冲突规则：
    // - 未携带 baseRevision：按默认 last-write-wins 直接覆盖；
    // - baseRevision === 服务端当前 revision：正常顺序更新；
    // - baseRevision 落后于服务端 revision：说明两端都改过同一对象，返回 conflict 交给用户处理。
    if (baseRevision !== null && baseRevision !== existing.revision) {
      conflicts.push({
        collection,
        objectId,
        server: {
          revision: existing.revision,
          updatedAt: existing.updated_at,
          deleted: !!existing.deleted,
          deviceId: existing.device_id || null,
          payload: existing.deleted ? null : parsePayload(existing.payload_json),
        },
        client: {
          baseRevision,
          updatedAt: item.updatedAt || now,
          deleted,
          payload,
        },
      });
      continue;
    }

    const next = bump();
    updateStmt.run(next, now, deleted ? 1 : 0, deviceId || null, payloadJson, userId, collection, objectId);
    applied.push({ collection, objectId, revision: next, updatedAt: now, deleted });
  }

  db.prepare('UPDATE sync_meta SET last_revision = ?, updated_at = ? WHERE user_id = ?').run(rev, now, userId);
  touchDevice(userId, deviceId);
  return { revision: rev, applied, unchanged, conflicts, rejected };
});

app.post('/api/sync/push', requireAuth, (req, res, next) => {
  try {
    const body = req.body || {};
    const objects = Array.isArray(body.objects) ? body.objects : null;
    if (!objects) return fail(res, 400, 'INVALID_INPUT', 'objects 必须是数组');
    if (objects.length > MAX_OBJECTS_PER_PUSH) {
      return fail(res, 413, 'TOO_MANY_OBJECTS', `单次最多推送 ${MAX_OBJECTS_PER_PUSH} 个对象`);
    }
    const deviceId = safeDeviceId(body.deviceId) || null;
    const result = pushTransaction(req.user.id, deviceId, objects);
    return res.json(result);
  } catch (e) {
    next(e);
  }
});

/* ============================== 同步：pull ============================== */

app.get('/api/sync/pull', requireAuth, (req, res, next) => {
  try {
    const userId = req.user.id;
    const sinceRaw = req.query.sinceRevision;
    const since = Number.isFinite(Number(sinceRaw)) ? Math.max(0, Math.floor(Number(sinceRaw))) : 0;
    const limitRaw = Number.parseInt(String(req.query.limit || PULL_PAGE_DEFAULT), 10);
    const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : PULL_PAGE_DEFAULT, 1), PULL_PAGE_MAX);
    const deviceId = safeDeviceId(req.query.deviceId);
    const meta = getMeta(userId);
    const rows = db
      .prepare('SELECT * FROM sync_objects WHERE user_id = ? AND revision > ? ORDER BY revision ASC LIMIT ?')
      .all(userId, since, limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    touchDevice(userId, deviceId);
    res.json({
      revision: meta.last_revision,
      sinceRevision: since,
      hasMore,
      objects: page.map(exportedObject),
    });
  } catch (e) {
    next(e);
  }
});

/* ============================== 同步：resolve ============================== */

const resolveTransaction = db.transaction((userId, deviceId, items) => {
  const meta = getMeta(userId);
  let rev = meta.last_revision;
  const now = nowIso();
  const selectStmt = db.prepare(
    'SELECT revision, updated_at, deleted, device_id, payload_json FROM sync_objects WHERE user_id = ? AND collection = ? AND object_id = ?',
  );
  const updateStmt = db.prepare(
    'UPDATE sync_objects SET revision = ?, updated_at = ?, deleted = ?, device_id = ?, payload_json = ? WHERE user_id = ? AND collection = ? AND object_id = ?',
  );
  const resolved = [];
  const rejected = [];

  for (const item of items) {
    const collection = item.collection;
    const objectId = typeof item.objectId === 'string' ? item.objectId.trim() : '';
    const choice = item.choice;
    if (!COLLECTIONS.has(collection) || !objectId) {
      rejected.push({ collection, objectId, code: 'INVALID_OBJECT', message: '集合不在白名单或 objectId 为空' });
      continue;
    }
    if (!['local', 'remote', 'merge'].includes(choice)) {
      rejected.push({ collection, objectId, code: 'INVALID_CHOICE', message: 'choice 只能是 local / remote / merge' });
      continue;
    }
    const existing = selectStmt.get(userId, collection, objectId);
    if (!existing) {
      rejected.push({ collection, objectId, code: 'NOT_FOUND', message: '服务端不存在该对象，无法解决冲突' });
      continue;
    }
    if (choice === 'remote') {
      resolved.push({
        collection,
        objectId,
        choice,
        revision: existing.revision,
        updatedAt: existing.updated_at,
        deleted: !!existing.deleted,
        deviceId: existing.device_id || null,
        payload: existing.deleted ? null : parsePayload(existing.payload_json),
      });
      continue;
    }
    const deleted = item.deleted === true;
    const payload = deleted ? null : item.payload;
    if (!deleted && !isPlainObject(payload)) {
      rejected.push({ collection, objectId, code: 'INVALID_PAYLOAD', message: '保留本地或合并时必须提供 payload 对象' });
      continue;
    }
    const badKey = deleted ? null : findForbiddenKey(payload);
    if (badKey) {
      rejected.push({ collection, objectId, code: 'FORBIDDEN_FIELD', message: `云端同步禁止包含敏感字段：${badKey}` });
      continue;
    }
    const payloadJson = deleted ? null : JSON.stringify(payload);
    rev += 1;
    updateStmt.run(rev, now, deleted ? 1 : 0, deviceId || null, payloadJson, userId, collection, objectId);
    resolved.push({
      collection,
      objectId,
      choice,
      revision: rev,
      updatedAt: now,
      deleted,
      deviceId: deviceId || null,
      payload,
    });
  }
  db.prepare('UPDATE sync_meta SET last_revision = ?, updated_at = ? WHERE user_id = ?').run(rev, now, userId);
  touchDevice(userId, deviceId);
  return { revision: rev, resolved, rejected };
});

app.post('/api/sync/resolve', requireAuth, (req, res, next) => {
  try {
    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : null;
    if (!items) return fail(res, 400, 'INVALID_INPUT', 'items 必须是数组');
    if (items.length > MAX_OBJECTS_PER_PUSH) return fail(res, 413, 'TOO_MANY_OBJECTS', '单次最多解决 500 个冲突');
    const deviceId = safeDeviceId(body.deviceId) || null;
    const result = resolveTransaction(req.user.id, deviceId, items);
    return res.json(result);
  } catch (e) {
    next(e);
  }
});

/* ============================== 账号：删除 / 导出 ============================== */

app.delete('/api/account', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) return fail(res, 400, 'PASSWORD_REQUIRED', '删除账号需要输入当前密码确认');
    const row = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.user.id);
    const ok = row ? await bcrypt.compare(password, row.password_hash) : false;
    if (!ok) return fail(res, 403, 'INVALID_PASSWORD', '密码不正确，未删除账号');

    const tx = db.transaction((userId) => {
      const now = nowIso();
      db.prepare('UPDATE users SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, userId);
      db.prepare('DELETE FROM sync_objects WHERE user_id = ?').run(userId);
      db.prepare('UPDATE sync_meta SET last_revision = 0, updated_at = ? WHERE user_id = ?').run(now, userId);
      db.prepare('DELETE FROM devices WHERE user_id = ?').run(userId);
      db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, userId);
    });
    tx(req.user.id);
    return res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

app.get('/api/account/export', requireAuth, (req, res) => {
  const userId = req.user.id;
  const meta = getMeta(userId);
  const devices = db
    .prepare('SELECT id, device_name, platform, last_seen_at, created_at FROM devices WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId)
    .map((d) => ({
      id: d.id,
      deviceName: d.device_name,
      platform: d.platform,
      lastSeenAt: d.last_seen_at,
      createdAt: d.created_at,
    }));
  const objects = db
    .prepare('SELECT * FROM sync_objects WHERE user_id = ? ORDER BY revision ASC')
    .all(userId)
    .map(exportedObject);
  res.json({
    exportedAt: nowIso(),
    service: SERVICE_NAME,
    user: publicUser(req.user),
    syncMeta: { lastRevision: meta.last_revision, updatedAt: meta.updated_at },
    devices,
    objects,
  });
});

/* ============================== 更新包镜像 ============================== */

// 应用内更新器的备用下载线路（华为云）。安装包由客户端使用内置 minisign
// 公钥校验签名与版本绑定，镜像只负责静态分发，不参与任何鉴权或同步逻辑。
app.use(
  '/releases',
  express.static(releasesDir, {
    index: false,
    fallthrough: true,
    maxAge: '7d',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.exe')) res.setHeader('Content-Type', 'application/octet-stream');
    },
  })
);

/* ============================== 404 / 错误处理 ============================== */

app.use((req, res) => fail(res, 404, 'NOT_FOUND', '接口不存在'));

app.use((err, req, res, _next) => {
  const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  const safeMessage = status === 413 ? '请求体过大' : status === 400 ? '请求体不是合法 JSON' : '服务器内部错误';
  safeLog(`[${nowIso()}] ERROR ${req.method} ${req.path} status=${status} type=${err && err.type ? err.type : 'error'}`);
  if (res.headersSent) return;
  res.status(status).json({ error: { code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST', message: safeMessage } });
});

/* ============================== 启动 ============================== */

let server = null;

function start(port = PORT) {
  if (server) return server;
  server = app.listen(port, '0.0.0.0', () => {
    safeLog(`[${nowIso()}] ${SERVICE_NAME} v${SERVICE_VERSION} listening on 0.0.0.0:${port} (db=${dbPath})`);
  });
  return server;
}

function shutdown() {
  try {
    if (server) server.close();
    db.close();
  } catch {
    /* ignore */
  }
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  start(PORT);
  process.on('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });
}

module.exports = { app, db, start, shutdown, COLLECTIONS };
